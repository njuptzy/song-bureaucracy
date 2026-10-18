// 宋代机构演变总览：行为按上下级关系组织的机构树，列为年份，格子为该行（折叠时含整棵子树）
// 当年的变动记载。用于在全时段、全部机构中找到变动集中的时期与分支，再下钻到演变视图。
// 数据由 scripts/build_overview.mjs 生成（public/data/overview.json）。
//
// 画在一张随视口大小的 canvas 上，按滚动位置只绘制可见的行与年份；左侧机构名一列和顶部
// 变动分布、年份轴固定不随滚动。

import "./overview.css";

const ROW_H = 18;
const LABEL_W = 270;
const UNDATED_W = 52;
const HIST_H = 86;
const AXIS_H = 30;
const HEADER_H = HIST_H + AXIS_H;
const INDENT = 13;
const ROW_BUDGET = 220;   // 按变动展开时最多新增的行数（顶层行不计）
const MIN_EXPAND = 6;     // 子树变动少于此数的不自动展开

const CATEGORIES = [
  { key: "set", label: "设置·恢复", color: "#3f7a62" },
  { key: "abolish", label: "罢废", color: "#761d18" },
  { key: "rename", label: "改称", color: "#c8934a" },
  { key: "split", label: "分拆·合并·并入", color: "#3d5a8c" },
  { key: "affil", label: "改隶·职掌转移", color: "#85558f" },
  { key: "staff", label: "编制（下属官职）", color: "#a39079" },
];
const CAT_INDEX = Object.fromEntries(CATEGORIES.map((item, index) => [item.key, index]));
const NCAT = CATEGORIES.length;
const TIME_TYPE_LABEL = { exact: "精确", bounded: "推定时段", range: "时间范围", undated: "年代未明" };

const $ = (id) => document.getElementById(id);
const stage = $("stage");
const canvas = $("canvas");
const scroller = $("scroller");
const spacer = $("spacer");
const tooltip = $("tooltip");
const drawer = $("drawer");
const drawerBody = $("drawer-body");
const ctx = canvas.getContext("2d");

const state = {
  timeMode: "density",
  zoom: 1,
  sortMode: "dictionary",
  showQuiet: false,
  expanded: new Set(),
  selectedRow: null,
  selectedYear: null,
  hover: null,
};

let model = null;   // 数据与预计算的聚合
let rows = [];      // 当前可见行
let xs = null;      // 年份左边界（内容坐标，不含左侧标签列），长度 nYears + 1
let timeWidth = 0;

const escapeHtml = (text) => String(text ?? "").replace(/[&<>"']/g, (ch) => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]
));

// ---------- 数据预计算 ----------

function buildModel(data) {
  const { start, end } = data.meta;
  const nYears = end - start + 1;
  const nodes = new Map();
  for (const item of data.institutions) {
    nodes.set(item.id, {
      ...item,
      children: [],
      depth: 0,
      own: new Float32Array(nYears * NCAT),
      sub: null,
      ownPresence: new Uint8Array(nYears),
      subPresence: null,
      subSize: 1,
      ownEvents: [],
      ownUndated: 0,
      subUndated: 0,
      ownTotal: 0,
      subTotal: 0,
    });
  }
  const roots = [];
  for (const node of nodes.values()) {
    const parent = node.parent != null ? nodes.get(node.parent) : null;
    if (parent) parent.children.push(node);
    else roots.push(node);
    for (const [from, to] of node.present) {
      for (let year = from; year <= to; year += 1) node.ownPresence[year - start] = 1;
    }
  }
  // 时间上：精确与推定为单年的记在该年；跨多年的范围平均摊到各年（用于汇总色深与分布）。
  const histogram = new Float32Array(nYears * NCAT);
  let undatedTotal = 0;
  for (const event of data.events) {
    const node = nodes.get(event.org);
    if (!node) continue;
    node.ownEvents.push(event);
    const cat = CAT_INDEX[event.cat];
    if (event.y0 == null) {
      node.ownUndated += 1;
      undatedTotal += 1;
      continue;
    }
    const span = event.y1 - event.y0 + 1;
    for (let year = event.y0; year <= event.y1; year += 1) {
      const index = (year - start) * NCAT + cat;
      node.own[index] += 1 / span;
      histogram[index] += 1 / span;
    }
    node.ownTotal += 1;
  }
  // 子树汇总（后序遍历）。
  const visit = (node, depth) => {
    node.depth = depth;
    node.sub = Float32Array.from(node.own);
    node.subPresence = Uint16Array.from(node.ownPresence);
    node.subUndated = node.ownUndated;
    node.subTotal = node.ownTotal;
    node.subSize = 1;
    for (const child of node.children) {
      visit(child, depth + 1);
      for (let i = 0; i < node.sub.length; i += 1) node.sub[i] += child.sub[i];
      for (let i = 0; i < nYears; i += 1) node.subPresence[i] += child.subPresence[i];
      node.subUndated += child.subUndated;
      node.subTotal += child.subTotal;
      node.subSize += child.subSize;
    }
  };
  roots.forEach((root) => visit(root, 0));
  const yearTotals = new Float32Array(nYears);
  for (let y = 0; y < nYears; y += 1) {
    for (let c = 0; c < NCAT; c += 1) yearTotals[y] += histogram[y * NCAT + c];
  }
  return { data, start, end, nYears, nodes, roots, histogram, yearTotals, undatedTotal, names: data.names };
}

