// Запекание мира в кубические карты (один раз, по грани за кадр — без подвисания на старте).
//  • data  (RGBA16F): r — высота (0 — уровень моря, <0 — дно), g — влажность, b — температура, a — реки.
//  • cpu   (RGBA8, маленькая): та же карта для процессора — выбор сектора лучом, расстановка деревьев и построек.
//  • cloud (RGBA8): формы облаков — кучевые, детали, перистые полосы, крупная «погодная» изменчивость.
//  • sky   (RGBA8): далёкие туманности и пыль.
// Кубическая карта вместо развёртки: нет шва и стянутых полюсов, плотность почти одинаковая по всей сфере.
import * as THREE from 'three';
import { NOISE, CUBE_DIR, COLOR } from './glsl';

/** Генератор мира. Тот же код и для большой карты, и для маленькой процессорной — данные совпадают. */
export const WORLD_FN = /* glsl */ `
// Вулканы — в постоянных местах: на суше это одинокие конусы с кратером, в океане — вулканические острова.
const vec3 VOLC0 = vec3(0.62, 0.18, 0.76);
const vec3 VOLC1 = vec3(-0.71, 0.34, 0.61);
const vec3 VOLC2 = vec3(0.12, -0.42, -0.9);
const vec3 VOLC3 = vec3(-0.35, -0.12, -0.93);
const vec3 VOLC4 = vec3(0.88, -0.3, -0.37);
float volcano(vec3 p, vec3 c, float r) {
  float d = acos(clamp(dot(p, normalize(c)), -1.0, 1.0)) / r;
  float cone = pow(max(1.0 - d, 0.0), 1.7);
  return cone - smoothstep(0.17, 0.05, d) * 0.45; // кратер на вершине
}
vec4 world(vec3 p) {
  // искривлённые координаты: материки не похожи на «пятна» шума
  vec3 w = vec3(fbmN(p * 1.4 + vec3(3.1, 0.0, 0.0), 4), fbmN(p * 1.4 + vec3(0.0, 7.7, 0.0), 4), fbmN(p * 1.4 + vec3(0.0, 0.0, 12.4), 4)) - 0.5;
  vec3 q = p + w * 0.42;
  // мелкие детали (qs) — почти без искривления: сильно искривлённый мелкий шум вытягивается в «струи»
  vec3 qs = p + w * 0.06;
  float cont = (fbmN(q * 1.05 + 17.0, 4) - 0.5) * 2.0;
  cont += (fbmN(q * 4.2 + 5.0, 2) - 0.5) * 0.3;
  cont += (fbmN(qs * 16.0 + 5.0, 4) - 0.5) * 0.16; // изрезанные берега, заливы, проливы
  float L = cont + 0.035;
  float landW = smoothstep(-0.03, 0.1, L);
  float inland = smoothstep(0.03, 0.35, L);
  // горные пояса вдоль «швов» плит
  float belt = smoothstep(0.5, 0.66, fbmN(p * 1.15 + 31.0, 4));
  float rid = ridgedN(p * 2.9 + w * 0.12 + 9.0, 6); // хребты почти без закрутки — иначе выходят «мраморные» разводы
  float mount = pow(rid, 1.5) * belt * smoothstep(0.0, 0.22, L);
  // широкие равнины: здесь нет ни холмов, ни мелких гряд — ровная низменность
  float plain = smoothstep(0.47, 0.6, fbmN(p * 1.6 + 77.0, 3)) * (1.0 - belt) * inland;
  float rough = 1.0 - plain * 0.9;
  float hills = fbmN(qs * 8.0 + 2.0, 5) - 0.5;
  // холмистые края с округлыми вершинами — между равнинами и горами
  float rolling = smoothstep(0.45, 0.62, fbmN(p * 2.1 + 23.0, 3)) * (1.0 - belt) * inland;
  float h = L * 1.25;
  // мелкие хребты: горы — «смятые» гряды с острыми гребнями, а не гладкие холмы
  float crumple = pow(ridgedN(qs * 11.0 + 6.0, 4), 2.0);
  h += landW * (hills * (0.16 + rolling * 0.22) * rough + mount * (0.8 + crumple * 0.6) + ridgedN(qs * 6.0 + 2.0, 4) * 0.08 * inland * rough
       + crumple * 0.12 * inland * rough * smoothstep(0.35, 0.6, fbmN(p * 2.3 + 61.0, 3)));
  h = mix(h, 0.035 + max(h, 0.0) * 0.18, plain * 0.85);
  // плато с уступами и каньонами
  float plat = smoothstep(0.6, 0.68, fbmN(p * 2.0 + 51.0, 4)) * inland * (1.0 - belt * 0.8) * (1.0 - plain);
  float t = h * 5.0;
  float terr = (floor(t) + smoothstep(0.15, 0.85, fract(t))) / 5.0;
  h = mix(h, terr + 0.14, plat);
  float cn = abs(snoise(q * 4.5 + 13.0) + 0.25 * snoise(q * 13.0 + 3.0));
  float canyon = (1.0 - smoothstep(0.0, 0.07, cn)) * plat;
  h -= canyon * min(0.22, max(h - 0.03, 0.0) * 0.7); // каньон не прорезает плато до уровня моря
  // озёра: сначала пологая котловина (берег — луг, а не обрыв), в середине — вода
  float lakeN = fbmN(qs * 5.0 + 33.0, 4);
  float lakeOk = smoothstep(0.1, 0.3, L) * (1.0 - belt) * (1.0 - plat) * (1.0 - smoothstep(0.3, 0.5, h));
  h = mix(h, min(h, 0.03), smoothstep(0.6, 0.72, lakeN) * lakeOk);
  float lake = smoothstep(0.72, 0.78, lakeN) * lakeOk;
  h = mix(h, -0.05, lake);
  // архипелаги на мелководье
  float isl = smoothstep(0.66, 0.84, fbmN(p * 7.0 + 4.0, 5)) * smoothstep(-0.28, -0.03, L) * (1.0 - landW);
  h += isl * 0.34;
  // подводные хребты
  h += (1.0 - landW) * (ridgedN(p * 3.0 + 40.0, 4) - 0.45) * 0.16;
  float v = volcano(p, VOLC0, 0.07) + volcano(p, VOLC1, 0.06) + volcano(p, VOLC2, 0.075) + volcano(p, VOLC3, 0.05) + volcano(p, VOLC4, 0.065);
  h = max(h, -0.25) + v * (0.95 + crumple * 0.25);
  // влажность: у берегов и на равнинах выше, за горами — «дождевая тень»; влажный пояс у экватора,
  // сухие субтропики (там пустыни)
  float lat = abs(p.y);
  float coastal = 1.0 - smoothstep(0.0, 0.3, L);
  float m = fbmN(p * 1.7 + 71.0, 6) + coastal * 0.2 - smoothstep(0.25, 0.8, h) * 0.2
          + 0.16 * exp(-lat * lat * 45.0) - 0.2 * exp(-pow((lat - 0.38) * 6.0, 2.0)) + lake * 0.3;
  m = clamp((m - 0.26) * 1.6, 0.0, 1.0);
  // температура: широта, высота, немного шума — снег на пиках и полярные шапки
  float temp = 1.0 - pow(lat, 1.6) * 1.3 - max(h, 0.0) * 0.8 + (fbmN(p * 2.4 + 90.0, 4) - 0.5) * 0.45;
  // реки: извилистые нулевые линии шума, только на суше и в низинах. Нулевые линии бывают замкнутыми —
  // второй шум рвёт их на отрезки, у реки есть начало. Вода — узкая полоса, долина вокруг — широкая и пологая
  // (иначе выходит траншея с отвесными тёмными стенками).
  float rn = abs(snoise(q * 3.0 + 21.0) + 0.32 * snoise(q * 9.0 + 5.0));
  float riverOk = smoothstep(0.0, 0.035, L) * (1.0 - smoothstep(0.32, 0.55, h)) * smoothstep(0.28, 0.5, m) * (1.0 - plat * 0.6) * (1.0 - lake)
                * smoothstep(0.4, 0.52, fbmN(p * 2.6 + 19.0, 3));
  float valley = (1.0 - smoothstep(0.0, 0.16, rn)) * riverOk;
  float river = (1.0 - smoothstep(0.0, 0.028, rn)) * riverOk;
  h = mix(h, min(h, 0.012 + max(h, 0.0) * 0.4), valley * 0.75);
  return vec4(clamp(h, -1.0, 1.2), m, temp, river);
}
`;

