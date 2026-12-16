// 3D-сцена планеты. Сборка слоёв:
//   bake.ts        — процедурный мир в кубических картах (рельеф, влажность, температура, реки, облака, небо);
//   terrain.ts     — поверхность: LOD-квадродерево патчей поверх 122 секторов, PBR-шейдер суши и воды;
//   clouds.ts      — слои облаков и очаги погоды; atmosphere.ts — рассеяние света; space.ts — космос;
//   life.ts        — растения, камни, животные, птицы, деревни, монолиты, осадки; buildings.ts — постройки-воспоминания.
//   quality.ts     — два вида планеты («Высокий» и «Низкий») и адаптивное разрешение.
// Свет «привязан» к камере: как ни крути планету, день — это освещённая сторона перед глазами.
// Публичный интерфейс прежний: main.ts о новой графике ничего не знает.
import * as THREE from 'three';
import { buildGrid, type Cell } from './grid';
import { makeBuilding, setNight } from './buildings';
import { GlobeControls } from './controls';
import { WorldBake, type CpuWorld } from './bake';
import { Terrain, AMP } from './terrain';
import { makeAtmosphere } from './atmosphere';
import { makeCloudLayers, cloudUniforms, Weather } from './clouds';
import { Space } from './space';
import { Life } from './life';
import { PRESETS, detectQuality, savedChoice, FrameGovernor, type Quality } from './quality';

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
  color?: string; // цвет того, о ком воспоминание; гость его не знает
}

const STYLE_CODE: Record<string, number> = { glow: 0, crystal: 1, stripes: 2, dots: 3 };
export const styleCode = (s: string) => STYLE_CODE[s] ?? 0;

const DIST_START = 3.6; // планета чуть больше экрана телефона
const DIST_MIN = 1.03; // почти у самой земли (камера ещё и не опускается ниже гор)
const DIST_MAX = 7.5; // целиком видна даже на узком телефоне
const BUILDING_SCALE = 0.05;
const SUNSET = new THREE.Color(1, 0.58, 0.36);
const SUN_GOLD = new THREE.Color('#ffc08a');
const SUN_WHITE = new THREE.Color('#fff4e6');

export class PlanetView {
  readonly cells: Cell[];
  readonly quality: Quality;
  onPickCell: (id: number) => void = () => {};
  onPickMemory: (id: string) => void = () => {};
  /** Сектор, к которому камера повёрнута по выбору (-1 — человек с тех пор крутил планету сам). */
  focused = -1;

  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: GlobeControls;
  private bake: WorldBake;
  private cpu: CpuWorld | null = null;
  private u: Record<string, THREE.IUniform>;
  private cellTex: THREE.DataTexture;
  private terrain: Terrain;
  private clouds: THREE.Group;
  private atmo: THREE.Mesh;
  private space: Space;
  private weather: Weather;
  private life: Life | null = null;
  private governor: FrameGovernor;
  private sun = new THREE.DirectionalLight('#fff4e6', 2);
  private hemi = new THREE.HemisphereLight('#cfd8ff', '#3a2a6a', 0.6);
  private buildings = new THREE.Group();
  private ticks: ((t: number) => void)[] = [];
  private memoryKey = '';
  private pins: MemoryPin[] = [];
  private selected = -1;
  private last = performance.now();
  private elapsed = 0;
  private sky = { day: 1, gold: 0 };
  private running = true;
  // Причины паузы: пока печатают или открыт экран тестов, планета стоит — последний кадр остаётся на экране,
  // а размытие стеклянных панелей не пересчитывается каждый кадр (на телефоне это и давало лаги при наборе).
  private holds = new Set<string>();
  private raf = 0;
  private dataReady = false;
  private viewH = 1;
  private frameMs = 16;
  private tmp = new THREE.Vector3();
  private weatherAt = (d: THREE.Vector3) => this.weather.at(d);

  /** Контекст WebGL вернулся: планету нужно пересобрать перезапуском страницы. Когда — решает интерфейс. */
  onRestored: () => void = () => location.reload();

