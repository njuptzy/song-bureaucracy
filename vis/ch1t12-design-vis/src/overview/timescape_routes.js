// 正交关系线：仅调整连接路径，不调整源/目标的年份或纵向位置。
// 标签与非端点标记由调用者提供为矩形；1px 留白计入真实避障几何。

const CLEARANCE = 1;
const EPSILON = 1e-8;
const BEND_COST = 1;

const samePoint = (a, b) => a.x === b.x && a.y === b.y;
const distance = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const inside = (point, rect) => point.x > rect.x1 + EPSILON && point.x < rect.x2 - EPSILON
  && point.y > rect.y1 + EPSILON && point.y < rect.y2 - EPSILON;

function blocked(a, b, rectangles) {
  if (a.x === b.x) {
    const start = Math.min(a.y, b.y);
    const end = Math.max(a.y, b.y);
    return rectangles.some((rect) => a.x > rect.x1 + EPSILON && a.x < rect.x2 - EPSILON
      && Math.max(start, rect.y1) < Math.min(end, rect.y2) - EPSILON);
  }
  if (a.y === b.y) {
    const start = Math.min(a.x, b.x);
    const end = Math.max(a.x, b.x);
    return rectangles.some((rect) => a.y > rect.y1 + EPSILON && a.y < rect.y2 - EPSILON
      && Math.max(start, rect.x1) < Math.min(end, rect.x2) - EPSILON);
  }
  return true;
}

function pathResult(rawPoints) {
  const points = [];
  for (const point of rawPoints) {
    if (points.length && samePoint(points.at(-1), point)) continue;
    if (points.length >= 2) {
      const a = points.at(-2);
      const b = points.at(-1);
      if ((a.x === b.x && b.x === point.x) || (a.y === b.y && b.y === point.y)) points.pop();
    }
    points.push({ x: point.x, y: point.y });
  }
  const length = points.slice(1).reduce((sum, point, index) => sum + distance(points[index], point), 0);
  return {
    path: points.map((point, index) => `${index ? "L" : "M"}${point.x},${point.y}`).join(" "),
    points,
    length,
    bends: Math.max(0, points.length - 2),
    clearance: CLEARANCE,
  };
}

function reachableSpan(point, vertical, rectangles, limit) {
  const along = vertical ? point.y : point.x;
  const across = vertical ? point.x : point.y;
  let low = 0;
  let high = limit;
  for (const rect of rectangles) {
    const acrossLow = vertical ? rect.x1 : rect.y1;
    const acrossHigh = vertical ? rect.x2 : rect.y2;
    if (across <= acrossLow + EPSILON || across >= acrossHigh - EPSILON) continue;
    const start = vertical ? rect.y1 : rect.x1;
    const end = vertical ? rect.y2 : rect.x2;
    if (end <= along + EPSILON) low = Math.max(low, end);
    else if (start >= along - EPSILON) high = Math.min(high, start);
  }
  return [low, high];
}

function escapeToCorridor(point, corridorX, rectangles, height) {
  const [low, high] = reachableSpan(point, true, rectangles, height);
  const ys = [...new Set([point.y, low, high, ...rectangles.flatMap((rect) => [rect.y1, rect.y2])])]
    .filter((y) => y >= low && y <= high)
    .sort((a, b) => Math.abs(a - point.y) - Math.abs(b - point.y) || a - b);
  const exits = [];
  for (const y of ys) {
    const bend = { x: point.x, y };
    const exit = { x: corridorX, y };
    if (blocked(bend, exit, rectangles)) continue;
    exits.push(pathResult([point, bend, exit]));
    if (exits.length === 3) break;
  }
  return exits;
}

function extendedEscapes(point, corridorX, rectangles, width, height, initial) {
  const [low, high] = reachableSpan(point, false, rectangles, width);
  const xs = [...new Set([low, high, ...rectangles.flatMap((rect) => [rect.x1, rect.x2])])]
    .filter((x) => x >= low && x <= high && x !== point.x)
    .sort((a, b) => Math.abs(a - point.x) - Math.abs(b - point.x) || a - b);
  // 只在附近的真实障碍边界转弯，避免生成全局笛卡尔网格；失败仍由 A* 验证。
  const probes = [...new Set([...xs.slice(0, 8), low, high])];
  const byExit = new Map(initial.map((route) => [route.points.at(-1).y, route]));
  for (const x of probes) {
    const probe = { x, y: point.y };
    for (const escape of escapeToCorridor(probe, corridorX, rectangles, height)) {
      const route = pathResult([point, ...escape.points]);
      const y = route.points.at(-1).y;
      const before = byExit.get(y);
      if (!before || route.length + route.bends < before.length + before.bends) byExit.set(y, route);
    }
  }
  return [...byExit.values()].sort((a, b) => a.length + a.bends - b.length - b.bends).slice(0, 3);
}

