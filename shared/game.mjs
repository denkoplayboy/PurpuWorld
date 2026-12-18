// Правила игры «захват секторов». Чистые функции над объектом мира: без сети, файлов и часов
// (текущее время передаётся параметром now), поэтому всё легко проверить тестами.
import { BANK, BANK_BY_ID, THEMES } from './questions.mjs';
import { NAMES, named, about, renameOldNews } from './names.mjs';
import { SECTOR_COUNT } from './planet.mjs';
import { sameForms } from './forms.mjs';
import { IQ_ROUNDS, IQ_ROUND_BY_ID, IQ_PER_ROUND, iqPoints } from './iq.mjs';
import { IQ_BANK } from './iq-bank.mjs';
import { COMPAT, COMPAT_BY_ID, DILEMMA_BY_ID, cleanValue, MAX_WHY, MAX_PROPOSAL, MAX_OWN, WHO_GAME, WHO_BY_ID, WHO_PICKS, whoStats } from './tests.mjs';

export const PLAYERS = /** @type {const} */ (['pupu', 'denko']);
export { NAMES };
export { SECTOR_COUNT };
// Из нейтральных каждый может захватить не больше половины планеты.
export const NEUTRAL_LIMIT = Math.floor(SECTOR_COUNT / 2);
export const HOUR = 3600_000;
export const LOCK_MS = 24 * HOUR; // захваченный сектор нельзя отвоевать сутки
export const MAX_ATTEMPTS = 3; // попыток угадать, потом пауза
export const BLOCK_MS = 24 * HOUR;
export const MAX_ANSWER = 80;
export const MAX_QUESTION = 140;
export const STYLES = ['glow', 'crystal', 'stripes', 'dots'];
export const DEFAULT_LOOK = {
  pupu: { color: '#a855f7', style: 'glow' },
  denko: { color: '#39ff88', style: 'glow' },
};
const MAX_NEWS = 200;

export class GameError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export const other = (p) => (p === 'pupu' ? 'denko' : 'pupu');

export function createWorld() {
  return {
    version: 1,
    seq: 0,
    players: {
      pupu: { ...DEFAULT_LOOK.pupu, neutralCaptures: 0 },
      denko: { ...DEFAULT_LOOK.denko, neutralCaptures: 0 },
    },
    sectors: Array.from({ length: SECTOR_COUNT }, (_, id) => emptySector(id)),
    news: [],
    hiddenBank: [], // id вопросов, которые игроки убрали из общего банка
    tests: emptyTests(),
  };
}

// Тесты «Мы» и «Дилеммы» (вопросы — shared/tests.mjs). Ответы, как и факты в секторах, второй видит не раньше,
// чем ответит сам: иначе можно подстроиться.
function emptyTests() {
  return {
    compat: { answers: { pupu: {}, denko: {} }, guesses: { pupu: {}, denko: {} }, doneAt: { pupu: 0, denko: 0 } },
    // { [id]: { picks: { pupu?: { option, own, why, at } }, status: 'pick'|'talk'|'done', proposals: [], result, past: [] } }
    dilemmas: {},
    who: emptyWho(),
    // «Битва умов»: { [раунд]: { pupu?: { answers: [{ pick, ms }], cur: { at }|null, doneAt }, denko?: … } }
    iq: {},
  };
}

// «Кто из нас?»: game — номер игры; asked — выданные в этой игре вопросы (без повторов); cur — текущий вопрос
// и тайные выборы; history — сыгранные вопросы с выборами обоих (n — порядковый номер, seq — последний);
// seen[игрок] — номер последнего результата, который человек уже посмотрел и нажал «Дальше».
function emptyWho() {
  return { game: 1, asked: [], cur: null, history: [], seen: { pupu: 0, denko: 0 }, seq: 0 };
}

function emptySector(id) {
  return {
    id,
    owner: null,
    q: null, // { bankId|null, text, theme, custom }
    answers: {}, // { pupu?: {raw, variants[]}, denko?: ... }
    awaiting: null, // 'same' | 'new': новый владелец ещё должен рассказать о себе
    lockedUntil: 0,
    attempts: {}, // { [угадывающий]: { n, wrong[], blockedUntil } }
    missed: [], // все неудачные догадки по нынешнему факту, за все заходы (попадут в воспоминание)
    cityLevel: 0,
    memories: [],
  };
}

// Приводит ответ к виду для сравнения: регистр, ё/е, пунктуация и лишние пробелы не важны.
export function normalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Автор может перечислить через «/» несколько верных вариантов: «кот / котик».
export function parseAnswer(raw) {
  if (raw != null && typeof raw !== 'string') throw new GameError('bad_input', 'Ответ должен быть текстом');
  const text = (raw ?? '').trim();
  if (!text) throw new GameError('empty_answer', 'Напиши ответ');
  if (text.length > MAX_ANSWER) throw new GameError('long_answer', `Ответ длиннее ${MAX_ANSWER} символов`);
  const variants = [...new Set(text.split('/').map(normalize).filter(Boolean))];
  if (!variants.length) throw new GameError('empty_answer', 'В ответе нужны буквы или цифры');
  return { raw: text, variants };
}