  constructor(private host: HTMLElement) {
    this.cells = buildGrid();
    // вид выбирается до создания рендерера: от него зависит сглаживание
    this.quality = PRESETS[savedChoice() ?? detectQuality()];
    const q = this.quality;
    this.renderer = new THREE.WebGLRenderer({ antialias: q.antialias, alpha: false, powerPreference: 'high-performance' });
    this.governor = new FrameGovernor(q, (dpr) => {
      this.renderer.setPixelRatio(dpr);
      this.resize();
    });
    this.renderer.setPixelRatio(this.governor.dpr);
    this.renderer.setClearColor(0x030208, 1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    host.append(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(40, 1, 0.002, 30);
    this.controls = new GlobeControls(this.camera, this.renderer.domElement, DIST_START, DIST_MIN, DIST_MAX);
    this.controls.lookFrom(new THREE.Vector3(0, 0.35, 1));
    this.controls.onStart = () => (this.focused = -1);
    this.controls.autoRotate = localStorage.getItem('pwAutoRotate') !== '0';

    // Данные секторов для шейдера: 128×2 RGBA.
    this.cellTex = new THREE.DataTexture(new Uint8Array(128 * 2 * 4), 128, 2, THREE.RGBAFormat);
    this.cellTex.needsUpdate = true;

    this.bake = new WorldBake(this.renderer, { data: q.dataSize, cloud: q.cloudSize, sky: q.skySize, cpu: q.cpuSize });
    this.u = {
      uData: { value: this.bake.data.texture },
      uCells: { value: this.cellTex },
      uSun: { value: new THREE.Vector3(0, 0, 1) },
      uSunColor: { value: new THREE.Color(1, 1, 1) },
      uDay: { value: 1 },
      uGold: { value: 0 },
      uTime: { value: 0 },
      uMode: { value: 0 },
      uTexel: { value: (Math.PI / 2) / q.dataSize },
      uFog: { value: 0.4 },
      uSites: { value: Array.from({ length: 24 }, () => new THREE.Vector4(0, 1, 0, 0)) },
      ...cloudUniforms(),
    };
    this.u.uCloud.value = this.bake.cloud.texture;

    this.terrain = new Terrain(this.cells, q, this.u);
    this.clouds = makeCloudLayers(this.u, q);
    this.atmo = makeAtmosphere(this.u, q.atmoSteps);
    this.space = new Space(this.bake.sky.texture, q.stars, q.animated);
    this.weather = new Weather(this.u, q.animated);
    for (const o of [this.terrain.mesh, this.clouds, this.atmo]) o.visible = false;
    this.scene.add(this.space.group, this.terrain.mesh, this.clouds, this.atmo, this.sun, this.hemi, this.buildings);

    this.bake.onReady = (what) => {
      if (what === 'data') {
        this.dataReady = true;
        this.terrain.mesh.visible = true;
        this.atmo.visible = true;
        this.host.classList.add('is-ready');
      }
      if (what === 'cloud') this.clouds.visible = true;
      if (what === 'sky') this.space.ready = 1;
      if (what === 'cpu') this.onCpu();
    };

    this.setupPicking();
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    // Стартовое приближение: планета на четверть больше короткой стороны экрана — и на телефоне, и на компьютере.
    const half = Math.atan(Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * Math.min(1, this.camera.aspect));
    const start = 1 / Math.sin(Math.min(1.2, Math.atan(1.25 * Math.tan(half))));
    this.controls.setDistance(THREE.MathUtils.clamp(start, 1.5, DIST_START));
    document.addEventListener('visibilitychange', () => {
      this.running = document.visibilityState === 'visible';
      if (this.running) this.start();
    });
    // Телефон может отобрать WebGL у свёрнутого приложения. Запечённые карты при этом пропадают —
    // надёжнее всего перезапустить страницу, когда контекст вернётся (состояние игры — на сервере).
    const canvas = this.renderer.domElement;
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.running = false;
    });
    canvas.addEventListener('webglcontextrestored', () => this.onRestored());
    this.start();
  }

  private onCpu(): void {
    this.cpu = this.bake.cpu;
    if (!this.cpu) return;
    const cpu = this.cpu;
    this.controls.surfaceRadius = (d) => 1 + AMP * Math.max(0, cpu.height(d));
    this.life = new Life(cpu, this.u, this.quality);
    this.scene.add(this.life.group);
    this.life.sites.forEach((s, i) => (this.u.uSites.value[i] as THREE.Vector4).set(s.dir.x, s.dir.y, s.dir.z, Math.cos(s.size * 1.6)));
    // постройки-воспоминания встают на рельеф
    this.memoryKey = '';
    this.setMemories(this.pins);
    this.precompile();
  }

  /**
   * Шейдеры собираются заранее, а не в тот кадр, когда объект впервые попал в кадр: иначе при первом
   * приближении к земле (леса, животные, дождь) планета на миг замирает. three компилирует только видимое —
   * поэтому на время сборки показываем всё.
   */
  private precompile(): void {
    const hidden: THREE.Object3D[] = [];
    this.scene.traverse((o) => {
      if (!o.visible) {
        hidden.push(o);
        o.visible = true;
      }
    });
    this.renderer.compileAsync(this.scene, this.camera).catch(() => {});
    for (const o of hidden) o.visible = false;
  }

