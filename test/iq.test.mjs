// «Битва умов»: банк, очки, время, секретность ответов.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createWorld, reviveWorld, viewFor, iqStart, iqAnswer, iqReview, expireIq, GameError } from '../shared/game.mjs';
import { IQ_ROUNDS, IQ_PER_ROUND, IQ_WRONG, IQ_BONUS, IQ_RIGHT, iqPoints, iqBonus } from '../shared/iq.mjs';
import { IQ_BANK } from '../shared/iq-bank.mjs';
import { F, J, turn, flip, NETS, cubeNet, xor, CLOCK } from '../shared/iq-shapes.mjs';

const T0 = 1_700_000_000_000;
const code = (fn) => { try { fn(); return 'ok'; } catch (e) { if (e instanceof GameError) return e.code; throw e; } };
const play = (w, p, round, how, t = T0, ms = 1000) => {
  for (let i = w.tests.iq[round]?.[p]?.answers.length ?? 0; i < IQ_PER_ROUND; i++) {
    iqStart(w, p, { round }, t);
    const right = IQ_BANK[round][i].right;
    iqAnswer(w, p, { round, n: i, pick: how === 'right' ? right : how === 'wrong' ? (right + 1) % 4 : null }, t + ms);
  }
};

test('банк: 10 раундов по 12, по 4 разных варианта, подсказка не выдаёт ответ', () => {
  assert.deepEqual(Object.keys(IQ_BANK).sort(), IQ_ROUNDS.map((r) => r.id).sort());
  const at = [0, 0, 0, 0];
  for (const { id } of IQ_ROUNDS) {
    assert.equal(IQ_BANK[id].length, IQ_PER_ROUND, id);
    for (const q of IQ_BANK[id]) {
      assert.equal(q.options.length, 4);
      assert.equal(new Set(q.options).size, 4, q.text);
      assert.ok(q.hint && q.text && q.why);
      assert.ok(!q.hint.toLowerCase().includes(q.options[q.right].toLowerCase()), q.hint);
      at[q.right] += 1;
    }
  }
  assert.ok(Math.min(...at) >= 20, `верные ответы распределены по местам: ${at}`);
});

test('картинки: у поворотов, развёрток, наложения и часов ровно один верный вариант', () => {
  const norm = (cells) => turn(cells, 0).map(String).sort().join('|');
  for (const shape of [F, J]) {
    const all = [0, 1, 2, 3].flatMap((k) => [norm(turn(shape, k)), norm(turn(flip(shape), k))]);
    assert.equal(new Set(all).size, 8, 'фигура без симметрии');
  }
  assert.equal(norm(turn([[0, 0], [1, 0], [0, 1]], 1)), norm([[0, 0], [1, 0], [1, 1]]), 'поворот — по часовой');
  assert.equal(cubeNet(NETS.yes), true);
  assert.ok(NETS.no.every((n) => n.length === 6 && !cubeNet(n)));
  assert.ok(cubeNet([[1, 0], [0, 1], [1, 1], [2, 1], [1, 2], [1, 3]]), 'крест складывается');
  assert.equal(xor('vhb', 'va'), 'hab');
  assert.equal((12 * 60 - (CLOCK.h * 60 + CLOCK.m)) / 60, 4 + 40 / 60);
});

test('очки: наугад невыгодно при любой скорости, размышление окупается', () => {
  for (const { limit } of IQ_ROUNDS) {
    assert.equal(iqBonus(0, limit), IQ_BONUS);
    assert.equal(iqBonus(5000, limit), IQ_BONUS);
    assert.equal(iqBonus(limit * 1000, limit), 0);
    for (let ms = 0; ms <= limit * 1000; ms += 500) {
      assert.ok(iqPoints(true, ms, limit) / 4 + (IQ_WRONG * 3) / 4 < 0, `наугад через ${ms} мс`);
    }
    // Подумать до конца и ответить верно лучше, чем мгновенно выбрать из двух.
    assert.ok(iqPoints(true, limit * 1000, limit) > (iqPoints(true, 0, limit) + IQ_WRONG) / 2);
  }
  assert.equal(iqPoints(null, 0, 35), 0);
});