const activityOf = (node) => node.subTotal + node.subUndated;

function sortedChildren(list) {
  const items = state.showQuiet ? list.slice() : list.filter((node) => activityOf(node) > 0);
  if (state.sortMode === "activity") items.sort((a, b) => activityOf(b) - activityOf(a) || a.id - b.id);
  else items.sort((a, b) => a.id - b.id);
  return items;
}

// 按变动展开：从顶层开始，反复展开当前可见行中子树变动最多的一行，直到行数达到上限。
function autoExpand() {
  state.expanded.clear();
  let added = 0;
  const frontier = sortedChildren(model.roots);
  while (frontier.length) {
    frontier.sort((a, b) => activityOf(b) - activityOf(a));
    const node = frontier.shift();
    const kids = sortedChildren(node.children);
    if (!kids.length || activityOf(node) < MIN_EXPAND) continue;
    if (added + kids.length > ROW_BUDGET) continue;
    state.expanded.add(node.id);
    added += kids.length;
    frontier.push(...kids);
  }
}

function flattenRows() {
  const result = [];
  const walk = (list) => {
    for (const node of sortedChildren(list)) {
      result.push(node);
      if (state.expanded.has(node.id)) walk(node.children);
    }
  };
  walk(model.roots);
  rows = result;
}

const hasVisibleChildren = (node) => sortedChildren(node.children).length > 0;
const isCollapsed = (node) => hasVisibleChildren(node) && !state.expanded.has(node.id);

// ---------- 时间比例尺 ----------

function availableTimeWidth() {
  return Math.max(400, stage.clientWidth - LABEL_W - UNDATED_W - 2);
}

function buildScale() {
  const { nYears, yearTotals } = model;
  const max = Math.max(...yearTotals);
  const weights = Array.from(yearTotals, (value) => (
    state.timeMode === "uniform" ? 1 : 1 + 7 * Math.sqrt(value / max)
  ));
  const sum = weights.reduce((a, b) => a + b, 0);
  timeWidth = Math.round(availableTimeWidth() * state.zoom);
  xs = new Float64Array(nYears + 1);
  for (let i = 0; i < nYears; i += 1) xs[i + 1] = xs[i] + (weights[i] / sum) * timeWidth;
}

function yearAtX(x) {
  if (x < 0 || x >= timeWidth) return null;
  let lo = 0;
  let hi = model.nYears;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid;
    else hi = mid;
  }
  return lo;
}

// ---------- 绘制 ----------

function resizeCanvas() {
  const ratio = window.devicePixelRatio || 1;
  const width = stage.clientWidth;
  const height = stage.clientHeight;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
}

function layout() {
  flattenRows();
  buildScale();
  spacer.style.width = `${LABEL_W + timeWidth + UNDATED_W}px`;
  spacer.style.height = `${HEADER_H + rows.length * ROW_H + 24}px`;
  draw();
}

// 色深：变动数取平方根后映射到纸色与深红之间。
function heatColor(value, max) {
  const t = Math.min(1, Math.sqrt(value / max));
  const from = [245, 240, 230];
  const to = [118, 29, 24];
  const mix = from.map((c, i) => Math.round(c + (to[i] - c) * (0.12 + 0.88 * t)));
  return `rgb(${mix[0]},${mix[1]},${mix[2]})`;
}

