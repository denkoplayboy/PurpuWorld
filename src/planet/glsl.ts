// Общие куски GLSL: шум, кубическая карта, цвета. Мир процедурный — никаких картинок-текстур:
// всё считается из направления на сфере, поэтому нет швов и «мыльного» увеличения одной картинки.

/** Амплитуда рельефа в долях радиуса: горы заметно выпирают даже с орбиты. Совпадает с AMP в terrain.ts. */
export const AMP = 0.025;

export const NOISE = /* glsl */ `
float hash31(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
// Симплекс-шум 3D (Ashima Arts / Stefan Gustavson, MIT). vnoise — 0..1, snoise — -1..1.
vec4 permute4(vec4 x) { return mod(((x * 34.0) + 1.0) * x, 289.0); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }
float vnoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + 2.0 * C.xxx;
  vec3 x3 = x0 - 1.0 + 3.0 * C.xxx;
  i = mod(i, 289.0);
  vec4 p = permute4(permute4(permute4(i.z + vec4(0.0, i1.z, i2.z, 1.0)) + i.y + vec4(0.0, i1.y, i2.y, 1.0)) + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 1.0 / 7.0;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.6 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 0.5 + 21.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}
float snoise(vec3 v) { return vnoise(v) * 2.0 - 1.0; }
// Каждую октаву поворачиваем: так у шума нет «сетки» вдоль осей и повторяющихся штампов.
const mat3 OCT_ROT = mat3(0.00, 0.80, 0.60, -0.80, 0.36, -0.48, -0.60, -0.48, 0.64);
float fbmN(vec3 p, int oct) {
  float a = 0.5, s = 0.0, norm = 0.0;
  for (int i = 0; i < 9; i++) {
    if (i >= oct) break;
    s += a * vnoise(p);
    norm += a;
    p = OCT_ROT * p * 2.03 + vec3(1.7, 9.2, 3.1);
    a *= 0.5;
  }
  return s / norm;
}
// Гребневой мультифрактал: острые хребты, а не «пузыри».
float ridgedN(vec3 p, int oct) {
  float a = 0.5, s = 0.0, w = 1.0, norm = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= oct) break;
    float n = 1.0 - abs(snoise(p));
    n *= n;
    n *= w;
    w = clamp(n * 1.8, 0.0, 1.0);
    s += n * a;
    norm += a;
    p = OCT_ROT * p * 2.11 + vec3(4.1, 1.3, 7.7);
    a *= 0.5;
  }
  return s / norm;
}
`;

/** Направление на сфере для пикселя грани кубической карты (таблица из спецификации OpenGL). */
export const CUBE_DIR = /* glsl */ `
vec3 cubeDir(int face, vec2 st) {
  float sc = st.x, tc = st.y;
  vec3 d;
  if (face == 0) d = vec3(1.0, -tc, -sc);
  else if (face == 1) d = vec3(-1.0, -tc, sc);
  else if (face == 2) d = vec3(sc, 1.0, tc);
  else if (face == 3) d = vec3(sc, -1.0, -tc);
  else if (face == 4) d = vec3(sc, -tc, 1.0);
  else d = vec3(-sc, -tc, -1.0);
  return normalize(d);
}
`;

/** Цвета в линейном пространстве: палитру удобно писать в sRGB-hex, а свет считать линейно. */
export const COLOR = /* glsl */ `
vec3 lin(vec3 c) { return pow(c, vec3(2.2)); }
vec3 hex(float h) {
  return lin(vec3(floor(h / 65536.0), mod(floor(h / 256.0), 256.0), mod(h, 256.0)) / 255.0);
}
float sat(float x) { return clamp(x, 0.0, 1.0); }
`;

/** Касательный базис в точке сферы. */
export const BASIS = /* glsl */ `
void basis(vec3 p, out vec3 T, out vec3 B) {
  vec3 up = abs(p.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  T = normalize(cross(up, p));
  B = cross(p, T);
}
`;

