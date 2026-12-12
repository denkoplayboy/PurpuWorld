// Мини-сервер: отдаёт собранное приложение из dist/, хранит общий счётчик сердечек и мир планеты.
// Без зависимостей, только стандартная библиотека Node.
import { createServer } from 'node:http';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile, writeFile, rename, mkdir, stat, open } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createWorld, reviveWorld, viewFor, captureNeutral, guess, answerPending, editAnswer, setBankHidden, setLook, newsDigest, expireAwaiting,
  GameError,
} from './shared/game.mjs';

const PORT = Number(process.env.PORT ?? 8080);
const DATA_DIR = process.env.DATA_DIR ?? './data';
const DATA_FILE = join(DATA_DIR, 'hearts.json');
const WORLD_FILE = join(DATA_DIR, 'world.json');
// Telegram-айди игроков (секреты fly.io). Остальные видят планету, но не играют.
const PUPU_ID = String(process.env.PUPU_ID ?? '').trim();
const DENKO_ID = String(process.env.DENKO_ID ?? '').trim();
// fileURLToPath, а не .pathname: иначе на Windows путь выходит вида /D:/...
const STATIC_DIR = join(fileURLToPath(new URL('./dist/', import.meta.url)), '/');
// Если задан секрет BOT_TOKEN, принимаем нажатия только из Telegram (проверка подписи initData).
const BOT_TOKEN = process.env.BOT_TOKEN ?? '';
// Сколько сердечек можно прислать за один запрос (клиент отправляет их пачками).
const MAX_BATCH = 50;
// Публичный адрес приложения. На fly.io берётся из имени приложения автоматически.
const PUBLIC_URL =
  process.env.PUBLIC_URL ?? (process.env.FLY_APP_NAME ? `https://${process.env.FLY_APP_NAME}.fly.dev` : '');
// Short name из /newapp в BotFather. Без него ссылка ведёт на главное мини приложение бота.
const APP_SHORT_NAME = process.env.APP_SHORT_NAME ?? '';
// Секрет, по которому сервер узнаёт запросы от Telegram на вебхук.
const WEBHOOK_SECRET = BOT_TOKEN ? createHash('sha256').update(BOT_TOKEN).digest('hex').slice(0, 64) : '';
// Адрес Bot API (можно подменить для локальных тестов).
const TELEGRAM_API = process.env.TELEGRAM_API ?? 'https://api.telegram.org';
let botUsername = '';
// Подпись initData старше суток не принимаем: утёкшая строка не должна давать ходить за игрока вечно.
const INIT_DATA_TTL_S = 24 * 3600;
// Часовые пояса игроков: время в журнале «Отправить в чат».
const PLAYER_TZ = { pupu: 'Asia/Tashkent', denko: 'Asia/Jerusalem' };

let hearts = 0;
let saveTimer = null;
let world = createWorld();
let worldTimer = null;
// Пока мир не изменился после загрузки, файл не перезаписываем (в том числе при остановке машины).
let worldDirty = false;
// Запись мира идёт строго по очереди: две записи в один .tmp не должны перемешаться.
let worldWriting = Promise.resolve();
// Файл мира был, но не прочитался: работу продолжаем, но не пишем поверх, пока человек не разберётся.
let worldReadOnly = false;

async function load() {
  await mkdir(DATA_DIR, { recursive: true });
  try {
    const data = JSON.parse(await readFile(DATA_FILE, 'utf8'));
    if (Number.isSafeInteger(data.hearts) && data.hearts >= 0) hearts = data.hearts;
  } catch {
    // файла ещё нет — начинаем с нуля
  }
  console.log(`hearts loaded: ${hearts}`);
  let text = null;
  try {
    text = await readFile(WORLD_FILE, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') {
      worldReadOnly = true;
      console.error('world.json не читается, сохранение мира выключено:', e.message);
    }
    // ENOENT: мира ещё нет — начинаем с нейтральной планеты
  }
  if (text !== null) {
    try {
      world = reviveWorld(JSON.parse(text));
    } catch (e) {
      // Повреждённый файл не стираем молча: откладываем копию и начинаем заново.
      const bad = `${WORLD_FILE}.bad-${Date.now()}`;
      await rename(WORLD_FILE, bad).catch(() => (worldReadOnly = true));
      console.error(`world.json повреждён (${e.message}), копия: ${bad}`);
    }
  }
  if (BOT_TOKEN && (!PUPU_ID || !DENKO_ID)) console.warn('PUPU_ID или DENKO_ID не заданы: играть никто не сможет');
  console.log(`world loaded: ${world.sectors.filter((s) => s.owner).length} sectors owned`);
}

