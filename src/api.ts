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
}

export interface SectorView {
  id: number;
  owner: Player | null;
  lockedUntil: number;
  awaiting?: 'same' | 'new' | 'other' | null;
  q?: { text: string; theme: string; custom: boolean } | null;
  myAnswer?: string | null;
  myAttempts?: { left: number; blockedUntil: number; wrong: string[] };
  theirWrong?: string[];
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
  news: { at: number; text: string; sector?: number }[];
}

export interface ActResult {
  ok: true;
  world: WorldView;
  correct?: boolean;
  attemptsLeft?: number;
  blockedUntil?: number;
  need?: 'same' | 'new';
  memory?: Memory;
}

export class ApiError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

const tg = window.Telegram?.WebApp;
export const insideTelegram = Boolean(tg?.initData);

export function devAs(): string {
  return insideTelegram ? '' : (localStorage.getItem('devAs') ?? 'pupu');
}
export function setDevAs(v: string): void {
  localStorage.setItem('devAs', v);
}

function headers(): Record<string, string> {
  return { 'content-type': 'application/json', 'x-init-data': tg?.initData ?? '', 'x-dev-as': devAs() };
}

export async function fetchWorld(): Promise<WorldView> {
  const res = await fetch('/api/world', { headers: headers(), cache: 'no-store' });
  if (!res.ok) throw new ApiError('http', `Сервер ответил ${res.status}`);
  return res.json();
}

export async function act(action: 'capture' | 'guess' | 'answer' | 'edit' | 'look' | 'bank', body: object): Promise<ActResult> {
  let res: Response;
  try {
    res = await fetch(`/api/world/${action}`, { method: 'POST', headers: headers(), body: JSON.stringify(body) });
  } catch {
    throw new ApiError('network', 'Нет связи с планетой. Проверь интернет.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error ?? 'http', data.message ?? 'Что-то пошло не так');
  return data;
}
