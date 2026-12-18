import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { AMP } from './glsl';
import { ATMO_FN } from './atmosphere';
import { part, propFragment } from './life';
import type { CpuWorld } from './bake';

export const stages = ['Посёлок', 'Городок', 'Город', 'Большой город', 'Столица', 'Мегаполис'];
export const stageOf = (level: number) => Math.min(stages.length, level) - 1;
const MAX = 32;
const Y = new THREE.Vector3(0, 1, 0);

// Та же карта высот, рассеяние света и туман, что у растительности.
// Основания стен заглублены, а дороги изгибаются по поверхности в каждой вершине.
const vertexShader = /* glsl */ `
uniform samplerCube uData;
uniform vec3 uSun, uSunColor;
uniform float uDay;
attribute vec3 color;
attribute float aEmit, aTint;
varying vec3 vN, vColor, vWorld;
varying vec4 vAir;
varying float vEmit;
varying vec3 vLocal;
varying float vSurface;
${ATMO_FN}
void main() {
  vec3 center = instanceMatrix[3].xyz;
  vec3 delta = mat3(instanceMatrix) * position;
  bool path = aTint > 2.5;
  vec3 d = normalize(path ? center + delta : center);
  vec4 data = textureLod(uData, d, 0.0);
  float h = max(0., data.r) * ${AMP.toFixed(4)};
  vWorld = d * (1. + h) + (path ? d * (h > .0001 ? .00048 : .0013) : delta);
  vN = path ? d : normalize(mat3(instanceMatrix) * normal);
  vLocal = position;
  vSurface = aTint;
  if (aTint == 3.) vLocal.x = position.x - .24 * cos(3.14159 * position.z);
  vColor = color;
  if (aTint > .5 && aTint < 2.5) {
    float snow = smoothstep(.68, .95, abs(d.y) + h * 12.);
    vColor = mix(vColor, vec3(.78,.80,.82), snow * max(dot(vN,d),0.));
    vColor *= mix(.56,1.,smoothstep(-.05,.38,position.y));
  }
  if (data.r <= 0. && aTint == 2.) vColor *= .69 + .27 * sin(center.x * 874.);
  if (path && data.r <= 0.) vColor = vec3(.23,.13,.065);
  vEmit = aEmit;
  vec3 ray = vWorld - cameraPosition;
  vAir = scatter(cameraPosition, normalize(ray), length(ray), true);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld,1.);
}`;

// Рисунок швов, черепицы и досок в локальных координатах. Издалека мелкие детали исчезают.
const detail = /* glsl */ `
  if (vSurface > .5 && vSurface < 3.5) {
    bool road = vSurface > 2.5;
    bool roof = vSurface > 1.5 && !road;
    vec2 uv = road ? vLocal.xz * vec2(2.,12.) :
      vec2(vLocal.x + vLocal.z, vLocal.y) * (roof ? vec2(7.,10.) : vec2(4.,9.));
    float strength = 1. - smoothstep(.25, .95, length(fwidth(uv)));
    uv.x += mod(floor(uv.y),2.) * .5;
    float grain = fract(sin(dot(floor(uv), vec2(17.3,61.7))) * 4157.);
    vec2 edge = abs(fract(uv) - .5);
    float joint = smoothstep(.37,.5,max(edge.x,edge.y));
    col *= 1. + strength * ((grain - .5) * .38 - joint * .38);
  }
`;

