// Раунд «Узоры и пространство»: картинки собираются кодом, а верный ответ — по тому же правилу, что и задание.
// Только для сервера (см. iq-bank.mjs). Рисуем одним цветом currentColor: он подхватывает тему интерфейса.
// Формат вопроса тот же: [тема, вопрос, [верный, три неверных], почему, картинка задания].

const svg = (w, h, body, cls = '') => `<svg viewBox="0 0 ${w} ${h}" class="iq-svg ${cls}" aria-hidden="true">${body}</svg>`;
const at = (x, y, body) => `<g transform="translate(${x} ${y})">${body}</g>`;
const spin = (deg, body) => `<g transform="rotate(${deg})">${body}</g>`;
const FILL = ['fill="none"', 'fill="currentColor" fill-opacity=".35"', 'fill="currentColor"'];
const POLY = {
  triangle: [[0, -1], [0.95, 0.72], [-0.95, 0.72]],
  square: [[-0.8, -0.8], [0.8, -0.8], [0.8, 0.8], [-0.8, 0.8]],
  diamond: [[0, -1], [1, 0], [0, 1], [-1, 0]],
};
/** Фигура с центром в нуле: kind, размер r, заливка 0 — пусто, 1 — полутон, 2 — сплошь. */
const fig = (kind, r, fill = 0) =>
  kind === 'circle'
    ? `<circle r="${r * 0.9}" ${FILL[fill]}/>`
    : `<polygon points="${POLY[kind].map(([x, y]) => `${x * r},${y * r}`).join(' ')}" ${FILL[fill]}/>`;
const line = (x1, y1, x2, y2) => `<path d="M${x1} ${y1}L${x2} ${y2}"/>`;
const frame = (s) => `<rect x="${-s}" y="${-s}" width="${2 * s}" height="${2 * s}" rx="3" class="iq-frame"/>`;
const ask = '<text y="7" text-anchor="middle" class="iq-ask">?</text>';

/** Картинка-вариант: одна клетка. */
const one = (body) => svg(48, 48, at(24, 24, body));
/** Таблица 3×3, последняя клетка — вопрос. */
const matrix = (cell) =>
  svg(150, 150, [0, 1, 2].map((r) => [0, 1, 2].map((c) => at(25 + 50 * c, 25 + 50 * r, frame(22) + (r === 2 && c === 2 ? ask : cell(r, c)))).join('')).join(''));
/** Ряд картинок, последняя — вопрос. */
const row = (cells) => svg(50 * (cells.length + 1), 50, [...cells, ask].map((b, i) => at(25 + 50 * i, 25, frame(22) + b)).join(''), 'iq-svg--row');

// 1. Форма и заливка: в каждой строке и столбце по одному разу.
const KINDS = ['circle', 'square', 'triangle'];
const latin = (r, c) => fig(KINDS[(r + c) % 3], 14, (r + 2 * c) % 3);

// 2. Стрелка: вдоль строки поворот на четверть по часовой, каждая следующая строка начинает на 45° дальше.
const arrow = (deg) => spin(deg, `${line(0, 14, 0, -13)}<path d="M-7 -5L0 -14L7 -5" fill="none"/>`);

// 3. Наложение: в третьей клетке остаются только линии, которые есть ровно в одной из двух первых.
const STROKES = { v: line(0, -15, 0, 15), h: line(-15, 0, 15, 0), a: line(-12, -12, 12, 12), b: line(12, -12, -12, 12) };
const strokes = (set) => [...set].map((k) => STROKES[k]).join('');
export const xor = (p, q) => [...'vhab'].filter((k) => p.includes(k) !== q.includes(k)).join('');
const LAYERS = [['vh', 'ha'], ['ab', 'vb'], ['vhb', 'va']];

