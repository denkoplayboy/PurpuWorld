// Вкладка «Сердечки»: общий счётчик (как в первой версии) и кнопка «Отправить в чат»,
// которая отправляет в чат счёт секторов прямо сейчас (сообщение собирает сервер).
import { expired, insideTelegram } from './api';
import { pressable } from './fx';

const tg = window.Telegram?.WebApp;
const MAX_BATCH = 50; // столько же разрешает сервер за один запрос
const POLL_MS = 4000;

let serverTotal: number | null = null; // последнее значение с сервера
let pending = 0; // нажатия, которые ещё не дошли до сервера
let inFlight = 0; // нажатия в отправляемом прямо сейчас запросе
let flushTimer: number | undefined;
let stopped = false; // подпись устарела: нажатия ждут на экране, но слать их без перезапуска бесполезно

function renderCounter(): void {
  const counter = document.getElementById('counter');
  if (!counter) return;
  if (serverTotal === null) {
    counter.textContent = pending ? `Сердечек: ${pending}` : 'Загружаем сердечки…';
    return;
  }
  counter.textContent = `Всего сердечек: ${(serverTotal + inFlight + pending).toLocaleString('ru-RU')} 💜`;
}

async function fetchTotal(): Promise<void> {
  if (inFlight) return; // не перетираем значение, пока отправляем свои нажатия
  try {
    const res = await fetch('/api/hearts', { cache: 'no-store' });
    if (!res.ok) return;
    const data: { hearts: number } = await res.json();
    if (!inFlight) serverTotal = data.hearts;
    renderCounter();
  } catch {
    // нет сети — попробуем в следующий раз
  }
}

async function flush(): Promise<void> {
  flushTimer = undefined;
  if (inFlight || pending === 0 || stopped) return;
  inFlight = Math.min(pending, MAX_BATCH);
  pending -= inFlight;
  try {
    const res = await fetch('/api/hearts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ count: inFlight, initData: tg?.initData ?? '' }),
    });
    if (res.ok) {
      const data: { hearts: number } = await res.json();
      serverTotal = data.hearts;
    } else if (res.status === 401) {
      pending += inFlight;
      stopped = true;
      expired();
    } else if (res.status !== 403 && res.status !== 400) {
      pending += inFlight; // временная ошибка — отправим ещё раз
    }
  } catch {
    pending += inFlight;
  } finally {
    inFlight = 0;
    renderCounter();
    if (pending && !stopped) scheduleFlush(1000);
  }
}

function scheduleFlush(delay = 400): void {
  if (flushTimer !== undefined) clearTimeout(flushTimer);
  flushTimer = window.setTimeout(flush, delay);
}

function spawnFloatingHeart(from: HTMLElement): void {
  const rect = from.getBoundingClientRect();
  const heart = document.createElement('span');
  heart.className = 'float-heart';
  heart.textContent = '💜';
  heart.style.left = `${rect.left + rect.width / 2 + (Math.random() * 60 - 30)}px`;
  heart.style.top = `${rect.top}px`;
  document.body.append(heart);
  heart.addEventListener('animationend', () => heart.remove());
}

let polling = false;

export function setupHearts(): void {
  const btn = document.getElementById('heart');
  if (!btn) return;
  pressable(btn);
  btn.addEventListener('click', () => {
    pending += 1;
    renderCounter();
    if (pending >= MAX_BATCH) void flush();
    else scheduleFlush();
    if (tg?.isVersionAtLeast('6.1')) tg.HapticFeedback.impactOccurred('light');
    spawnFloatingHeart(btn);
  });
  renderCounter();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flush();
  });
  setupShare();
}

/** Пока открыта вкладка — подтягиваем нажатия второго. */
export function heartsVisible(visible: boolean): void {
  if (visible) void fetchTotal();
  if (visible && !polling) {
    polling = true;
    const tick = () => {
      if (!polling) return;
      if (document.visibilityState === 'visible') void fetchTotal();
      setTimeout(tick, POLL_MS);
    };
    setTimeout(tick, POLL_MS);
  }
  if (!visible) polling = false;
}

// Кнопка «Отправить в чат» (Bot API 8.0+): сервер готовит сообщение со счётом секторов,
// Telegram показывает окно выбора чата.
function setupShare(): void {
  const btn = document.getElementById('share') as HTMLButtonElement | null;
  if (!btn) return;
  pressable(btn);
  if (!tg || !insideTelegram || !tg.isVersionAtLeast('8.0')) {
    btn.disabled = true;
    btn.title = 'Работает внутри Telegram';
    return;
  }
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const res = await fetch('/api/share', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ initData: tg.initData }),
      });
      if (res.status === 401) return void expired();
      if (!res.ok) throw new Error(String(res.status));
      const { id }: { id: string } = await res.json();
      tg.shareMessage(id, (sent) => {
        if (sent) tg.HapticFeedback.notificationOccurred('success');
      });
    } catch {
      tg.showAlert('Не получилось подготовить сообщение. Попробуй ещё раз чуть позже.');
    } finally {
      btn.disabled = false;
    }
  });
}
