// Тесты «Мы» и «Дилеммы»: правила, что кому видно, подсчёт сходства и содержимое вопросов.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createWorld, viewFor, reviveWorld, GameError, compatAnswer, dilemmaPick, dilemmaPropose, dilemmaRespond, dilemmaYield, dilemmaRedo,
} from '../shared/game.mjs';
import {
  COMPAT, DILEMMAS, DIMENSIONS, cleanValue, similarity, compatResults, personal, valueLabel, verdict,
} from '../shared/tests.mjs';

const T0 = 1_800_000_000_000;
const code = (fn) => { try { fn(); } catch (e) { if (e instanceof GameError) return e.code; throw e; } return 'ok'; };
const sample = (q, k = 0) =>
  q.type === 'scale' ? 1 + (k % 5)
    : q.type === 'choice' ? k % q.options.length
      : q.type === 'multi' ? [k % q.options.length]
        : q.type === 'rank' ? [...q.options.keys()].map((i) => (i + k) % q.options.length)
          : ['pupu', 'denko', 'both'][k % 3];

test('вопросы и дилеммы: id подряд, известные стороны жизни, все типы разобраны, разметка раскрывается', () => {
  COMPAT.forEach((q, i) => assert.equal(q.id, `c${i + 1}`));
  DILEMMAS.forEach((d, i) => assert.equal(d.id, `d${i + 1}`));
  const types = new Set();
  for (const q of COMPAT) {
    assert.ok(Object.hasOwn(DIMENSIONS, q.dim), q.id);
    types.add(q.type);
    assert.notEqual(cleanValue(q, sample(q)), null, q.id);
    if (q.type === 'scale') assert.ok(q.lo && q.hi, q.id);
    if (q.type === 'multi') assert.ok(q.max >= 1 && q.max < q.options.length, q.id);
    if (q.guess) assert.notEqual(q.type, 'who', 'в «кто из нас» угадывать нечего');
  }
  assert.deepEqual([...types].sort(), ['choice', 'multi', 'rank', 'scale', 'who']);
  // каждая сторона жизни — минимум из трёх вопросов, иначе процент по ней ничего не значит
  for (const dim of Object.keys(DIMENSIONS)) assert.ok(COMPAT.filter((q) => q.dim === dim).length >= 3, dim);
  for (const d of DILEMMAS) assert.ok(d.options.length >= 2 && d.ideas.length >= 2, d.id);
  // ни одной нераскрытой метки ни для одного читателя
  const all = [...COMPAT.flatMap((q) => [q.text, q.lo, q.hi, ...(q.options ?? [])]), ...DILEMMAS.flatMap((d) => [d.text, ...d.options, ...d.ideas])].filter(Boolean);
  for (const reader of ['pupu', 'denko']) for (const t of all) assert.doesNotMatch(personal(t, reader), /[@{}[\]|]/, t);
  assert.equal(personal('@ обнял[а] тебя, ты рад{а}', 'pupu'), 'Денко обнял тебя, ты рада');
  assert.equal(personal('@ обнял[а] тебя, ты рад{а}', 'denko'), 'Аня обняла тебя, ты рад');
});

test('сходство: одинаковые ответы — 1, противоположные — 0, частичное между', () => {
  const byType = (t) => COMPAT.find((q) => q.type === t);
  const scale = byType('scale');
  assert.equal(similarity(scale, 2, 2), 1);
  assert.equal(similarity(scale, 1, 5), 0);
  assert.equal(similarity(scale, 2, 3), 0.75);
  const multi = byType('multi');
  assert.equal(similarity(multi, [0, 1], [1, 2]), 1 / 3);
  const rank = byType('rank');
  assert.equal(similarity(rank, [0, 1, 2, 3], [0, 1, 2, 3]), 1);
  assert.equal(similarity(rank, [0, 1, 2, 3], [3, 2, 1, 0]), 0);
  const who = byType('who');
  assert.equal(similarity(who, 'pupu', 'pupu'), 1);
  assert.equal(similarity(who, 'pupu', 'both'), 0.5);
  assert.equal(similarity(who, 'pupu', 'denko'), 0);
  // «кто из нас» глазами читающего
  assert.equal(valueLabel(who, 'denko', 'pupu'), 'Денко');
  assert.equal(valueLabel(scale, 1, 'pupu'), scale.lo);
  assert.equal(valueLabel(scale, 4, 'pupu'), `скорее ${scale.hi}`);
  // неверные значения не проходят
  assert.equal(cleanValue(scale, 6), null);
  assert.equal(cleanValue(multi, [0, 1, 2, 3]), null);
  assert.equal(cleanValue(rank, [0, 0, 1, 2]), null);
  assert.equal(cleanValue(who, 'me'), null);
  assert.deepEqual(cleanValue(multi, [2, 0, 2]), [0, 2]);
});

