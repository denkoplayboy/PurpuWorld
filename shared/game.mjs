// Правила игры «захват секторов». Чистые функции над объектом мира: без сети, файлов и часов
// (текущее время передаётся параметром now), поэтому всё легко проверить тестами.
import { BANK, BANK_BY_ID, THEMES } from './questions.mjs';

export const PLAYERS = /** @type {const} */ (['pupu', 'denko']);
export const NAMES = { pupu: 'Пупу', denko: 'Денко' };
// Число секторов совпадает с сеткой на клиенте (src/planet/grid.ts).
export const SECTOR_COUNT = 122;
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
  };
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

// Совпадение догадки с ответом: точно после нормализации, а для слов от 5 букв прощается одна опечатка.
export function matches(guess, variants) {
  const g = normalize(guess);
  if (!g) return false;
  return variants.some((v) => v === g || (Math.min([...v].length, [...g].length) >= 5 && editDistance(v, g) <= 1));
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

// Вопрос из банка { bankId } или свой { custom, theme }.
function resolveQuestion(world, question) {
  if (question && typeof question.bankId === 'string') {
    const q = BANK_BY_ID.get(question.bankId);
    if (!q) throw new GameError('bad_question', 'Такого вопроса нет');
    if (usedBankIds(world).has(q.id)) throw new GameError('question_used', 'Этот вопрос уже занят другим сектором');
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
  if (me.neutralCaptures >= NEUTRAL_LIMIT) {
    throw new GameError('neutral_limit', 'Твоя половина планеты уже занята — дальше только отвоёвывать');
  }
  const parsed = parseAnswer(answer);
  const q = resolveQuestion(world, question);
  s.owner = player;
  s.q = q;
  s.answers = { [player]: parsed };
  s.awaiting = null;
  s.lockedUntil = now + LOCK_MS;
  s.attempts = {};
  me.neutralCaptures += 1;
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

  let att = s.attempts[player];
  if (att && att.blockedUntil > now) throw new GameError('blocked', 'Попытки кончились, сектор откроется позже');
  if (!att || att.blockedUntil) att = s.attempts[player] = { n: 0, wrong: [], blockedUntil: 0 };

  if (!matches(g, s.answers[owner].variants)) {
    att.n += 1;
    att.wrong.push(g);
    if (att.n >= MAX_ATTEMPTS) {
      att.blockedUntil = now + BLOCK_MS;
      addNews(world, now, `${NAMES[player]} не ${player === 'pupu' ? 'смогла' : 'смог'} отвоевать сектор ${num(s)}`, s.id);
    }
    return { correct: false, attemptsLeft: Math.max(0, MAX_ATTEMPTS - att.n), blockedUntil: att.blockedUntil };
  }

  const memory = {
    id: `m${++world.seq}`,
    sector: s.id,
    question: s.q.text,
    theme: s.q.theme,
    about: owner,
    answer: s.answers[owner].raw,
    guessedBy: player,
    at: now,
  };
  s.memories.push(memory);
  // Если угадавший уже отвечал на этот вопрос — нужен новый вопрос, иначе он отвечает на этот же.
  const need = s.answers[player] ? 'new' : 'same';
  s.owner = player;
  s.awaiting = need;
  s.lockedUntil = now + LOCK_MS;
  s.attempts = {};
  if (need === 'new') {
    s.q = null;
    s.answers = {};
  }
  const verb = player === 'pupu' ? 'угадала' : 'угадал';
  addNews(world, now, `${NAMES[player]} ${verb} факт о ${owner === 'pupu' ? 'Пупу' : 'Денко'} и отвоевал${player === 'pupu' ? 'а' : ''} сектор ${num(s)} — там выросло воспоминание (${THEMES[memory.theme].building})`, s.id);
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
    s.q = resolveQuestion(world, question);
    s.answers = { [player]: parsed };
  } else {
    s.answers[player] = parsed;
  }
  s.awaiting = null;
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

/** Что видит конкретный человек: свои ответы — да, ответы соперника — никогда. viewer = null — гость. */
export function viewFor(world, viewer, now) {
  const isPlayer = viewer === 'pupu' || viewer === 'denko';
  const players = {};
  for (const p of PLAYERS) {
    const { color, style, neutralCaptures } = world.players[p];
    players[p] = { color, style, neutralLeft: NEUTRAL_LIMIT - neutralCaptures };
  }
  const sectors = world.sectors.map((s) => {
    const base = { id: s.id, owner: s.owner, lockedUntil: s.lockedUntil };
    if (!isPlayer) return { ...base, memories: s.memories.map((m) => ({ id: m.id, theme: m.theme })) };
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
    news: isPlayer ? world.news.map(withSector) : [],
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
export function newsDigest(world, { max = 900, tz = 'Asia/Tashkent' } = {}) {
  const fmt = new Intl.DateTimeFormat('ru-RU', { timeZone: tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const owned = { pupu: 0, denko: 0 };
  let memories = 0;
  for (const s of world.sectors) {
    if (s.owner) owned[s.owner] += 1;
    memories += s.memories.length;
  }
  const head = `💜 Пупу: ${owned.pupu} · 💚 Денко: ${owned.denko} · 🏛 воспоминаний: ${memories}`;
  const lines = [];
  let len = head.length;
  for (const n of [...world.news].reverse()) {
    const line = `• ${fmt.format(n.at)} — ${n.text}`;
    if (len + line.length + 1 > max) break;
    lines.push(line);
    len += line.length + 1;
  }
  return lines.length ? `${head}\n${lines.join('\n')}` : `${head}\nПока тихо: планета ждёт первых захватов.`;
}

/** Загрузка с проверкой: старый или повреждённый файл не должен уронить сервер. */
export function reviveWorld(data) {
  const w = createWorld();
  if (!data || typeof data !== 'object' || !Array.isArray(data.sectors)) return w;
  w.seq = Number(data.seq) || 0;
  for (const p of PLAYERS) Object.assign(w.players[p], data.players?.[p] ?? {});
  for (const s of data.sectors) if (s && Number.isInteger(s.id) && w.sectors[s.id]) w.sectors[s.id] = { ...emptySector(s.id), ...s };
  w.news = Array.isArray(data.news) ? data.news.slice(-MAX_NEWS) : [];
  w.hiddenBank = Array.isArray(data.hiddenBank) ? data.hiddenBank.filter((id) => BANK_BY_ID.has(id)) : [];
  return w;
}

export { BANK, THEMES };
