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

function setupHeart(): void {
  const btn = document.getElementById('heart');
  const counter = document.getElementById('counter');
  if (!btn || !counter) return;

  let count = 0;
  btn.addEventListener('click', () => {
    count += 1;
    counter.textContent = count === 1 ? 'Одно сердечко 💜' : `Сердечек: ${count}`;

    if (tg?.isVersionAtLeast('6.1')) tg.HapticFeedback.impactOccurred('light');

    btn.classList.remove('heart--pop');
    void btn.offsetWidth; // перезапуск CSS-анимации
    btn.classList.add('heart--pop');

    spawnFloatingHeart(btn);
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

setupTelegram();
greet();
setupHeart();