function draw() {
  if (!model) return;
  const width = stage.clientWidth;
  const height = stage.clientHeight;
  const left = scroller.scrollLeft;
  const top = scroller.scrollTop;
  const timeRight = width - UNDATED_W;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#f5f0e6";
  ctx.fillRect(0, 0, width, height);

  const firstRow = Math.max(0, Math.floor(top / ROW_H));
  const lastRow = Math.min(rows.length - 1, Math.ceil((top + height - HEADER_H) / ROW_H));
  const firstYear = Math.max(0, yearAtX(left) ?? 0);
  const lastYear = Math.min(model.nYears - 1, yearAtX(left + timeRight - LABEL_W) ?? model.nYears - 1);
  const screenX = (contentX) => LABEL_W + contentX - left;

  // 矩阵
  ctx.save();
  ctx.beginPath();
  ctx.rect(LABEL_W, HEADER_H, timeRight - LABEL_W, height - HEADER_H);
  ctx.clip();
  for (let r = firstRow; r <= lastRow; r += 1) {
    const node = rows[r];
    const y = HEADER_H + r * ROW_H - top;
    if (r % 2) {
      ctx.fillStyle = "rgba(236, 227, 210, 0.35)";
      ctx.fillRect(LABEL_W, y, timeRight - LABEL_W, ROW_H);
    }
    if (isCollapsed(node)) drawAggregateRow(node, y, firstYear, lastYear, screenX);
    else drawOwnRow(node, y, firstYear, lastYear, screenX);
    if (state.selectedRow === node.id) {
      ctx.strokeStyle = "#c8934a";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(LABEL_W + 0.5, y + 0.5, timeRight - LABEL_W - 1, ROW_H - 1);
    }
  }
  if (state.selectedYear != null) {
    const x0 = screenX(xs[state.selectedYear]);
    const x1 = screenX(xs[state.selectedYear + 1]);
    ctx.fillStyle = "rgba(200, 147, 74, 0.18)";
    ctx.fillRect(x0, HEADER_H, Math.max(1.5, x1 - x0), height - HEADER_H);
  }
  ctx.restore();

  drawHeader(width, left, firstYear, lastYear, screenX, timeRight);
  drawLabels(firstRow, lastRow, top, height);
  drawUndatedColumn(firstRow, lastRow, top, width, height);
  drawHover(screenX, height, top);
}

function drawAggregateRow(node, y, firstYear, lastYear, screenX) {
  const size = node.subSize;
  let maxValue = 0.0001;
  for (let i = 0; i < model.nYears; i += 1) {
    let value = 0;
    for (let c = 0; c < NCAT; c += 1) value += node.sub[i * NCAT + c];
    if (value > maxValue) maxValue = value;
  }
  const globalMax = 6;
  for (let i = firstYear; i <= lastYear; i += 1) {
    const x0 = screenX(xs[i]);
    const w = Math.max(0.6, screenX(xs[i + 1]) - x0);
    const present = node.subPresence[i];
    if (present) {
      ctx.fillStyle = `rgba(122, 101, 88, ${0.07 + 0.2 * Math.min(1, present / Math.max(4, size * 0.6))})`;
      ctx.fillRect(x0, y + 3, w, ROW_H - 6);
    }
    let value = 0;
    for (let c = 0; c < NCAT; c += 1) value += node.sub[i * NCAT + c];
    if (value > 0.001) {
      ctx.fillStyle = heatColor(value, Math.max(globalMax, maxValue * 0.6));
      ctx.fillRect(x0, y + 2, w, ROW_H - 4);
    }
  }
}

function drawOwnRow(node, y, firstYear, lastYear, screenX) {
  // 存续：细底带
  ctx.fillStyle = "rgba(122, 101, 88, 0.22)";
  for (const [from, to] of node.present) {
    const a = from - model.start;
    const b = to - model.start;
    if (b < firstYear || a > lastYear) continue;
    const x0 = screenX(xs[a]);
    const x1 = screenX(xs[b + 1]);
    ctx.fillRect(x0, y + ROW_H / 2 - 2, x1 - x0, 4);
  }
  // 改隶（截面中上级变化）：顶部小刻度
  ctx.fillStyle = "#85558f";
  for (const year of node.reparent) {
    const i = year - model.start;
    if (i < firstYear || i > lastYear) continue;
    const x = screenX((xs[i] + xs[i + 1]) / 2);
    ctx.fillRect(x - 0.75, y + 1, 1.5, 4);
  }
  // 跨多年的范围：半透明横条
  for (const event of node.ownEvents) {
    if (event.y0 == null || event.y1 === event.y0) continue;
    const a = event.y0 - model.start;
    const b = event.y1 - model.start;
    if (b < firstYear || a > lastYear) continue;
    ctx.fillStyle = CATEGORIES[CAT_INDEX[event.cat]].color;
    ctx.globalAlpha = 0.28;
    ctx.fillRect(screenX(xs[a]), y + ROW_H - 6, screenX(xs[b + 1]) - screenX(xs[a]), 3);
    ctx.globalAlpha = 1;
  }
  // 单年记载：按类别竖向叠放小块；推定时段画空心
  const byYear = new Map();
  for (const event of node.ownEvents) {
    if (event.y0 == null || event.y1 !== event.y0) continue;
    const i = event.y0 - model.start;
    if (i < firstYear || i > lastYear) continue;
    if (!byYear.has(i)) byYear.set(i, []);
    byYear.get(i).push(event);
  }
  for (const [i, list] of byYear) {
    list.sort((a, b) => CAT_INDEX[a.cat] - CAT_INDEX[b.cat]);
    const x0 = screenX(xs[i]);
    const w = Math.max(2.5, Math.min(9, screenX(xs[i + 1]) - x0 - 0.5));
    const cx = (screenX(xs[i]) + screenX(xs[i + 1])) / 2;
    const n = Math.min(list.length, 4);
    const h = Math.max(2.5, (ROW_H - 4) / n - 0.5);
    for (let k = 0; k < n; k += 1) {
      const event = list[k];
      const color = CATEGORIES[CAT_INDEX[event.cat]].color;
      const yy = y + ROW_H - 2 - (k + 1) * (h + 0.5);
      if (event.tt === "bounded") {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.2;
        ctx.strokeRect(cx - w / 2 + 0.6, yy + 0.6, w - 1.2, h - 1.2);
      } else {
        ctx.fillStyle = color;
        ctx.fillRect(cx - w / 2, yy, w, h);
      }
    }
    if (list.length > 4) {
      ctx.fillStyle = "#3a2a22";
      ctx.fillRect(cx - 1, y, 2, 2);
    }
  }
}

