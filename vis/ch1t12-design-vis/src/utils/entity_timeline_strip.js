// 左栏“机构时间线”的数据整理：存续段取自逐年截面的出现/消失（与层级图同一口径），
// 记载点取自该实体的时间点（按起始年份归并，同年多条合为一个点）。

// initiallyPresent：起始年份是否在截面中；changes：逐年变化表中该实体的变化（含 appear / disappear）。
// 返回 [{ start, end }]，end 为不再存续的第一年（不含）。
export function presenceSegments({ initiallyPresent, changes = [], yearMin, yearMax }) {
  const segments = [];
  let open = initiallyPresent ? yearMin : null;
  const toggles = changes
    .filter((change) => change.kinds?.includes("appear") || change.kinds?.includes("disappear"))
    .sort((a, b) => a.year - b.year);
  for (const change of toggles) {
    if (change.kinds.includes("appear") && open == null) open = change.year;
    else if (change.kinds.includes("disappear") && open != null) {
      if (change.year > open) segments.push({ start: open, end: change.year });
      open = null;
    }
  }
  if (open != null && open <= yearMax) segments.push({ start: open, end: yearMax + 1 });
  return segments;
}

// 有起始年份的时间点按年归并；年份超出范围的夹到两端。
export function timepointMarks(timepoints = [], { yearMin, yearMax }) {
  const byYear = new Map();
  for (const timepoint of timepoints) {
    const raw = timepoint?.year_start;
    const year = raw == null || raw === "" ? NaN : Number(raw);
    if (!Number.isFinite(year)) continue;
    const clamped = Math.max(yearMin, Math.min(yearMax, Math.round(year)));
    if (!byYear.has(clamped)) byYear.set(clamped, []);
    byYear.get(clamped).push(timepoint);
  }
  return [...byYear]
    .sort((a, b) => a[0] - b[0])
    .map(([year, items]) => ({ year, items: items.sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)) }));
}

// 一个记载点的单行说明：“1082年 · 废罢；……”，超长截断。
export function markCaption(mark, maxChars) {
  const first = mark.items[0];
  const text = `${mark.year}年 · ${first?.event || first?.raw_time || "未载事件"}${mark.items.length > 1 ? `（另 ${mark.items.length - 1} 条）` : ""}`;
  const chars = [...text];
  return chars.length > maxChars ? `${chars.slice(0, Math.max(1, maxChars - 1)).join("")}…` : text;
}

// ── 事件卡片的取舍与排布：移植自 TimeScape 原版网页（historical-figures-timeline-v2）的实现，
//    对应论文 §5.2“改进的加权区间调度 + 弹簧模型”。
// 每张卡片是一个区间：中心 cx（事件位置）、宽 width、可偏移量 delta（卡片中心可在 cx ± delta 内移动），
// 权重 weight。区间允许占的范围为 [cx − width/2 − delta, cx + width/2 + delta]。
export function cardInterval(cx, width, delta, weight = 1) {
  const half = width / 2 + delta;
  return { cx, width, delta, weight, leftX: cx - half, rightX: cx + half, cx2: cx };
}

// 改进的加权区间调度（原版 MM）：items 须按 cx 排好；pinned[i] 为真者优先（原版只在相容时保证，调用方可另加大其权重）。
// 每个区间尽量靠左紧贴前一已选区间放置，只要不超出自身允许范围即可入选；O(n²) 动态规划求总权重最大的子集。
// 返回与 items 等长的 0/1 数组。
export function scheduleCardIntervals(items, pinned = [], lo = -Infinity, hi = Infinity) {
  const n = items.length;
  const chosen = new Uint8Array(n);
  if (!n) return chosen;
  const best = new Float64Array(n), edge = new Float64Array(n), take = new Uint8Array(n), prev = new Int32Array(n);
  edge[0] = Math.max(lo, items[0].leftX) + items[0].width;
  const fits0 = edge[0] <= Math.min(hi, items[0].rightX);
  best[0] = fits0 ? items[0].weight : -Infinity;
  take[0] = fits0 ? 1 : 0;
  prev[0] = -1;
  for (let h = 1; h < n; h += 1) {
    let total = items[h].weight;
    let right = Math.max(lo, items[h].leftX) + items[h].width;
    let from = -1;
    let taken = 1;
    for (let d = h - 1; d >= 0; d -= 1) {
      const candidate = Math.max(edge[d], items[h].leftX) + items[h].width;
      if (candidate <= Math.min(hi, items[h].rightX) && (pinned[d] || best[d] + items[h].weight > total)) {
        total = best[d] + items[h].weight;
        right = candidate;
        from = d;
        taken = 1;
      }
      if (pinned[d]) break;
    }
    if (!pinned[h] && (best[h - 1] > total || right > hi)) {
      total = best[h - 1];
      right = edge[h - 1];
      from = h - 1;
      taken = 0;
    }
    edge[h] = right;
    best[h] = total;
    take[h] = taken;
    prev[h] = from;
  }
  for (let u = n - 1; u >= 0; u = prev[u]) if (take[u]) chosen[u] = 1;
  return chosen;
}

