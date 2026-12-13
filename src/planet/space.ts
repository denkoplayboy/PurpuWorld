// Космос: далёкие туманности (запечённая кубическая карта), звёзды разной яркости и цвета с лёгким мерцанием
// и редкая пыль поближе — она чуть смещается при вращении и даёт глубину. В виде «Низкий» звёзды не мерцают
// и пыли нет.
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

export class Space {
  readonly group = new THREE.Group();
  private sky: THREE.Mesh;
  private points: THREE.Points[];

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
    const m = new THREE.ShaderMaterial({
      vertexShader: STAR_VERT,
      fragmentShader: STAR_FRAG,
      uniforms: { uTime: { value: 0 }, uPx: { value: 1 } },
      defines: this.animated ? { TWINKLE: 1 } : {},
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const p = new THREE.Points(g, m);
    p.renderOrder = -9;
    p.frustumCulled = false;
    return p;
  }

  update(t: number, dpr: number): void {
    for (const p of this.points) {
      const u = (p.material as THREE.ShaderMaterial).uniforms;
      u.uTime.value = t;
      u.uPx.value = dpr;
    }
  }

  dispose(): void {
    for (const o of [this.sky, ...this.points]) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  }
}
