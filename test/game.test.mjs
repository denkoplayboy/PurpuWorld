import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createWorld, captureNeutral, guess, answerPending, viewFor, matches, normalize, parseAnswer,
  NEUTRAL_LIMIT, LOCK_MS, BLOCK_MS, SECTOR_COUNT, GameError, reviveWorld, planetSummary, setLook, expireAwaiting,
  editAnswer, setBankHidden, matchVariant, answerParts,
} from '../shared/game.mjs';
import { ACTIVE_BANK, BANK, THEMES, genderize } from '../shared/questions.mjs';

const T0 = 1_800_000_000_000;
const code = (fn) => { try { fn(); } catch (e) { if (e instanceof GameError) return e.code; throw e; } return 'ok'; };

test('нормализация: регистр, ё, пунктуация, пробелы', () => {
  assert.equal(normalize('  Ёжик,  В ТУМАНЕ!! '), 'ежик в тумане');
  assert.ok(matches('ЕЖИК в тумане', parseAnswer('Ёжик в тумане').variants));
});

test('одна опечатка прощается только для слов от 5 букв', () => {
  assert.ok(matches('барселна', parseAnswer('Барселона').variants));
  assert.ok(matches('бaрслеона'.replace('a', 'а'), parseAnswer('Барселона').variants)); // перестановка соседних
  assert.ok(!matches('рот', parseAnswer('кот').variants));
  assert.ok(!matches('барсе', parseAnswer('Барселона').variants));
});

test('варианты через «/»', () => {
  const a = parseAnswer('кот / котик');
  assert.deepEqual(a.variants, ['кот', 'котик']);
  assert.ok(matches('Котик', a.variants));
});

test('полный цикл: захват → угадывание → ответ на тот же вопрос → новый вопрос', () => {
  const w = createWorld();
  captureNeutral(w, 'pupu', 0, { question: { bankId: BANK[0].id }, answer: 'Плов' }, T0);
  assert.equal(w.sectors[0].owner, 'pupu');

  // защита сутки
  assert.equal(code(() => guess(w, 'denko', 0, 'плов', T0 + 1000)), 'locked');
  const t1 = T0 + LOCK_MS;
  const r = guess(w, 'denko', 0, 'ПЛОВ', t1);
  assert.equal(r.correct, true);
  assert.equal(r.need, 'same');
  assert.equal(w.sectors[0].memories.length, 1);
  assert.equal(w.sectors[0].memories[0].about, 'pupu');

  // пока Денко не ответил, Аня не может угадывать
  assert.equal(code(() => guess(w, 'pupu', 0, 'x', t1 + LOCK_MS)), 'awaiting');
  answerPending(w, 'denko', 0, { answer: 'Шаурма' }, t1);
  assert.equal(w.sectors[0].q.bankId, BANK[0].id);

  const t2 = t1 + LOCK_MS;
  const r2 = guess(w, 'pupu', 0, 'шаурма', t2);
  assert.equal(r2.need, 'new'); // Аня уже отвечала на этот вопрос
  assert.equal(w.sectors[0].q, null);
  assert.equal(code(() => answerPending(w, 'pupu', 0, { question: { custom: 'Мой вопрос?', theme: 'dreams' }, answer: 'да' }, t2)), 'ok');
  assert.equal(w.sectors[0].q.custom, true);
  assert.deepEqual(Object.keys(w.sectors[0].answers), ['pupu']);
});

test('3 ошибки → пауза 24 часа, владелец видит варианты', () => {
  const w = createWorld();
  captureNeutral(w, 'denko', 5, { question: { bankId: BANK[1].id }, answer: 'песто' }, T0);
  const t = T0 + LOCK_MS;
  assert.equal(guess(w, 'pupu', 5, 'кетчуп', t).attemptsLeft, 2);
  guess(w, 'pupu', 5, 'майонез', t);
  const last = guess(w, 'pupu', 5, 'соевый', t);
  assert.equal(last.attemptsLeft, 0);
  assert.equal(last.blockedUntil, t + BLOCK_MS);
  assert.equal(code(() => guess(w, 'pupu', 5, 'песто', t + 1)), 'blocked');
  assert.deepEqual(viewFor(w, 'denko', t).sectors[5].theirWrong, ['кетчуп', 'майонез', 'соевый']);
  // после паузы попытки снова есть
  assert.equal(guess(w, 'pupu', 5, 'песто', t + BLOCK_MS).correct, true);
});