// 4–5. Клетчатая фигура без симметрии: поворот её не меняет, а отражение — меняет.
export const F = [[1, 0], [2, 0], [0, 1], [1, 1], [1, 2]];
export const J = [[0, 0], [1, 0], [0, 1], [0, 2], [1, 2], [2, 2]];
export const turn = (cells, quarter) => {
  let a = cells;
  for (let i = 0; i < quarter; i++) a = a.map(([x, y]) => [-y, x]); // ось Y вниз: это поворот по часовой стрелке
  const mx = Math.min(...a.map((p) => p[0])), my = Math.min(...a.map((p) => p[1]));
  return a.map(([x, y]) => [x - mx, y - my]);
};
export const flip = (cells) => turn(cells.map(([x, y]) => [-x, y]), 0);
const tiles = (cells, s = 12) => {
  const w = Math.max(...cells.map((p) => p[0])) + 1, h = Math.max(...cells.map((p) => p[1])) + 1;
  return cells.map(([x, y]) => `<rect x="${(x - w / 2) * s}" y="${(y - h / 2) * s}" width="${s}" height="${s}" ${FILL[1]}/>`).join('');
};

// 6. Развёртки: какая складывается в куб, проверяет тест (cubeNet).
export const NETS = {
  yes: [[0, 0], [1, 0], [1, 1], [2, 1], [2, 2], [3, 2]],
  no: [
    [[0, 1], [1, 1], [2, 1], [3, 1], [1, 0], [2, 0]],
    [[0, 0], [1, 0], [2, 0], [0, 1], [2, 1], [1, 1]],
    [[0, 0], [0, 1], [1, 1], [2, 1], [2, 0], [3, 1]],
  ],
};
/** Складываем развёртку: катим кубик по клеткам и смотрим, все ли шесть граней легли на бумагу по одному разу. */
export function cubeNet(cells) {
  const key = ([x, y]) => `${x},${y}`;
  const all = new Set(cells.map(key));
  const seen = new Map();
  const roll = {
    '1,0': ([t, b, n, s, w, e]) => [w, e, n, s, b, t],
    '-1,0': ([t, b, n, s, w, e]) => [e, w, n, s, t, b],
    '0,1': ([t, b, n, s, w, e]) => [n, s, b, t, w, e],
    '0,-1': ([t, b, n, s, w, e]) => [s, n, t, b, w, e],
  };
  const go = (c, faces) => {
    seen.set(key(c), faces[1]); // грань, которая сейчас внизу
    for (const [d, f] of Object.entries(roll)) {
      const [dx, dy] = d.split(',').map(Number);
      const next = [c[0] + dx, c[1] + dy];
      if (all.has(key(next)) && !seen.has(key(next))) go(next, f(faces));
    }
  };
  go(cells[0], [0, 1, 2, 3, 4, 5]);
  return cells.length === 6 && seen.size === 6 && new Set(seen.values()).size === 6;
}

// 7. Сложенный лист: отверстие отражается при каждом разворачивании.
export const HOLE = [0.14, 0.6];
export const unfold = ([x, y]) => [[x, y], [1 - x, y], [x, 1 - y], [1 - x, 1 - y]];
const sheet = (holes) => `${frame(20)}${holes.map(([x, y]) => `<circle cx="${(x - 0.5) * 40}" cy="${(y - 0.5) * 40}" r="2.6" ${FILL[2]}/>`).join('')}`;
const foldSteps = svg(190, 60, [
  at(28, 30, `${frame(20)}<path d="M0 -20V20" class="iq-dash"/><path d="M14 0H4M8 -4L4 0L8 4" fill="none"/>`),
  at(86, 30, `<rect x="-20" y="-20" width="20" height="40" class="iq-frame"/><path d="M-20 0H0" class="iq-dash"/><path d="M-10 -14V-4M-14 -8L-10 -4L-6 -8" fill="none"/>`),
  at(144, 30, `<rect x="-20" y="0" width="20" height="20" class="iq-frame"/><circle cx="${(HOLE[0] - 0.5) * 40}" cy="${(HOLE[1] - 0.5) * 40}" r="2.6" ${FILL[2]}/>`),
  '<path d="M54 30h8M59 27l3 3l-3 3M112 30h8M117 27l3 3l-3 3" fill="none"/>',
].join(''), 'iq-svg--row');

