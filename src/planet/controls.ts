// Управление планетой «как мячом в руке»: палец тащит поверхность, ось поворота всегда перпендикулярна движению
// пальца. В OrbitControls ось привязана к полюсам, поэтому диагональный жест закручивал планету вокруг
// «чужой» оси, а у полюсов она упиралась. Здесь камера свободно облетает центр планеты: поворот хранится
// кватернионом, жест — поворот в системе камеры, так что прямой жест крутит планету вокруг одной неизменной оси.
import * as THREE from 'three';

const Z = new THREE.Vector3(0, 0, 1);
const INERTIA_DECAY = 4.5; // как быстро гаснет докрутка после отпускания, 1/с
const ZOOM_EASE = 12; // плавность приближения кнопками и колесом, 1/с
const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const AUTO_SPEED = 0.03; // авто-вращение, рад/с: оборот примерно за 3.5 минуты
const AUTO_IDLE = 5; // через сколько секунд после касания авто-вращение возвращается

/**
 * Наклон взгляда у поверхности: с орбиты камера смотрит в центр планеты, а при приближении плавно
 * поднимает взгляд к горизонту — видно рельеф сбоку, дымку и облака на горизонте.
 */
export function tiltFor(dist: number): number {
  return (1 - THREE.MathUtils.smoothstep(dist, 1.06, 1.5)) * 1.0;
}

export class GlobeControls {
  /** Поворот камеры вокруг центра планеты; камера смотрит в центр. */
  readonly q = new THREE.Quaternion();
  dist: number;
  private targetDist: number;
  /** Пользователь начал крутить или щипать — полёт к сектору отменяется. */
  onStart: () => void = () => {};

  private pointers = new Map<number, { x: number; y: number }>();
  private pinch: { spread: number; alt: number } | null = null;
  private velocity = new THREE.Vector3(); // ось в системе камеры × угловая скорость, рад/с
  private lastMoveAt = 0;
  private fly: { from: THREE.Quaternion; to: THREE.Quaternion; t: number; time: number } | null = null;
  private tmpQ = new THREE.Quaternion();
  private tmpV = new THREE.Vector3();
  private idle = AUTO_IDLE;
  /** Авто-вращение включено в настройках. */
  autoRotate = true;
  /** Временно не вращать сами (выбран сектор). */
  hold = false;
  /** Радиус поверхности под точкой (с рельефом) — камера не опускается под горы. */
  surfaceRadius: (dir: THREE.Vector3) => number = () => 1;

  constructor(
    private camera: THREE.PerspectiveCamera,
    private el: HTMLElement,
    dist: number,
    readonly minDist: number,
    readonly maxDist: number,
  ) {
    this.dist = this.targetDist = dist;
    el.addEventListener('pointerdown', this.down);
    el.addEventListener('pointermove', this.move);
    el.addEventListener('pointerup', this.up);
    el.addEventListener('pointercancel', this.up);
    el.addEventListener('wheel', this.wheel, { passive: false });
    this.apply();
  }

  /** Сразу повернуть камеру так, чтобы она смотрела на планету из точки dir. */
  lookFrom(dir: THREE.Vector3): void {
    this.q.setFromUnitVectors(Z, dir.clone().normalize());
    this.apply();
  }

  setDistance(d: number, smooth = false): void {
    this.targetDist = THREE.MathUtils.clamp(d, this.minDist, this.maxDist);
    if (!smooth) this.dist = this.targetDist;
    this.apply();
  }

  /** Приблизить/отдалить: высота над поверхностью умножается на k. */
  zoomAlt(k: number): void {
    this.idle = 0;
    this.setDistance(1 + (this.targetDist - 1) * k, true);
  }

  get goalDistance(): number {
    return this.targetDist;
  }

  /** Плавно повернуть к заданной ориентации (кубическое замедление). */
  animateTo(q: THREE.Quaternion, time = 0.7): void {
    this.velocity.set(0, 0, 0);
    this.fly = { from: this.q.clone(), to: q.clone(), t: 0, time };
  }

  get flying(): boolean {
    return this.fly !== null;
  }

