// Совместное сердечко: пока его держат оба, вокруг сердечка дышит свет, кружат искры, всплывают сердечки,
// мерцают блики и пылинки, а само сердечко бьётся — у обоих в одну долю секунды (по часам сервера).
// Один экземпляр на страницу и один цикл кадров: включение и выключение срабатывают только на переходах,
// а без эффекта цикл не крутится вовсе. Частицы не растворяются, а уходят сжатием — как все эффекты проекта.
// Рисуется на двух холстах: задний — под сердечком (свет, сердечки, пылинки), передний — над ним (блики,
// искры на ближней стороне орбиты), так искры облетают сердечко «вокруг», а не поверх.

const TAU = Math.PI * 2;
const BEAT_MS = 900; // ~67 ударов в минуту
const MAX_PARTS = 160;

const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const out = (k: number) => 1 - (1 - k) ** 3;
// Появление с небольшим перелётом, уход — сжатием в точку.
const growIn = (k: number) => {
  const c = 1.9;
  const x = clamp(k) - 1;
  return 1 + (c + 1) * x ** 3 + c * x ** 2;
};

type Kind = 'heart' | 'mote' | 'glint' | 'ember';
interface Part {
  kind: Kind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
  rot: number;
  ph: number;
  amp: number;
  freq: number;
  col: number;
  front: boolean;
}
interface Orbiter {
  a: number;
  w: number;
  rx: number;
  ry: number;
  tilt: number;
  size: number;
  col: number;
  grow: number;
}

export interface DuoOptions {
  host: HTMLElement; // блок, над которым рисуем
  anchor: HTMLElement; // кнопка-сердечко
  core: HTMLElement; // то, что бьётся (эмодзи внутри кнопки)
  back: HTMLCanvasElement;
  front: HTMLCanvasElement;
  clock: () => number; // общее время (сервер), чтобы удары совпадали у обоих
  lite: () => boolean; // упрощённый режим (вид «Низкий»)
  onBeat?: (strong: boolean) => void;
}

/** Цвет #rrggbb → «r,g,b». */
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',');

function sprite(size: number, draw: (g: CanvasRenderingContext2D, s: number) => void): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d')!, size);
  return c;
}

function heartPath(g: CanvasRenderingContext2D, cx: number, cy: number, s: number): void {
  g.beginPath();
  g.moveTo(cx, cy + 0.36 * s);
  g.bezierCurveTo(cx - 0.06 * s, cy + 0.3 * s, cx - 0.5 * s, cy + 0.06 * s, cx - 0.5 * s, cy - 0.17 * s);
  g.bezierCurveTo(cx - 0.5 * s, cy - 0.43 * s, cx - 0.2 * s, cy - 0.52 * s, cx, cy - 0.28 * s);
  g.bezierCurveTo(cx + 0.2 * s, cy - 0.52 * s, cx + 0.5 * s, cy - 0.43 * s, cx + 0.5 * s, cy - 0.17 * s);
  g.bezierCurveTo(cx + 0.5 * s, cy + 0.06 * s, cx + 0.06 * s, cy + 0.3 * s, cx, cy + 0.36 * s);
  g.closePath();
}

interface Sprites {
  glow: HTMLCanvasElement[];
  heart: HTMLCanvasElement[];
  star: HTMLCanvasElement[];
  rays: HTMLCanvasElement;
}

