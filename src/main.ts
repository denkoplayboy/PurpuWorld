import './style.css';

const tg = window.Telegram?.WebApp;
// Вне Telegram initData пустая — так можно открыть страницу в обычном браузере для отладки.
const insideTelegram = Boolean(tg?.initData);

function setupTelegram(): void {
  if (!tg) return;

  tg.ready();
  tg.expand();

  // Не даём свайпу вниз случайно закрыть приложение (Bot API 7.7+).
  if (tg.isVersionAtLeast('7.7')) tg.disableVerticalSwipes();

  // Фиолетовая шапка и фон, совпадающие с дизайном (Bot API 6.1+).
  if (tg.isVersionAtLeast('6.1')) {
    tg.setHeaderColor('#1b1030');
    tg.setBackgroundColor('#1b1030');
  }
  // Нижняя панель (Bot API 7.10+).
  if (tg.isVersionAtLeast('7.10')) tg.setBottomBarColor('#1b1030');

  document.documentElement.classList.toggle('is-telegram', insideTelegram);
}

function greet(): void {
  const el = document.getElementById('greeting');
  if (!el) return;
  const name = tg?.initDataUnsafe?.user?.first_name;
  el.textContent = name ? `Привет, ${name}!` : 'Привет!';
}

const MAX_BATCH = 50; // столько же разрешает сервер за один запрос
const POLL_MS = 4000;

let serverTotal: number | null = null; // последнее значение с сервера
let pending = 0; // нажатия, которые ещё не дошли до сервера
let inFlight = 0; // нажатия в отправляемом прямо сейчас запросе
let flushTimer: number | undefined;

function renderCounter(): void {
  const counter = document.getElementById('counter');
  if (!counter) return;
  if (serverTotal === null) {
    counter.textContent = pending ? `Сердечек: ${pending}` : 'Загружаем сердечки…';
    return;
  }
  const total = serverTotal + inFlight + pending;
  counter.textContent = `Всего сердечек: ${total.toLocaleString('ru-RU')} 💜`;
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
  if (inFlight || pending === 0) return;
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
    } else if (res.status !== 403 && res.status !== 400) {
      pending += inFlight; // временная ошибка — отправим ещё раз
    }
  } catch {
    pending += inFlight;
  } finally {
    inFlight = 0;
    renderCounter();
    if (pending) scheduleFlush(1000);
  }
}

function scheduleFlush(delay = 400): void {
  if (flushTimer !== undefined) clearTimeout(flushTimer);
  flushTimer = window.setTimeout(flush, delay);
}

function setupHeart(): void {
  const btn = document.getElementById('heart');
  if (!btn) return;

  btn.addEventListener('click', () => {
    pending += 1;
    renderCounter();
    if (pending >= MAX_BATCH) void flush();
    else scheduleFlush();

    if (tg?.isVersionAtLeast('6.1')) tg.HapticFeedback.impactOccurred('light');

    btn.classList.remove('heart--pop');
    void btn.offsetWidth; // перезапуск CSS-анимации
    btn.classList.add('heart--pop');

    spawnFloatingHeart(btn);
  });

  renderCounter();
  void fetchTotal();
  // Подтягиваем нажатия подруги, пока приложение открыто.
  setInterval(() => {
    if (document.visibilityState === 'visible') void fetchTotal();
  }, POLL_MS);
  // Перед сворачиванием стараемся отправить то, что накопилось.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flush();
  });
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

// Кнопка «Отправить в чат» (Bot API 8.0+): сервер готовит сообщение,
// Telegram показывает окно выбора чата.
function setupShare(): void {
  const btn = document.getElementById('share') as HTMLButtonElement | null;
  if (!btn || !tg || !insideTelegram || !tg.isVersionAtLeast('8.0')) return;
  btn.hidden = false;

  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const res = await fetch('/api/share', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ initData: tg.initData }),
      });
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

setupTelegram();
greet();
setupHeart();
setupShare();
