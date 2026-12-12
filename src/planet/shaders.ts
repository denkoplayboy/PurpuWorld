// Шейдеры сказочной планеты. Материки выдуманные: высота — это шум от координаты на сфере.
const NOISE = /* glsl */ `
#ifndef FBM_OCTAVES
#define FBM_OCTAVES 6
#endif
float hash31(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
// Симплекс-шум 3D (Ashima Arts / Stefan Gustavson, MIT): без «кубиков» value-шума. Возвращает 0..1.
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
float fbm(vec3 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < FBM_OCTAVES; i++) {
    s += a * vnoise(p);
    p = p * 2.03 + vec3(1.7, 9.2, 3.1);
    a *= 0.5;
  }
  return s;
}
`;

export const SURFACE_VERT = /* glsl */ `
attribute float cellId;
attribute float rim;
varying vec3 vPos;
varying vec3 vNormalW;
varying vec3 vViewW;
varying float vRim;
flat varying int vCell;
void main() {
  vPos = normalize(position);
  vec4 world = modelMatrix * vec4(position, 1.0);
  vNormalW = normalize(mat3(modelMatrix) * normal);
  vViewW = normalize(cameraPosition - world.xyz);
  vRim = rim;
  vCell = int(cellId + 0.5);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

export const SURFACE_FRAG = /* glsl */ `
precision highp float;
uniform vec3 uSun;
uniform float uDay;
uniform float uGold;
uniform float uTime;
uniform float uMode; // 0 — карта секторов, 1 — чистая планета
uniform sampler2D uTerrain; // запечённая карта: rgb — цвет, a — 0 вода, 0.5..1 суша (выше — «городская» местность)
uniform sampler2D uCells; // строка 0: цвет владельца + есть ли владелец; строка 1: стиль, выбран, защищён, ждёт ответа
varying vec3 vPos;
varying vec3 vNormalW;
varying vec3 vViewW;
varying float vRim;
flat varying int vCell;
${NOISE}

