/**
 * 保序近似正方形化矩形树图（Ordered Squarified Treemap）切分与古汉数字员额估算工具。
 */
// 编制视图“变方”算法试验：面积编码员额人数。纯函数，供 composition-lab 对比页与测试使用，
// 不参与正式编制画板。树结构来自 buildCompositionModel；每个机构的直属编制合成一个“本司员额”叶子，
// 机构面积 = 本司员额 + 全部下级机构面积。员额未载的编制按占位值计面积并标记 missing。
import * as d3 from "d3";

const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_UNIT = { 十: 10, 百: 100, 千: 1000, 万: 10000 };

/**
 * 将“十、百、千、万”组合的汉数字字符串解析为阿拉伯数值。
 * @param {string} text 汉数字文本
 * @returns {number} 解析出的数值
 */
function chineseNumber(text) {
  let total = 0, section = 0, digit = null;
  for (const ch of text) {
    if (ch in CN_DIGIT) digit = CN_DIGIT[ch];
    else if (ch in CN_UNIT) {
      const unit = CN_UNIT[ch];
      if (unit === 10000) { total = (total + section + (digit ?? 0)) * unit; section = 0; }
      else section += (digit ?? 1) * unit;
      digit = null;
    } else return null;
  }
  return total + section + (digit ?? 0);
}

/**
 * 员额原文 → { value, approx }。纯数字直接取；文字中有阿拉伯数字取第一个（“1-2”取下限 1）；
 * 否则取第一个汉字数词（“二员至六员”取 2）。取下限或从说明文字中摘出的数都标 approx。
 */
export function parseQuota(raw) {
  if (raw == null) return null;
  const text = String(raw).trim();
  if (!text) return null;
  if (/^\d+(\.\d+)?$/.test(text)) return { value: Number(text), approx: false };
  const arabic = text.match(/\d+/g);
  if (arabic) {
    // “五指挥，共2970人”这类：取最大的阿拉伯数（总数）；区间“1-2”取下限。
    const values = arabic.map(Number);
    const value = /[-—~至到]/.test(text) && values.length === 2 ? values[0] : Math.max(...values);
    return { value, approx: true };
  }
  const run = text.match(/[零〇一二两三四五六七八九十百千万]+/);
  if (!run) return null;
  const value = chineseNumber(run[0]);
  if (!value) return null;
  const exact = new RegExp(`^${run[0]}[员人名]$`).test(text);
  return { value, approx: !exact };
}

/**
 * 计算数值数组的中位数（空数组返回 1）。
 * @param {number[]} values 数值数组
 * @returns {number} 中位数
 */
