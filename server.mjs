// Мини-сервер: отдаёт собранное приложение из dist/, хранит общий счётчик сердечек и мир планеты.
// Без зависимостей, только стандартная библиотека Node.
import { createServer } from 'node:http';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile, rename, mkdir, stat, open, readdir } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, gzip, gzipSync, constants as zlib } from 'node:zlib';
import {
  createWorld, reviveWorld, viewFor, captureNeutral, guess, answerPending, editAnswer, setBankHidden, setLook, planetSummary, expireAwaiting,
  compatAnswer, dilemmaPick, dilemmaPropose, dilemmaRespond, dilemmaYield, dilemmaRedo, iqStart, iqAnswer, iqReview, expireIq,
  whoAnswer, whoNext, whoNewGame, GameError, PLAYERS, NAMES,
} from './shared/game.mjs';
import { makeNudger } from './shared/nudges.mjs';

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
// Команды бота, на которые он присылает ссылку на мини приложение.
const APP_COMMANDS = ['start', 'planet', 'app'];
// Совместное сердечко: пока палец на сердечке, клиент раз в секунду подтверждает «держу». Без подтверждения
// дольше HOLD_TTL_MS сервер сам считает, что отпустили (пропала сеть, закрыли приложение) — «держу» не залипает.
const HOLD_TTL_MS = Number(process.env.HOLD_TTL_MS) || 3000;
// Сколько живой запрос ждёт перемен, прежде чем ответить «ничего нового» (меньше таймаутов прокси).
const LIVE_WAIT_MS = Number(process.env.LIVE_WAIT_MS) || 25_000;
const MAX_WAITERS = 200;
// Зажал сердечко — бот сразу пишет второму («Аня скучает по тебе 💜»). Не чаще раза в NUDGE_COOLDOWN_MS от каждого,
// чтобы «зажал — отпустил — зажал» не превращалось в поток сообщений.
const NUDGE_COOLDOWN_MS = Number(process.env.NUDGE_COOLDOWN_MS ?? 60_000);

/**
 * JSON-файл на томе: чтение с защитой от порчи и запись по очереди через временный файл.
 * - нет файла — начинаем с пустого; есть, но не читается — не пишем поверх, пока человек не разберётся;
 * - содержимое повреждено — откладываем копию .bad-<время>, а не стираем молча;
 * - пока ничего не менялось, файл не перезаписываем (в том числе при остановке машины).
 */
function jsonFile(file, snapshot, delay) {
  let timer = null;
  let retryMs = 1000;
  let dirty = false;
  let readOnly = false;
  let writing = Promise.resolve(); // две записи в один .tmp не должны перемешаться

  async function write() {
    if (!dirty || readOnly) return;
    dirty = false;
    const tmp = `${file}.tmp`;
    const fh = await open(tmp, 'w');
    try {
      await fh.writeFile(JSON.stringify(snapshot()));
      await fh.sync(); // данные на диске до rename: иначе после сбоя можно получить пустой файл
    } finally {
      await fh.close();
    }
    await rename(tmp, file);
    retryMs = 1000;
  }

  function flush() {
    clearTimeout(timer);
    timer = null;
    writing = writing.then(write).catch((e) => {
      dirty = true;
      // При временной ошибке диска повторяем запись, даже если новых ходов нет.
      timer ??= setTimeout(flush, retryMs).unref();
      retryMs = Math.min(30000, retryMs * 2);
      console.error(`${file}: не сохранилось`, e);
    });
    return writing;
  }

  return {
    flush,
    schedule() {
      dirty = true;
      timer ??= setTimeout(flush, delay);
    },
    /** apply получает разобранный JSON и бросает ошибку, если содержимое не годится. */
    async load(apply) {
      let text;
      try {
        text = await readFile(file, 'utf8');
      } catch (e) {
        if (e.code !== 'ENOENT') {
          readOnly = true;
          console.error(`${file} не читается, сохранение выключено:`, e.message);
        }
        return;
      }
      try {
        apply(JSON.parse(text));
      } catch (e) {
        const bad = `${file}.bad-${Date.now()}`;
        await rename(file, bad).catch(() => (readOnly = true));
        console.error(`${file} повреждён (${e.message}), копия: ${bad}`);
      }
    },
  };
}

let hearts = 0;
let world = createWorld();
const heartsFile = jsonFile(DATA_FILE, () => ({ hearts }), 500);
const worldFile = jsonFile(WORLD_FILE, () => world, 300);