test('лимит нейтральных захватов — половина планеты', () => {
  const w = createWorld();
  for (let i = 0; i < NEUTRAL_LIMIT; i++) captureNeutral(w, 'pupu', i, { question: { custom: `в${i}?` }, answer: 'a' }, T0);
  assert.equal(code(() => captureNeutral(w, 'pupu', NEUTRAL_LIMIT, { question: { custom: 'x?' }, answer: 'a' }, T0)), 'neutral_limit');
  assert.equal(code(() => captureNeutral(w, 'denko', NEUTRAL_LIMIT, { question: { custom: 'x?' }, answer: 'a' }, T0)), 'ok');
  assert.ok(NEUTRAL_LIMIT * 2 <= SECTOR_COUNT);
});

test('вопрос из банка нельзя занять дважды одновременно', () => {
  const w = createWorld();
  captureNeutral(w, 'pupu', 0, { question: { bankId: 'q1' }, answer: 'a' }, T0);
  assert.equal(code(() => captureNeutral(w, 'denko', 1, { question: { bankId: 'q1' }, answer: 'b' }, T0)), 'question_used');
});

test('чужие ответы никогда не попадают в вид соперника и гостя', () => {
  const w = createWorld();
  captureNeutral(w, 'pupu', 0, { question: { bankId: 'q1' }, answer: 'СЕКРЕТ-ПУПУ' }, T0);
  captureNeutral(w, 'denko', 1, { question: { bankId: 'q2' }, answer: 'СЕКРЕТ-ДЕНКО' }, T0);
  const asDenko = JSON.stringify(viewFor(w, 'denko', T0));
  const asGuest = JSON.stringify(viewFor(w, null, T0));
  assert.ok(!asDenko.includes('СЕКРЕТ-ПУПУ'));
  assert.ok(asDenko.includes('СЕКРЕТ-ДЕНКО'));
  assert.ok(!asGuest.includes('СЕКРЕТ'));
  assert.ok(!asGuest.includes(BANK[0].text));
});

test('нельзя угадывать в своём или нейтральном секторе', () => {
  const w = createWorld();
  captureNeutral(w, 'pupu', 0, { question: { bankId: 'q1' }, answer: 'a' }, T0);
  assert.equal(code(() => guess(w, 'pupu', 0, 'a', T0 + LOCK_MS)), 'not_enemy');
  assert.equal(code(() => guess(w, 'denko', 3, 'a', T0)), 'not_enemy');
  assert.equal(code(() => guess(w, 'denko', 999, 'a', T0)), 'no_sector');
});

test('случайная игра сохраняет инварианты', () => {
  let seed = 7;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) % n);
  const w = createWorld();
  let now = T0;
  for (let step = 0; step < 4000; step++) {
    now += rnd(3) * 3600_000;
    const p = rnd(2) ? 'pupu' : 'denko';
    const id = rnd(SECTOR_COUNT);
    const s = w.sectors[id];
    expireAwaiting(w, now);
    try {
      if (!s.owner) captureNeutral(w, p, id, { question: { custom: `q${step}?` }, answer: `a${rnd(3)}` }, now);
      else if (s.awaiting && s.owner === p) answerPending(w, p, id, { question: { custom: `n${step}?` }, answer: `a${rnd(3)}` }, now);
      else guess(w, p, id, `a${rnd(3)}`, now);
    } catch (e) {
      if (!(e instanceof GameError)) throw e;
    }
    for (const x of w.sectors) {
      if (x.owner && !x.awaiting) assert.ok(x.answers[x.owner], 'у владельца без ожидания есть ответ');
      if (!x.owner) assert.equal(x.awaiting, null, 'у нейтрального сектора нет ожидания');
      if (x.awaiting) assert.ok(now < x.lockedUntil, 'ожидание не переживает защиту');
    }
    for (const pl of ['pupu', 'denko']) assert.ok(w.players[pl].neutralCaptures <= NEUTRAL_LIMIT);
  }
  // сохранение и загрузка не теряют данных
  const back = reviveWorld(JSON.parse(JSON.stringify(w)));
  assert.deepEqual(back, w);
  assert.ok(planetSummary(w).length <= 200);
});

