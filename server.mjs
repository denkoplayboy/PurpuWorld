// Мини-сервер: отдаёт собранное приложение из dist/ и хранит общий счётчик сердечек.
// Без зависимостей, только стандартная библиотека Node.
import { createServer } from 'node:http';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile, writeFile, rename, mkdir, stat } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';

const PORT = Number(process.env.PORT ?? 8080);
const DATA_DIR = process.env.DATA_DIR ?? './data';
const DATA_FILE = join(DATA_DIR, 'hearts.json');
const STATIC_DIR = new URL('./dist/', import.meta.url).pathname;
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

let hearts = 0;
let saveTimer = null;

async function load() {
  await mkdir(DATA_DIR, { recursive: true });
  try {
    const data = JSON.parse(await readFile(DATA_FILE, 'utf8'));
    if (Number.isSafeInteger(data.hearts) && data.hearts >= 0) hearts = data.hearts;
  } catch {
    // файла ещё нет — начинаем с нуля
  }
  console.log(`hearts loaded: ${hearts}`);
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
  return params;
}

// Без токена принимаем нажатия от всех, с токеном — только из Telegram.
function isAllowedInitData(initData) {
  return !BOT_TOKEN || verifyInitData(initData) !== null;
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
    description: 'Отправить мини приложение в чат',
    caption: '🪐 PurpuWorld\nВедутся работы',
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
      results: [shareResult('purpuworld')],
      cache_time: 300,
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
  const userId = params ? JSON.parse(params.get('user') ?? '{}').id : undefined;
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
  const handler = url.startsWith('/api/hearts')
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
  await save().catch((e) => console.error('save failed', e));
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
