// Вкладка «Сердечки»: общий счётчик (как в первой версии), совместное сердечко и кнопка «Отправить в чат»,
// которая отправляет в чат счёт секторов прямо сейчас (сообщение собирает сервер).
//
// Совместное сердечко: касание — как раньше, +1 в общий счёт. Если держать дольше HOLD_DELAY_MS, телефон говорит
// серверу «держу» и повторяет это раз в секунду, пока палец на сердечке; отпустил — «отпустил». Сервер раздаёт,
// кто держит, через живой канал (src/live.ts) обоим сразу. Держат оба — 2/2 и общий эффект (src/duo.ts).
// Залипнуть «держу» не может: без подтверждения сервер сам отпускает через 3 секунды.
import { expired, headers, insideTelegram, type Player } from './api';
import { NAMES, named } from '../shared/names.mjs';
import { pressable } from './fx';
import { applyLive, liveOnline, liveState, onLive, onLiveStatus, serverNow, type LiveState } from './live';
import { DuoFX } from './duo';

const tg = window.Telegram?.WebApp;
const MAX_BATCH = 50; // столько же разрешает сервер за один запрос
const HOLD_DELAY_MS = 160; // короче — это касание, а не «держу»
const HOLD_BEAT_MS = 1000; // как часто подтверждать «держу» (сервер ждёт до 3 с)
const MAX_HOLD_MS = 10 * 60_000; // на всякий случай: дольше десяти минут не держим
const other = (p: Player): Player => (p === 'pupu' ? 'denko' : 'pupu');

export interface HeartsHost {
  me(): Player | null;
  colors(): Record<Player, string> | null;
  lite(): boolean;
  toast(text: string): void;
}

let serverTotal: number | null = null; // последнее значение с сервера
let pending = 0; // нажатия, которые ещё не дошли до сервера
let inFlight = 0; // нажатия в отправляемом прямо сейчас запросе
let flushTimer: number | undefined;
let tabOpen = false;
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
    // нет сети — живой канал подтянет позже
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

// ───────── совместное сердечко ─────────

const SID = Math.random().toString(36).slice(2, 12); // это устройство: сервер не путает его запросы с чужими
let seq = 0;
let holding = false; // держу (палец на сердечке дольше HOLD_DELAY_MS)
let pointer: number | null = null;
let pressTimer = 0;
let beatTimer = 0;
let holdStarted = 0;
let swallowClick = false; // после удержания отпускание — не касание
let denied = false; // сервер не признал игроком (например, устарела подпись) — держать не пытаемся
let together = false;
let togetherFrom = 0; // когда начали держать вдвоём (по часам телефона)
let afterglow = ''; // подпись «вы держали вместе …» после того, как отпустили
let afterglowTimer = 0;
let clockTimer = 0;
let lastCall = 0;
let fx: DuoFX | null = null;
let host: HeartsHost;

/** «Держу» / «отпустил». Ответ — свежее состояние канала. Порядок не важен: сервер берёт последний по seq. */
function sendHold(on: boolean, leaving = false): void {
  const body = JSON.stringify({ holding: on, sid: SID, seq: ++seq });
  const sentAt = Date.now();
  fetch('/api/hearts/hold', { method: 'POST', headers: headers(), body, keepalive: leaving })
    .then(async (res) => {
      if (res.ok) return applyLive((await res.json()) as LiveState, sentAt);
      if (res.status === 401 && on) {
        // подпись устарела: «держу» без перезапуска не пройдёт, а сервер сам отпустит через 3 секунды
        denied = true;
        release();
        expired();
      } else if (res.status === 403 && on) {
        denied = true;
        release();
        host.toast(`Держать сердечко вдвоём могут только ${NAMES.pupu} и ${NAMES.denko}. Перезапусти приложение, если это ты.`);
      }
    })
    .catch(() => {
      // нет сети: следующее «держу» уйдёт через секунду, а канал покажет «нет связи»
    });
}