/** sRGB-цвет '#rrggbb' → литерал vec3 в линейном пространстве (для вставки в шейдер). */
export function c3(hex: string): string {
  const v = [1, 3, 5].map((i) => Math.pow(parseInt(hex.slice(i, i + 2), 16) / 255, 2.2).toFixed(4));
  return `vec3(${v.join(', ')})`;
}

/**
 * Облака как функция: её используют и слои облаков, и поверхность (тени от облаков). Слой — это поворот
 * запечённой карты форм вокруг своей оси со своей скоростью: облака плывут независимо от поверхности,
 * а смешивание двух поворотов медленно меняет сами формы (облака не «наклейки»).
 */
export const CLOUD_FN = /* glsl */ `
uniform samplerCube uCloud;
uniform mat3 uCloudRotA;
uniform mat3 uCloudRotB;
uniform float uCloudMix;
uniform float uCloudCover;
uniform vec4 uStorm[6];      // xyz — центр, w — угловой радиус (cos)
uniform vec4 uStormInfo[6];  // x — тип (0 дождь, 1 гроза, 2 снег), y — сила 0..1, z — вспышка молнии 0..1
// Влияние очагов погоды в точке: x — дождь/гроза, y — снег, z — вспышка, w — гроза. Без WEATHER (вид
// «Низкий») погоды нет совсем — и цикл не считается.
vec4 weatherAt(vec3 p) {
  vec4 w = vec4(0.0);
#ifdef WEATHER
  for (int i = 0; i < 6; i++) {
    float k = smoothstep(uStorm[i].w, mix(uStorm[i].w, 1.0, 0.55), dot(p, uStorm[i].xyz)) * uStormInfo[i].y;
    float type = uStormInfo[i].x;
    if (type < 1.5) w.x = max(w.x, k); else w.y = max(w.y, k);
    if (type > 0.5 && type < 1.5) { w.w = max(w.w, k); w.z = max(w.z, k * uStormInfo[i].z); }
  }
#endif
  return w;
}
// Плотность нижнего (кучевого) слоя. lift — насколько выше по слою: верх облака уже основания.
// fine — рваная кромка (мелкий шум); для луча к солнцу и для теней она не нужна.
float cloudLow(vec3 p, float lift, bool fine, out float storm) {
  vec4 a = texture(uCloud, uCloudRotA * p);
  vec4 b = texture(uCloud, uCloudRotB * p);
  float base = mix(a.r, b.r, uCloudMix);
  float detail = a.g;
  float lat = abs(p.y);
  // климат: пояс у экватора, сухие субтропики, облачные умеренные широты
  float climate = 0.06 * exp(-lat * lat * 40.0) - 0.07 * exp(-pow((lat - 0.42) * 7.0, 2.0)) + 0.05 * smoothstep(0.55, 0.75, lat);
  vec4 w = weatherAt(p);
  storm = w.w;
  float cover = uCloudCover + climate + (mix(a.a, b.a, 0.5) - 0.5) * 0.55 + max(w.x, w.y) * 0.28;
  float th = 1.0 - cover + lift * 0.13;
  float v = base - detail * 0.16 + 0.07;
#ifdef CLOUD_ERODE
  if (fine) {
    // «цветная капуста»: мелкий шум в системе облаков подъедает края — кромка рваная и чёткая, без мыла
    vec3 q = uCloudRotA * p;
    float ero = vnoise(q * 70.0) * 0.6 + vnoise(q * 165.0) * 0.4;
    float edge = 1.0 - smoothstep(th, th + 0.22, v);
    v -= (1.0 - ero) * 0.13 * edge;
  }
#endif
  return smoothstep(th, th + 0.09, v);
}
// Тень облаков на поверхности: та же форма слоя, но без рваной кромки.
float cloudShadow(vec3 p) {
  float st;
  return cloudLow(p, 0.0, false, st);
}
`;