test('настройки цвета и стиля проверяются', () => {
  const w = createWorld();
  assert.equal(code(() => setLook(w, 'pupu', { color: 'red' })), 'bad_color');
  assert.equal(code(() => setLook(w, 'pupu', { style: 'nope' })), 'bad_style');
  setLook(w, 'pupu', { color: '#FF00AA', style: 'dots' });
  assert.equal(w.players.pupu.color, '#ff00aa');
});

test('не ответил за сутки после отвоевания — сектор снова нейтральный, воспоминание остаётся', () => {
  const w = createWorld();
  captureNeutral(w, 'pupu', 3, { question: { custom: 'Любимый цвет?' }, answer: 'синий' }, T0);
  const t1 = T0 + LOCK_MS;
  guess(w, 'denko', 3, 'синий', t1);
  assert.equal(expireAwaiting(w, t1 + LOCK_MS - 1), false);
  assert.equal(w.sectors[3].owner, 'denko');
  assert.equal(expireAwaiting(w, t1 + LOCK_MS), true);
  const s = w.sectors[3];
  assert.equal(s.owner, null);
  assert.equal(s.awaiting, null);
  assert.equal(s.memories.length, 1);
  assert.equal(code(() => captureNeutral(w, 'pupu', 3, { question: { custom: 'Ещё?' }, answer: 'да' }, t1 + LOCK_MS)), 'ok');
  assert.ok(!planetSummary(w).includes('синий'));
});

test('нестроковые поля и темы из прототипа отклоняются', () => {
  const w = createWorld();
  assert.equal(code(() => captureNeutral(w, 'pupu', 0, { question: { custom: { a: 1 } }, answer: 'x' }, T0)), 'bad_input');
  assert.equal(code(() => captureNeutral(w, 'pupu', 0, { question: { custom: 'q?' }, answer: ['a', 'b'] }, T0)), 'bad_input');
  for (const theme of ['constructor', 'toString', '__proto__']) {
    const id = 1 + ['constructor', 'toString', '__proto__'].indexOf(theme);
    captureNeutral(w, 'pupu', id, { question: { custom: `q${id}?`, theme }, answer: 'x' }, T0);
    assert.equal(w.sectors[id].q.theme, 'misc');
  }
  captureNeutral(w, 'pupu', 9, { question: { custom: 'q?' }, answer: 'x' }, T0);
  assert.equal(code(() => guess(w, 'denko', 9, 42, T0 + LOCK_MS)), 'bad_input');
});

test('свой ответ можно изменить: у соперника попытки начинаются заново, ответ не утекает', () => {
  const w = createWorld();
  captureNeutral(w, 'pupu', 4, { question: { bankId: 'q3' }, answer: 'какао' }, T0);
  const t = T0 + LOCK_MS;
  guess(w, 'denko', 4, 'чай', t);
  guess(w, 'denko', 4, 'кофе', t);
  assert.equal(code(() => editAnswer(w, 'denko', 4, 'x', t)), 'not_yours');
  assert.equal(code(() => editAnswer(w, 'pupu', 4, '  ', t)), 'empty_answer');
  assert.equal(editAnswer(w, 'pupu', 4, 'Глинтвейн / глинт', t).changed, true);
  assert.equal(viewFor(w, 'pupu', t).sectors[4].myAnswer, 'Глинтвейн / глинт');
  assert.equal(viewFor(w, 'denko', t).sectors[4].myAttempts.left, 3);
  assert.equal(guess(w, 'denko', 4, 'какао', t).correct, false);
  assert.equal(guess(w, 'denko', 4, 'глинт', t).correct, true);
  assert.ok(!JSON.stringify(viewFor(w, 'denko', t).news).includes('Глинтвейн'));
  assert.ok(!planetSummary(w).toLowerCase().includes('глинтвейн'));
  // пока новый владелец не ответил, менять нечего
  assert.equal(code(() => editAnswer(w, 'denko', 4, 'y', t)), 'not_yours');
});