function engage(): void {
  pressTimer = 0;
  if (holding) return;
  holding = true;
  swallowClick = true;
  holdStarted = Date.now();
  sendHold(true);
  beatTimer = window.setInterval(() => {
    if (Date.now() - holdStarted > MAX_HOLD_MS) return release();
    sendHold(true);
  }, HOLD_BEAT_MS);
  if (tg?.isVersionAtLeast('6.1')) tg.HapticFeedback.impactOccurred('light');
  render();
}

function release(leaving = false): void {
  clearTimeout(pressTimer);
  pressTimer = 0;
  pointer = null;
  if (!holding) return;
  holding = false;
  clearInterval(beatTimer);
  sendHold(false, leaving);
  render();
}

interface Duo {
  me: Player | null;
  held: Record<Player, boolean>;
  count: number;
  together: boolean;
  online: boolean;
}

function duoState(): Duo {
  const me = host.me();
  const s = liveState();
  const online = liveOnline();
  const held = { pupu: Boolean(online && s?.holding.pupu), denko: Boolean(online && s?.holding.denko) };
  // Своё — сразу по пальцу; «вместе» — только когда сервер подтвердил обоих.
  const confirmed = me ? held[me] : true;
  if (me) held[me] = holding;
  const count = Number(held.pupu) + Number(held.denko);
  return { me, held, count, together: count === 2 && confirmed && online, online };
}