void main() {
  vec3 p = vPos;
  vec3 n = normalize(vNormalW);
  vec3 v = normalize(vViewW);
  // Координаты в равнопромежуточной карте. Два варианта долготы (метод Тарини) убирают шов на линии перемены дат.
  float lon = atan(p.x, p.z) / 6.2831853;
  float u1 = fract(lon);
  float u2 = fract(lon + 0.5) - 0.5;
  float u = fwidth(u1) < fwidth(u2) - 0.001 ? u1 : u2;
  vec4 tex = texture2D(uTerrain, vec2(u, asin(clamp(p.y, -1.0, 1.0)) / 3.1415927 + 0.5));
  vec3 albedo = tex.rgb;
  float land = step(0.25, tex.a);
  float ocean = 1.0 - land;
  float townMask = clamp(tex.a * 2.0 - 1.0, 0.0, 1.0);
  // мелкая фактура для крупного плана: одна выборка шума на пиксель
  albedo *= mix(0.97, 0.93, land) + mix(0.06, 0.12, land) * vnoise(p * mix(90.0, 140.0, land));

  float ndl = dot(n, uSun);
  float lit = smoothstep(-0.12, 0.35, ndl);
  vec3 sunCol = mix(vec3(1.0, 0.97, 0.93), vec3(1.0, 0.62, 0.4), uGold);
  vec3 ambient = vec3(0.07, 0.07, 0.18);
  // ночью планету подсвечивает луна сверху-справа холодным светом, чтобы материки читались
  vec3 moonDir = normalize(cross(uSun, vec3(0.0, 1.0, 0.0)) + vec3(0.0, 0.6, 0.0));
  float moon = max(dot(n, moonDir), 0.0) * (1.0 - lit) * (1.0 - uDay);
  vec3 col = albedo * (ambient + lit * sunCol * 0.92 + moon * vec3(0.42, 0.44, 0.75));
  // тёплая полоса терминатора: закат виден прямо на планете
  float term = exp(-pow(ndl * 4.5, 2.0));
  col += term * vec3(1.0, 0.45, 0.4) * 0.3 * (0.3 + uGold);
  // блик на воде
  vec3 hv = normalize(uSun + v);
  col += ocean * pow(max(dot(n, hv), 0.0), 90.0) * 0.35 * lit * sunCol;
  // огоньки городов на ночной стороне
  vec3 q = p * 110.0;
  vec3 cellP = floor(q);
  float rnd = hash31(cellP);
  float spot = 1.0 - smoothstep(0.08, 0.22, length(fract(q) - 0.5 - (vec3(hash31(cellP + 3.1), hash31(cellP + 7.7), hash31(cellP + 1.3)) - 0.5) * 0.4));
  float town = townMask;
  float city = step(0.45, rnd) * spot * town;
  float tw = 0.7 + 0.3 * sin(uTime * 2.0 + rnd * 30.0);
  col += land * city * tw * vec3(1.0, 0.8, 0.45) * (1.0 - lit) * 1.4;

  // секторы
  if (uMode < 0.5) {
    vec4 a = texelFetch(uCells, ivec2(vCell, 0), 0);
    vec4 b = texelFetch(uCells, ivec2(vCell, 1), 0);
    float owned = a.a;
    int style = int(b.r * 4.0 + 0.5);
    float pat = 0.0;
    if (style == 0) pat = 0.25 + 0.75 * smoothstep(0.35, 1.0, vRim);
    else if (style == 1) pat = 0.25 + 0.6 * hash31(floor(p * 16.0)) * (0.4 + 0.6 * vRim);
    else if (style == 2) pat = 0.2 + 0.6 * step(0.5, fract(dot(p, vec3(16.0, 9.0, 5.0)) + uTime * 0.05));
    else pat = 0.2 + 0.7 * (1.0 - smoothstep(0.17, 0.24, length(fract(p * 26.0) - 0.5)));
    float awaiting = b.a;
    pat *= 1.0 - 0.45 * awaiting * (0.5 + 0.5 * sin(uTime * 3.0));
    vec3 oc = a.rgb;
    col = mix(col, oc * (0.5 + 0.55 * lit), owned * pat * 0.36);
    col += oc * owned * pat * (1.0 - lit) * 0.5; // ночью территории светятся

    float border = smoothstep(0.915, 0.97, vRim);
    vec3 bcol = mix(vec3(1.0), oc * 1.2 + 0.1, owned);
    float balpha = mix(0.28, 0.95, owned);
    // защищённый сектор: пунктир по краю
    float dash = mix(1.0, step(0.5, fract(atan(p.y, p.x) * 40.0 + p.z * 30.0)), b.b);
    col = mix(col, bcol, border * balpha * dash);

    float sel = b.g;
    float pulse = 0.5 + 0.5 * sin(uTime * 4.0);
    col += sel * vec3(1.0) * (0.12 + 0.18 * pulse) * smoothstep(0.2, 1.0, vRim);
    col = mix(col, vec3(1.0), sel * smoothstep(0.9, 0.97, vRim) * 0.9);
  }

  // мягкий ободок по краю диска
  float fres = pow(1.0 - max(dot(n, v), 0.0), 3.0);
  col += fres * mix(vec3(0.45, 0.35, 0.95), vec3(0.6, 0.8, 1.0), uDay) * 0.2 * (0.3 + lit);
  gl_FragColor = vec4(col, 1.0);
}
`;

export const CLOUD_VERT = /* glsl */ `
varying vec3 vPos;
varying vec3 vNormalW;
void main() {
  vPos = normalize(position);
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const CLOUD_FRAG = /* glsl */ `
precision highp float;
uniform vec3 uSun;
uniform float uTime;
uniform float uGold;
varying vec3 vPos;
varying vec3 vNormalW;
${NOISE}
void main() {
  vec3 p = vPos;
  float c = fbm(p * 2.6 + vec3(uTime * 0.012, 0.0, uTime * 0.006));
  c = smoothstep(0.56, 0.74, c + 0.05 * vnoise(p * 14.0));
  float lit = smoothstep(-0.15, 0.4, dot(normalize(vNormalW), uSun));
  vec3 col = mix(vec3(0.16, 0.14, 0.3), mix(vec3(1.0), vec3(1.0, 0.75, 0.65), uGold), lit);
  gl_FragColor = vec4(col, c * (0.22 + 0.38 * lit));
}
`;

export const ATMO_VERT = /* glsl */ `
varying vec3 vNormalW;
varying vec3 vViewW;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vNormalW = normalize(mat3(modelMatrix) * normal);
  vViewW = normalize(cameraPosition - world.xyz);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

export const ATMO_FRAG = /* glsl */ `
precision highp float;
uniform vec3 uSun;
uniform float uDay;
uniform float uGold;
varying vec3 vNormalW;
varying vec3 vViewW;
void main() {
  vec3 n = normalize(vNormalW);
  float rim = pow(1.0 - abs(dot(n, normalize(vViewW))), 2.4);
  float lit = smoothstep(-0.4, 0.5, dot(-n, uSun) * -1.0);
  vec3 day = mix(vec3(0.45, 0.7, 1.0), vec3(1.0, 0.55, 0.45), uGold);
  vec3 night = vec3(0.42, 0.3, 0.9);
  vec3 col = mix(night, day, max(lit, uDay * 0.6));
  gl_FragColor = vec4(col, rim * (0.55 + 0.35 * lit));
}
`;

// Запекание поверхности в текстуру один раз при старте: шум материков дорогой, считать его каждый кадр незачем.
export const BAKE_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

export const BAKE_FRAG = /* glsl */ `
precision highp float;
varying vec2 vUv;
${NOISE}
vec3 terrain(vec3 p, out float ocean, out float land) {
  float h = fbm(p * 1.3 + 3.0) * 0.85 + fbm(p * 4.2 + 11.0) * 0.15;
  float sea = 0.5;
  land = smoothstep(sea, sea + 0.012, h);
  ocean = 1.0 - land;
  float depth = smoothstep(sea - 0.16, sea, h);
  vec3 deep = vec3(0.20, 0.22, 0.58);
  vec3 shallow = vec3(0.32, 0.78, 0.86);
  vec3 water = mix(deep, shallow, depth * depth);
  water = mix(water, vec3(0.92, 0.98, 1.0), smoothstep(sea - 0.012, sea, h) * 0.55); // пена у берега
  float e = (h - sea) / 0.13;
  vec3 sand = vec3(1.0, 0.88, 0.66);
  vec3 meadow = vec3(0.58, 0.86, 0.45);
  vec3 forest = vec3(0.30, 0.66, 0.44);
  vec3 lilac = vec3(0.74, 0.60, 0.92);
  vec3 peak = vec3(0.97, 0.9, 1.0);
  vec3 g = mix(sand, meadow, smoothstep(0.0, 0.06, e));
  g = mix(g, forest, smoothstep(0.18, 0.42, e) * (0.6 + 0.4 * vnoise(p * 22.0)));
  g = mix(g, lilac, smoothstep(0.45, 0.7, e));
  g = mix(g, peak, smoothstep(0.88, 1.05, e));
  vec3 col = mix(water, g, land);
  float ice = smoothstep(0.86, 0.93, abs(p.y) + 0.05 * vnoise(p * 9.0));
  return mix(col, vec3(0.82, 0.86, 0.98), ice * 0.9);
}


void main() {
  float lon = (vUv.x - 0.5) * 6.2831853;
  float lat = (vUv.y - 0.5) * 3.1415927;
  vec3 p = vec3(cos(lat) * sin(lon), sin(lat), cos(lat) * cos(lon));
  float ocean, land;
  vec3 col = terrain(p, ocean, land);
  float town = smoothstep(0.4, 0.65, fbm(p * 5.0 + 7.0));
  gl_FragColor = vec4(col, land > 0.5 ? 0.5 + 0.5 * town : 0.0);
}
`;