// Расстояние Дамерау — Левенштейна (вариант с соседними перестановками).
export function editDistance(a, b) {
  const A = [...a], B = [...b];
  const d = Array.from({ length: A.length + 1 }, (_, i) => [i, ...Array(B.length).fill(0)]);
  for (let j = 1; j <= B.length; j++) d[0][j] = j;
  for (let i = 1; i <= A.length; i++) {
    for (let j = 1; j <= B.length; j++) {
      const cost = A[i - 1] === B[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && A[i - 1] === B[j - 2] && A[i - 2] === B[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[A.length][B.length];
}

// Какой вариант ответа подошёл: точно после нормализации, в другом падеже или числе («гора» — «в горах»),
// а для слов от 5 букв прощается ещё и одна опечатка.
// Точное совпадение важнее опечатки: у «кот / коты» догадка «коты» — это «коты», а не «кот» с опечаткой.
export function matchVariant(guess, variants) {
  const g = normalize(guess);
  if (!g) return null;
  const length = [...g].length;
  const match = variants.find((v) => v === g) ?? variants.find((v) => sameForms(v, g));
  if (match || length < 5) return match ?? null;
  return variants.find((v) => {
    const size = [...v].length;
    return size >= 5 && Math.abs(size - length) <= 1 && editDistance(v, g) <= 1;
  }) ?? null;
}

export const matches = (guess, variants) => matchVariant(guess, variants) !== null;

/** Варианты так, как их написал автор: «Кот / котик» → ['Кот', 'котик'] (без повторов после нормализации). */
export function answerParts(raw) {
  const seen = new Set();
  return String(raw ?? '').split('/').map((p) => p.trim()).filter((p) => {
    const n = normalize(p);
    if (!n || seen.has(n)) return false;
    seen.add(n);
    return true;
  });
}

function sectorOf(world, id) {
  const s = Number.isInteger(id) ? world.sectors[id] : undefined;
  if (!s) throw new GameError('no_sector', 'Нет такого сектора');
  return s;
}

function usedBankIds(world) {
  const used = new Set();
  for (const s of world.sectors) if (s.q?.bankId) used.add(s.q.bankId);
  return used;
}

/** Вопросы банка, ответ игрока на которые уже открыт воспоминанием: второй угадал бы их наверняка. */
function toldBankIds(world, player) {
  const told = new Set();
  for (const s of world.sectors) for (const m of s.memories) if (m.about === player && m.bankId) told.add(m.bankId);
  return told;
}

// Вопрос из банка { bankId } или свой { custom, theme }.
function resolveQuestion(world, question, player) {
  if (question && typeof question.bankId === 'string') {
    const q = BANK_BY_ID.get(question.bankId);
    if (!q) throw new GameError('bad_question', 'Такого вопроса нет');
    if (usedBankIds(world).has(q.id)) throw new GameError('question_used', 'Этот вопрос уже занят другим сектором');
    if (toldBankIds(world, player).has(q.id)) throw new GameError('question_told', 'Твой ответ на этот вопрос уже в альбоме — возьми другой');
    if (world.hiddenBank.includes(q.id)) throw new GameError('question_hidden', 'Этот вопрос убрали из банка');
    return { bankId: q.id, text: q.text, theme: q.theme, custom: false };
  }
  if (question?.custom != null && typeof question.custom !== 'string') throw new GameError('bad_input', 'Вопрос должен быть текстом');
  const text = (question?.custom ?? '').trim().replace(/\s+/g, ' ');
  if (!text) throw new GameError('empty_question', 'Напиши свой вопрос');
  if (text.length > MAX_QUESTION) throw new GameError('long_question', `Вопрос длиннее ${MAX_QUESTION} символов`);
  // Object.hasOwn: тема вроде «constructor» не должна пройти через прототип.
  const theme = typeof question?.theme === 'string' && Object.hasOwn(THEMES, question.theme) ? question.theme : 'misc';
  return { bankId: null, text, theme, custom: true };
}

// sector — номер сектора (индекс), чтобы из журнала можно было перейти к нему. Сам ответ в журнал не попадает.
function addNews(world, now, text, sector = null) {
  world.news.push(sector === null ? { at: now, text } : { at: now, text, sector });
  if (world.news.length > MAX_NEWS) world.news.splice(0, world.news.length - MAX_NEWS);
}

const num = (s) => `№${s.id + 1}`;

/** Захват нейтрального сектора: игрок сразу отвечает на вопрос о себе. */
export function captureNeutral(world, player, sectorId, { question, answer }, now) {
  const s = sectorOf(world, sectorId);
  if (s.owner) throw new GameError('not_neutral', 'Сектор уже занят');
  const me = world.players[player];
  // Опустевший сектор (в нём уже есть воспоминания) можно занять сверх своей половины: иначе, когда обе половины
  // разобраны, он остался бы ничьим навсегда.
  const emptied = s.memories.length > 0;
  if (!emptied && me.neutralCaptures >= NEUTRAL_LIMIT) {
    throw new GameError('neutral_limit', 'Твоя половина планеты уже занята — дальше только отвоёвывать');
  }
  const parsed = parseAnswer(answer);
  const q = resolveQuestion(world, question, player);
  s.cityLevel += 1;
  s.owner = player;
  s.q = q;
  s.answers = { [player]: parsed };
  s.awaiting = null;
  s.lockedUntil = now + LOCK_MS;
  s.attempts = {};
  s.missed = [];
  if (!emptied) me.neutralCaptures += 1;
  addNews(world, now, `${NAMES[player]} ${player === 'pupu' ? 'заняла' : 'занял'} сектор ${num(s)}`, s.id);
  return { sector: s };
}

/** Попытка угадать факт владельца и отвоевать сектор. */
export function guess(world, player, sectorId, text, now) {
  const s = sectorOf(world, sectorId);
  const owner = other(player);
  if (s.owner !== owner) throw new GameError('not_enemy', 'Угадывать можно только в секторе соперника');
  if (s.awaiting || !s.answers[owner]) throw new GameError('awaiting', 'Владелец ещё не ответил на вопрос');
  if (now < s.lockedUntil) throw new GameError('locked', 'Сектор под защитой ещё немного');
  if (text != null && typeof text !== 'string') throw new GameError('bad_input', 'Догадка должна быть текстом');
  const g = (text ?? '').trim();
  if (!g) throw new GameError('empty_guess', 'Напиши догадку');
  if (g.length > MAX_ANSWER) throw new GameError('long_guess', 'Слишком длинная догадка');

  const n = normalize(g);
  if (!n) throw new GameError('empty_guess', 'В догадке нужны буквы или цифры');
  let att = s.attempts[player];
  if (att && att.blockedUntil > now) throw new GameError('blocked', 'Попытки кончились, сектор откроется позже');
  if (!att || att.blockedUntil) att = s.attempts[player] = { n: 0, wrong: [], blockedUntil: 0 };

  const hit = matchVariant(g, s.answers[owner].variants);
  if (hit === null) {
    // Та же неверная догадка (или её форма) ничего нового не проверяет — попытку не тратим. Это же спасает,
    // когда связь оборвалась после хода и человек отправил догадку ещё раз.
    if ((s.missed ?? att.wrong).some((w) => {
      const previous = normalize(w);
      return previous === n || sameForms(previous, n);
    })) {
      throw new GameError('already_tried', 'Это уже пробовали — не то. Попытка не потрачена');
    }
    att.n += 1;
    att.wrong.push(g);
    (s.missed ??= []).push(g);
    if (att.n >= MAX_ATTEMPTS) {
      att.blockedUntil = now + BLOCK_MS;
      addNews(world, now, `${NAMES[player]} не ${player === 'pupu' ? 'смогла' : 'смог'} отвоевать сектор ${num(s)}`, s.id);
    }
    return { correct: false, attemptsLeft: Math.max(0, MAX_ATTEMPTS - att.n), blockedUntil: att.blockedUntil };
  }

  const raw = s.answers[owner].raw;
  const parts = answerParts(raw);
  const missed = s.missed ?? [];
  const memory = {
    id: `m${++world.seq}`,
    sector: s.id,
    question: s.q.text,
    bankId: s.q.bankId,
    theme: s.q.theme,
    about: owner,
    answer: raw,
    guessedBy: player,
    at: now,
    // Как угадали: с какой попытки (за все заходы), какой из вариантов автора подошёл и что пробовали до этого.
    tries: missed.length + 1,
    guess: g,
    matched: parts.find((p) => normalize(p) === hit) ?? hit,
    variants: parts.length,
    wrong: [...missed],
  };
  s.memories.push(memory);
  s.missed = [];
  // Если угадавший уже отвечал на этот вопрос — нужен новый вопрос, иначе он отвечает на этот же.
  const told = s.q.bankId !== null && toldBankIds(world, player).has(s.q.bankId);
  const need = s.answers[player] || told ? 'new' : 'same';
  s.cityLevel += 1;
  s.owner = player;
  s.awaiting = need;
  s.lockedUntil = now + LOCK_MS;
  s.attempts = {};
  if (need === 'new') {
    s.q = null;
    s.answers = {};
  }
  const verb = player === 'pupu' ? 'угадала' : 'угадал';
  addNews(world, now, `${NAMES[player]} ${verb} факт ${about(owner)} и отвоевал${player === 'pupu' ? 'а' : ''} сектор ${num(s)} — город вырос до уровня ${s.cityLevel}`, s.id);
  return { correct: true, memory, need };
}

/**
 * Новый владелец должен рассказать о себе, пока сектор под защитой (24 ч). Не успел — сектор снова нейтральный
 * (воспоминания остаются), иначе его можно было бы удерживать вечно. Возвращает true, если что-то изменилось.
 */
export function expireAwaiting(world, now) {
  let changed = false;
  for (const s of world.sectors) {
    if (!s.awaiting || !s.owner || now < s.lockedUntil) continue;
    const who = s.owner;
    s.owner = null;
    s.awaiting = null;
    s.q = null;
    s.answers = {};
    s.attempts = {};
    s.missed = [];
    s.lockedUntil = 0;
    changed = true;
    addNews(world, now, `Сектор ${num(s)} опустел: ${NAMES[who]} не ${who === 'pupu' ? 'успела' : 'успел'} спрятать там факт`, s.id);
  }
  return changed;
}

/** Новый владелец рассказывает о себе: на тот же вопрос ('same') или на новый ('new'). */
export function answerPending(world, player, sectorId, { question, answer }, now) {
  const s = sectorOf(world, sectorId);
  if (s.owner !== player || !s.awaiting) throw new GameError('not_awaiting', 'Здесь ничего не ждёт ответа');
  const parsed = parseAnswer(answer);
  if (s.awaiting === 'new') {
    s.q = resolveQuestion(world, question, player);
    s.answers = { [player]: parsed };
  } else {
    s.answers[player] = parsed;
  }
  s.awaiting = null;
  s.missed = [];
  addNews(world, now, `${NAMES[player]} ${player === 'pupu' ? 'спрятала' : 'спрятал'} новый факт в секторе ${num(s)}`, s.id);
  return { sector: s };
}

/**
 * Владелец меняет свой ответ в своём секторе (опечатка, передумал). Чтобы это было честно, у соперника
 * обнуляются попытки и пауза в этом секторе, а в журнале появляется запись — без самого ответа.
 */
export function editAnswer(world, player, sectorId, answer, now) {
  const s = sectorOf(world, sectorId);
  if (s.owner !== player || s.awaiting || !s.answers[player]) throw new GameError('not_yours', 'Менять можно только свой ответ в своём секторе');
  const parsed = parseAnswer(answer);
  if (parsed.raw === s.answers[player].raw) return { sector: s, changed: false };
  s.answers[player] = parsed;
  delete s.attempts[other(player)];
  // Прежние догадки были к старому ответу: в воспоминание о новом они не попадут.
  s.missed = [];
  addNews(world, now, `${NAMES[player]} ${player === 'pupu' ? 'изменила' : 'изменил'} ответ в секторе ${num(s)}`, s.id);
  return { sector: s, changed: true };
}

/** Убрать вопрос из общего банка или вернуть его. Уже занятые сектора не трогаем. */
export function setBankHidden(world, player, bankId, hidden) {
  if (typeof bankId !== 'string' || !BANK_BY_ID.has(bankId)) throw new GameError('bad_question', 'Такого вопроса нет');
  const set = new Set(world.hiddenBank);
  if (hidden) set.add(bankId);
  else set.delete(bankId);
  world.hiddenBank = BANK.filter((q) => set.has(q.id)).map((q) => q.id);
  return { hiddenBank: world.hiddenBank };
}

export function setLook(world, player, { color, style }) {
  const p = world.players[player];
  if (color !== undefined) {
    if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) throw new GameError('bad_color', 'Неверный цвет');
    p.color = color.toLowerCase();
  }
  if (style !== undefined) {
    if (!STYLES.includes(style)) throw new GameError('bad_style', 'Неизвестный стиль');
    p.style = style;
  }
  return p;
}

// ───────── тесты ─────────

const MAX_PROPOSALS = 60;
const MAX_PAST = 5;

function text(v, max, what, required = true) {
  if (v != null && typeof v !== 'string') throw new GameError('bad_input', `${what}: нужен текст`);
  const t = (v ?? '').trim().replace(/\s+/g, ' ');
  if (required && !t) throw new GameError('empty_text', `Напиши ${what.toLowerCase()}`);
  if (t.length > max) throw new GameError('long_text', `${what} длиннее ${max} символов`);
  return t;
}

/** Ответ на вопрос теста «Мы». Пока второй не ответил, свой ответ можно поменять; когда ответили оба — он закреплён. */
export function compatAnswer(world, player, { id, value, guess: prediction }, now) {
  const q = typeof id === 'string' ? COMPAT_BY_ID.get(id) : undefined;
  if (!q) throw new GameError('bad_question', 'Такого вопроса нет');
  const v = cleanValue(q, value);
  if (v === null) throw new GameError('bad_input', 'Ответ не подходит к вопросу');
  const c = world.tests.compat;
  const rival = other(player);
  if (Object.hasOwn(c.answers[player], id) && Object.hasOwn(c.answers[rival], id)) {
    throw new GameError('answer_locked', 'Вы оба уже ответили — ответ закреплён');
  }
  let g = null;
  if (q.guess) {
    g = cleanValue(q, prediction);
    if (g === null) throw new GameError('need_guess', `Угадай ещё, что ответит ${NAMES[rival]}`);
  }
  c.answers[player][id] = v;
  if (q.guess) c.guesses[player][id] = g;
  if (!c.doneAt[player] && COMPAT.every((x) => Object.hasOwn(c.answers[player], x.id))) {
    c.doneAt[player] = now;
    const went = `${NAMES[player]} ${player === 'pupu' ? 'прошла' : 'прошёл'} тест «Мы»`;
    addNews(world, now, c.doneAt[rival] ? `${went} — результаты открыты обоим` : `${went}. Очередь ${named(rival, 'gen')}`);
  }
  return { compat: id };
}

function dilemmaOf(world, id, create = false) {
  const d = typeof id === 'string' ? DILEMMA_BY_ID.get(id) : undefined;
  if (!d) throw new GameError('bad_dilemma', 'Такой дилеммы нет');
  let st = world.tests.dilemmas[id];
  if (!st && create) st = world.tests.dilemmas[id] = { picks: {}, status: 'pick', proposals: [], result: null, past: [] };
  if (!st) throw new GameError('not_started', 'Сначала выберите варианты');
  return { d, st };
}

function settle(world, d, st, result, now, news) {
  st.status = 'done';
  st.result = { ...result, at: now };
  addNews(world, now, `«${d.title}»: ${news}`);
}

/** Тайный выбор в дилемме. Совпал со вторым — договорились; нет — начинается поиск компромисса. */
export function dilemmaPick(world, player, { id, option, own, why }, now) {
  const { d, st } = dilemmaOf(world, id, true);
  if (st.status !== 'pick') throw new GameError('picked', 'Вы оба уже выбрали — теперь договариваетесь');
  if (!Number.isInteger(option) || option < -1 || option >= d.options.length) throw new GameError('bad_input', 'Нет такого варианта');
  const ownText = option === -1 ? text(own, MAX_OWN, 'Свой вариант') : '';
  st.picks[player] = { option, own: ownText, why: text(why, MAX_WHY, 'Пояснение', false), at: now };
  const rival = st.picks[other(player)];
  if (!rival) return { dilemma: id };
  const mine = st.picks[player];
  const same = mine.option >= 0 ? mine.option === rival.option : rival.option === -1 && normalize(mine.own) === normalize(rival.own);
  if (same) settle(world, d, st, { how: 'same', option: mine.option, own: mine.own }, now, 'Аня и Денко сразу выбрали одно и то же');
  else st.status = 'talk';
  return { dilemma: id };
}

/** Предложить компромисс. Если второй предлагал своё и ждал ответа, новое предложение — встречное. */
export function dilemmaPropose(world, player, { id, text: t, at }, now) {
  const { st } = dilemmaOf(world, id);
  if (st.status !== 'talk') throw new GameError('not_talk', 'Здесь сейчас не о чем договариваться');
  const proposal = text(t, MAX_PROPOSAL, 'Предложение');
  const last = st.proposals.at(-1);
  if (last && !last.reply) {
    if (last.by === player) {
      last.text = proposal; // поправить своё, пока второй не ответил
      last.at = now;
      return { dilemma: id };
    }
    sameProposal(last, at);
    last.reply = { ok: false, note: '', counter: true, at: now };
  }
  st.proposals.push({ by: player, text: proposal, at: now, reply: null });
  if (st.proposals.length > MAX_PROPOSALS) st.proposals.splice(0, st.proposals.length - MAX_PROPOSALS);
  return { dilemma: id };
}

/** Отвечают на то предложение, которое было на экране: пока человек думал, второй мог его поправить. */
function sameProposal(last, at) {
  if (at != null && at !== last.at) throw new GameError('proposal_changed', 'Предложение изменилось — посмотри ещё раз');
}

/** Ответ на предложение второго: «да» — договорились, «нет» (можно с пояснением) — ищете дальше. */
export function dilemmaRespond(world, player, { id, ok, note, at }, now) {
  const { d, st } = dilemmaOf(world, id);
  const last = st.proposals.at(-1);
  if (st.status !== 'talk' || !last || last.reply || last.by === player) throw new GameError('no_proposal', 'Нет предложения, которое ждёт твоего ответа');
  sameProposal(last, at);
  last.reply = { ok: ok === true, note: text(note, MAX_WHY, 'Пояснение', false), at: now };
  if (ok === true) settle(world, d, st, { how: 'compromise', text: last.text, by: last.by }, now, 'Аня и Денко нашли компромисс');
  return { dilemma: id };
}

/** Согласиться с выбором второго — тоже договорённость. */
export function dilemmaYield(world, player, { id }, now) {
  const { d, st } = dilemmaOf(world, id);
  if (st.status !== 'talk') throw new GameError('not_talk', 'Здесь сейчас не о чем договариваться');
  const theirs = st.picks[other(player)];
  settle(world, d, st, { how: 'yield', by: player, option: theirs.option, own: theirs.own }, now, `${NAMES[player]} ${player === 'pupu' ? 'согласилась' : 'согласился'} с выбором ${named(other(player), 'gen')}`);
  return { dilemma: id };
}

/** Вернуться к решённой дилемме: прежний итог уходит в историю, выбираете заново. */
export function dilemmaRedo(world, player, { id }, now) {
  const { st } = dilemmaOf(world, id);
  if (st.status !== 'done') throw new GameError('not_done', 'Эта дилемма ещё не решена');
  st.past = [...(st.past ?? []), { picks: st.picks, result: st.result, proposals: st.proposals.length, at: now }].slice(-MAX_PAST);
  st.picks = {};
  st.proposals = [];
  st.result = null;
  st.status = 'pick';
  return { dilemma: id };
}

// ───────── «Кто из нас?» ─────────

const MAX_WHO_HISTORY = 3000;

/**
 * Следующий вопрос игры. Без повторов внутри игры; тема — не та, что у прошлого вопроса, и из тех, где вопросов
 * осталось больше всего (так чередования хватает до самого конца игры); настроение по возможности тоже другое;
 * из подходящих — те, что за все игры звучали реже всего, а среди них — случайный.
 */
export function dealWho(w, rnd = Math.random) {
  const asked = new Set(w.asked);
  const left = WHO_GAME.filter((q) => !asked.has(q.id));
  if (!left.length) return null;
  const last = WHO_BY_ID.get(w.asked.at(-1));
  const inCat = new Map();
  for (const q of left) inCat.set(q.cat, (inCat.get(q.cat) ?? 0) + 1);
  let cats = [...inCat.keys()].filter((c) => c !== last?.cat);
  if (!cats.length) cats = [...inCat.keys()];
  const most = Math.max(...cats.map((c) => inCat.get(c)));
  const slack = left.length > 24 ? 1 : 0; // ближе к концу — строго, чтобы не осталась одна тема
  cats = cats.filter((c) => inCat.get(c) >= most - slack);
  const cat = cats[Math.floor(rnd() * cats.length)];
  let pool = left.filter((q) => q.cat === cat);
  const otherTone = pool.filter((q) => q.tone !== last?.tone);
  if (otherTone.length) pool = otherTone;
  const times = new Map();
  for (const r of w.history) times.set(r.id, (times.get(r.id) ?? 0) + 1);
  const fewest = Math.min(...pool.map((q) => times.get(q.id) ?? 0));
  pool = pool.filter((q) => (times.get(q.id) ?? 0) === fewest);
  return pool[Math.floor(rnd() * pool.length)];
}

function dealInto(w, now, rnd) {
  const q = dealWho(w, rnd);
  if (!q) return;
  w.asked.push(q.id);
  w.cur = { id: q.id, picks: {}, at: now };
}

/** Тайный выбор: 'pupu' или 'denko'. Пока второй не выбрал, свой можно поменять. Выбрали оба — вопрос сыгран. */
export function whoAnswer(world, player, { id, pick }, now) {
  const w = world.tests.who;
  if (!w.cur || w.cur.id !== id) throw new GameError('who_moved', 'Этот вопрос уже позади — вот следующий');
  if (!WHO_PICKS.includes(pick)) throw new GameError('bad_input', `Выбери: ${NAMES.pupu} или ${NAMES.denko}`);
  w.cur.picks[player] = pick;
  if (!Object.hasOwn(w.cur.picks, other(player))) return { who: id };
  w.seq += 1;
  w.history.push({ n: w.seq, id, game: w.game, pupu: w.cur.picks.pupu, denko: w.cur.picks.denko, at: now });
  if (w.history.length > MAX_WHO_HISTORY) w.history.splice(0, w.history.length - MAX_WHO_HISTORY);
  w.cur = null;
  return { who: id };
}

/**
 * «Дальше»: человек посмотрел результат. Если нового вопроса ещё нет — выдать его (второй, нажав «Дальше» позже,
 * попадёт на тот же вопрос, а не пропустит его). Когда вопросы игры кончились, вопроса нет — пора начать новую.
 */
export function whoNext(world, player, now, rnd = Math.random) {
  const w = world.tests.who;
  w.seen[player] = w.seq;
  if (!w.cur) dealInto(w, now, rnd);
  return { who: w.cur?.id ?? null };
}

/** Новая игра: вопросы снова все доступны (сначала — те, что звучали реже). Прошлые итоги остаются в истории. */
export function whoNewGame(world, player, now, rnd = Math.random) {
  const w = world.tests.who;
  w.game += 1;
  w.asked = [];
  w.cur = null;
  w.seen[player] = w.seq;
  dealInto(w, now, rnd);
  addNews(world, now, `${NAMES[player]} ${player === 'pupu' ? 'начала' : 'начал'} новую игру «Кто из нас?»`);
  return { who: w.cur?.id ?? null };
}

/** «Кто из нас?» глазами игрока: свой выбор — да, выбор второго — только когда выбрали оба. */
function whoView(w, viewer) {
  const rival = other(viewer);
  const log = w.history.filter((r) => r.game === w.game).map(({ n, id, pupu, denko, at }) => ({ n, id, pupu, denko, at }));
  return {
    game: w.game,
    total: WHO_GAME.length,
    asked: w.asked.length,
    cur: w.cur ? { id: w.cur.id, mine: w.cur.picks[viewer] ?? null, theirs: Object.hasOwn(w.cur.picks, rival) } : null,
    last: w.history.at(-1) ?? null,
    seen: w.seen[viewer],
    log,
    all: whoStats(w.history),
  };
}

function reviveWho(x) {
  const w = emptyWho();
  if (!x || typeof x !== 'object') return w;
  const pick = (v) => WHO_PICKS.includes(v);
  w.game = Number.isSafeInteger(x.game) && x.game > 0 ? x.game : 1;
  w.history = (Array.isArray(x.history) ? x.history : [])
    .filter((r) => r && WHO_BY_ID.has(r.id) && pick(r.pupu) && pick(r.denko) && Number.isSafeInteger(r.n))
    .slice(-MAX_WHO_HISTORY)
    .map((r) => ({ n: r.n, id: r.id, game: Number.isSafeInteger(r.game) ? r.game : w.game, pupu: r.pupu, denko: r.denko, at: Number(r.at) || 0 }));
  w.seq = Math.max(Number.isSafeInteger(x.seq) ? x.seq : 0, ...w.history.map((r) => r.n));
  w.asked = [...new Set((Array.isArray(x.asked) ? x.asked : []).filter((id) => WHO_BY_ID.has(id)))];
  if (x.cur && WHO_BY_ID.has(x.cur.id)) {
    const picks = {};
    for (const p of PLAYERS) if (pick(x.cur.picks?.[p])) picks[p] = x.cur.picks[p];
    w.cur = { id: x.cur.id, picks, at: Number(x.cur.at) || 0 };
    if (!w.asked.includes(w.cur.id)) w.asked.push(w.cur.id);
  }
  for (const p of PLAYERS) w.seen[p] = Math.min(w.seq, Math.max(0, Number(x.seen?.[p]) || 0));
  return w;
}

// ───────── «Битва умов» ─────────

const IQ_HALF = IQ_PER_ROUND / 2;
const IQ_GRACE_MS = 2000; // ответ на последней секунде может задержаться в сети

function iqSide(world, roundId, player, create = false) {
  if (typeof roundId !== 'string' || !IQ_ROUND_BY_ID.has(roundId)) throw new GameError('bad_round', 'Такого раунда нет');
  const r = create ? (world.tests.iq[roundId] ??= {}) : world.tests.iq[roundId];
  if (create && !r[player]) r[player] = { answers: [], cur: null, doneAt: 0 };
  return r?.[player] ?? null;
}

/** Очки за первые count ответов раунда. */
function iqScore(roundId, side, count = IQ_PER_ROUND) {
  const { limit } = IQ_ROUND_BY_ID.get(roundId);
  let right = 0, points = 0;
  side.answers.slice(0, count).forEach((a, i) => {
    const ok = a.pick === null ? null : a.pick === IQ_BANK[roundId][i].right;
    if (ok) right += 1;
    points += iqPoints(ok, a.ms, limit);
  });
  return { right, points };
}

/** Кто победил в раунде: игрок, 'draw' или null, пока не закончили оба. */
function iqWinner(roundId, r) {
  if (!PLAYERS.every((p) => r?.[p]?.doneAt)) return null;
  const a = iqScore(roundId, r.pupu).points, b = iqScore(roundId, r.denko).points;
  return a === b ? 'draw' : a > b ? 'pupu' : 'denko';
}

function iqPush(world, roundId, player, pick, ms, now) {
  const r = world.tests.iq[roundId];
  const side = r[player];
  side.answers.push({ pick, ms });
  side.cur = null;
  if (side.answers.length < IQ_PER_ROUND) return;
  side.doneAt = now;
  const { title } = IQ_ROUND_BY_ID.get(roundId);
  const win = iqWinner(roundId, r);
  const ended = win === null ? '' : win === 'draw' ? ' — ничья!' : ` — раунд за ${named(win, 'ins')}!`;
  addNews(world, now, `«Битва умов», ${title.toLowerCase()}: ${NAMES[player]} ${player === 'pupu' ? 'закончила' : 'закончил'} раунд${ended}`);
}

/** Вышло время на открытый вопрос (или приложение закрыли): он засчитывается как пропуск. true — что-то изменилось. */
export function expireIq(world, now) {
  let changed = false;
  for (const { id, limit } of IQ_ROUNDS) {
    for (const p of PLAYERS) {
      const cur = world.tests.iq[id]?.[p]?.cur;
      if (!cur || now - cur.at <= limit * 1000 + IQ_GRACE_MS) continue;
      iqPush(world, id, p, null, limit * 1000, now);
      changed = true;
    }
  }
  return changed;
}

/** «Готов»: открыть следующий вопрос раунда и запустить время. Повторное нажатие время не сбрасывает. */
export function iqStart(world, player, { round }, now) {
  const side = iqSide(world, round, player, true);
  if (side.doneAt) throw new GameError('round_done', 'Этот раунд уже пройден');
  if (!side.cur) side.cur = { at: now };
  return { round };
}

/** Ответ на открытый вопрос; pick = null — «не знаю». n — номер вопроса, чтобы повтор запроса не ответил на следующий. */
export function iqAnswer(world, player, { round, n, pick }, now) {
  const side = iqSide(world, round, player);
  if (!side?.cur || n !== side.answers.length) throw new GameError('no_question', 'Время на этот вопрос уже вышло');
  if (pick !== null && !(Number.isInteger(pick) && pick >= 0 && pick < 4)) throw new GameError('bad_input', 'Нет такого варианта');
  const { limit } = IQ_ROUND_BY_ID.get(round);
  iqPush(world, round, player, pick, Math.max(0, Math.min(limit * 1000, now - side.cur.at)), now);
  return { round };
}

/** Разбор раунда с верными ответами — только когда закончили оба. */
export function iqReview(world, player, { round }) {
  const mine = iqSide(world, round, player);
  const theirs = iqSide(world, round, other(player));
  if (!mine?.doneAt || !theirs?.doneAt) throw new GameError('not_done', 'Разбор откроется, когда раунд закончите оба');
  const { limit } = IQ_ROUND_BY_ID.get(round);
  const shown = (a, q) => ({ pick: a.pick, points: iqPoints(a.pick === null ? null : a.pick === q.right, a.ms, limit) });
  return { review: IQ_BANK[round].map((q, i) => ({ ...q, mine: shown(mine.answers[i], q), theirs: shown(theirs.answers[i], q) })) };
}

/**
 * Раунды глазами игрока. До «Готов» видна только тема следующего вопроса, верных ответов тут нет никогда, свой счёт —
 * на середине и в конце, счёт второго — когда закончили оба (раньше видно лишь, сколько вопросов он прошёл).
 */
function iqView(world, viewer) {
  const out = {};
  for (const { id } of IQ_ROUNDS) {
    const r = world.tests.iq[id];
    if (!r) continue;
    const me = r[viewer], rival = r[other(viewer)];
    const n = me?.answers.length ?? 0;
    const winner = iqWinner(id, r);
    const q = IQ_BANK[id][n];
    out[id] = {
      n,
      half: n >= IQ_HALF ? iqScore(id, me, IQ_HALF) : null,
      total: me?.doneAt ? iqScore(id, me) : null,
      theirN: rival?.answers.length ?? 0,
      theirTotal: winner ? iqScore(id, rival) : null,
      winner,
      cur: me?.cur ? { at: me.cur.at, text: q.text, art: q.art, options: q.options } : null,
    };
  }
  return out;
}

/** Тема следующего вопроса в каждом раунде — для предпросмотра перед «Готов». */
function iqHints(world, viewer) {
  return Object.fromEntries(IQ_ROUNDS.map(({ id }) => [id, IQ_BANK[id][world.tests.iq[id]?.[viewer]?.answers.length ?? 0]?.hint ?? '']));
}

function reviveIq(data) {
  const out = {};
  for (const { id, limit } of IQ_ROUNDS) {
    for (const p of PLAYERS) {
      const side = data?.[id]?.[p];
      if (!side || !Array.isArray(side.answers)) continue;
      const answers = side.answers.slice(0, IQ_PER_ROUND).map((a) => ({
        pick: Number.isInteger(a?.pick) && a.pick >= 0 && a.pick < 4 ? a.pick : null,
        ms: Math.max(0, Math.min(limit * 1000, Number(a?.ms) || 0)),
      }));
      const full = answers.length === IQ_PER_ROUND;
      (out[id] ??= {})[p] = { answers, cur: !full && Number.isFinite(side.cur?.at) ? { at: side.cur.at } : null, doneAt: full ? Number(side.doneAt) || 1 : 0 };
    }
  }
  return out;
}

/** Тесты глазами игрока: ответы второго — только там, где ответил и он сам. */
function testsView(world, viewer) {
  const c = world.tests.compat;
  const rival = other(viewer);
  const theirs = {};
  const theirGuess = {};
  for (const id of Object.keys(c.answers[viewer])) {
    if (!Object.hasOwn(c.answers[rival], id)) continue;
    theirs[id] = c.answers[rival][id];
    if (Object.hasOwn(c.guesses[rival], id)) theirGuess[id] = c.guesses[rival][id];
  }
  const dilemmas = {};
  for (const [id, st] of Object.entries(world.tests.dilemmas)) {
    const mine = st.picks[viewer] ?? null;
    const their = st.picks[rival] ?? null;
    dilemmas[id] = { status: st.status, mine, theirs: mine ? their : null, theirPicked: Boolean(their), proposals: st.proposals, result: st.result, past: st.past ?? [] };
  }
  return {
    compat: { mine: c.answers[viewer], myGuess: c.guesses[viewer], theirs, theirGuess, theirCount: Object.keys(c.answers[rival]).length, doneAt: c.doneAt },
    dilemmas,
    who: whoView(world.tests.who, viewer),
    iq: iqView(world, viewer),
    iqHints: iqHints(world, viewer),
  };
}

function reviveTests(t) {
  const out = emptyTests();
  if (!t || typeof t !== 'object') return out;
  for (const p of PLAYERS) {
    for (const key of ['answers', 'guesses']) {
      for (const [id, v] of Object.entries(t.compat?.[key]?.[p] ?? {})) {
        const q = COMPAT_BY_ID.get(id);
        const value = q ? cleanValue(q, v) : null;
        if (value !== null) out.compat[key][p][id] = value;
      }
    }
    out.compat.doneAt[p] = Number(t.compat?.doneAt?.[p]) || 0;
  }
  for (const [id, st] of Object.entries(t.dilemmas ?? {})) {
    if (!DILEMMA_BY_ID.has(id) || !st || typeof st !== 'object') continue;
    out.dilemmas[id] = {
      picks: st.picks && typeof st.picks === 'object' ? st.picks : {},
      status: ['pick', 'talk', 'done'].includes(st.status) ? st.status : 'pick',
      proposals: Array.isArray(st.proposals) ? st.proposals : [],
      result: st.result ?? null,
      past: Array.isArray(st.past) ? st.past : [],
    };
  }
  out.who = reviveWho(t.who);
  out.iq = reviveIq(t.iq);
  return out;
}

/** Что видит конкретный человек: свои ответы — да, ответы соперника — никогда. viewer = null — гость. */
export function viewFor(world, viewer, now) {
  const isPlayer = viewer === 'pupu' || viewer === 'denko';
  const players = {};
  for (const p of PLAYERS) {
    const { color, style, neutralCaptures } = world.players[p];
    players[p] = { color, style, neutralLeft: NEUTRAL_LIMIT - neutralCaptures };
  }
  const sectors = world.sectors.map((s) => {
    const base = { id: s.id, cityLevel: s.cityLevel, owner: s.owner, lockedUntil: s.lockedUntil };
    if (!isPlayer) return { ...base, memories: [] };
    const mine = s.attempts[viewer];
    const theirs = s.attempts[other(viewer)];
    return {
      ...base,
      awaiting: s.owner === viewer ? s.awaiting : s.awaiting ? 'other' : null,
      q: s.q ? { text: s.q.text, theme: s.q.theme, custom: s.q.custom } : null,
      myAnswer: s.answers[viewer]?.raw ?? null,
      myAttempts: mine
        ? { left: mine.blockedUntil > now ? 0 : mine.blockedUntil ? MAX_ATTEMPTS : MAX_ATTEMPTS - mine.n, blockedUntil: mine.blockedUntil > now ? mine.blockedUntil : 0, wrong: mine.blockedUntil && mine.blockedUntil <= now ? [] : mine.wrong }
        : { left: MAX_ATTEMPTS, blockedUntil: 0, wrong: [] },
      // Владелец видит, какие варианты пробовал соперник.
      theirWrong: s.owner === viewer && theirs ? theirs.wrong : [],
      // Все догадки по нынешнему факту за все заходы: их делал только соперник владельца, так что видят оба.
      missed: s.owner ? s.missed ?? [] : [],
      memories: s.memories,
    };
  });
  return {
    me: isPlayer ? viewer : null,
    now,
    limits: { neutral: NEUTRAL_LIMIT, attempts: MAX_ATTEMPTS, lockMs: LOCK_MS },
    players,
    sectors,
    usedBankIds: isPlayer ? [...usedBankIds(world)] : [],
    hiddenBankIds: isPlayer ? world.hiddenBank : [],
    toldBankIds: isPlayer ? [...toldBankIds(world, viewer)] : [],
    news: isPlayer ? world.news.map(withSector) : [],
    tests: isPlayer ? testsView(world, viewer) : null,
  };
}

// В старых записях журнала номера сектора нет отдельным полем — достаём его из текста «№12».
function withSector(n) {
  if (Number.isInteger(n.sector)) return n;
  const m = /№(\d+)/.exec(n.text);
  const id = m ? Number(m[1]) - 1 : -1;
  return id >= 0 && id < SECTOR_COUNT ? { ...n, sector: id } : n;
}

/** Журнал для сообщения «Отправить в чат»: последние события, без самих ответов. */
const plural = (n, one, few, many) => {
  const d = n % 10, dd = n % 100;
  return d === 1 && dd !== 11 ? one : d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? few : many;
};

/**
 * Короткая сводка «как планета выглядит сейчас» для сообщения «Отправить в чат»: только счёт секторов.
 * Ответов и журнала тут нет — сообщение может уйти в любой чат.
 */
export function planetSummary(world) {
  const owned = { pupu: 0, denko: 0 };
  for (const s of world.sectors) if (s.owner) owned[s.owner] += 1;
  const free = SECTOR_COUNT - owned.pupu - owned.denko;
  const n = (k) => `${k} ${plural(k, 'сектор', 'сектора', 'секторов')}`;
  return [`💜 ${NAMES.pupu} — ${n(owned.pupu)}`, `💚 ${NAMES.denko} — ${n(owned.denko)}`, `⚪ Свободно — ${free} из ${SECTOR_COUNT}`].join('\n');
}

/** Загрузка с проверкой: старый или повреждённый файл не должен уронить сервер. */
export function reviveWorld(data) {
  const w = createWorld();
  if (!data || typeof data !== 'object' || !Array.isArray(data.sectors)) return w;
  w.seq = Number(data.seq) || 0;
  for (const p of PLAYERS) Object.assign(w.players[p], data.players?.[p] ?? {});
  for (const s of data.sectors) {
    if (!s || !Number.isInteger(s.id) || !w.sectors[s.id]) continue;
    const sector = (w.sectors[s.id] = { ...emptySector(s.id), ...s });
    if (!Array.isArray(sector.memories)) sector.memories = [];
    // До появления счётчика известны только основание города и успешные угадывания.
    const minimum = sector.owner || sector.memories.length ? 1 + sector.memories.length : 0;
    sector.cityLevel = Number.isSafeInteger(s.cityLevel) ? Math.max(minimum, s.cityLevel) : minimum;
    // В мирах до списка промахов он собирается из попыток, сохранённых в секторе.
    // В старых воспоминаниях нет номера вопроса банка — узнаём его по тексту.
    for (const m of sector.memories) if (m && m.bankId === undefined) m.bankId = BANK.find((q) => q.text === m.question)?.id ?? null;
    if (!Array.isArray(s.missed)) sector.missed = Object.values(sector.attempts ?? {}).flatMap((a) => (Array.isArray(a?.wrong) ? a.wrong : []));
  }
  w.news = Array.isArray(data.news) ? data.news.slice(-MAX_NEWS) : [];
  for (const n of w.news) if (typeof n?.text === 'string') n.text = renameOldNews(n.text);
  w.hiddenBank = Array.isArray(data.hiddenBank) ? data.hiddenBank.filter((id) => BANK_BY_ID.has(id)) : [];
  w.tests = reviveTests(data.tests);
  return w;
}

export { BANK, THEMES };