async function writeWorldFile() {
  if (!worldDirty || worldReadOnly) return;
  worldDirty = false;
  const tmp = `${WORLD_FILE}.tmp`;
  const fh = await open(tmp, 'w');
  try {
    await fh.writeFile(JSON.stringify(world));
    await fh.sync(); // данные на диске до rename: иначе после сбоя можно получить пустой файл
  } finally {
    await fh.close();
  }
  await rename(tmp, WORLD_FILE);
}

function saveWorld() {
  worldTimer = null;
  worldWriting = worldWriting.then(writeWorldFile).catch((e) => {
    worldDirty = true;
    console.error('world save failed', e);
  });
  return worldWriting;
}

function scheduleWorldSave() {
  worldDirty = true;
  worldTimer ??= setTimeout(saveWorld, 300);
}

async function save() {
  saveTimer = null;
  // Пишем во временный файл и переименовываем: файл не испортится, если машину остановят посреди записи.
  const tmp = `${DATA_FILE}.tmp`;
  await writeFile(tmp, JSON.stringify({ hearts }));
  await rename(tmp, DATA_FILE);
}

function scheduleSave() {
  saveTimer ??= setTimeout(() => save().catch((e) => console.error('save failed', e)), 500);
}

// Проверяет подпись initData от Telegram. Возвращает параметры или null, если подпись неверна.
function verifyInitData(initData) {
  if (!BOT_TOKEN || typeof initData !== 'string' || !initData) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return null;
  params.delete('hash');
  const checkString = [...params.entries()]
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const expected = createHmac('sha256', secret).update(checkString).digest();
  const given = Buffer.from(hash, 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const authDate = Number(params.get('auth_date'));
  if (!Number.isFinite(authDate) || Date.now() / 1000 - authDate > INIT_DATA_TTL_S) return null;
  return params;
}

// Без токена принимаем нажатия от всех, с токеном — только из Telegram.
function isAllowedInitData(initData) {
  return !BOT_TOKEN || verifyInitData(initData) !== null;
}

function playerById(id) {
  const key = String(id ?? '');
  if (key && key === PUPU_ID) return 'pupu';
  if (key && key === DENKO_ID) return 'denko';
  return null;
}

// Кто прислал запрос: 'pupu', 'denko' или null (гость).
// Без BOT_TOKEN (локальная разработка) подписи проверить нельзя, поэтому игрока выбирают заголовком x-dev-as.
function identify(req) {
  if (!BOT_TOKEN) {
    // Защита от забытого BOT_TOKEN на проде: там x-dev-as не работает.
    if (process.env.NODE_ENV === 'production' || process.env.FLY_APP_NAME) return null;
    const as = req.headers['x-dev-as'];
    return as === 'pupu' || as === 'denko' ? as : null;
  }
  const params = verifyInitData(req.headers['x-init-data']);
  if (!params) return null;
  let id = '';
  try {
    id = String(JSON.parse(params.get('user') ?? '{}').id ?? '');
  } catch {
    return null;
  }
  return playerById(id);
}

async function botApi(method, params) {
  const res = await fetch(`${TELEGRAM_API}/bot${BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(`${method}: ${data.description}`);
  return data.result;
}

function appLink() {
  return APP_SHORT_NAME
    ? `https://t.me/${botUsername}/${APP_SHORT_NAME}`
    : `https://t.me/${botUsername}?startapp`;
}

// Сообщение, которое уходит в чат: картинка, подпись и кнопка, открывающая мини приложение.
// Журнал новостей прикладываем только для Пупу и Денко: инлайн-режим бота доступен любому пользователю Telegram.
function shareResult(id, player) {
  const withNews = player !== null;
  const image = `${PUBLIC_URL}/share.jpg`;
  // Подпись к фото в Telegram — до 1024 символов.
  const caption = withNews
    ? `🪐 PurpuWorld — новости планеты\n${newsDigest(world, { max: 950, tz: PLAYER_TZ[player] })}`.slice(0, 1024)
    : '🪐 PurpuWorld — планета для двоих';
  return {
    type: 'photo',
    id,
    photo_url: image,
    thumbnail_url: image,
    photo_width: 1280,
    photo_height: 720,
    title: 'PurpuWorld',
    description: 'Отправить мини приложение в чат',
    caption,
    // web_app-кнопки работают только в личке с ботом, поэтому в других чатах — ссылка на мини приложение.
    reply_markup: { inline_keyboard: [[{ text: 'Открыть 💜', url: appLink() }]] },
  };
}

async function setupBot() {
  if (!BOT_TOKEN) return console.log('BOT_TOKEN not set: inline mode and sharing are off');
  const me = await botApi('getMe', {});
  botUsername = me.username;
  console.log(`bot: @${botUsername}, app link: ${appLink()}`);
  if (!PUBLIC_URL) return console.log('PUBLIC_URL not set: webhook not configured');
  const url = `${PUBLIC_URL}/telegram/webhook`;
  const info = await botApi('getWebhookInfo', {});
  if (info.url === url && info.allowed_updates?.includes('inline_query')) return console.log('webhook ok');
  await botApi('setWebhook', {
    url,
    secret_token: WEBHOOK_SECRET,
    allowed_updates: ['inline_query'],
  });
  console.log('webhook set');
}

// Запросы от Telegram: отвечаем на инлайн-запрос «@бот» карточкой мини приложения.
async function handleWebhook(req, res) {
  const given = Buffer.from(req.headers['x-telegram-bot-api-secret-token'] ?? '');
  const expected = Buffer.from(WEBHOOK_SECRET);
  if (req.method !== 'POST' || !BOT_TOKEN || given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return res.writeHead(403).end();
  }
  let update;
  try {
    update = JSON.parse(await readBody(req, 65536));
  } catch {
    return res.writeHead(400).end();
  }
  if (update.inline_query && botUsername && PUBLIC_URL) {
    // Ответ прямо в теле ответа на вебхук — без лишнего запроса к Bot API.
    return sendJson(res, 200, {
      method: 'answerInlineQuery',
      inline_query_id: update.inline_query.id,
      results: [shareResult('purpuworld', playerById(update.inline_query.from?.id))],
      cache_time: 0,
      is_personal: true,
    });
  }
  res.writeHead(200).end();
}

// Кнопка «Отправить в чат»: готовим сообщение, которое Telegram покажет в окне выбора чата.
async function handleShare(req, res) {
  if (req.method !== 'POST') return res.writeHead(405).end();
  if (!BOT_TOKEN || !botUsername || !PUBLIC_URL) return sendJson(res, 503, { error: 'sharing is not configured' });
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return sendJson(res, 400, { error: 'bad request' });
  }
  const params = verifyInitData(body?.initData);
  let userId;
  try {
    userId = params ? JSON.parse(params.get('user') ?? '{}').id : undefined;
  } catch {
    userId = undefined;
  }
  if (!userId) return sendJson(res, 403, { error: 'forbidden' });

  const prepared = await botApi('savePreparedInlineMessage', {
    user_id: userId,
    result: shareResult(randomUUID(), playerById(userId)),
    allow_user_chats: true,
    allow_group_chats: true,
    allow_channel_chats: true,
  });
  return sendJson(res, 200, { id: prepared.id });
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req, limit = 8192) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('body too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function handleApi(req, res) {
  if (req.method === 'GET') return sendJson(res, 200, { hearts });

  if (req.method === 'POST') {
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      return sendJson(res, 400, { error: 'bad request' });
    }
    const count = body?.count;
    if (!Number.isInteger(count) || count < 1 || count > MAX_BATCH) {
      return sendJson(res, 400, { error: 'bad count' });
    }
    if (!isAllowedInitData(body.initData)) return sendJson(res, 403, { error: 'forbidden' });

    hearts += count;
    scheduleSave();
    return sendJson(res, 200, { hearts });
  }

  res.writeHead(405).end();
}