// 8. Часы в зеркале: настоящее время 7:20, рисуем отражение слева направо.
export const CLOCK = { h: 7, m: 20 };
const clock = svg(100, 100, at(50, 50, `<g transform="scale(-1 1)"><circle r="44" fill="none"/>${Array.from({ length: 12 }, (_, i) => spin(i * 30, line(0, -44, 0, i % 3 ? -40 : -36))).join('')}
${spin((CLOCK.h + CLOCK.m / 60) * 30, `<path d="M0 0V-22" stroke-width="4"/>`)}${spin(CLOCK.m * 6, `<path d="M0 0V-34"/>`)}<circle r="2.5" ${FILL[2]}/></g>`));

// 9. Точка идёт по углам по часовой стрелке, а фигура в центре меняется по кругу: их циклы разной длины.
const CORNERS = [[-15, -15], [15, -15], [15, 15], [-15, 15]];
const walker = (corner, kind) => `<circle cx="${CORNERS[corner][0]}" cy="${CORNERS[corner][1]}" r="3.5" ${FILL[2]}/>${fig(kind, 9)}`;
const walk = (n) => walker(n % 4, KINDS[n % 3]);

// 10. Треугольники: две линии из вершины и одна поперёк. На каждом из двух уровней — 6 треугольников.
const fan = svg(140, 110, '<path d="M70 8L10 102H130ZM70 8L50 102M70 8L90 102M40 55H100" fill="none"/>');

// 11. По краю поля 3×3 закрашенная клетка идёт по часовой стрелке через одну, кружок — против часовой по одной.
const RIM = [[0, 0], [1, 0], [2, 0], [2, 1], [2, 2], [1, 2], [0, 2], [0, 1]];
const board = (black, ring) => {
  const s = 12, o = -18;
  const grid = Array.from({ length: 9 }, (_, i) => `<rect x="${o + (i % 3) * s}" y="${o + Math.floor(i / 3) * s}" width="${s}" height="${s}" class="iq-frame"/>`).join('');
  const [bx, by] = RIM[black % 8], [rx, ry] = RIM[((ring % 8) + 8) % 8];
  return `${grid}<rect x="${o + bx * s + 1.5}" y="${o + by * s + 1.5}" width="${s - 3}" height="${s - 3}" ${FILL[2]}/><circle cx="${o + rx * s + 6}" cy="${o + ry * s + 6}" r="3.4" fill="none"/>`;
};
const boardStep = (n) => board(2 * n, 5 - n);

// 12. Аналогия: внешняя и внутренняя фигуры меняются местами, закрашена всегда внутренняя.
const nest = (outer, inner, fill = 2) => fig(outer, 19) + fig(inner, 7, fill);
const analogy = svg(230, 50, [
  at(25, 25, nest('square', 'circle')), at(85, 25, nest('circle', 'square')), at(145, 25, nest('triangle', 'diamond')), at(205, 25, frame(22) + ask),
  '<path d="M51 25h8M56 22l3 3l-3 3M171 25h8M176 22l3 3l-3 3" fill="none"/><path d="M115 8V42" class="iq-dash"/>',
].join(''), 'iq-svg--row');

const strokesOf = (r, c) => strokes(c < 2 ? LAYERS[r][c] : xor(...LAYERS[r]));