  /** Остановить или продолжить отрисовку по причине reason ('typing', 'tests'); идёт, только когда причин нет. */
  pause(reason: string, on: boolean): void {
    const was = this.holds.size > 0;
    if (on) this.holds.add(reason);
    else this.holds.delete(reason);
    if (was && !this.holds.size) this.start();
  }

  get paused(): boolean {
    return this.holds.size > 0;
  }

  /** Запустить цикл кадров заново — ровно один: прежний запрос кадра отменяется. */
  private start(): void {
    cancelAnimationFrame(this.raf);
    this.last = performance.now();
    this.loop();
  }

  setSky(day: number, gold: number): void {
    this.sky = { day, gold };
  }

  setMode(mode: 'sectors' | 'clean'): void {
    this.u.uMode.value = mode === 'sectors' ? 0 : 1;
  }

  setAutoRotate(on: boolean): void {
    this.controls.autoRotate = on;
    localStorage.setItem('pwAutoRotate', on ? '1' : '0');
  }

  get autoRotate(): boolean {
    return this.controls.autoRotate;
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
    this.controls.hold = id >= 0; // пока выбран сектор, планета сама не уезжает
  }

  private surfaceR(d: THREE.Vector3): number {
    return 1 + AMP * Math.max(0, this.cpu?.height(d) ?? 0);
  }