function house(kind: number): THREE.BufferGeometry {
  if (kind === 6) {
    return mergeGeometries([
      part(new THREE.CylinderGeometry(0.047, 0.069, 0.58, 5).translate(0, 0.06, 0), '#593e2a'),
      part(new THREE.IcosahedronGeometry(0.265).translate(0, 0.38, 0), '#386237'),
      part(new THREE.IcosahedronGeometry(0.19).translate(0.04, 0.56, 0.02), '#618343'),
    ]);
  }
  if (kind === 7) return part(new THREE.PlaneGeometry(1, 1, 4, 4).rotateX(-Math.PI / 2), '#25180f', { tint: 4 });
  if (kind === 5) {
    const strip = new THREE.PlaneGeometry(1, 1, 1, 10).rotateX(-Math.PI / 2);
    const p = strip.getAttribute('position');
    for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) + 0.24 * Math.cos(Math.PI * p.getZ(i)));
    return part(strip, '#ad9064', { tint: 3 });
  }
  const parts: THREE.BufferGeometry[] = [];
  const box = (w: number, h: number, depth: number, x: number, y: number, z: number, c: string, tint = 0, emit = 0) =>
    parts.push(part(new THREE.BoxGeometry(w, h, depth).translate(x, y, z), c, { tint, emit }));
  const stilt = kind === 4;
  const tower = kind === 3;
  const h = [0.54, 0.73, 0.62, 1.24, 0.72][kind];
  const start = stilt ? 0.17 : -0.38;
  if (stilt) {
    for (const x of [-0.3, 0.3]) for (const z of [-0.24, 0.24]) box(0.085, 0.46, 0.085, x, 0, z, '#554438');
    box(0.96, 0.07, 0.88, 0, 0.15, 0, '#957957', 1);
  }
  box(0.78, h - start, 0.64, 0, (start + h) / 2, 0, ['#d1b58c', '#c7b49f', '#e4cfa4', '#b1a590', '#b88655'][kind], 1);
  const roof = ['#985339', '#5d6869', '#b17047', '#41645f', '#8a513d'][kind];
  if (tower) {
    box(0.89, 0.085, 0.77, 0, h, 0, '#655543');
    parts.push(
      part(new THREE.ConeGeometry(0.68, 0.74, 4).rotateY(Math.PI / 4).translate(0, h + 0.4, 0), roof, { tint: 2 }),
    );
    parts.push(part(new THREE.OctahedronGeometry(0.066).translate(0, h + 0.81, 0), '#ffcf83', { emit: 1 }));
  } else {
    // Двускатная крыша с коньком и трубой.
    const g = new THREE.CylinderGeometry(0.47, 0.47, 0.95, 3, 1).rotateZ(Math.PI / 2).rotateX(-Math.PI / 2);
    g.scale(1, 0.68, 1).translate(0, h + 0.106, 0);
    parts.push(part(g, roof, { tint: 2 }));
    box(0.125, 0.36, 0.13, 0.21, h + 0.27, 0.09, '#846952', 1);
  }
  for (const x of [-0.23, 0.23]) box(0.118, 0.15, 0.652, x, h - 0.17, 0, '#f4c985', 0, 1);
  box(0.792, 0.14, 0.14, 0, h - 0.17, 0, '#ffc680', 0, 0.82);
  box(0.14, 0.32, 0.03, 0, stilt ? 0.32 : 0.135, 0.32, '#543c2c');
  if (tower) box(0.794, 0.12, 0.66, 0, 0.59, 0, '#907c65', 1);
  const geo = mergeGeometries(parts);
  for (const g of parts) g.dispose();
  return geo;
}

type Plot = { d: THREE.Vector3; h: number; parent: number };
type Item = { mesh: THREE.InstancedMesh; matrix: THREE.Matrix4 };
type Site = { level: number; items: Item[]; bounds: THREE.Sphere; visible: boolean };

// Ищем ровные участки суши рядом с центром. Порядок постоянный, новые дома не сдвигают старые.
function plots(n: THREE.Vector3, id: number, cpu: CpuWorld): Plot[] {
  const tangent = new THREE.Vector3(1, 0, 0).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(Y, n));
  const side = new THREE.Vector3().crossVectors(n, tangent);
  const candidates = [];
  const tmp = new THREE.Vector3();
  for (let k = 0; k < 126; k++) {
    const angle = k * 2.399963 + id * 1.735;
    const r = 0.0086 * Math.sqrt(k);
    const d = n
      .clone()
      .addScaledVector(tangent, r * Math.cos(angle))
      .addScaledVector(side, r * Math.sin(angle))
      .normalize();
    const h = cpu.height(d);
    let slope = 0;
    for (const axis of [tangent, side])
      for (const sign of [-1, 1]) {
        const dh = cpu.height(
          tmp
            .copy(d)
            .addScaledVector(axis, sign * 0.006)
            .normalize(),
        );
        slope = Math.max(slope, Math.abs(Math.max(0, dh) - Math.max(0, h)));
      }
    candidates.push({ d, h, score: r + slope * 0.15 + (h < 0.008 ? 0.11 : 0) });
  }
  const chosen: Plot[] = [];
  candidates.sort((a, b) => a.score - b.score);
  for (const p of candidates) {
    let nearest = Infinity,
      parent = -1;
    for (let j = 0; j < chosen.length; j++) {
      const dist = p.d.distanceToSquared(chosen[j].d);
      if (dist < nearest) {
        nearest = dist;
        parent = j;
      }
    }
    if (nearest < 0.015 ** 2) continue;
    chosen.push({ d: p.d, h: p.h, parent });
    if (chosen.length === MAX) break;
  }
  return chosen;
}

export class Cities extends THREE.Group {
  private frustum = new THREE.Frustum();
  private projection = new THREE.Matrix4();
  private sites = new Map<number, Site>();
  private changed = false;
  private batches: THREE.InstancedMesh[] = [];
  private material: THREE.ShaderMaterial;
  private ground: THREE.ShaderMaterial;

  constructor(uniforms: Record<string, THREE.IUniform>, sectors: number) {
    super();
    this.material = new THREE.ShaderMaterial({
      uniforms: { ...uniforms, uEmitColor: { value: new THREE.Color('#ffba64') } },
      defines: { ATMO_STEPS: 3, CITY_DETAIL: 1 },
      vertexShader,
      fragmentShader: propFragment(detail),
    });
    this.ground = new THREE.ShaderMaterial({
      uniforms: this.material.uniforms,
      defines: this.material.defines,
      vertexShader,
      fragmentShader: propFragment(
        detail,
        'vSurface > 3.5 ? .63 * (1. - smoothstep(.14,.5,length(vLocal.xz))) : .76 * (1. - smoothstep(.24,.51,abs(vLocal.x)))',
      ),
      transparent: true,
      depthWrite: false,
    });
    for (let k = 0; k < 8; k++) {
      const mesh = new THREE.InstancedMesh(house(k), k === 5 || k === 7 ? this.ground : this.material, sectors * MAX);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.count = 0;
      this.batches.push(mesh);
      this.add(mesh);
    }
  }

