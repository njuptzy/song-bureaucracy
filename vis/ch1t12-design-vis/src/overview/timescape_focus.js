// TimeScape 5.1.4 聚焦视图布局（受 PivotPaths 启发）：只保留选中对象及其相关对象。
// 纵向：选中对象按全局布局中的先后自上而下排列；每个相关对象放进某条“间隔带”——
// 最上方选中对象之上、相邻两个选中对象之间、或最下方选中对象之下。
//   - 只与最上方（或最下方）选中对象相关的，放在其上（或其下）；只选中一个对象时按全局相对位置；
//   - 否则以与各选中对象的关联强度为“引力”，选受力平衡的间隔带，尽量靠近所有相关的选中对象；
//   - 带内把关联强度换成“斥力”：关联越强，离选中对象越远（与 PivotPaths 一致）。
// 横向：相关对象的位置是其全部关联时间点的加权重心；视口内的时间点权重为 1，视口外的按到视口边界的
// 距离反比降权；再加一个按 key 固定的小偏移，减少重叠。

const hashOffset = (key, spread) => {
  let h = 2166136261;
  for (const ch of String(key)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return ((h >>> 0) / 4294967295 - 0.5) * spread;
};

export function focusedBand(focalOrder, scores, globalRow, focalRows) {
  const m = focalOrder.length;
  const linked = focalOrder.map((key) => Number(scores.get(key)) || 0);
  if (m === 1) return globalRow < focalRows[0] ? 0 : 1;
  const linkedIndexes = linked.map((value, index) => (value > 0 ? index : -1)).filter((index) => index >= 0);
  if (linkedIndexes.length === 1 && linkedIndexes[0] === 0) return 0;
  if (linkedIndexes.length === 1 && linkedIndexes[0] === m - 1) return m;
  // 间隔带 b 位于第 b-1 与第 b 个选中对象之间，中心记为 b-0.5；取引力加权距离最小者。
  let best = 0, bestCost = Infinity;
  for (let band = 0; band <= m; band += 1) {
    const center = band - 0.5;
    const cost = linked.reduce((sum, value, index) => sum + value * Math.abs(center - index), 0);
    const tieBreak = Math.abs(center - (m - 1) / 2) * 1e-6;
    if (cost + tieBreak < bestCost) { bestCost = cost + tieBreak; best = band; }
  }
  return best;
}

export function focusedCentroid(times, [from, to]) {
  const span = Math.max(1, to - from);
  let weight = 0, sum = 0;
  for (const { year } of times) {
    if (!Number.isFinite(year)) continue;
    const distance = year < from ? from - year : year >= to ? year - to : 0;
    const w = distance === 0 ? 1 : 1 / (1 + distance / span * 4);
    weight += w; sum += w * year;
  }
  return weight ? sum / weight : null;
}

/**
 * focals: [{ key, globalRow }]；related: [{ key, globalRow, scores: Map(focalKey -> 0..1), times: [{ focal, year, label, eventId }], labelWidth }]
 * 返回 { focals: [{ key, y }], related: [{ key, x, y, band, score }], links, height }。
 */
export function layoutFocusedView({ focals, related, range, width, rowHeight = 24, focalHeight = 70, top = 36, spread = 36 }) {
  const order = focals.slice().sort((a, b) => a.globalRow - b.globalRow || String(a.key).localeCompare(String(b.key)));
  const focalKeys = order.map((f) => f.key), focalRows = order.map((f) => f.globalRow);
  const bands = Array.from({ length: order.length + 1 }, () => []);
  for (const item of related) {
    const score = Math.max(0, ...[...item.scores.values()].map(Number).filter(Number.isFinite));
    bands[focusedBand(focalKeys, item.scores, item.globalRow, focalRows)].push({ ...item, score });
  }
  // 带内按关联强度排序：强者远离选中对象。上方带远端在上，下方带远端在下，中间带远端在中部。
  const slots = bands.map((items, band) => {
    const sorted = items.slice().sort((a, b) => b.score - a.score || String(a.key).localeCompare(String(b.key)));
    if (band === 0) return sorted;                       // 自上而下：最强在最上
    if (band === order.length) return sorted.reverse();  // 自上而下：最弱在最上，最强在最下
    const result = new Array(sorted.length);
    let low = Math.floor((sorted.length - 1) / 2), high = low + 1;
    sorted.forEach((item, index) => { if (index % 2 === 0) result[low--] = item; else result[high++] = item; });
    return result;
  });
  const yFocal = new Map(), placed = [];
  let y = top;
  slots.forEach((items, band) => {
    for (const item of items) { placed.push({ item, band, y: y + rowHeight * 0.7 }); y += rowHeight; }
    if (band < order.length) {
      y += rowHeight * 0.4;
      yFocal.set(order[band].key, y + focalHeight * 0.62);
      y += focalHeight;
    }
  });
  const [from, to] = range;
  const xOf = (year) => ((year - from) / (to - from)) * width;
  const relatedOut = placed.map(({ item, band, y: itemY }) => {
    const centroid = focusedCentroid(item.times, range);
    const center = centroid == null ? width / 2 : xOf(centroid);
    const labelWidth = item.labelWidth || 60;
    const x = Math.max(0, Math.min(width - labelWidth, center - labelWidth / 2 + hashOffset(item.key, spread)));
    return { key: item.key, x, y: itemY, band, score: item.score, labelWidth };
  });
  const byKey = new Map(relatedOut.map((r) => [r.key, r]));
  const links = [];
  for (const item of related) {
    const r = byKey.get(item.key);
    for (const time of item.times) {
      const focalY = yFocal.get(time.focal);
      if (focalY == null || !Number.isFinite(time.year)) continue;
      const outside = time.year < from || time.year >= to;
      const above = r.y < focalY;
      const x1 = r.x + r.labelWidth / 2, y1 = above ? r.y + 5 : r.y - 15;
      const x2 = Math.max(0, Math.min(width, xOf(time.year)));
      // 视口外的关联保留连线但在相关对象一侧截断，只示意存在与先后。
      links.push({ key: item.key, focal: time.focal, x1, y1, x2, y2: focalY, outside, year: time.year, label: time.label || '', eventId: time.eventId ?? null, score: Number(item.scores.get(time.focal)) || 0 });
    }
  }
  return { focals: order.map((f) => ({ key: f.key, y: yFocal.get(f.key) })), related: relatedOut, links, height: y + top };
}