async function load() {
  await mkdir(DATA_DIR, { recursive: true });
  await heartsFile.load((data) => {
    if (!Number.isSafeInteger(data?.hearts) || data.hearts < 0) throw new Error('нет числа hearts');
    hearts = data.hearts;
  });
  await worldFile.load((data) => {
    if (!Array.isArray(data?.sectors)) throw new Error('нет списка секторов');
    world = reviveWorld(data);
  });
  console.log(`hearts loaded: ${hearts}`);
  if (BOT_TOKEN && (!PUPU_ID || !DENKO_ID)) console.warn('PUPU_ID или DENKO_ID не заданы: играть никто не сможет');
  console.log(`world loaded: ${world.sectors.filter((s) => s.owner).length} sectors owned`);
}

// Подпись настоящая, но ей больше суток: приложение просто долго открыто. Это не гость и не подделка — клиенту
// говорим об этом отдельно (401), чтобы он попросил открыть приложение заново, а не превращал игрока в гостя.
const EXPIRED = Symbol('expired');
const EXPIRED_BODY = { error: 'expired', message: 'Приложение открыто больше суток. Закрой его и открой заново' };

// Проверяет подпись initData от Telegram. Возвращает параметры, EXPIRED или null, если подпись неверна.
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
  if (!Number.isFinite(authDate)) return null;
  if (Date.now() / 1000 - authDate > INIT_DATA_TTL_S) return EXPIRED;
  return params;
}

function playerById(id) {
  const key = String(id ?? '');
  if (key && key === PUPU_ID) return 'pupu';
  if (key && key === DENKO_ID) return 'denko';
  return null;
}

// Кто прислал запрос: 'pupu', 'denko', null (гость) или EXPIRED.
// Без BOT_TOKEN (локальная разработка) подписи проверить нельзя, поэтому игрока выбирают заголовком x-dev-as.
function identify(req) {
  if (!BOT_TOKEN) {
    // Защита от забытого BOT_TOKEN на проде: там x-dev-as не работает.
    if (process.env.NODE_ENV === 'production' || process.env.FLY_APP_NAME) return null;
    const as = req.headers['x-dev-as'];
    return as === 'pupu' || as === 'denko' ? as : null;
  }
  const params = verifyInitData(req.headers['x-init-data']);
  if (!params || params === EXPIRED) return params;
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

/** Ссылка на мини приложение; start — куда открыть (например, 'hearts'), приходит клиенту в start_param. */
function appLink(start = '') {
  return APP_SHORT_NAME
    ? `https://t.me/${botUsername}/${APP_SHORT_NAME}${start ? `?startapp=${start}` : ''}`
    : `https://t.me/${botUsername}?startapp${start ? `=${start}` : ''}`;
}

// Сообщение, которое уходит в чат: картинка, счёт секторов прямо сейчас и кнопка, открывающая мини приложение.
// Счёт и так виден любому гостю планеты, поэтому одинаков для всех (инлайн-режим доступен любому в Telegram).
function shareResult(id) {
  const image = `${PUBLIC_URL}/share.jpg`;
  return {
    type: 'photo',
    id,
    photo_url: image,
    thumbnail_url: image,
    photo_width: 1280,
    photo_height: 720,
    title: 'PurpuWorld',
    description: 'Планета сейчас: счёт секторов',
    caption: `🪐 PurpuWorld — планета сейчас\n\n${planetSummary(world)}`,
    // web_app-кнопки работают только в личке с ботом, поэтому в других чатах — ссылка на мини приложение.
    reply_markup: { inline_keyboard: [[{ text: 'Открыть 💜', url: appLink() }]] },
  };
}

// Ответ на /start, /planet, /app: ссылка на мини приложение. В личке — кнопка, открывающая его прямо в Telegram,
// в группах такие кнопки запрещены — там обычная ссылка.
function appMessage(chat) {
  const link = appLink();
  const button = chat.type === 'private'
    ? { text: 'Открыть планету 🪐', web_app: { url: PUBLIC_URL } }
    : { text: 'Открыть планету 🪐', url: link };
  return {
    method: 'sendMessage',
    chat_id: chat.id,
    text: `🪐 PurpuWorld — планета для двоих\n\n${planetSummary(world)}\n\nСсылка: ${link}`,
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: [[button]] },
  };
}