test('вопрос можно убрать из банка и вернуть', () => {
  const w = createWorld();
  setBankHidden(w, 'pupu', 'q7', true);
  setBankHidden(w, 'denko', 'q2', true);
  assert.deepEqual(viewFor(w, 'denko', T0).hiddenBankIds, ['q2', 'q7']);
  assert.deepEqual(viewFor(w, null, T0).hiddenBankIds, []);
  assert.equal(code(() => captureNeutral(w, 'denko', 0, { question: { bankId: 'q7' }, answer: 'a' }, T0)), 'question_hidden');
  assert.equal(code(() => setBankHidden(w, 'pupu', 'q9999', true)), 'bad_question');
  setBankHidden(w, 'pupu', 'q7', false);
  assert.equal(code(() => captureNeutral(w, 'denko', 0, { question: { bankId: 'q7' }, answer: 'a' }, T0)), 'ok');
  assert.deepEqual(reviveWorld(JSON.parse(JSON.stringify(w))).hiddenBank, ['q2']);
});

test('в журнале у новостей про сектор есть его номер, в том числе у старых записей', () => {
  const w = createWorld();
  captureNeutral(w, 'pupu', 11, { question: { bankId: 'q1' }, answer: 'плов' }, T0);
  w.news.push({ at: T0 + 1, text: 'Пупу заняла сектор №40' }); // запись из старой версии
  const news = viewFor(w, 'denko', T0).news;
  assert.equal(news[0].sector, 11);
  assert.equal(news[1].sector, 39);
});

test('банк вопросов: уникальные id подряд, известные темы, метки рода раскрываются', () => {
  assert.equal(BANK.length, 345);
  // Новых вопросов хватает на всю планету с запасом, прежние остались в банке под своими номерами.
  assert.ok(ACTIVE_BANK.length > 244);
  assert.equal(BANK[0].text, 'Какое блюдо ты можешь есть хоть каждый день?');
  assert.equal(BANK[154].text, 'За что ты благодар{на|ен} этому году?');
  BANK.forEach((q, i) => {
    assert.equal(q.id, `q${i + 1}`);
    assert.ok(Object.hasOwn(THEMES, q.theme), q.text);
    for (const p of ['pupu', 'denko']) assert.ok(!/[{}|]/.test(genderize(q.text, p)), q.text);
  });
  assert.equal(new Set(BANK.map((q) => q.text)).size, BANK.length);
});

test('сводка для «Отправить в чат» — только счёт секторов', () => {
  const w = createWorld();
  assert.equal(planetSummary(w), `💜 Аня — 0 секторов\n💚 Денко — 0 секторов\n⚪ Свободно — ${SECTOR_COUNT} из ${SECTOR_COUNT}`);
  captureNeutral(w, 'pupu', 0, { question: { custom: 'Любимый город?' }, answer: 'Самарканд' }, T0);
  captureNeutral(w, 'denko', 1, { question: { custom: 'Любимый чай?' }, answer: 'пуэр' }, T0);
  captureNeutral(w, 'denko', 2, { question: { custom: 'Любимое море?' }, answer: 'Красное' }, T0);
  const text = planetSummary(w);
  assert.match(text, /Аня — 1 сектор\n/);
  assert.match(text, /Денко — 2 сектора\n/);
  assert.match(text, /Свободно — 119 из 122/);
  for (const secret of ['Самарканд', 'пуэр', 'Красное', 'город']) assert.ok(!text.includes(secret));
});

