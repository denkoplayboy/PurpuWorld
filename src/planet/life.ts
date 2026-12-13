// Признаки жизни: леса из отдельных деревьев, камни на склонах, деревушки с огнями, загадочные монолиты,
// птицы и осадки у камеры. Всё — инстансы: одна сетка, тысячи копий за один вызов. Высоту каждой копии
// шейдер берёт из той же карты, что и поверхность, — деревья стоят ровно на земле. Близкие объекты
// «вырастают» по мере приближения (без резкого появления), вдали их нет совсем.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { AMP, BASIS, c3 } from './glsl';
import type { CpuWorld } from './bake';
import { ATMO_FN } from './atmosphere';

const PROP_VERT = /* glsl */ `
attribute vec3 iDir;
attribute vec4 iParam; // размер, поворот, случайное число, 0
attribute vec3 color;
attribute float aEmit;
uniform samplerCube uData;
uniform float uTime;
uniform float uWind;
uniform float uSway;
uniform vec2 uFade; // ближе x — в полный рост, дальше y — исчезает
uniform float uNeedLand;
varying vec3 vColor;
varying vec3 vN;
varying vec3 vWorld;
varying float vEmit;
${BASIS}
void main() {
  vec3 d = normalize(iDir);
  float h = textureLod(uData, d, 0.0).r;
  vec3 base = d * (1.0 + ${AMP.toFixed(4)} * max(h, 0.0) - 0.00015);
  float camD = distance(cameraPosition, base);
  float grow = 1.0 - smoothstep(uFade.x, uFade.y, camD);
  grow *= mix(1.0, smoothstep(0.004, 0.012, h), uNeedLand);
  vec3 T, B;
  basis(d, T, B);
  float c = cos(iParam.y), s = sin(iParam.y);
  vec3 t2 = T * c + B * s, b2 = -T * s + B * c;
  vec3 lp = position * iParam.x * grow;
  float k = lp.y * lp.y / max(iParam.x * iParam.x, 1e-9);
  lp.x += uSway * uWind * k * iParam.x * 0.08 * sin(uTime * 1.7 + iParam.z * 40.0);
  vec3 w = base + t2 * lp.x + d * lp.y + b2 * lp.z;
  vN = normalize(t2 * normal.x + d * normal.y + b2 * normal.z);
  vColor = color * (0.85 + 0.3 * iParam.z);
  vEmit = aEmit;
  vWorld = w;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}
`;
const PROP_FRAG = /* glsl */ `
precision highp float;
uniform vec3 uSun;
uniform vec3 uSunColor;
uniform float uDay;
uniform vec3 uEmitColor;
varying vec3 vColor;
varying vec3 vN;
varying vec3 vWorld;
varying float vEmit;
${ATMO_FN}
void main() {
  vec3 p = normalize(vWorld);
  float sunUp = dot(p, uSun);
  float lit = smoothstep(-0.03, 0.06, sunUp);
  float ndl = max(dot(normalize(vN), uSun), 0.0);
  vec3 amb = mix(${c3('#20163f')}, ${c3('#4d3f86')}, uDay) * (0.22 + 0.5 * uDay);
  vec3 col = vColor * (uSunColor * 3.1 * lit * ndl / 3.14159 + amb * (0.7 + 0.3 * dot(normalize(vN), p)));
  float night = 1.0 - smoothstep(-0.12, 0.08, sunUp);
  col += vEmit * uEmitColor * (0.15 + 1.6 * night);
  // та же дымка, что на земле, — иначе деревья вдали выглядят чёрными вырезками
  vec4 sc = scatter(cameraPosition, normalize(vWorld - cameraPosition), distance(cameraPosition, vWorld), true);
  col = col * sc.a + sc.rgb;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

function paint(g: THREE.BufferGeometry, hex: string, emit = 0): THREE.BufferGeometry {
  const geo = g.index ? g.toNonIndexed() : g;
  const n = geo.getAttribute('position').count;
  const c = new THREE.Color(hex).convertSRGBToLinear();
  geo.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: n }, () => [c.r, c.g, c.b]).flat(), 3));
  geo.setAttribute('aEmit', new THREE.Float32BufferAttribute(new Array(n).fill(emit), 1));
  geo.deleteAttribute('uv');
  return geo;
}
const at = (g: THREE.BufferGeometry, x: number, y: number, z: number) => g.translate(x, y, z);

// Сетки высотой ~1 («вверх» — +Y); размер в мире задаёт инстанс.
const SHAPES = {
  conifer: () =>
    mergeGeometries([
      paint(at(new THREE.CylinderGeometry(0.05, 0.07, 0.3, 5), 0, 0.15, 0), '#3b2a22'),
      paint(at(new THREE.ConeGeometry(0.36, 0.55, 7), 0, 0.5, 0), '#2a4a2c'),
      paint(at(new THREE.ConeGeometry(0.27, 0.45, 7), 0, 0.78, 0), '#335a34'),
    ])!,
  broadleaf: () =>
    mergeGeometries([
      paint(at(new THREE.CylinderGeometry(0.05, 0.08, 0.42, 5), 0, 0.21, 0), '#4a3526'),
      paint(at(new THREE.IcosahedronGeometry(0.34, 0), 0, 0.62, 0), '#3c6038'),
      paint(at(new THREE.IcosahedronGeometry(0.24, 0), 0.16, 0.78, 0.05), '#4a6e3c'),
    ])!,
  rock: () => {
    const g = new THREE.DodecahedronGeometry(0.5, 0);
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) * 0.55 + 0.12);
    return paint(g, '#5a3c33');
  },
  house: () =>
    mergeGeometries([
      paint(at(new THREE.BoxGeometry(0.7, 0.5, 0.6), 0, 0.25, 0), '#c8a98a'),
      paint(at(new THREE.ConeGeometry(0.58, 0.38, 4).rotateY(Math.PI / 4), 0, 0.69, 0), '#6b2a24'),
      paint(at(new THREE.BoxGeometry(0.16, 0.16, 0.02), -0.14, 0.27, 0.31), '#ffd28a', 1),
      paint(at(new THREE.BoxGeometry(0.16, 0.16, 0.02), 0.16, 0.27, 0.31), '#ffd28a', 1),
    ])!,
  monolith: () =>
    mergeGeometries([
      paint(at(new THREE.BoxGeometry(0.22, 1, 0.12), 0, 0.5, 0), '#2a2230'),
      paint(at(new THREE.BoxGeometry(0.04, 0.7, 0.125), 0, 0.5, 0), '#7ef7e8', 1),
      paint(at(new THREE.TorusGeometry(0.24, 0.025, 4, 16), 0, 1.15, 0), '#7ef7e8', 1),
    ])!,
};

class PropLayer {
  readonly mesh: THREE.Mesh;
  private geo: THREE.InstancedBufferGeometry;
  private dir: THREE.InstancedBufferAttribute;
  private param: THREE.InstancedBufferAttribute;
  count = 0;
  constructor(shape: THREE.BufferGeometry, readonly cap: number, uniforms: Record<string, THREE.IUniform>, extra: Record<string, THREE.IUniform>) {
    this.geo = new THREE.InstancedBufferGeometry().copy(shape as unknown as THREE.InstancedBufferGeometry);
    shape.dispose();
    this.dir = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    this.param = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
    this.dir.setUsage(THREE.DynamicDrawUsage);
    this.param.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('iDir', this.dir);
    this.geo.setAttribute('iParam', this.param);
    this.geo.instanceCount = 0;
    const m = new THREE.ShaderMaterial({ vertexShader: PROP_VERT, fragmentShader: PROP_FRAG, uniforms: { ...uniforms, ...extra }, defines: { ATMO_STEPS: 6 } });
    this.mesh = new THREE.Mesh(this.geo, m);
    this.mesh.frustumCulled = false;
  }
  set(list: Float32Array, n: number): void {
    this.count = Math.min(n, this.cap);
    for (let i = 0; i < this.count; i++) {
      this.dir.setXYZ(i, list[i * 7], list[i * 7 + 1], list[i * 7 + 2]);
      this.param.setXYZW(i, list[i * 7 + 3], list[i * 7 + 4], list[i * 7 + 5], 0);
    }
    this.geo.instanceCount = this.count;
    this.dir.needsUpdate = true;
    this.param.needsUpdate = true;
  }
  dispose(): void {
    this.geo.dispose();
    (this.mesh.material as THREE.Material).dispose();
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

const TILE = 0.0075; // угловой размер ячейки разброса, рад
const ROWS = Math.round(Math.PI / TILE);

export interface Site {
  dir: THREE.Vector3;
  size: number;
}

/** Деревья, камни, деревни, монолиты, птицы и осадки. */
export class Life {
  readonly group = new THREE.Group();
  private trees: PropLayer;
  private broad: PropLayer;
  private rocks: PropLayer;
  private houses: PropLayer;
  private monoliths: PropLayer;
  private birds: THREE.InstancedMesh;
  private rain: THREE.Mesh;
  private lastFocus = new THREE.Vector3(0, 0, 0);
  private lastR = 0;
  sites: Site[] = [];
  private flocks: { c: THREE.Vector3; seed: number }[] = [];
  private tmpM = new THREE.Matrix4();

  constructor(private cpu: CpuWorld, uniforms: Record<string, THREE.IUniform>, private budget: number, rainCount: number) {
    const treeCap = Math.round(budget * 0.45);
    const near = (a: number, b: number) => ({ uFade: { value: new THREE.Vector2(a, b) }, uWind: { value: 0.3 } });
    this.trees = new PropLayer(SHAPES.conifer(), treeCap, uniforms, { ...near(0.07, 0.2), uSway: { value: 1 }, uNeedLand: { value: 1 }, uEmitColor: { value: new THREE.Color(0) } });
    this.broad = new PropLayer(SHAPES.broadleaf(), treeCap, uniforms, { ...near(0.07, 0.2), uSway: { value: 1 }, uNeedLand: { value: 1 }, uEmitColor: { value: new THREE.Color(0) } });
    this.rocks = new PropLayer(SHAPES.rock(), Math.round(budget * 0.15), uniforms, { ...near(0.05, 0.14), uSway: { value: 0 }, uNeedLand: { value: 1 }, uEmitColor: { value: new THREE.Color(0) } });
    this.houses = new PropLayer(SHAPES.house(), 400, uniforms, { ...near(0.18, 0.5), uSway: { value: 0 }, uNeedLand: { value: 1 }, uEmitColor: { value: new THREE.Color('#ffb85c').convertSRGBToLinear() } });
    this.monoliths = new PropLayer(SHAPES.monolith(), 12, uniforms, { ...near(0.6, 1.6), uSway: { value: 0 }, uNeedLand: { value: 1 }, uEmitColor: { value: new THREE.Color('#5ff2e0').convertSRGBToLinear() } });
    for (const l of [this.trees, this.broad, this.rocks, this.houses, this.monoliths]) this.group.add(l.mesh);

    const bird = new THREE.BufferGeometry();
    bird.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0.25, -0.2, 0, 0, 0.35, 0, 0, -0.1, 1, 0.25, -0.2, 0, 0, -0.1, 0, 0, 0.35], 3));
    this.birds = new THREE.InstancedMesh(bird, new THREE.MeshBasicMaterial({ color: '#1d1426', side: THREE.DoubleSide }), 48);
    this.birds.count = 0;
    this.birds.frustumCulled = false;
    this.group.add(this.birds);

    this.rain = makePrecip(rainCount, uniforms);
    this.group.add(this.rain);
    this.placeSettlements();
  }

  /** Деревни там, где удобно жить: невысоко, у воды, не холодно; монолиты — на сухих высоких плато. */
  private placeSettlements(): void {
    const N = 5000;
    const golden = Math.PI * (3 - Math.sqrt(5));
    const cand: { d: THREE.Vector3; s: number; m: number }[] = [];
    const v = [0, 0, 0, 0];
    for (let i = 0; i < N; i++) {
      const y = 1 - ((i + 0.5) / N) * 2;
      const r = Math.sqrt(1 - y * y);
      const d = new THREE.Vector3(Math.cos(i * golden) * r, y, Math.sin(i * golden) * r);
      const [h, m, t, riv] = this.cpu.sample(d, v);
      if (h > 0.02 && h < 0.3 && t > 0.3 && t < 0.85 && m > 0.3) cand.push({ d, s: m + riv * 0.8 + (h < 0.08 ? 0.3 : 0) + Math.random() * 0.3, m: 0 });
      if (h > 0.35 && h < 0.85 && m < 0.45 && t > 0.05) cand.push({ d, s: 0, m: h - m + Math.random() * 0.2 });
    }
    const pick = (list: typeof cand, key: 's' | 'm', count: number, sep: number) => {
      const out: THREE.Vector3[] = [];
      for (const c of list.filter((x) => x[key] > 0).sort((a, b) => b[key] - a[key])) {
        if (out.length >= count) break;
        if (out.every((o) => o.angleTo(c.d) > sep)) out.push(c.d);
      }
      return out;
    };
    const villages = pick(cand, 's', 18, 0.26);
    const monos = pick(cand, 'm', 6, 0.6);
    const list = new Float32Array(400 * 7);
    let n = 0;
    const rnd = rng(7);
    this.sites = [];
    for (const c of villages) {
      const size = 0.006 + rnd() * 0.006;
      this.sites.push({ dir: c, size });
      const count = 8 + Math.floor(rnd() * 12);
      const T = new THREE.Vector3().crossVectors(Math.abs(c.y) < 0.99 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0), c).normalize();
      const B = new THREE.Vector3().crossVectors(c, T);
      for (let k = 0; k < count && n < 400; k++) {
        const a = rnd() * Math.PI * 2, rr = Math.sqrt(rnd()) * size;
        const d = c.clone().addScaledVector(T, Math.cos(a) * rr).addScaledVector(B, Math.sin(a) * rr).normalize();
        if (this.cpu.height(d) < 0.006) continue;
        list.set([d.x, d.y, d.z, 0.0009 + rnd() * 0.0006, rnd() * 6.28, rnd()], n * 7);
        n++;
      }
    }
    this.houses.set(list, n);
    const ml = new Float32Array(12 * 7);
    monos.forEach((d, i) => ml.set([d.x, d.y, d.z, 0.006, i * 1.3, 0.5], i * 7));
    this.monoliths.set(ml, monos.length);
    // птицы кружат над лесами недалеко от деревень
    this.flocks = villages.slice(0, 10).map((c, i) => ({ c: c.clone(), seed: i * 1.7 }));
  }

  /**
   * Подгрузка деревьев и камней вокруг точки взгляда (focus — точка на поверхности, alt — высота камеры).
   * Ячейки разброса фиксированы, поэтому при сдвиге ничего не «перепрыгивает».
   */
  update(focus: THREE.Vector3, alt: number, t: number, weather: { type: number; strength: number }, wind: number): void {
    const visible = alt < 0.32;
    for (const l of [this.trees, this.broad, this.rocks]) l.mesh.visible = visible;
    if (visible) {
      const R = THREE.MathUtils.clamp(alt * 1.3 + 0.03, 0.04, 0.2);
      const moved = focus.angleTo(this.lastFocus) > R * 0.25 || Math.abs(R - this.lastR) > this.lastR * 0.3;
      if (moved || !this.lastR) {
        this.lastFocus.copy(focus);
        this.lastR = R;
        this.scatter(focus, R);
      }
    }
    for (const l of [this.trees, this.broad]) (l.mesh.material as THREE.ShaderMaterial).uniforms.uWind.value = wind;
    this.updateBirds(focus, alt, t);
    // осадки у камеры: дождь/гроза или снег, если рядом очаг погоды
    const ru = (this.rain.material as THREE.ShaderMaterial).uniforms;
    const show = alt < 0.2 && weather.strength > 0.08;
    this.rain.visible = show;
    if (show) {
      ru.uFocus.value.copy(focus);
      ru.uFocusR.value = 1 + AMP * Math.max(0, this.cpu.height(focus));
      ru.uIntensity.value = Math.min(1, weather.strength * 1.4);
      ru.uSnow.value = weather.type === 2 ? 1 : 0;
      ru.uBox.value = THREE.MathUtils.clamp(alt * 0.9, 0.006, 0.06);
      ru.uWind.value = wind;
    }
  }

  private scatter(focus: THREE.Vector3, R: number): void {
    const conif = new Float32Array(this.trees.cap * 7);
    const broad = new Float32Array(this.broad.cap * 7);
    const rocks = new Float32Array(this.rocks.cap * 7);
    let nc = 0, nb = 0, nr = 0;
    const lat0 = Math.asin(THREE.MathUtils.clamp(focus.y, -1, 1));
    const lon0 = Math.atan2(focus.x, focus.z);
    const r0 = Math.max(0, Math.floor((lat0 - R + Math.PI / 2) / TILE));
    const r1 = Math.min(ROWS - 1, Math.floor((lat0 + R + Math.PI / 2) / TILE));
    const v = [0, 0, 0, 0], v2 = [0, 0, 0, 0], v3 = [0, 0, 0, 0];
    const d = new THREE.Vector3(), dt = new THREE.Vector3(), db = new THREE.Vector3();
    const cosR = Math.cos(R);
    // плотность кандидатов растёт, когда камера близко (R маленький), — бюджет держится постоянным
    const per = THREE.MathUtils.clamp(Math.round((this.budget * 0.9) / ((Math.PI * R * R) / (TILE * TILE)) / 0.35), 1, 14);
    for (let row = r0; row <= r1; row++) {
      const lat = (row + 0.5) * TILE - Math.PI / 2;
      const cols = Math.max(1, Math.round((2 * Math.PI * Math.cos(lat)) / TILE));
      const dl = Math.min(Math.PI, R / Math.max(Math.cos(lat), 0.02) + TILE);
      const c0 = Math.floor(((lon0 - dl + Math.PI) / (2 * Math.PI)) * cols);
      const c1 = Math.floor(((lon0 + dl + Math.PI) / (2 * Math.PI)) * cols);
      for (let cc = c0; cc <= c1; cc++) {
        const col = ((cc % cols) + cols) % cols;
        const rnd = rng(row * 92821 + col * 68917 + 12345);
        for (let k = 0; k < per; k++) {
          const la = lat + (rnd() - 0.5) * TILE;
          const lo = ((col + rnd()) / cols) * 2 * Math.PI - Math.PI;
          d.set(Math.cos(la) * Math.sin(lo), Math.sin(la), Math.cos(la) * Math.cos(lo));
          const roll = rnd(), size = rnd(), rot = rnd() * 6.283, seed = rnd();
          if (d.dot(focus) < cosR) continue;
          const [h, m, t, riv] = this.cpu.sample(d, v);
          if (h < 0.008 || riv > 0.4) continue;
          // уклон по соседним точкам
          dt.set(-d.z, 0, d.x).normalize();
          db.crossVectors(d, dt);
          const hT = this.cpu.sample(dt.multiplyScalar(0.004).add(d).normalize(), v2)[0];
          const hB = this.cpu.sample(db.multiplyScalar(0.004).add(d).normalize(), v3)[0];
          const slope = (Math.hypot(hT - h, hB - h) / 0.004) * AMP * 1.7;
          const forest = THREE.MathUtils.smoothstep(m, 0.5, 0.68) * THREE.MathUtils.smoothstep(t, 0.12, 0.3) * (1 - THREE.MathUtils.smoothstep(h, 0.45, 0.62)) * (1 - THREE.MathUtils.smoothstep(slope, 0.32, 0.55));
          const meadow = THREE.MathUtils.smoothstep(m, 0.36, 0.52) * 0.07;
          const rocky = Math.max(THREE.MathUtils.smoothstep(slope, 0.25, 0.6), THREE.MathUtils.smoothstep(h, 0.55, 0.85)) * 0.3;
          if (roll < forest * 0.92 + meadow) {
            const cold = t < 0.42;
            const sz = (0.0016 + size * 0.0014) * (cold ? 1.1 : 1);
            if (cold && nc < this.trees.cap) conif.set([d.x, d.y, d.z, sz, rot, seed], nc++ * 7);
            else if (!cold && nb < this.broad.cap) broad.set([d.x, d.y, d.z, sz, rot, seed], nb++ * 7);
          } else if (roll > 1 - rocky && nr < this.rocks.cap) {
            rocks.set([d.x, d.y, d.z, 0.0006 + size * size * 0.0018, rot, seed], nr++ * 7);
          }
        }
      }
    }
    this.trees.set(conif, nc);
    this.broad.set(broad, nb);
    this.rocks.set(rocks, nr);
  }

  private updateBirds(focus: THREE.Vector3, alt: number, t: number): void {
    if (alt > 0.14) {
      this.birds.count = 0;
      return;
    }
    let n = 0;
    const s = THREE.MathUtils.clamp(alt * 0.012, 0.00035, 0.0011);
    for (const f of this.flocks) {
      if (f.c.angleTo(focus) > 0.25) continue;
      const T = new THREE.Vector3().crossVectors(Math.abs(f.c.y) < 0.99 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0), f.c).normalize();
      const B = new THREE.Vector3().crossVectors(f.c, T);
      const base = 1 + AMP * Math.max(0, this.cpu.height(f.c)) + 0.004;
      for (let k = 0; k < 12 && n < 48; k++) {
        const a = t * 0.25 + k * 0.5 + f.seed;
        const rr = 0.004 + 0.002 * Math.sin(k * 2.1 + t * 0.3);
        const p = f.c.clone().multiplyScalar(base + 0.0012 * Math.sin(t + k)).addScaledVector(T, Math.cos(a) * rr).addScaledVector(B, Math.sin(a) * rr);
        const fwd = T.clone().multiplyScalar(-Math.sin(a)).addScaledVector(B, Math.cos(a));
        const flap = Math.sin(t * 9 + k * 1.3) * 0.5;
        this.tmpM.lookAt(new THREE.Vector3(), fwd, f.c);
        this.tmpM.scale(new THREE.Vector3(s, s * (1 + flap), s));
        this.tmpM.setPosition(p);
        this.birds.setMatrixAt(n++, this.tmpM);
      }
    }
    this.birds.count = n;
    this.birds.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    for (const l of [this.trees, this.broad, this.rocks, this.houses, this.monoliths]) l.dispose();
    this.birds.dispose();
    this.rain.geometry.dispose();
    (this.rain.material as THREE.Material).dispose();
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

