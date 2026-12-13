// Пресеты качества под телефоны и компьютеры. «Авто» выбирает по устройству; дальше частота кадров
// подстраивает только плотность пикселей (адаптивное разрешение), не пересобирая мир.
export type QualityName = 'low' | 'mid' | 'high';
export type QualityChoice = QualityName | 'auto';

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
  maxPatches: number; // бюджет патчей (≈ треугольников / 230)
  targetPx: number; // шаг вершин на экране, к которому стремится LOD
  maxDepth: number; // глубина деления корней
  microOctaves: number; // микрорельеф в вершинах
  detailOctaves: number; // фактура в пикселях
  shadowSteps: number; // шаги мягкой тени от гор
  cloudSlices: number; // срезы объёма кучевых облаков
  atmoSteps: number; // шаги рассеяния в атмосфере
  trees: number; // деревьев и камней одновременно
  rain: number; // капель/снежинок рядом с камерой
  stars: number;
}

export const PRESETS: Record<QualityName, Quality> = {
  low: {
    name: 'low', maxDpr: 1.25, minDpr: 0.75, antialias: false, dataSize: 384, cloudSize: 192, skySize: 192, cpuSize: 128,
    patchGrid: 10, maxPatches: 900, targetPx: 9, maxDepth: 6, microOctaves: 2, detailOctaves: 3, shadowSteps: 2,
    cloudSlices: 2, atmoSteps: 8, trees: 1800, rain: 700, stars: 2200,
  },
  mid: {
    name: 'mid', maxDpr: 1.75, minDpr: 1, antialias: true, dataSize: 512, cloudSize: 256, skySize: 256, cpuSize: 160,
    patchGrid: 12, maxPatches: 1400, targetPx: 7, maxDepth: 7, microOctaves: 3, detailOctaves: 4, shadowSteps: 4,
    cloudSlices: 3, atmoSteps: 10, trees: 4500, rain: 1400, stars: 3200,
  },
  high: {
    name: 'high', maxDpr: 2, minDpr: 1, antialias: true, dataSize: 768, cloudSize: 384, skySize: 384, cpuSize: 192,
    patchGrid: 14, maxPatches: 2200, targetPx: 6, maxDepth: 8, microOctaves: 4, detailOctaves: 5, shadowSteps: 5,
    cloudSlices: 4, atmoSteps: 12, trees: 9000, rain: 2400, stars: 4200,
  },
};

const KEY = 'pwQuality';

export function savedChoice(): QualityChoice {
  const v = localStorage.getItem(KEY);
  return v === 'low' || v === 'mid' || v === 'high' ? v : 'auto';
}

export function saveChoice(v: QualityChoice): void {
  if (v === 'auto') localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, v);
}

/** Грубая оценка устройства: телефон или нет, сколько памяти, не программный ли рендер. */
export function detectQuality(gl: WebGL2RenderingContext | WebGLRenderingContext): QualityName {
  const ua = navigator.userAgent;
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (navigator.maxTouchPoints > 1 && Math.min(screen.width, screen.height) < 820);
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)).toLowerCase();
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
  if (/swiftshader|llvmpipe|software|basic render/.test(gpu)) return 'low';
  if (!mobile) return /intel/.test(gpu) && !/iris xe|arc/.test(gpu) ? 'mid' : 'high';
  // телефоны: новые Apple и флагманские Adreno/Mali — «средний», остальные — «экономный»
  if (/apple/.test(gpu) || /adreno \(tm\) (7|8)\d\d|immortalis|mali-g7[1-9]|mali-g[6-9]1\d/.test(gpu)) return 'mid';
  return mem >= 6 ? 'mid' : 'low';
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