function makeSprites(colors: string[]): Sprites {
  const glow = colors.map((c) =>
    sprite(64, (g, s) => {
      const gr = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      gr.addColorStop(0, 'rgba(255,255,255,1)');
      gr.addColorStop(0.22, `rgba(${rgb(c)},0.9)`);
      gr.addColorStop(0.55, `rgba(${rgb(c)},0.28)`);
      gr.addColorStop(1, `rgba(${rgb(c)},0)`);
      g.fillStyle = gr;
      g.fillRect(0, 0, s, s);
    }),
  );
  const heart = colors.map((c) =>
    sprite(96, (g, s) => {
      const k = s * 0.6;
      g.shadowColor = `rgba(${rgb(c)},0.9)`;
      g.shadowBlur = s * 0.14;
      heartPath(g, s / 2, s / 2 + s * 0.04, k);
      const gr = g.createRadialGradient(s * 0.4, s * 0.36, 0, s / 2, s / 2, k * 0.62);
      gr.addColorStop(0, '#ffffff');
      gr.addColorStop(0.28, `rgba(${rgb(c)},1)`);
      gr.addColorStop(1, `rgba(${rgb(c)},0.85)`);
      g.fillStyle = gr;
      g.fill();
      g.shadowBlur = 0;
      // блик
      g.globalCompositeOperation = 'lighter';
      g.fillStyle = 'rgba(255,255,255,0.55)';
      g.beginPath();
      g.ellipse(s * 0.38, s * 0.39, k * 0.09, k * 0.055, -0.6, 0, TAU);
      g.fill();
    }),
  );
  const star = colors.map((c) =>
    sprite(64, (g, s) => {
      const h = s / 2;
      const gr = g.createRadialGradient(h, h, 0, h, h, h * 0.5);
      gr.addColorStop(0, 'rgba(255,255,255,0.95)');
      gr.addColorStop(1, `rgba(${rgb(c)},0)`);
      g.fillStyle = gr;
      g.fillRect(0, 0, s, s);
      g.fillStyle = '#ffffff';
      g.shadowColor = c;
      g.shadowBlur = 6;
      for (const [w, l] of [[0.07, 0.48], [0.05, 0.3]] as const) {
        const rot = l === 0.3 ? Math.PI / 4 : 0;
        for (let i = 0; i < 4; i++) {
          const a = rot + (i * Math.PI) / 2;
          g.beginPath();
          g.moveTo(h + Math.cos(a - Math.PI / 2) * s * w, h + Math.sin(a - Math.PI / 2) * s * w);
          g.lineTo(h + Math.cos(a) * s * l, h + Math.sin(a) * s * l);
          g.lineTo(h + Math.cos(a + Math.PI / 2) * s * w, h + Math.sin(a + Math.PI / 2) * s * w);
          g.fill();
        }
      }
    }),
  );
  // мягкие лучи: два слоя крутятся навстречу и мерцают узором
  const rays = sprite(256, (g, s) => {
    const h = s / 2;
    const gr = g.createRadialGradient(h, h, 0, h, h, h);
    gr.addColorStop(0, 'rgba(255,230,250,0.9)');
    gr.addColorStop(0.35, 'rgba(255,170,230,0.35)');
    gr.addColorStop(1, 'rgba(255,170,230,0)');
    g.fillStyle = gr;
    const n = 14;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU;
      const w = (i % 2 ? 0.05 : 0.09) * TAU * 0.5;
      g.beginPath();
      g.moveTo(h, h);
      g.arc(h, h, h, a - w, a + w);
      g.closePath();
      g.fill();
    }
  });
  return { glow, heart, star, rays };
}

export class DuoFX {
  private o: DuoOptions;
  private gb: CanvasRenderingContext2D;
  private gf: CanvasRenderingContext2D;
  private on = false;
  private level = 0; // сила эффекта 0…1: свет и орбиты растут и сжимаются вместе с ней
  private parts: Part[] = [];
  private orbits: Orbiter[] = [];
  private ring = -1; // возраст кольца-вспышки (с), −1 — нет
  private raf = 0;
  private last = 0;
  private t = 0;
  private phase = 0;
  private spawn = { heart: 0, mote: 0, glint: 0 };
  private cx = 0;
  private cy = 0;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private colors: string[] = ['#a855f7', '#39ff88', '#ff7ac8', '#ffd6f2'];
  private sp: Sprites;
  private calm = matchMedia('(prefers-reduced-motion: reduce)');