test('воспоминание помнит, с какой попытки угадали, какой вариант подошёл и все промахи — за все заходы', () => {
  const w = createWorld();
  captureNeutral(w, 'pupu', 2, { question: { bankId: BANK[2].id }, answer: 'Кот / котик / котёнок' }, T0);
  const t = T0 + LOCK_MS;
  for (const g of ['кошка', 'пёс', 'хомяк']) guess(w, 'denko', 2, g, t); // три мимо — пауза
  assert.deepEqual(viewFor(w, 'pupu', t).sectors[2].missed, ['кошка', 'пёс', 'хомяк']);
  guess(w, 'denko', 2, 'попугай', t + BLOCK_MS);
  // и угадывающий, и владелец видят все промахи по этому факту, гость — нет
  assert.deepEqual(viewFor(w, 'denko', t + BLOCK_MS).sectors[2].missed, ['кошка', 'пёс', 'хомяк', 'попугай']);
  assert.equal(viewFor(w, null, t + BLOCK_MS).sectors[2].missed, undefined);
  const r = guess(w, 'denko', 2, 'катик', t + BLOCK_MS); // опечатка в «котик»
  assert.equal(r.correct, true);
  assert.equal(r.memory.tries, 5);
  assert.equal(r.memory.matched, 'котик');
  assert.equal(r.memory.variants, 3);
  assert.equal(r.memory.guess, 'катик');
  assert.deepEqual(r.memory.wrong, ['кошка', 'пёс', 'хомяк', 'попугай']);
  assert.deepEqual(w.sectors[2].missed, []);
});

test('точное совпадение важнее опечатки, повторы вариантов не считаются', () => {
  assert.equal(matchVariant('коты', parseAnswer('кот / коты').variants), 'коты');
  assert.deepEqual(answerParts('Кот / кот /  котик / '), ['Кот', 'котик']);
  const w = createWorld();
  captureNeutral(w, 'denko', 4, { question: { bankId: BANK[4].id }, answer: 'Море' }, T0);
  const m = guess(w, 'pupu', 4, 'море', T0 + LOCK_MS).memory;
  assert.equal(m.tries, 1);
  assert.equal(m.variants, 1);
  assert.deepEqual(m.wrong, []);
});

test('после правки ответа старые промахи в воспоминание не попадают; старый мир без списка промахов читается', () => {
  const w = createWorld();
  captureNeutral(w, 'pupu', 9, { question: { bankId: BANK[9].id }, answer: 'один' }, T0);
  guess(w, 'denko', 9, 'два', T0 + LOCK_MS);
  editAnswer(w, 'pupu', 9, 'три', T0 + LOCK_MS);
  assert.deepEqual(w.sectors[9].missed, []);
  guess(w, 'denko', 9, 'четыре', T0 + LOCK_MS);
  // мир из прошлой версии: промахи лежали только в попытках
  const old = JSON.parse(JSON.stringify(w));
  delete old.sectors[9].missed;
  delete old.tests;
  const back = reviveWorld(old);
  assert.deepEqual(back.sectors[9].missed, ['четыре']);
  assert.deepEqual(back.tests.compat.answers, { pupu: {}, denko: {} });
});

test('имя склоняется, старые записи журнала переименовываются при загрузке', () => {
  const w = createWorld();
  for (const text of ['Пупу заняла сектор №40', 'Денко угадал факт о Пупу и отвоевал сектор №3', 'Денко прошёл тест «Мы». Очередь Пупу', '«Подарок мимо»: Денко согласился с выбором Пупу']) w.news.push({ at: T0, text });
  const back = reviveWorld(JSON.parse(JSON.stringify(w)));
  assert.deepEqual(back.news.map((n) => n.text), ['Аня заняла сектор №40', 'Денко угадал факт об Ане и отвоевал сектор №3', 'Денко прошёл тест «Мы». Очередь Ани', '«Подарок мимо»: Денко согласился с выбором Ани']);
  captureNeutral(w, 'pupu', 5, { question: { custom: 'q?' }, answer: 'да' }, T0);
  guess(w, 'denko', 5, 'да', T0 + LOCK_MS);
  assert.match(w.news.at(-1).text, /угадал факт об Ане и отвоевал/);
});

test('догадка в другом падеже или числе засчитывается, точный вариант важнее', () => {
  const { variants } = parseAnswer('горы / море');
  assert.equal(matchVariant('В горах', variants), 'горы');
  assert.equal(matchVariant('на море', variants), 'море');
  assert.equal(matchVariant('город', variants), null);
  assert.equal(matchVariant('коты', parseAnswer('кот / коты').variants), 'коты');
});

