// «Кто из нас?»: база вопросов, порядок без повторов и с чередованием тем, что кому видно, итоги.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorld, viewFor, reviveWorld, GameError, dealWho, whoAnswer, whoNext, whoNewGame } from '../shared/game.mjs';
import { WHO_GAME, WHO_CATS, COMPAT, whoStats, whoOutcome } from '../shared/tests.mjs';

const T0 = 1_800_000_000_000;
const code = (fn) => { try { fn(); } catch (e) { if (e instanceof GameError) return e.code; throw e; } return 'ok'; };
// Воспроизводимый случай: одни и те же вопросы при каждом запуске теста.
const seeded = (seed) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const norm = (t) => t.toLowerCase().replace(/ё/g, 'е').replace(/[^а-яa-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();

test('база: не меньше 100 вопросов, id подряд, у всех тема и настроение, тексты без повторов и без рода', () => {
  assert.ok(WHO_GAME.length >= 100, `вопросов ${WHO_GAME.length}`);
  WHO_GAME.forEach((q, i) => assert.equal(q.id, `w${i + 1}`));
  const tones = new Set(['fun', 'sweet', 'deep', 'tease', 'wild']);
  for (const q of WHO_GAME) {
    assert.ok(Object.hasOwn(WHO_CATS, q.cat), q.id);
    assert.ok(tones.has(q.tone), q.id);
    assert.match(q.text, /\?$/, q.id);
    // текст один для обоих: без разметки и без прошедшего времени с родом («сказал», «первым признался»)
    assert.doesNotMatch(q.text, /[@{}[\]|]/, q.id);
    assert.doesNotMatch(q.text, /[а-яё](лся|лась)(?![а-яё])/i, q.id);
  }
  // ни одного повтора, даже с другими знаками и регистром; и не дословно из «Мы»
  const texts = WHO_GAME.map((q) => norm(q.text));
  assert.equal(new Set(texts).size, texts.length);
  const compat = new Set(COMPAT.map((q) => norm(q.text)));
  for (const t of texts) assert.ok(!compat.has(t), t);
  // темы — поровну, по каждой не меньше 15 вопросов: чередованию хватает до конца игры
  for (const cat of Object.keys(WHO_CATS)) assert.ok(WHO_GAME.filter((q) => q.cat === cat).length >= 15, cat);
});

test('порядок: в игре без повторов, две темы подряд не встречаются, всё случайно', () => {
  const orders = new Set();
  for (let seed = 1; seed <= 60; seed++) {
    const rnd = seeded(seed);
    const w = createWorld().tests.who;
    let prev = null;
    for (let i = 0; i < WHO_GAME.length; i++) {
      const q = dealWho(w, rnd);
      assert.ok(q, `вопросы кончились раньше времени на ${i}`);
      assert.ok(!w.asked.includes(q.id), 'повтор в одной игре');
      if (prev) assert.notEqual(q.cat, prev.cat, `тема подряд: ${prev.id} → ${q.id}`);
      w.asked.push(q.id);
      prev = q;
    }
    assert.equal(dealWho(w, rnd), null, 'после всех вопросов — конец игры');
    orders.add(w.asked.slice(0, 10).join());
  }
  assert.ok(orders.size > 50, 'разные игры начинаются по-разному');
});

test('новая игра: сначала вопросы, которые звучали реже', () => {
  const world = createWorld();
  const w = world.tests.who;
  const rnd = seeded(7);
  whoNext(world, 'pupu', T0, rnd);
  for (let i = 0; i < 30; i++) {
    whoAnswer(world, 'pupu', { id: w.cur.id, pick: 'pupu' }, T0 + i);
    whoAnswer(world, 'denko', { id: w.cur.id, pick: 'denko' }, T0 + i);
    whoNext(world, 'pupu', T0 + i, rnd);
  }
  const played = new Set(w.history.map((r) => r.id));
  whoNewGame(world, 'denko', T0 + 100, rnd);
  assert.equal(w.game, 2);
  assert.deepEqual(w.asked, [w.cur.id]);
  assert.ok(!played.has(w.cur.id), 'первым идёт вопрос, который ещё не звучал');
  assert.match(world.news.at(-1).text, /Денко начал новую игру «Кто из нас\?»/);
});

test('ответ второго скрыт, пока не ответил сам; выбрали оба — результат виден обоим, в журнале ничего', () => {
  const world = createWorld();
  whoNext(world, 'pupu', T0, seeded(3));
  const id = world.tests.who.cur.id;
  const news = world.news.length;
  whoAnswer(world, 'pupu', { id, pick: 'denko' }, T0 + 1);
  const d = viewFor(world, 'denko', T0 + 2).tests.who;
  assert.deepEqual(d.cur, { id, mine: null, theirs: true });
  assert.doesNotMatch(JSON.stringify(d), /picks|"pupu":"denko"/, 'выбора Пупу нет нигде в виде Денко');
  assert.equal(viewFor(world, null, T0).tests, null, 'гость тестов не видит');
  // пока второй не выбрал, свой выбор можно поменять
  whoAnswer(world, 'pupu', { id, pick: 'pupu' }, T0 + 3);
  assert.equal(viewFor(world, 'pupu', T0 + 3).tests.who.cur.mine, 'pupu');
  whoAnswer(world, 'denko', { id, pick: 'pupu' }, T0 + 4);
  for (const p of ['pupu', 'denko']) {
    const v = viewFor(world, p, T0 + 5).tests.who;
    assert.equal(v.cur, null);
    assert.deepEqual({ id: v.last.id, pupu: v.last.pupu, denko: v.last.denko }, { id, pupu: 'pupu', denko: 'pupu' });
    assert.ok(v.last.n > v.seen, 'результат ещё не просмотрен — его покажут');
    assert.equal(v.log.length, 1);
  }
  assert.equal(world.news.length, news, 'в журнал выборы не пишутся');
  // на сыгранный вопрос ответить нельзя
  assert.equal(code(() => whoAnswer(world, 'denko', { id, pick: 'denko' }, T0 + 6)), 'who_moved');
  assert.equal(code(() => whoAnswer(world, 'denko', { id: 'w999', pick: 'denko' }, T0 + 6)), 'who_moved');
});

test('«Дальше»: первый выдаёт новый вопрос, второй попадает на тот же, а не пропускает его', () => {
  const world = createWorld();
  const w = world.tests.who;
  whoNext(world, 'pupu', T0, seeded(5));
  const q1 = w.cur.id;
  whoAnswer(world, 'pupu', { id: q1, pick: 'pupu' }, T0);
  whoAnswer(world, 'denko', { id: q1, pick: 'denko' }, T0);
  whoNext(world, 'denko', T0 + 1, seeded(9));
  const q2 = w.cur.id;
  assert.notEqual(q2, q1);
  // Пупу ещё смотрит результат первого вопроса
  const p = viewFor(world, 'pupu', T0 + 2).tests.who;
  assert.equal(p.last.id, q1);
  assert.ok(p.last.n > p.seen);
  assert.equal(viewFor(world, 'denko', T0 + 2).tests.who.last.n, viewFor(world, 'denko', T0 + 2).tests.who.seen);
  whoNext(world, 'pupu', T0 + 3, seeded(11));
  assert.equal(w.cur.id, q2, 'тот же второй вопрос');
  assert.equal(w.asked.length, 2);
  assert.equal(code(() => whoAnswer(world, 'pupu', { id: q2, pick: 'both' }, T0)), 'bad_input');
});

test('итоги: совпадения, «друг на друга», «каждый на себя», спорные — по числу расхождений', () => {
  assert.equal(whoOutcome({ pupu: 'denko', denko: 'denko' }), 'same');
  assert.equal(whoOutcome({ pupu: 'denko', denko: 'pupu' }), 'mutual');
  assert.equal(whoOutcome({ pupu: 'pupu', denko: 'denko' }), 'self');
  const r = (id, pupu, denko, at) => ({ id, pupu, denko, at });
  const s = whoStats([
    r('w1', 'pupu', 'pupu', 1),
    r('w2', 'denko', 'pupu', 2),
    r('w3', 'pupu', 'denko', 3),
    r('w2', 'denko', 'pupu', 4),
    r('w4', 'denko', 'denko', 5),
  ]);
  assert.equal(s.answered, 5);
  assert.equal(s.same, 2);
  assert.equal(s.differ, 3);
  assert.equal(s.mutual, 2);
  assert.equal(s.self, 1);
  assert.equal(s.rate, 0.4);
  assert.deepEqual(s.named, { pupu: 5, denko: 5 });
  assert.deepEqual(s.disputed.map((x) => x.id), ['w2', 'w3'], 'дважды разошлись — выше');
  assert.deepEqual(s.mutualIds.map((x) => [x.id, x.mutual]), [['w2', 2]]);
  assert.deepEqual(s.cats.char, { n: 5, same: 2 });
  assert.equal(whoStats([]).rate, null);
});

test('«Кто из нас?» переживает сохранение; мусор отбрасывается', () => {
  const world = createWorld();
  whoNext(world, 'pupu', T0, seeded(2));
  const id = world.tests.who.cur.id;
  whoAnswer(world, 'pupu', { id, pick: 'denko' }, T0);
  whoAnswer(world, 'denko', { id, pick: 'denko' }, T0);
  whoNext(world, 'pupu', T0, seeded(4));
  whoAnswer(world, 'denko', { id: world.tests.who.cur.id, pick: 'pupu' }, T0);
  const back = reviveWorld(JSON.parse(JSON.stringify(world)));
  assert.deepEqual(back.tests.who, world.tests.who);
  const junk = JSON.parse(JSON.stringify(world));
  junk.tests.who.history.push({ n: 99, id: 'w0', pupu: 'pupu', denko: 'pupu' }, { n: 100, id: 'w1', pupu: 'кот', denko: 'pupu' });
  junk.tests.who.cur.picks.pupu = 'both';
  junk.tests.who.asked.push('nope', id);
  junk.tests.who.seen.pupu = 1e9;
  const w = reviveWorld(junk).tests.who;
  assert.equal(w.history.length, 1);
  assert.deepEqual(w.cur.picks, { denko: 'pupu' });
  assert.equal(w.asked.length, 2);
  assert.equal(w.seen.pupu, w.seq);
  assert.deepEqual(reviveWorld({ sectors: [] }).tests.who.asked, []);
});