test('«Мы»: ответ второго виден только после своего, после двух ответов вопрос закреплён', () => {
  const w = createWorld();
  const q = COMPAT.find((x) => x.guess && x.type === 'choice');
  compatAnswer(w, 'pupu', { id: q.id, value: 1, guess: 2 }, T0);
  let d = viewFor(w, 'denko', T0).tests.compat;
  assert.deepEqual(d.theirs, {});
  assert.deepEqual(d.theirGuess, {});
  assert.equal(d.theirCount, 1);
  // пока Денко не ответил, Аня может передумать
  assert.equal(code(() => compatAnswer(w, 'pupu', { id: q.id, value: 0, guess: 2 }, T0)), 'ok');
  // без догадки о втором вопрос с угадыванием не принимается
  assert.equal(code(() => compatAnswer(w, 'denko', { id: q.id, value: 3 }, T0)), 'need_guess');
  compatAnswer(w, 'denko', { id: q.id, value: 3, guess: 0 }, T0);
  d = viewFor(w, 'denko', T0).tests.compat;
  assert.deepEqual(d.theirs, { [q.id]: 0 });
  assert.deepEqual(d.theirGuess, { [q.id]: 2 }); // что Аня думала о Денко
  assert.equal(code(() => compatAnswer(w, 'pupu', { id: q.id, value: 3, guess: 3 }, T0)), 'answer_locked');
  assert.equal(code(() => compatAnswer(w, 'pupu', { id: 'c999', value: 1 }, T0)), 'bad_question');
  assert.equal(code(() => compatAnswer(w, 'pupu', { id: 'constructor', value: 1 }, T0)), 'bad_question');
  assert.equal(code(() => compatAnswer(w, 'pupu', { id: COMPAT[0].id, value: 'много' }, T0)), 'bad_input');
  assert.equal(viewFor(w, null, T0).tests, null, 'гость тестов не видит');
});

test('«Мы»: прошли оба — в журнале запись без ответов; итог честный', () => {
  const w = createWorld();
  for (const q of COMPAT) {
    compatAnswer(w, 'pupu', { id: q.id, value: sample(q, 0), guess: q.guess ? sample(q, 1) : undefined }, T0);
    compatAnswer(w, 'denko', { id: q.id, value: sample(q, 1), guess: q.guess ? sample(q, 0) : undefined }, T0 + 1);
  }
  assert.deepEqual(w.news.map((n) => n.text), ['Аня прошла тест «Мы». Очередь Денко', 'Денко прошёл тест «Мы» — результаты открыты обоим']);
  const r = compatResults(viewFor(w, 'pupu', T0).tests.compat);
  assert.equal(r.count, COMPAT.length);
  assert.ok(r.overall > 0 && r.overall < 1);
  // догадки совпали с ответами второго один в один
  assert.equal(r.iKnow.score, 1);
  assert.equal(r.theyKnow.score, 1);
  assert.equal(r.dims.length, Object.keys(DIMENSIONS).length);
  // одинаковые ответы — 100%, и подпись это не приукрашивает и не принижает
  const same = Object.fromEntries(COMPAT.map((q) => [q.id, sample(q, 2)]));
  assert.equal(compatResults({ mine: same, theirs: same }).overall, 1);
  assert.match(verdict(1), /очень похожи/);
  assert.match(verdict(0.3), /во многом разные/);
  assert.equal(compatResults({ mine: same, theirs: {} }).overall, null);
});

