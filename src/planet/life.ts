// Признаки жизни: растения и камни по биомам, стада животных, стаи птиц, деревушки с огнями, монолиты и
// осадки у камеры. Всё — инстансы: одна сетка, тысячи копий за один вызов. Высоту каждой копии шейдер берёт
// из той же карты, что и поверхность, — деревья стоят ровно на земле. Объекты «вырастают» по мере
// приближения камеры (без резкого появления), вдали их нет совсем.
//
// Раскладка — плитками трёх уровней: крупные плитки с большими деревьями видны издалека, мелкие (кусты,
// цветы, камешки) — только вблизи. Плитка считается один раз и кэшируется, новые считаются понемногу в
// каждом кадре (бюджет в миллисекундах) — поэтому приближение и вращение не подвисают. Животные и птицы
// движутся целиком в вершинном шейдере: процессор их не трогает.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { AMP, BASIS, c3 } from './glsl';
import type { CpuWorld } from './bake';
import { ATMO_FN } from './atmosphere';
import { biome, type Biome } from './biome';
import type { Quality } from './quality';

// ───────────────────────── шейдеры ─────────────────────────

const COMMON_VERT = /* glsl */ `
attribute vec3 iDir;
attribute vec4 iParam;
attribute vec3 color;
attribute float aEmit;
attribute float aTint;
uniform samplerCube uData;
uniform vec3 uSun;
uniform vec3 uSunColor;
uniform float uDay;
uniform float uTime;
varying vec3 vColor;
varying vec3 vN;
varying vec3 vWorld;
varying float vEmit;
varying vec4 vAir;
#define AMP ${AMP.toFixed(4)}
${BASIS}
${ATMO_FN}
float groundH(vec3 d) { return textureLod(uData, d, 0.0).r; }
// Конец вершины: воздух считается здесь, а не в пикселях, — объекты мелкие и близкие, разницы не видно.
void emit(vec3 w, vec3 n) {
  vN = n;
  vWorld = w;
  vAir = scatter(cameraPosition, normalize(w - cameraPosition), distance(cameraPosition, w), true);
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}
// Невидимая копия: все вершины за дальней плоскостью — треугольники отбрасываются до растеризации.
#define HIDE { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
`;

// Растения, камни, дома, монолиты. iParam: размер, поворот, случайное число, дальность исчезновения.
const PROP_VERT = /* glsl */ `
${COMMON_VERT}
uniform float uWind;
uniform vec3 uPalette[4];
void main() {
  vec3 d = normalize(iDir);
  float h = groundH(d);
  vec3 base = d * (1.0 + AMP * max(h, 0.0) - 0.00015);
  float camD = distance(cameraPosition, base);
  float grow = (1.0 - smoothstep(iParam.w * 0.4, iParam.w, camD)) * smoothstep(0.004, 0.012, h);
  if (grow <= 0.0) HIDE
  vec3 T, B;
  basis(d, T, B);
  float c = cos(iParam.y), s = sin(iParam.y);
  // правая тройка (t2, d, b2): иначе модель зеркальна, грани вывернуты и видна изнанка
  vec3 t2 = T * c + B * s, b2 = T * s - B * c;
  vec3 lp = position * iParam.x * grow;
#ifdef SWAY
  float k = lp.y * lp.y / max(iParam.x * iParam.x, 1e-9);
  lp.x += uWind * k * iParam.x * 0.08 * sin(uTime * 1.7 + iParam.z * 40.0);
#endif
  float pick = fract(iParam.z * 7.31);
  vec3 tint = pick < 0.25 ? uPalette[0] : pick < 0.5 ? uPalette[1] : pick < 0.75 ? uPalette[2] : uPalette[3];
  vColor = color * mix(vec3(1.0), tint, aTint) * (0.88 + 0.24 * fract(iParam.z * 3.7));
  vEmit = aEmit;
  emit(base + t2 * lp.x + d * lp.y + b2 * lp.z, normalize(t2 * normal.x + d * normal.y + b2 * normal.z));
}
`;

// Животные бродят вокруг своего места по петле и время от времени останавливаются пощипать траву:
// угол на петле th = w·(t + sin(ωt)/ω) — скорость w·(1 + cos ωt) плавно падает до нуля и снова растёт.
// Ноги шагают в такт пройденному пути, голова опускается, когда животное стоит.
// iParam: размер, поворот петли, случайное число, вид (0 олень, 1 бизон, 2 антилопа, 3 северный олень,
// 4 лошадь, 5 слон).
const ANIMAL_VERT = /* glsl */ `
${COMMON_VERT}
attribute vec3 aPart; // x — фаза ноги (±1, 0 — не нога), y — 1 голова, 2 рога; z — где у ноги бедро (вдоль тела)
uniform vec3 uKinds[6];
uniform float uFar;
vec3 rotX(vec3 v, vec3 pivot, float a) {
  vec3 q = v - pivot;
  float c = cos(a), s = sin(a);
  return pivot + vec3(q.x, q.y * c - q.z * s, q.y * s + q.z * c);
}
void main() {
  vec3 home = normalize(iDir);
  float seed = iParam.z;
  float kind = iParam.w;
  float w = 0.045 + 0.03 * seed;
  float om = 0.09 + 0.06 * fract(seed * 13.0);
  float ph = seed * 40.0;
  float th = w * (uTime + sin(uTime * om + ph) / om) + seed * 6.283;
  float speed = 1.0 + cos(uTime * om + ph); // 0..2
  vec3 T, B;
  basis(home, T, B);
  float c0 = cos(iParam.y), s0 = sin(iParam.y);
  vec3 ax = T * c0 + B * s0, ay = -T * s0 + B * c0;
  float R = iParam.x * (4.0 + 5.0 * seed);
  vec3 d = normalize(home + (ax * cos(th) + ay * sin(th) * 0.6) * R);
  vec3 fwd = ax * -sin(th) + ay * cos(th) * 0.6;
  fwd = normalize(fwd - d * dot(fwd, d));
  vec3 side = cross(d, fwd);
  float h = groundH(d);
  vec3 base = d * (1.0 + AMP * max(h, 0.0) - 0.00005);
  float camD = distance(cameraPosition, base);
  float grow = (1.0 - smoothstep(uFar * 0.4, uFar, camD)) * smoothstep(0.006, 0.014, h);
  if (grow <= 0.0) HIDE
  vec3 lp = position, ln = normal;
  float walk = smoothstep(0.05, 0.6, speed);
  if (aPart.x != 0.0) {
    float swing = aPart.x * sin(th * R / iParam.x * 2.2) * 0.5 * walk;
    lp = rotX(lp, vec3(0.0, 0.48, aPart.z), swing);
    ln = rotX(ln, vec3(0.0), swing);
  }
  if (aPart.y > 0.5) {
    float graze = (1.0 - walk) * 1.05 + 0.08 * sin(uTime * 2.0 + ph);
    lp = rotX(lp, vec3(0.0, 0.8, 0.35), graze);
    ln = rotX(ln, vec3(0.0), graze);
    if (aPart.y > 1.5 && kind > 3.5) lp = vec3(0.0, 0.9, 0.4); // у лошадей и слонов рогов нет
  }
  lp *= iParam.x * grow;
  int k = int(kind + 0.5);
  vColor = color * mix(vec3(1.0), uKinds[k], aTint) * (0.9 + 0.2 * fract(seed * 5.3));
  vEmit = 0.0;
  emit(base + side * lp.x + d * lp.y + fwd * lp.z, normalize(side * ln.x + d * ln.y + fwd * ln.z));
}
`;

