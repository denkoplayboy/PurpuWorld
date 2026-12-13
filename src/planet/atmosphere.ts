// Атмосфера: однократное рассеяние (Рэлей + Ми) вдоль луча через оболочку. Состав газа выдуманный: он рассеивает
// красный и синий сильнее зелёного — отсюда розово-малиновый ореол по краю и лёгкая дымка над поверхностью.
// Одна и та же функция работает в двух местах:
//  • в шейдере поверхности — по точному расстоянию до фрагмента (воздушная перспектива, горизонт у земли);
//  • в оболочке-небе — только там, где за лучом нет поверхности (тест глубины), т. е. ореол вокруг диска и
//    небо над горизонтом. Поэтому дымка не зависит от того, совпала ли «сфера R=1» с горами.
import * as THREE from 'three';
import { c3 } from './glsl';

export const ATMO_R = 1.075;

/** GLSL: scatter(o, d, tEnd, ground) → rgb — добавить, a — доля пропущенного света. Нужны uSun, uSunColor, uDay, ATMO_STEPS. */
export const ATMO_FN = /* glsl */ `
#define RA ${ATMO_R.toFixed(3)}
#define HR 0.017
#define HM 0.006
const vec3 BR = vec3(4.4, 1.0, 4.2);
const float BM = 1.4;
vec2 raySphere(vec3 o, vec3 d, float r) {
  float b = dot(o, d), c = dot(o, o) - r * r, h = b * b - c;
  if (h < 0.0) return vec2(1e9, -1e9);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}
// tEnd — где луч упёрся в поверхность (или 1e9 для неба). ground — луч кончается на поверхности.
vec4 scatter(vec3 o, vec3 d, float tEnd, bool ground) {
  vec2 at = raySphere(o, d, RA);
  float t0 = max(at.x, 0.0), t1 = min(at.y, tEnd);
  if (t1 <= t0) return vec4(0.0, 0.0, 0.0, 1.0);
  float dt = (t1 - t0) / float(ATMO_STEPS);
  vec3 sumR = vec3(0.0), sumM = vec3(0.0);
  float odR = 0.0, odM = 0.0, glow = 0.0;
  for (int i = 0; i < ATMO_STEPS; i++) {
    vec3 x = o + d * (t0 + dt * (float(i) + 0.5));
    float r = length(x);
    float hs = max(r - 1.0, 0.0);
    float dr = exp(-hs / HR) * dt, dm = exp(-hs / HM) * dt;
    odR += dr;
    odM += dm;
    float mu = dot(x / r, uSun);
    // путь света до точки: приближение Чепмена + тень самой планеты
    float slant = 1.0 / (max(mu, 0.0) * 0.9 + 0.1 + 0.25 * sqrt(hs));
    float lR = HR * exp(-hs / HR) * slant, lM = HM * exp(-hs / HM) * slant;
    float sh = smoothstep(-0.07, 0.03, mu + sqrt(2.0 * hs) * 0.9);
    vec3 att = exp(-(BR * (odR + lR) + BM * 1.1 * (odM + lM))) * sh;
    sumR += att * dr;
    sumM += att * dm;
    glow += dr * (1.0 - sh * 0.7);
  }
  float ct = dot(d, uSun);
  float phR = 0.0597 * (1.0 + ct * ct);
  float g = 0.76;
  float phM = 0.0796 * (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * ct, 1.5);
  vec3 col = uSunColor * 9.0 * (sumR * BR * phR + sumM * BM * phM);
  // над диском — лёгкая воздушная перспектива; на касательных лучах (край диска, горизонт) — полный ореол
  float limb = ground ? smoothstep(0.0, 0.85, 1.0 - abs(dot(d, normalize(o + d * t1)))) : 1.0;
  col *= mix(0.45, 1.0, limb);
  // свечение верхних слоёв: ореол виден и на ночной стороне, но только по краю, а не вуалью на весь диск
  col += ${c3('#ff3d9e')} * glow * 2.4 * (0.35 + 0.65 * (1.0 - uDay)) * (ground ? limb * limb * limb : 1.0);
  vec3 trans = exp(-(BR * odR + BM * 1.1 * odM));
  return vec4(col, ground ? dot(trans, vec3(0.3333)) : 1.0); // над космосом звёзды не гасим
}
`;

const VERT = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const FRAG = /* glsl */ `
precision highp float;
uniform vec3 uSun;
uniform vec3 uSunColor;
uniform float uDay;
varying vec3 vWorld;
${ATMO_FN}
void main() {
  vec3 o = cameraPosition;
  vec3 d = normalize(vWorld - o);
  vec4 s = scatter(o, d, 1e9, false);
  if (s.r + s.g + s.b < 1e-5) discard;
  gl_FragColor = vec4(s.rgb, 0.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** Небо-оболочка: рисуется после поверхности с тестом глубины — только вокруг диска и над горизонтом. */
export function makeAtmosphere(uniforms: Record<string, THREE.IUniform>, steps: number): THREE.Mesh {
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms,
    defines: { ATMO_STEPS: steps },
    side: THREE.BackSide,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(ATMO_R, 96, 64), mat);
  mesh.renderOrder = 20;
  mesh.frustumCulled = false;
  return mesh;
}