test('дилемма: выбор тайный, одинаковый — сразу договорились', () => {
  const w = createWorld();
  dilemmaPick(w, 'pupu', { id: 'd6', option: 1, why: 'хочу только нас двоих' }, T0);
  const v = viewFor(w, 'denko', T0).tests.dilemmas.d6;
  assert.equal(v.theirPicked, true);
  assert.equal(v.theirs, null, 'чужой выбор не виден до своего');
  assert.ok(!JSON.stringify(viewFor(w, 'denko', T0)).includes('хочу только нас двоих'));
  // пока второй не выбрал, свой выбор можно поменять
  assert.equal(code(() => dilemmaPick(w, 'pupu', { id: 'd6', option: 1, why: 'вдвоём' }, T0)), 'ok');
  dilemmaPick(w, 'denko', { id: 'd6', option: 1 }, T0 + 1);
  const st = w.tests.dilemmas.d6;
  assert.equal(st.status, 'done');
  assert.equal(st.result.how, 'same');
  assert.equal(viewFor(w, 'denko', T0).tests.dilemmas.d6.theirs.why, 'вдвоём');
  assert.equal(code(() => dilemmaPick(w, 'pupu', { id: 'd6', option: 0 }, T0)), 'picked');
  // в журнале — только название дилеммы, без выбора
  assert.equal(w.news.at(-1).text, '«Новый год»: Аня и Денко сразу выбрали одно и то же');
});

test('дилемма: разные выборы — ищут компромисс, пока оба не скажут «да»', () => {
  const w = createWorld();
  dilemmaPick(w, 'pupu', { id: 'd1', option: 0 }, T0);
  dilemmaPick(w, 'denko', { id: 'd1', option: -1, own: 'Купить велосипеды' }, T0);
  assert.equal(w.tests.dilemmas.d1.status, 'talk');
  assert.equal(code(() => dilemmaRespond(w, 'pupu', { id: 'd1', ok: true }, T0)), 'no_proposal');
  dilemmaPropose(w, 'pupu', { id: 'd1', text: 'Половину отложим' }, T0);
  dilemmaPropose(w, 'pupu', { id: 'd1', text: 'Половину отложим, остальное — велосипеды' }, T0 + 1); // поправила своё
  assert.equal(w.tests.dilemmas.d1.proposals.length, 1);
  assert.equal(code(() => dilemmaRespond(w, 'pupu', { id: 'd1', ok: true }, T0)), 'no_proposal', 'своё предложение не принять');
  dilemmaRespond(w, 'denko', { id: 'd1', ok: false, note: 'мало на велосипеды' }, T0 + 2);
  dilemmaPropose(w, 'pupu', { id: 'd1', text: 'Треть отложим' }, T0 + 3);
  dilemmaPropose(w, 'denko', { id: 'd1', text: 'Четверть отложим' }, T0 + 4); // встречное
  assert.deepEqual(w.tests.dilemmas.d1.proposals.map((p) => p.reply?.counter ?? null), [null, true, null]);
  dilemmaRespond(w, 'pupu', { id: 'd1', ok: true }, T0 + 5);
  const st = w.tests.dilemmas.d1;
  assert.equal(st.status, 'done');
  assert.deepEqual({ how: st.result.how, text: st.result.text, by: st.result.by }, { how: 'compromise', text: 'Четверть отложим', by: 'denko' });
  assert.equal(code(() => dilemmaPropose(w, 'pupu', { id: 'd1', text: 'ещё' }, T0)), 'not_talk');
  assert.ok(!w.news.some((n) => n.text.includes('Четверть') || n.text.includes('велосипед')));
  // вернуться к решённой дилемме: итог уходит в историю
  dilemmaRedo(w, 'denko', { id: 'd1' }, T0 + 6);
  assert.equal(w.tests.dilemmas.d1.status, 'pick');
  assert.equal(w.tests.dilemmas.d1.past.length, 1);
  assert.equal(viewFor(w, 'pupu', T0).tests.dilemmas.d1.mine, null);
});