// Птицы кружат над своим местом, взмахивают крыльями. iParam: радиус круга, фаза, случайное число, 0.
const BIRD_VERT = /* glsl */ `
${COMMON_VERT}
uniform float uFar;
uniform float uSize;
void main() {
  vec3 c = normalize(iDir);
  float seed = iParam.z;
  vec3 T, B;
  basis(c, T, B);
  float a = uTime * (0.22 + 0.12 * seed) + iParam.y;
  float r = iParam.x * (1.0 + 0.25 * sin(uTime * 0.3 + seed * 9.0));
  float lift = 0.002 + 0.003 * fract(seed * 7.0) + 0.0006 * sin(uTime * 0.7 + seed * 5.0);
  vec3 pos = c * (1.0 + AMP * max(groundH(c), 0.0) + lift) + (T * cos(a) + B * sin(a)) * r;
  float camD = distance(cameraPosition, pos);
  float grow = 1.0 - smoothstep(uFar * 0.4, uFar, camD);
  if (grow <= 0.0) HIDE
  vec3 up = normalize(pos);
  vec3 fwd = normalize(-T * sin(a) + B * cos(a));
  vec3 side = cross(fwd, up);
  vec3 lp = position;
  lp.y += abs(lp.x) * sin(uTime * 9.0 + seed * 30.0) * 0.5;
  lp *= uSize * grow;
  vColor = color;
  vEmit = 0.0;
  emit(pos + side * lp.x + up * (lp.y - lp.x * 0.25) + fwd * lp.z, up);
}
`;