function drawHeader(width, left, firstYear, lastYear, screenX, timeRight) {
  ctx.fillStyle = "#f5f0e6";
  ctx.fillRect(0, 0, width, HEADER_H);
  // 各年变动分布（按类别堆叠）
  const max = Math.max(...model.yearTotals);
  const base = HIST_H - 6;
  // 高度取平方根：元丰五年一年即有三百余条，线性比例会压平其余年份。
  const scale = (HIST_H - 18) / Math.sqrt(max);
  ctx.save();
  ctx.beginPath();
  ctx.rect(LABEL_W, 0, timeRight - LABEL_W, HEADER_H);
  ctx.clip();
  for (let i = firstYear; i <= lastYear; i += 1) {
    const x0 = screenX(xs[i]);
    const w = Math.max(0.6, screenX(xs[i + 1]) - x0 - (screenX(xs[i + 1]) - x0 > 3 ? 0.5 : 0));
    let yTop = base;
    const total = model.yearTotals[i];
    const unit = total ? (Math.sqrt(total) * scale) / total : 0;
    for (let c = 0; c < NCAT; c += 1) {
      const value = model.histogram[i * NCAT + c];
      if (!value) continue;
      const h = value * unit;
      ctx.fillStyle = CATEGORIES[c].color;
      ctx.fillRect(x0, yTop - h, w, h);
      yTop -= h;
    }
  }
  if (state.selectedYear != null) {
    const x0 = screenX(xs[state.selectedYear]);
    const x1 = screenX(xs[state.selectedYear + 1]);
    ctx.fillStyle = "rgba(200, 147, 74, 0.25)";
    ctx.fillRect(x0, 0, Math.max(1.5, x1 - x0), HEADER_H);
  }
  // 年份轴：间距足够时才写字
  ctx.strokeStyle = "#cdb99b";
  ctx.beginPath();
  ctx.moveTo(LABEL_W, HIST_H + 0.5);
  ctx.lineTo(timeRight, HIST_H + 0.5);
  ctx.stroke();
  ctx.font = "11px 'Songti SC', serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (let i = firstYear; i <= lastYear; i += 1) {
    const year = model.start + i;
    const cx = screenX((xs[i] + xs[i + 1]) / 2);
    const major = year % 10 === 0;
    ctx.fillStyle = "#cdb99b";
    if (major || screenX(xs[i + 1]) - screenX(xs[i]) > 6) ctx.fillRect(cx - 0.5, HIST_H, 1, major ? 6 : 3);
  }
  // 年份文字按整五十、整十、整五、单年的先后放置，互不重叠。
  const placed = [];
  const textW = 28;
  for (const step of [50, 10, 5, 1]) {
    for (let i = firstYear; i <= lastYear; i += 1) {
      const year = model.start + i;
      if (year % step) continue;
      const cx = screenX((xs[i] + xs[i + 1]) / 2);
      if (placed.some((other) => Math.abs(other.cx - cx) < textW + 2)) continue;
      placed.push({ cx, year, step });
    }
  }
  for (const { cx, year, step } of placed) {
    ctx.fillStyle = step >= 10 ? "#3a2a22" : "#7a6558";
    ctx.fillText(String(year), cx, HIST_H + 8);
  }
  ctx.restore();
  ctx.strokeStyle = "#cdb99b";
  ctx.beginPath();
  ctx.moveTo(0, HEADER_H - 0.5);
  ctx.lineTo(width, HEADER_H - 0.5);
  ctx.stroke();
  // 左上角说明
  ctx.fillStyle = "#7a6558";
  ctx.font = "12px 'Songti SC', serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillText("各年变动记载", 14, 22);
  ctx.fillStyle = "#a39079";
  ctx.font = "11px 'Songti SC', serif";
  ctx.fillText(`高度取平方根，峰值 ${max.toFixed(0)} 条/年`, 14, 40);
  ctx.fillStyle = "#3a2a22";
  ctx.font = "12px 'Songti SC', serif";
  ctx.fillText("机构（按上下级）", 14, HEADER_H - 10);
  ctx.textAlign = "right";
  ctx.fillStyle = "#7a6558";
  ctx.fillText("变动", LABEL_W - 10, HEADER_H - 10);
}

