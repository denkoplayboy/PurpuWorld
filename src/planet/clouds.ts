// Облака и погода. Нижний слой — кучевые: несколько тонких оболочек-срезов, верх уже основания, поэтому
// у облаков есть толщина и купола (видно на косом взгляде и у края диска). Свет — с самозатенением в
// сторону солнца: светлые верхушки, лиловые основания. Верхний слой — перистые полосы, плывут быстрее и в
// другую сторону. Очаги погоды (дождь, гроза с молниями, снегопад) живут в разных местах, дрейфуют вместе
// с облаками, рождаются и затухают — погода никогда не на всей планете сразу.
import * as THREE from 'three';
import { NOISE, COLOR, CLOUD_FN, c3 } from './glsl';
import type { Quality } from './quality';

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
uniform float uGold;
uniform float uTime;
uniform float uSlice;
uniform float uKind;
uniform mat3 uCirrusRot;
varying vec3 vWorld;
${NOISE}
${COLOR}
${CLOUD_FN}
void main() {
  vec3 p = normalize(vWorld);
  vec3 V = normalize(cameraPosition - vWorld);
  float mu = dot(p, uSun);
  float planetLit = smoothstep(-0.1, 0.12, mu);
  vec3 sunT = normalize(uSun - p * mu + 1e-4);
  vec3 amb = mix(${c3('#241a48')}, ${c3('#7a5a9e')}, uDay) * (0.2 + 0.4 * uDay);
  float camFade = smoothstep(0.004, 0.05, distance(cameraPosition, vWorld)); // камера пролетает сквозь облако
  vec3 col;
  float alpha;
  if (uKind < 0.5) {
    float storm;
    float d = cloudLow(p, uSlice, true, storm);
    if (d < 0.004) discard;
    float st;
    float ds = cloudLow(normalize(p + sunT * 0.014), uSlice + 0.6, false, st);
    float lightT = exp(-ds * 1.8) * (0.55 + 0.45 * uSlice);
    vec3 alb = mix(${c3('#ffffff')}, ${c3('#ffd2e4')}, 0.45);
    alb = mix(alb, ${c3('#6d6684')}, storm * 0.75);
    vec3 lit = uSunColor * 1.9 * planetLit * mix(0.22, 1.0, lightT) * (0.35 + 0.65 * sqrt(max(mu, 0.0)));
    // серебристая кромка против солнца
    float silver = pow(max(dot(-V, uSun), 0.0), 8.0) * (1.0 - d) * 1.5;
    col = alb * (lit * (1.0 + silver) + amb);
#ifdef WEATHER
    vec4 wx = weatherAt(p);
    col += ${c3('#dfe3ff')} * wx.z * 4.0 * d * (0.6 + 0.4 * vnoise(p * 300.0 + uTime));
#endif
    alpha = d * mix(0.5, 0.9, uSlice) * mix(1.0, 1.2, storm);
  } else {
    float c = texture(uCloud, uCirrusRot * p).b;
    float d = smoothstep(0.56, 0.8, c) * smoothstep(0.1, 0.4, texture(uCloud, uCirrusRot * p).a + 0.15);
    if (d < 0.004) discard;
    vec3 alb = ${c3('#fff2f8')};
    col = alb * (uSunColor * 1.7 * planetLit * (0.4 + 0.6 * sqrt(max(mu, 0.0))) + amb);
    alpha = d * 0.3;
  }
  // тонкая оболочка, увиденная по касательной, давала бы резкую линию на горизонте — там она гаснет
  float graze = smoothstep(0.02, 0.18, abs(dot(V, p)));
  gl_FragColor = vec4(col, clamp(alpha * camFade * graze, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/** Общие униформы облаков: их же читает поверхность (тени и влажность). */
export function cloudUniforms(): Record<string, THREE.IUniform> {
  return {
    uCloud: { value: null },
    uCloudRotA: { value: new THREE.Matrix3() },
    uCloudRotB: { value: new THREE.Matrix3() },
    uCloudMix: { value: 0.5 },
    uCloudCover: { value: 0.4 },
    uCirrusRot: { value: new THREE.Matrix3() },
    uStorm: { value: Array.from({ length: 6 }, () => new THREE.Vector4(0, 1, 0, 2)) },
    uStormInfo: { value: Array.from({ length: 6 }, () => new THREE.Vector4()) },
  };
}

export const LOW_R = 1.014;
export const LOW_STEP = 0.0045;
export const HIGH_R = 1.04;

/** Слои облаков по пресету: «Высокий» — срезы с рваной кромкой, перистые, погода; «Низкий» — один гладкий срез. */
export function makeCloudLayers(uniforms: Record<string, THREE.IUniform>, q: Quality): THREE.Group {
  const g = new THREE.Group();
  const defines: Record<string, number> = q.animated ? { WEATHER: 1, CLOUD_ERODE: 1 } : {};
  const segments = q.animated ? 128 : 80;
  const add = (r: number, slice: number, kind: number, order: number) => {
    const m = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { ...uniforms, uSlice: { value: slice }, uKind: { value: kind } },
      defines,
      transparent: true,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(r, segments, Math.round(segments * 0.6)), m);
    mesh.renderOrder = order;
    // у самой поверхности камера бывает ниже слоя: тогда он виден изнутри, снизу
    mesh.onBeforeRender = (_r, _s, cam) => {
      const side = cam.position.length() < r ? THREE.BackSide : THREE.FrontSide;
      if (m.side !== side) m.side = side;
    };
    g.add(mesh);
  };
  const slices = q.cloudSlices;
  for (let i = 0; i < slices; i++) add(LOW_R + i * LOW_STEP, slices === 1 ? 0.5 : i / (slices - 1), 0, 10 + i);
  if (q.cirrus) add(HIGH_R, 0, 1, 18);
  return g;
}

type StormType = 0 | 1 | 2;
interface Storm {
  dir: THREE.Vector3; // в системе облаков: дрейфует вместе с ними
  cosR: number;
  type: StormType;
  born: number;
  life: number;
  flash: number;
  nextFlash: number;
}

const rand = (a: number, b: number) => a + Math.random() * (b - a);

/**
 * Погода: облачные слои вращаются вокруг своих наклонённых осей с разной скоростью, очаги погоды
 * живут 2–4 минуты и рождаются заново в другом месте. Снег — только в холодных широтах.
 * Без очагов (вид «Низкий») облака просто плывут — это пара матриц в кадр.
 */
export class Weather {
  private storms: Storm[] = [];
  private axisA = new THREE.Vector3(0.15, 1, 0.1).normalize();
  private axisB = new THREE.Vector3(-0.2, 1, 0.25).normalize();
  private axisC = new THREE.Vector3(0.05, 1, -0.3).normalize();
  private qA = new THREE.Quaternion();
  private qB = new THREE.Quaternion();
  private qC = new THREE.Quaternion();
  private m4 = new THREE.Matrix4();
  private inv = new THREE.Quaternion();
  private w = new THREE.Vector3();
  private here = { type: 0 as StormType, strength: 0 };
  /** Сила ветра 0..1 для деревьев и осадков рядом с камерой. */
  wind = 0.3;

  constructor(private u: Record<string, THREE.IUniform>, storms: boolean) {
    if (storms) for (let i = 0; i < 6; i++) this.storms.push(this.spawn(i, -rand(0, 200)));
  }

  private spawn(i: number, now: number): Storm {
    const type: StormType = i < 2 ? 1 : i < 4 ? 0 : 2;
    const dir = new THREE.Vector3().randomDirection();
    if (type === 2) dir.y = Math.sign(dir.y || 1) * rand(0.62, 0.92);
    else dir.y *= 0.7;
    dir.normalize();
    const r = type === 1 ? rand(0.13, 0.2) : rand(0.16, 0.28);
    return { dir, cosR: Math.cos(r), type, born: now, life: rand(130, 260), flash: 0, nextFlash: now + rand(1, 4) };
  }

  /** Ось вращения слоя → матрица «мир → система облаков». */
  private rot(q: THREE.Quaternion, axis: THREE.Vector3, angle: number, target: THREE.Matrix3): void {
    q.setFromAxisAngle(axis, angle);
    target.setFromMatrix4(this.m4.makeRotationFromQuaternion(q));
  }

  update(t: number, dt: number): void {
    const u = this.u;
    this.rot(this.qA, this.axisA, t * 0.0045, u.uCloudRotA.value);
    this.rot(this.qB, this.axisB, -t * 0.0032 + 1.7, u.uCloudRotB.value);
    this.rot(this.qC, this.axisC, t * 0.009 + 0.6, u.uCirrusRot.value);
    u.uCloudMix.value = 0.5 + 0.5 * Math.sin(t * 0.012);
    const inv = this.inv.copy(this.qA).invert(); // система облаков → мир
    let windSum = 0;
    this.storms.forEach((s, i) => {
      let age = t - s.born;
      if (age > s.life) {
        this.storms[i] = s = this.spawn(i, t);
        age = 0;
      }
      const k = Math.sin(Math.PI * THREE.MathUtils.clamp(age / s.life, 0, 1));
      const strength = THREE.MathUtils.smoothstep(k, 0, 0.6);
      if (s.type === 1 && strength > 0.45 && t > s.nextFlash) {
        s.flash = 1;
        s.nextFlash = t + rand(0.4, 3.5) / strength;
      }
      s.flash *= Math.exp(-dt * 9);
      const flick = s.flash > 0.05 ? s.flash * (0.6 + 0.4 * Math.sin(t * 90)) : 0;
      const w = this.w.copy(s.dir).applyQuaternion(inv);
      (u.uStorm.value[i] as THREE.Vector4).set(w.x, w.y, w.z, s.cosR);
      (u.uStormInfo.value[i] as THREE.Vector4).set(s.type, strength, flick, 0);
      windSum += strength * (s.type === 1 ? 1 : 0.5);
    });
    this.wind = 0.25 + Math.min(0.75, windSum * 0.25);
  }

  /** Осадки в точке (мир): тип и сила — для частиц рядом с камерой. */
  at(dir: THREE.Vector3): { type: StormType; strength: number } {
    const best = this.here;
    best.type = 0;
    best.strength = 0;
    for (let i = 0; i < this.storms.length; i++) {
      const s = this.u.uStorm.value[i] as THREE.Vector4;
      const info = this.u.uStormInfo.value[i] as THREE.Vector4;
      const d = dir.x * s.x + dir.y * s.y + dir.z * s.z;
      const k = THREE.MathUtils.smoothstep(d, s.w, s.w + (1 - s.w) * 0.55) * info.y;
      if (k > best.strength) (best.type = info.x as StormType), (best.strength = k);
    }
    return best;
  }
}
