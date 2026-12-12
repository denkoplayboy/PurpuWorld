// 3D-сцена планеты: поверхность из ячеек-секторов, облака, атмосфера, звёзды и постройки-воспоминания.
// Свет «привязан» к камере: как бы ни крутили планету, день — это освещённая сторона перед глазами.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { buildGrid, type Cell } from './grid';
import { SURFACE_VERT, SURFACE_FRAG, CLOUD_VERT, CLOUD_FRAG, ATMO_VERT, ATMO_FRAG, BAKE_VERT, BAKE_FRAG } from './shaders';
import { makeBuilding, setNight } from './buildings';

export interface CellPaint {
  color: string | null; // цвет владельца или null — нейтральный
  style: number; // 0 сияние, 1 кристалл, 2 полоски, 3 точки
  locked: boolean;
  awaiting: boolean;
}
export interface MemoryPin {
  id: string;
  sector: number;
  theme: string;
}

const STYLE_CODE: Record<string, number> = { glow: 0, crystal: 1, stripes: 2, dots: 3 };
export const styleCode = (s: string) => STYLE_CODE[s] ?? 0;

const DIST_START = 3.6; // планета чуть больше экрана телефона
const DIST_MIN = 1.3;
const DIST_MAX = 7.5; // целиком видна даже на узком телефоне
const BUILDING_SCALE = 0.075;

export class PlanetView {
  readonly cells: Cell[];
  onPickCell: (id: number) => void = () => {};
  onPickMemory: (id: string) => void = () => {};

  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private surface: THREE.Mesh;
  private surfaceMat: THREE.ShaderMaterial;
  private cloudMat: THREE.ShaderMaterial;
  private atmoMat: THREE.ShaderMaterial;
  private stars: THREE.Points;
  private cellTex: THREE.DataTexture;
  private sun = new THREE.DirectionalLight('#fff4e6', 2);
  private hemi = new THREE.HemisphereLight('#cfd8ff', '#3a2a6a', 0.6);
  private buildings = new THREE.Group();
  private ticks: ((t: number) => void)[] = [];
  private memoryKey = '';
  private selected = -1;
  private clock = new THREE.Clock();
  private sky = { day: 1, gold: 0 };
  private fly: { from: THREE.Vector3; to: THREE.Vector3; t: number } | null = null;
  private running = true;

