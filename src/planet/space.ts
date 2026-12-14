// Космос: далёкие туманности (запечённая кубическая карта), звёзды разной яркости и цвета с лёгким мерцанием
// и редкая пыль поближе — она чуть смещается при вращении и даёт глубину. Изредка по небу пролетает комета.
// В виде «Низкий» звёзды не мерцают, пыли и комет нет.
import * as THREE from 'three';

const SKY_VERT = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0);
  gl_Position = p.xyww; // всегда на дальней плоскости
}
`;
const SKY_FRAG = /* glsl */ `
precision highp float;
uniform samplerCube uSky;
uniform float uReady;
varying vec3 vDir;
void main() {
  vec3 c = texture(uSky, normalize(vDir)).rgb * uReady;
  gl_FragColor = vec4(c * c * 0.9 + vec3(0.004, 0.003, 0.012), 1.0);
  #include <colorspace_fragment>
}
`;

const STAR_VERT = /* glsl */ `
attribute float aSize;
attribute float aPhase;
attribute vec3 aColor;
uniform float uTime;
uniform float uPx;
varying vec3 vColor;
varying float vA;
void main() {
  vec4 p = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0);
  gl_Position = p.xyww;
#ifdef TWINKLE
  vColor = aColor * (0.82 + 0.18 * sin(uTime * (0.6 + aPhase * 1.7) + aPhase * 40.0));
#else
  vColor = aColor * 0.9;