test('ответы не уходят клиенту: ни до раунда, ни пока второй не закончил', () => {
  const w = createWorld();
  const before = JSON.stringify(viewFor(w, 'pupu', T0));
  assert.ok(!before.includes(IQ_BANK.space[0].text), 'до «Готов» видна только тема');
  assert.equal(viewFor(w, 'pupu', T0).tests.iqHints.space, IQ_BANK.space[0].hint);
  iqStart(w, 'pupu', { round: 'space' }, T0);
  const cur = viewFor(w, 'pupu', T0).tests.iq.space.cur;
  assert.deepEqual(Object.keys(cur).sort(), ['art', 'at', 'options', 'text']);
  assert.ok(!JSON.stringify(viewFor(w, 'denko', T0)).includes(IQ_BANK.space[0].text));
  play(w, 'pupu', 'space', 'right');
  assert.equal(code(() => iqReview(w, 'pupu', { round: 'space' })), 'not_done');
  const rival = viewFor(w, 'denko', T0).tests.iq.space;
  assert.equal(rival.theirN, 12);
  assert.equal(rival.theirTotal, null);
  for (const v of ['pupu', 'denko', null]) assert.ok(!JSON.stringify(viewFor(w, v, T0)).includes(IQ_BANK.space[0].why));
  assert.equal(viewFor(w, null, T0).tests, null);
  play(w, 'denko', 'space', 'wrong');
  const { review } = iqReview(w, 'denko', { round: 'space' });
  assert.equal(review.length, 12);
  assert.equal(review[0].mine.points, IQ_WRONG);
  assert.equal(review[0].theirs.points, IQ_RIGHT + IQ_BONUS);
  assert.equal(viewFor(w, 'denko', T0).tests.iq.space.winner, 'pupu');
  assert.match(w.news.at(-1).text, /раунд за Аней/);
});

test('счёт виден на середине и в конце, но не после каждого вопроса', () => {
  const w = createWorld();
  for (let i = 0; i < 12; i++) {
    const v = viewFor(w, 'denko', T0).tests.iq.logic;
    assert.equal(Boolean(v?.half), i >= 6);
    assert.equal(v?.total ?? null, null);
    iqStart(w, 'denko', { round: 'logic' }, T0);
    iqAnswer(w, 'denko', { round: 'logic', n: i, pick: IQ_BANK.logic[i].right }, T0);
  }
  const v = viewFor(w, 'denko', T0).tests.iq.logic;
  assert.deepEqual(v.half, { right: 6, points: 900 });
  assert.deepEqual(v.total, { right: 12, points: 1800 });
  assert.equal(code(() => iqStart(w, 'denko', { round: 'logic' }, T0)), 'round_done');
});

test('время: повторный «Готов» его не сбрасывает, вышедший вопрос — пропуск, повтор ответа не задевает следующий', () => {
  const w = createWorld();
  iqStart(w, 'pupu', { round: 'earth' }, T0);
  iqStart(w, 'pupu', { round: 'earth' }, T0 + 20_000);
  assert.equal(w.tests.iq.earth.pupu.cur.at, T0);
  assert.equal(expireIq(w, T0 + 36_000), false, 'запас на сеть');
  assert.equal(expireIq(w, T0 + 38_000), true);
  assert.deepEqual(w.tests.iq.earth.pupu.answers, [{ pick: null, ms: 35_000 }]);
  assert.equal(code(() => iqAnswer(w, 'pupu', { round: 'earth', n: 0, pick: 1 }, T0 + 39_000)), 'no_question');
  iqStart(w, 'pupu', { round: 'earth' }, T0 + 40_000);
  assert.equal(code(() => iqAnswer(w, 'pupu', { round: 'earth', n: 0, pick: 1 }, T0 + 41_000)), 'no_question');
  assert.equal(code(() => iqAnswer(w, 'pupu', { round: 'earth', n: 1, pick: 7 }, T0 + 41_000)), 'bad_input');
  for (const round of ['constructor', '__proto__', null, 5]) assert.equal(code(() => iqStart(w, 'pupu', { round }, T0)), 'bad_round');
});

test('раунды переживают перезапуск сервера, битые данные — тоже', () => {
  const w = createWorld();
  play(w, 'pupu', 'art', 'right');
  iqStart(w, 'denko', { round: 'art' }, T0);
  assert.deepEqual(reviveWorld(JSON.parse(JSON.stringify(w))).tests.iq, w.tests.iq);
  const bad = JSON.parse(JSON.stringify(w));
  bad.tests.iq = { art: { pupu: { answers: [{ pick: 99, ms: 'x' }] } }, nope: 1, logic: null };
  assert.deepEqual(reviveWorld(bad).tests.iq, { art: { pupu: { answers: [{ pick: null, ms: 0 }], cur: null, doneAt: 0 } } });
  delete bad.tests.iq;
  assert.deepEqual(reviveWorld(bad).tests.iq, {});
});

test('клиент не импортирует ответы', () => {
  const walk = (d) => readdirSync(d).flatMap((f) => (statSync(`${d}/${f}`).isDirectory() ? walk(`${d}/${f}`) : [`${d}/${f}`]));
  const src = new URL('../src', import.meta.url).pathname.replace(/^\/([A-Z]:)/i, '$1');
  for (const f of walk(src).filter((x) => x.endsWith('.ts'))) assert.doesNotMatch(readFileSync(f, 'utf8'), /shared\/(game|iq-bank|iq-shapes)\.mjs'/, f);
});