const median = (values) => {
  if (!values.length) return 1;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/**
 * 把编制模型变成带员额的树。missing：“one” 未载员额按 1 人；“median” 按全图已知单条员额的中位数。
 * 节点：{ id, name, kind: "focus" | "institution" | "staff", value?, known, missingCount, approx, staffItems, order, children }
 */
export function buildQuotaTree(model, { missing = "one" } = {}) {
  if (!model) return null;
  const known = [];
  const collect = (staff = []) => {
    for (const edge of staff) {
      const quota = parseQuota(edge.staff_quota);
      if (quota) known.push(quota.value);
    }
  };
  const walk = (node) => { collect(node.staff); (node.children || []).forEach(walk); };
  collect(model.selfColumn?.staff);
  model.sections.forEach(walk);
  const placeholder = missing === "median" ? median(known) : 1;

  const staffLeaf = (owner) => {
    const staff = owner.staff || [];
    let value = 0, missingCount = 0, approx = false;
    for (const edge of staff) {
      const quota = parseQuota(edge.staff_quota);
      if (quota) { value += quota.value; approx ||= quota.approx; }
      else { value += placeholder; missingCount += 1; }
    }
    if (!staff.length) { value = placeholder; missingCount = 1; }
    return {
      id: `staff:${owner.id}`, name: staff.length ? "本司员额" : "编制未载", kind: "staff",
      ownerId: owner.id, ownerTitle: owner.title, value, missingCount, approx,
      known: missingCount === 0, staffItems: owner.staffItems || [],
    };
  };
  let order = 0;
  const institution = (node) => {
    const children = (node.children || []).map(institution);
    const leaf = staffLeaf(node);
    return { id: node.id, name: node.title, kind: "institution", order: order++, children: [leaf, ...children] };
  };
  const children = [];
  if (model.selfColumn) children.push(staffLeaf(model.selfColumn));
  for (const section of model.sections) children.push(institution(section));
  return { id: model.focus.id, name: model.focus.title, kind: "focus", order: -1, children, placeholder };
}

// ---------------- 自定义 tile：d3.treemap 的 tile(node, x0, y0, x1, y1) 约定 ----------------

/**
 * 在矩形条带内按权重比例水平或垂直排布同批节点坐标。
 * @param {Array<object>} nodes 当前批次节点
 * @param {number} x0 左边界
 * @param {number} y0 上边界
 * @param {number} x1 右边界
 * @param {number} y1 下边界
 * @param {boolean} horizontal 是否水平切分
 */
function positionRow(nodes, x0, y0, x1, y1, horizontal) {
  // horizontal：一行内从左到右排列，宽度按值分配；否则一列内从上到下。
  const total = d3.sum(nodes, (d) => d.value) || 1;
  let cursor = horizontal ? x0 : y0;
  for (const node of nodes) {
    const share = (node.value / total) * (horizontal ? x1 - x0 : y1 - y0);
    if (horizontal) Object.assign(node, { x0: cursor, x1: cursor + share, y0, y1 });
    else Object.assign(node, { y0: cursor, y1: cursor + share, x0, x1 });
    cursor += share;
  }
}

/**
 * 计算候选节点组放入长度为 `length` 的条带时的最差矩形长宽比。
 * @param {Array<object>} nodes 候选节点数组
 * @param {number} length 条带边长
 * @param {number} total 总剩余权重
 * @param {number} areaScale 剩余总面积
 * @returns {number} 最大长宽比数值
 */
const worstAspect = (nodes, length, total, areaScale) => {
  // 一行（长 length）放 nodes 时的最差长宽比。
  const rowValue = d3.sum(nodes, (d) => d.value);
  if (!rowValue) return Infinity;
  const thickness = (rowValue / total) * areaScale / length;
  let worst = 1;
  for (const node of nodes) {
    const along = (node.value / rowValue) * length;
    const ratio = Math.max(along / thickness, thickness / along);
    if (ratio > worst) worst = ratio;
  }
  return worst;
};

/** 有序条带（Bederson 等 2002 的 strip）：固定逐行从左到右、从上到下；当前行加入下一项使平均长宽比变差时换行。 */
export function tileOrderedStrip(parent, x0, y0, x1, y1) {
  const nodes = parent.children || [];
  const width = x1 - x0, height = y1 - y0;
  const total = d3.sum(nodes, (d) => d.value) || 1;
  const area = width * height;
  const meanAspect = (row) => {
    const rowValue = d3.sum(row, (d) => d.value);
    const thickness = (rowValue / total) * area / width;
    return d3.mean(row, (d) => { const along = (d.value / rowValue) * width; return Math.max(along / thickness, thickness / along); });
  };
  const rows = [];
  let row = [];
  for (const node of nodes) {
    if (!row.length) { row.push(node); continue; }
    if (meanAspect([...row, node]) <= meanAspect(row)) row.push(node);
    else { rows.push(row); row = [node]; }
  }
  if (row.length) rows.push(row);
  let y = y0;
  for (const items of rows) {
    const h = (d3.sum(items, (d) => d.value) / total) * height;
    positionRow(items, x0, y, x1, y + h, true);
    y += h;
  }
}

/** Pivot-by-middle（Shneiderman & Wattenberg 2001 有序树图）：取中间项为枢轴，前段占一侧，枢轴与其后若干项叠成一列，余下占另一侧，递归。 */
export function tilePivot(parent, x0, y0, x1, y1) {
  const layout = (nodes, x0, y0, x1, y1) => {
    if (!nodes.length) return;
    if (nodes.length === 1) { Object.assign(nodes[0], { x0, y0, x1, y1 }); return; }
    const horizontal = x1 - x0 >= y1 - y0;
    const total = d3.sum(nodes, (d) => d.value) || 1;
    const p = Math.floor((nodes.length - 1) / 2);
    const before = nodes.slice(0, p), pivot = nodes[p], after = nodes.slice(p + 1);
    const span = horizontal ? x1 - x0 : y1 - y0, cross = horizontal ? y1 - y0 : x1 - x0;
    const beforeSpan = (d3.sum(before, (d) => d.value) / total) * span;
    // 枢轴列包含 pivot 与 after 的前 k 项，k 取使枢轴最接近正方形的值。
    let best = { k: 0, score: Infinity };
    for (let k = 0; k <= after.length; k += 1) {
      const column = [pivot, ...after.slice(0, k)];
      const columnValue = d3.sum(column, (d) => d.value);
      const columnSpan = (columnValue / total) * span;
      const pivotCross = (pivot.value / columnValue) * cross;
      const score = Math.abs(Math.log((columnSpan || 1e-9) / (pivotCross || 1e-9)));
      if (score < best.score) best = { k, score };
    }
    const column = [pivot, ...after.slice(0, best.k)];
    const rest = after.slice(best.k);
    const columnSpan = (d3.sum(column, (d) => d.value) / total) * span;
    if (horizontal) {
      layout(before, x0, y0, x0 + beforeSpan, y1);
      const cx = x0 + beforeSpan;
      const pivotH = (pivot.value / d3.sum(column, (d) => d.value)) * (y1 - y0);
      Object.assign(pivot, { x0: cx, x1: cx + columnSpan, y0, y1: y0 + pivotH });
      layout(column.slice(1), cx, y0 + pivotH, cx + columnSpan, y1);
      layout(rest, cx + columnSpan, y0, x1, y1);
    } else {
      layout(before, x0, y0, x1, y0 + beforeSpan);
      const cy = y0 + beforeSpan;
      const pivotW = (pivot.value / d3.sum(column, (d) => d.value)) * (x1 - x0);
      Object.assign(pivot, { y0: cy, y1: cy + columnSpan, x0, x1: x0 + pivotW });
      layout(column.slice(1), x0 + pivotW, cy, x1, cy + columnSpan);
      layout(rest, x0, cy + columnSpan, x1, y1);
    }
  };
  layout(parent.children || [], x0, y0, x1, y1);
}

export const TREEMAP_ALGORITHMS = [
  { key: "squarify-sorted", label: "Squarified（按员额排序）", note: "Bruls 2000。最方，但同层按员额从大到小重排，辞典顺序丢失。", tile: d3.treemapSquarify, sorted: true },
  { key: "squarify-ordered", label: "Squarified（保持原序）", note: "同上的铺法，但不排序；顺序在数据上保留，行列方向交替，读者不易看出先后。", tile: d3.treemapSquarify },
  { key: "binary", label: "Binary（保持原序）", note: "按原序二分，每次按值把序列切成两半，较方且平衡。", tile: d3.treemapBinary },
  { key: "strip", label: "有序条带（只用横条）", note: "Bederson 2002。固定逐行从左到右，阅读顺序最清楚。", tile: tileOrderedStrip },
  { key: "pivot", label: "Pivot-by-middle（保持原序）", note: "Shneiderman & Wattenberg 2001。顺序保留、较方，但先后关系需按枢轴结构读。", tile: tilePivot },
  { key: "slice-dice", label: "Slice-and-dice（基线）", note: "逐层横竖交替切条，顺序最直观，格子最细长。", tile: d3.treemapSliceDice },
];

/**
 * 按算法排版。返回 d3 hierarchy 根（节点带 x0/y0/x1/y1）。机构节点顶部留 titleBand 写名称，
 * 这部分不按员额分配，会带来少量面积误差（由 treemapMetrics 报告）。
 */
export function layoutQuotaTreemap(tree, algorithm, { width, height, titleBand = 14, gap = 2, outer = 1 } = {}) {
  const spec = TREEMAP_ALGORITHMS.find((item) => item.key === algorithm) || TREEMAP_ALGORITHMS[0];
  const root = d3.hierarchy(tree, (d) => d.children).sum((d) => (d.children ? 0 : d.value));
  if (spec.sorted) root.sort((a, b) => b.value - a.value);
  const tile = spec.tile === d3.treemapSquarify ? d3.treemapSquarify.ratio(1) : spec.tile;
  d3.treemap()
    .size([width, height])
    .tile(tile)
    .paddingInner(gap)
    .paddingOuter(outer)
    .paddingTop((node) => (node.depth > 0 && node.children ? titleBand : outer))
    .round(false)(root);
  return root;
}

/** 指标：叶子平均/最差长宽比、面积误差、阅读顺序与数据顺序一致的兄弟组比例、能写下名称的叶子比例。 */
export function treemapMetrics(root, { minLabelSide = 14 } = {}) {
  const leaves = root.leaves();
  // 小于 2px 的格子单独计数（invisible），不进长宽比统计。
  const aspects = leaves.map((d) => { const w = d.x1 - d.x0, h = d.y1 - d.y0; return Math.min(w, h) >= 2 ? Math.max(w / h, h / w) : NaN; });
  const totalArea = (root.x1 - root.x0) * (root.y1 - root.y0);
  const drawn = d3.sum(leaves, (d) => Math.max(0, d.x1 - d.x0) * Math.max(0, d.y1 - d.y0));
  // 按面积加权：Σ|实际 − 应得| / Σ应得，避免亚像素小格主导误差。
  const areaError = d3.sum(leaves, (d) => {
    const ideal = (d.value / root.value) * drawn;
    const actual = Math.max(0, d.x1 - d.x0) * Math.max(0, d.y1 - d.y0);
    return Math.abs(actual - ideal);
  }) / (drawn || 1) / 2;
  let groups = 0, ordered = 0;
  root.each((node) => {
    const kids = (node.children || []).filter((d) => d.data.kind === "institution");
    if (kids.length < 2) return;
    groups += 1;
    const tol = 1;
    const reading = [...kids].sort((a, b) => (Math.abs(a.y0 - b.y0) > tol ? a.y0 - b.y0 : a.x0 - b.x0));
    const byColumn = [...kids].sort((a, b) => (Math.abs(a.x0 - b.x0) > tol ? a.x0 - b.x0 : a.y0 - b.y0));
    const dataOrder = [...kids].sort((a, b) => a.data.order - b.data.order);
    const same = (list) => list.every((d, i) => d === dataOrder[i]);
    if (same(reading) || same(byColumn)) ordered += 1;
  });
  const labelFit = leaves.filter((d) => Math.min(d.x1 - d.x0, d.y1 - d.y0) >= minLabelSide).length / (leaves.length || 1);
  const invisible = leaves.filter((d) => Math.min(d.x1 - d.x0, d.y1 - d.y0) < 2).length;
  return {
    leaves: leaves.length,
    meanAspect: d3.mean(aspects.filter(Number.isFinite)) ?? Infinity,
    worstAspect: d3.max(aspects.filter(Number.isFinite)) ?? Infinity,
    areaError: areaError ?? 0,
    orderPreserved: groups ? ordered / groups : 1,
    labelFit,
    invisible,
    usedShare: drawn / totalArea,
  };
}
