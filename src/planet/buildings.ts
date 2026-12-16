// Постройки-воспоминания: светлый камень, латунь, мшистый пригорок и витражное окно в цвете того, о ком
// воспоминание. «Вверх» — ось +Y, высота около 1,3. Ночью светятся витраж и фонари.
//
// Модель собирается один раз на тему: неподвижные детали склеены в одну геометрию с цветом в вершинах, поэтому
// постройка — это 2–4 вызова отрисовки, сколько бы в ней ни было камней. Копии делят геометрию шаблона.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const C = {
  stone: ['#ddd2ba', '#cfc2a6', '#c3b597'],
  roof: ['#97794f', '#866a44', '#a5875b'],
  moss: '#6a8445',
  moss2: '#587339',
  leaf: ['#5f8040', '#708f48', '#4e6e38'],
  brass: '#c99c50',
  brass2: '#a67d3c',
  wood: '#75583b',
  iron: '#4a4039',
  cream: '#efe6d0',
};

const matte = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0, flatShading: true, side: THREE.DoubleSide });
const glow = new THREE.MeshStandardMaterial({ color: '#ffe3a0', emissive: '#ffb84d', emissiveIntensity: 0.2, flatShading: true });
const beam = new THREE.MeshBasicMaterial({ color: '#fff2b8', transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
const panes = new Map<string, THREE.MeshStandardMaterial>();
let nightNow = 0;

const paneGlow = (night: number) => 0.4 + night * 0.9;
function pane(color: string): THREE.Material {
  let m = panes.get(color);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: paneGlow(nightNow), roughness: 0.2, flatShading: true });
    panes.set(color, m);
  }
  return m;
}

/** Яркость витражей и фонарей: днём чуть-чуть, ночью ярко. */
export function setNight(night: number): void {
  nightNow = night;
  glow.emissiveIntensity = 0.15 + night * 1.6;
  beam.opacity = night * 0.35;
  for (const m of panes.values()) m.emissiveIntensity = paneGlow(night);
}

type Kind = 'matte' | 'glow' | 'pane' | 'beam';
type Put = { x?: number; y?: number; z?: number; rx?: number; ry?: number; rz?: number; s?: [number, number, number] };

/** Набор деталей одного узла: складываем фигуры, в конце они становятся одной геометрией на материал. */
class Kit {
  private lists: Partial<Record<Kind, THREE.BufferGeometry[]>> = {};

  put(geo: THREE.BufferGeometry, paint: string, at: Put = {}): this {
    const kind: Kind = paint === 'glow' || paint === 'pane' || paint === 'beam' ? paint : 'matte';
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (g !== geo) geo.dispose();
    g.deleteAttribute('uv');
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(at.rx ?? 0, at.ry ?? 0, at.rz ?? 0, 'YXZ'));
    g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(at.x ?? 0, at.y ?? 0, at.z ?? 0), q, new THREE.Vector3(...(at.s ?? [1, 1, 1]))));
    if (kind === 'matte') {
      const c = new THREE.Color(paint);
      const n = g.getAttribute('position').count;
      const a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) c.toArray(a, i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    }
    (this.lists[kind] ??= []).push(g);
    return this;
  }

  /** Стена кладкой: ряды камня чуть разных оттенков. */
  wall(rBottom: number, rTop: number, h: number, rows: number, seg: number, at: Put = {}): this {
    for (let i = 0; i < rows; i++) {
      const a = rBottom + ((rTop - rBottom) * i) / rows, b = rBottom + ((rTop - rBottom) * (i + 1)) / rows;
      this.put(cyl(b, a, h / rows, seg), C.stone[(i * 2) % 3], { ...at, y: (at.y ?? 0) + (h / rows) * (i + 0.5) });
    }
    return this;
  }

  /** Стрельчатое витражное окно: латунная рама, стекло и перемычки. (x, z) — точка стены, ry — куда смотрит. */
  window(x: number, y: number, z: number, ry = 0, k = 1): this {
    const at = (dx: number, dy: number, dz: number): Put => ({ x: x + Math.cos(ry) * dx * k + Math.sin(ry) * dz * k, y: y + dy * k, z: z - Math.sin(ry) * dx * k + Math.cos(ry) * dz * k, ry, s: [k, k, k] });
    this.put(arch(0.24, 0.42, 0.05), C.brass, at(0, 0, 0));
    this.put(arch(0.17, 0.34, 0.03), 'pane', at(0, 0.035, 0.035));
    this.put(box(0.018, 0.33, 0.02), C.brass2, at(0, 0.2, 0.068));
    return this.put(box(0.17, 0.018, 0.02), C.brass2, at(0, 0.18, 0.068));
  }

  /** Витраж на скате крыши: цвет владельца виден и сверху. rx — наклон ската. */
  skylight(x: number, y: number, z: number, rx: number, w = 0.26, d = 0.24): this {
    this.put(box(w + 0.07, 0.05, d + 0.07), C.brass, { x, y, z, rx });
    return this.put(box(w, 0.07, d), 'pane', { x, y, z, rx });
  }

  /** Фонарик на кронштейне. */
  lantern(x: number, y: number, z: number): this {
    this.put(new THREE.OctahedronGeometry(0.045, 0), 'glow', { x, y, z, s: [1, 1.3, 1] });
    return this.put(new THREE.ConeGeometry(0.05, 0.05, 5), C.brass2, { x, y: y + 0.07, z });
  }

  bake(): { kind: Kind; geo: THREE.BufferGeometry }[] {
    return (Object.entries(this.lists) as [Kind, THREE.BufferGeometry[]][]).map(([kind, list]) => {
      const geo = mergeGeometries(list)!;
      list.forEach((g) => g.dispose());
      return { kind, geo };
    });
  }
}