function drawLabels(firstRow, lastRow, top, height) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, HEADER_H, LABEL_W, height - HEADER_H);
  ctx.clip();
  ctx.fillStyle = "#f5f0e6";
  ctx.fillRect(0, HEADER_H, LABEL_W, height - HEADER_H);
  ctx.textBaseline = "middle";
  for (let r = firstRow; r <= lastRow; r += 1) {
    const node = rows[r];
    const y = HEADER_H + r * ROW_H - top;
    const cy = y + ROW_H / 2;
    if (state.selectedRow === node.id || state.hover?.row === r) {
      ctx.fillStyle = state.selectedRow === node.id ? "rgba(200, 147, 74, 0.25)" : "rgba(236, 227, 210, 0.8)";
      ctx.fillRect(0, y, LABEL_W, ROW_H);
    }
    const x = 10 + node.depth * INDENT;
    if (hasVisibleChildren(node)) {
      ctx.fillStyle = "#8c2a22";
      ctx.font = "10px sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(state.expanded.has(node.id) ? "▾" : "▸", x, cy);
    }
    ctx.fillStyle = node.depth === 0 ? "#3a2a22" : "#4a372d";
    ctx.font = `${node.depth === 0 ? 13 : 12}px 'Songti SC', serif`;
    ctx.textAlign = "left";
    let title = node.title;
    const maxW = LABEL_W - x - 14 - 46;
    while (ctx.measureText(title).width > maxW && title.length > 1) title = title.slice(0, -1);
    if (title !== node.title) title = `${title.slice(0, -1)}…`;
    ctx.fillText(title, x + 12, cy + 0.5);
    const total = isCollapsed(node) ? node.subTotal + node.subUndated : node.ownTotal + node.ownUndated;
    if (total) {
      ctx.fillStyle = "#a39079";
      ctx.font = "11px 'Songti SC', serif";
      ctx.textAlign = "right";
      const sizeNote = isCollapsed(node) ? `${node.subSize - 1}属 ` : "";
      ctx.fillText(`${sizeNote}${total}`, LABEL_W - 10, cy + 0.5);
    }
  }
  ctx.restore();
  ctx.strokeStyle = "#cdb99b";
  ctx.beginPath();
  ctx.moveTo(LABEL_W - 0.5, 0);
  ctx.lineTo(LABEL_W - 0.5, height);
  ctx.stroke();
}

function drawUndatedColumn(firstRow, lastRow, top, width, height) {
  const x = width - UNDATED_W;
  ctx.fillStyle = "#efe8da";
  ctx.fillRect(x, 0, UNDATED_W, height);
  ctx.strokeStyle = "#cdb99b";
  ctx.beginPath();
  ctx.moveTo(x + 0.5, 0);
  ctx.lineTo(x + 0.5, height);
  ctx.stroke();
  ctx.fillStyle = "#7a6558";
  ctx.font = "11px 'Songti SC', serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillText("年代", x + UNDATED_W / 2, HIST_H + 12);
  ctx.fillText("未明", x + UNDATED_W / 2, HIST_H + 25);
  ctx.fillStyle = "#a39079";
  ctx.fillText(String(model.undatedTotal), x + UNDATED_W / 2, HIST_H - 8);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, HEADER_H, UNDATED_W, height - HEADER_H);
  ctx.clip();
  ctx.textBaseline = "middle";
  for (let r = firstRow; r <= lastRow; r += 1) {
    const node = rows[r];
    const value = isCollapsed(node) ? node.subUndated : node.ownUndated;
    if (!value) continue;
    const y = HEADER_H + r * ROW_H - top;
    const w = Math.min(UNDATED_W - 12, 4 + Math.sqrt(value) * 5);
    ctx.fillStyle = "rgba(122, 101, 88, 0.3)";
    ctx.fillRect(x + 6, y + 4, w, ROW_H - 8);
    ctx.fillStyle = "#3a2a22";
    ctx.textAlign = "right";
    ctx.fillText(String(value), x + UNDATED_W - 6, y + ROW_H / 2 + 0.5);
  }
  ctx.restore();
}

