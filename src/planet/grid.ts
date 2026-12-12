// Сетка секторов на сфере: точки Фибоначчи, немного выравненные по Ллойду, и их диаграмма Вороного.
// Получается 122 ячейки: почти все шестиугольники, несколько пяти- и семиугольников. Сетка детерминирована,
// поэтому номер сектора на клиенте всегда совпадает с номером на сервере.
import * as THREE from 'three';
import { ConvexHull } from 'three/examples/jsm/math/ConvexHull.js';

export interface Cell {
  id: number;
  center: THREE.Vector3; // точка на единичной сфере
  corners: THREE.Vector3[]; // по кругу, на единичной сфере
  neighbors: number[];
}

function fibonacci(n: number): THREE.Vector3[] {
  const golden = Math.PI * (3 - Math.sqrt(5));
  return Array.from({ length: n }, (_, i) => {
    const y = 1 - ((i + 0.5) / n) * 2;
    const r = Math.sqrt(1 - y * y);
    return new THREE.Vector3(Math.cos(i * golden) * r, y, Math.sin(i * golden) * r);
  });
}

function voronoi(points: THREE.Vector3[]): Cell[] {
  const hull = new ConvexHull().setFromPoints(points);
  const index = new Map<THREE.Vector3, number>(points.map((p, i) => [p, i]));
  const incident: number[][] = points.map(() => []);
  const neighbors: Set<number>[] = points.map(() => new Set());
  const corners: THREE.Vector3[] = [];

  hull.faces.forEach((face, f) => {
    const ids: number[] = [];
    let e = face.edge;
    do {
      ids.push(index.get(e.head().point)!);
      e = e.next;
    } while (e !== face.edge);
    // Центр описанной окружности сферического треугольника лежит на нормали его плоскости.
    corners[f] = face.normal.clone().normalize();
    for (let k = 0; k < ids.length; k++) {
      incident[ids[k]].push(f);
      neighbors[ids[k]].add(ids[(k + 1) % ids.length]);
      neighbors[ids[k]].add(ids[(k + ids.length - 1) % ids.length]);
    }
  });

  return points.map((center, id) => {
    // Углы обходим по кругу в касательной плоскости.
    const up = Math.abs(center.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    const u = new THREE.Vector3().crossVectors(up, center).normalize();
    const v = new THREE.Vector3().crossVectors(center, u);
    const cs = incident[id]
      .map((f) => corners[f])
      .sort((a, b) => Math.atan2(a.dot(v), a.dot(u)) - Math.atan2(b.dot(v), b.dot(u)));
    return { id, center, corners: cs, neighbors: [...neighbors[id]] };
  });
}

export function buildGrid(n = 122, relax = 24): Cell[] {
  let points = fibonacci(n);
  for (let i = 0; i < relax; i++) {
    // Шаг Ллойда: точка переезжает в центр своей ячейки, ячейки становятся ровнее.
    points = voronoi(points).map((c) => {
      const m = new THREE.Vector3();
      for (const k of c.corners) m.add(k);
      return m.normalize();
    });
  }
  return voronoi(points);
}