  constructor(o: DuoOptions) {
    this.o = o;
    this.gb = o.back.getContext('2d')!;
    this.gf = o.front.getContext('2d')!;
    this.sp = makeSprites(this.colors);
    new ResizeObserver(() => this.measure()).observe(o.host);
  }

  /** Цвета Пупу и Денко (их можно поменять в настройках). */
  setColors(a: string, b: string): void {
    if (a === this.colors[0] && b === this.colors[1]) return;
    this.colors = [a, b, '#ff7ac8', '#ffd6f2'];
    this.sp = makeSprites(this.colors);
  }

  get active(): boolean {
    return this.on;
  }

  /** Включить или выключить. Повторный вызов с тем же значением ничего не делает. */
  set(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    if (on) {
      this.measure();
      this.ring = 0;
      this.burst();
      const n = this.quality() < 0.5 ? 4 : 9;
      this.orbits = Array.from({ length: n }, (_, i) => ({
        a: (i / n) * TAU + rnd(-0.3, 0.3),
        w: rnd(1.1, 1.9) * (i % 3 === 0 ? -1 : 1),
        rx: rnd(70, 98),
        ry: rnd(18, 30),
        tilt: rnd(-0.35, 0.35),
        size: rnd(2.2, 3.6),
        col: i % 4,
        grow: 0,
      }));
    } else {
      // всё живое уходит быстро и сжатием
      for (const p of this.parts) p.life = Math.min(p.life, p.age + rnd(0.22, 0.45));
    }
    this.wake();
  }

  /** Убрать сразу, без анимации (вкладку закрыли или приложение свернули). */
  halt(): void {
    this.on = false;
    this.level = 0;
    this.parts = [];
    this.orbits = [];
    this.ring = -1;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.clear();
    this.o.core.style.transform = '';
  }

  measure(): void {
    const host = this.o.host.getBoundingClientRect();
    const box = this.o.back.getBoundingClientRect();
    const a = this.o.anchor.getBoundingClientRect();
    if (!box.width || !host.width) return;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = box.width;
    this.h = box.height;
    for (const c of [this.o.back, this.o.front]) {
      const W = Math.round(box.width * this.dpr);
      const H = Math.round(box.height * this.dpr);
      if (c.width !== W || c.height !== H) {
        c.width = W;
        c.height = H;
      }
    }
    this.cx = a.left + a.width / 2 - box.left;
    this.cy = a.top + a.height / 2 - box.top;
  }

  private quality(): number {
    if (this.calm.matches) return 0.25;
    return this.o.lite() ? 0.55 : 1;
  }

  private wake(): void {
    if (this.raf) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  private clear(): void {
    this.gb.setTransform(1, 0, 0, 1, 0, 0);
    this.gf.setTransform(1, 0, 0, 1, 0, 0);
    this.gb.clearRect(0, 0, this.o.back.width, this.o.back.height);
    this.gf.clearRect(0, 0, this.o.front.width, this.o.front.height);
  }

  private add(p: Omit<Part, 'age' | 'rot' | 'ph'> & Partial<Pick<Part, 'rot' | 'ph'>>): void {
    if (this.parts.length >= MAX_PARTS) return;
    this.parts.push({ age: 0, rot: 0, ph: Math.random() * TAU, ...p });
  }

  /** Вспышка, когда сошлись оба: искры разлетаются во все стороны. */
  private burst(): void {
    const n = Math.round(28 * this.quality());
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + rnd(-0.12, 0.12);
      const v = rnd(130, 270);
      this.add({ kind: 'ember', x: this.cx + Math.cos(a) * 30, y: this.cy + Math.sin(a) * 30, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: rnd(0.5, 0.95), size: rnd(1.6, 3.2), amp: 0, freq: 0, col: i % 4, front: i % 2 === 0 });
    }
    for (let i = 0; i < 5 * this.quality(); i++) this.spawnHeart(true);
  }

