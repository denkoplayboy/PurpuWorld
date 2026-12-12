// Постройки-воспоминания. Каждая собрана из простых фигур, «вверх» — ось +Y, высота около 1.
// tick(t) — маленькая анимация (мельница крутится, шар покачивается). Окна и фонари — общий
// светящийся материал, его яркость растёт ночью.
import * as THREE from 'three';

const mat = (color: string, extra: THREE.MeshStandardMaterialParameters = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0, flatShading: true, ...extra });

export const M = {
  cream: mat('#fff1e0'),
  coral: mat('#ff7a8a'),
  lilac: mat('#b9a2ff'),
  mint: mat('#7fe0b8'),
  leaf: mat('#5fbf7a'),
  gold: mat('#ffcf6a', { metalness: 0.3, roughness: 0.4 }),
  wood: mat('#c98b5a'),
  ink: mat('#4a3b6b'),
  stone: mat('#a99cc9'),
  glow: new THREE.MeshStandardMaterial({ color: '#ffe3a0', emissive: '#ffcf6a', emissiveIntensity: 0.2, flatShading: true }),
  crystal: new THREE.MeshStandardMaterial({ color: '#d9c8ff', emissive: '#9b7bff', emissiveIntensity: 0.25, roughness: 0.15, metalness: 0.1, flatShading: true, transparent: true, opacity: 0.92 }),
  beam: new THREE.MeshBasicMaterial({ color: '#fff2b8', transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
};

/** Яркость окон и фонарей: днём чуть-чуть, ночью ярко. */
export function setNight(night: number): void {
  M.glow.emissiveIntensity = 0.15 + night * 1.6;
  M.crystal.emissiveIntensity = 0.25 + night * 1.1;
  M.beam.opacity = night * 0.35;
}

type Tick = (t: number) => void;
interface Built {
  group: THREE.Group;
  tick?: Tick;
}

function mesh(geo: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
  const o = new THREE.Mesh(geo, m);
  o.position.set(x, y, z);
  return o;
}
const cyl = (rt: number, rb: number, h: number, seg = 10) => new THREE.CylinderGeometry(rt, rb, h, seg);
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);

function cafe(): Built {
  const g = new THREE.Group();
  g.add(mesh(cyl(0.42, 0.45, 0.55, 12), M.cream, 0, 0.28, 0));
  // полосатый навес: чередуем конусы двух цветов
  for (let i = 0; i < 2; i++) g.add(mesh(new THREE.ConeGeometry(0.62 - i * 0.18, 0.32, 12), i ? M.cream : M.coral, 0, 0.7 + i * 0.16, 0));
  g.add(mesh(new THREE.SphereGeometry(0.07, 8, 6), M.gold, 0, 1.02, 0));
  g.add(mesh(box(0.22, 0.2, 0.05), M.glow, 0, 0.32, 0.44));
  g.add(mesh(cyl(0.16, 0.16, 0.04), M.wood, 0.62, 0.3, 0.2), mesh(cyl(0.03, 0.03, 0.3, 6), M.wood, 0.62, 0.15, 0.2));
  return { group: g };
}

function house(): Built {
  const g = new THREE.Group();
  g.add(mesh(box(0.75, 0.55, 0.65), M.cream, 0, 0.28, 0));
  const roof = mesh(new THREE.ConeGeometry(0.62, 0.45, 4), M.coral, 0, 0.78, 0);
  roof.rotation.y = Math.PI / 4;
  g.add(roof, mesh(box(0.12, 0.25, 0.12), M.ink, 0.22, 0.85, 0));
  g.add(mesh(box(0.16, 0.16, 0.04), M.glow, -0.16, 0.32, 0.34), mesh(box(0.16, 0.26, 0.04), M.wood, 0.16, 0.13, 0.34));
  g.add(mesh(cyl(0.015, 0.015, 0.5, 5), M.ink, -0.25, 1.15, 0));
  const flag = mesh(box(0.2, 0.12, 0.01), M.lilac, -0.15, 1.33, 0);
  g.add(flag);
  return { group: g, tick: (t) => (flag.rotation.y = Math.sin(t * 3) * 0.4) };
}

function balloon(): Built {
  const g = new THREE.Group();
  const lift = new THREE.Group();
  const ball = mesh(new THREE.SphereGeometry(0.42, 12, 10), M.lilac, 0, 1.05, 0);
  ball.scale.y = 1.15;
  lift.add(ball, mesh(new THREE.SphereGeometry(0.25, 10, 8), M.coral, 0, 1.38, 0));
  lift.add(mesh(box(0.26, 0.2, 0.26), M.wood, 0, 0.35, 0));
  for (const [x, z] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const rope = mesh(cyl(0.01, 0.01, 0.42, 4), M.ink, x * 0.12, 0.62, z * 0.12);
    lift.add(rope);
  }
  lift.add(mesh(new THREE.SphereGeometry(0.05, 6, 5), M.glow, 0, 0.5, 0));
  g.add(lift, mesh(cyl(0.18, 0.22, 0.06), M.stone, 0, 0.03, 0));
  return { group: g, tick: (t) => (lift.position.y = 0.06 + Math.sin(t * 1.4) * 0.06) };
}

function gramophone(): Built {
  const g = new THREE.Group();
  g.add(mesh(box(0.7, 0.25, 0.7), M.wood, 0, 0.13, 0));
  const disc = mesh(cyl(0.3, 0.3, 0.03, 16), M.ink, 0, 0.28, 0);
  g.add(disc, mesh(cyl(0.02, 0.02, 0.5, 5), M.gold, 0.25, 0.5, -0.2));
  const horn = mesh(new THREE.ConeGeometry(0.32, 0.55, 14, 1, true), M.gold, 0.1, 0.85, -0.05);
  horn.rotation.z = -2.2;
  g.add(horn, mesh(new THREE.SphereGeometry(0.06, 6, 5), M.glow, -0.25, 0.32, 0.25));
  return { group: g, tick: (t) => (disc.rotation.y = t * 2) };
}

function signpost(): Built {
  const g = new THREE.Group();
  g.add(mesh(cyl(0.04, 0.05, 1.3, 6), M.wood, 0, 0.65, 0));
  const arrows: [number, number, THREE.Material][] = [[1.15, 0.3, M.mint], [0.9, -1.2, M.coral], [0.65, 2.2, M.lilac]];
  for (const [y, rot, m] of arrows) {
    const a = new THREE.Group();
    a.add(mesh(box(0.5, 0.12, 0.04), m, 0.22, 0, 0));
    const tip = mesh(new THREE.ConeGeometry(0.1, 0.14, 3), m, 0.52, 0, 0);
    tip.rotation.z = -Math.PI / 2;
    a.add(tip);
    a.position.y = y;
    a.rotation.y = rot;
    g.add(a);
  }
  g.add(mesh(box(0.34, 0.24, 0.14), M.coral, 0.3, 0.12, 0.25), mesh(box(0.12, 0.04, 0.04), M.ink, 0.3, 0.26, 0.25));
  g.add(mesh(new THREE.SphereGeometry(0.05, 6, 5), M.glow, 0, 1.32, 0));
  return { group: g };
}

function tree(): Built {
  const g = new THREE.Group();
  g.add(mesh(cyl(0.07, 0.11, 0.6, 6), M.wood, 0, 0.3, 0));
  const crown = new THREE.Group();
  for (const [x, y, z, r, m] of [[0, 0.8, 0, 0.36, M.leaf], [0.2, 0.62, 0.1, 0.24, M.mint], [-0.2, 0.66, -0.08, 0.26, M.leaf], [0.05, 1.08, 0.05, 0.22, M.mint]] as const) {
    crown.add(mesh(new THREE.IcosahedronGeometry(r, 0), m, x, y, z));
  }
  g.add(crown);
  for (const [x, z] of [[0.25, 0.25], [-0.28, 0.18], [0.05, -0.3]]) g.add(mesh(new THREE.SphereGeometry(0.04, 6, 4), M.glow, x, 0.72, z));
  return { group: g, tick: (t) => (crown.rotation.z = Math.sin(t * 1.2) * 0.04) };
}

function windmill(): Built {
  const g = new THREE.Group();
  g.add(mesh(cyl(0.22, 0.36, 0.9, 8), M.cream, 0, 0.45, 0));
  g.add(mesh(new THREE.ConeGeometry(0.3, 0.32, 8), M.coral, 0, 1.06, 0));
  g.add(mesh(box(0.14, 0.18, 0.04), M.glow, 0, 0.4, 0.3));
  const blades = new THREE.Group();
  blades.position.set(0, 0.85, 0.3);
  for (let i = 0; i < 4; i++) {
    const b = mesh(box(0.1, 0.62, 0.02), M.lilac, 0, 0.32, 0);
    const arm = new THREE.Group();
    arm.add(b);
    arm.rotation.z = (i * Math.PI) / 2;
    blades.add(arm);
  }
  blades.add(mesh(new THREE.SphereGeometry(0.05, 6, 5), M.gold));
  g.add(blades);
  return { group: g, tick: (t) => (blades.rotation.z = t * 1.3) };
}

function cinema(): Built {
  const g = new THREE.Group();
  g.add(mesh(box(0.9, 0.6, 0.6), M.ink, 0, 0.3, 0));
  g.add(mesh(box(0.66, 0.36, 0.02), M.glow, 0, 0.34, 0.31));
  g.add(mesh(box(0.95, 0.16, 0.66), M.coral, 0, 0.68, 0));
  const lights: THREE.Mesh[] = [];
  for (let i = 0; i < 5; i++) {
    const l = mesh(new THREE.SphereGeometry(0.035, 6, 4), M.glow, -0.36 + i * 0.18, 0.68, 0.34);
    lights.push(l);
    g.add(l);
  }
  g.add(mesh(box(0.5, 0.18, 0.04), M.gold, 0, 0.88, 0.1));
  return { group: g, tick: (t) => lights.forEach((l, i) => l.scale.setScalar(0.8 + 0.4 * Math.max(0, Math.sin(t * 5 - i)))) };
}

function lighthouse(): Built {
  const g = new THREE.Group();
  for (let i = 0; i < 4; i++) g.add(mesh(cyl(0.26 - i * 0.035, 0.3 - i * 0.035, 0.26, 10), i % 2 ? M.coral : M.cream, 0, 0.13 + i * 0.26, 0));
  g.add(mesh(cyl(0.2, 0.2, 0.06, 10), M.ink, 0, 1.08, 0));
  g.add(mesh(new THREE.SphereGeometry(0.13, 10, 8), M.glow, 0, 1.2, 0));
  g.add(mesh(new THREE.ConeGeometry(0.2, 0.18, 10), M.coral, 0, 1.4, 0));
  const beam = new THREE.Group();
  beam.position.y = 1.2;
  const cone = mesh(new THREE.ConeGeometry(0.28, 1.4, 16, 1, true), M.beam, 0.7, 0, 0);
  cone.rotation.z = Math.PI / 2;
  beam.add(cone);
  g.add(beam);
  return { group: g, tick: (t) => (beam.rotation.y = t * 0.9) };
}

function crystal(): Built {
  const g = new THREE.Group();
  g.add(mesh(new THREE.TorusGeometry(0.26, 0.06, 6, 14), M.gold, 0, 0.08, 0).rotateX(Math.PI / 2));
  g.add(mesh(cyl(0.22, 0.28, 0.12, 8), M.stone, 0, 0.06, 0));
  const c = mesh(new THREE.OctahedronGeometry(0.34, 0), M.crystal, 0, 0.62, 0);
  c.scale.y = 1.5;
  g.add(c);
  return { group: g, tick: (t) => { c.rotation.y = t * 0.8; c.position.y = 0.62 + Math.sin(t * 1.6) * 0.04; } };
}

function gear(): Built {
  const g = new THREE.Group();
  g.add(mesh(box(0.5, 0.3, 0.3), M.stone, 0, 0.15, 0));
  const wheel = new THREE.Group();
  wheel.position.set(0, 0.72, 0);
  wheel.add(mesh(new THREE.TorusGeometry(0.3, 0.09, 6, 16), M.gold));
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const tooth = mesh(box(0.12, 0.12, 0.14), M.gold, Math.cos(a) * 0.42, Math.sin(a) * 0.42, 0);
    tooth.rotation.z = a;
    wheel.add(tooth);
  }
  wheel.add(mesh(cyl(0.08, 0.08, 0.16, 8), M.glow).rotateX(Math.PI / 2));
  g.add(wheel);
  return { group: g, tick: (t) => (wheel.rotation.z = -t * 0.7) };
}