  setMemories(pins: MemoryPin[]): void {
    this.pins = pins;
    const key = pins.map((p) => p.id + p.theme + p.color).join(',');
    if (key === this.memoryKey) return;
    this.memoryKey = key;
    this.buildings.clear(); // геометрия построек общая (шаблоны в buildings.ts) — её не выбрасываем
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
        const { group, tick } = makeBuilding(pin.theme, pin.color);
        const ring = list.length === 1 ? 0 : 0.06;
        const a = (i / list.length) * Math.PI * 2 + sector;
        const pos = n.clone().addScaledVector(u, Math.cos(a) * ring).addScaledVector(v, Math.sin(a) * ring).normalize();
        group.position.copy(pos).multiplyScalar(this.surfaceR(pos) - 0.001);
        // фасад — к югу, откуда обычно смотрит камера; лёгкий поворот, чтобы соседи не стояли строем
        const east = new THREE.Vector3().crossVectors(up, pos).normalize();
        group.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(east, pos, new THREE.Vector3().crossVectors(east, pos)));
        group.rotateY(Math.sin(a * 2.7) * 0.5);
        group.scale.setScalar(BUILDING_SCALE * (list.length > 3 ? 0.8 : 1));
        group.userData.memoryId = pin.id;
        group.traverse((o) => (o.userData.memoryId = pin.id));
        this.buildings.add(group);
        if (tick) this.ticks.push(tick);
      });
    }
  }

  /** Положение центра сектора на странице — для эффектов поверх. null, если сектор за горизонтом. */
  screenOf(id: number): { x: number; y: number } | null {
    const c = this.cells[id];
    if (!c) return null;
    const p = c.center.clone().multiplyScalar(this.surfaceR(c.center));
    if (this.camera.position.clone().sub(p).dot(c.center) <= 0) return null;
    p.project(this.camera);
    if (p.z > 1 || Math.abs(p.x) > 1.2 || Math.abs(p.y) > 1.2) return null;
    const r = this.renderer.domElement.getBoundingClientRect();
    return { x: r.left + scrollX + ((p.x + 1) / 2) * r.width, y: r.top + scrollY + ((1 - p.y) / 2) * r.height };
  }

  /** Куда на экране (NDC) попадёт точка P при ориентации q; null — за спиной камеры. */
  private projectWith(q: THREE.Quaternion, dist: number, P: THREE.Vector3): THREE.Vector2 | null {
    const pos = new THREE.Vector3(), quat = new THREE.Quaternion();
    GlobeControls.pose(q, dist, pos, quat);
    const c = P.clone().sub(pos).applyQuaternion(quat.invert());
    if (c.z > -1e-4) return null;
    const ty = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    return new THREE.Vector2(c.x / -c.z / (ty * this.camera.aspect), c.y / -c.z / ty);
  }

  /**
   * Плавно повернуть планету так, чтобы сектор оказался по центру экрана по горизонтали и на высоте yNdc
   * по вертикали (−1 низ, 0 середина, 1 верх; main.ts передаёт середину свободного от листа места).
   * Приближение не меняется. Учитывает наклон взгляда у поверхности: решаем численно (Ньютон, 2×2).
   */
  flyTo(id: number, yNdc = 0): void {
    const c = this.cells[id];
    if (!c) return;
    this.focused = id;
    const P = c.center.clone().multiplyScalar(this.surfaceR(c.center));
    const dist = this.controls.goalDistance;
    const goal = new THREE.Vector2(0, THREE.MathUtils.clamp(yNdc, -0.85, 0.85));
    const q = this.controls.q.clone();
    // начальное приближение: кратчайший поворот, чтобы камера смотрела на сектор сверху
    const from = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    q.premultiply(new THREE.Quaternion().setFromUnitVectors(from, c.center)).normalize();
    const rx = new THREE.Quaternion(), ry = new THREE.Quaternion();
    const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0);
    const eps = 0.002;
    for (let i = 0; i < 10; i++) {
      const f = this.projectWith(q, dist, P);
      if (!f) break;
      const err = f.clone().sub(goal);
      if (err.length() < 5e-4) break;
      const fx = this.projectWith(q.clone().multiply(rx.setFromAxisAngle(X, eps)), dist, P);
      const fy = this.projectWith(q.clone().multiply(ry.setFromAxisAngle(Y, eps)), dist, P);
      if (!fx || !fy) break;
      const j00 = (fx.x - f.x) / eps, j10 = (fx.y - f.y) / eps, j01 = (fy.x - f.x) / eps, j11 = (fy.y - f.y) / eps;
      const det = j00 * j11 - j01 * j10;
      if (Math.abs(det) < 1e-8) break;
      let ax = -(j11 * err.x - j01 * err.y) / det;
      let ay = -(-j10 * err.x + j00 * err.y) / det;
      const m = Math.hypot(ax, ay);
      if (m > 0.4) (ax *= 0.4 / m), (ay *= 0.4 / m);
      q.multiply(rx.setFromAxisAngle(X, ax)).multiply(ry.setFromAxisAngle(Y, ay)).normalize();
    }
    const ang = this.controls.q.angleTo(q);
    if (ang < 1e-3) return;
    this.controls.animateTo(q, THREE.MathUtils.clamp(0.45 + ang * 0.25, 0.45, 0.9));
  }

  /** Камера ещё летит к сектору. */
  get flying(): boolean {
    return this.controls.flying;
  }

  /** Кадр для обложки: планета целиком и сдвинута вправо, слева место под название. */
  posterFrame(): void {
    this.controls.setDistance(3.9);
    this.controls.autoRotate = false;
    const w = this.host.clientWidth || innerWidth;
    const h = this.host.clientHeight || innerHeight;
    this.camera.setViewOffset(w, h, -w * 0.2, 0, w, h);
  }

  zoomBy(k: number): void {
    this.controls.zoomAlt(k * k); // кнопки шагают по высоте над землёй
  }

  /** Для отладки и проверки бюджета: что сейчас рисуется. */
  stats(): Record<string, number | string> {
    const info = this.renderer.info;
    return {
      quality: this.quality.name,
      dpr: this.governor.dpr,
      frameMs: +this.frameMs.toFixed(1),
      patches: this.terrain.stats.patches,
      terrainTris: Math.round(this.terrain.stats.triangles),
      ...this.life?.stats(),
      drawCalls: info.render.calls,
      triangles: info.render.triangles,
      textures: info.memory.textures,
      geometries: info.memory.geometries,
      altitude: +(this.controls.dist - 1).toFixed(4),
    };
  }

  /** Луч из точки экрана (NDC) до поверхности с рельефом: марш по карте высот. */
  private rayHit(ndc: THREE.Vector2): THREE.Vector3 | null {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const o = ray.ray.origin, d = ray.ray.direction;
    const top = 1 + AMP * 1.25;
    const b = o.dot(d), cc = o.lengthSq() - top * top, disc = b * b - cc;
    if (disc < 0) return null;
    let t = Math.max(0, -b - Math.sqrt(disc));
    const tEnd = -b + Math.sqrt(disc);
    const p = new THREE.Vector3();
    for (let i = 0; i < 400 && t < tEnd; i++) {
      p.copy(o).addScaledVector(d, t);
      const r = p.length();
      const gap = r - this.surfaceR(p.clone().divideScalar(r));
      if (gap <= 0) return p.normalize();
      t += Math.max(gap * 0.6, 0.0002);
    }
    return null;
  }

  private nearestCell(dir: THREE.Vector3): number {
    let best = -1, bd = -2;
    for (const c of this.cells) {
      const v = c.center.dot(dir);
      if (v > bd) (bd = v), (best = c.id);
    }
    return best;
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
      if (moved > 8 || !quick || !this.dataReady) return; // это было вращение, а не касание
      const r = el.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, this.camera);
      const hitB = ray.intersectObject(this.buildings, true)[0];
      if (hitB?.object.userData.memoryId) return this.onPickMemory(hitB.object.userData.memoryId);
      const hit = this.rayHit(ndc);
      if (hit) this.onPickCell(this.nearestCell(hit));
    });
  }

  private resize(): void {
    const w = this.host.clientWidth || innerWidth;
    const h = this.host.clientHeight || innerHeight;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.viewH = h * this.renderer.getPixelRatio();
    this.camera.aspect = w / h;
    // На узком экране чуть шире угол, чтобы отдалённая планета помещалась.
    this.camera.fov = w < h ? 44 : 38;
    this.camera.updateProjectionMatrix();
    // новый размер стирает холст: на паузе дорисуем один кадр, чтобы не осталось пустоты
    if (this.holds.size && this.running) this.renderer.render(this.scene, this.camera);
  }

  private loop = (): void => {
    if (!this.running || this.holds.size) {
      this.raf = 0;
      return;
    }
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    const raw = (now - this.last) / 1000;
    this.last = now;
    const dt = Math.min(raw, 0.05);
    const t = (this.elapsed += dt);
    this.frameMs += (raw * 1000 - this.frameMs) * 0.05;
    this.governor.tick(raw);
    // мир печётся по грани за кадр: интерфейс не замирает на старте
    if (this.bake.pending) this.bake.step();

    this.controls.update(dt);
    const alt = this.controls.dist - this.surfaceR(this.tmp.copy(this.camera.position).normalize());
    // Ближняя плоскость следует за высотой: у земли нужна точность, с орбиты — дальность. Дальняя — всегда
    // за обратной стороной планеты с атмосферой: при отдалении она обязана ехать следом, иначе планета
    // «стирается» с краёв.
    const near = THREE.MathUtils.clamp(alt * 0.25, 0.0004, 0.05);
    const far = this.controls.dist + 2.5;
    if (Math.abs(near - this.camera.near) > this.camera.near * 0.1 || Math.abs(far - this.camera.far) > 0.02) {
      this.camera.near = near;
      this.camera.far = far;
      this.camera.updateProjectionMatrix();
    }

    // Солнце в системе координат камеры: днём спереди-слева, ночью за планетой, на закате сбоку.
    const { day, gold } = this.sky;
    const thetaDay = THREE.MathUtils.lerp(0.22, 0.42, gold) * Math.PI;
    const theta = THREE.MathUtils.lerp(0.96 * Math.PI, thetaDay, Math.sqrt(day));
    // у поверхности камера наклонена — солнце берём от «орбитальной» ориентации, чтобы свет не скакал
    const sunW = this.tmp.set(-Math.sin(theta), 0.38, Math.cos(theta)).normalize().applyQuaternion(this.controls.q);
    const u = this.u;
    u.uSun.value.copy(sunW);
    u.uDay.value = day;
    u.uGold.value = gold;
    u.uTime.value = t;
    u.uFog.value = 0.3 + 0.7 * gold;
    (u.uSunColor.value as THREE.Color).setRGB(1, 0.96, 0.9).lerp(SUNSET, gold * 0.8);
    this.sun.position.copy(sunW).multiplyScalar(5);
    this.sun.intensity = 0.25 + 2.2 * Math.max(0, day * 0.9 + 0.1);
    this.sun.color.copy(SUN_GOLD).lerp(SUN_WHITE, 1 - gold);
    this.hemi.intensity = 0.35 + 0.45 * day;
    setNight(1 - day);
    for (const f of this.ticks) f(t);

    this.weather.update(t, dt);
    this.terrain.update(this.camera, this.viewH);
    this.life?.update(this.camera, alt, this.weather.wind, this.weatherAt);
    this.space.update(t, this.renderer.getPixelRatio(), this.camera);
    this.renderer.render(this.scene, this.camera);
  };

  dispose(): void {
    this.running = false;
    this.terrain.dispose();
    this.bake.dispose();
    this.space.dispose();
    this.life?.dispose();
    this.clouds.traverse((o) => {
      (o as THREE.Mesh).geometry?.dispose();
      ((o as THREE.Mesh).material as THREE.Material | undefined)?.dispose();
    });
    this.atmo.geometry.dispose();
    (this.atmo.material as THREE.Material).dispose();
    this.cellTex.dispose();
    this.renderer.dispose();
  }
}