  private spawnHeart(big = false): void {
    const r = Math.random();
    const size = big ? rnd(18, 30) : 9 + 20 * r ** 1.6;
    this.add({
      kind: 'heart',
      x: this.cx + rnd(-40, 40),
      y: this.cy + rnd(-6, 22),
      vx: rnd(-8, 8),
      vy: -rnd(36, 68) * (big ? 1.3 : 1),
      life: rnd(2.3, 3.7),
      size,
      rot: rnd(-0.3, 0.3),
      amp: rnd(6, 16),
      freq: rnd(1.1, 2.3),
      col: Math.floor(Math.random() * 4),
      front: size > 18 && Math.random() < 0.5,
    });
  }

  private spawnMote(): void {
    const a = Math.random() * TAU;
    const d = rnd(28, 125);
    this.add({ kind: 'mote', x: this.cx + Math.cos(a) * d, y: this.cy + Math.sin(a) * d * 0.8, vx: Math.cos(a) * rnd(5, 16), vy: Math.sin(a) * rnd(5, 12) - rnd(8, 20), life: rnd(1.4, 2.8), size: rnd(1.2, 3.2), amp: 0, freq: rnd(5, 11), col: Math.floor(Math.random() * 4), front: false });
  }

  private spawnGlint(): void {
    const a = Math.random() * TAU;
    const d = rnd(22, 64);
    this.add({ kind: 'glint', x: this.cx + Math.cos(a) * d, y: this.cy + Math.sin(a) * d, vx: 0, vy: 0, life: rnd(0.42, 0.7), size: rnd(8, 16), amp: 0, freq: 0, col: Math.random() < 0.5 ? 3 : Math.floor(Math.random() * 3), front: true, rot: rnd(0, 0.8) });
  }

  /** Удар сердца: «тук» и «тук» потише, как у настоящего. */
  private beat(): number {
    const ph = (this.o.clock() % BEAT_MS) / BEAT_MS;
    const prev = this.phase;
    this.phase = ph;
    if (this.on && this.o.onBeat) {
      const crossed = (x: number) => (prev <= ph ? prev < x && ph >= x : prev < x || ph >= x);
      if (crossed(0.02)) this.o.onBeat(true);
      else if (crossed(0.25)) this.o.onBeat(false);
    }
    const bump = (c: number, w: number) => {
      const d = ((ph - c + 1.5) % 1) - 0.5; // расстояние до удара по кругу
      return Math.exp(-(d * d) / (2 * w * w));
    };
    return Math.min(1, bump(0.05, 0.045) + 0.62 * bump(0.28, 0.05));
  }