const cyl = (top: number, bottom: number, h: number, seg = 10) => new THREE.CylinderGeometry(top, bottom, h, seg);
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
const ball = (r: number, detail = 1) => new THREE.IcosahedronGeometry(r, detail);

function arch(w: number, h: number, depth: number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-w / 2, 0);
  s.lineTo(w / 2, 0);
  s.lineTo(w / 2, h * 0.55);
  s.quadraticCurveTo(w * 0.42, h * 0.86, 0, h);
  s.quadraticCurveTo(-w * 0.42, h * 0.86, -w / 2, h * 0.55);
  return new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false, curveSegments: 3 });
}

/** Двускатная крыша: конёк вдоль X. */
function gable(w: number, h: number, d: number): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-d / 2, 0);
  s.lineTo(d / 2, 0);
  s.lineTo(0, h);
  return new THREE.ExtrudeGeometry(s, { depth: w, bevelEnabled: false }).translate(0, 0, -w / 2).rotateY(Math.PI / 2);
}

interface Moving {
  kit: Kit;
  at: [number, number, number];
  tick: (o: THREE.Object3D, t: number) => void;
}
interface Model {
  still: Kit;
  moving?: Moving[];
}

const hill = (r = 0.66): Kit =>
  new Kit()
    .put(ball(r, 1), C.moss, { y: -0.05, s: [1, 0.16, 1] })
    .put(ball(r * 0.42, 0), C.moss2, { x: r * 0.5, y: -0.02, z: -r * 0.42, s: [1, 0.3, 1] })
    .put(ball(0.06, 0), C.stone[2], { x: -r * 0.72, y: 0.04, z: r * 0.4 })
    .put(ball(0.045, 0), C.stone[1], { x: -r * 0.58, y: 0.04, z: r * 0.55 });