function corridorRoute(source, target, rectangles, width, height) {
  const minY = Math.min(source.y, target.y);
  const maxY = Math.max(source.y, target.y);
  const nearby = [...new Set(rectangles.filter((rect) => rect.y2 >= minY && rect.y1 <= maxY)
    .flatMap((rect) => [rect.x1, rect.x2]))]
    .filter((x) => x >= 0 && x <= width)
    .sort((a, b) => (Math.abs(a - source.x) + Math.abs(a - target.x))
      - (Math.abs(b - source.x) + Math.abs(b - target.x)) || a - b);
  const corridors = [...new Set([0, width, ...nearby.slice(0, 6)])];
  const candidates = corridors.map((x) => ({
    x,
    source: escapeToCorridor(source, x, rectangles, height),
    target: escapeToCorridor(target, x, rectangles, height),
  }));
  let best = null;
  const connect = (candidate) => {
    for (const start of candidate.source) for (const end of candidate.target) {
      if (blocked(start.points.at(-1), end.points.at(-1), rectangles)) continue;
      const route = pathResult([...start.points, ...end.points.slice().reverse()]);
      if (!best || route.length + route.bends < best.length + best.bends) best = route;
    }
  };
  candidates.forEach(connect);
  if (best) return best;
  for (const candidate of candidates) {
    candidate.source = extendedEscapes(source, candidate.x, rectangles, width, height, candidate.source);
    candidate.target = extendedEscapes(target, candidate.x, rectangles, width, height, candidate.target);
    connect(candidate);
  }
  return best;
}

class MinHeap {
  constructor() { this.items = []; }

  earlier(a, b) { return a.f < b.f || (a.f === b.f && (a.g > b.g || (a.g === b.g && a.state < b.state))); }

  push(item) {
    const items = this.items;
    let index = items.length;
    items.push(item);
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (!this.earlier(item, items[parent])) break;
      items[index] = items[parent];
      index = parent;
    }
    items[index] = item;
  }

  pop() {
    const items = this.items;
    const first = items[0];
    const last = items.pop();
    if (items.length) {
      let index = 0;
      while (index * 2 + 1 < items.length) {
        let child = index * 2 + 1;
        if (child + 1 < items.length && this.earlier(items[child + 1], items[child])) child += 1;
        if (!this.earlier(items[child], last)) break;
        items[index] = items[child];
        index = child;
      }
      items[index] = last;
    }
    return first;
  }
}

/**
 * @returns {{path:string,points:Array<{x:number,y:number}>,length:number,bends:number,clearance:number}|null}
 * null 表示端点无效/被障碍覆盖，或在声明画布边界内不存在可行路径。
 * 调用者必须排除源/目标自身的标记矩形；其标签仍应保留为障碍。
 */