  private frame = (ms: number): void => {
    const dt = clamp((ms - this.last) / 1000, 0, 0.1); // на медленном телефоне эффект не замедляется
    this.last = ms;
    this.t += dt;
    const q = this.quality();
    // сила растёт плавно и сжимается быстрее
    const target = this.on ? 1 : 0;
    this.level += (target - this.level) * (1 - Math.exp(-dt * (this.on ? 3.2 : 5.5)));
    if (!this.on && this.level < 0.004) this.level = 0;
    const L = this.level;
    const b = this.beat();

    if (this.on) {
      this.spawn.heart += dt * 3.6 * q;
      this.spawn.mote += dt * 11 * q;
      this.spawn.glint += dt * 2.7 * q;
      for (; this.spawn.heart >= 1; this.spawn.heart -= 1) this.spawnHeart();
      for (; this.spawn.mote >= 1; this.spawn.mote -= 1) this.spawnMote();
      for (; this.spawn.glint >= 1; this.spawn.glint -= 1) this.spawnGlint();
    }

    // сердечко внутри кнопки бьётся
    this.o.core.style.transform = L > 0.01 ? `scale(${(1 + (0.06 + 0.12 * b) * L).toFixed(4)})` : '';

    this.clear();
    const { gb, gf, dpr } = this;
    gb.setTransform(dpr, 0, 0, dpr, 0, 0);
    gf.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.drawAura(gb, L, b, q);

    // орбиты: дальняя половина — за сердечком, ближняя — перед ним; хвост — сплошной след, сужающийся к концу
    const at = (o: Orbiter, a: number) => {
      const ex = Math.cos(a) * o.rx * (0.6 + 0.4 * L);
      const ey = Math.sin(a) * o.ry * (0.6 + 0.4 * L);
      return [this.cx + ex * Math.cos(o.tilt) - ey * Math.sin(o.tilt), this.cy + ex * Math.sin(o.tilt) + ey * Math.cos(o.tilt)] as const;
    };
    const tail = q < 0.5 ? 4 : 12;
    for (const o of this.orbits) {
      o.a += o.w * dt;
      o.grow += ((this.on ? 1 : 0) - o.grow) * (1 - Math.exp(-dt * (this.on ? 2.4 : 7)));
      if (o.grow < 0.01) continue;
      const col = rgb(this.colors[o.col]);
      let [px, py] = at(o, o.a);
      for (let k = 1; k <= tail; k++) {
        const a = o.a - Math.sign(o.w) * k * 0.05;
        const [x, y] = at(o, a);
        const g = Math.sin(a) > 0 ? gf : gb;
        const f = 1 - k / (tail + 1);
        g.globalCompositeOperation = 'lighter';
        g.strokeStyle = `rgba(${col},${(0.85 * f).toFixed(3)})`;
        g.lineWidth = o.size * 0.9 * f * o.grow * (0.75 + 0.35 * Math.sin(a));
        g.lineCap = 'round';
        g.beginPath();
        g.moveTo(px, py);
        g.lineTo(x, y);
        g.stroke();
        px = x;
        py = y;
      }
      const [x, y] = at(o, o.a);
      const depth = Math.sin(o.a);
      const s = o.size * (0.75 + 0.35 * depth) * o.grow * 4.6;
      const g = depth > 0 ? gf : gb;
      g.globalCompositeOperation = 'lighter';
      g.drawImage(this.sp.glow[o.col], x - s / 2, y - s / 2, s, s);
    }

    // кольцо-вспышка: расходится и истончается до нуля
    if (this.ring >= 0) {
      this.ring += dt;
      const k = this.ring / 0.85;
      if (k >= 1) this.ring = -1;
      else {
        const r = 46 + 150 * out(k);
        const lw = 7 * (1 - k) ** 1.6;
        for (const [g, w, a] of [[gb, lw * 3.2, 0.22], [gf, lw, 0.85]] as const) {
          g.globalCompositeOperation = 'lighter';
          g.strokeStyle = `rgba(255,214,242,${a})`;
          g.lineWidth = w;
          g.beginPath();
          g.ellipse(this.cx, this.cy, r, r * 0.92, 0, 0, TAU);
          g.stroke();
        }
      }
    }

    // частицы
    const alive: Part[] = [];
    for (const p of this.parts) {
      p.age += dt;
      if (p.age >= p.life) continue;
      alive.push(p);
      const k = p.age / p.life;
      const end = clamp((k - 0.75) / 0.25);
      switch (p.kind) {
        case 'heart': {
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          const x = p.x + Math.sin(p.age * p.freq * TAU * 0.5 + p.ph) * p.amp;
          const sc = growIn(p.age / 0.28);
          // уходит сжатием: сначала сплющивается, потом исчезает
          const sx = sc * (1 - end * end);
          const sy = sc * (1 - end);
          const s = p.size * 1.6;
          const g = p.front ? gf : gb;
          g.globalCompositeOperation = 'source-over';
          g.save();
          g.translate(x, p.y);
          g.rotate(p.rot + Math.sin(p.age * p.freq * 2 + p.ph) * 0.18);
          g.scale(Math.max(0, sx), Math.max(0, sy));
          g.drawImage(this.sp.heart[p.col], -s / 2, -s / 2, s, s);
          g.restore();
          break;
        }
        case 'mote': {
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          const tw = 0.65 + 0.35 * Math.sin(p.age * p.freq + p.ph);
          const s = p.size * 4 * tw * growIn(p.age / 0.3) * (1 - end);
          if (s <= 0.2) break;
          gb.globalCompositeOperation = 'lighter';
          gb.drawImage(this.sp.glow[p.col], p.x - s / 2, p.y - s / 2, s, s);
          break;
        }
        case 'glint': {
          const s = p.size * 2 * Math.sin(Math.PI * k) ** 1.5;
          if (s <= 0.2) break;
          gf.globalCompositeOperation = 'lighter';
          gf.save();
          gf.translate(p.x, p.y);
          gf.rotate(p.rot + k * 0.6);
          gf.drawImage(this.sp.star[p.col], -s / 2, -s / 2, s, s);
          gf.restore();
          break;
        }
        case 'ember': {
          const drag = Math.exp(-dt * 3.4);
          p.vx *= drag;
          p.vy = p.vy * drag + 40 * dt;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          const s = p.size * 4.4 * (1 - k ** 2);
          const g = p.front ? gf : gb;
          g.globalCompositeOperation = 'lighter';
          g.drawImage(this.sp.glow[p.col], p.x - s / 2, p.y - s / 2, s, s);
          break;
        }
      }
    }
    this.parts = alive;
    gb.globalCompositeOperation = 'source-over';
    gf.globalCompositeOperation = 'source-over';

    const idle = !this.on && this.level === 0 && !this.parts.length && this.ring < 0 && this.orbits.every((o) => o.grow < 0.01);
    if (idle) {
      this.orbits = [];
      this.raf = 0;
      this.clear();
      this.o.core.style.transform = '';
      return;
    }
    this.raf = requestAnimationFrame(this.frame);
  };

