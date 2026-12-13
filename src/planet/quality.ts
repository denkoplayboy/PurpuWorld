// Два вида планеты: «Высокий» — вся красота, но в бюджете телефона; «Низкий» — упрощённая планета без
// животных, птиц, осадков и мелких анимаций, чтобы не тормозить нигде. Без выбора — по устройству.
// Дальше частота кадров подстраивает только плотность пикселей (адаптивное разрешение), мир не пересобирается.
export type QualityName = 'high' | 'low';

export interface Quality {
  name: QualityName;
  maxDpr: number; // предел плотности пикселей
  minDpr: number; // ниже адаптивное разрешение не опускается
  antialias: boolean;
  dataSize: number; // грань кубической карты мира
  cloudSize: number;
  skySize: number;
  cpuSize: number;
  patchGrid: number; // решётка одного патча поверхности
  maxPatches: number; // бюджет патчей
  targetPx: number; // шаг вершин на экране, к которому стремится LOD
  maxDepth: number; // глубина деления корней
  microOctaves: number; // микрорельеф в вершинах
  detailOctaves: number; // фактура в пикселях
  shadowSteps: number; // шаги мягкой тени от гор (0 — без теней от рельефа)
  cloudSlices: number; // срезы объёма кучевых облаков
  cirrus: boolean; // верхний слой перистых облаков
  atmoSteps: number; // шаги рассеяния в атмосфере
  plants: number; // растений и камней одновременно
  animals: number; // 0 — без животных
  birds: number; // 0 — без птиц
  rain: number; // 0 — без капель и снежинок
  stars: number;
  /** Волны, ветер в листве, мерцание звёзд, грозы и очаги погоды. */
  animated: boolean;
}

export const PRESETS: Record<QualityName, Quality> = {
  high: {
    name: 'high', maxDpr: 1.75, minDpr: 1, antialias: true, dataSize: 512, cloudSize: 256, skySize: 256, cpuSize: 160,
    patchGrid: 12, maxPatches: 1100, targetPx: 8, maxDepth: 7, microOctaves: 2, detailOctaves: 3, shadowSteps: 3,
    cloudSlices: 2, cirrus: true, atmoSteps: 6, plants: 4200, animals: 220, birds: 48, rain: 1200, stars: 3000, animated: true,
  },
  low: {
    name: 'low', maxDpr: 1.25, minDpr: 0.75, antialias: false, dataSize: 384, cloudSize: 192, skySize: 128, cpuSize: 128,
    patchGrid: 8, maxPatches: 600, targetPx: 11, maxDepth: 6, microOctaves: 1, detailOctaves: 1, shadowSteps: 0,
    cloudSlices: 1, cirrus: false, atmoSteps: 4, plants: 1200, animals: 0, birds: 0, rain: 0, stars: 1500, animated: false,
  },
};

const KEY = 'pwQuality';

/** Выбор человека на этом устройстве; null — не выбирал (тогда по устройству). */
export function savedChoice(): QualityName | null {
  const v = localStorage.getItem(KEY);
  return v === 'high' || v === 'low' ? v : null;
}

export function saveChoice(v: QualityName): void {
  localStorage.setItem(KEY, v);
}

/**
 * Грубая оценка устройства по видеочипу и памяти. Контекст WebGL берём временный и сразу отпускаем:
 * от пресета зависит, со сглаживанием ли создавать основной.
 */
export function detectQuality(): QualityName {
  const canvas = document.createElement('canvas');
  const gl = (canvas.getContext('webgl2') ?? canvas.getContext('webgl')) as WebGLRenderingContext | null;
  if (!gl) return 'low';
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)).toLowerCase();
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  const ua = navigator.userAgent;
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (navigator.maxTouchPoints > 1 && Math.min(screen.width, screen.height) < 820);
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
  if (/swiftshader|llvmpipe|software|basic render/.test(gpu)) return 'low';
  if (!mobile) return 'high';
  // телефоны: Apple и флагманские Adreno/Mali/Immortalis — «Высокий», остальные — «Низкий»
  if (/apple/.test(gpu) || /adreno \(tm\) (6[4-9]|7|8)\d\d|immortalis|mali-g7[1-9]|mali-g[6-9]1\d/.test(gpu)) return mem >= 3 ? 'high' : 'low';
  return mem >= 6 ? 'high' : 'low';
}

/**
 * Адаптивное разрешение: если кадры долгие, снижаем плотность пикселей ступеньками, если быстрые —
 * возвращаем. Решение принимается по среднему за ~1.5 с, поэтому без дёрганья.
 */
export class FrameGovernor {
  dpr: number;
  private acc = 0;
  private frames = 0;
  private cool = 0;
  constructor(private q: Quality, private apply: (dpr: number) => void) {
    this.dpr = Math.min(devicePixelRatio || 1, q.maxDpr);
  }

  tick(dt: number): void {
    if (dt <= 0 || dt > 0.5) return; // вкладка спала — не считаем
    this.acc += dt;
    this.frames++;
    this.cool = Math.max(0, this.cool - dt);
    if (this.acc < 1.5) return;
    const avg = this.acc / this.frames;
    this.acc = 0;
    this.frames = 0;
    if (this.cool > 0) return;
    const top = Math.min(devicePixelRatio || 1, this.q.maxDpr);
    let next = this.dpr;
    if (avg > 1 / 40) next = Math.max(this.q.minDpr, this.dpr - 0.25);
    else if (avg < 1 / 57 && this.dpr < top) next = Math.min(top, this.dpr + 0.125);
    if (next !== this.dpr) {
      this.dpr = next;
      this.cool = 3;
      this.apply(next);
    }
  }
}