const BAKE_VERT = /* glsl */ `
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const frag = (body: string, cpu = false) => /* glsl */ `
precision highp float;
uniform int uFace;
uniform float uSize;
${NOISE}
${CUBE_DIR}
${COLOR}
${body}
void main() {
  vec2 st = gl_FragCoord.xy / uSize * 2.0 - 1.0;
  vec3 p = cubeDir(uFace, st);
  vec4 c = bake(p);
  ${cpu ? 'c = vec4((c.r + 1.2) / 2.4, c.g, (c.b + 1.0) / 2.5, c.a);' : ''}
  gl_FragColor = c;
}
`;

const DATA_BODY = `${WORLD_FN}\nvec4 bake(vec3 p) { return world(p); }`;

const CLOUD_BODY = /* glsl */ `
vec4 bake(vec3 p) {
  vec3 w = vec3(fbmN(p * 2.0 + 3.0, 3), fbmN(p * 2.0 + 13.0, 3), fbmN(p * 2.0 + 23.0, 3)) - 0.5;
  vec3 q = p + w * 0.35;
  // кучевые: мягкая основа + «пухлые» шапки
  float base = fbmN(q * 3.2 + 1.0, 6) * 0.72 + (1.0 - abs(snoise(q * 7.0 + 3.0))) * 0.28;
  float detail = fbmN(q * 19.0 + 7.0, 4);
  // перистые: шум, растянутый вдоль параллелей и закрученный
  vec3 s = vec3(p.x * 2.5, p.y * 15.0, p.z * 2.5) + w * 3.0;
  float cirrus = fbmN(s + 40.0, 5);
  float cover = fbmN(p * 1.3 + 8.0, 4);
  return vec4(base, detail, cirrus, cover);
}
`;

const SKY_BODY = /* glsl */ `
vec4 bake(vec3 p) {
  // туманности: два тусклых облака газа (лиловое и бирюзовое) и тёмные пылевые прожилки
  float a = fbmN(p * 1.8 + 3.0, 7);
  float b = fbmN(p * 2.6 + 19.0, 6);
  float dust = ridgedN(p * 3.5 + 7.0, 5);
  float band = exp(-pow(dot(p, normalize(vec3(0.3, 0.85, -0.4))) * 2.6, 2.0)); // «млечный путь»
  vec3 col = hex(5113753.0) * pow(smoothstep(0.45, 0.85, a), 2.0) * 0.55
           + hex(1066884.0) * pow(smoothstep(0.5, 0.88, b), 2.0) * 0.35
           + hex(12938940.0) * pow(smoothstep(0.6, 0.9, a * b * 1.6), 2.0) * 0.25;
  col += vec3(0.05, 0.045, 0.07) * band * (0.4 + 0.6 * a);
  col *= 1.0 - 0.35 * smoothstep(0.6, 0.95, dust) * band * smoothstep(0.4, 0.7, a); // пыль — только поверх светлого газа
  return vec4(pow(col, vec3(1.0 / 2.2)), 1.0);
}
`;

interface Job {
  rt: THREE.WebGLCubeRenderTarget;
  mat: THREE.ShaderMaterial;
  face: number;
}

/** Данные мира на процессоре: высота, влажность, температура, реки в любой точке сферы. */
export class CpuWorld {
  constructor(readonly size: number, private faces: Uint8Array[]) {}

  /** [высота, влажность, температура, река] с билинейной интерполяцией. */
  sample(d: THREE.Vector3, out: number[] = [0, 0, 0, 0]): number[] {
    const ax = Math.abs(d.x), ay = Math.abs(d.y), az = Math.abs(d.z);
    let face: number, sc: number, tc: number, ma: number;
    if (ax >= ay && ax >= az) {
      ma = ax;
      if (d.x > 0) (face = 0), (sc = -d.z), (tc = -d.y);
      else (face = 1), (sc = d.z), (tc = -d.y);
    } else if (ay >= az) {
      ma = ay;
      if (d.y > 0) (face = 2), (sc = d.x), (tc = d.z);
      else (face = 3), (sc = d.x), (tc = -d.z);
    } else {
      ma = az;
      if (d.z > 0) (face = 4), (sc = d.x), (tc = -d.y);
      else (face = 5), (sc = -d.x), (tc = -d.y);
    }
    const N = this.size;
    const x = Math.min(N - 1.001, Math.max(0, ((sc / ma + 1) / 2) * N - 0.5));
    const y = Math.min(N - 1.001, Math.max(0, ((tc / ma + 1) / 2) * N - 0.5));
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const buf = this.faces[face];
    // билинейно, без замыканий и массивов: функцию зовут тысячи раз за кадр, пока растут леса
    const i00 = (y0 * N + x0) * 4, i10 = i00 + 4, i01 = i00 + N * 4, i11 = i01 + 4;
    const w00 = ((1 - fx) * (1 - fy)) / 255, w10 = (fx * (1 - fy)) / 255, w01 = ((1 - fx) * fy) / 255, w11 = (fx * fy) / 255;
    for (let c = 0; c < 4; c++) out[c] = buf[i00 + c] * w00 + buf[i10 + c] * w10 + buf[i01 + c] * w01 + buf[i11 + c] * w11;
    out[0] = out[0] * 2.4 - 1.2;
    out[2] = out[2] * 2.5 - 1.0;
    return out;
  }

  height(d: THREE.Vector3): number {
    return this.sample(d, TMP)[0];
  }
}
const TMP = [0, 0, 0, 0];

export interface BakeSizes {
  data: number;
  cloud: number;
  sky: number;
  cpu: number;
}

/**
 * Запекает все карты по очереди: step() делает одну грань за вызов. Порядок: маленькая процессорная карта,
 * потом большая карта мира, облака, небо. Пока карты нет, сцена показывает то, что уже готово.
 */
export class WorldBake {
  data: THREE.WebGLCubeRenderTarget;
  cloud: THREE.WebGLCubeRenderTarget;
  sky: THREE.WebGLCubeRenderTarget;
  cpu: CpuWorld | null = null;
  readonly halfFloat: boolean;
  private cpuRT: THREE.WebGLCubeRenderTarget;
  private jobs: Job[] = [];
  private scene = new THREE.Scene();
  private quad: THREE.Mesh;
  private cam = new THREE.Camera();
  private done = new Set<THREE.WebGLCubeRenderTarget>();
  onReady: (what: 'cpu' | 'data' | 'cloud' | 'sky') => void = () => {};

  constructor(private renderer: THREE.WebGLRenderer, sizes: BakeSizes) {
    const ext = renderer.extensions;
    this.halfFloat = ext.has('EXT_color_buffer_float') || ext.has('EXT_color_buffer_half_float');
    const mk = (size: number, half: boolean) =>
      new THREE.WebGLCubeRenderTarget(size, {
        type: half ? THREE.HalfFloatType : THREE.UnsignedByteType,
        format: THREE.RGBAFormat,
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
      });
    this.cpuRT = mk(sizes.cpu, false);
    this.cpuRT.texture.generateMipmaps = false;
    this.cpuRT.texture.minFilter = THREE.NearestFilter;
    this.data = mk(sizes.data, this.halfFloat);
    this.cloud = mk(sizes.cloud, false);
    this.sky = mk(sizes.sky, false);
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
    const mat = (body: string, size: number, cpu = false) =>
      new THREE.ShaderMaterial({ vertexShader: BAKE_VERT, fragmentShader: frag(body, cpu), uniforms: { uFace: { value: 0 }, uSize: { value: size } }, depthTest: false, depthWrite: false });
    const queue = (rt: THREE.WebGLCubeRenderTarget, m: THREE.ShaderMaterial) => {
      for (let f = 0; f < 6; f++) this.jobs.push({ rt, mat: m, face: f });
    };
    queue(this.cpuRT, mat(DATA_BODY, sizes.cpu, true));
    queue(this.data, mat(DATA_BODY, sizes.data));
    queue(this.cloud, mat(CLOUD_BODY, sizes.cloud));
    queue(this.sky, mat(SKY_BODY, sizes.sky));
  }

  get pending(): boolean {
    return this.jobs.length > 0;
  }

  /** Одна грань за вызов. Возвращает true, пока есть работа. */
  step(): boolean {
    const job = this.jobs.shift();
    if (!job) return false;
    job.mat.uniforms.uFace.value = job.face;
    this.quad.material = job.mat;
    const prevTarget = this.renderer.getRenderTarget();
    const prevAuto = this.renderer.autoClear;
    this.renderer.autoClear = false;
    this.renderer.setRenderTarget(job.rt, job.face);
    this.renderer.render(this.scene, this.cam);
    this.renderer.setRenderTarget(prevTarget);
    this.renderer.autoClear = prevAuto;
    const last = !this.jobs.some((j) => j.rt === job.rt);
    if (last) {
      job.mat.dispose();
      this.done.add(job.rt);
      if (job.rt === this.cpuRT) void this.readCpu();
      else this.onReady(job.rt === this.data ? 'data' : job.rt === this.cloud ? 'cloud' : 'sky');
    }
    return this.jobs.length > 0;
  }

  private async readCpu(): Promise<void> {
    const N = this.cpuRT.width;
    const faces: Uint8Array[] = [];
    for (let f = 0; f < 6; f++) {
      const buf = new Uint8Array(N * N * 4);
      await this.renderer.readRenderTargetPixelsAsync(this.cpuRT, 0, 0, N, N, buf, f);
      faces.push(buf);
    }
    this.cpu = new CpuWorld(N, faces);
    this.cpuRT.dispose();
    this.onReady('cpu');
  }

  dispose(): void {
    this.data.dispose();
    this.cloud.dispose();
    this.sky.dispose();
    this.cpuRT.dispose();
    this.quad.geometry.dispose();
  }
}