const mmss = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s} с` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function hintText(d: Duo): string {
  if (!d.me) return `Держать сердечко вдвоём могут ${NAMES.pupu} и ${NAMES.denko}. А нажимать может каждый: касание — сердечко в общий счёт.`;
  const rival = other(d.me);
  if (!d.online) return holding ? 'Нет связи с планетой — держим, как только появится…' : 'Нет связи с планетой. Касания сохранятся и уйдут позже.';
  if (d.together) return `Вместе · ${mmss(Date.now() - togetherFrom)} 💞`;
  if (afterglow) return afterglow;
  if (holding) return `Держишь… Ждём ${named(rival, 'acc')}`;
  if (d.held[rival]) return `${NAMES[rival]} держит сердечко — зажми и ты!`;
  return `Зажми сердечко и не отпускай. Когда ${NAMES[rival]} зажмёт своё — оно засияет у обоих.`;
}

function render(): void {
  const d = duoState();
  const box = document.getElementById('duo');
  const btn = document.getElementById('heart');
  if (!box || !btn) return;
  const colors = host.colors();
  if (colors) {
    box.style.setProperty('--pc', colors.pupu);
    box.style.setProperty('--dc', colors.denko);
    fx?.setColors(colors.pupu, colors.denko);
  }
  const count = document.getElementById('duo-count')!;
  const n = String(d.count);
  if (count.dataset.n !== n) {
    count.dataset.n = n;
    count.innerHTML = `<b>${n}</b>/2`;
    count.classList.remove('is-bump');
    void count.offsetWidth; // перезапустить «подпрыгивание» цифры
    count.classList.add('is-bump');
    count.setAttribute('aria-label', `Держат сердечко: ${n} из 2`);
  }
  box.querySelectorAll<HTMLElement>('[data-who]').forEach((el) => {
    const p = el.dataset.who as Player;
    el.classList.toggle('is-on', d.held[p]);
    el.textContent = d.me === p ? `${NAMES[p]} · ты` : NAMES[p];
  });
  box.classList.toggle('is-together', d.together);
  btn.classList.toggle('is-held', holding);
  const rival = d.me ? other(d.me) : null;
  btn.classList.toggle('is-calling', Boolean(rival && d.held[rival] && !holding));
  btn.style.setProperty('--call', rival ? `var(--${rival === 'pupu' ? 'pc' : 'dc'})` : 'transparent');

  // переходы «вместе» ⇄ «не вместе» — эффект включается и выключается только здесь
  if (d.together !== together) {
    together = d.together;
    if (together) {
      const s = liveState();
      togetherFrom = Date.now() - (s?.together ?? 0);
      afterglow = '';
      if (tabOpen) fx?.set(true);
      if (tg?.isVersionAtLeast('6.1')) tg.HapticFeedback.notificationOccurred('success');
      clockTimer = window.setInterval(() => (document.getElementById('duo-hint')!.textContent = hintText(duoState())), 500);
    } else {
      fx?.set(false);
      clearInterval(clockTimer);
      const held = Date.now() - togetherFrom;
      if (held >= 1500 && d.me) {
        afterglow = `Вы держали сердечко вместе ${mmss(held)} 💜`;
        clearTimeout(afterglowTimer);
        afterglowTimer = window.setTimeout(() => {
          afterglow = '';
          render();
        }, 5000);
      }
    }
  }
  // подпись — после переходов: время «вместе» отсчитывается от только что запомненного начала
  document.getElementById('duo-hint')!.textContent = hintText(d);

  // Второй держит, а я на другой вкладке — точка на «Сердечках» и (не чаще раза в минуту) подсказка.
  const calling = Boolean(rival && d.held[rival] && !tabOpen);
  document.querySelector('.tabs [data-tab="hearts"]')?.classList.toggle('is-calling', calling);
  if (calling && Date.now() - lastCall > 60_000) {
    lastCall = Date.now();
    host.toast(`${NAMES[rival!]} держит сердечко — загляни в «Сердечки» 💞`);
  }
}

function setupDuo(btn: HTMLElement): void {
  const box = document.getElementById('duo')!;
  fx = new DuoFX({
    host: box,
    anchor: btn,
    core: btn.querySelector<HTMLElement>('.heart__core')!,
    back: document.getElementById('duo-back') as HTMLCanvasElement,
    front: document.getElementById('duo-front') as HTMLCanvasElement,
    clock: serverNow,
    lite: () => host.lite(),
    onBeat: (strong) => {
      if (together && tabOpen && tg?.isVersionAtLeast('6.1')) tg.HapticFeedback.impactOccurred(strong ? 'light' : 'soft');
    },
  });

  btn.addEventListener('pointerdown', (e) => {
    swallowClick = false;
    if (!host.me() || denied || pointer !== null) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    pointer = e.pointerId;
    try {
      btn.setPointerCapture(e.pointerId); // палец съехал с сердечка — всё равно держит
    } catch {
      // указатель уже отпущен
    }
    pressTimer = window.setTimeout(engage, HOLD_DELAY_MS);
  });
  const up = (e: PointerEvent) => {
    if (e.pointerId === pointer) release();
  };
  btn.addEventListener('pointerup', up);
  btn.addEventListener('pointercancel', up);
  btn.addEventListener('lostpointercapture', up);
  btn.addEventListener('contextmenu', (e) => e.preventDefault()); // долгое нажатие не зовёт меню
  // Запасной выход: все пальцы убраны с экрана, приложение потеряло фокус или ушло в фон.
  document.addEventListener('touchend', (e) => e.touches.length === 0 && release());
  document.addEventListener('touchcancel', (e) => e.touches.length === 0 && release());
  window.addEventListener('blur', () => release());
  window.addEventListener('pagehide', () => release(true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      release(true);
      fx?.halt();
      together = false;
      clearInterval(clockTimer);
    }
  });

  onLive((s, fresh) => {
    if (!inFlight) serverTotal = s.hearts;
    renderCounter();
    if (fresh) render();
  });
  onLiveStatus(() => render());
  render();
}

export function setupHearts(h: HeartsHost): void {
  host = h;
  const btn = document.getElementById('heart');
  if (!btn) return;
  pressable(btn);
  btn.addEventListener('click', () => {
    if (swallowClick) {
      swallowClick = false; // это было удержание, а не касание
      return;
    }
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
  setupDuo(btn);
  setupShare();
}

/** Вкладку открыли или закрыли. Счёт и кто держит приходят по живому каналу; здесь — эффект и удержание. */
export function heartsVisible(visible: boolean): void {
  tabOpen = visible;
  if (visible) {
    void fetchTotal();
    fx?.measure();
    if (together) fx?.set(true);
  } else {
    release();
    fx?.halt();
  }
  if (host) render();
}

/** Игрок или его цвета поменялись — обновить подписи и цвета. */
export function heartsRefresh(): void {
  if (host) render();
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