test('повтор неверной догадки не тратит попытку', () => {
  const w = createWorld();
  captureNeutral(w, 'pupu', 0, { question: { bankId: 'q1' }, answer: 'плов' }, T0);
  const t = T0 + LOCK_MS;
  assert.equal(guess(w, 'denko', 0, 'пицца', t).attemptsLeft, 2);
  assert.equal(code(() => guess(w, 'denko', 0, ' Пиццу! ', t + 1)), 'already_tried');
  assert.equal(viewFor(w, 'denko', t + 1).sectors[0].myAttempts.left, 2);
  assert.deepEqual(w.sectors[0].missed.length, 1);
});

test('опустевший сектор можно занять сверх своей половины', () => {
  const w = createWorld();
  captureNeutral(w, 'pupu', 0, { question: { bankId: 'q1' }, answer: 'плов' }, T0);
  guess(w, 'denko', 0, 'плов', T0 + LOCK_MS);
  const t = T0 + 2 * LOCK_MS + 1;
  expireAwaiting(w, t);
  assert.equal(w.sectors[0].owner, null);
  for (const p of ['pupu', 'denko']) w.players[p].neutralCaptures = NEUTRAL_LIMIT;
  assert.equal(code(() => captureNeutral(w, 'pupu', 1, { question: { bankId: 'q2' }, answer: 'x' }, t)), 'neutral_limit');
  captureNeutral(w, 'pupu', 0, { question: { bankId: 'q2' }, answer: 'чай' }, t);
  assert.equal(w.sectors[0].owner, 'pupu');
  assert.equal(w.players.pupu.neutralCaptures, NEUTRAL_LIMIT, 'в половину не считается');
});

test('вопрос, ответ на который уже в альбоме, тому же игроку не выпадает', () => {
  const w = createWorld();
  captureNeutral(w, 'pupu', 0, { question: { bankId: 'q1' }, answer: 'плов' }, T0);
  const r = guess(w, 'denko', 0, 'плов', T0 + LOCK_MS);
  assert.equal(r.need, 'same', 'второй о себе на него ещё не отвечал');
  expireAwaiting(w, T0 + 3 * LOCK_MS);
  // мир из старого файла: у воспоминаний нет номера вопроса
  const raw = JSON.parse(JSON.stringify(w));
  for (const m of raw.sectors[0].memories) delete m.bankId;
  for (const world of [w, reviveWorld(raw)]) {
    const t = T0 + 3 * LOCK_MS;
    assert.deepEqual(viewFor(world, 'pupu', t).toldBankIds, ['q1']);
    assert.deepEqual(viewFor(world, 'denko', t).toldBankIds, []);
    assert.deepEqual(viewFor(world, null, t).toldBankIds, []);
    assert.equal(code(() => captureNeutral(world, 'pupu', 5, { question: { bankId: 'q1' }, answer: 'плов' }, t)), 'question_told');
    captureNeutral(world, 'denko', 5, { question: { bankId: 'q1' }, answer: 'хумус' }, t);
  }
});

test('город переживает потерю сектора, повторный захват и загрузку старого мира', () => {
  const w = createWorld();
  const fact = { question: { custom: 'Любимый цвет?', theme: 'favorite' }, answer: 'Синий' };
  captureNeutral(w, 'pupu', 0, fact, T0);
  const s = w.sectors[0];
  assert.equal(s.cityLevel, 1);
  assert.equal(code(() => guess(w, 'denko', 0, '!!!', T0 + LOCK_MS)), 'empty_guess');
  assert.equal(s.attempts.denko, undefined);
  guess(w, 'denko', 0, 'Красный', T0 + LOCK_MS);
  assert.equal(s.cityLevel, 1);
  guess(w, 'denko', 0, 'Синий', T0 + LOCK_MS);
  expireAwaiting(w, T0 + 2 * LOCK_MS);
  assert.equal(s.cityLevel, 2);
  assert.deepEqual(viewFor(w, null, T0).sectors[0].memories, []);
  assert.equal(s.owner, null);
  const old = structuredClone(w);
  delete old.sectors[0].cityLevel;
  assert.equal(reviveWorld(old).sectors[0].cityLevel, 2);
  captureNeutral(w, 'pupu', 0, fact, T0 + 2 * LOCK_MS);
  assert.equal(viewFor(reviveWorld(w), null, T0).sectors[0].cityLevel, 3);
  assert.equal(s.memories.length, 1);
});
