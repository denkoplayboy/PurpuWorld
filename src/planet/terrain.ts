// Поверхность планеты: LOD-квадродерево патчей поверх тех же 122 секторов.
// Каждый сектор — веер треугольников «центр, угол, следующий угол» (как раньше). Каждый такой треугольник —
// корень дерева: рядом с камерой он делится на 4, потом ещё и ещё (до maxDepth). Все листья рисуются одним
// инстансным вызовом одной сетки-шаблона; рельеф поднимается в вершинном шейдере из кубической карты высот
// плюс процедурный микрорельеф. Чтобы не было скачков при смене уровня, вершины плавно «переезжают»
// (геоморфинг), а щели между соседями разного уровня закрыты «юбками».
import * as THREE from 'three';
import type { Cell } from './grid';
import { AMP, NOISE, COLOR, BASIS, CLOUD_FN, c3 } from './glsl';
import type { Quality } from './quality';
import { ATMO_FN } from './atmosphere';

export { AMP };

const VERT = /* glsl */ `
precision highp float;
attribute vec2 aGrid;
attribute float aSkirt;
attribute vec3 iA;
attribute vec3 iB;
attribute vec3 iC;
attribute vec4 iP01;
attribute vec4 iP2;
uniform float uN;
uniform samplerCube uData;
varying vec3 vWorld;
varying float vRim;
varying float vSkirt;
flat varying int vCell;
#define AMP ${AMP.toFixed(4)}
${NOISE}
vec2 baryAt(vec2 g) {
  vec2 uv = g / uN;
  return iP01.xy * (1.0 - uv.x - uv.y) + iP01.zw * uv.x + iP2.xy * uv.y;
}
vec3 dirOf(vec2 ab) { return normalize(iC * (1.0 - ab.x - ab.y) + iA * ab.x + iB * ab.y); }
// Микрорельеф мельче разрешения карты: октавы плавно появляются по мере приближения камеры —
// это непрерывная функция места и расстояния, поэтому соседние патчи разных уровней совпадают.
float microH(vec3 d, float camD) {
  float s = 0.0, a = 0.05, f = 160.0;
  for (int i = 0; i < MICRO_OCT; i++) {
    float w = 1.0 - smoothstep(0.9, 2.6, camD * f * 0.012);
    s += a * w * snoise(d * f);
    f *= 2.2;
    a *= 0.42;
  }
  return s;
}
float radiusAt(vec3 d, float camD) {
  vec4 t = textureLod(uData, d, 0.0);
  float h = t.r;
  float land = smoothstep(-0.005, 0.04, h);
  h += microH(d, camD) * land * (0.35 + smoothstep(0.2, 0.7, h));
  return 1.0 + AMP * max(h, 0.0);
}
void main() {
  vec2 g = aGrid;
  vec2 ab = baryAt(g);
  vec3 d = dirOf(ab);
  float camD = max(distance(cameraPosition, d) - 0.0, 1e-4);
  vec3 pos = d * radiusAt(d, camD);
  float morph = iP2.z;
  if (morph > 0.001) {
    bool ox = mod(g.x + 0.5, 2.0) > 1.0;
    bool oy = mod(g.y + 0.5, 2.0) > 1.0;
    if (ox || oy) {
      vec2 g1, g2;
      if (ox && oy) { g1 = g + vec2(-1.0, 1.0); g2 = g + vec2(1.0, -1.0); }
      else if (ox) { g1 = g + vec2(-1.0, 0.0); g2 = g + vec2(1.0, 0.0); }
      else { g1 = g + vec2(0.0, -1.0); g2 = g + vec2(0.0, 1.0); }
      vec2 ab1 = baryAt(g1), ab2 = baryAt(g2);
      vec3 d1 = dirOf(ab1), d2 = dirOf(ab2);
      vec3 coarse = 0.5 * (d1 * radiusAt(d1, camD) + d2 * radiusAt(d2, camD));
      pos = mix(pos, coarse, morph);
      ab = mix(ab, 0.5 * (ab1 + ab2), morph);
    }
  }
  if (aSkirt > 0.5) {
    float edge = distance(dirOf(baryAt(vec2(0.0))), dirOf(baryAt(vec2(uN, 0.0))));
    pos -= normalize(pos) * (edge * 0.06 + 0.0015);
  }
  vRim = ab.x + ab.y;
  vSkirt = aSkirt;
  vCell = int(iP2.w + 0.5);
  vWorld = pos;
  gl_Position = projectionMatrix * viewMatrix * vec4(pos, 1.0);
}
`;