  update(dt: number): void {
    if (this.fly) {
      const f = this.fly;
      f.t = Math.min(1, f.t + dt / f.time);
      const k = 1 - (1 - f.t) ** 3;
      this.q.slerpQuaternions(f.from, f.to, k);
      if (f.t >= 1) this.fly = null;
    } else if (!this.pointers.size) {
      const speed = this.velocity.length();
      if (speed > 1e-3) {
        this.rotateLocal(this.tmpV.copy(this.velocity).divideScalar(speed), speed * dt);
        this.velocity.multiplyScalar(Math.exp(-INERTIA_DECAY * dt));
      }
      this.idle += dt;
      // Авто-вращение: планета медленно поворачивается вокруг своей оси, плавно разгоняясь после касания.
      if (this.autoRotate && !this.hold && this.idle > AUTO_IDLE) {
        const ramp = Math.min(1, (this.idle - AUTO_IDLE) / 3);
        this.q.premultiply(this.tmpQ.setFromAxisAngle(Y, -AUTO_SPEED * ramp * dt * Math.min(1, (this.dist - 1) / 0.6))).normalize();
      }
    }
    // не ниже гор под камерой
    const floor = this.surfaceRadius(this.tmpV.copy(Z).applyQuaternion(this.q)) + 0.014;
    if (this.targetDist < floor) this.targetDist = floor;
    if (Math.abs(this.dist - this.targetDist) > 1e-4) {
      this.dist += (this.targetDist - this.dist) * (1 - Math.exp(-ZOOM_EASE * dt));
    }
    this.apply();
  }

  private apply(): void {
    GlobeControls.pose(this.q, this.dist, this.camera.position, this.camera.quaternion);
  }

  /** Положение и поворот камеры для ориентации q на расстоянии dist (с наклоном у поверхности). */
  static pose(q: THREE.Quaternion, dist: number, pos: THREE.Vector3, quat: THREE.Quaternion): void {
    pos.copy(Z).applyQuaternion(q).multiplyScalar(dist);
    quat.copy(q).multiply(new THREE.Quaternion().setFromAxisAngle(X, tiltFor(dist)));
  }

  get interacting(): boolean {
    return this.pointers.size > 0 || this.idle < 0.6;
  }

  /** Поворот вокруг оси, заданной в системе камеры. */
  private rotateLocal(axis: THREE.Vector3, angle: number): void {
    this.q.multiply(this.tmpQ.setFromAxisAngle(axis, angle)).normalize();
  }

  /** Сколько радиан поворота даёт один пиксель: точка под пальцем идёт вместе с пальцем. */
  private radPerPx(): number {
    const h = this.el.clientHeight || innerHeight;
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    // у поверхности взгляд наклонён к горизонту — земля под пальцем дальше, чем высота камеры
    const alt = (this.dist - 1) * (1 + tiltFor(this.dist) * 1.6);
    return (2 * Math.tan(fov / 2) * Math.max(alt, 0.025)) / h;
  }

  private drag(dx: number, dy: number, dtMs: number): void {
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return;
    // Палец вправо — поверхность едет вправо: камера поворачивается вокруг своей оси Y в обратную сторону.
    const axis = this.tmpV.set(dy, dx, 0).divideScalar(len);
    const angle = -len * this.radPerPx();
    this.rotateLocal(axis, angle);
    const v = axis.clone().multiplyScalar(angle / Math.max(dtMs / 1000, 0.008));
    this.velocity.lerp(v, 0.6);
  }

  private spread(): number {
    const [a, b] = [...this.pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  private mid(): { x: number; y: number } {
    let x = 0, y = 0;
    for (const p of this.pointers.values()) {
      x += p.x;
      y += p.y;
    }
    return { x: x / this.pointers.size, y: y / this.pointers.size };
  }

  private down = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    this.el.setPointerCapture?.(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.fly = null;
    this.velocity.set(0, 0, 0);
    this.idle = 0;
    this.lastMoveAt = performance.now();
    if (this.pointers.size === 2) this.pinch = { spread: this.spread(), alt: this.targetDist - 1 };
    this.onStart();
  };

  private move = (e: PointerEvent): void => {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    const before = this.mid();
    p.x = e.clientX;
    p.y = e.clientY;
    const after = this.mid();
    const now = performance.now();
    this.idle = 0;
    const dtMs = now - this.lastMoveAt;
    this.lastMoveAt = now;
    if (this.pinch && this.pointers.size === 2) {
      const s = this.spread();
      // щипок меняет высоту над поверхностью пропорционально — одинаково послушно и с орбиты, и у земли
      if (s > 10) this.setDistance(1 + (this.pinch.alt * this.pinch.spread) / s, true);
    }
    // Двумя пальцами середина жеста тоже крутит планету — щипок не «замораживает» её.
    this.drag(after.x - before.x, after.y - before.y, dtMs);
  };

  private up = (e: PointerEvent): void => {
    if (!this.pointers.delete(e.pointerId)) return;
    this.el.releasePointerCapture?.(e.pointerId);
    if (this.pointers.size < 2) this.pinch = null;
    // Палец остановился перед отпусканием — без докрутки.
    if (performance.now() - this.lastMoveAt > 90 || this.pointers.size) this.velocity.set(0, 0, 0);
  };

  private wheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.fly = null;
    this.idle = 0;
    this.zoomAlt(Math.exp(e.deltaY * 0.0012));
  };
}