// 加权簇布局（原版 EM / 论文的“弹簧模型”）：已选卡片按 cx 排序，相互重叠者并成一簇；
// 每簇作为整体，按权重求各卡片偏离事件位置的加权平均，使簇的位置平衡，再夹到每张卡片的可偏移范围与左右边界内。
// 结果写入各卡片的 cx2（卡片中线）。
export function layoutCardIntervals(intervals, lo = -Infinity, hi = Infinity) {
  const items = intervals.slice().sort((a, b) => a.cx - b.cx);
  const n = items.length;
  if (!n) return items;
  const CX = new Float64Array(n), DLEFT = new Float64Array(n), DRIGHT = new Float64Array(n);
  const L = new Float64Array(n), D = new Float64Array(n), W = new Float64Array(n);
  for (let e = 0; e < n; e += 1) {
    const item = items[e];
    CX[e] = item.cx;
    const slack = (item.rightX - item.leftX - item.width) / 2;
    DLEFT[e] = Math.min(slack, CX[e] - item.width / 2 - lo);
    DRIGHT[e] = Math.min(slack, hi - CX[e] - item.width / 2);
    W[e] = (W[e - 1] ?? 0) + item.weight;
  }
  for (let e = 0; e < n - 1; e += 1) {
    L[e] = (L[e - 1] ?? 0) + (items[e].width + items[e + 1].width) / 2;
    D[e] = CX[e + 1] - CX[0];
  }
  const acc = (array, from, to) => (from > to ? 0 : (array[to] ?? 0) - (array[from - 1] ?? 0));
  const optimize = (from, to) => {
    if (from === to) return Math.min(Math.max(lo + items[from].width / 2, CX[from]), hi - items[from].width / 2);
    let low = -Infinity, high = Infinity;
    for (let k = from; k <= to; k += 1) {
      const base = CX[from] - acc(L, from, k - 1) + acc(D, from, k - 1);
      low = Math.max(low, base - DLEFT[k], lo + items[k].width / 2);
      high = Math.min(high, base + DRIGHT[k], hi - items[k].width / 2);
    }
    let shift = 0;
    for (let k = from; k <= to; k += 1) shift += items[k].weight * (acc(D, from, k - 1) - acc(L, from, k - 1));
    shift /= acc(W, from, to);
    let position = CX[from] + shift;
    if (low <= high) position = Math.min(Math.max(position, low), high);
    return position;
  };
  const stack = [];
  let range = [0, 0];
  items[0].cx2 = Math.max(lo + items[0].width / 2, Math.min(items[0].cx, hi - items[0].width / 2));
  for (let s = 1; s < n; s += 1) {
    if (items[s].cx - items[s].width / 2 > items[range[1]].cx2 + items[range[1]].width / 2) {
      stack.push(range);
      range = [s, s];
    } else {
      range[1] = s;
    }
    let position = optimize(...range);
    let top;
    while ((top = stack[stack.length - 1]) !== undefined) {
      const last = items[top[1]], first = items[range[0]];
      if (last.cx2 + last.width / 2 + first.width / 2 <= position) break;
      range = [top[0], range[1]];
      position = optimize(...range);
      stack.pop();
    }
    for (let k = range[0]; k <= range[1]; k += 1) items[k].cx2 = position + acc(L, range[0], k - 1);
  }
  return items;
}

// 全文与短语的取舍（原版 C）：按“可用宽度 / 所需宽度”在短语宽与全文宽之间插值，
// 插值结果超过两者差的六成即用全文。widths：[{ full, short }]；pad：每张卡片的内边距之和。
export function chooseCardTexts(widths, available, pad) {
  const shortTotal = widths.reduce((sum, item) => sum + item.short + pad, 0);
  const fullTotal = widths.reduce((sum, item) => sum + item.full + pad, 0);
  const need = shortTotal + Math.max(0, fullTotal - shortTotal) * 0.2;
  const ratio = Math.min(1, available / Math.max(need, 1e-6));
  return widths.map(({ full, short }) => {
    const width = short + (full - short) * ratio;
    return { width, useFull: width > short + (full - short) * 0.6 };
  });
}
