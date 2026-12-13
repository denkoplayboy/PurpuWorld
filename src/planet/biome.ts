// Биомы: одни и те же пороги для шейдера поверхности (цвет земли) и для процессора (какие растения и животные
// где стоят). Входы — из карты мира: высота h (0 — уровень моря), влажность m 0..1, температура t (≈−0.3..1.2),
// уклон slope. Пороги записаны один раз здесь, поэтому лес на земле и деревья на нём всегда совпадают.
const B = {
  forest: [0.56, 0.72], // влажность, с которой начинается лес
  forestTemp: [0.08, 0.22], // в холоде леса нет — тундра
  forestHigh: [0.5, 0.66], // выше — горные луга и скалы
  forestSlope: [0.32, 0.55], // на крутых склонах деревья не держатся
  dry: [0.46, 0.26], // сухая трава: степь и саванна
  desert: [0.3, 0.16], // пустыня — совсем сухо…
  desertTemp: [0.45, 0.62], // …и тепло
  hot: [0.62, 0.8], // тропики
  cold: [0.3, 0.12], // тундра
  snow: [0.08, -0.06],
  rockSlope: [0.3, 0.62],
  rockHigh: [0.66, 0.92],
  badlands: [0.1, 0.22], // приподнятая пустыня — красные скалы и столовые горы
  swamp: [0.8, 0.9],
  swampLow: [0.04, 0.09],
} as const;

const f = (n: number) => n.toFixed(3);
// В GLSL smoothstep с убывающими краями не определён — разворачиваем сами.
const ss = (name: keyof typeof B, x: string) => {
  const [a, b] = B[name];
  return a < b ? `smoothstep(${f(a)}, ${f(b)}, ${x})` : `(1.0 - smoothstep(${f(b)}, ${f(a)}, ${x}))`;
};

/** GLSL: веса биомов. */
export const BIOME_FN = /* glsl */ `
struct Biome { float forest, dry, desert, hot, cold, snow, rock, badlands, swamp; };
Biome biome(float h, float m, float t, float slope, float jitter) {
  Biome b;
  b.forest = ${ss('forest', 'm + jitter')} * ${ss('forestTemp', 't')} * (1.0 - ${ss('forestHigh', 'h')}) * (1.0 - ${ss('forestSlope', 'slope')});
  b.dry = ${ss('dry', 'm')};
  b.desert = ${ss('desert', 'm')} * ${ss('desertTemp', 't')};
  b.hot = ${ss('hot', 't')};
  b.cold = ${ss('cold', 't')};
  b.snow = ${ss('snow', 't')};
  b.rock = clamp(${ss('rockSlope', 'slope')} + ${ss('rockHigh', 'h')} * 0.8, 0.0, 1.0);
  b.badlands = ${ss('badlands', 'h')};
  b.swamp = ${ss('swamp', 'm')} * (1.0 - ${ss('swampLow', 'h')}) * (1.0 - b.cold);
  return b;
}
`;

const smooth = (a: number, b: number, x: number) => {
  const k = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return k * k * (3 - 2 * k);
};
const s = (name: keyof typeof B, x: number) => smooth(B[name][0], B[name][1], x);

export interface Biome {
  forest: number;
  dry: number;
  desert: number;
  hot: number;
  cold: number;
  snow: number;
  rock: number;
  badlands: number;
  swamp: number;
}

/** То же на процессоре. */
export function biome(h: number, m: number, t: number, slope: number, out: Biome): Biome {
  out.forest = s('forest', m) * s('forestTemp', t) * (1 - s('forestHigh', h)) * (1 - s('forestSlope', slope));
  out.dry = s('dry', m);
  out.desert = s('desert', m) * s('desertTemp', t);
  out.hot = s('hot', t);
  out.cold = s('cold', t);
  out.snow = s('snow', t);
  out.rock = Math.min(1, s('rockSlope', slope) + s('rockHigh', h) * 0.8);
  out.badlands = s('badlands', h);
  out.swamp = s('swamp', m) * (1 - s('swampLow', h)) * (1 - out.cold);
  return out;
}
