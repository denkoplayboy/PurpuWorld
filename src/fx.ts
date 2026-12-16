// Реакции в духе сакуги поверх страницы (ядро — public/vendor/sakuga-core.js, MIT).
// Своя палитра проекта и свои слова-звуки по-русски: на удар — одно слово, не больше.
/* eslint-disable @typescript-eslint/no-explicit-any */
declare global {
  interface Window {
    SakugaFX?: any;
  }
}

const S = () => window.SakugaFX;
const INK = '#1e1540';

/** Палитра эффектов: светлый тон, тень, линия и акцент — цвет того, кто действует. */
export function tint(accent: string): void {
  const fx = S();
  if (!fx) return;
  Object.assign(fx.P, { fill: '#fffaff', shade: mix(accent, '#ffffff', 0.55), line: INK, accent, ink: INK });
}

function mix(a: string, b: string, t: number): string {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;
}

/** Слово-звук: влетает на размер больше, дрожит и уходит, сжимаясь (не растворяясь). */
export function word(text: string, x: number, y: number, { size = 40, color = '#ffffff', life = 0.95, rot = -0.12 } = {}): void {
  const fx = S();
  if (!fx || fx.calm) return;
  const s = new fx.Spring(0.2, 520, 17);
  s.to = 1;
  let last = 0;
  const shade = fx.P.shade;
  const h = fx.persist((_k: number, t: number) => {
    if (t >= life) {
      h.dead = true;
      return;
    }
    const out = t > life * 0.82 ? 1 - ((t - life * 0.82) / (life * 0.18)) ** 3 : 1;
    const sc = s.step(t - last) * out;
    last = t;
    const g = fx.g as CanvasRenderingContext2D;
    g.translate(x + Math.sin(t * 31) * 0.8, y + Math.cos(t * 27) * 0.8);
    g.rotate(rot + Math.sin(t * 6) * 0.03);
    g.scale(sc, sc);
    g.font = `900 ${size}px "Arial Black", "Segoe UI Black", system-ui, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.lineWidth = size * 0.24;
    g.strokeStyle = INK;
    g.strokeText(text, size * 0.08, size * 0.1);
    g.fillStyle = shade;
    g.fillText(text, size * 0.08, size * 0.1);
    g.strokeText(text, 0, 0);
    g.fillStyle = color;
    g.fillText(text, 0, 0);
  });
}

/** Сектор захвачен: удар-звезда, кольцо по земле, кристаллики и «ХВАТЬ!». */
export function captured(x: number, y: number, color: string): void {
  const fx = S();
  if (!fx) return;
  tint(color);
  fx.burst(x, y, { r: 58, spikes: 14 });
  fx.later(60, () => fx.ring(x, y + 6, { rx: 70, ry: 22, w: 6 }));
  fx.later(80, () => fx.shards(x, y, { n: 9, speed: 260, size: 6 }));
  fx.later(40, () => word('ХВАТЬ!', x, y - 70, { size: 42, color }));
  fx.later(200, () => fx.puff(x, y + 10, { n: 6, size: 14 }));
}

/** Не угадал: осколки вниз, «дрожь» и «МИМО». */
export function missed(x: number, y: number): void {
  const fx = S();
  if (!fx) return;
  tint('#9aa0c8');
  fx.shards(x, y, { n: 6, speed: 150, size: 5, dir: Math.PI / 2, arc: Math.PI * 0.8 });
  fx.wob(x - 40, y, { dir: -1, r: 18 });
  fx.wob(x + 40, y, { dir: 1, r: 18 });
  word('МИМО', x, y - 56, { size: 36, color: '#e9e9ff', rot: 0.1 });
}

/** Выросло воспоминание: блики, дымное колечко и «ДЗИНЬ!». */
export function memory(x: number, y: number, color: string): void {
  const fx = S();
  if (!fx) return;
  tint(color);
  fx.kira(x, y - 10, { r: 14 });
  fx.later(120, () => fx.kira(x - 34, y - 34, { r: 9 }));
  fx.later(220, () => fx.kira(x + 30, y - 46, { r: 11 }));
  fx.donut(x, y, { r: 22, vx: 0, vy: -60 });
  fx.later(80, () => word('ДЗИНЬ!', x, y - 80, { size: 38, color: '#fff6c2' }));
}

/** Кнопка сжимается при нажатии и пружинит при отпускании. */
export function pressable(el: HTMLElement): void {
  const fx = S();
  if (!fx || el.dataset.press) return;
  el.dataset.press = '1';
  const sq = fx.squashy(el, { low: 0.86, wide: 0.45 });
  let raf = 0;
  let lastT = 0;
  let idle = 0;
  const step = (ms: number) => {
    const dt = Math.min(0.034, (ms - lastT) / 1000 || 0.016);
    lastT = ms;
    sq.step(dt);
    idle = el.style.transform ? 0 : idle + dt;
    raf = idle > 0.3 ? 0 : requestAnimationFrame(step);
  };
  el.addEventListener('pointerdown', () => {
    idle = 0;
    if (!raf) {
      lastT = performance.now();
      raf = requestAnimationFrame(step);
    }
  });
}

/** Лёгкий «пинок» при отпускании — для главных кнопок. */
export function pop(el: HTMLElement): void {
  const fx = S();
  if (!fx) return;
  const r = fx.at(el, 0.5, 0.5);
  fx.ticks(r.x + r.w / 2 + 6, r.y - r.h / 2, { n: 3, r: 12 });
}

/**
 * «Кто из нас?», ответы открылись. same — назвали одного и того же: хлопок «дай пять», искры обоими цветами;
 * mutual — показали друг на друга: блики-сердечки и «ЧМОК!»; self — каждый на себя: шутливое «БАЦ!».
 */
export function whoReveal(x: number, y: number, kind: 'same' | 'mutual' | 'self', a: string, b: string): void {
  const fx = S();
  if (!fx) return;
  if (kind === 'same') {
    tint(a);
    fx.burst(x, y, { r: 54, spikes: 14 });
    fx.later(50, () => fx.ring(x, y + 4, { rx: 88, ry: 26, w: 6 }));
    fx.later(70, () => {
      tint(b);
      fx.shards(x, y, { n: 10, speed: 280, size: 6 });
    });
    fx.later(160, () => fx.kira(x - 70, y - 30, { r: 11 }));
    fx.later(240, () => fx.kira(x + 72, y - 22, { r: 13 }));
    fx.later(40, () => word('ХЛОП!', x, y - 62, { size: 42, color: '#fff6c2' }));
    fx.later(120, () => tint(a));
    return;
  }
  if (kind === 'mutual') {
    tint('#ff7ac8');
    fx.kira(x, y - 6, { r: 15 });
    fx.later(110, () => fx.kira(x - 46, y - 34, { r: 10 }));
    fx.later(200, () => fx.kira(x + 44, y - 40, { r: 12 }));
    fx.donut(x, y, { r: 20, vx: 0, vy: -50 });
    fx.later(60, () => word('ЧМОК!', x, y - 66, { size: 38, color: '#ffd1ec', rot: 0.08 }));
    return;
  }
  tint('#facc15');
  fx.wob(x - 46, y, { dir: -1, r: 16 });
  fx.wob(x + 46, y, { dir: 1, r: 16 });
  fx.later(40, () => fx.burst(x, y, { r: 30, spikes: 9 }));
  fx.later(50, () => word('БАЦ!', x, y - 58, { size: 38, color: '#fff1a8', rot: -0.1 }));
}