  /** Свет вокруг: большое мягкое сияние, лучи, два «крыла» цветами Пупу и Денко и светлое ядро. Всё — в такт. */
  private drawAura(g: CanvasRenderingContext2D, L: number, b: number, q: number): void {
    if (L <= 0) return;
    const { cx, cy } = this;
    const put = (img: HTMLCanvasElement, x: number, y: number, r: number, alpha: number) => {
      if (r <= 0.5) return;
      g.globalAlpha = alpha;
      g.drawImage(img, x - r, y - r, r * 2, r * 2);
    };
    g.globalCompositeOperation = 'lighter';
    put(this.sp.glow[2], cx, cy, (200 + 16 * b) * L, 0.34);
    if (q >= 0.5) {
      const r = (175 + 12 * b) * L;
      for (const [dir, alpha] of [[1, 0.3], [-1.3, 0.2]] as const) {
        g.save();
        g.translate(cx, cy);
        g.rotate(this.t * 0.16 * dir);
        g.globalAlpha = alpha * (0.85 + 0.15 * Math.sin(this.t * 2.1 * dir));
        g.drawImage(this.sp.rays, -r, -r, r * 2, r * 2);
        g.restore();
      }
    }
    put(this.sp.glow[0], cx - 28 * L, cy + 4, (100 + 10 * b) * L, 0.62);
    put(this.sp.glow[1], cx + 28 * L, cy + 4, (100 + 10 * b) * L, 0.52);
    put(this.sp.glow[3], cx, cy, (74 + 18 * b) * L, 0.9);
    // мягкое кольцо света вокруг сердечка дышит в такт
    const ring = (52 + 7 * b) * L;
    if (ring > 1) {
      for (const [w, a] of [[16, 0.16], [6, 0.3], [2, 0.7]] as const) {
        g.globalAlpha = a * (0.7 + 0.3 * b);
        g.strokeStyle = '#ffd6f2';
        g.lineWidth = w * L;
        g.beginPath();
        g.arc(cx, cy, ring, 0, TAU);
        g.stroke();
      }
    }
    g.globalAlpha = 1;
  }
}
