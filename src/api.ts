// Запросы к серверу игры. Внутри Telegram подтверждаем себя подписанной initData,
// вне Telegram (локальная отладка) игрока выбирают в настройках: заголовок x-dev-as.
export type Player = 'pupu' | 'denko';

export interface Memory {
  id: string;
  sector: number;
  question: string;
  theme: string;
  about: Player;
  answer: string;
  guessedBy: Player;
  at: number;
  // Как угадали (в воспоминаниях до этих полей их нет).
  tries?: number; // с какой попытки, считая все заходы
  guess?: string; // что написал угадавший
  matched?: string; // какой из вариантов автора подошёл
  variants?: number; // сколько вариантов было
  wrong?: string[]; // все неудачные догадки до этого
}

export type TestValue = number | number[] | Player | 'both';

export interface DilemmaPick {
  option: number; // -1 — свой вариант
  own: string;
  why: string;
  at: number;
}

export interface Proposal {
  by: Player;
  text: string;
  at: number;
  reply: { ok: boolean; note: string; counter?: boolean; at: number } | null;
}

export interface DilemmaView {
  status: 'pick' | 'talk' | 'done';
  mine: DilemmaPick | null;
  theirs: DilemmaPick | null;
  theirPicked: boolean;
  proposals: Proposal[];
  result: { how: 'same' | 'compromise' | 'yield'; option?: number; own?: string; text?: string; by?: Player; at: number } | null;
  past: { picks: Partial<Record<Player, DilemmaPick>>; result: DilemmaView['result']; at: number }[];
}

export interface WhoRecord {
  n: number;
  id: string;
  pupu: Player;
  denko: Player;
  at: number;
}

export interface WhoStatsRow {
  id: string;
  n: number; // сколько раз вопрос звучал
  differ: number; // сколько раз разошлись
  mutual: number; // сколько раз показали друг на друга
  last: { pupu: Player; denko: Player } | null;
}

export interface WhoStats {
  answered: number;
  same: number;
  mutual: number;
  self: number;
  differ: number;
  rate: number | null;
  named: Record<Player, number>;
  cats: Record<string, { n: number; same: number }>;
  disputed: WhoStatsRow[];
  mutualIds: WhoStatsRow[];
}

export interface WhoView {
  game: number;
  total: number;
  asked: number;
  cur: { id: string; mine: Player | null; theirs: boolean } | null;
  last: (WhoRecord & { game: number }) | null;
  seen: number;
  log: WhoRecord[];
  all: WhoStats;
}

export interface TestsView {
  compat: {
    mine: Record<string, TestValue>;
    myGuess: Record<string, TestValue>;
    theirs: Record<string, TestValue>;
    theirGuess: Record<string, TestValue>;
    theirCount: number;
    doneAt: Record<Player, number>;
  };
  dilemmas: Record<string, DilemmaView>;
  who: WhoView;
  iq: Record<string, IqRoundView>;
  iqHints: Record<string, string>;
}

export interface SectorView {
  cityLevel: number;
  id: number;
  owner: Player | null;
  lockedUntil: number;
  awaiting?: 'same' | 'new' | 'other' | null;
  q?: { text: string; theme: string; custom: boolean } | null;
  myAnswer?: string | null;
  myAttempts?: { left: number; blockedUntil: number; wrong: string[] };
  theirWrong?: string[];
  missed?: string[];
  memories: (Memory | { id: string; theme: string })[];
}

export interface WorldView {
  me: Player | null;
  now: number;
  limits: { neutral: number; attempts: number; lockMs: number };
  players: Record<Player, { color: string; style: string; neutralLeft: number }>;
  sectors: SectorView[];
  usedBankIds: string[];
  hiddenBankIds: string[];
  toldBankIds: string[];
  news: { at: number; text: string; sector?: number }[];
  tests: TestsView | null;
}

export interface ActResult {
  ok: true;
  world: WorldView;
  correct?: boolean;
  attemptsLeft?: number;
  blockedUntil?: number;
  need?: 'same' | 'new';
  memory?: Memory;
  review?: IqReviewItem[];
  tag?: string; // метка вида мира из ответа: следующий опрос получит 304, если ничего не поменялось
  rev?: number; // номер хода в мире (тот же, что в живом канале)
}

export interface IqScore {
  right: number;
  points: number;
}
/** Раунд «Битвы умов» глазами игрока. */
export interface IqRoundView {
  n: number;
  half: IqScore | null;
  total: IqScore | null;
  theirN: number;
  theirTotal: IqScore | null;
  winner: Player | 'draw' | null;
  cur: { at: number; text: string; art: string; options: string[] } | null;
}
export interface IqReviewItem {
  text: string;
  art: string;
  options: string[];
  right: number;
  why: string;
  mine: { pick: number | null; points: number };
  theirs: { pick: number | null; points: number };
}

export class ApiError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

// Приложение открыто больше суток: Telegram выдал подпись при запуске, и сервер её больше не принимает.
// Игрок при этом остаётся игроком — показываем последний вид и просим открыть приложение заново.
let onExpired = () => {};
export const whenExpired = (fn: () => void) => void (onExpired = fn);
export function expired(): ApiError {
  onExpired();
  return new ApiError('expired', 'Приложение открыто больше суток. Закрой его и открой заново.');
}

const tg = window.Telegram?.WebApp;
export const insideTelegram = Boolean(tg?.initData);

export function devAs(): string {
  return insideTelegram ? '' : (localStorage.getItem('devAs') ?? 'pupu');
}
export function setDevAs(v: string): void {
  localStorage.setItem('devAs', v);
}

/** Кто я для сервера: подписанная initData в Telegram, игрок из настроек — вне его. */
export function headers(): Record<string, string> {
  return { 'content-type': 'application/json', 'x-init-data': tg?.initData ?? '', 'x-dev-as': devAs() };
}

// Метка последнего полученного вида мира: сервер отвечает 304, если для этого человека ничего не поменялось.
let worldTag = '';
let tagFor = '';

/** Свежий вид мира или null, если с прошлого раза ничего не изменилось. */
export async function fetchWorld(): Promise<WorldView | null> {
  const h = headers();
  // Сменился игрок (отладка вне Telegram) — старая метка не подходит.
  if (tagFor !== h['x-dev-as']) worldTag = '';
  tagFor = h['x-dev-as'];
  if (worldTag) h['if-none-match'] = worldTag;
  const res = await fetch('/api/world', { headers: h, cache: 'no-store' });
  if (res.status === 304) return null;
  if (res.status === 401) throw expired();
  if (!res.ok) throw new ApiError('http', `Сервер ответил ${res.status}`);
  const data = (await res.json()) as WorldView;
  worldTag = res.headers.get('etag') ?? '';
  return data;
}

export type Action =
  | 'capture' | 'guess' | 'answer' | 'edit' | 'look' | 'bank'
  | 'compat' | 'dilemma' | 'propose' | 'respond' | 'yield' | 'redo'
  | 'iqstart' | 'iqanswer' | 'iqreview'
  | 'who' | 'who-next' | 'who-new';

export async function act(action: Action, body: object): Promise<ActResult> {
  let res: Response;
  try {
    res = await fetch(`/api/world/${action}`, { method: 'POST', headers: headers(), body: JSON.stringify(body) });
  } catch {
    throw new ApiError('network', 'Нет связи с планетой. Проверь интернет.');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) throw expired();
  if (!res.ok) throw new ApiError(data.error ?? 'http', data.message ?? 'Что-то пошло не так');
  if (data.tag && tagFor === devAs()) worldTag = data.tag;
  return data;
}
