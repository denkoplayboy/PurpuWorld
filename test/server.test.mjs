// Сервер целиком: настоящая проверка подписи initData, как в Telegram.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { IQ_ROUNDS } from '../shared/iq.mjs';
import { createServer } from 'node:http';
import { mkdirSync, rmdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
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

// Остановить сервер и дождаться выхода: иначе он может дописать файл, пока каталог уже удаляется.
const stop = (p) => (p.exitCode !== null || p.signalCode !== null ? Promise.resolve() : new Promise((r) => (p.once('exit', r), p.kill())));

async function startServer(dir, port, env = {}) {
  const p = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, BOT_TOKEN: TOKEN, PUPU_ID: '111', DENKO_ID: '222', TELEGRAM_API: 'http://127.0.0.1:9', PUBLIC_URL: '', ...env },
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

after(async () => {
  if (proc) await stop(proc);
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

test('ход Ани виден Денко без ответа', async () => {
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
  // не гость и не подделка, а слишком давно открытое приложение: клиент попросит открыть его заново
  assert.equal(old.status, 401);
  assert.equal((await old.json()).error, 'expired');
  const hearts = await fetch(`${BASE}/api/hearts`, { method: 'POST', body: JSON.stringify({ count: 1, initData: initData(111, 2 * 24 * 3600) }) });
  assert.equal(hearts.status, 401);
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
    await stop(p);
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

test('бот: команда даёт ссылку на мини приложение, «Отправить в чат» — только счёт секторов', async () => {
  // Поддельный Bot API: запоминаем вызовы и отвечаем как Telegram.
  const calls = [];
  const api = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const method = req.url.split('/').pop();
    calls.push({ method, params: JSON.parse(body || '{}') });
    const result = method === 'getMe' ? { username: 'purpu_bot' } : method === 'getWebhookInfo' ? { url: '' } : method === 'savePreparedInlineMessage' ? { id: 'prep1' } : true;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result }));
  });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(join(tmpdir(), 'purpu-bot-'));
  const port = PORT + 2000;
  const p = await startServer(dir, port, { TELEGRAM_API: `http://127.0.0.1:${api.address().port}`, PUBLIC_URL: 'https://planet.example', APP_SHORT_NAME: 'world' });
  const base = `http://127.0.0.1:${port}`;
  const hook = (update, secret = createHash('sha256').update(TOKEN).digest('hex').slice(0, 64)) =>
    fetch(`${base}/telegram/webhook`, { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': secret }, body: JSON.stringify(update) });
  try {
    for (let i = 0; i < 50 && !calls.some((c) => c.method === 'setWebhook'); i++) await new Promise((r) => setTimeout(r, 50));
    const byName = (m) => calls.find((c) => c.method === m)?.params;
    assert.deepEqual(byName('setWebhook').allowed_updates, ['inline_query', 'message']);
    assert.equal(byName('setChatMenuButton').menu_button.web_app.url, 'https://planet.example');
    assert.equal(byName('setMyCommands').commands[0].command, 'planet');

    // секретный ответ Ани не должен попасть ни в одно сообщение
    const headers = { 'content-type': 'application/json', 'x-init-data': initData(111) };
    await fetch(`${base}/api/world/capture`, { method: 'POST', headers, body: JSON.stringify({ sector: 7, question: { custom: 'Тайна?' }, answer: 'Сокровище' }) });

    const dm = await (await hook({ message: { text: '/planet', chat: { id: 5, type: 'private' } } })).json();
    assert.equal(dm.method, 'sendMessage');
    assert.equal(dm.chat_id, 5);
    assert.match(dm.text, /https:\/\/t\.me\/purpu_bot\/world/);
    assert.equal(dm.reply_markup.inline_keyboard[0][0].web_app.url, 'https://planet.example');
    const group = await (await hook({ message: { text: '/planet@purpu_bot', chat: { id: -9, type: 'group' } } })).json();
    assert.equal(group.reply_markup.inline_keyboard[0][0].url, 'https://t.me/purpu_bot/world');
    // чужая команда и обычный текст — без ответа
    assert.equal((await hook({ message: { text: '/planet@other_bot', chat: { id: -9, type: 'group' } } })).status, 200);
    assert.equal(await (await hook({ message: { text: 'привет', chat: { id: 5, type: 'private' } } })).text(), '');
    assert.equal((await hook({ message: { text: '/planet', chat: { id: 5 } } }, 'x'.repeat(64))).status, 403);

    const inline = await (await hook({ inline_query: { id: 'iq', from: { id: 333 } } })).json();
    const caption = inline.results[0].caption;
    assert.match(caption, /Аня — 1 сектор\n💚 Денко — 0 секторов\n⚪ Свободно — 121 из 122/);
    const share = await fetch(`${base}/api/share`, { method: 'POST', headers, body: JSON.stringify({ initData: initData(111) }) });
    assert.equal((await share.json()).id, 'prep1');
    assert.equal(byName('savePreparedInlineMessage').result.caption, caption);
    for (const text of [caption, dm.text]) {
      assert.ok(!text.includes('Сокровище') && !text.includes('Тайна'));
      assert.ok(!text.includes('заняла'), 'журнала событий в сообщении нет');
    }
  } finally {
    await stop(p);
    api.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('бот: зажал сердечко — второму сразу сообщение с фразой и кнопкой на «Сердечки»; без повторов и спама', async () => {
  const sent = [];
  const api = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const method = req.url.split('/').pop();
    if (method === 'sendMessage') sent.push({ ...JSON.parse(body), t: Date.now() });
    const result = method === 'getMe' ? { username: 'purpu_bot' } : method === 'getWebhookInfo' ? { url: '' } : true;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, result }));
  });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  const dir = mkdtempSync(join(tmpdir(), 'purpu-nudge-'));
  const port = PORT + 3000;
  const p = await startServer(dir, port, { TELEGRAM_API: `http://127.0.0.1:${api.address().port}`, PUBLIC_URL: 'https://planet.example', NUDGE_COOLDOWN_MS: '1500' });
  const hold = (user, holding, seq) =>
    fetch(`http://127.0.0.1:${port}/api/hearts/hold`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-init-data': initData(user) },
      body: JSON.stringify({ holding, sid: `s${user}`, seq }),
    });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (n) => {
    for (let i = 0; i < 40 && sent.length < n; i++) await wait(25);
  };
  try {
    // Аня зажала — Денко (id 222) сразу получает сообщение про Аню
    const t0 = Date.now();
    await hold(111, true, 1);
    await until(1);
    assert.equal(sent.length, 1);
    assert.ok(sent[0].t - t0 < 1000, 'сразу, а не по таймеру');
    assert.equal(String(sent[0].chat_id), '222');
    assert.match(sent[0].text, /Аня|Ани|Ане/);
    assert.doesNotMatch(sent[0].text, /Денко/);
    assert.deepEqual(sent[0].reply_markup.inline_keyboard[0][0].web_app, { url: 'https://planet.example/?tab=hearts' });
    // «всё ещё держу» раз в секунду — не новое сообщение
    await hold(111, true, 2);
    // Денко зажал, когда Аня уже держит: 2/2 сразу, писать ей незачем
    await hold(222, true, 1);
    await wait(200);
    assert.equal(sent.length, 1);
    await hold(222, false, 2);
    // отпустила и сразу зажала снова — в пределах паузы молчим
    await hold(111, false, 3);
    await hold(111, true, 4);
    await wait(200);
    assert.equal(sent.length, 1, 'не спамим');
    await hold(111, false, 5);
    // Денко зажал один — Ане (id 111) сообщение про Денко
    await hold(222, true, 3);
    await until(2);
    assert.equal(String(sent[1].chat_id), '111');
    assert.match(sent[1].text, /Денко/);
    await hold(222, false, 4);
    // после паузы Аня снова зовёт — уже другой фразой
    await wait(1600);
    await hold(111, true, 6);
    await until(3);
    assert.equal(String(sent[2].chat_id), '222');
    assert.notEqual(sent[2].text, sent[0].text);
    // гость не зовёт никого
    await hold(333, true, 1);
    await wait(200);
    assert.equal(sent.length, 3);
  } finally {
    await stop(p);
    api.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('опрос мира: без изменений — 304 без тела; метка у каждого своя', async () => {
  const first = await fetch(`${BASE}/api/world`, { headers: { 'x-init-data': initData(111) } });
  const tag = first.headers.get('etag');
  assert.ok(tag);
  const same = await fetch(`${BASE}/api/world`, { headers: { 'x-init-data': initData(111), 'if-none-match': tag } });
  assert.equal(same.status, 304);
  assert.equal((await same.text()).length, 0);
  // Денко с меткой Ани получает свой вид целиком
  const other = await fetch(`${BASE}/api/world`, { headers: { 'x-init-data': initData(222), 'if-none-match': tag } });
  assert.equal(other.status, 200);
  // после хода метка меняется
  await call('/api/world/compat', 111, { id: 'c4', value: 3 });
  const after = await fetch(`${BASE}/api/world`, { headers: { 'x-init-data': initData(111), 'if-none-match': tag } });
  assert.equal(after.status, 200);
});

test('тесты через сервер: ответ второго скрыт до своего, гость тестов не видит и не отвечает', async () => {
  const a = await call('/api/world/compat', 111, { id: 'c2', value: 1, guess: 0 });
  assert.equal(a.status, 200);
  assert.deepEqual(a.data.world.tests.compat.mine.c2, 1);
  assert.deepEqual((await call('/api/world', 222)).data.tests.compat.theirs, {});
  const b = await call('/api/world/compat', 222, { id: 'c2', value: 4, guess: 1 });
  assert.equal(b.data.world.tests.compat.theirs.c2, 1);
  assert.equal((await call('/api/world/compat', 111, { id: 'c2', value: 2, guess: 0 })).data.error, 'answer_locked');
  assert.equal((await call('/api/world')).data.tests, null);
  assert.equal((await call('/api/world/compat', 333, { id: 'c1', value: 1, guess: 1 })).status, 403);
  // дилемма целиком: разные выборы → предложение → «да»
  await call('/api/world/dilemma', 111, { id: 'd5', option: 0, why: 'не люблю ложиться в ссоре' });
  await call('/api/world/dilemma', 222, { id: 'd5', option: 1 });
  await call('/api/world/propose', 222, { id: 'd5', text: '15 минут на главное' });
  const ok = await call('/api/world/respond', 111, { id: 'd5', ok: true });
  assert.equal(ok.data.world.tests.dilemmas.d5.status, 'done');
  assert.equal(ok.data.world.tests.dilemmas.d5.result.text, '15 минут на главное');
});

test('«Кто из нас?» через сервер: выбор второго скрыт, пока не выбрал сам; гость не играет', async () => {
  const start = await call('/api/world/who-next', 111, {});
  const id = start.data.world.tests.who.cur.id;
  assert.match(id, /^w\d+$/);
  await call('/api/world/who', 111, { id, pick: 'denko' });
  const seen = (await call('/api/world', 222)).data.tests.who;
  assert.deepEqual(seen.cur, { id, mine: null, theirs: true });
  assert.doesNotMatch(JSON.stringify(seen), /picks/);
  const done = await call('/api/world/who', 222, { id, pick: 'denko' });
  assert.deepEqual([done.data.world.tests.who.last.pupu, done.data.world.tests.who.last.denko], ['denko', 'denko']);
  assert.equal((await call('/api/world/who', 222, { id, pick: 'pupu' })).data.error, 'who_moved');
  assert.equal((await call('/api/world/who-next', 333, {})).status, 403);
  // оба жмут «Дальше» — вопрос один и тот же
  const n1 = await call('/api/world/who-next', 222, {});
  const n2 = await call('/api/world/who-next', 111, {});
  assert.equal(n1.data.world.tests.who.cur.id, n2.data.world.tests.who.cur.id);
  assert.notEqual(n1.data.world.tests.who.cur.id, id);
});

test('ход приходит второму по живому каналу сразу; метка из ответа на ход избавляет от лишней загрузки', async () => {
  const live = (await call('/api/live')).data;
  const waiting = call(`/api/live?v=${encodeURIComponent(live.v)}`);
  const t0 = Date.now();
  const res = await call('/api/world/compat', 222, { id: 'c3', value: 2 });
  const woke = await waiting;
  assert.ok(Date.now() - t0 < 1500, 'долгий запрос не ждёт до конца');
  assert.equal(woke.data.rev, res.data.rev);
  assert.ok(woke.data.rev > live.rev);
  // клиент берёт метку из ответа на ход — следующий опрос получает 304
  const again = await fetch(`${BASE}/api/world`, { headers: { 'x-init-data': initData(222), 'if-none-match': res.data.tag } });
  assert.equal(again.status, 304);
});

test('«Битва умов» будит второго по живому каналу, а разбор раунда только читает', async () => {
  const round = IQ_ROUNDS[0].id;
  const live = (await call('/api/live')).data;
  const waiting = call(`/api/live?v=${encodeURIComponent(live.v)}`);
  const t0 = Date.now();
  const start = await call('/api/world/iqstart', 111, { round });
  assert.equal(start.status, 200);
  const woke = await waiting;
  assert.ok(Date.now() - t0 < 1500, 'второй узнаёт сразу');
  assert.equal(woke.data.rev, start.data.rev);
  // разбор закрыт, пока раунд не прошли оба, и номер хода от него не растёт
  const review = await call('/api/world/iqreview', 111, { round });
  assert.equal(review.status, 409);
  assert.equal((await call('/api/live')).data.rev, start.data.rev);
  const ans = await call('/api/world/iqanswer', 111, { round, n: 0, pick: null });
  assert.equal(ans.status, 200);
  assert.equal(ans.data.rev, start.data.rev + 1);
  assert.equal((await call('/api/world', 222)).data.tests.iq[round].theirN, 1);
});

test('совместное сердечко: 0/2 → 1/2 → 2/2 → 1/2; опоздавший запрос не перебивает новый; гость не держит', async () => {
  const hold = (user, holding, sid, seq) => call('/api/hearts/hold', user, { holding, sid, seq });
  const s0 = (await call('/api/live')).data;
  assert.equal(s0.count, 0);
  const waiting = call(`/api/live?v=${encodeURIComponent(s0.v)}`);
  const a = await hold(111, true, 'phone-a', 1);
  assert.deepEqual([a.status, a.data.count, a.data.holding], [200, 1, { pupu: true, denko: false }]);
  assert.equal((await waiting).data.count, 1, 'второй узнаёт сразу');
  const b = await hold(222, true, 'phone-b', 1);
  assert.deepEqual([b.data.count, b.data.holding], [2, { pupu: true, denko: true }]);
  await new Promise((r) => setTimeout(r, 120));
  assert.ok((await call('/api/live')).data.together >= 100, 'сервер считает, сколько держат вместе');
  // «держу», обогнанный «отпустил» с того же телефона, ничего не меняет
  const late = await hold(111, false, 'phone-a', 0);
  assert.equal(late.data.count, 2);
  const off = await hold(111, false, 'phone-a', 2);
  assert.deepEqual([off.data.count, off.data.holding, off.data.together], [1, { pupu: false, denko: true }, 0]);
  assert.equal((await hold(333, true, 'guest', 1)).status, 403);
  assert.equal((await call('/api/hearts/hold', null, { holding: true })).status, 403);
  // подпись старше суток — не гость, а 401: клиент попросит открыть приложение заново; «держу» не засчитано
  const stale = await fetch(`${BASE}/api/hearts/hold`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-init-data': initData(111, 2 * 24 * 3600) },
    body: JSON.stringify({ holding: true, sid: 'old', seq: 1 }),
  });
  assert.equal(stale.status, 401);
  assert.equal((await stale.json()).error, 'expired');
  assert.equal((await call('/api/live')).data.count, 1);
  await hold(222, false, 'phone-b', 2);
  assert.equal((await call('/api/live')).data.count, 0);
});

test('совместное сердечко не залипает: без подтверждения «держу» снимается само, ждущий узнаёт сразу', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'purpu-hold-'));
  const port = PORT + 7;
  const p = await startServer(dir, port, { HOLD_TTL_MS: '400', LIVE_WAIT_MS: '700' });
  const at = (path, user, body) =>
    fetch(`http://127.0.0.1:${port}${path}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-init-data': user ? initData(user) : '' }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json());
  try {
    const held = await at('/api/hearts/hold', 111, { holding: true, sid: 'x', seq: 1 });
    assert.equal(held.count, 1);
    const t0 = Date.now();
    const gone = await at(`/api/live?v=${encodeURIComponent(held.v)}`); // пропала сеть: подтверждений больше нет
    assert.equal(gone.count, 0);
    assert.ok(Date.now() - t0 >= 300 && Date.now() - t0 < 700, `снялось через ${Date.now() - t0} мс`);
    // без перемен долгий запрос отвечает сам, с той же меткой
    const t1 = Date.now();
    const idle = await at(`/api/live?v=${encodeURIComponent(gone.v)}`);
    assert.equal(idle.v, gone.v);
    assert.ok(Date.now() - t1 >= 650);
    // подтверждения идут — держит дольше срока
    await at('/api/hearts/hold', 222, { holding: true, sid: 'y', seq: 1 });
    for (let i = 2; i <= 4; i++) {
      await new Promise((r) => setTimeout(r, 250));
      await at('/api/hearts/hold', 222, { holding: true, sid: 'y', seq: i });
    }
    assert.equal((await at('/api/live')).holding.denko, true);
  } finally {
    await stop(p);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('статика: сжатие и проверка по ETag', { skip: !existsSync(new URL('../dist/index.html', import.meta.url)) && 'нет dist/ (сначала npm run build)' }, async () => {
  const res = await fetch(`${BASE}/`, { headers: { 'accept-encoding': 'br' } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-encoding'), 'br');
  assert.equal(res.headers.get('cache-control'), 'no-cache');
  assert.match(await res.text(), /<div id="scene"/);
  const again = await fetch(`${BASE}/`, { headers: { 'if-none-match': res.headers.get('etag') } });
  assert.equal(again.status, 304);
  // неизвестный путь — та же страница приложения
  assert.equal((await fetch(`${BASE}/какой-то/путь`)).status, 200);
});

test('сердечки: повреждённый файл откладывается в копию, целый при остановке не переписывается', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'purpu-hearts-'));
  const file = join(dir, 'hearts.json');
  writeFileSync(file, '{"hearts": 12');
  let p = await startServer(dir, PORT + 3000);
  try {
    const bad = readdirSync(dir).find((f) => f.startsWith('hearts.json.bad-'));
    assert.ok(bad);
    assert.equal(readFileSync(join(dir, bad), 'utf8'), '{"hearts": 12');
    await stop(p);
    writeFileSync(file, '{ "hearts": 77 }');
    p = await startServer(dir, PORT + 3000);
    assert.equal((await (await fetch(`http://127.0.0.1:${PORT + 3000}/api/hearts`)).json()).hearts, 77);
    await stop(p);
    assert.equal(readFileSync(file, 'utf8'), '{ "hearts": 77 }');
  } finally {
    await stop(p);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('после временной ошибки запись повторяется без второго нажатия', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'purpu-retry-'));
  const tmp = join(dir, 'hearts.json.tmp');
  const file = join(dir, 'hearts.json');
  mkdirSync(tmp); // временно блокируем создание файла
  const port = PORT + 4000;
  const p = await startServer(dir, port);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/hearts`, {
      method: 'POST', body: JSON.stringify({ count: 3, initData: initData(111) }),
    });
    assert.equal(res.status, 200);
    await new Promise((r) => setTimeout(r, 850));
    assert.equal(existsSync(file), false);
    rmdirSync(tmp);
    for (let i = 0; i < 50 && !existsSync(file); i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).hearts, 3);
  } finally {
    await stop(p);
    rmSync(dir, { recursive: true, force: true });
  }
});