function drawHover(screenX, height, top) {
  const hover = state.hover;
  if (!hover || hover.year == null) return;
  const x0 = screenX(xs[hover.year]);
  const x1 = screenX(xs[hover.year + 1]);
  ctx.strokeStyle = "rgba(58, 42, 34, 0.45)";
  ctx.lineWidth = 1;
  ctx.strokeRect(x0 + 0.5, 0.5, Math.max(1, x1 - x0 - 1), HIST_H - 1);
  if (hover.row != null) {
    const y = HEADER_H + hover.row * ROW_H - top;
    ctx.strokeRect(x0 + 0.5, y + 0.5, Math.max(1, x1 - x0 - 1), ROW_H - 1);
  }
}

// ---------- 交互 ----------

function hitTest(event) {
  const rect = stage.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  const width = stage.clientWidth;
  const region = x < LABEL_W ? "label" : x >= width - UNDATED_W ? "undated" : "time";
  const year = region === "time" ? yearAtX(x - LABEL_W + scroller.scrollLeft) : null;
  if (y < HEADER_H) return { region: y < HIST_H ? "histogram" : "axis", year, row: null, x, y };
  const row = Math.floor((y - HEADER_H + scroller.scrollTop) / ROW_H);
  return { region, year, row: row >= 0 && row < rows.length ? row : null, x, y };
}

function rowEvents(node, collapsed) {
  if (!collapsed) return node.ownEvents.map((event) => ({ event, node }));
  const list = [];
  const walk = (current) => {
    for (const event of current.ownEvents) list.push({ event, node: current });
    current.children.forEach(walk);
  };
  walk(node);
  return list;
}

const coversYear = (event, year) => event.y0 != null && event.y0 <= year && event.y1 >= year;

function showTooltip(hit, event) {
  const node = hit.row != null ? rows[hit.row] : null;
  let html = "";
  if (hit.region === "histogram" && hit.year != null) {
    const year = model.start + hit.year;
    html = `<h3>${year}年</h3>`;
    CATEGORIES.forEach((cat, c) => {
      const value = model.histogram[hit.year * NCAT + c];
      if (value) html += `<div class="row"><span>${cat.label}</span><span>${formatCount(value)}</span></div>`;
    });
    html += `<div class="hint">点击查看当年全部变动记载</div>`;
  } else if (node && hit.region === "time" && hit.year != null) {
    const year = model.start + hit.year;
    const collapsed = isCollapsed(node);
    const source = collapsed ? node.sub : node.own;
    html = `<h3>${escapeHtml(node.title)} · ${year}年</h3>`;
    html += collapsed
      ? `<div class="muted">含下级 ${node.subSize - 1} 个机构；当年存续 ${node.subPresence[hit.year]} 个</div>`
      : `<div class="muted">${node.ownPresence[hit.year] ? "当年存续" : "当年不在存续截面中"}</div>`;
    let any = false;
    CATEGORIES.forEach((cat, c) => {
      const value = source[hit.year * NCAT + c];
      if (value > 0.001) {
        any = true;
        html += `<div class="row"><span>${cat.label}</span><span>${formatCount(value)}</span></div>`;
      }
    });
    if (!any) html += `<div class="muted">当年无变动记载</div>`;
    if (!collapsed && node.reparent.includes(year)) html += `<div class="muted">截面中上级于当年改变</div>`;
    if (any) html += `<div class="hint">点击查看记载</div>`;
  } else if (node && hit.region === "label") {
    html = `<h3>${escapeHtml(node.title)}</h3><div class="muted">本机构变动 ${node.ownTotal + node.ownUndated} 条`
      + (node.children.length ? `；含下级 ${node.subSize - 1} 个，合计 ${node.subTotal + node.subUndated} 条` : "")
      + `</div><div class="hint">${hasVisibleChildren(node) ? "点击展开或收起；" : ""}双击查看全部记载</div>`;
  } else if (node && hit.region === "undated") {
    const value = isCollapsed(node) ? node.subUndated : node.ownUndated;
    if (!value) return hideTooltip();
    html = `<h3>${escapeHtml(node.title)}</h3><div class="muted">年代未明的变动记载 ${value} 条</div><div class="hint">点击查看</div>`;
  }
  if (!html) return hideTooltip();
  tooltip.innerHTML = html;
  tooltip.hidden = false;
  const pad = 14;
  const box = tooltip.getBoundingClientRect();
  let left = event.clientX + pad;
  let top = event.clientY + pad;
  if (left + box.width > window.innerWidth - 8) left = event.clientX - box.width - pad;
  if (top + box.height > window.innerHeight - 8) top = event.clientY - box.height - pad;
  tooltip.style.left = `${left}px`;
  tooltip.style.top = `${top}px`;
}