  constructor(private host: HTMLElement) {
    this.cells = buildGrid();
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setClearColor(0x000000, 0);
    host.append(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(40, 1, 0.01, 200);
    this.camera.position.set(0, 0.35, 1).normalize().multiplyScalar(DIST_START);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enablePan = false;
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = DIST_MIN;
    this.controls.maxDistance = DIST_MAX;
    this.controls.zoomSpeed = 0.8;
    this.controls.minPolarAngle = 0.05;
    this.controls.maxPolarAngle = Math.PI - 0.05;
    this.controls.addEventListener('start', () => (this.fly = null));

    // Данные секторов для шейдера: 128×2 RGBA.
    const data = new Uint8Array(128 * 2 * 4);
    this.cellTex = new THREE.DataTexture(data, 128, 2, THREE.RGBAFormat);
    this.cellTex.needsUpdate = true;

    this.surfaceMat = new THREE.ShaderMaterial({
      vertexShader: SURFACE_VERT,
      fragmentShader: SURFACE_FRAG,
      uniforms: {
        uSun: { value: new THREE.Vector3(0, 0, 1) },
        uDay: { value: 1 },
        uGold: { value: 0 },
        uTime: { value: 0 },
        uMode: { value: 0 },
        uCells: { value: this.cellTex },
        uTerrain: { value: bakeTerrain(this.renderer) },
      },
    });
    this.surface = new THREE.Mesh(buildSurface(this.cells), this.surfaceMat);
    this.scene.add(this.surface);

    this.cloudMat = new THREE.ShaderMaterial({
      defines: { FBM_OCTAVES: 4 }, // облака мягкие, лишние октавы шума не нужны
      vertexShader: CLOUD_VERT,
      fragmentShader: CLOUD_FRAG,
      uniforms: { uSun: this.surfaceMat.uniforms.uSun, uTime: this.surfaceMat.uniforms.uTime, uGold: this.surfaceMat.uniforms.uGold },
      transparent: true,
      depthWrite: false,
    });
    const clouds = new THREE.Mesh(new THREE.SphereGeometry(1.022, 96, 64), this.cloudMat);
    clouds.renderOrder = 2;
    this.scene.add(clouds);

    this.atmoMat = new THREE.ShaderMaterial({
      vertexShader: ATMO_VERT,
      fragmentShader: ATMO_FRAG,
      uniforms: { uSun: this.surfaceMat.uniforms.uSun, uDay: this.surfaceMat.uniforms.uDay, uGold: this.surfaceMat.uniforms.uGold },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.BackSide,
    });
    const atmo = new THREE.Mesh(new THREE.SphereGeometry(1.09, 64, 48), this.atmoMat);
    atmo.renderOrder = 3;
    this.scene.add(atmo);

    this.stars = makeStars();
    this.scene.add(this.stars, this.sun, this.hemi, this.buildings);

    this.setupPicking();
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    // Стартовое приближение: планета на четверть больше короткой стороны экрана — и на телефоне, и на компьютере.
    const half = Math.atan(Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * Math.min(1, this.camera.aspect));
    const start = 1 / Math.sin(Math.min(1.2, Math.atan(1.25 * Math.tan(half))));
    this.camera.position.setLength(THREE.MathUtils.clamp(start, DIST_MIN + 0.2, DIST_START));
    document.addEventListener('visibilitychange', () => {
      this.running = document.visibilityState === 'visible';
      if (this.running) this.loop();
    });
    this.loop();
  }

  setSky(day: number, gold: number): void {
    this.sky = { day, gold };
  }

  setMode(mode: 'sectors' | 'clean'): void {
    this.surfaceMat.uniforms.uMode.value = mode === 'sectors' ? 0 : 1;
  }

  paintCells(paint: CellPaint[]): void {
    const d = this.cellTex.image.data as Uint8Array;
    paint.forEach((p, i) => {
      const c = new THREE.Color(p.color ?? '#ffffff');
      d[i * 4] = c.r * 255;
      d[i * 4 + 1] = c.g * 255;
      d[i * 4 + 2] = c.b * 255;
      d[i * 4 + 3] = p.color ? 255 : 0;
      const o = (128 + i) * 4;
      d[o] = (p.style / 4) * 255;
      d[o + 1] = i === this.selected ? 255 : 0;
      d[o + 2] = p.locked ? 255 : 0;
      d[o + 3] = p.awaiting ? 255 : 0;
    });
    this.cellTex.needsUpdate = true;
  }

  select(id: number): void {
    const d = this.cellTex.image.data as Uint8Array;
    if (this.selected >= 0) d[(128 + this.selected) * 4 + 1] = 0;
    this.selected = id;
    if (id >= 0) d[(128 + id) * 4 + 1] = 255;
    this.cellTex.needsUpdate = true;
  }

  setMemories(pins: MemoryPin[]): void {
    const key = pins.map((p) => p.id + p.theme).join(',');
    if (key === this.memoryKey) return;
    this.memoryKey = key;
    this.buildings.clear();
    this.ticks = [];
    const bySector = new Map<number, MemoryPin[]>();
    for (const p of pins) bySector.set(p.sector, [...(bySector.get(p.sector) ?? []), p]);
    for (const [sector, list] of bySector) {
      const cell = this.cells[sector];
      if (!cell) continue;
      const n = cell.center;
      const up = Math.abs(n.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
      const u = new THREE.Vector3().crossVectors(up, n).normalize();
      const v = new THREE.Vector3().crossVectors(n, u);
      list.forEach((pin, i) => {
        const { group, tick } = makeBuilding(pin.theme);
        const ring = list.length === 1 ? 0 : 0.075;
        const a = (i / list.length) * Math.PI * 2 + sector;
        const pos = n.clone().addScaledVector(u, Math.cos(a) * ring).addScaledVector(v, Math.sin(a) * ring).normalize();
        group.position.copy(pos).multiplyScalar(0.998);
        group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), pos);
        group.rotateY(a);
        group.scale.setScalar(BUILDING_SCALE * (list.length > 3 ? 0.8 : 1));
        group.userData.memoryId = pin.id;
        group.traverse((o) => (o.userData.memoryId = pin.id));
        this.buildings.add(group);
        if (tick) this.ticks.push(tick);
      });
    }
  }