// Игра: GET /api/world — вид мира для этого человека; POST /api/world/<действие> — ход.
const ACTIONS = {
  capture: (p, b, now) => captureNeutral(world, p, b.sector, { question: b.question, answer: b.answer }, now),
  guess: (p, b, now) => guess(world, p, b.sector, b.guess, now),
  answer: (p, b, now) => answerPending(world, p, b.sector, { question: b.question, answer: b.answer }, now),
  look: (p, b) => setLook(world, p, { color: b.color, style: b.style }),
  edit: (p, b, now) => editAnswer(world, p, b.sector, b.answer, now),
  bank: (p, b) => setBankHidden(world, p, b.bankId, b.hidden !== false),
};

async function handleWorld(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const player = identify(req);
  if (expireAwaiting(world, Date.now())) scheduleWorldSave();
  if (req.method === 'GET' && url.pathname === '/api/world') return sendJson(res, 200, viewFor(world, player, Date.now()));
  const name = url.pathname.slice('/api/world/'.length);
  const action = Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : null;
  if (req.method !== 'POST' || !action) return sendJson(res, 404, { error: 'not found' });
  if (!player) return sendJson(res, 403, { error: 'forbidden', message: 'Эта планета только для двоих' });
  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return sendJson(res, 400, { error: 'bad request' });
  }
  const now = Date.now();
  try {
    const result = action(player, body ?? {}, now);
    scheduleWorldSave();
    // Вместе с результатом отдаём свежий вид мира — клиенту не нужен второй запрос.
    const extra = result && 'correct' in result ? { correct: result.correct, attemptsLeft: result.attemptsLeft, blockedUntil: result.blockedUntil, need: result.need, memory: result.memory } : {};
    return sendJson(res, 200, { ok: true, ...extra, world: viewFor(world, player, now) });
  } catch (e) {
    if (e instanceof GameError) return sendJson(res, 409, { error: e.code, message: e.message });
    throw e;
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
};