const formatCount = (value) => (Math.abs(value - Math.round(value)) < 0.01 ? String(Math.round(value)) : value.toFixed(1));
function hideTooltip() { tooltip.hidden = true; }

function openDrawer(title, subtitle, items) {
  const byYear = new Map();
  for (const item of items) {
    const key = item.event.y0 == null ? "年代未明"
      : item.event.y0 === item.event.y1 ? `${item.event.y0}年` : `${item.event.y0}—${item.event.y1}年`;
    if (!byYear.has(key)) byYear.set(key, []);
    byYear.get(key).push(item);
  }
  const keys = [...byYear.keys()].sort((a, b) => (
    a === "年代未明" ? 1 : b === "年代未明" ? -1 : parseInt(a, 10) - parseInt(b, 10)
  ));
  let html = `<h3>${escapeHtml(title)}</h3><div class="muted">${escapeHtml(subtitle)}</div>`;
  if (!items.length) html += `<p class="muted">没有变动记载。</p>`;
  for (const key of keys) {
    html += `<h4>${key}</h4>`;
    for (const { event, node } of byYear.get(key)) {
      const cat = CATEGORIES[CAT_INDEX[event.cat]];
      const uncertain = event.tt !== "exact";
      const sourceName = model.names[event.src] || "";
      const subject = event.src === node.id ? escapeHtml(node.title)
        : `${escapeHtml(node.title)} · ${escapeHtml(sourceName)}`;
      html += `<div class="event"><span class="tag${uncertain ? " uncertain" : ""}" style="background:${cat.color};${uncertain ? `color:${cat.color};border-color:${cat.color}` : ""}">${cat.label}</span>`
        + `<b>${subject}</b>`
        + `<a href="./index.html?view=evolution&entity=${event.src}" target="_blank" rel="noopener">演变视图</a>`
        + `<p>${escapeHtml(event.time)}${uncertain ? `（${TIME_TYPE_LABEL[event.tt] || event.tt}）` : ""}：${escapeHtml(event.text)}</p></div>`;
    }
  }
  drawerBody.innerHTML = html;
  drawer.hidden = false;
  drawer.scrollTop = 0;
}

function closeDrawer() {
  drawer.hidden = true;
  state.selectedRow = null;
  state.selectedYear = null;
  draw();
}

let clickTimer = null;
scroller.addEventListener("click", (event) => {
  const hit = hitTest(event);
  if (hit.region === "label" && hit.row != null) {
    // 单击展开/收起；双击打开记载。延迟区分两者。
    clearTimeout(clickTimer);
    clickTimer = setTimeout(() => {
      const node = rows[hit.row];
      if (!hasVisibleChildren(node)) return openRow(node, null);
      if (state.expanded.has(node.id)) state.expanded.delete(node.id);
      else state.expanded.add(node.id);
      layout();
    }, 220);
    return;
  }
  if (hit.region === "histogram" && hit.year != null) {
    const year = model.start + hit.year;
    state.selectedYear = hit.year;
    state.selectedRow = null;
    const items = [];
    for (const node of model.nodes.values()) {
      for (const item of node.ownEvents) if (coversYear(item, year)) items.push({ event: item, node });
    }
    openDrawer(`${year}年的变动记载`, `共 ${items.length} 条（含覆盖该年的时间范围）`, items);
    draw();
    return;
  }
  if (hit.row == null) return;
  const node = rows[hit.row];
  if (hit.region === "time" && hit.year != null) openRow(node, hit.year);
  else if (hit.region === "undated") openRow(node, "undated");
});

scroller.addEventListener("dblclick", (event) => {
  const hit = hitTest(event);
  if (hit.region !== "label" || hit.row == null) return;
  clearTimeout(clickTimer);
  openRow(rows[hit.row], null);
});