/** «/planet» или «/planet@имя_бота» (в группах команды приходят с именем). */
function commandOf(text) {
  const m = /^\/([a-z_]+)(?:@(\w+))?(?:\s|$)/i.exec(String(text ?? ''));
  if (!m || (m[2] && m[2].toLowerCase() !== botUsername.toLowerCase())) return null;
  return m[1].toLowerCase();
}

async function setupBot() {
  if (!BOT_TOKEN) return console.log('BOT_TOKEN not set: inline mode, sharing and bot commands are off');
  const me = await botApi('getMe', {});
  botUsername = me.username;
  console.log(`bot: @${botUsername}, app link: ${appLink()}`);
  if (!PUBLIC_URL) return console.log('PUBLIC_URL not set: webhook not configured');
  // Меню команд и кнопка «Планета» слева от поля ввода в личке с ботом — открывает мини приложение.
  await botApi('setMyCommands', { commands: [{ command: 'planet', description: 'Ссылка на планету' }] });
  await botApi('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Планета', web_app: { url: PUBLIC_URL } } });
  const url = `${PUBLIC_URL}/telegram/webhook`;
  const updates = ['inline_query', 'message'];
  const info = await botApi('getWebhookInfo', {});
  if (info.url === url && updates.every((u) => info.allowed_updates?.includes(u))) return console.log('webhook ok');
  await botApi('setWebhook', { url, secret_token: WEBHOOK_SECRET, allowed_updates: updates });
  console.log('webhook set');
}

// Запросы от Telegram: инлайн-запрос «@бот» — карточка планеты, команды — ссылка на мини приложение.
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
  if (!botUsername || !PUBLIC_URL) return res.writeHead(200).end();
  // Ответ прямо в теле ответа на вебхук — без лишнего запроса к Bot API.
  if (update.inline_query) {
    return sendJson(res, 200, {
      method: 'answerInlineQuery',
      inline_query_id: update.inline_query.id,
      results: [shareResult('purpuworld')],
      cache_time: 0,
    });
  }
  const msg = update.message;
  if (msg?.chat && APP_COMMANDS.includes(commandOf(msg.text))) return sendJson(res, 200, appMessage(msg.chat));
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
  if (params === EXPIRED) return sendJson(res, 401, EXPIRED_BODY);
  let userId;
  try {
    userId = params ? JSON.parse(params.get('user') ?? '{}').id : undefined;
  } catch {
    userId = undefined;
  }
  if (!userId) return sendJson(res, 403, { error: 'forbidden' });

  const prepared = await botApi('savePreparedInlineMessage', {
    user_id: userId,
    result: shareResult(randomUUID()),
    allow_user_chats: true,
    allow_group_chats: true,
    allow_channel_chats: true,
  });
  return sendJson(res, 200, { id: prepared.id });
}

// Какое сжатие понимает клиент: brotli лучше, gzip — везде.
function encodingFor(req) {
  const accept = String(req?.headers['accept-encoding'] ?? '');
  return /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : '';
}

function sendJson(res, status, body, req = null, headers = {}) {
  let data = Buffer.from(JSON.stringify(body));
  const head = { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers };
  // Вид мира — десятки килобайт, а опрашивается каждые 8 секунд: gzip сжимает его в разы и почти не стоит времени.
  if (data.length > 1024 && encodingFor(req)) {
    data = gzipSync(data, { level: 5 });
    head['content-encoding'] = 'gzip';
    head.vary = 'accept-encoding';
  }
  res.writeHead(status, head);
  res.end(data);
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
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path === '/api/hearts/hold') return handleHold(req, res);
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
    // Без токена принимаем нажатия от всех, с токеном — только из Telegram.
    const who = BOT_TOKEN ? verifyInitData(body.initData) : true;
    if (who === EXPIRED) return sendJson(res, 401, EXPIRED_BODY);
    if (!who) return sendJson(res, 403, { error: 'forbidden' });

    hearts += count;
    heartsFile.schedule();
    liveChanged();
    return sendJson(res, 200, { hearts });
  }

  res.writeHead(405).end();
}

// ───────── живой канал ─────────
// Один долгий запрос GET /api/live?v=<метка> на открытое приложение: сервер отвечает сразу, если с метки что-то
// поменялось, иначе ждёт перемен до LIVE_WAIT_MS. Перемены — сердечки, кто держит сердечко, и ход в мире (rev):
// по нему клиент сразу забирает свежий вид мира обычным GET /api/world (с ETag). Всё это — только в памяти.
const BOOT = randomUUID().slice(0, 8); // после перезапуска сервера старые метки не совпадут ни с одной новой
let liveSeq = 0;
let rev = 0; // номер хода в мире: растёт после каждого успешного действия
const holds = { pupu: 0, denko: 0 }; // до какого момента человек держит сердечко (0 — не держит)
const holdMark = { pupu: null, denko: null }; // последний принятый запрос { sid, seq }: опоздавший не перебьёт новый
let togetherSince = 0; // с какого момента держат оба
let holdTimer = null;
const waiters = new Set();