async function handleStatic(req, res) {
  const url = new URL(req.url, 'http://localhost');
  let path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = join(STATIC_DIR, path);
  if (!file.startsWith(STATIC_DIR)) return res.writeHead(403).end();

  try {
    if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
  } catch {
    file = join(STATIC_DIR, 'index.html');
  }

  try {
    const data = await readFile(file);
    const immutable = file.includes(`${STATIC_DIR}assets/`);
    res.writeHead(200, {
      'content-type': MIME[extname(file)] ?? 'application/octet-stream',
      // файлы с хешем в имени кэшируем надолго, index.html — никогда
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch {
    res.writeHead(404).end('not found');
  }
}

const server = createServer((req, res) => {
  const url = req.url ?? '/';
  const handler = url.startsWith('/api/world')
    ? handleWorld
    : url.startsWith('/api/hearts')
    ? handleApi
    : url.startsWith('/api/share')
      ? handleShare
      : url.startsWith('/telegram/webhook')
        ? handleWebhook
        : handleStatic;
  handler(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
});

async function shutdown() {
  // fly.io останавливает машину сигналом — успеваем сохранить счётчик.
  if (saveTimer) clearTimeout(saveTimer);
  if (worldTimer) clearTimeout(worldTimer);
  await save().catch((e) => console.error('save failed', e));
  await saveWorld();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await load();
server.listen(PORT, () => {
  console.log(`listening on :${PORT}`);
  // Бот настраивается после старта: вебхук на этот же сервер должен уже отвечать.
  setupBot().catch((e) => console.error('bot setup failed:', e.message));
});