  update(levels: number[], centers: THREE.Vector3[], cpu: CpuWorld): void {
    const pose = new THREE.Object3D();
    levels.forEach((level, id) => {
      if ((this.sites.get(id)?.level ?? 0) === level) return;
      this.changed = true;
      if (!level) {
        this.sites.delete(id);
        return;
      }
      const items: Item[] = [];
      const stage = stageOf(level);
      const count = [4, 7, 10, 14, 18, 22][stage] + Math.min(10, Math.max(0, level - 6));
      const lots = plots(centers[id], id, cpu).slice(0, count);
      lots.forEach(({ d, h, parent }, i) => {
        const kind = h <= 0 ? 4 : i === 0 && stage >= 2 ? 3 : (i + id) % 3;
        const scale = 0.0118 + 0.0017 * Math.sin(id * 8 + i * 1.7);
        const neighbor = lots[parent]?.d ?? lots[1]?.d;
        pose.position.copy(d);
        pose.quaternion.setFromUnitVectors(Y, d);
        if (neighbor) {
          const local = neighbor.clone().applyQuaternion(pose.quaternion.clone().invert());
          pose.rotateY(Math.atan2(local.x, local.z) + 0.23 * Math.sin(i * 2.17 + id));
        }
        pose.scale.set(scale, scale * (1 + stage * 0.056), scale);
        pose.updateMatrix();
        items.push({ mesh: this.batches[kind], matrix: pose.matrix.clone() });
        const shade = pose.matrix.clone().scale(new THREE.Vector3(1.95, 1, 1.75));
        shade.setPosition(d.clone().addScaledVector(new THREE.Vector3(1, 0, 0), 0.0012));
        items.push({ mesh: this.batches[7], matrix: shade });
        if (h > 0.025 && h < 0.54) {
          const tree = d
            .clone()
            .addScaledVector(new THREE.Vector3(1, 0, 0.34).applyQuaternion(pose.quaternion), 0.009)
            .normalize();
          if (cpu.height(tree) > 0 && !lots.some((p) => p.d.distanceToSquared(tree) < 0.0075 ** 2)) {
            const size = 0.009 + 0.003 * Math.cos(i * 4 + id);
            const matrix = new THREE.Matrix4()
              .makeRotationFromQuaternion(new THREE.Quaternion().setFromUnitVectors(Y, tree))
              .scale(new THREE.Vector3(size, size, size))
              .setPosition(tree);
            items.push({ mesh: this.batches[6], matrix });
          }
        }
        if (parent < 0 || d.distanceTo(neighbor) > 0.043) return;
        const mid = d.clone().add(neighbor).normalize();
        const forward = neighbor.clone().sub(d).normalize();
        const right = new THREE.Vector3().crossVectors(mid, forward);
        const matrix = new THREE.Matrix4()
          .makeBasis(right, mid, forward)
          .scale(new THREE.Vector3(h <= 0 ? 0.0038 : 0.0024, 1, d.distanceTo(neighbor)))
          .setPosition(mid);
        items.push({ mesh: this.batches[5], matrix });
      });
      this.sites.set(id, { level, items, bounds: new THREE.Sphere(centers[id], 0.15), visible: false });
    });
  }

  cull(camera: THREE.Camera): void {
    this.frustum.setFromProjectionMatrix(
      this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );
    // За горизонтом могут быть видны крыши и высокие склоны. Оставляем запас на их высоту и радиус города.
    const distance = Math.max(1, camera.position.length());
    const cutoff = distance * Math.cos(Math.acos(1 / distance) + Math.acos(1 / 1.08) + 0.15);
    for (const site of this.sites.values()) {
      const visible = camera.position.dot(site.bounds.center) > cutoff && this.frustum.intersectsSphere(site.bounds);
      if (site.visible !== visible) this.changed = true;
      site.visible = visible;
    }
    if (!this.changed) return;
    this.changed = false;
    for (const mesh of this.batches) mesh.count = 0;
    for (const site of this.sites.values()) {
      if (site.visible) for (const item of site.items) item.mesh.setMatrixAt(item.mesh.count++, item.matrix);
    }
    for (const mesh of this.batches) {
      mesh.visible = mesh.count > 0;
      if (mesh.count) {
        mesh.instanceMatrix.clearUpdateRanges();
        mesh.instanceMatrix.addUpdateRange(0, mesh.count * 16);
        mesh.instanceMatrix.needsUpdate = true;
      }
    }
  }

  dispose(): void {
    for (const mesh of this.batches) {
      mesh.dispose();
      mesh.geometry.dispose();
    }
    this.material.dispose();
    this.ground.dispose();
  }
}