function liveState(now = Date.now()) {
  const holding = { pupu: holds.pupu > now, denko: holds.denko > now };
  return {
    v: `${BOOT}.${liveSeq}`,
    now,
    hearts,
    rev,
    holding,
    count: Number(holding.pupu) + Number(holding.denko),
    together: togetherSince ? now - togetherSince : 0,
  };
}

function liveChanged() {
  liveSeq += 1;
  const state = liveState();
  for (const done of [...waiters]) done(state);
}

const heldKey = () => PLAYERS.map((p) => holds[p] > 0).join();

/**
 * Снять просроченные «держу», пересчитать «держат оба», завести таймер на ближайшую просрочку и, если кто-то взял
 * или отпустил сердечко, разбудить ждущих. before — кто держал до изменения.
 */
function settleHolds(now, before = heldKey()) {
  for (const p of PLAYERS) if (holds[p] && holds[p] <= now) holds[p] = 0;
  const both = holds.pupu > 0 && holds.denko > 0;
  togetherSince = both ? togetherSince || now : 0;
  clearTimeout(holdTimer);
  holdTimer = null;
  const next = Math.min(...PLAYERS.map((p) => holds[p] || Infinity));
  if (next < Infinity) holdTimer = setTimeout(() => settleHolds(Date.now()), next - now + 5);
  if (heldKey() !== before) liveChanged();
}

// Сообщение бота второму, когда один зажал сердечко. Только в личку с ботом (chat_id — его id в Telegram), фраза
// каждый раз другая (shared/nudges.mjs), кнопка открывает сразу «Сердечки». Если второй и так держит — молчим.
const nudger = makeNudger();
const lastNudge = { pupu: -Infinity, denko: -Infinity };

function nudge(from, now) {
  const to = from === 'pupu' ? 'denko' : 'pupu';
  const chatId = to === 'pupu' ? PUPU_ID : DENKO_ID;
  if (!BOT_TOKEN || !chatId || holds[to] > now || now - lastNudge[from] < NUDGE_COOLDOWN_MS) return;
  lastNudge[from] = now;
  const button = PUBLIC_URL
    ? { text: '💞 Зажать сердечко', web_app: { url: `${PUBLIC_URL}/?tab=hearts` } }
    : botUsername ? { text: '💞 Зажать сердечко', url: appLink('hearts') } : null;
  botApi('sendMessage', { chat_id: chatId, text: nudger(from), ...(button && { reply_markup: { inline_keyboard: [[button]] } }) })
    // второй ещё не нажимал /start у бота или остановил его — Telegram не даст написать первым
    .catch((e) => console.error('сообщение о сердечке не ушло:', e.message));
}

// POST /api/hearts/hold { holding, sid, seq } — «держу» / «отпустил». Только игроки (гостям — 403, старой подписи — 401).
async function handleHold(req, res) {
  if (req.method !== 'POST') return res.writeHead(405).end();
  const player = identify(req);
  if (player === EXPIRED) return sendJson(res, 401, EXPIRED_BODY);
  if (!player) return sendJson(res, 403, { error: 'forbidden', message: `Держать сердечко могут только ${NAMES.pupu} и ${NAMES.denko}` });
  let body;
  try {
    body = JSON.parse(await readBody(req, 1024));
  } catch {
    return sendJson(res, 400, { error: 'bad request' });
  }
  const now = Date.now();
  const sid = typeof body?.sid === 'string' ? body.sid.slice(0, 40) : '';
  const seq = Number.isSafeInteger(body?.seq) ? body.seq : 0;
  const mark = holdMark[player];
  // Запрос с того же устройства, но старше уже принятого (сеть переставила их местами), — не в счёт.
  if (!(sid && mark && mark.sid === sid && seq <= mark.seq)) {
    const before = heldKey();
    const was = holds[player] > now;
    holdMark[player] = { sid, seq };
    holds[player] = body?.holding === true ? now + HOLD_TTL_MS : 0;
    settleHolds(now, before);
    if (!was && holds[player]) nudge(player, now); // только что зажал — а не очередное «всё ещё держу»
  }
  return sendJson(res, 200, { ...liveState(now), waited: 0 });
}