test('дилемма: можно согласиться с выбором второго; неверные данные отклоняются', () => {
  const w = createWorld();
  assert.equal(code(() => dilemmaPick(w, 'pupu', { id: 'd99', option: 0 }, T0)), 'bad_dilemma');
  assert.equal(code(() => dilemmaPick(w, 'pupu', { id: 'd2', option: 9 }, T0)), 'bad_input');
  assert.equal(code(() => dilemmaPick(w, 'pupu', { id: 'd2', option: -1, own: '   ' }, T0)), 'empty_text');
  assert.equal(code(() => dilemmaPick(w, 'pupu', { id: 'd2', option: 0, why: 'x'.repeat(500) }, T0)), 'long_text');
  assert.equal(code(() => dilemmaYield(w, 'pupu', { id: 'd3' }, T0)), 'not_started');
  dilemmaPick(w, 'pupu', { id: 'd2', option: 0 }, T0);
  dilemmaPick(w, 'denko', { id: 'd2', option: 3 }, T0);
  dilemmaYield(w, 'pupu', { id: 'd2' }, T0);
  assert.deepEqual(w.tests.dilemmas.d2.result, { how: 'yield', by: 'pupu', option: 3, own: '', at: T0 });
  assert.equal(w.news.at(-1).text, '«Работа мечты»: Аня согласилась с выбором Денко');
});

test('тесты переживают сохранение; мусор в файле отбрасывается', () => {
  const w = createWorld();
  compatAnswer(w, 'pupu', { id: 'c1', value: 2, guess: 4 }, T0);
  dilemmaPick(w, 'denko', { id: 'd4', option: 2 }, T0);
  const data = JSON.parse(JSON.stringify(w));
  assert.deepEqual(reviveWorld(data).tests, w.tests);
  data.tests.compat.answers.pupu.c2 = 'чепуха';
  data.tests.compat.answers.pupu.zzz = 1;
  data.tests.dilemmas.nope = { status: 'talk' };
  data.tests.dilemmas.d4.status = 'взлом';
  const back = reviveWorld(data).tests;
  assert.deepEqual(back.compat.answers.pupu, { c1: 2 });
  assert.equal(back.dilemmas.nope, undefined);
  assert.equal(back.dilemmas.d4.status, 'pick');
  assert.deepEqual(reviveWorld({ sectors: [], tests: 'плохо' }).tests.dilemmas, {});
});

test('имя второго стоит в нужном падеже, разметка не попадает на экран', () => {
  for (const reader of ['pupu', 'denko']) {
    for (const q of COMPAT) for (const t of [q.text, q.lo, q.hi, ...(q.options ?? [])]) if (t) assert.ok(!/[@<>{}[\]]/.test(personal(t, reader)), t);
    for (const d of DILEMMAS) for (const t of [d.text, ...d.options, ...d.ideas]) assert.ok(!/[@<>{}[\]]/.test(personal(t, reader)), t);
  }
  assert.equal(personal('вдвоём с @<ins>, от @<gen>', 'denko'), 'вдвоём с Аней, от Ани');
  assert.equal(personal('вдвоём с @<ins>', 'pupu'), 'вдвоём с Денко');
});

test('дилемма: отвечают на то предложение, которое было на экране', () => {
  const w = createWorld();
  dilemmaPick(w, 'pupu', { id: 'd1', option: 0 }, T0);
  dilemmaPick(w, 'denko', { id: 'd1', option: 1 }, T0);
  dilemmaPropose(w, 'pupu', { id: 'd1', text: 'Первое' }, T0 + 1);
  dilemmaPropose(w, 'pupu', { id: 'd1', text: 'Совсем другое' }, T0 + 2);
  assert.equal(code(() => dilemmaRespond(w, 'denko', { id: 'd1', ok: true, at: T0 + 1 }, T0 + 3)), 'proposal_changed');
  assert.equal(code(() => dilemmaPropose(w, 'denko', { id: 'd1', text: 'Встречное', at: T0 + 1 }, T0 + 3)), 'proposal_changed');
  assert.equal(w.tests.dilemmas.d1.status, 'talk');
  dilemmaRespond(w, 'denko', { id: 'd1', ok: true, at: T0 + 2 }, T0 + 4);
  assert.equal(w.tests.dilemmas.d1.result.text, 'Совсем другое');
});

test('в ответе с именем второго стоит имя того, о ком писал отвечавший', () => {
  const q = { type: 'choice', options: ['Вечер с @<ins>'] };
  assert.equal(valueLabel(q, 0, 'denko'), 'Вечер с Аней');
  assert.equal(valueLabel(q, 0, 'pupu'), 'Вечер с Денко');
});
