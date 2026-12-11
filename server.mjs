// Мини-сервер: отдаёт собранное приложение из dist/ и хранит общий счётчик сердечек.
// Без зависимостей, только стандартная библиотека Node.
import { createServer } from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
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

function isValidInitData(initData) {
  if (!BOT_TOKEN) return true;
  if (typeof initData !== 'string' || !initData) return false;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return false;
  params.delete('hash');
  const checkString = [...params.entries()]
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  const expected = createHmac('sha256', secret).update(checkString).digest();
  const given = Buffer.from(hash, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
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
    if (!isValidInitData(body.initData)) return sendJson(res, 403, { error: 'forbidden' });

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
  const handler = req.url?.startsWith('/api/hearts') ? handleApi : handleStatic;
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
server.listen(PORT, () => console.log(`listening on :${PORT}`));