#endif
  vA = 1.0;
  gl_PointSize = aSize * uPx;
}
`;
const STAR_FRAG = /* glsl */ `
precision highp float;
varying vec3 vColor;
varying float vA;
void main() {
  vec2 q = gl_PointCoord - 0.5;
  float r = length(q) * 2.0;
  float core = exp(-r * r * 9.0) + 0.25 * exp(-r * 3.5);
  gl_FragColor = vec4(vColor * core, 1.0);
  #include <colorspace_fragment>
}
`;

// Хвост кометы: лента из отрезков вдоль дуги большого круга, яркая у ядра и тающая к концу.
const TAIL_VERT = /* glsl */ `
attribute float aT;
attribute float aSide;
varying float vT;
varying float vSide;
void main() {
  vT = aT;
  vSide = aSide;
  vec4 p = projectionMatrix * mat4(mat3(viewMatrix)) * vec4(position, 1.0);
  gl_Position = p.xyww;
}
`;
const TAIL_FRAG = /* glsl */ `
precision highp float;
varying float vT;
varying float vSide;
void main() {
  float e = 1.0 - vSide * vSide;
  float a = pow(1.0 - vT, 1.8) * e * e; // мягкие края, хвост тает к концу
  vec3 c = mix(vec3(0.9, 0.96, 1.0), vec3(0.95, 0.7, 1.0), vT) * 1.25;
  gl_FragColor = vec4(c * a, 1.0);
  #include <colorspace_fragment>
}
`;

const SEG = 28;
const rand = (a: number, b: number) => a + Math.random() * (b - a);

/**
 * Комета: раз в минуту-другую пролетает в верхней части экрана. Путь выбирается от того, куда смотрит камера,
 * а дальше комета держится за небо (крутишь планету — она остаётся на своём месте среди звёзд, за планетой
 * её не видно). Хвост вытягивается при появлении и уходит, сжимаясь к ядру. 58 вершин на CPU за кадр — копейки.
 */
class Comet {
  readonly group = new THREE.Group();
  private tail: THREE.Mesh;
  private head: THREE.Points;
  private pos = new Float32Array((SEG + 1) * 2 * 3);
  private next = rand(15, 40);
  private start = -1;
  private dur = 3;
  private a = new THREE.Vector3();
  private axis = new THREE.Vector3();
  private span = 0;
  private len = 0;
  private width = 0;
  private v = new THREE.Vector3();

  constructor(starMaterial: () => THREE.ShaderMaterial) {
    const t = new Float32Array((SEG + 1) * 2);
    const side = new Float32Array((SEG + 1) * 2);
    const index: number[] = [];
    for (let i = 0; i <= SEG; i++) {
      t.set([i / SEG, i / SEG], i * 2);
      side.set([-1, 1], i * 2);
      if (i < SEG) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aT', new THREE.BufferAttribute(t, 1));
    g.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
    g.setIndex(index);
    this.tail = new THREE.Mesh(
      g,
      new THREE.ShaderMaterial({
        vertexShader: TAIL_VERT,
        fragmentShader: TAIL_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      }),
    );
    const hg = new THREE.BufferGeometry();
    hg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3).setUsage(THREE.DynamicDrawUsage));
    hg.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array([9]), 1).setUsage(THREE.DynamicDrawUsage));
    hg.setAttribute('aPhase', new THREE.BufferAttribute(new Float32Array([0]), 1));
    hg.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array([1.4, 1.5, 1.7]), 3));
    this.head = new THREE.Points(hg, starMaterial());
    for (const o of [this.tail, this.head]) {
      o.frustumCulled = false;
      o.renderOrder = -8;
    }
    this.group.add(this.tail, this.head);
    this.group.visible = false;
  }

  /** Ядро — та же звезда, что и остальные: его размер и мерцание обновляет Space вместе со звёздами. */
  get headPoints(): THREE.Points {
    return this.head;
  }

  /** Следующий кадр запустит комету (отладка). */
  launch(): void {
    if (this.start < 0) this.next = 0;
  }

  /**
   * Путь — там, где видно небо: из нескольких случайных берём тот, что дольше всех идёт мимо диска планеты
   * и не прячется под верхней панелью и нижними вкладками. Если неба почти нет (камера у самой земли), ждём.
   */
  private spawn(t: number, cam: THREE.PerspectiveCamera): boolean {
    const tanH = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
    const asp = cam.aspect;
    const c = this.v.set(0, 0, 0).project(cam);
    const disc = (Math.tan(Math.asin(Math.min(1, 1 / cam.position.length()))) / tanH) * 1.1;
    // экран в координатах, где x и y в одном масштабе (y от −1 до 1)
    const free = (x: number, y: number) => Math.abs(x) < asp * 0.98 && y < 0.82 && y > -0.75 && Math.hypot(x - c.x * asp, y - c.y) > disc;
    let best = 0;
    let path: number[] = [];
    for (let i = 0; i < 12; i++) {
      const x0 = rand(-asp, asp);
      const y0 = rand(-0.75, 0.82);
      // летит сверху вниз наискосок, к середине экрана по горизонтали
      const ang = rand(0.15, 0.45) * Math.PI;
      const len = rand(0.7, 1.2);
      const x1 = x0 + Math.cos(ang) * len * (x0 > 0 ? -1 : 1);
      const y1 = y0 - Math.sin(ang) * len;
      let ok = 0;
      for (let k = 0; k <= 8; k++) if (free(x0 + ((x1 - x0) * k) / 8, y0 + ((y1 - y0) * k) / 8)) ok++;
      if (ok > best) {
        best = ok;
        path = [x0, y0, x1, y1];
      }
    }
    if (best < 5) return false;
    const dir = (x: number, y: number) => new THREE.Vector3(x * tanH, y * tanH, -1).normalize().applyQuaternion(cam.quaternion);
    this.a.copy(dir(path[0], path[1]));
    const b = dir(path[2], path[3]);
    this.axis.crossVectors(this.a, b).normalize();
    this.span = this.a.angleTo(b);
    this.len = this.span * rand(0.4, 0.6);
    this.width = rand(0.008, 0.012);
    this.dur = rand(2.6, 3.6);
    this.start = t;
    this.group.visible = true;
    return true;
  }

  update(t: number, cam: THREE.PerspectiveCamera): void {
    if (this.start < 0) {
      if (t >= this.next && !this.spawn(t, cam)) this.next = t + 8; // неба не видно — попробуем чуть позже
      return;
    }
    const k = (t - this.start) / this.dur;
    if (k >= 1) {
      this.start = -1;
      this.group.visible = false;
      this.next = t + rand(45, 110);
      return;
    }
    // хвост вытягивается за первую пятую пути и сжимается к ядру в последнюю треть
    const grow = Math.min(1, k / 0.2) * Math.min(1, (1 - k) / 0.3);
    const head = this.span * k;
    const len = this.len * grow;
    for (let i = 0; i <= SEG; i++) {
      const f = i / SEG;
      this.v.copy(this.a).applyAxisAngle(this.axis, head - f * len);
      const w = this.width * grow * (0.3 + 1.2 * f); // хвост к концу расходится веером
      for (let s = 0; s < 2; s++) {
        const o = (i * 2 + s) * 3;
        const sign = s ? 1 : -1;
        this.pos[o] = (this.v.x + this.axis.x * w * sign) * 9;
        this.pos[o + 1] = (this.v.y + this.axis.y * w * sign) * 9;
        this.pos[o + 2] = (this.v.z + this.axis.z * w * sign) * 9;
      }
    }
    this.tail.geometry.attributes.position.needsUpdate = true;
    const hp = this.head.geometry.attributes.position as THREE.BufferAttribute;
    this.v.copy(this.a).applyAxisAngle(this.axis, head);
    hp.setXYZ(0, this.v.x * 9, this.v.y * 9, this.v.z * 9);
    hp.needsUpdate = true;
    const hs = this.head.geometry.attributes.aSize as THREE.BufferAttribute;
    hs.setX(0, 4 + 9 * grow);
    hs.needsUpdate = true;
  }

  dispose(): void {
    for (const o of [this.tail, this.head]) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  }
}

export class Space {
  readonly group = new THREE.Group();
  private sky: THREE.Mesh;
  private points: THREE.Points[];
  private comet: Comet | null = null;

  constructor(skyTex: THREE.Texture, starCount: number, private animated: boolean) {
    this.sky = new THREE.Mesh(
      new THREE.SphereGeometry(10, 32, 20),
      new THREE.ShaderMaterial({ vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, uniforms: { uSky: { value: skyTex }, uReady: { value: 0 } }, side: THREE.BackSide, depthWrite: false }),
    );
    this.sky.renderOrder = -10;
    this.sky.frustumCulled = false;
    this.points = [this.makeStars(starCount, false)];
    if (animated) this.points.push(this.makeStars(Math.round(starCount * 0.12), true));
    this.group.add(this.sky, ...this.points);
    if (animated) {
      this.comet = new Comet(() => this.starMaterial());
      this.points.push(this.comet.headPoints);
      this.group.add(this.comet.group);
    }
  }

  set ready(v: number) {
    (this.sky.material as THREE.ShaderMaterial).uniforms.uReady.value = v;
  }

  private makeStars(n: number, dust: boolean): THREE.Points {
    const pos = new Float32Array(n * 3);
    const size = new Float32Array(n);
    const phase = new Float32Array(n);
    const col = new Float32Array(n * 3);
    const tints = ['#ffffff', '#cfd9ff', '#ffe6d0', '#e7d6ff', '#ffd2e6', '#bfeaff'].map((h) => new THREE.Color(h));
    const band = new THREE.Vector3(0.3, 0.85, -0.4).normalize();
    for (let i = 0; i < n; i++) {
      let v = new THREE.Vector3().randomDirection();
      // половина звёзд гуще у полосы «млечного пути»
      if (!dust && i % 2 === 0) v = v.addScaledVector(band, -v.dot(band) * 0.85).normalize();
      pos.set([v.x * 9, v.y * 9, v.z * 9], i * 3);
      // яркость по степенному закону: много тусклых, мало ярких
      const m = Math.pow(Math.random(), dust ? 1 : 5);
      size[i] = dust ? 1.2 + Math.random() * 1.2 : 1.1 + m * 4.2;
      phase[i] = Math.random();
      const c = tints[i % tints.length].clone().multiplyScalar(dust ? 0.05 + Math.random() * 0.05 : 0.18 + m * 1.6);
      col.set([c.r, c.g, c.b], i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    g.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1));
    g.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    const p = new THREE.Points(g, this.starMaterial());
    p.renderOrder = -9;
    p.frustumCulled = false;
    return p;
  }

  private starMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      vertexShader: STAR_VERT,
      fragmentShader: STAR_FRAG,
      uniforms: { uTime: { value: 0 }, uPx: { value: 1 } },
      defines: this.animated ? { TWINKLE: 1 } : {},
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
  }

  update(t: number, dpr: number, cam: THREE.PerspectiveCamera): void {
    for (const p of this.points) {
      const u = (p.material as THREE.ShaderMaterial).uniforms;
      u.uTime.value = t;
      u.uPx.value = dpr;
    }
    this.comet?.update(t, cam);
  }

  /** Отладка: запустить комету прямо сейчас. */
  cometNow(): void {
    this.comet?.launch();
  }

  dispose(): void {
    for (const o of [this.sky, ...this.points.filter((p) => p !== this.comet?.headPoints)]) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
    this.comet?.dispose();
  }
}