  /** Положение центра сектора на странице — для эффектов поверх. null, если сектор на обратной стороне. */
  screenOf(id: number): { x: number; y: number } | null {
    const c = this.cells[id];
    if (!c) return null;
    const p = c.center.clone();
    if (p.dot(this.camera.position.clone().normalize()) < 0.15) return null;
    p.project(this.camera);
    const r = this.renderer.domElement.getBoundingClientRect();
    return { x: r.left + scrollX + ((p.x + 1) / 2) * r.width, y: r.top + scrollY + ((1 - p.y) / 2) * r.height };
  }

  /** Плавно повернуть камеру к сектору, не меняя приближения. */
  flyTo(id: number): void {
    const c = this.cells[id];
    if (!c) return;
    const dist = this.camera.position.length();
    // Камеру ставим чуть «ниже» сектора: так он оказывается в верхней части экрана, над нижним листом.
    const n = c.center;
    const up = new THREE.Vector3(0, 1, 0).addScaledVector(n, -n.y);
    // Нужен угол φ на сфере, под которым сектор виден из камеры на угол β от центра экрана:
    // tan β = sin φ / (d − cos φ). Решаем простыми итерациями.
    const beta = THREE.MathUtils.degToRad(this.camera.fov / 2) * 0.48;
    let tilt = 0;
    for (let i = 0; i < 12; i++) tilt = Math.asin(THREE.MathUtils.clamp(Math.tan(beta) * (dist - Math.cos(tilt)), -1, 1));
    const to = (up.lengthSq() < 1e-4 ? n.clone() : n.clone().multiplyScalar(Math.cos(tilt)).addScaledVector(up.normalize(), -Math.sin(tilt)))
      .normalize()
      .multiplyScalar(dist);
    this.fly = { from: this.camera.position.clone(), to, t: 0 };
  }

  /** Кадр для обложки: планета целиком и сдвинута вправо, слева место под название. */
  posterFrame(): void {
    this.camera.position.setLength(3.9);
    const w = this.host.clientWidth || innerWidth;
    const h = this.host.clientHeight || innerHeight;
    this.camera.setViewOffset(w, h, -w * 0.2, 0, w, h);
  }

  zoomBy(k: number): void {
    const d = THREE.MathUtils.clamp(this.camera.position.length() * k, DIST_MIN, DIST_MAX);
    this.camera.position.setLength(d);
  }

  private setupPicking(): void {
    const el = this.renderer.domElement;
    const ray = new THREE.Raycaster();
    let down: { x: number; y: number; t: number } | null = null;
    el.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY, t: performance.now() }));
    el.addEventListener('pointerup', (e) => {
      if (!down) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      const quick = performance.now() - down.t < 450;
      down = null;
      if (moved > 8 || !quick) return; // это было вращение, а не касание
      const r = el.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, this.camera);
      const hitB = ray.intersectObject(this.buildings, true)[0];
      if (hitB?.object.userData.memoryId) return this.onPickMemory(hitB.object.userData.memoryId);
      const hit = ray.intersectObject(this.surface, false)[0];
      if (!hit?.face) return;
      const attr = this.surface.geometry.getAttribute('cellId');
      this.onPickCell(Math.round(attr.getX(hit.face.a)));
    });
  }

  private resize(): void {
    const w = this.host.clientWidth || innerWidth;
    const h = this.host.clientHeight || innerHeight;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.camera.aspect = w / h;
    // На узком экране чуть шире угол, чтобы отдалённая планета помещалась.
    this.camera.fov = w < h ? 44 : 38;
    this.camera.updateProjectionMatrix();
  }

  private loop = (): void => {
    if (!this.running) return;
    requestAnimationFrame(this.loop);
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const t = this.clock.elapsedTime;

    if (this.fly) {
      this.fly.t = Math.min(1, this.fly.t + dt / 0.7);
      const k = 1 - (1 - this.fly.t) ** 3;
      const len = this.fly.from.length();
      this.camera.position.copy(this.fly.from).lerp(this.fly.to, k).setLength(len);
      if (this.fly.t >= 1) this.fly = null;
    }
    // Чем ближе камера, тем медленнее вращение — палец «держит» поверхность.
    const dist = this.camera.position.length();
    this.controls.rotateSpeed = THREE.MathUtils.clamp((dist - 1) * 0.9, 0.18, 1);
    this.controls.update();

    // Солнце в системе координат камеры: днём спереди-слева, ночью за планетой, на закате сбоку.
    const { day, gold } = this.sky;
    const thetaDay = THREE.MathUtils.lerp(0.22, 0.42, gold) * Math.PI;
    // sqrt: на середине заката солнце уже сбоку — граница дня и ночи видна прямо на планете
    const theta = THREE.MathUtils.lerp(0.96 * Math.PI, thetaDay, Math.sqrt(day));
    const local = new THREE.Vector3(-Math.sin(theta), 0.38, Math.cos(theta)).normalize();
    const sunW = local.applyQuaternion(this.camera.quaternion);
    this.surfaceMat.uniforms.uSun.value.copy(sunW);
    this.surfaceMat.uniforms.uDay.value = day;
    this.surfaceMat.uniforms.uGold.value = gold;
    this.surfaceMat.uniforms.uTime.value = t;
    this.sun.position.copy(sunW).multiplyScalar(5);
    this.sun.intensity = 0.25 + 2.2 * Math.max(0, day * 0.9 + 0.1);
    this.sun.color.set(gold > 0.01 ? '#ffc08a' : '#fff4e6').lerp(new THREE.Color('#fff4e6'), 1 - gold);
    this.hemi.intensity = 0.35 + 0.45 * day;
    setNight(1 - day);
    (this.stars.material as THREE.PointsMaterial).opacity = 0.35 + 0.65 * (1 - day);
    for (const f of this.ticks) f(t);

    this.renderer.render(this.scene, this.camera);
  };
}