// GET /api/live?v=<метка> — долгий запрос (см. выше). Открыт и гостям: кто держит сердечко — не секрет.
async function handleLive(req, res) {
  if (req.method !== 'GET') return res.writeHead(405).end();
  const v = new URL(req.url, 'http://localhost').searchParams.get('v') ?? '';
  const start = Date.now();
  const state = liveState(start);
  if (v !== state.v || waiters.size >= MAX_WAITERS) return sendJson(res, 200, { ...state, waited: 0 });
  const done = (s) => {
    clearTimeout(timer);
    waiters.delete(done);
    if (!res.writableEnded) sendJson(res, 200, { ...s, waited: Date.now() - start });
  };
  const timer = setTimeout(() => done(liveState()), LIVE_WAIT_MS);
  waiters.add(done);
  res.on('close', () => {
    clearTimeout(timer);
    waiters.delete(done);
  });
}

// Игра: GET /api/world — вид мира для этого человека; POST /api/world/<действие> — ход.
const ACTIONS = {
  capture: (p, b, now) => captureNeutral(world, p, b.sector, { question: b.question, answer: b.answer }, now),
  guess: (p, b, now) => guess(world, p, b.sector, b.guess, now),
  answer: (p, b, now) => answerPending(world, p, b.sector, { question: b.question, answer: b.answer }, now),
  look: (p, b) => setLook(world, p, { color: b.color, style: b.style }),
  edit: (p, b, now) => editAnswer(world, p, b.sector, b.answer, now),
  bank: (p, b) => setBankHidden(world, p, b.bankId, b.hidden !== false),
  // Тесты «Мы» и «Дилеммы»
  compat: (p, b, now) => compatAnswer(world, p, { id: b.id, value: b.value, guess: b.guess }, now),
  dilemma: (p, b, now) => dilemmaPick(world, p, { id: b.id, option: b.option, own: b.own, why: b.why }, now),
  propose: (p, b, now) => dilemmaPropose(world, p, { id: b.id, text: b.text, at: b.at }, now),
  respond: (p, b, now) => dilemmaRespond(world, p, { id: b.id, ok: b.ok, note: b.note, at: b.at }, now),
  yield: (p, b, now) => dilemmaYield(world, p, { id: b.id }, now),
  redo: (p, b, now) => dilemmaRedo(world, p, { id: b.id }, now),
  // «Битва умов»: время на вопрос считает сервер
  iqstart: (p, b, now) => iqStart(world, p, { round: b.round }, now),
  iqanswer: (p, b, now) => iqAnswer(world, p, { round: b.round, n: b.n, pick: b.pick ?? null }, now),
  iqreview: (p, b) => iqReview(world, p, { round: b.round }),
  // «Кто из нас?»
  who: (p, b, now) => whoAnswer(world, p, { id: b.id, pick: b.pick }, now),
  'who-next': (p, b, now) => whoNext(world, p, now),
  'who-new': (p, b, now) => whoNewGame(world, p, now),
};
// Действия, которые только читают мир: ни сохранять, ни будить второго незачем.
const READ_ONLY = new Set(['iqreview']);

/**
 * Метка вида мира для опроса: если с прошлого раза для этого человека ничего не поменялось, отвечаем 304 без тела —
 * клиенту не нужно ни качать, ни разбирать, ни перерисовывать. Время сервера в метку не входит.
 */
function worldTag(view) {
  const { now: _now, ...rest } = view;
  return `"w${createHash('sha1').update(JSON.stringify(rest)).digest('base64url').slice(0, 20)}"`;
}

