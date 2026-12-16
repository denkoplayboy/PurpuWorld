// Живой канал: один долгий запрос GET /api/live на открытое приложение. Сервер отвечает сразу, как только что-то
// поменялось (кто держит сердечко, общий счёт сердечек, ход в мире), а без перемен — через ~25 секунд.
// Так второй игрок видит нажатия и ходы почти сразу, без частых опросов. Пока приложение свёрнуто — молчим.
import { headers, type Player } from './api';

export interface LiveState {
  v: string; // метка состояния: с ней сервер ждёт перемен
  now: number; // время сервера (мс)
  hearts: number;
  rev: number; // номер хода в мире: поменялся — пора забрать свежий вид мира
  holding: Record<Player, boolean>;
  count: number;
  together: number; // сколько мс оба держат сердечко (0 — не оба)
  waited?: number; // сколько сервер ждал перемен перед ответом
}

type Listener = (s: LiveState, fresh: boolean) => void;

const listeners = new Set<Listener>();
const statusListeners = new Set<(online: boolean) => void>();
let last: LiveState | null = null;
let running = false;
let gen = 0; // поколение цикла: перезапуск не должен оставить два цикла сразу
let ctrl: AbortController | null = null;
let fails = 0;
let online = true;
// Разница часов сервера и телефона: по ней оба телефона бьются сердцем в одну долю секунды.
let skew = 0;
let bestRtt = Infinity;

export function onLive(f: Listener): void {
  listeners.add(f);
  if (last) f(last, false);
}

export function onLiveStatus(f: (online: boolean) => void): void {
  statusListeners.add(f);
}

export const liveState = (): LiveState | null => last;
export const liveOnline = (): boolean => online;
/** Время сервера сейчас — общее для обоих телефонов. */
export const serverNow = (): number => Date.now() + skew;

function setOnline(v: boolean): void {
  if (v === online) return;
  online = v;
  for (const f of statusListeners) f(v);
}

/** Метка «запуск.номер»: ответ, обогнанный более новым (сеть переставила их местами), не откатывает состояние. */
function older(v: string, than: string): boolean {
  const [a, n] = v.split('.');
  const [b, m] = than.split('.');
  return a === b && Number(n) < Number(m);
}

/** Новое состояние: из долгого запроса или из ответа на «держу». Повтор той же метки ничего не меняет. */
export function applyLive(s: LiveState, sentAt?: number): void {
  if (sentAt !== undefined) {
    // Часы: берём замер с самой короткой дорогой туда-обратно (точность — половина этой дороги).
    const got = Date.now();
    const rtt = got - sentAt - (s.waited ?? 0);
    if (rtt >= 0 && rtt <= bestRtt + 30) {
      bestRtt = Math.min(bestRtt, rtt);
      skew = s.now - (got - rtt / 2);
    }
  }
  setOnline(true);
  if (last && (last.v === s.v || older(s.v, last.v))) return;
  last = s;
  for (const f of listeners) f(s, true);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function loop(my: number): Promise<void> {
  while (running && gen === my) {
    ctrl = new AbortController();
    const sentAt = Date.now();
    try {
      const res = await fetch(`/api/live?v=${encodeURIComponent(last?.v ?? '')}`, { headers: headers(), cache: 'no-store', signal: ctrl.signal });
      if (!res.ok) throw new Error(String(res.status));
      const s = (await res.json()) as LiveState;
      if (gen !== my) break;
      applyLive(s, sentAt);
      fails = 0;
    } catch {
      if (!running || gen !== my) break; // свернули приложение или перезапустили — запрос отменён нарочно
      fails += 1;
      if (fails >= 2) setOnline(false);
      await sleep(Math.min(8000, 400 * 2 ** fails));
    }
  }
}

function start(): void {
  if (running) return;
  running = true;
  fails = 0;
  gen += 1;
  void loop(gen);
}

function stop(): void {
  running = false;
  ctrl?.abort();
  ctrl = null;
}

/** Запустить канал: работает, пока приложение на экране. */
export function setupLive(): void {
  document.addEventListener('visibilitychange', () => (document.visibilityState === 'visible' ? start() : stop()));
  window.addEventListener('online', () => {
    if (document.visibilityState === 'visible') {
      stop();
      start();
    }
  });
  if (document.visibilityState === 'visible') start();
}