export const propFragment = (detail = '', alpha = '1.0') => /* glsl */ `
precision highp float;
uniform vec3 uSun;
uniform vec3 uSunColor;
uniform float uDay;
uniform vec3 uEmitColor;
#ifdef CITY_DETAIL
varying vec3 vLocal;
varying float vSurface;
#endif
varying vec3 vColor;
varying vec3 vN;
varying vec3 vWorld;
varying float vEmit;
varying vec4 vAir;
void main() {
  vec3 p = normalize(vWorld);
  vec3 N = normalize(vN);
  float sunUp = dot(p, uSun);
  float lit = smoothstep(-0.03, 0.06, sunUp);
  // листва немного просвечивает: теневая сторона не уходит в черноту
  float ndl = max(dot(N, uSun), 0.0) * 0.85 + 0.15 * max(sunUp, 0.0);
  vec3 amb = mix(${c3('#1c1a3a')}, ${c3('#6f7aae')}, uDay) * (0.22 + 0.5 * uDay); // как у земли
  vec3 col = vColor * (uSunColor * 3.1 * lit * ndl / 3.14159 + amb * (0.7 + 0.3 * dot(N, p)));
  float night = 1.0 - smoothstep(-0.12, 0.08, sunUp);
  ${detail}
  col += vEmit * uEmitColor * (0.15 + 1.6 * night);
  col = col * vAir.a + vAir.rgb;
  gl_FragColor = vec4(col, ${alpha});
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ───────────────────────── сетки ─────────────────────────

interface PartOpts {
  emit?: number;
  tint?: number;
  leg?: number;
  head?: number;
  hip?: number;
}
/** Часть модели: цвет и флаги во всех вершинах; у всех частей одинаковый набор атрибутов — их можно склеить. */
export function part(g: THREE.BufferGeometry, hex: string, o: PartOpts = {}): THREE.BufferGeometry {
  g.deleteAttribute('uv');
  const n = g.getAttribute('position').count;
  if (!g.index) g.setIndex(Array.from({ length: n }, (_, i) => i));
  const c = new THREE.Color(hex); // three сам переводит hex в линейное пространство
  const fill = (size: number, v: number[]) => {
    const a = new Float32Array(n * size);
    for (let i = 0; i < n; i++) a.set(v, i * size);
    return new THREE.BufferAttribute(a, size);
  };
  g.setAttribute('color', fill(3, [c.r, c.g, c.b]));
  g.setAttribute('aEmit', fill(1, [o.emit ?? 0]));
  g.setAttribute('aTint', fill(1, [o.tint ?? 0]));
  g.setAttribute('aPart', fill(3, [o.leg ?? 0, o.head ?? 0, o.hip ?? 0]));
  return g;
}
const at = (g: THREE.BufferGeometry, x: number, y: number, z: number) => g.translate(x, y, z);
const merge = (parts: THREE.BufferGeometry[]) => {
  const g = mergeGeometries(parts)!;
  for (const p of parts) p.dispose();
  return g;
};
const leaf = { tint: 1 };

// Сетки высотой ~1 («вверх» — +Y); размер в мире задаёт инстанс.
const SHAPES = {
  conifer: () =>
    merge([
      part(at(new THREE.CylinderGeometry(0.05, 0.07, 0.3, 5, 1, true), 0, 0.15, 0), '#4a3628'),
      part(at(new THREE.ConeGeometry(0.38, 0.5, 7, 1, true), 0, 0.45, 0), '#24432b', leaf),
      part(at(new THREE.ConeGeometry(0.29, 0.42, 7, 1, true), 0, 0.68, 0), '#2a4b30', leaf),
      part(at(new THREE.ConeGeometry(0.18, 0.34, 6, 1, true), 0, 0.88, 0), '#2e5234', leaf),
    ]),
  broadleaf: () =>
    merge([
      part(at(new THREE.CylinderGeometry(0.05, 0.08, 0.45, 5, 1, true), 0, 0.22, 0), '#5a4231'),
      part(at(new THREE.IcosahedronGeometry(0.34, 0), 0, 0.64, 0), '#3b6531', leaf),
      part(at(new THREE.IcosahedronGeometry(0.24, 0), 0.17, 0.77, 0.05), '#457039', leaf),
      part(at(new THREE.IcosahedronGeometry(0.22, 0), -0.15, 0.74, -0.08), '#40692f', leaf),
    ]),
  palm: () => {
    const fronds = Array.from({ length: 6 }, (_, k) =>
      part(
        new THREE.ConeGeometry(0.07, 0.5, 3)
          .rotateZ(-Math.PI / 2 - 0.45)
          .translate(0.22, -0.06, 0)
          .rotateY((k / 6) * Math.PI * 2)
          .translate(0.1, 0.96, 0),
        '#4f7d35',
        leaf,
      ),
    );
    return merge([
      part(at(new THREE.CylinderGeometry(0.04, 0.055, 0.36, 5, 1, true), 0, 0.18, 0), '#7a6248'),
      part(at(new THREE.CylinderGeometry(0.035, 0.04, 0.34, 5, 1, true).rotateZ(-0.15), 0.03, 0.51, 0), '#7f6650'),
      part(at(new THREE.CylinderGeometry(0.03, 0.035, 0.3, 5, 1, true).rotateZ(-0.3), 0.08, 0.8, 0), '#85694f'),
      ...fronds,
    ]);
  },
  acacia: () =>
    merge([
      part(at(new THREE.CylinderGeometry(0.035, 0.06, 0.55, 5, 1, true), 0, 0.27, 0), '#5c4632'),
      part(at(new THREE.CylinderGeometry(0.5, 0.34, 0.12, 9), 0, 0.62, 0), '#5f7b38', leaf),
      part(at(new THREE.CylinderGeometry(0.3, 0.22, 0.08, 7), 0.12, 0.7, 0.05), '#667f3c', leaf),
    ]),
  cactus: () =>
    merge([
      part(at(new THREE.CylinderGeometry(0.085, 0.1, 0.8, 6), 0, 0.4, 0), '#56794a', leaf),
      part(at(new THREE.CylinderGeometry(0.055, 0.055, 0.2, 6).rotateZ(Math.PI / 2), 0.17, 0.38, 0), '#56794a', leaf),
      part(at(new THREE.CylinderGeometry(0.055, 0.055, 0.28, 6), 0.26, 0.5, 0), '#5b7f4e', leaf),
      part(at(new THREE.CylinderGeometry(0.05, 0.05, 0.16, 6).rotateZ(Math.PI / 2), -0.15, 0.28, 0), '#56794a', leaf),
      part(at(new THREE.CylinderGeometry(0.05, 0.05, 0.22, 6), -0.22, 0.38, 0), '#5b7f4e', leaf),
    ]),
  bush: () => {
    const a = new THREE.IcosahedronGeometry(0.5, 0).scale(1, 0.6, 1);
    const b = new THREE.IcosahedronGeometry(0.34, 0).scale(1, 0.7, 1);
    return merge([part(at(a, 0, 0.25, 0), '#4c6b36', leaf), part(at(b, 0.3, 0.2, 0.12), '#56743c', leaf)]);
  },
  flowers: () => {
    const heads = [
      [0, 0.34, 0],
      [0.22, 0.26, 0.1],
      [-0.18, 0.28, 0.16],
      [0.08, 0.24, -0.22],
      [-0.2, 0.22, -0.12],
    ].map(([x, y, z]) => part(at(new THREE.OctahedronGeometry(0.11, 0), x, y, z), '#ffffff', leaf));
    return merge([part(at(new THREE.ConeGeometry(0.34, 0.24, 6), 0, 0.12, 0), '#557a3a'), ...heads]);
  },
  rock: () => {
    const g = new THREE.DodecahedronGeometry(0.5, 0);
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) * 0.55 + 0.12);
    g.computeVertexNormals();
    return part(g, '#6e655c', leaf);
  },
  house: () =>
    merge([
      part(at(new THREE.BoxGeometry(0.7, 0.5, 0.6), 0, 0.25, 0), '#c8a98a'),
      part(at(new THREE.ConeGeometry(0.58, 0.38, 4).rotateY(Math.PI / 4), 0, 0.69, 0), '#6b2a24'),
      part(at(new THREE.BoxGeometry(0.16, 0.16, 0.02), -0.14, 0.27, 0.31), '#ffd28a', { emit: 1 }),
      part(at(new THREE.BoxGeometry(0.16, 0.16, 0.02), 0.16, 0.27, 0.31), '#ffd28a', { emit: 1 }),
    ]),
  monolith: () =>
    merge([
      part(at(new THREE.BoxGeometry(0.22, 1, 0.12), 0, 0.5, 0), '#2a2230'),
      part(at(new THREE.BoxGeometry(0.04, 0.7, 0.125), 0, 0.5, 0), '#7ef7e8', { emit: 1 }),
      part(at(new THREE.TorusGeometry(0.24, 0.025, 4, 16), 0, 1.15, 0), '#7ef7e8', { emit: 1 }),
    ]),
  // четвероногое: вперёд — +Z; цвет тела и ног задаёт вид (палитра uKinds)
  animal: () => {
    const body = { tint: 1 };
    const head = { tint: 1, head: 1 };
    const legs = [
      [0.12, 0.3, 1],
      [-0.12, 0.3, -1],
      [0.12, -0.3, -1],
      [-0.12, -0.3, 1],
    ].map(([x, z, phase]) => part(at(new THREE.BoxGeometry(0.09, 0.48, 0.09), x, 0.24, z), '#9a9a9a', { tint: 1, leg: phase, hip: z }));
    return merge([
      part(at(new THREE.BoxGeometry(0.36, 0.34, 0.8), 0, 0.62, 0), '#ffffff', body),
      part(at(new THREE.BoxGeometry(0.05, 0.24, 0.05).rotateX(0.5), 0, 0.6, -0.44), '#d0d0d0', body),
      part(at(new THREE.BoxGeometry(0.15, 0.32, 0.15).rotateX(-0.6), 0, 0.84, 0.43), '#ffffff', head),
      part(at(new THREE.BoxGeometry(0.16, 0.16, 0.32), 0, 1.0, 0.6), '#f0f0f0', head),
      part(at(new THREE.BoxGeometry(0.03, 0.22, 0.03).rotateZ(0.45), 0.07, 1.15, 0.52), '#d9ccb2', { head: 2 }),
      part(at(new THREE.BoxGeometry(0.03, 0.22, 0.03).rotateZ(-0.45), -0.07, 1.15, 0.52), '#d9ccb2', { head: 2 }),
      ...legs,
    ]);
  },
  bird: () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0.25, -0.2, 0, 0, 0.35, 0, 0, -0.1, 1, 0.25, -0.2, 0, 0, -0.1, 0, 0, 0.35], 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(Array.from({ length: 6 }, () => [0, 1, 0]).flat(), 3));
    return part(g, '#2a2230');
  },
};

const lin = (hex: string) => new THREE.Color(hex);
const mul = (r: number, g: number, b: number) => new THREE.Color(r, g, b);
// разброс оттенков внутри одного вида: множители к цвету листвы/камня (у цветов — сами цвета)
const PALETTES: Record<string, THREE.Color[]> = {
  conifer: [mul(1, 1, 1), mul(0.9, 1, 0.95), mul(1.08, 1.05, 0.9), mul(0.85, 0.92, 0.95)],
  broadleaf: [mul(1, 1, 1), mul(1.15, 1.08, 0.75), mul(0.88, 1.05, 0.9), mul(1.25, 0.95, 0.6)],
  palm: [mul(1, 1, 1), mul(1.1, 1.05, 0.85), mul(0.9, 1, 0.9), mul(1.05, 1.1, 0.95)],
  acacia: [mul(1, 1, 1), mul(1.1, 1, 0.8), mul(0.95, 1.05, 0.9), mul(1.15, 1.05, 0.75)],
  cactus: [mul(1, 1, 1), mul(0.9, 1.05, 1), mul(1.1, 1.05, 0.9), mul(0.95, 0.95, 0.95)],
  bush: [mul(1, 1, 1), mul(1.15, 1.05, 0.8), mul(0.85, 1, 0.9), mul(1.3, 0.85, 0.7)],
  flowers: [lin('#f4f0ea'), lin('#f2c83a'), lin('#e88ab0'), lin('#9b7ad8')],
  rock: [mul(1, 1, 1), mul(1.3, 0.85, 0.68), mul(0.78, 0.78, 0.8), mul(1.15, 1.1, 1)],
};
const ANIMAL_COLORS = ['#8b5a36', '#4a3426', '#c39463', '#9a8f80', '#6b4a33', '#8a8580'].map(lin);
const ANIMAL_SIZE = [0.0007, 0.0009, 0.0006, 0.00075, 0.0008, 0.0015];

// ───────────────────────── слой инстансов ─────────────────────────

class Layer {
  readonly mesh: THREE.Mesh;
  private geo: THREE.InstancedBufferGeometry;
  private dir: THREE.InstancedBufferAttribute;
  private param: THREE.InstancedBufferAttribute;
  count = 0;
  constructor(shape: THREE.BufferGeometry, readonly cap: number, material: THREE.ShaderMaterial) {
    this.geo = new THREE.InstancedBufferGeometry().copy(shape as unknown as THREE.InstancedBufferGeometry);
    shape.dispose();
    this.dir = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    this.param = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
    this.dir.setUsage(THREE.DynamicDrawUsage);
    this.param.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('iDir', this.dir);
    this.geo.setAttribute('iParam', this.param);
    this.geo.instanceCount = 0;
    this.mesh = new THREE.Mesh(this.geo, material);
    this.mesh.frustumCulled = false;
  }
  get material(): THREE.ShaderMaterial {
    return this.mesh.material as THREE.ShaderMaterial;
  }
  push(x: number, y: number, z: number, a: number, b: number, c: number, w: number): boolean {
    if (this.count >= this.cap) return false;
    const i = this.count++;
    this.dir.setXYZ(i, x, y, z);
    this.param.setXYZW(i, a, b, c, w);
    return true;
  }
  commit(): void {
    this.geo.instanceCount = this.count;
    for (const a of [this.dir, this.param]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, this.count * a.itemSize);
      a.needsUpdate = true;
    }
  }
  dispose(): void {
    this.geo.dispose();
    this.material.dispose();
  }
}

// Детерминированный генератор: одно и то же место всегда получает те же деревья.
function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

// ───────────────────────── плитки ─────────────────────────

// Виды в плитке. Животные — 8 + вид, птицы — 20.
const K = { conifer: 0, broadleaf: 1, palm: 2, acacia: 3, cactus: 4, bush: 5, flowers: 6, rock: 7, animal: 8, bird: 20 } as const;
const PLANT_NAMES = ['conifer', 'broadleaf', 'palm', 'acacia', 'cactus', 'bush', 'flowers', 'rock'] as const;
const STRIDE = 7; // вид, x, y, z, размер, поворот, случайное

interface Level {
  tile: number; // угловой размер плитки, рад
  rows: number;
  far: number; // дальше этого расстояния от камеры уровня не видно
  cand: number; // кандидатов на плитку
}
const level = (tile: number, far: number, cand: number): Level => ({ tile: Math.PI / Math.round(Math.PI / tile), rows: Math.round(Math.PI / tile), far, cand });

interface Tile {
  data: Float32Array;
  used: number;
}

export interface Site {
  dir: THREE.Vector3;
  size: number;
}

export class Life {
  readonly group = new THREE.Group();
  sites: Site[] = [];
  private plants: Layer[];
  private animals: Layer | null = null;
  private birds: Layer | null = null;
  private houses: Layer;
  private monoliths: Layer;
  private rain: THREE.Mesh | null = null;
  private levels: Level[];
  private cache = new Map<number, Tile>();
  private needed = new Float64Array(0);
  private neededN = 0;
  private complete = false;
  private dirty = false;
  private frame = 0;
  private lastPos = new THREE.Vector3(1e9, 0, 0);
  private lastFwd = new THREE.Vector3();
  private frustum = new THREE.Frustum();
  private m4 = new THREE.Matrix4();
  private sphere = new THREE.Sphere();
  private v = [0, 0, 0, 0];
  private bm: Biome = { forest: 0, dry: 0, desert: 0, hot: 0, cold: 0, snow: 0, rock: 0, badlands: 0, swamp: 0 };
  private d = new THREE.Vector3();
  private e1 = new THREE.Vector3();
  private e2 = new THREE.Vector3();
  private fwd = new THREE.Vector3();
  private focus = new THREE.Vector3();
  private wind: THREE.IUniform = { value: 0.3 };
  private budgetMs: number;

  constructor(private cpu: CpuWorld, uniforms: Record<string, THREE.IUniform>, private q: Quality) {
    // крупные деревья видны издалека, кусты и камни — ближе, цветы и мелочь — у самой земли
    this.levels = q.animated
      ? [level(0.02, 0.2, 12), level(0.01, 0.09, 12), level(0.005, 0.04, 12)]
      : [level(0.02, 0.2, 7), level(0.01, 0.08, 7)];
    this.budgetMs = q.animated ? 2.5 : 1.5;
    const defines: Record<string, number> = { ATMO_STEPS: 3 };
    if (q.animated) defines.SWAY = 1;
    const mat = (vertexShader: string, extra: Record<string, THREE.IUniform> = {}) =>
      new THREE.ShaderMaterial({
        vertexShader,
        fragmentShader: propFragment(),
        uniforms: { ...uniforms, uWind: this.wind, uEmitColor: { value: new THREE.Color(0) }, ...extra },
        defines,
      });
    const palette = (name: string) => ({ uPalette: { value: PALETTES[name] ?? PALETTES.cactus } });
    this.plants = PLANT_NAMES.map((name) => new Layer(SHAPES[name](), q.plants, mat(PROP_VERT, palette(name))));
    const one = [mul(1, 1, 1), mul(1, 1, 1), mul(1, 1, 1), mul(1, 1, 1)];
    this.houses = new Layer(SHAPES.house(), 400, mat(PROP_VERT, { uPalette: { value: one }, uEmitColor: { value: lin('#ffb85c') } }));
    this.monoliths = new Layer(SHAPES.monolith(), 12, mat(PROP_VERT, { uPalette: { value: one }, uEmitColor: { value: lin('#5ff2e0') } }));
    for (const l of [...this.plants, this.houses, this.monoliths]) this.group.add(l.mesh);
    if (q.animals > 0) {
      this.animals = new Layer(SHAPES.animal(), q.animals, mat(ANIMAL_VERT, { uKinds: { value: ANIMAL_COLORS }, uFar: { value: 0.07 } }));
      this.group.add(this.animals.mesh);
    }
    if (q.birds > 0) {
      const m = mat(BIRD_VERT, { uFar: { value: 0.14 }, uSize: { value: 0.0007 } });
      m.side = THREE.DoubleSide;
      this.birds = new Layer(SHAPES.bird(), q.birds, m);
      this.group.add(this.birds.mesh);
    }
    if (q.rain > 0) {
      this.rain = makePrecip(q.rain, uniforms);
      this.group.add(this.rain);
    }
    this.placeSettlements();
  }

  /** Деревни там, где удобно жить: невысоко, у воды, не холодно; монолиты — на сухих высоких плато. */
  private placeSettlements(): void {
    const N = 5000;
    const golden = Math.PI * (3 - Math.sqrt(5));
    const cand: { d: THREE.Vector3; s: number; m: number }[] = [];
    const v = this.v;
    for (let i = 0; i < N; i++) {
      const y = 1 - ((i + 0.5) / N) * 2;
      const r = Math.sqrt(1 - y * y);
      const d = new THREE.Vector3(Math.cos(i * golden) * r, y, Math.sin(i * golden) * r);
      const [h, m, t, riv] = this.cpu.sample(d, v);
      if (h > 0.02 && h < 0.3 && t > 0.3 && t < 0.85 && m > 0.3) cand.push({ d, s: m + riv * 0.8 + (h < 0.08 ? 0.3 : 0) + Math.random() * 0.3, m: 0 });
      if (h > 0.35 && h < 0.85 && m < 0.45 && t > 0.05) cand.push({ d, s: 0, m: h - m + Math.random() * 0.2 });
    }
    const pick = (key: 's' | 'm', count: number, sep: number) => {
      const out: THREE.Vector3[] = [];
      for (const c of cand.filter((x) => x[key] > 0).sort((a, b) => b[key] - a[key])) {
        if (out.length >= count) break;
        if (out.every((o) => o.angleTo(c.d) > sep)) out.push(c.d);
      }
      return out;
    };
    const villages = pick('s', 18, 0.26);
    const monos = pick('m', 6, 0.6);
    const rnd = rng(7);
    this.sites = [];
    this.houses.count = 0;
    for (const c of villages) {
      const size = 0.006 + rnd() * 0.006;
      this.sites.push({ dir: c, size });
      const count = 8 + Math.floor(rnd() * 12);
      const T = new THREE.Vector3().crossVectors(Math.abs(c.y) < 0.99 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0), c).normalize();
      const B = new THREE.Vector3().crossVectors(c, T);
      for (let k = 0; k < count; k++) {
        const a = rnd() * Math.PI * 2, rr = Math.sqrt(rnd()) * size;
        const d = c.clone().addScaledVector(T, Math.cos(a) * rr).addScaledVector(B, Math.sin(a) * rr).normalize();
        if (this.cpu.height(d) < 0.006) continue;
        this.houses.push(d.x, d.y, d.z, 0.0009 + rnd() * 0.0006, rnd() * 6.28, rnd(), 0.5);
      }
    }
    this.houses.commit();
    this.monoliths.count = 0;
    monos.forEach((d, i) => this.monoliths.push(d.x, d.y, d.z, 0.006, i * 1.3, 0.5, 1.6));
    this.monoliths.commit();
  }

  update(camera: THREE.PerspectiveCamera, alt: number, wind: number, weatherAt: (dir: THREE.Vector3) => { type: number; strength: number }): void {
    this.frame++;
    this.wind.value = wind;
    const near = alt < this.levels[0].far;
    for (const l of this.plants) l.mesh.visible = near;
    if (this.animals) this.animals.mesh.visible = near;
    if (this.birds) this.birds.mesh.visible = near;
    if (near) this.updateTiles(camera);
    this.updateRain(camera, alt, weatherAt, wind);
  }

  private updateTiles(camera: THREE.PerspectiveCamera): void {
    const pos = camera.position;
    camera.getWorldDirection(this.fwd);
    // пересобираем не каждый кадр, а когда камера заметно сдвинулась или повернулась (запас — в границах плиток)
    if (pos.distanceTo(this.lastPos) > 0.001 || this.fwd.dot(this.lastFwd) < 0.999) {
      this.lastPos.copy(pos);
      this.lastFwd.copy(this.fwd);
      this.collect(pos);
      this.dirty = true;
      this.complete = false;
    }
    // недостающие плитки — ближние первыми, сколько успеем за бюджет кадра
    if (!this.complete) {
      const t0 = performance.now();
      let i = 0;
      for (; i < this.neededN; i++) {
        const key = this.needed[i] % 16777216;
        if (this.cache.has(key)) continue;
        this.cache.set(key, { data: this.build(key), used: this.frame });
        this.dirty = true;
        if (performance.now() - t0 > this.budgetMs) break;
      }
      this.complete = i >= this.neededN;
    }
    if (this.dirty) {
      this.dirty = false;
      this.assemble(camera);
    }
    if (this.cache.size > 6000) for (const [k, v] of this.cache) if (v.used < this.frame - 600) this.cache.delete(k);
  }

  /** Плитки всех уровней в пределах их дальности от камеры, по возрастанию расстояния. */
  private collect(pos: THREE.Vector3): void {
    const D = pos.length();
    let n = 0;
    const list: number[] = [];
    const lat0 = Math.asin(THREE.MathUtils.clamp(pos.y / D, -1, 1));
    const lon0 = Math.atan2(pos.x, pos.z);
    this.levels.forEach((L, li) => {
      // земля на угловом расстоянии φ от точки под камерой ближе far, если cos φ ≥ (D² + 1 − far²) / 2D
      const cosMax = (D * D + 1 - L.far * L.far) / (2 * D);
      if (cosMax >= 1) return;
      const R = Math.acos(Math.max(-1, cosMax)) + L.tile;
      const r0 = Math.max(0, Math.floor((lat0 - R + Math.PI / 2) / L.tile));
      const r1 = Math.min(L.rows - 1, Math.floor((lat0 + R + Math.PI / 2) / L.tile));
      for (let row = r0; row <= r1; row++) {
        const lat = (row + 0.5) * L.tile - Math.PI / 2;
        const cols = Math.max(1, Math.round((2 * Math.PI * Math.cos(lat)) / L.tile));
        const dl = Math.min(Math.PI, R / Math.max(Math.cos(lat), 0.02) + L.tile);
        const c0 = Math.floor(((lon0 - dl + Math.PI) / (2 * Math.PI)) * cols);
        const c1 = Math.min(c0 + cols - 1, Math.floor(((lon0 + dl + Math.PI) / (2 * Math.PI)) * cols));
        for (let cc = c0; cc <= c1; cc++) {
          const col = ((cc % cols) + cols) % cols;
          const lon = ((col + 0.5) / cols) * 2 * Math.PI - Math.PI;
          const x = Math.cos(lat) * Math.sin(lon), y = Math.sin(lat), z = Math.cos(lat) * Math.cos(lon);
          const dist = Math.hypot(pos.x - x, pos.y - y, pos.z - z) - L.tile;
          if (dist > L.far) continue;
          // ключ — в младших 24 битах, расстояние — в старших: сортировка чисел сразу даёт порядок
          list.push(Math.floor(Math.max(dist, 0) * 1e5) * 16777216 + (li * 2048 + row) * 2048 + col);
          n++;
        }
      }
    });
    this.needed = Float64Array.from(list).sort();
    this.neededN = n;
  }

  private tileDir(L: Level, row: number, col: number, out: THREE.Vector3): THREE.Vector3 {
    const lat = (row + 0.5) * L.tile - Math.PI / 2;
    const cols = Math.max(1, Math.round((2 * Math.PI * Math.cos(lat)) / L.tile));
    const lon = ((col + 0.5) / cols) * 2 * Math.PI - Math.PI;
    return out.set(Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon));
  }

  /** Плитка: что где растёт и кто где пасётся. Всё зависит только от места — плитку можно выбросить и пересчитать. */
  private build(key: number): Float32Array {
    const col = key % 2048, row = Math.floor(key / 2048) % 2048, li = Math.floor(key / 4194304);
    const L = this.levels[li];
    const out: number[] = [];
    const rnd = rng(row * 92821 + col * 68917 + li * 7919 + 12345);
    const lat = (row + 0.5) * L.tile - Math.PI / 2;
    const cols = Math.max(1, Math.round((2 * Math.PI * Math.cos(lat)) / L.tile));
    const d = this.d, v = this.v, b = this.bm;
    const place = (): number => {
      const la = lat + (rnd() - 0.5) * L.tile;
      const lo = ((col + rnd()) / cols) * 2 * Math.PI - Math.PI;
      d.set(Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo));
      return this.sampleAt(d);
    };
    for (let k = 0; k < L.cand; k++) {
      const h = place();
      const roll = rnd(), size = rnd(), rot = rnd() * 6.283, seed = rnd();
      if (h < 0.008 || v[3] > 0.4 || b.snow > 0.7) continue;
      const kind = this.choose(li, h, v[2], roll, seed);
      if (kind < 0) continue;
      out.push(kind, d.x, d.y, d.z, this.sizeOf(kind, li, size, v[2]), rot, seed);
    }
    // стадо: одно на плитку среднего уровня, если местность подходит
    if (li === 1 && this.animals) {
      const h = place();
      const type = h > 0.012 ? this.habitat(v[2], rnd()) : -1;
      if (type >= 0 && rnd() < 0.3) {
        const cx = d.x, cy = d.y, cz = d.z;
        const n = type === 5 ? 2 + Math.floor(rnd() * 3) : 3 + Math.floor(rnd() * 6);
        for (let i = 0; i < n; i++) {
          d.set(cx + (rnd() - 0.5) * 0.006, cy + (rnd() - 0.5) * 0.006, cz + (rnd() - 0.5) * 0.006).normalize();
          if (this.sampleAt(d) < 0.012) continue;
          out.push(K.animal + type, d.x, d.y, d.z, ANIMAL_SIZE[type] * (0.85 + rnd() * 0.3), rnd() * 6.283, rnd());
        }
      }
    }
    // стая птиц: изредка над сушей
    if (li === 0 && this.birds) {
      const h = place();
      if (h > 0.01 && rnd() < 0.06) {
        const n = 5 + Math.floor(rnd() * 6), r = 0.003 + rnd() * 0.004, s0 = rnd();
        for (let i = 0; i < n; i++) out.push(K.bird, d.x, d.y, d.z, r * (0.8 + rnd() * 0.4), (i / n) * 6.283 * 0.35 + s0 * 6.283, rnd());
      }
    }
    return Float32Array.from(out);
  }

  /** Высота, климат и биом в точке (уклон — по двум соседним выборкам). */
  private sampleAt(d: THREE.Vector3): number {
    const v = this.v;
    this.cpu.sample(d, v);
    const h = v[0], m = v[1], t = v[2];
    const e = 0.006;
    this.e1.set(-d.z, 0, d.x);
    if (this.e1.lengthSq() < 1e-8) this.e1.set(1, 0, 0);
    this.e1.normalize();
    this.e2.crossVectors(d, this.e1);
    const hT = this.cpu.height(this.e1.multiplyScalar(e).add(d).normalize());
    const hB = this.cpu.height(this.e2.multiplyScalar(e).add(d).normalize());
    const slope = (Math.hypot(Math.max(hT, 0) - Math.max(h, 0), Math.max(hB, 0) - Math.max(h, 0)) / e) * AMP * 2.2;
    biome(h, m, t, slope, this.bm);
    return h;
  }

  /** Что растёт в точке: вид или −1. Веса — по биому; у каждого уровня свои размеры и состав. */
  private choose(li: number, h: number, t: number, roll: number, pick: number): number {
    const b = this.bm;
    const forest = b.forest * (1 - b.snow);
    const savanna = b.dry * b.hot * (1 - b.desert);
    const desert = b.desert * (1 - b.badlands * 0.6);
    const open = (1 - b.forest) * (1 - b.desert) * (1 - b.rock) * (1 - b.cold * 0.7) * (1 - b.swamp * 0.5);
    const meadow = open * (1 - b.dry);
    // дерево по климату: в тропиках лиственные и пальмы у моря, в умеренном поясе смесь, на севере хвойные
    const coniferShare = 1 - THREE.MathUtils.smoothstep(t, 0.3, 0.5);
    const tree = b.hot > 0.5 ? (h < 0.05 && pick < 0.5 ? K.palm : K.broadleaf) : pick < coniferShare ? K.conifer : K.broadleaf;
    const w: [number, number][] =
      li === 0
        ? [[tree, forest * 0.9], [K.acacia, savanna * 0.12], [K.rock, b.rock * 0.15]]
        : li === 1
          ? [[tree, forest * 0.5], [K.palm, b.hot * (1 - b.dry) * (h < 0.03 ? 0.3 : 0)], [K.acacia, savanna * 0.1], [K.cactus, desert * 0.12], [K.bush, b.dry * 0.15 + open * 0.08 + forest * 0.15], [K.rock, b.rock * 0.25 + b.desert * 0.05]]
          : [[K.flowers, meadow * 0.35], [K.bush, open * 0.12 + forest * 0.2], [K.rock, b.rock * 0.3 + b.desert * 0.06], [K.cactus, desert * 0.08]];
    let sum = 0;
    for (const [, x] of w) sum += x;
    const r = roll * Math.max(1, sum);
    let acc = 0;
    for (const [k, x] of w) if (r < (acc += x)) return k;
    return -1;
  }

  private sizeOf(kind: number, li: number, u: number, t: number): number {
    const shrink = li === 0 ? 1 : li === 1 ? 0.8 : 0.6;
    switch (kind) {
      case K.conifer:
        return (0.0017 + u * 0.0015) * shrink * (t < 0.2 ? 1.1 : 1);
      case K.broadleaf:
        return (0.0016 + u * 0.0014) * shrink;
      case K.palm:
        return 0.0016 + u * 0.0012;
      case K.acacia:
        return 0.0015 + u * 0.0012;
      case K.cactus:
        return 0.0005 + u * 0.0005;
      case K.bush:
        return 0.0004 + u * 0.0005;
      case K.flowers:
        return 0.00025 + u * 0.0002;
      default:
        return (0.0006 + u * u * 0.0018) * shrink;
    }
  }

  /** Кто пасётся в такой местности: вид животного или −1. */
  private habitat(t: number, r: number): number {
    const b = this.bm;
    if (b.snow > 0.4 || b.desert > 0.5 || b.rock > 0.5 || b.swamp > 0.5) return -1;
    if (b.cold > 0.4) return 3; // северные олени — тундра и тайга
    if (b.hot > 0.5 && b.dry > 0.3) return r < 0.25 ? 5 : 2; // саванна: слоны и антилопы
    if (b.forest > 0.2 && b.forest < 0.85) return 0; // олени — опушки
    if (b.forest < 0.2 && t > 0.2) return b.dry > 0.4 ? 4 : 1; // степь — лошади, луга — бизоны
    return -1;
  }

  /** Собрать видимые инстансы из готовых плиток: ближние первыми, пока не кончится бюджет. */
  private assemble(camera: THREE.PerspectiveCamera): void {
    camera.updateMatrixWorld();
    this.m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.m4);
    for (const l of this.plants) l.count = 0;
    if (this.animals) this.animals.count = 0;
    if (this.birds) this.birds.count = 0;
    let plants = 0;
    const budget = this.q.plants;
    const c = this.d;
    for (let i = 0; i < this.neededN; i++) {
      const key = this.needed[i] % 16777216;
      const tile = this.cache.get(key);
      if (!tile) continue;
      tile.used = this.frame;
      const col = key % 2048, row = Math.floor(key / 2048) % 2048, li = Math.floor(key / 4194304);
      const L = this.levels[li];
      this.tileDir(L, row, col, c);
      this.sphere.center.copy(c).multiplyScalar(1 + AMP * 0.4);
      this.sphere.radius = L.tile * 0.75 + AMP * 0.6 + 0.008;
      if (!this.frustum.intersectsSphere(this.sphere)) continue;
      const a = tile.data;
      for (let j = 0; j < a.length; j += STRIDE) {
        const kind = a[j];
        if (kind < K.animal) {
          if (plants < budget && this.plants[kind].push(a[j + 1], a[j + 2], a[j + 3], a[j + 4], a[j + 5], a[j + 6], L.far)) plants++;
        } else if (kind < K.bird) this.animals?.push(a[j + 1], a[j + 2], a[j + 3], a[j + 4], a[j + 5], a[j + 6], kind - K.animal);
        else this.birds?.push(a[j + 1], a[j + 2], a[j + 3], a[j + 4], a[j + 5], a[j + 6], 0);
      }
    }
    for (const l of this.plants) l.commit();
    this.animals?.commit();
    this.birds?.commit();
  }

  /** Осадки у камеры: дождь/гроза или снег, если рядом очаг погоды. Коробка — чуть впереди точки под камерой. */
  private updateRain(camera: THREE.PerspectiveCamera, alt: number, weatherAt: (dir: THREE.Vector3) => { type: number; strength: number }, wind: number): void {
    if (!this.rain) return;
    const f = this.focus.copy(camera.position).normalize();
    const ahead = camera.getWorldDirection(this.fwd);
    ahead.addScaledVector(f, -ahead.dot(f));
    f.addScaledVector(ahead, alt * 0.8).normalize();
    const weather = alt < 0.2 ? weatherAt(f) : null;
    const show = !!weather && weather.strength > 0.08;
    this.rain.visible = show;
    if (!weather || !show) return;
    const ru = (this.rain.material as THREE.ShaderMaterial).uniforms;
    ru.uFocus.value.copy(f);
    ru.uFocusR.value = 1 + AMP * Math.max(0, this.cpu.height(f));
    ru.uIntensity.value = Math.min(1, weather.strength * 1.4);
    ru.uSnow.value = weather.type === 2 ? 1 : 0;
    ru.uBox.value = THREE.MathUtils.clamp(alt * 0.9, 0.006, 0.06);
    ru.uWind.value = wind;
  }

  stats(): Record<string, number> {
    return {
      plants: this.plants.reduce((s, l) => s + l.count, 0),
      animals: this.animals?.count ?? 0,
      birds: this.birds?.count ?? 0,
      tiles: this.cache.size,
    };
  }

  dispose(): void {
    for (const l of [...this.plants, this.houses, this.monoliths]) l.dispose();
    this.animals?.dispose();
    this.birds?.dispose();
    if (this.rain) {
      this.rain.geometry.dispose();
      (this.rain.material as THREE.Material).dispose();
    }
  }
}

// Дождь — вытянутые штрихи вдоль вертикали, снег — снежинки, повёрнутые к камере. Коробка над точкой взгляда.
const RAIN_VERT = /* glsl */ `
attribute vec4 iSeed;
uniform vec3 uFocus;
uniform float uFocusR;
uniform float uTime;
uniform float uBox;
uniform float uSnow;
uniform float uWind;
varying float vA;
varying vec2 vUv;
${BASIS}
void main() {
  vec3 d = normalize(uFocus);
  vec3 T, B;
  basis(d, T, B);
  float H = uBox * 1.6;
  float speed = mix(1.6, 0.18, uSnow);
  float y = fract(iSeed.z - uTime * speed / H * 0.05) * H;
  float x = (iSeed.x - 0.5) * 2.0 * uBox + uWind * y * 0.4 + uSnow * sin(uTime * 1.3 + iSeed.w * 30.0) * uBox * 0.05;
  float z = (iSeed.y - 0.5) * 2.0 * uBox;
  vec3 c = d * uFocusR + T * x + B * z + d * y;
  vec3 toCam = normalize(cameraPosition - c);
  vec3 right = normalize(cross(d, toCam));
  vec3 up = mix(d, normalize(cross(toCam, right)), uSnow);
  float w = mix(0.0025, 0.012, uSnow) * uBox;
  float len = mix(0.08, 0.012, uSnow) * uBox;
  vec3 pos = c + right * position.x * w + up * position.y * len;
  vA = smoothstep(0.0, 0.15, y / H) * (1.0 - smoothstep(0.75, 1.0, y / H));
  vUv = position.xy;
  gl_Position = projectionMatrix * viewMatrix * vec4(pos, 1.0);
}
`;
const RAIN_FRAG = /* glsl */ `
precision highp float;
uniform float uIntensity;
uniform float uSnow;
varying float vA;
varying vec2 vUv;
void main() {
  float r = mix(1.0 - abs(vUv.x) * 2.0, 1.0 - length(vUv) * 2.0, uSnow);
  vec3 col = mix(vec3(0.75, 0.82, 0.95), vec3(1.0), uSnow);
  gl_FragColor = vec4(col, clamp(r, 0.0, 1.0) * vA * uIntensity * mix(0.35, 0.9, uSnow));
  #include <colorspace_fragment>
}
`;

function makePrecip(count: number, uniforms: Record<string, THREE.IUniform>): THREE.Mesh {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const seeds = new Float32Array(count * 4);
  for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random();
  g.setAttribute('iSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  g.instanceCount = count;
  const m = new THREE.ShaderMaterial({
    vertexShader: RAIN_VERT,
    fragmentShader: RAIN_FRAG,
    uniforms: {
      uTime: uniforms.uTime,
      uFocus: { value: new THREE.Vector3(0, 1, 0) },
      uFocusR: { value: 1 },
      uBox: { value: 0.02 },
      uSnow: { value: 0 },
      uIntensity: { value: 0 },
      uWind: { value: 0.3 },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false;
  mesh.visible = false;
  mesh.renderOrder = 15;
  return mesh;
}