async function handleWorld(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const player = identify(req);
  if (player === EXPIRED) return sendJson(res, 401, EXPIRED_BODY);
  const aged = [expireAwaiting(world, Date.now()), expireIq(world, Date.now())];
  if (aged.includes(true)) {
    worldFile.schedule();
    rev += 1;
    liveChanged(); // вышло время — второй увидит это сразу
  }
  if (req.method === 'GET' && url.pathname === '/api/world') {
    const view = viewFor(world, player, Date.now());
    const tag = worldTag(view);
    if (req.headers['if-none-match'] === tag) return res.writeHead(304, { etag: tag, 'cache-control': 'no-store' }).end();
    return sendJson(res, 200, view, req, { etag: tag });
  }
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
    if (!READ_ONLY.has(name)) {
      worldFile.schedule();
      rev += 1;
      liveChanged(); // второй игрок узнает о ходе сразу, а не при следующем опросе
    }
    // Вместе с результатом отдаём свежий вид мира — клиенту не нужен второй запрос. tag — его метка для опроса.
    const extra = result && 'correct' in result ? { correct: result.correct, attemptsLeft: result.attemptsLeft, blockedUntil: result.blockedUntil, need: result.need, memory: result.memory } : result?.review ? { review: result.review } : {};
    const view = viewFor(world, player, now);
    return sendJson(res, 200, { ok: true, ...extra, world: view, tag: worldTag(view), rev }, req);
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
  '.woff2': 'font/woff2',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.svg', '.json']);
const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

/**
 * Статика из памяти: файл читается и сжимается (brotli и gzip) один раз, дальше отдаётся готовым.
 * Пересобрали dist/ на ходу — по времени изменения файла кэш обновится сам.
 * У каждого файла есть ETag: index.html и картинки без хеша в имени проверяются коротким 304.
 */
const staticCache = new Map();

function loadStatic(file, info) {
  const hit = staticCache.get(file);
  if (hit && hit.mtime === info.mtimeMs && hit.size === info.size) return hit.entry;
  const entry = readFile(file).then((body) => {
    const ext = extname(file);
    const zip = COMPRESSIBLE.has(ext) && body.length > 1024;
    return {
      body,
      type: MIME[ext] ?? 'application/octet-stream',
      etag: `"${createHash('sha1').update(body).digest('base64url').slice(0, 20)}"`,
      // Сжатие не блокирует сервер: zlib работает в пуле потоков.
      br: zip ? brotli(body, { params: { [zlib.BROTLI_PARAM_QUALITY]: 11, [zlib.BROTLI_PARAM_SIZE_HINT]: body.length } }) : null,
      gzip: zip ? gzipAsync(body, { level: 9 }) : null,
    };
  });
  entry.catch(() => staticCache.delete(file));
  staticCache.set(file, { mtime: info.mtimeMs, size: info.size, entry });
  return entry;
}

async function handleStatic(req, res) {
  const url = new URL(req.url, 'http://localhost');
  let path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = join(STATIC_DIR, path);
  if (!file.startsWith(STATIC_DIR)) return res.writeHead(403).end();

  let info;
  try {
    info = await stat(file);
    if (info.isDirectory()) {
      file = join(file, 'index.html');
      info = await stat(file);
    }
  } catch {
    file = join(STATIC_DIR, 'index.html');
    info = await stat(file).catch(() => null);
  }
  if (!info) return res.writeHead(404).end('not found');

  let entry;
  try {
    entry = await loadStatic(file, info);
  } catch {
    return res.writeHead(404).end('not found');
  }
  const immutable = file.startsWith(`${STATIC_DIR}assets/`);
  const headers = {
    'content-type': entry.type,
    // файлы с хешем в имени кэшируем навсегда, остальное — с проверкой по ETag
    'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    etag: entry.etag,
  };
  if (entry.br) headers.vary = 'accept-encoding';
  if (req.headers['if-none-match'] === entry.etag) return res.writeHead(304, headers).end();
  const enc = entry.br ? encodingFor(req) : '';
  const body = enc === 'br' ? await entry.br : enc === 'gzip' ? await entry.gzip : entry.body;
  if (enc) headers['content-encoding'] = enc;
  headers['content-length'] = body.length;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

/** Прогреть кэш статики при старте, чтобы первый же запуск мини приложения получил сжатые файлы без ожидания. */
async function warmStatic(dir = STATIC_DIR) {
  for (const name of await readdir(dir).catch(() => [])) {
    const file = join(dir, name);
    const info = await stat(file).catch(() => null);
    if (!info) continue;
    if (info.isDirectory()) await warmStatic(join(file, '/'));
    else await loadStatic(file, info).then((e) => Promise.all([e.br, e.gzip])).catch(() => {});
  }
}

const server = createServer((req, res) => {
  const url = req.url ?? '/';
  const handler = url.startsWith('/api/world')
    ? handleWorld
    : url.startsWith('/api/live')
    ? handleLive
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
  await Promise.all([heartsFile.flush(), worldFile.flush()]);
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await load();
server.listen(PORT, () => {
  console.log(`listening on :${PORT}`);
  warmStatic().catch(() => {});
  // Бот настраивается после старта: вебхук на этот же сервер должен уже отвечать.
  setupBot().catch((e) => console.error('bot setup failed:', e.message));
});