export const SHAPES = [
  ['Таблица фигур', 'Какая фигура должна стоять вместо знака вопроса?',
    [one(latin(2, 2)), one(fig('square', 14, 2)), one(fig('circle', 14, 0)), one(fig('triangle', 14, 1))],
    'В каждой строке и в каждом столбце каждая форма и каждая заливка встречаются по одному разу.', matrix(latin)],
  ['Стрелки', 'Куда смотрит недостающая стрелка?',
    [one(arrow(270)), one(arrow(90)), one(arrow(315)), one(arrow(0))],
    'Вдоль строки стрелка каждый раз поворачивается на четверть круга по часовой стрелке.', matrix((r, c) => arrow(45 * r + 90 * c))],
  ['Наложение линий', 'Третья клетка в строке получается из двух первых. Что вместо знака вопроса?',
    [one(strokes(xor(...LAYERS[2]))), one(strokes('v')), one(strokes('vhab')), one(strokes('hb'))],
    'Первые две клетки накладываются, а линии, которые есть в обеих, исчезают.', matrix(strokesOf)],
  ['Лишняя фигура', 'Три рисунка — одна и та же фигура, которую просто повернули. Какой рисунок лишний?',
    [one(tiles(turn(flip(F), 1))), one(tiles(F)), one(tiles(turn(F, 1))), one(tiles(turn(F, 2)))],
    'Лишний рисунок — зеркальный: поворотом на листе его из остальных не получить.', ''],
  ['Поворот в уме', 'Как будет выглядеть эта фигура, если повернуть её на четверть круга по часовой стрелке?',
    [one(tiles(turn(J, 1))), one(tiles(turn(J, 3))), one(tiles(turn(flip(J), 1))), one(tiles(turn(flip(J), 3)))],
    'То, что было сверху, оказывается справа, а то, что было справа, — снизу. Остальные варианты повёрнуты в другую сторону или отражены.', svg(60, 60, at(30, 30, tiles(J, 16)))],
  ['Сложи куб', 'Из какой развёртки получится куб?',
    [one(tiles(NETS.yes, 10)), ...NETS.no.map((n) => one(tiles(n, 10)))],
    '«Лесенка» складывается без наложений. В остальных развёртках две клетки попадут на одну и ту же грань.', ''],
  ['Дырка в сложенном листе', 'Лист сложили пополам справа налево, потом сверху вниз и прокололи. Как он выглядит, если развернуть?',
    [one(sheet(unfold(HOLE))), one(sheet(unfold([0.4, 0.14]))), one(sheet(unfold([0.14, 0.14]))), one(sheet([HOLE, [1 - HOLE[0], HOLE[1]]]))],
    'Слоёв четыре, значит, и отверстий четыре: каждое разворачивание отражает их относительно линии сгиба.', foldSteps],
  ['Часы в зеркале', 'Так часы выглядят в зеркале. Сколько времени на самом деле?',
    ['7:20', '4:40', '8:20', '5:40'],
    'Зеркало меняет местами лево и право. Отражение показывает 4:40, а настоящее время дополняет его до двенадцати часов: 7:20.', clock],
  ['Продолжи ряд', 'Какая картинка следующая?',
    [one(frame(22) + walk(4)), one(frame(22) + walker(0, 'triangle')), one(frame(22) + walker(1, 'square')), one(frame(22) + walker(0, 'circle'))],
    'Точка идёт по углам по часовой стрелке, а фигуры в центре повторяются по три: круг, квадрат, треугольник.', row([0, 1, 2, 3].map(walk))],
  ['Сосчитай всё', 'Сколько всего треугольников на рисунке — и маленьких, и составленных из частей?',
    ['12', '6', '9', '10'],
    'У всех общая верхняя вершина. С основанием на поперечной линии их 6, с основанием на нижней — ещё 6.', fan],
  ['Два движения', 'Квадратик и кружок движутся каждый по своему правилу. Что будет дальше?',
    [one(boardStep(4)), one(board(0, 2)), one(board(7, 1)), one(board(1, 0))],
    'Квадратик идёт по краю по часовой стрелке через клетку, кружок — против часовой по одной клетке.', row([0, 1, 2, 3].map(boardStep))],
  ['Такая же пара', 'Вторая фигура получена из первой. Что по тому же правилу получится из третьей?',
    [one(nest('diamond', 'triangle')), one(nest('diamond', 'triangle', 0)), one(nest('triangle', 'triangle')), one(nest('triangle', 'diamond', 0))],
    'Большая и маленькая фигуры меняются местами, а закрашенной остаётся маленькая.', analogy],
];