const MODELS: Record<string, () => Model> = {
  // кафешка: каменная кухонька с прилавком
  food() {
    const k = hill();
    for (let i = 0; i < 3; i++) k.put(box(0.82, 0.18, 0.6), C.stone[(i * 2) % 3], { y: 0.14 + i * 0.18 });
    k.put(gable(1.02, 0.34, 0.86), C.roof[0], { y: 0.58 }).put(box(1.04, 0.05, 0.9), C.roof[1], { y: 0.58 });
    k.put(box(0.13, 0.42, 0.13), C.stone[1], { x: 0.26, y: 0.88, z: -0.1 }).put(box(0.17, 0.05, 0.17), C.roof[1], { x: 0.26, y: 1.1, z: -0.1 });
    k.put(box(0.36, 0.22, 0.04), 'glow', { x: 0.16, y: 0.38, z: 0.29 }).put(box(0.46, 0.05, 0.16), C.wood, { x: 0.16, y: 0.25, z: 0.36 });
    k.put(box(0.48, 0.03, 0.2), C.cream, { x: 0.16, y: 0.53, z: 0.39, rx: 0.5 });
    return { still: k.window(-0.24, 0.12, 0.29).skylight(-0.16, 0.765, 0.215, 0.669).lantern(0.46, 0.42, 0.36) };
  },
  // домик детства
  childhood() {
    const k = hill();
    for (let i = 0; i < 3; i++) k.put(box(0.72, 0.17, 0.6), C.stone[(i + 1) % 3], { y: 0.13 + i * 0.17 });
    k.put(gable(0.7, 0.5, 0.58), C.stone[0], { y: 0.54 });
    for (const [z, r] of [[0.2, 0.93], [-0.2, -0.93]]) k.put(box(0.88, 0.05, 0.66), z > 0 ? C.roof[0] : C.roof[2], { y: 0.79, z, rx: r });
    k.put(box(0.12, 0.4, 0.12), C.stone[2], { x: 0.22, y: 1.02, z: -0.12 });
    k.put(arch(0.18, 0.32, 0.03), C.wood, { x: 0.17, y: 0.05, z: 0.3 }).put(ball(0.016, 0), C.brass, { x: 0.22, y: 0.18, z: 0.34 });
    k.put(cyl(0.07, 0.07, 0.04, 10), 'glow', { x: 0.36, y: 0.72, rz: Math.PI / 2 });
    return { still: k.window(-0.16, 0.12, 0.29).skylight(0, 0.82, 0.2, 0.93).lantern(0.33, 0.36, 0.36) };
  },
  // причал воздушного шара: башня и сам шар
  dreams() {
    const k = hill().wall(0.3, 0.22, 0.75, 4, 9).put(cyl(0.34, 0.3, 0.06, 9), C.brass, { y: 0.78 });
    for (let i = 0; i < 6; i++) k.put(cyl(0.012, 0.012, 0.16, 4), C.brass2, { x: Math.cos(i * 1.047) * 0.31, y: 0.88, z: Math.sin(i * 1.047) * 0.31 });
    k.put(new THREE.TorusGeometry(0.31, 0.014, 4, 12), C.brass, { y: 0.96, rx: Math.PI / 2 });
    const b = new Kit().put(ball(0.27, 1), C.cream, { y: 0.5, s: [1, 1.12, 1] }).put(cyl(0.285, 0.285, 0.07, 14), 'pane', { y: 0.5 });
    b.put(new THREE.ConeGeometry(0.17, 0.16, 10, 1, true), C.stone[1], { y: 0.22, rx: Math.PI }).put(box(0.15, 0.12, 0.15), C.wood, { y: 0.02 });
    for (const [x, z] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) b.put(cyl(0.007, 0.007, 0.16, 3), C.iron, { x: x * 0.06, y: 0.13, z: z * 0.06 });
    return { still: k.window(0, 0.14, 0.26), moving: [{ kit: b, at: [0, 0.98, 0], tick: (o, t) => (o.position.y = 0.98 + Math.sin(t * 1.4) * 0.04) }] };
  },
  // музыкальная беседка с рупором патефона
  music() {
    const k = hill().put(cyl(0.5, 0.54, 0.1, 10), C.stone[1], { y: 0.09 }).put(cyl(0.42, 0.46, 0.08, 10), C.stone[0], { y: 0.18 });
    for (let i = 0; i < 6; i++) k.put(cyl(0.035, 0.045, 0.36, 6), C.stone[i % 2 ? 2 : 0], { x: Math.cos(i * 1.047 + 0.5) * 0.35, y: 0.4, z: Math.sin(i * 1.047 + 0.5) * 0.35 });
    k.put(cyl(0.44, 0.42, 0.07, 10), C.stone[0], { y: 0.61 }).put(new THREE.SphereGeometry(0.38, 10, 4, 0, Math.PI * 2, 0, Math.PI / 2), 'pane', { y: 0.64, s: [1, 0.5, 1] });
    for (let i = 0; i < 5; i++) k.put(new THREE.TorusGeometry(0.385, 0.014, 4, 12, Math.PI), C.brass, { y: 0.64, ry: i * 0.628, s: [1, 0.51, 1] });
    const p = [[0.03, 0], [0.035, 0.22], [0.06, 0.36], [0.13, 0.48], [0.26, 0.56], [0.3, 0.57]].map(([x, y]) => new THREE.Vector2(x, y));
    const horn = new Kit().put(new THREE.LatheGeometry(p, 12), C.brass, { rz: -0.75 }).put(ball(0.06, 0), C.brass2);
    return { still: k.lantern(0, 0.48, 0), moving: [{ kit: horn, at: [0, 0.86, 0], tick: (o, t) => (o.rotation.y = Math.sin(t * 0.5) * 0.7) }] };
  },
  // перекрёсток дорог
  travel() {
    const k = hill(0.56).put(cyl(0.26, 0.32, 0.1, 8), C.stone[1], { y: 0.08 }).put(cyl(0.15, 0.2, 0.16, 8), C.stone[0], { y: 0.2 }).put(cyl(0.045, 0.06, 0.8, 7), C.brass2, { y: 0.64 });
    for (const [y, ry] of [[0.88, 0.35], [0.72, -2.5], [0.56, 2.1]]) {
      const dx = Math.cos(ry), dz = -Math.sin(ry);
      k.put(box(0.42, 0.11, 0.045), C.stone[0], { x: dx * 0.22, y, z: dz * 0.22, ry }).put(new THREE.ConeGeometry(0.095, 0.14, 4), C.stone[0], { x: dx * 0.49, y, z: dz * 0.49, ry, rz: -Math.PI / 2, s: [1, 1, 0.35] });
      k.put(box(0.3, 0.02, 0.055), C.brass, { x: dx * 0.22, y, z: dz * 0.22, ry });
    }
    k.put(cyl(0.12, 0.09, 0.04, 6), C.brass, { y: 1.05 }).put(cyl(0.11, 0.08, 0.2, 6), 'pane', { y: 1.16 }).put(new THREE.ConeGeometry(0.15, 0.14, 6), C.brass, { y: 1.33 });
    return { still: k };
  },
  // дерево с качелями
  nature() {
    const k = hill().put(cyl(0.1, 0.2, 0.55, 7), C.wood, { y: 0.28 });
    for (const [x, z, rz, rx] of [[0.2, 0, -0.8, 0], [-0.22, 0.03, 0.85, 0], [0.02, -0.16, 0, -0.7]]) k.put(cyl(0.035, 0.07, 0.42, 5), C.wood, { x, y: 0.64, z, rz, rx });
    const crown: [number, number, number, number][] = [[0, 1, 0, 0.33], [0.34, 0.84, 0.04, 0.26], [-0.36, 0.86, 0.04, 0.25], [0.04, 0.84, -0.28, 0.25], [0.14, 1.2, -0.04, 0.21], [-0.16, 1.15, 0.08, 0.22]];
    crown.forEach(([x, y, z, r], i) => k.put(ball(r, 1), C.leaf[i % 3], { x, y, z, ry: i, s: [1, 0.78, 1] }));
    const swing = new Kit();
    for (const x of [-0.09, 0.09]) swing.put(cyl(0.008, 0.008, 0.42, 3), C.cream, { x, y: -0.21 });
    swing.put(box(0.25, 0.025, 0.1), C.wood, { y: -0.42 });
    for (const [x, y, z] of [[0.3, 1.02, 0.2], [-0.3, 1.04, 0.22], [0.02, 1.2, 0.24], [0.05, 0.9, 0.32], [-0.1, 1.36, -0.02]]) k.put(ball(0.05, 0), 'pane', { x, y, z });
    return { still: k.window(0, 0.06, 0.15, 0, 0.8).lantern(0.36, 0.56, 0.12), moving: [{ kit: swing, at: [-0.42, 0.72, 0.1], tick: (o, t) => (o.rotation.x = Math.sin(t * 1.5) * 0.28) }] };
  },
  // мельница
  habits() {
    const k = hill().wall(0.36, 0.25, 0.8, 5, 9).put(cyl(0.28, 0.28, 0.05, 9), C.brass2, { y: 0.82 });
    k.put(new THREE.SphereGeometry(0.27, 9, 4, 0, Math.PI * 2, 0, Math.PI / 2), 'pane', { y: 0.84 });
    for (let i = 0; i < 4; i++) k.put(new THREE.TorusGeometry(0.272, 0.016, 4, 12, Math.PI), C.brass, { y: 0.84, ry: i * 0.785 });
    k.put(ball(0.035, 0), C.brass2, { y: 1.13 });
    const b = new Kit().put(cyl(0.05, 0.05, 0.14, 8), C.brass, { rx: Math.PI / 2, z: -0.04 });
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2, c = Math.cos(a), s = Math.sin(a);
      b.put(box(0.03, 0.56, 0.03), C.wood, { x: -s * 0.3, y: c * 0.3, rz: a });
      b.put(box(0.13, 0.4, 0.012), C.cream, { x: -s * 0.36 + c * 0.08, y: c * 0.36 + s * 0.08, rz: a });
      for (const d of [0.22, 0.36, 0.5]) b.put(box(0.15, 0.014, 0.02), C.wood, { x: -s * d + c * 0.075, y: c * d + s * 0.075, rz: a, z: 0.008 });
    }
    return { still: k.window(0, 0.12, 0.31), moving: [{ kit: b, at: [0, 0.86, 0.36], tick: (o, t) => (o.rotation.z = t * 0.9) }] };
  },
  // летний кинотеатр
  movies() {
    const k = hill(0.72);
    for (let i = 0; i < 3; i++) k.put(box(0.8, 0.08, 0.16), C.stone[i % 3], { y: 0.08 + i * 0.07, z: 0.32 - i * 0.15 });
    k.put(box(0.94, 0.16, 0.16), C.stone[1], { y: 0.16, z: -0.3 });
    for (const x of [-0.44, 0.44]) k.put(box(0.08, 0.72, 0.08), C.brass2, { x, y: 0.56, z: -0.3 }).put(ball(0.06, 0), C.brass, { x, y: 0.96, z: -0.3 });
    k.put(box(0.9, 0.06, 0.07), C.brass, { y: 0.88, z: -0.3 }).put(box(0.78, 0.44, 0.03), 'glow', { y: 0.58, z: -0.29 });
    k.put(arch(0.34, 0.2, 0.05), C.brass, { y: 0.9, z: -0.33 }).put(arch(0.25, 0.14, 0.06), 'pane', { y: 0.92, z: -0.32 });
    k.put(cyl(0.06, 0.08, 0.2, 6), C.stone[2], { x: 0.46, y: 0.16, z: 0.28 }).put(box(0.1, 0.1, 0.18), C.iron, { x: 0.46, y: 0.32, z: 0.26 });
    for (const z of [0.2, 0.34]) k.put(cyl(0.06, 0.06, 0.03, 9), C.brass, { x: 0.46, y: 0.42, z, rz: Math.PI / 2 });
    return { still: k };
  },
  // маяк: луч виден ночью
  fears() {
    const k = hill().wall(0.28, 0.17, 0.86, 6, 10).put(cyl(0.25, 0.2, 0.05, 10), C.brass, { y: 0.89 });
    for (let i = 0; i < 8; i++) k.put(cyl(0.009, 0.009, 0.1, 3), C.brass2, { x: Math.cos(i * 0.785) * 0.23, y: 0.95, z: Math.sin(i * 0.785) * 0.23 });
    k.put(new THREE.TorusGeometry(0.23, 0.011, 4, 12), C.brass, { y: 1, rx: Math.PI / 2 });
    k.put(cyl(0.125, 0.125, 0.22, 8), 'pane', { y: 1.02 }).put(new THREE.ConeGeometry(0.19, 0.18, 8), C.brass, { y: 1.22 }).put(ball(0.03, 0), C.brass2, { y: 1.33 });
    k.put(box(0.3, 0.24, 0.28), C.stone[1], { x: 0.34, y: 0.15, z: -0.04 }).put(gable(0.34, 0.16, 0.34), C.roof[0], { x: 0.34, y: 0.27, z: -0.04 });
    const ray = new Kit().put(new THREE.ConeGeometry(0.26, 1.3, 14, 1, true), 'beam', { x: 0.75, rz: Math.PI / 2 });
    return { still: k.window(0, 0.14, 0.23, 0, 0.85), moving: [{ kit: ray, at: [0, 1.02, 0], tick: (o, t) => (o.rotation.y = t * 0.9) }] };
  },
  // самоцвет в латунной оправе
  favorite() {
    const k = hill(0.56).put(cyl(0.3, 0.36, 0.12, 8), C.stone[1], { y: 0.09 }).put(cyl(0.18, 0.25, 0.22, 8), C.stone[0], { y: 0.26 });
    for (let i = 0; i < 4; i++) k.put(new THREE.TorusGeometry(0.22, 0.02, 4, 8, 1.5), C.brass, { y: 0.56, ry: i * 1.571, rz: -1.45 });
    k.put(cyl(0.11, 0.17, 0.05, 8), C.brass2, { y: 0.38 });
    const gem = new Kit().put(new THREE.OctahedronGeometry(0.25, 0), 'pane', { s: [1, 1.5, 1] });
    return { still: k, moving: [{ kit: gem, at: [0, 0.82, 0], tick: (o, t) => { o.rotation.y = t * 0.6; o.position.y = 0.82 + Math.sin(t * 1.5) * 0.03; } }] };
  },
  // мастерская с шестернями
  work() {
    const k = hill();
    for (let i = 0; i < 2; i++) k.put(box(0.72, 0.15, 0.42), C.stone[i], { y: 0.12 + i * 0.15 });
    for (const x of [-0.3, 0.3]) k.put(box(0.1, 0.5, 0.14), C.stone[2], { x, y: 0.54 });
    const gear = (r: number, n: number, hub: string) => {
      const g = new Kit().put(new THREE.TorusGeometry(r, r * 0.22, 5, 18), C.brass).put(cyl(r * 0.36, r * 0.36, 0.13, 8), hub, { rx: Math.PI / 2 });
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        g.put(box(r * 0.3, r * 0.34, 0.11), C.brass2, { x: Math.cos(a) * r * 1.28, y: Math.sin(a) * r * 1.28, rz: a });
        if (i % 2) g.put(box(r * 0.75, r * 0.12, 0.05), C.brass, { x: Math.cos(a) * r * 0.6, y: Math.sin(a) * r * 0.6, rz: a });
      }
      return g;
    };
    return {
      still: k.put(cyl(0.035, 0.035, 0.7, 6), C.iron, { y: 0.76, rz: Math.PI / 2, z: -0.02 }).window(-0.2, 0.04, 0.2, 0, 0.75).lantern(0.3, 0.86, 0),
      moving: [
        { kit: gear(0.27, 10, 'pane'), at: [0, 0.8, 0.02], tick: (o, t) => (o.rotation.z = -t * 0.5) },
        { kit: gear(0.14, 6, C.iron), at: [0.36, 0.42, 0.26], tick: (o, t) => (o.rotation.z = t * 0.83) },
      ],
    };
  },
  // парящий камень с кольцом
  misc() {
    const k = hill(0.56).put(cyl(0.27, 0.34, 0.1, 8), C.stone[1], { y: 0.08 }).put(new THREE.TorusGeometry(0.2, 0.025, 4, 12), C.brass, { y: 0.14, rx: Math.PI / 2 }).put(cyl(0.18, 0.18, 0.03, 12), 'pane', { y: 0.13 });
    const rock = new Kit().put(new THREE.DodecahedronGeometry(0.25, 0), C.stone[0]).put(ball(0.17, 0), C.moss, { y: 0.13, s: [1.15, 0.6, 1.15] });
    for (let i = 0; i < 3; i++) rock.window(Math.sin(i * 2.094) * 0.2, -0.15, Math.cos(i * 2.094) * 0.2, i * 2.094, 0.6);
    const ring = new Kit().put(new THREE.TorusGeometry(0.42, 0.02, 4, 26), C.brass, { rx: 1.25 }).put(ball(0.05, 0), 'glow', { x: 0.42 });
    return {
      still: k,
      moving: [
        { kit: rock, at: [0, 0.72, 0], tick: (o, t) => { o.position.y = 0.72 + Math.sin(t * 1.3) * 0.05; o.rotation.y = t * 0.25; } },
        { kit: ring, at: [0, 0.72, 0], tick: (o, t) => (o.rotation.y = -t * 0.4) },
      ],
    };
  },
};