export function routeTimescapeRelation({ source, target, obstacles = [], width, height } = {}) {
  const sizeX = Number(width);
  const sizeY = Number(height);
  if (!Number.isFinite(sizeX) || !Number.isFinite(sizeY) || sizeX <= 0 || sizeY <= 0) return null;
  const validPoint = (point) => point && Number.isFinite(point.x) && Number.isFinite(point.y)
    && point.x >= 0 && point.x <= sizeX && point.y >= 0 && point.y <= sizeY;
  if (!validPoint(source) || !validPoint(target)) return null;
  const rectangles = obstacles.flatMap((rect) => {
    if (![rect.x1, rect.x2, rect.y1, rect.y2].every(Number.isFinite)) return [];
    const expanded = {
      x1: Math.min(rect.x1, rect.x2) - CLEARANCE,
      x2: Math.max(rect.x1, rect.x2) + CLEARANCE,
      y1: Math.min(rect.y1, rect.y2) - CLEARANCE,
      y2: Math.max(rect.y1, rect.y2) + CLEARANCE,
    };
    return expanded.x2 < 0 || expanded.x1 > sizeX || expanded.y2 < 0 || expanded.y1 > sizeY ? [] : [expanded];
  });
  if (rectangles.some((rect) => inside(source, rect) || inside(target, rect))) return null;
  if (samePoint(source, target)) return pathResult([source]);
  if ((source.x === target.x || source.y === target.y) && !blocked(source, target, rectangles)) return pathResult([source, target]);
  for (const corner of [{ x: target.x, y: source.y }, { x: source.x, y: target.y }]) {
    if (!blocked(source, corner, rectangles) && !blocked(corner, target, rectangles)) return pathResult([source, corner, target]);
  }
  const corridor = corridorRoute(source, target, rectangles, sizeX, sizeY);
  if (corridor) return corridor;

  // 障碍边界形成稀疏正交坐标网格。50个矩形最多104×104个交点；边碰撞惰性缓存。
  const xs = [...new Set([0, sizeX, source.x, target.x, ...rectangles.flatMap((rect) => [rect.x1, rect.x2])])]
    .filter((x) => x >= 0 && x <= sizeX).sort((a, b) => a - b);
  const ys = [...new Set([0, sizeY, source.y, target.y, ...rectangles.flatMap((rect) => [rect.y1, rect.y2])])]
    .filter((y) => y >= 0 && y <= sizeY).sort((a, b) => a - b);
  const nx = xs.length;
  const ny = ys.length;
  const startNode = ys.indexOf(source.y) * nx + xs.indexOf(source.x);
  const goalNode = ys.indexOf(target.y) * nx + xs.indexOf(target.x);
  const horizontal = new Int8Array((nx - 1) * ny).fill(-1);
  const vertical = new Int8Array(nx * (ny - 1)).fill(-1);
  const scores = new Float64Array(nx * ny * 3).fill(Infinity);
  const previous = new Int32Array(nx * ny * 3).fill(-1);
  const closed = new Uint8Array(nx * ny * 3);
  const startState = startNode * 3;
  const queue = new MinHeap();
  scores[startState] = 0;
  queue.push({ state: startState, g: 0, f: distance(source, target) });
  let finalState = -1;

  while (queue.items.length) {
    const current = queue.pop();
    if (closed[current.state] || current.g !== scores[current.state]) continue;
    const node = Math.floor(current.state / 3);
    if (node === goalNode) { finalState = current.state; break; }
    closed[current.state] = 1;
    const direction = current.state % 3;
    const ix = node % nx;
    const iy = Math.floor(node / nx);
    const point = { x: xs[ix], y: ys[iy] };
    const neighbors = [];
    if (ix > 0) neighbors.push({ node: node - 1, direction: 1, edge: iy * (nx - 1) + ix - 1, cache: horizontal });
    if (ix + 1 < nx) neighbors.push({ node: node + 1, direction: 1, edge: iy * (nx - 1) + ix, cache: horizontal });
    if (iy > 0) neighbors.push({ node: node - nx, direction: 2, edge: (iy - 1) * nx + ix, cache: vertical });
    if (iy + 1 < ny) neighbors.push({ node: node + nx, direction: 2, edge: iy * nx + ix, cache: vertical });
    for (const next of neighbors) {
      const state = next.node * 3 + next.direction;
      if (closed[state]) continue;
      const end = { x: xs[next.node % nx], y: ys[Math.floor(next.node / nx)] };
      if (next.cache[next.edge] < 0) next.cache[next.edge] = blocked(point, end, rectangles) ? 0 : 1;
      if (!next.cache[next.edge]) continue;
      const g = current.g + distance(point, end) + (direction && direction !== next.direction ? BEND_COST : 0);
      if (g >= scores[state]) continue;
      scores[state] = g;
      previous[state] = current.state;
      queue.push({ state, g, f: g + distance(end, target) });
    }
  }
  if (finalState < 0) return null;
  const points = [];
  for (let state = finalState; state >= 0; state = previous[state]) {
    const node = Math.floor(state / 3);
    points.push({ x: xs[node % nx], y: ys[Math.floor(node / nx)] });
  }
  points.reverse();
  return pathResult(points);
}