function buildSurface(cells: Cell[], k = 6): THREE.BufferGeometry {
  // Каждая ячейка — веер треугольников «центр, угол, следующий угол», каждый мелко поделён и выпрямлен на сферу.
  // rim: 0 в центре ячейки, 1 на её краю — по нему шейдер рисует границы.
  const pos: number[] = [];
  const cellIds: number[] = [];
  const rims: number[] = [];
  const P = new THREE.Vector3();
  for (const cell of cells) {
    const C = cell.center;
    for (let c = 0; c < cell.corners.length; c++) {
      const A = cell.corners[c];
      const B = cell.corners[(c + 1) % cell.corners.length];
      const vert = (i: number, j: number) => {
        // барицентрические координаты: i шагов к A, j к B
        const a = i / k, b = j / k, w = 1 - a - b;
        P.set(0, 0, 0).addScaledVector(C, w).addScaledVector(A, a).addScaledVector(B, b).normalize();
        pos.push(P.x, P.y, P.z);
        cellIds.push(cell.id);
        rims.push(a + b);
      };
      for (let i = 0; i < k; i++) {
        for (let j = 0; j < k - i; j++) {
          vert(i, j);
          vert(i + 1, j);
          vert(i, j + 1);
          if (j < k - i - 1) {
            vert(i + 1, j);
            vert(i + 1, j + 1);
            vert(i, j + 1);
          }
        }
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('cellId', new THREE.Float32BufferAttribute(cellIds, 1));
  g.setAttribute('rim', new THREE.Float32BufferAttribute(rims, 1));
  g.computeBoundingSphere();
  return g;
}

/** Рисует карту поверхности (цвет + суша/города) в текстуру 2048×1024 один раз. */
function bakeTerrain(renderer: THREE.WebGLRenderer): THREE.Texture {
  const rt = new THREE.WebGLRenderTarget(2048, 1024, {
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
  });
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ vertexShader: BAKE_VERT, fragmentShader: BAKE_FRAG })));
  renderer.setRenderTarget(rt);
  renderer.render(scene, new THREE.Camera());
  renderer.setRenderTarget(null);
  rt.texture.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  return rt.texture;
}

function makeStars(): THREE.Points {
  const n = 1400;
  const pos = new Float32Array(n * 3);
  const col = new Float32Array(n * 3);
  const tint = [new THREE.Color('#ffffff'), new THREE.Color('#d9c8ff'), new THREE.Color('#ffe3f4'), new THREE.Color('#bfe9ff')];
  for (let i = 0; i < n; i++) {
    const v = new THREE.Vector3().randomDirection().multiplyScalar(40 + Math.random() * 30);
    pos.set([v.x, v.y, v.z], i * 3);
    const c = tint[i % tint.length];
    col.set([c.r, c.g, c.b], i * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return new THREE.Points(g, new THREE.PointsMaterial({ size: 1.6, sizeAttenuation: false, vertexColors: true, transparent: true, depthWrite: false }));
}