function openRow(node, yearIndex) {
  const collapsed = isCollapsed(node);
  const all = rowEvents(node, collapsed);
  let items = all;
  let subtitle = collapsed ? `含下级 ${node.subSize - 1} 个机构` : "本机构及其下属官职";
  let title = node.title;
  if (yearIndex === "undated") {
    items = all.filter(({ event }) => event.y0 == null);
    title += " · 年代未明";
  } else if (yearIndex != null) {
    const year = model.start + yearIndex;
    items = all.filter(({ event }) => coversYear(event, year));
    title += ` · ${year}年`;
    state.selectedYear = yearIndex;
  } else {
    state.selectedYear = null;
  }
  subtitle += `，${items.length} 条记载`;
  state.selectedRow = node.id;
  openDrawer(title, subtitle, items);
  draw();
}

scroller.addEventListener("mousemove", (event) => {
  const hit = hitTest(event);
  const previous = state.hover;
  state.hover = hit;
  if (!previous || previous.row !== hit.row || previous.year !== hit.year || previous.region !== hit.region) draw();
  showTooltip(hit, event);
  scroller.style.cursor = (hit.region === "label" && hit.row != null) || hit.region === "histogram" ? "pointer" : "default";
});
scroller.addEventListener("mouseleave", () => {
  state.hover = null;
  hideTooltip();
  draw();
});
scroller.addEventListener("scroll", () => {
  hideTooltip();
  draw();
}, { passive: true });

$("drawer-close").addEventListener("click", closeDrawer);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !drawer.hidden) closeDrawer();
});

$("time-mode").addEventListener("change", (event) => {
  state.timeMode = event.target.value;
  layout();
});
$("zoom").addEventListener("input", (event) => {
  const centerRatio = (scroller.scrollLeft + (stage.clientWidth - LABEL_W - UNDATED_W) / 2) / Math.max(1, timeWidth);
  state.zoom = Number(event.target.value);
  layout();
  scroller.scrollLeft = centerRatio * timeWidth - (stage.clientWidth - LABEL_W - UNDATED_W) / 2;
});
$("sort-mode").addEventListener("change", (event) => {
  state.sortMode = event.target.value;
  layout();
});
$("show-quiet").addEventListener("change", (event) => {
  state.showQuiet = event.target.checked;
  layout();
});
$("expand-auto").addEventListener("click", () => {
  autoExpand();
  layout();
});
$("collapse-all").addEventListener("click", () => {
  state.expanded.clear();
  layout();
  scroller.scrollTop = 0;
});
$("search").addEventListener("change", (event) => {
  const query = event.target.value.trim();
  if (!query) return;
  const matches = [...model.nodes.values()].filter((node) => node.title === query);
  const node = matches[0] || [...model.nodes.values()].find((item) => item.title.includes(query));
  if (!node) return;
  // 无变动记载的机构默认不显示，查找到时一并显示。
  if (activityOf(node) === 0 && !state.showQuiet) {
    state.showQuiet = true;
    $("show-quiet").checked = true;
  }
  for (let parent = model.nodes.get(node.parent); parent; parent = model.nodes.get(parent.parent)) {
    state.expanded.add(parent.id);
  }
  layout();
  const index = rows.indexOf(node);
  if (index >= 0) scroller.scrollTop = Math.max(0, index * ROW_H - (stage.clientHeight - HEADER_H) / 3);
  state.selectedRow = node.id;
  draw();
});

new ResizeObserver(() => {
  resizeCanvas();
  if (model) layout();
}).observe(stage);

function renderLegend() {
  const items = CATEGORIES.map((cat) => `<span><i class="swatch" style="background:${cat.color}"></i>${cat.label}</span>`);
  items.push(`<span><i class="swatch hollow"></i>推定时段（如“宋初”）</span>`);
  items.push(`<span><i class="swatch span"></i>跨年时间范围</span>`);
  items.push(`<span><i class="swatch" style="background:${heatColor(3, 6)}"></i>折叠行：子树变动多少</span>`);
  items.push(`<span><i class="swatch" style="background:rgba(122,101,88,0.25)"></i>存续</span>`);
  $("legend").innerHTML = items.join("");
}

fetch("./data/overview.json", { cache: "no-store" })
  .then((response) => {
    if (!response.ok) throw new Error(`读取 overview.json 失败：${response.status}`);
    return response.json();
  })
  .then((data) => {
    model = buildModel(data);
    $("institution-names").innerHTML = [...model.nodes.values()]
      .map((node) => `<option value="${escapeHtml(node.title)}"></option>`).join("");
    renderLegend();
    resizeCanvas();
    autoExpand();
    layout();
  })
  .catch((error) => {
    stage.innerHTML = `<p style="padding:24px;color:#761d18">${escapeHtml(error.message)}。请先运行 node scripts/build_overview.mjs 生成数据。</p>`;
  });