type Baked = { still: ReturnType<Kit['bake']>; moving: { parts: ReturnType<Kit['bake']>; at: Moving['at']; tick: Moving['tick'] }[] };
const templates = new Map<string, Baked>();

/** Постройка по теме. color — цвет того, о ком воспоминание; у гостя его нет, стекло остаётся янтарным. */
export function makeBuilding(theme: string, color = '#e8b25c'): { group: THREE.Group; tick?: (t: number) => void } {
  const name = Object.hasOwn(MODELS, theme) ? theme : 'misc';
  let b = templates.get(name);
  if (!b) {
    const m = MODELS[name]();
    b = { still: m.still.bake(), moving: (m.moving ?? []).map((x) => ({ parts: x.kit.bake(), at: x.at, tick: x.tick })) };
    templates.set(name, b);
  }
  const add = (to: THREE.Object3D, parts: ReturnType<Kit['bake']>) => {
    for (const { kind, geo } of parts) to.add(new THREE.Mesh(geo, kind === 'matte' ? matte : kind === 'glow' ? glow : kind === 'beam' ? beam : pane(color)));
  };
  const group = new THREE.Group();
  add(group, b.still);
  const ticks = b.moving.map(({ parts, at, tick }) => {
    const node = new THREE.Group();
    node.position.set(...at);
    add(node, parts);
    group.add(node);
    return (t: number) => tick(node, t);
  });
  return { group, tick: ticks.length ? (t) => ticks.forEach((f) => f(t)) : undefined };
}
