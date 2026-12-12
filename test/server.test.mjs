// Сервер целиком: настоящая проверка подписи initData, как в Telegram.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TOKEN = '123:test-token';
const PORT = 18000 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = mkdtempSync(join(tmpdir(), 'purpu-'));
let proc;

function initData(userId, ageS = 0) {
  const params = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000) - ageS), user: JSON.stringify({ id: userId, first_name: 'Тест' }) });
  const check = [...params.entries()].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  params.set('hash', createHmac('sha256', secret).update(check).digest('hex'));
  return params.toString();
}

const call = async (path, user, body) => {
  const res = await fetch(BASE + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', 'x-init-data': user ? initData(user) : '' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
};

const BROKEN = '{"version":1,"sectors":[{"id":0,"owner":"pupu"'; // обрезанный файл

async function startServer(dir, port) {
  const p = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, BOT_TOKEN: TOKEN, PUPU_ID: '111', DENKO_ID: '222', TELEGRAM_API: 'http://127.0.0.1:9', PUBLIC_URL: '' },
    stdio: 'pipe',
  });
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(`http://127.0.0.1:${port}/api/hearts`);
      return p;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  p.kill();
  throw new Error('server did not start');
}

before(async () => {
  proc = await startServer(dataDir, PORT);
});

after(() => {
  proc?.kill();
  rmSync(dataDir, { recursive: true, force: true });
});

test('подпись initData опознаёт игроков, остальные — гости', async () => {
  assert.equal((await call('/api/world', 111)).data.me, 'pupu');
  assert.equal((await call('/api/world', 222)).data.me, 'denko');
  assert.equal((await call('/api/world', 333)).data.me, null);
  assert.equal((await call('/api/world')).data.me, null);
});

test('гость не может ходить, подделка подписи не проходит', async () => {
  assert.equal((await call('/api/world/capture', 333, { sector: 0, question: { bankId: 'q1' }, answer: 'x' })).status, 403);
  const forged = await fetch(`${BASE}/api/world/capture`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-init-data': initData(111).replace('111', '222') },
    body: JSON.stringify({ sector: 0, question: { bankId: 'q1' }, answer: 'x' }),
  });
  assert.equal(forged.status, 403);
});

test('ход Пупу виден Денко без ответа', async () => {
  const r = await call('/api/world/capture', 111, { sector: 3, question: { bankId: 'q5' }, answer: 'Секретный-ответ' });
  assert.equal(r.status, 200);
  assert.equal(r.data.world.sectors[3].owner, 'pupu');
  const asDenko = await call('/api/world', 222);
  assert.equal(asDenko.data.sectors[3].owner, 'pupu');
  assert.ok(!JSON.stringify(asDenko.data).includes('Секретный-ответ'));
  const again = await call('/api/world/capture', 222, { sector: 3, question: { bankId: 'q6' }, answer: 'y' });
  assert.equal(again.status, 409);
  assert.equal(again.data.error, 'not_neutral');
});

test('устаревшая подпись initData и имена из прототипа не проходят', async () => {
  const old = await fetch(`${BASE}/api/world`, { headers: { 'x-init-data': initData(111, 2 * 24 * 3600) } });
  assert.equal((await old.json()).me, null);
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.equal((await call(`/api/world/${name}`, 111, {})).status, 404, name);
  }
});

test('повреждённый world.json не затирается пустой планетой', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'purpu-bad-'));
  writeFileSync(join(dir, 'world.json'), BROKEN);
  const port = PORT + 1000;
  const p = await startServer(dir, port);
  try {
    const bad = readdirSync(dir).find((f) => f.startsWith('world.json.bad-'));
    assert.ok(bad, 'копия повреждённого файла отложена');
    assert.equal(readFileSync(join(dir, bad), 'utf8'), BROKEN);
  } finally {
    p.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('правка ответа и банк вопросов через сервер', async () => {
  const r = await call('/api/world/capture', 222, { sector: 20, question: { bankId: 'q20' }, answer: 'Первый' });
  assert.equal(r.status, 200);
  const e = await call('/api/world/edit', 222, { sector: 20, answer: 'Второй' });
  assert.equal(e.status, 200);
  assert.equal(e.data.world.sectors[20].myAnswer, 'Второй');
  assert.equal((await call('/api/world/edit', 111, { sector: 20, answer: 'чужой' })).status, 409);
  assert.ok(!JSON.stringify((await call('/api/world', 111)).data).includes('Второй'));
  const h = await call('/api/world/bank', 111, { bankId: 'q30', hidden: true });
  assert.deepEqual(h.data.world.hiddenBankIds, ['q30']);
  assert.equal((await call('/api/world/bank', 333, { bankId: 'q31' })).status, 403);
  await call('/api/world/bank', 222, { bankId: 'q30', hidden: false });
  assert.deepEqual((await call('/api/world', 111)).data.hiddenBankIds, []);
});