const FRAG = /* glsl */ `
precision highp float;
uniform samplerCube uData;
uniform sampler2D uCells;
uniform vec3 uSun;
uniform vec3 uSunColor;
uniform float uDay;
uniform float uGold;
uniform float uTime;
uniform float uMode;
uniform float uTexel;
uniform float uFog;
uniform vec4 uSites[24];
varying vec3 vWorld;
varying float vRim;
varying float vSkirt;
flat varying int vCell;
${NOISE}
${COLOR}
${BASIS}
${CLOUD_FN}
${ATMO_FN}
#define AMP ${AMP.toFixed(4)}
#define PI 3.14159265

// Процедурная мелкая фактура с антиалиасингом: октава гаснет, когда становится мельче пикселя.
float detailH(vec3 p, float px) {
  float s = 0.0, a = 1.0, f = 240.0;
  for (int i = 0; i < DETAIL_OCT; i++) {
    float w = 1.0 - smoothstep(0.1, 0.3, f * px); // период не мельче ~5–10 пикселей, иначе пороги дают «пиксельную кашу»
    if (w <= 0.0) break;
    s += a * w * snoise(p * f);
    f *= 2.13;
    a *= 0.52;
  }
  return s;
}
vec3 bump(vec3 pos, vec3 n, float hd) {
  // на «юбке» (вертикальная стенка под краем патча) производные бессмысленны: без этого по стыкам патчей
  // проступает тёмная сетка
  if (fwidth(vSkirt) > 0.0) return n;
  vec3 sx = dFdx(pos), sy = dFdy(pos);
  vec3 r1 = cross(sy, n), r2 = cross(n, sx);
  float det = dot(sx, r1);
  vec3 grad = sign(det) * (dFdx(hd) * r1 + dFdy(hd) * r2);
  return normalize(abs(det) * n - grad);
}
float ggx(vec3 n, vec3 v, vec3 l, float rough, float f0) {
  vec3 h = normalize(v + l);
  float a = rough * rough, a2 = a * a;
  float nh = max(dot(n, h), 0.0), nl = max(dot(n, l), 0.0), nv = max(dot(n, v), 1e-3);
  float d = a2 / (PI * pow(nh * nh * (a2 - 1.0) + 1.0, 2.0));
  float k = a * 0.5;
  float g = nl / (nl * (1.0 - k) + k) * nv / (nv * (1.0 - k) + k);
  float f = f0 + (1.0 - f0) * pow(1.0 - max(dot(h, v), 0.0), 5.0);
  return d * g * f / (4.0 * nv + 1e-3);
}

void main() {
  vec3 p = normalize(vWorld);
  vec3 V = normalize(cameraPosition - vWorld);
  float px = length(fwidth(vWorld)) + 1e-6; // размер пикселя на поверхности
  vec3 T, B;
  basis(p, T, B);
  vec4 D = texture(uData, p);
  float h = D.r, moist = D.g, temp = D.b, riv = D.a;

  // крупный рельеф: нормаль по разностям высоты из карты
  float e = uTexel * 1.25;
  vec4 DT = texture(uData, normalize(p + T * e));
  vec4 DB = texture(uData, normalize(p + B * e));
  float relief = 2.2; // рельеф чуть подчёркнут, чтобы читался с орбиты
  vec3 gl = (max(DT.r, 0.0) - max(h, 0.0)) / e * T + (max(DB.r, 0.0) - max(h, 0.0)) / e * B;
  vec3 gs = (DT.r - h) / e * T + (DB.r - h) / e * B;
  vec3 nLand = normalize(p - gl * AMP * relief);
  vec3 nSea = normalize(p - gs * AMP * 0.9);
  float slope = length(gl) * AMP * relief;

  // мелкая фактура (камень, трещины) + извилистый берег
  float rockiness = sat(smoothstep(0.18, 0.55, slope) + smoothstep(0.5, 0.85, h));
  float dd = detailH(p, px);
  float hc = h + dd * 0.012;
  float blur = textureLod(uData, p, FOG_LOD).r;
  vec4 wx = weatherAt(p);

  vec3 L = uSun;
  float sunUp = dot(p, L);
  float planetLit = smoothstep(-0.03, 0.06, sunUp); // чёткий терминатор
  vec3 sunRad = uSunColor * 3.1 * planetLit;
  vec3 skyAmb = mix(${c3('#20163f')}, ${c3('#4d3f86')}, uDay) * (0.22 + 0.5 * uDay);
  // луна ночью: холодный свет сверху-справа, чтобы материки читались
  vec3 moonDir = normalize(cross(L, vec3(0.0, 1.0, 0.0)) + vec3(0.0, 0.6, 0.0));

  // тени от облаков: смотрим на облако между точкой и солнцем
  float stormHere;
  vec3 sunT = normalize(L - p * sunUp + 1e-4);
  float cs = cloudLow(normalize(p + sunT * 0.02 * sqrt(max(1.0 - sunUp * sunUp, 0.0)) / max(sunUp, 0.2)), 0.0, stormHere);
  float cloudShade = 1.0 - cs * 0.6;

  vec3 col;
  float n2;
  if (hc >= 0.0) {
    // ───── суша ─────
    float v1 = vnoise(p * 55.0), v2 = vnoise(p * 11.0), v3 = vnoise(p * 180.0);
    vec3 N = bump(vWorld, nLand, dd * AMP * (0.035 + 0.06 * rockiness));
    vec3 plains = mix(mix(${c3('#a5221f')}, ${c3('#c9392c')}, v2), ${c3('#6c1620')}, smoothstep(0.45, 0.85, v1) * 0.6);
    // плато: слои породы полосами вдоль высоты
    float strata = smoothstep(0.35, 0.65, fract(h * 26.0 + v1 * 0.35 + dd * 0.15));
    plains = mix(plains, plains * vec3(1.18, 1.05, 0.95), strata * smoothstep(0.15, 0.4, h) * smoothstep(0.12, 0.35, slope) * 0.45);
    vec3 rock = mix(${c3('#33201f')}, ${c3('#5e3a36')}, v1 * 0.7 + mix(0.5, v3, 1.0 - smoothstep(0.1, 0.3, 180.0 * px)) * 0.3);
    // трещины видны только вблизи: издалека тонкие линии превращаются в «мазки кистью»
    float crack = (1.0 - smoothstep(0.0, 0.08, abs(snoise(p * 95.0 + dd * 0.4)))) * (1.0 - smoothstep(0.08, 0.25, 95.0 * px));
    rock *= 1.0 - crack * 0.45;
    plains *= 1.0 - crack * 0.25 * rockiness;
    vec3 meadow = mix(${c3('#7a4a2a')}, ${c3('#8f5c30')}, v2);
    float canopy = vnoise(p * 420.0) * (1.0 - smoothstep(0.12, 0.3, 420.0 * px));
    vec3 forest = mix(${c3('#18311f')}, ${c3('#2c5233')}, v2) * (0.75 + 0.5 * canopy);
    vec3 tundra = mix(${c3('#74636c')}, ${c3('#8d7d83')}, v1);
    vec3 snow = ${c3('#eef1f8')};
    vec3 sand = mix(${c3('#d2b77e')}, ${c3('#e3cf98')}, v1);

    float forestW = smoothstep(0.62, 0.8, moist + v2 * 0.1 + dd * 0.04) * smoothstep(0.12, 0.3, temp) * (1.0 - smoothstep(0.45, 0.62, h)) * (1.0 - smoothstep(0.32, 0.55, slope));
    float meadowW = smoothstep(0.45, 0.62, moist) * (1.0 - forestW) * (1.0 - smoothstep(0.35, 0.5, h)) * 0.6;
    float tundraW = smoothstep(0.32, 0.12, temp);
    float rockW = sat(smoothstep(0.28, 0.6, slope) + smoothstep(0.62, 0.9, h) * 0.8);
    float snowW = smoothstep(0.1, -0.06, temp + dd * 0.06 - wx.y * 0.15) * (1.0 - smoothstep(0.55, 0.95, slope) * 0.7);
    float sandW = (1.0 - smoothstep(0.004, 0.022, hc)) * (1.0 - snowW) * (1.0 - riv);

    vec3 alb = plains;
    alb = mix(alb, meadow, meadowW * 0.8);
    alb = mix(alb, forest, forestW);
    alb = mix(alb, tundra, tundraW * (1.0 - forestW * 0.5));
    alb = mix(alb, rock, rockW);
    alb = mix(alb, sand, sandW);
    alb = mix(alb, snow, snowW);
    float rough = mix(0.88, 0.95, forestW);
    rough = mix(rough, 0.5, snowW);
    // мокро после дождя: темнее и с бликом
    alb *= 1.0 - wx.x * 0.28 * (1.0 - snowW);
    rough = mix(rough, 0.35, wx.x * 0.8);

    // реки и водопады
    float river = smoothstep(0.45, 0.75, riv) * (1.0 - snowW * 0.7);
    vec3 riverCol = mix(${c3('#29b9ae')}, ${c3('#6ad4c6')}, 0.4);
    float fall = river * smoothstep(0.35, 0.7, slope);
    alb = mix(alb, riverCol * 0.55, river);
    rough = mix(rough, 0.12, river);
    N = normalize(mix(N, nLand, river * 0.8));

    // тень гор: короткий марш по карте высот в сторону солнца — мягкая тень на рельефе
    float sh = 1.0;
    float tanE = sunUp / max(sqrt(1.0 - sunUp * sunUp), 0.05);
    float r0 = max(h, 0.0) * AMP;
    for (int i = 1; i <= SHADOW_STEPS; i++) {
      float x = float(i) * 0.006;
      float hq = max(textureLod(uData, normalize(p + sunT * x), float(i) * 0.35).r, 0.0) * AMP;
      sh = min(sh, smoothstep(-0.0015, 0.0012, r0 + x * tanE - hq));
    }
    float ao = sat(0.65 + (h - blur) * 4.0);
    float ndl = max(dot(N, L), 0.0);
    vec3 direct = (alb / PI * ndl + ggx(N, V, L, rough, 0.04) * ndl) * sunRad * sh * cloudShade;
    float moon = max(dot(N, moonDir), 0.0) * (1.0 - planetLit) * (1.0 - uDay);
    vec3 amb = alb * (skyAmb * (0.6 + 0.4 * dot(N, p)) * ao + moon * ${c3('#6a70b0')} * 1.6);
    col = direct + amb;
    col += fall * smoothstep(0.4, 0.8, vnoise(vec3(p.xz * 900.0, p.y * 900.0 + uTime * 6.0))) * sunRad * 0.15;
    // светящиеся леса ночью — едва заметно
    col += forestW * (1.0 - planetLit) * smoothstep(0.7, 0.95, vnoise(p * 140.0)) * ${c3('#2bd9c1')} * 0.02;
    n2 = 1.0;
  } else {
    // ───── вода ─────
    float depth = -hc;
    vec3 wc = mix(${c3('#6ad4c6')}, ${c3('#29b9ae')}, smoothstep(0.0, 0.05, depth));
    wc = mix(wc, ${c3('#087c78')}, smoothstep(0.05, 0.24, depth));
    wc = mix(wc, ${c3('#064e50')}, smoothstep(0.24, 0.65, depth));
    wc *= 0.9 + 0.2 * vnoise(p * 7.0 + vec3(0.0, uTime * 0.004, 0.0)); // течения
    // волны: два слоя ряби бегут в разные стороны, вдали гаснут
    float wfade = 1.0 - smoothstep(0.15, 0.5, 600.0 * px);
    float wv = (snoise(p * 600.0 + vec3(uTime * 0.05, 0.0, uTime * 0.03)) + 0.6 * snoise(p * 1400.0 - vec3(0.0, uTime * 0.07, uTime * 0.04))) * wfade;
    float swell = snoise(p * 90.0 + vec3(uTime * 0.01));
    vec3 N = bump(vWorld, p, (wv * 0.00004 + swell * 0.00006) * (1.0 + wx.w * 2.0));
    // дно у берега видно сквозь воду
    float clear = exp(-depth * 26.0);
    vec3 bed = mix(${c3('#c9ae78')}, ${c3('#8a6a4a')}, vnoise(p * 70.0));
    float bedLit = max(dot(nSea, L), 0.0);
    vec3 seabed = bed / PI * bedLit * sunRad * cloudShade + bed * skyAmb * 0.5;
    float ndl = max(dot(N, L), 0.0);
    float fres = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
    vec3 skyRefl = mix(${c3('#2e2563')}, ${c3('#c07ac8')}, pow(1.0 - max(dot(p, V), 0.0), 2.0)) * (0.25 + 0.75 * uDay);
    float rough = 0.09 + wx.w * 0.2 + wx.x * 0.06;
    vec3 body = wc / PI * (ndl * sunRad * cloudShade * 0.9 + skyAmb * 2.0);
    body = mix(body, seabed, clear * 0.75);
    col = mix(body, skyRefl, fres * 0.8) + ggx(N, V, L, rough, 0.02) * ndl * sunRad * cloudShade;
    // пена у берега и барашки в шторм
    float shore = 1.0 - smoothstep(0.0, 0.014, depth);
    float foamN = mix(0.55, vnoise(p * 380.0 + vec3(uTime * 0.03, 0.0, 0.0)), 1.0 - smoothstep(0.1, 0.3, 380.0 * px));
    float foam = sat(shore * smoothstep(0.45, 0.75, foamN + shore * 0.3) + wx.w * smoothstep(0.78, 0.9, foamN) * 0.6);
    col = mix(col, (vec3(0.9) / PI * (ndl * sunRad + skyAmb * 2.0)), foam * 0.75);
    // морской лёд у берегов холодных земель
    float ice = smoothstep(0.08, -0.06, temp + dd * 0.05) * (1.0 - smoothstep(0.35, 0.7, depth));
    float icecr = (1.0 - smoothstep(0.0, 0.05, abs(snoise(p * 140.0)))) * (1.0 - smoothstep(0.08, 0.25, 140.0 * px));
    vec3 iceAlb = ${c3('#dfe8f2')} * (1.0 - icecr * 0.25);
    col = mix(col, iceAlb / PI * (max(dot(nSea, L), 0.0) * sunRad * cloudShade + skyAmb * 3.0) + ggx(p, V, L, 0.35, 0.03) * sunRad * 0.5, ice);
    float moon = max(dot(p, moonDir), 0.0) * (1.0 - planetLit) * (1.0 - uDay);
    col += wc * moon * ${c3('#6a70b0')} * 0.9;
    n2 = 0.0;
  }

  // туман в долинах (утром гуще) и дымка
  // только настоящие низины (заметно ниже окрестностей) и влажные места; клочьями, а не сплошной вуалью
  float valley = sat((blur - h) * 6.0 - 0.25) * step(0.0, hc) * smoothstep(0.3, 0.7, moist);
  float fogA = valley * uFog * smoothstep(0.35, 0.75, vnoise(p * 40.0 + vec3(uTime * 0.01)));
  vec3 fogCol = ${c3('#e8dcef')} * (sunRad * 0.22 + skyAmb * 1.5);
  col = mix(col, fogCol, sat(fogA) * 0.75);

  // молния подсвечивает землю под грозой
  col += wx.z * ${c3('#cfd6ff')} * 0.4 * (0.3 + 0.7 * n2);
  // тёплая полоса терминатора: закат прямо на планете
  col += exp(-pow((sunUp - 0.03) * 14.0, 2.0)) * ${c3('#ff6f5e')} * 0.04 * (0.4 + uGold);

  // огни поселений на ночной стороне — немного, без «городов»
  float night = 1.0 - smoothstep(-0.12, 0.08, sunUp);
  if (night > 0.0) {
    float lights = 0.0;
    for (int i = 0; i < 24; i++) {
      vec4 s = uSites[i];
      if (s.w <= 0.0) continue;
      float a = dot(p, s.xyz);
      if (a < s.w) continue;
      float k = smoothstep(s.w, mix(s.w, 1.0, 0.7), a);
      vec3 q = p * 2600.0;
      float spot = step(0.86, hash31(floor(q))) * (1.0 - smoothstep(0.15, 0.4, length(fract(q) - 0.5)));
      float far = smoothstep(0.0004, 0.002, px);
      lights += k * mix(spot * 1.6, 0.35, far);
    }
    col += night * lights * ${c3('#ffc36e')} * 0.9;
  }

  // ───── сектора ─────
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
    pat *= 1.0 - 0.45 * b.a * (0.5 + 0.5 * sin(uTime * 3.0));
    vec3 oc = lin(a.rgb);
    float lum = dot(col, vec3(0.3, 0.59, 0.11));
    col = mix(col, oc * (lum * 1.4 + 0.02), owned * pat * 0.38);
    col += oc * owned * pat * night * 0.05;
    // граница: тонкая линия постоянной толщины на экране
    float fw = fwidth(vRim) + 1e-5;
    // линия рисуется с обеих сторон общего ребра, поэтому на каждую сторону — половина толщины:
    // у ничьих секторов вместе ~1 пиксель, у захваченных ~2
    float bw = max(0.003, fw * mix(0.35, 0.9, owned));
    float border = smoothstep(1.0 - bw - fw, 1.0 - bw, vRim);
    vec3 bcol = mix(vec3(0.85), oc * 1.3 + 0.05, owned) * (0.12 + 0.88 * planetLit);
    float balpha = mix(0.32, 0.9, owned);
    float dash = mix(1.0, step(0.5, fract(atan(p.y, p.x) * 40.0 + p.z * 30.0)), b.b);
    col = mix(col, bcol, border * balpha * dash);
    float sel = b.g;
    float pulse = 0.5 + 0.5 * sin(uTime * 4.0);
    col += sel * vec3(0.06 + 0.06 * pulse) * smoothstep(0.2, 1.0, vRim);
    col = mix(col, vec3(1.0), sel * border * 0.9);
  }

  // воздушная перспектива: та же атмосфера, что и у неба, по точному расстоянию до этой точки
  float tHit = distance(cameraPosition, vWorld);
  vec4 sc = scatter(cameraPosition, -V, tHit, true);
  col = col * sc.a + sc.rgb;

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

interface Root {
  a: THREE.Vector3;
  b: THREE.Vector3;
  c: THREE.Vector3;
  cell: number;
}

/** Сетка-шаблон патча: треугольная решётка N×N плюс юбки по краям. */
function patchGeometry(n: number): THREE.InstancedBufferGeometry {
  const grid: number[] = [];
  const skirt: number[] = [];
  const idx = new Map<string, number>();
  const add = (i: number, j: number, s: number) => {
    grid.push(i, j);
    skirt.push(s);
    return grid.length / 2 - 1;
  };
  for (let i = 0; i <= n; i++) for (let j = 0; j <= n - i; j++) idx.set(`${i},${j}`, add(i, j, 0));
  const at = (i: number, j: number) => idx.get(`${i},${j}`)!;
  const index: number[] = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n - i; j++) {
      index.push(at(i, j), at(i + 1, j), at(i, j + 1));
      if (j < n - i - 1) index.push(at(i + 1, j), at(i + 1, j + 1), at(i, j + 1));
    }
  }
  // юбки: край → его копия, опущенная вниз (обе стороны, чтобы было видно откуда угодно)
  const edge = (pts: [number, number][]) => {
    const low = pts.map(([i, j]) => add(i, j, 1));
    for (let k = 0; k < pts.length - 1; k++) {
      const a = at(...pts[k]), b = at(...pts[k + 1]);
      index.push(a, low[k], b, b, low[k], low[k + 1]);
    }
  };
  const e1: [number, number][] = [], e2: [number, number][] = [], e3: [number, number][] = [];
  for (let k = 0; k <= n; k++) {
    e1.push([k, 0]);
    e2.push([n - k, k]);
    e3.push([0, n - k]);
  }
  edge(e1);
  edge(e2);
  edge(e3);
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('aGrid', new THREE.Float32BufferAttribute(grid, 2));
  g.setAttribute('aSkirt', new THREE.Float32BufferAttribute(skirt, 1));
  // three требует position для подсчёта вершин; сами координаты считает шейдер
  g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(skirt.length * 3), 3));
  g.setIndex(index);
  return g;
}

export class Terrain {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  private roots: Root[] = [];
  private geo: THREE.InstancedBufferGeometry;
  private attrs: Record<'iA' | 'iB' | 'iC' | 'iP01' | 'iP2', THREE.InstancedBufferAttribute>;
  private cap: number;
  private n: number;
  private lastKey = '';
  private frustum = new THREE.Frustum();
  private m4 = new THREE.Matrix4();
  private sphere = new THREE.Sphere();
  stats = { patches: 0, triangles: 0, target: 0 };

  constructor(cells: Cell[], private q: Quality, uniforms: Record<string, THREE.IUniform>) {
    this.n = q.patchGrid;
    this.cap = q.maxPatches;
    for (const cell of cells) {
      for (let i = 0; i < cell.corners.length; i++) {
        this.roots.push({ a: cell.corners[i], b: cell.corners[(i + 1) % cell.corners.length], c: cell.center, cell: cell.id });
      }
    }
    this.geo = patchGeometry(this.n);
    const mk = (size: number) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(this.cap * size), size);
      a.setUsage(THREE.DynamicDrawUsage);
      return a;
    };
    this.attrs = { iA: mk(3), iB: mk(3), iC: mk(3), iP01: mk(4), iP2: mk(4) };
    for (const [k, a] of Object.entries(this.attrs)) this.geo.setAttribute(k, a);
    this.geo.instanceCount = 0;
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { ...uniforms, uN: { value: this.n } },
      defines: { MICRO_OCT: q.microOctaves, DETAIL_OCT: q.detailOctaves, SHADOW_STEPS: q.shadowSteps, FOG_LOD: '4.0', ATMO_STEPS: q.atmoSteps },
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(this.geo, this.material);
    this.mesh.frustumCulled = false;
  }

  /** Выбрать листья дерева под текущую камеру. Дёшево; пересчёт — только если камера сдвинулась. */
  update(camera: THREE.PerspectiveCamera, viewH: number, force = false): void {
    const e = camera.position;
    const key = `${e.x.toFixed(4)},${e.y.toFixed(4)},${e.z.toFixed(4)},${camera.quaternion.x.toFixed(4)},${camera.quaternion.y.toFixed(4)},${camera.quaternion.w.toFixed(4)},${viewH},${camera.fov}`;
    if (!force && key === this.lastKey) return;
    this.lastKey = key;
    camera.updateMatrixWorld();
    this.m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.m4);
    const pxPerRad = viewH / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    let target = this.q.targetPx;
    let count = 0;
    // Не влезли в бюджет — огрубляем всю картинку равномерно, пока не влезем. Обрезать список нельзя:
    // выпавшие патчи — это дыры в поверхности. Корней 366, так что предел достижим всегда.
    for (let attempt = 0; attempt < 16; attempt++) {
      count = this.select(e, pxPerRad, target);
      if (count <= this.cap) break;
      target *= 1.3;
    }
    count = Math.min(count, this.cap);
    this.stats = { patches: count, triangles: count * this.geo.index!.count / 3, target };
    this.geo.instanceCount = count;
    for (const a of Object.values(this.attrs)) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, count * a.itemSize);
      a.needsUpdate = true;
    }
  }

  private select(eye: THREE.Vector3, pxPerRad: number, target: number): number {
    const D = eye.length();
    const camDir = eye.clone().divideScalar(D);
    const horizon = Math.acos(Math.min(1, 1 / D)) + Math.acos(1 / (1 + AMP));
    const A = this.attrs;
    let count = 0;
    const n = this.n;
    const maxDepth = this.q.maxDepth;
    const d0 = new THREE.Vector3(), d1 = new THREE.Vector3(), d2 = new THREE.Vector3(), c = new THREE.Vector3();
    const dirOf = (r: Root, a: number, b: number, out: THREE.Vector3) =>
      out.set(0, 0, 0).addScaledVector(r.c, 1 - a - b).addScaledVector(r.a, a).addScaledVector(r.b, b).normalize();

    const visit = (r: Root, p: number[], depth: number, parentPx: number): void => {
      dirOf(r, p[0], p[1], d0);
      dirOf(r, p[2], p[3], d1);
      dirOf(r, p[4], p[5], d2);
      c.copy(d0).add(d1).add(d2).normalize();
      const rad = Math.acos(Math.min(1, Math.min(c.dot(d0), c.dot(d1), c.dot(d2))));
      const angCam = Math.acos(THREE.MathUtils.clamp(c.dot(camDir), -1, 1));
      if (angCam - rad > horizon) return;
      const chord = 2 * Math.sin(rad / 2);
      this.sphere.center.copy(c).multiplyScalar(1 + AMP * 0.5);
      this.sphere.radius = chord + AMP;
      if (!this.frustum.intersectsSphere(this.sphere)) return;
      const edge = Math.max(d0.distanceTo(d1), d1.distanceTo(d2), d2.distanceTo(d0));
      const dist = Math.max(eye.distanceTo(this.sphere.center) - chord - AMP * 0.5, 0.002);
      const px = ((edge / n) / dist) * pxPerRad;
      if (px > target && depth < maxDepth) {
        const m01 = [(p[0] + p[2]) / 2, (p[1] + p[3]) / 2];
        const m12 = [(p[2] + p[4]) / 2, (p[3] + p[5]) / 2];
        const m20 = [(p[4] + p[0]) / 2, (p[5] + p[1]) / 2];
        visit(r, [p[0], p[1], m01[0], m01[1], m20[0], m20[1]], depth + 1, px);
        visit(r, [m01[0], m01[1], p[2], p[3], m12[0], m12[1]], depth + 1, px);
        visit(r, [m20[0], m20[1], m12[0], m12[1], p[4], p[5]], depth + 1, px);
        visit(r, [m01[0], m01[1], m12[0], m12[1], m20[0], m20[1]], depth + 1, px);
        return;
      }
      if (count < this.cap) {
        const morph = depth === 0 ? 0 : THREE.MathUtils.clamp(1 - (parentPx - target) / (target * 0.7), 0, 1);
        const i = count;
        A.iA.setXYZ(i, r.a.x, r.a.y, r.a.z);
        A.iB.setXYZ(i, r.b.x, r.b.y, r.b.z);
        A.iC.setXYZ(i, r.c.x, r.c.y, r.c.z);
        A.iP01.setXYZW(i, p[0], p[1], p[2], p[3]);
        A.iP2.setXYZW(i, p[4], p[5], morph, r.cell);
      }
      count++;
    };
    // корень: (центр, угол A, угол B) = бари (0,0), (1,0), (0,1)
    for (const r of this.roots) visit(r, [0, 0, 1, 0, 0, 1], 0, 0);
    return count;
  }

  dispose(): void {
    this.geo.dispose();
    this.material.dispose();
  }
}