function floatingStone(): Built {
  const g = new THREE.Group();
  const stone = mesh(new THREE.DodecahedronGeometry(0.3, 0), M.stone, 0, 0.75, 0);
  const ring = mesh(new THREE.TorusGeometry(0.5, 0.025, 4, 28), M.lilac, 0, 0.75, 0);
  ring.rotation.x = 1.2;
  const moon = mesh(new THREE.SphereGeometry(0.07, 8, 6), M.glow);
  g.add(stone, ring, moon, mesh(cyl(0.16, 0.22, 0.08, 8), M.stone, 0, 0.04, 0));
  return {
    group: g,
    tick: (t) => {
      stone.position.y = 0.75 + Math.sin(t * 1.3) * 0.06;
      stone.rotation.y = t * 0.4;
      moon.position.set(Math.cos(t) * 0.5, 0.75 + Math.sin(t) * 0.5 * Math.cos(1.2), Math.sin(t) * 0.5 * Math.sin(1.2) * -1);
    },
  };
}

const MAKERS: Record<string, () => Built> = {
  food: cafe,
  childhood: house,
  dreams: balloon,
  music: gramophone,
  travel: signpost,
  nature: tree,
  habits: windmill,
  movies: cinema,
  fears: lighthouse,
  favorite: crystal,
  work: gear,
  misc: floatingStone,
};

export function makeBuilding(theme: string): Built {
  return (Object.hasOwn(MAKERS, theme) ? MAKERS[theme] : floatingStone)();
}
