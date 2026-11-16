/**
 * 机构沿革基础时间比例尺、数据模型索引、视觉编码常量与通用浮层模块（model.js）
 * 合并原 common.js 与 ribbon_data.js
 */
import * as d3Module from "d3";
import CONFIG from "./config.js";
import { installHoverTips } from "../utils/hover_tip.js";
import { bindHierarchyHistory } from "../utils/hierarchy_history.js";
import { HISTORY_GEOMETRY } from "../layout/timeline_layout.js";
import {
  applyPhaseResponse, loadPhaseSummary, loadTimelineBootstrap, phaseProgressLabel,
} from "./data_loader.js";
import {
  adaptRelationData, buildExternalEndpointGroups, createDisplayParentResolver,
  expandCollectiveLinks, hasLocatedRecord, inferLifecycleKinds,
  institutionRelationCandidates, projectInstitutionScope, splitReassignedSegments,
} from "./relation_graph.js";
import {
  buildDirectGroups, buildStaffRows, canPlaceFamilyBlock,
  familyDescendants, familyTemporalSections, staffSegmentGeometry,
} from "./layout.js";
import {
  bindHoverIntent, buildDirectFocus, isDirectExpanded,
  revealDirectExpansion, toggleDirectExpansion, traceLineage, updateFocusSelection,
} from "./time_warp.js";
import { applyPossibleOutline, rootEventMarkers } from "./renderer.js";

// 机构沿革图公共模块：分期、节点、史料卡片、时间比例尺、数据整理、提示与详情。
// 与具体机构有关的（时间范围、分期、大事、史料卡片、编制条、合称）取自机构配置（config.js）

// 原生 title 提示统一换成与纸纹对齐的悬停卡（与主项目同一模块）
if (typeof document !== "undefined") {
  installHoverTips({ paperUrl: new URL("../assets/timeline/paper.png", import.meta.url).href });
}

const d3 = globalThis.d3 || d3Module;

export const START = CONFIG.range[0];
export const END = CONFIG.range[1];
export const WIDTH = 2600;
export const LEFT = 285;
export const RIGHT = 230;
export const EPS = 1e-6;
export const GAP = 1.4;          // 子带之间的细缝
export const EASE = 10;          // 转折过渡的半宽（像素）

// 由外到内逐层变浅
export const DEPTH_FILL = ["#351704", "#563905", "#756156", "#918069", "#a89a85"];
export const STRIP_FILL = { 长官: "#a5a68d", 副贰: "#c3c3ad" };
export const GOLD = "#918069";

export const PHASES = CONFIG.phases;

export const MILESTONES = CONFIG.milestones;

export const CARDS = CONFIG.cards;

export const STRIPS = CONFIG.staffStrips;

export const COLLECTIVE_ALIASES = CONFIG.aliases;


/**
 * 转义文本中的 `& < > "` 特殊字符以安全拼装浮层 HTML。
 * @param {any} value 原始值
 * @returns {string} HTML 安全字符串
 */
export const escapeHtml = (value) => String(value ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
/**
 * 按西文窄字与汉字等宽经验系数快速估算单行文本像素宽度。
 * @param {string} text 文本内容
 * @param {number} size 字号（px）
 * @returns {number} 估算宽度（px）
 */
export const textWidth = (text, size) => [...String(text)].reduce((sum, ch) => sum + (/[\x00-\xff]/.test(ch) ? size * 0.55 : size), 0);
/**
 * 将浮点时刻与可选农历月（含闰月）格式化为紧凑年份或 `YYYY.M` 短日期文本。
 * @param {number} moment 浮点时刻
 * @param {number|null} [month=null] 月份数字
 * @param {boolean} [leap=false] 是否闰月
 * @returns {string} 短日期字符串
 */
export const shortDate = (moment, month = null, leap = false) => {
  const year = Math.floor(moment + EPS);
  return month ? `${year}.${leap ? "闰" : ""}${month}` : `${year}`;
};
/**
 * 格式化官职员额与人员类别描述文本。
 * @param {number|string|null} quota 员额值
 * @param {string} [type] 编制人员类型
 * @returns {string} 格式化后的员额说明
 */
export const quotaText = (quota, type) => {
  const count = quota === "" || quota == null ? "员额未载" : `${quota}员`;
  return type ? `${count}（${type}）` : count;
};

/**
 * 将一组可能重叠或首尾相接的时间区间排序合并为互不重叠的并集区间列表。
 * @param {Array<{ start: number, end: number }>} intervals 原始区间数组
 * @returns {Array<{ start: number, end: number }>} 合并后的无重叠区间列表
 */
export function unionIntervals(intervals) {
  const merged = [];
  for (const interval of intervals.slice().sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && interval.start <= last.end + EPS) { last.end = Math.max(last.end, interval.end); last.parts.push(interval); }
    else merged.push({ start: interval.start, end: interval.end, parts: [interval] });
  }
  return merged;
}

// ── 时间比例尺：变化越密的年份越宽；年内按变化时刻等距与线性各半。
// linear：与主项目时间轴一样每年等宽（直属版用，底部可直接套主项目时间轴原稿）
// range：只看其中一段时间（TimeScape 式缩放）；段外的不压扁，照比例画到可视区外，由调用方裁掉
/**
 * 构建支持线性等距或按事件/标签密度自适应局部拉伸的双向时间比例尺（`x` 与 `invert`）。
 * @param {object} data 沿革数据集
 * @param {number} [width] 画布总宽
 * @param {number} [right] 右侧留白
 * @param {Array<object>} [constraints=[]] 最小标签像素宽度约束列表
 * @param {{ linear?: boolean, range?: [number, number], left?: number }} [options={}] 线性开关与范围参数
 * @returns {object} 包含 `x`、`invert`、`warp` 等方法的比例尺对象
 */
export function buildTimeScale(data, width = WIDTH, right = RIGHT, constraints = [], { linear = false, range = [START, END], left = LEFT } = {}) {
  if (linear) {
    const available = width - left - right;
    const [r0, r1] = range;
    const x = (moment) => left + (moment - r0) / (r1 - r0) * available;
    const invert = (px) => Math.max(r0, Math.min(r1, r0 + (px - left) / available * (r1 - r0)));
    return { x, invert, width };
  }
  const moments = new Set();
  const add = (moment) => { if (moment != null && moment >= START && moment < END) moments.add(+moment.toFixed(6)); };
  for (const org of data.orgs) for (const interval of org.intervals) { add(interval.start); add(interval.end); }
  for (const item of data.staff) for (const interval of item.intervals) { add(interval.start); add(interval.end); }
  for (const link of data.links) add(link.moment);
  const byYear = d3.group([...moments], (moment) => Math.floor(moment + EPS));
  const weights = [];
  for (let year = START; year < END; year += 1) {
    const count = byYear.get(year)?.length || 0;
    weights.push(0.32 + 0.8 * Math.min(count, 10));
  }
  const knotsByYear = new Map();
  for (const [year, list] of byYear) {
    const fractions = [...new Set(list.map((moment) => moment - year))].filter((f) => f > EPS && f < 1 - EPS).sort((a, b) => a - b);
    knotsByYear.set(year, [[0, 0], ...fractions.map((f, index) => [f, 0.5 * f + 0.5 * (index + 1) / (fractions.length + 1)]), [1, 1]]);
  }
  // 年内位置：按该年变化时刻的节点，等距与线性各半
  const positionIn = (year, fraction) => {
    const knots = knotsByYear.get(year) || [[0, 0], [1, 1]];
    for (let index = 1; index < knots.length; index += 1) {
      const [f0, p0] = knots[index - 1];
      const [f1, p1] = knots[index];
      if (fraction <= f1 + EPS) return p0 + (p1 - p0) * ((fraction - f0) / Math.max(f1 - f0, EPS));
    }
    return 1;
  };
  // 宽度约束 {a, b, w}：a—b 这段至少 w 像素（名称要按层级字号写得下）。时间轴本不按时长等比：
  // 先按变化疏密分配基础宽度（逐年，年内按变化时刻等距与线性各半），再按各变化时刻切成小段，
  // 只给写不下的小段加宽、不压缩别处；基础宽度整体缩放使总宽等于可用宽度，压到很小仍放不下时整张图加宽。
  constraints = constraints.filter((c) => [c.a, c.b, c.w].every(Number.isFinite) && c.b - c.a > 1e-3 && c.w > 0);
  const cuts = [...new Set([
    ...d3.range(START, END + 1),
    ...[...moments],
    ...constraints.flatMap((c) => [c.a, c.b]).filter((moment) => moment > START && moment < END),
  ].map((moment) => +moment.toFixed(6)))].sort((a, b) => a - b);
  const yearPixelShare = (moment) => {
    const year = Math.min(END - 1, Math.floor(moment + EPS));
    return { year, position: positionIn(year, Math.max(0, Math.min(1, moment - year))) };
  };
  const baseTotal = d3.sum(weights);
  // 每小段的基础宽度（占总宽的比例）
  const baseShare = cuts.slice(0, -1).map((moment, index) => {
    const next = cuts[index + 1];
    const from = yearPixelShare(moment);
    const toYear = Math.min(END - 1, Math.floor(next - EPS));
    const toPosition = positionIn(toYear, Math.max(0, Math.min(1, next - toYear)));
    return from.year === toYear
      ? (weights[toYear - START] * (toPosition - from.position)) / baseTotal
      : (weights[from.year - START] * (1 - from.position)) / baseTotal;
  });
  const cutIndex = new Map(cuts.map((moment, index) => [moment.toFixed(6), index]));
  const spans = constraints.map((c) => ({
    w: c.w,
    from: cutIndex.get((+c.a.toFixed(6)).toFixed(6)),
    to: cutIndex.get((+c.b.toFixed(6)).toFixed(6)),
  })).filter((c) => c.from != null && c.to != null && c.to > c.from);
  const available = width - LEFT - right;
  const allocate = (alpha) => {
    const pixels = baseShare.map((share) => share * available * alpha);
    for (let pass = 0; pass < 100; pass += 1) {
      let changed = false;
      for (const c of spans) {
        let have = 0;
        for (let index = c.from; index < c.to; index += 1) have += pixels[index];
        if (have >= c.w - 0.3) continue;
        const factor = c.w / Math.max(have, 1e-6);
        for (let index = c.from; index < c.to; index += 1) pixels[index] = Math.max(pixels[index] * factor, (c.w - have) / (c.to - c.from) + pixels[index]);
        changed = true;
      }
      if (!changed) break;
    }
    return pixels;
  };
  let low = 0.01;
  let high = 1;
  let pixels = allocate(high);
  if (d3.sum(pixels) > available + 0.5) {
    for (let step = 0; step < 30; step += 1) {
      const mid = (low + high) / 2;
      if (d3.sum(allocate(mid)) > available) high = mid; else low = mid;
    }
    pixels = allocate(low);
  }
  // The viewport is a hard width budget. Compress the time allocation rather
  // than scaling the whole SVG (which would shrink every glyph as well).
  const pixelTotal = d3.sum(pixels);
  if (pixelTotal > available) pixels = pixels.map((pixel) => pixel * available / pixelTotal);
  const offsets = d3.cumsum([0, ...pixels]);
  const x = (moment) => {
    const clamped = Math.max(START, Math.min(END, moment));
    const index = Math.max(0, Math.min(pixels.length - 1, d3.bisectRight(cuts, clamped + 1e-9) - 1));
    const span = cuts[index + 1] - cuts[index];
    return LEFT + offsets[index] + pixels[index] * Math.max(0, Math.min(1, (clamped - cuts[index]) / Math.max(span, 1e-9)));
  };
  const totalWidth = width;
  const samples = d3.range(START, END, 0.002).map((moment) => [x(moment), moment]);
  const invert = (px) => samples[Math.max(0, Math.min(samples.length - 1, d3.bisector((sample) => sample[0]).center(samples, px)))][1];
  return { x, invert, width: totalWidth };
}


// ── 数据整理：索引，并把因改名退出的结束方式记为“改名”。
/**
 * 将原始沿革 JSON 预处理为带机构查找表、编制分组、关系适配诊断与过滤后连接边的基础视图模型。
 * @param {object} data 原始或校订后的机构沿革数据
 * @returns {object} 预处理后的沿革基础模型
 */
export function prepareBase(data) {
  // 中途改隶拆出的显示分身与本机构同名，按名称只取本机构
  const orgByTitle = new Map(data.orgs.filter((org) => org.displayOf == null).map((org) => [org.title, org]));
  const orgById = new Map([...(data.allOrgs || []), ...data.orgs].map((org) => [org.id, org]));
  const staffByOrg = d3.group(data.staff, (item) => item.org);
  for (const org of data.orgs) {
    for (const interval of org.intervals) {
      if (interval.exit?.kind !== "撤") continue;
      const rename = data.links.find((link) => link.source === org.id && link.kind === "rename" && Math.abs(link.moment - interval.end) < 0.02);
      if (rename) interval.exit = { kind: "改名", to: [{ id: rename.target, title: rename.targetTitle }] };
    }
  }
  return { ...data, orgByTitle, orgById, staffByOrg };
}

/**
 * 在一组机构中查找给定时刻正处于存续区间内的机构及对应区间。
 * @param {Array<object>} orgs 候选机构列表
 * @param {number} moment 目标浮点时刻
 * @returns {{ org: object, interval: object }|null} 命中的机构与区间或 `null`
 */
export const orgAt = (orgs, moment) => {
  for (const org of orgs) {
    const interval = org.intervals.find((span) => span.start <= moment + EPS && moment < span.end - EPS);
    if (interval) return { org, interval };
  }
  return null;
};

/**
 * 生成存续区间末尾非撤销/非改名情况下的改隶去向短说明。
 * @param {object|null} exit 区间末尾去向对象
 * @returns {string} 去向说明文本
 */
export function exitText(exit) {
  if (!exit || exit.kind === "撤" || exit.kind === "改名") return "";
  return exit.to.length ? `改隶${exit.to.map((item) => item.title).join("、")}` : "去向未载";
}

/**
 * 获取页面全局 `#tooltip` 浮动提示 DOM 节点。
 * @returns {HTMLElement|null} 提示容器元素
 */
const tooltip = () => document.getElementById("tooltip");
/**
 * 获取独立页面模式下 `#drawer` 侧边详情抽屉 DOM 节点。
 * @returns {HTMLElement|null} 抽屉容器元素
 */
const drawer = () => document.getElementById("drawer");
// ── 提示与详情
/**
 * 将上级机构 ID 数组格式化为顿号分隔的名称文本（空数组标为最高机构）。
 * @param {object} model 沿革基础模型
 * @param {Array<number|string>} ids 上级机构 ID 列表
 * @returns {string} 上级机构名称文本
 */
export function parentsText(model, ids) {
  return ids.length ? ids.map((id) => model.orgById.get(id)?.title || "系统外机构").join("、") : "无（最高机构）";
}

/**
 * 生成鼠标悬停在机构色带某时刻上时展示的机构存续、当时上级与在编官职浮层 HTML。
 * @param {object} model 沿革基础模型
 * @param {{ org: object, interval: object }} target 命中的机构与区间
 * @param {number} moment 鼠标指向的浮点时刻
 * @returns {string} 悬停卡片 HTML 字符串
 */
export function bandHtml(model, { org, interval }, moment) {
  const inside = Math.min(Math.max(moment, interval.start), interval.end - EPS);
  const staff = (model.staffByOrg.get(org.id) || [])
    .map((item) => ({ item, span: item.intervals.find((span) => span.start <= inside + EPS && inside < span.end - EPS) }))
    .filter(({ span }) => span);
  const exit = interval.exit
    ? interval.exit.kind === "撤" ? "撤销" : interval.exit.kind === "改名" ? `改名为${interval.exit.to.map((to) => to.title).join("、")}` : `移出${CONFIG.rootLabel}系统，${exitText(interval.exit)}`
    : "";
  const children = model.orgs.filter((other) => other.intervals.some((span) => span.parents.includes(org.id) && span.start <= inside + EPS && inside < span.end - EPS));
  const events = org.events.filter((event) => event.moment >= interval.start - EPS && event.moment <= interval.end + EPS).slice(0, 5);
  return `<h3>${escapeHtml(org.title)}</h3>
    <div class="muted">${escapeHtml(interval.startLabel)}（${Math.floor(interval.start)}）— ${escapeHtml(interval.endLabel || "")}${interval.end < END ? `（${Math.floor(interval.end)}）` : ""}</div>
    <div>隶属：${escapeHtml(parentsText(model, interval.parents))}${interval.parents.length > 1 ? "（分隶）" : ""}${interval.note ? `<span class="muted">（${escapeHtml(interval.note)}）</span>` : ""}</div>
    ${children.length ? `<div>${Math.floor(inside)}年下辖：${escapeHtml(children.map((child) => child.title).join("、"))}</div>` : ""}
    ${exit ? `<div>结束：${escapeHtml(exit)}</div>` : ""}
    <div>${Math.floor(inside)}年编制：${staff.length ? "" : "未载"}</div>
    ${staff.length ? `<ul>${staff.slice(0, 8).map(({ item, span }) => `<li>${escapeHtml(item.title)} · ${escapeHtml(quotaText(span.quota, span.type))}</li>`).join("")}${staff.length > 8 ? `<li>…共 ${staff.length} 项</li>` : ""}</ul>` : ""}
    ${events.length ? `<div style="margin-top:4px">记载：</div><ul>${events.map((event) => `<li>${escapeHtml(event.time)}：${escapeHtml(event.event)}</li>`).join("")}</ul>` : ""}
    <div class="hint">点击查看全部记载与原文</div>`;
}

/**
 * 生成顶部职能合并条带悬停时的组成官职、起止纪年与员额明细 HTML。
 * @param {object} segment 职能条带分段对象
 * @returns {string} 悬停卡片 HTML 字符串
 */
export function stripHtml(segment) {
  const parts = segment.parts.map((part) => `<li>${escapeHtml(part.officialTitle)}（${escapeHtml(part.orgTitle)}）：${escapeHtml(part.startLabel)}—${escapeHtml(part.endLabel || "")} · ${escapeHtml(quotaText(part.quota, part.type))}</li>`);
  return `<h3>${escapeHtml(segment.name)}</h3><div class="muted">${escapeHtml(segment.strip)}</div><ul>${parts.join("")}</ul>`;
}

/**
 * 在指针附近定位并展示 HTML 悬停提示框（自动避让视口右边界与底边界）。
 * @param {MouseEvent} event 鼠标事件
 * @param {string} html 提示框内部 HTML
 * @param {string} [variant=''] 视觉变体名称
 */
export function showTooltip(event, html, variant = "") {
  tooltip().classList.toggle("tooltip--destination", variant === "destination");
  tooltip().innerHTML = html;
  tooltip().hidden = false;
  const pad = 14;
  const rect = tooltip().getBoundingClientRect();
  let left = event.clientX + pad;
  let topPx = event.clientY + pad;
  if (left + rect.width > window.innerWidth - 8) left = event.clientX - rect.width - pad;
  if (topPx + rect.height > window.innerHeight - 8) topPx = Math.max(8, window.innerHeight - rect.height - 8);
  tooltip().style.left = `${Math.max(8, left)}px`;
  tooltip().style.top = `${topPx}px`;
}

/**
 * 隐藏页面全局悬停提示框。
 */
export function hideTooltip() { tooltip().hidden = true; }

/**
 * 响应机构点选：嵌入宿主模式仅派发选择同步，独立浏览模式填充并滑出右侧详情抽屉。
 * @param {object} model 沿革基础模型
 * @param {object} org 被点击的机构对象
 */
export function openDrawer(model, org) {
  hideTooltip();
  // Embedded charts use the host detail panels. Keep the selection event, but
  // do not construct and parse a second, invisible copy during the animation.
  if (document.body.classList.contains("is-embedded")) {
    document.dispatchEvent(new CustomEvent("evolution:select", { detail: { id: org.id } }));
    return;
  }
  const intervals = (org.affiliationSegments || org.intervals).map((interval) => `<li>${escapeHtml(interval.startLabel)}—${escapeHtml(interval.endLabel || "")}：隶${escapeHtml(parentsText(model, interval.parents))}${interval.note ? `（${escapeHtml(interval.note)}）` : ""}${interval.exit ? `；${interval.exit.kind === "撤" ? "撤" : interval.exit.kind === "改名" ? `改名为${escapeHtml(interval.exit.to.map((to) => to.title).join("、"))}` : escapeHtml(exitText(interval.exit))}` : ""}</li>`).join("");
  // 编制：职位 × 时段 × 员额，按设置先后排；员额未载的明写“未载”
  const posts = (model.staffByOrg.get(org.id) || []).slice().sort((a, b) => a.intervals[0].start - b.intervals[0].start);
  // data-relation-id / data-timepoint-id：与图上事件图标互相高亮（见 main.js bindEventLink）
  const staff = posts.map((item) => item.intervals.map((interval, index) => `<tr data-relation-id="${(interval.evidenceRelationIds || [])[0] ?? ""}">${index === 0 ? `<td rowspan="${item.intervals.length}">${escapeHtml(item.title)}</td>` : ""}<td>${escapeHtml(interval.startLabel)}—${escapeHtml(interval.endLabel || "")}</td><td class="${interval.quota === "" || interval.quota == null ? "muted" : ""}">${interval.quota === "" || interval.quota == null ? "未载" : `${interval.quota}员`}${interval.type ? `（${escapeHtml(interval.type)}）` : ""}</td></tr>`).join("")).join("");
  const eventHtml = (event) => `<div class="event" data-timepoint-id="${event.id ?? ""}"><b>${escapeHtml(event.time)}</b>：${escapeHtml(event.event)}${event.quotes.map((quote) => `<blockquote>“${escapeHtml(quote.quotation.length > 160 ? `${quote.quotation.slice(0, 160)}……` : quote.quotation)}”${quote.citation ? `<br>——${escapeHtml(quote.citation)}` : ""}</blockquote>`).join("")}</div>`;
  const events = org.events.map(eventHtml).join("");
  // 年月未载的记载（只有朝代或“先隶”“后入”一类说法）单列，不放进时间轴
  const undatedEvents = (org.undatedEvents || []).map(eventHtml).join("");
  const relationHtml = (model.allLinks || model.links || []).filter(link => String(link.source) === String(org.id) || String(link.target) === String(org.id)).map(link => {
    const key = link.evidenceKey || `R${link.id}`;
    const evidence = model.relationEvidence?.[key] || link;
    const diagnostic = model.relationDisplayDiagnostics?.find(item => item.evidenceKey === key);
    const quotes = evidence.citations || link.quotes || [];
    const text = evidence.quotation || link.quotation || "";
    return `<details class="entry" data-relation-id="${link.id ?? ""}"><summary>${escapeHtml(link.sourceTitle || "")} → ${escapeHtml(link.targetTitle || "")}</summary>
      <p>${escapeHtml(diagnostic?.time || link.time || "年月未明")}</p>
      ${diagnostic && diagnostic.status !== "renderable" ? `<p class="muted">图中未绘线：${escapeHtml(diagnostic.reason)}</p>` : ""}
      ${text ? `<blockquote>${escapeHtml(text)}</blockquote>` : ""}
      ${quotes.map(quote => `<blockquote>${escapeHtml(quote.quotation || "")}${quote.citation ? `<br>——${escapeHtml(quote.citation)}` : ""}</blockquote>`).join("")}</details>`;
  }).join("");
  // 辞典原文：本条完整列出；记载所引的相关词条（如“三司”条、“三司二十四案”条）折叠，点开再看
  const FIELD_ORDER = ["职源", "职源与沿革", "职掌", "职能", "编制", "品位", "官品", "品阶", "序位", "位遇", "简称", "简称与别名", "别名", "别称", "省称", "省称与别名"];
  const entryHtml = (entry) => {
    const keys = [...FIELD_ORDER.filter((key) => entry.fields[key]), ...Object.keys(entry.fields).filter((key) => !FIELD_ORDER.includes(key))];
    const fields = keys.map((key) => `<dt>${escapeHtml(key)}</dt><dd>${escapeHtml(entry.fields[key])}</dd>`).join("");
    return `${entry.text ? `<p>${escapeHtml(entry.text)}</p>` : ""}${fields ? `<dl>${fields}</dl>` : ""}`;
  };
  const cite = (entry) => `《宋代官制辞典》第${escapeHtml(entry.page)}页“${escapeHtml(entry.title)}”条`;
  const entries = model.entries?.[org.title] || [];
  const dictionary = [
    ...entries.filter((entry) => entry.own).map((entry) => `<div class="entry"><div class="entry-head">${cite(entry)}</div>${entryHtml(entry)}</div>`),
    ...entries.filter((entry) => !entry.own).map((entry) => `<details class="entry"><summary>相关词条：${cite(entry)}</summary>${entryHtml(entry)}</details>`),
  ].join("");
  // 直属版有左栏（照主项目层级视图）：记载写进“时间线”，其余写进“详情”，不弹右侧抽屉
  const side = document.getElementById("side-detail");
  if (side) {
    side.innerHTML = `<h3>${escapeHtml(org.title)}</h3>
      <h4>辞典原文</h4>${dictionary || '<div class="muted">辞典未单列词条</div>'}
      <h4>存续与隶属</h4>${org.undated ? '<div class="muted">隶属只有单点记载或未载年月，区间暂取上级存续期，图上画虚线</div>' : ""}<ul>${intervals}</ul>
      <h4>编制</h4>${staff ? `<table class="staff-table"><thead><tr><th>职位</th><th>时段</th><th>员额</th></tr></thead><tbody>${staff}</tbody></table>` : '<div class="muted">未载</div>'}`;
    document.getElementById("side-timeline").innerHTML = `${events || '<div class="muted">无可定年的记载</div>'}${relationHtml ? `<h4>关系原文</h4>${relationHtml}` : ""}${undatedEvents ? `<h4>年月未载的记载</h4>${undatedEvents}` : ""}`;
    for (const id of ["side-detail", "side-timeline"]) document.getElementById(id).scrollTop = 0;
    document.dispatchEvent(new CustomEvent("evolution:select", { detail: { id: org.id } }));
    return;
  }
  document.getElementById("drawer-body").innerHTML = `<h3>${escapeHtml(org.title)}</h3>
    <h4>辞典原文</h4>${dictionary || '<div class="muted">辞典未单列词条</div>'}
    <h4>存续与隶属</h4>${org.undated ? '<div class="muted">隶属只有单点记载或未载年月，区间暂取上级存续期，图上画虚线</div>' : ""}<ul>${intervals}</ul>
    <h4>编制</h4>${staff ? `<table class="staff-table"><thead><tr><th>职位</th><th>时段</th><th>员额</th></tr></thead><tbody>${staff}</tbody></table>` : '<div class="muted">未载</div>'}
    ${relationHtml ? `<h4>关系原文</h4>${relationHtml}` : ""}<h4>记载与原文</h4>${events || '<div class="muted">无</div>'}${undatedEvents ? `<h4>年月未载的记载</h4>${undatedEvents}` : ""}`;
  drawer().hidden = false;
}


/**
 * 绑定独立沿革页面详情抽屉的关闭按钮与 `Escape` 快捷键事件。
 */
export function bindPageControls() {
  document.getElementById("drawer-close").addEventListener("click", () => { drawer().hidden = true; });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") drawer().hidden = true; });
  document.getElementById("fit-width").addEventListener("change", (event) => {
    document.getElementById("chart-scroll").classList.toggle("fit-width", event.target.checked);
  });
}

const HISTORY = { svg: null, meta: null };
let phaseSummaryState = { status: "idle", error: "" };
let retryPhaseSummary = null;

// 嵌入主项目（?embed=1，放在原项目层级视图的主区里）：不画自己的左栏与图例，选中与原项目左栏互通（postMessage）
const EMBED = typeof location !== "undefined" && typeof window !== "undefined" && new URLSearchParams(location.search).has("embed") && window.parent !== window;
if (EMBED && typeof document !== "undefined") document.body.classList.add("is-embedded");
// 嵌入时横轴与原项目底部时间线逐年对齐：原项目告知 960 年与 END 年在本页的横坐标（evolution:axis），
// 本图不画自带的时间线，不整体缩放（图高出主区就上下滚动）
let EMBED_AXIS = null;
// 嵌入时图高出主区：整图按 EMBED_SCALE 缩小放进一屏；排版时对齐坐标先除以它，缩小后正好落回原时间线的刻度
let EMBED_SCALE = 1;
/**
 * 在嵌入模式下通过 `postMessage` 向外层宿主画布同步当前选中的机构 ID。
 * @param {number|null} id 选中的机构实体 ID
 */
const tellParent = (id) => { if (EMBED) window.parent.postMessage({ type: "evolution:selected", id: id ?? null }, "*"); };

// 配色取自主项目（vis/frontend 设计稿）：深褐、暗褐、灰褐、灰紫褐，纸色底；朱褐只作少量强调
const COLOR = {
  ink: "#563905",         // 暗褐墨色：虚线框、写在纸上的机构名（不随条带配色变）
  trunk: "#351704",       // 深褐：根机构主带
  institution: "#563905", // 暗褐：各机构色带
  successor: "#756156",   // 同一色带内的改置后继
  group: "#6b5340",
  member: "rgba(245, 243, 236, 0.26)",
  memberDeep: "rgba(245, 243, 236, 0.16)",
  link: "rgba(245, 243, 236, 0.6)",
  flow: "rgba(245, 243, 236, 0.34)",      // 带内并入的水流
  strip: "rgba(245, 243, 236, 0.2)",      // 带内细带（下级机构），叠在色带上显得略浅
  staff: GOLD,
  branch: "#918069",      // 分支版：下级支带
};
// 颜色表示时期。三司按统属方式分三种：三司使统领（宋初、复置三司使、咸平六年后专领）暗褐；
// 三部分治（三部各置使）偏暖的棕褐；总计司（左、右计）偏冷的灰紫褐。同属主项目的褐色系，只在冷暖上略作区分
// inst 为各机构色带，trunk 为三司本身（同一时期加深）
const PERIOD_COLORS = Object.fromEntries(Object.entries(CONFIG.periods).map(([name, colors]) => [name, { ...colors }]));
// 条带配色候选（直属版，?palette= 切换，供与主项目风格比对）：
//   solid 实心暗褐；spine 书脊（默认）：白底橄榄灰细边、三司灰褐底（同主项目层级视图节点）；
//   olive 灰绿：主项目选中填充色 #a5a68d；taupe 浅褐：主项目淡褐 #cdbda8
// 默认用书脊式（白底橄榄灰细边、根机构灰褐实心），与主项目层级视图节点一致
const PALETTE = new URLSearchParams(globalThis.location?.search || "").get("palette") || "spine";
const PALETTES = {
  spine: { trunk: "#918069", institution: "rgba(145, 128, 105, 0.1)", text: "#351704", periods: ["#918069", "#998770", "#8f7d7a"] },
  olive: { trunk: "#756156", institution: "#a5a68d", text: "#351704", periods: ["#756156", "#7e6a57", "#776565"] },
  taupe: { trunk: "#756156", institution: "#cdbda8", text: "#351704", periods: ["#756156", "#7e6a57", "#776565"] },
};
// 写在条带上的字：实心深色带上用浅字，浅色带上用深字
const ON_BAND = PALETTES[PALETTE] ? { text: PALETTES[PALETTE].text, date: "#a0432e", dest: "#866d6d" } : { text: "#f5f3ec", date: "#d9d7a9", dest: "#eceade" };
if (PALETTES[PALETTE]) {
  const p = PALETTES[PALETTE];
  Object.assign(COLOR, { trunk: p.trunk, institution: p.institution, group: p.institution, branch: p.institution, successor: p.institution });
  Object.keys(PERIOD_COLORS).forEach((name, index) => Object.assign(PERIOD_COLORS[name], { inst: p.institution, trunk: p.periods[index % p.periods.length] }));
  if (typeof document !== "undefined") {
    document.documentElement.style.setProperty("--band-text", p.text);
    document.documentElement.dataset.palette = PALETTE;
  }
}
const PERIOD_OF_PHASE = CONFIG.periodOf;
/**
 * 读取指定历史分期对应的主题色值。
 * @param {{ name: string }} phase 历史分期配置项
 * @returns {string|undefined} CSS 颜色字符串
 */
const periodColor = (phase) => PERIOD_COLORS[PERIOD_OF_PHASE[phase.name]];
const ROW = 12;  // 带内一行（各支带间留出纸色细缝）
const STRIPE = 10.5;     // 带内细带厚（一条细带即一个下级机构）
// 三司是一整块：所属各带直接叠在三司色里，带与带之间只留一道细缝；各带的注记写在带内底部
const SEAM = 4;
// 图上只写必要的文字：机构名、编制与员额、去向，以及主要机构的关键变化（设撤、改名、分合）一行注记；
// 其余记载（编制增减、下级设撤缘由等）只在悬停、点击时显示
const NOTE_H = 14;
const KEY_TYPES = new Set(["establish", "abolish", "rename", "restore", "merge", "split", "reorganize"]);
const NOTE_INK = { self: "#563905", selfDate: "#a0432e", staff: "#756156", staffDate: GOLD };
// 字号分层：一级（三司）> 二级（直属机构、三部）> 三级（带内下级）
const STAFF_ROW = 9;     // 各机构带内编制细带的一行
const STAFF_STRIPE = 7.6;
const STAFF_FILL = { ...STRIP_FILL, 属官: "#cdbda8" };
// 三部使、副使等已移到各部自己的色带内，三司带只留三司本身的长官、副贰
const TRUNK_ONLY = new Set(CONFIG.root);
// 字号严格按层级，不因地方不够而缩小；写不下时由时间比例尺把那段拉宽（见 labelConstraints）
// 整体压缩：字号 22/14/10，行高、带高随之缩小
const FONT = { level1: 22, level2: 14, level3: 10 };
// 字号体系（论文排版缩小后仍可读）：表头 20、机构名 14、注记与编制 11、角标等辅助字 10，不再用更小的字
const TYPE = { note: 11, small: 10 };
// 演变线的墨色（花青）与线下垫的纸色描边
const LINK_INK = "#3b5b78";
const LINK_HALO = "#f4f1ea";
// 机构名一律同一字体（层级只由嵌套表达，不用字体、字号、字重编码）
const LEVEL_FONT_FAMILY = "FZQingKeBenYueSongS, Songti SC, serif";
// 直属版三司根块：窄竖条加一小段弧形连线，弧线一收到 960 线就止（以前根块与弧线占了时间轴左边二百多像素，
// 像是三司在宋初以前已存在一段）
const ROOT_BAR = 22;
const ROOT_FAN = 56;
// 直属版：根机构画成罩住全部下级的最外层框（框顶即根机构主带），框与 960 年起点之间的内边距
const ROOT_FRAME_PAD = 5;
const ROOT_NAME_SIZE = FONT.level1;   // 外框标题条里根机构名用一级标题字号，比下级各行名称显著大
const ROW2 = 19;  // 根机构直属机构（二级）的一行：要容下二级字号

// 分组表（items：带内成员；rows 指定所占行）见机构配置的 bands；直属版会按库中层级重排，故取一份可改的副本
const BANDS = CONFIG.bands.map((spec) => ({ ...spec }));


const svg = typeof document !== "undefined" ? d3.select("#chart") : null;
// 页面文字按机构配置填写（标题、简介、左栏初始详情、机构分类）
if (typeof document !== "undefined") (function applyPageText() {
  const page = CONFIG.page;
  const set = (selector, apply) => { const node = document.querySelector(selector); if (node) apply(node); };
  document.title = page.title;
  svg.attr("aria-label", page.chartLabel);
  set(".help-content h1", (node) => { node.textContent = page.heading; });
  set(".help-content .range", (node) => { node.textContent = `${page.range} · 直属机构版`; });
  set(".help-content .intro", (node) => { node.textContent = page.intro; });
  set("#side-detail", (node) => { node.innerHTML = `<h3>${escapeHtml(CONFIG.rootLabel)}</h3><p class="muted">${escapeHtml(page.summary)}</p>`; });
  for (const spine of document.querySelectorAll(".spines .spine")) {
    const label = spine.textContent.trim();
    const on = Boolean(page.category) && label === page.category;
    spine.classList.toggle("is-active", on);
    if (page.category) spine.title = `${CONFIG.rootLabel}${on ? "属" : "不属"}${label}`;
    else spine.removeAttribute("title");
  }
})();
// 机构版页面（<body data-staff="off">）不画编制：不要编制细带、员额与 ◆ 注记
const SHOW_STAFF = typeof document !== "undefined" ? document.body?.dataset.staff !== "off" : false;

// ── 层级：三司（及总计司）一级；三部、左右计与其他直属三司者二级；其下三级（再下仍按三级字号）
const TRUNK_TITLES = new Set(CONFIG.root);
const LANE_TITLES = new Set(BANDS.filter((spec) => !spec.trunk).flatMap((spec) => spec.lanes || []));
/**
 * 递归推算机构在沿革图中的视觉层级深度（主干根带为 1，一级分道为 2，其余下属为 3+）。
 * @param {object} model 沿革基础模型
 * @param {object} org 机构对象
 * @param {Map<number, number>} [memo=new Map()] 记忆化映射
 * @param {Set<number>} [seen=new Set()] 环路检测集合
 * @returns {number} 视觉层级编号
 */
function levelOf(model, org, memo = new Map(), seen = new Set()) {
  if (memo.has(org.id)) return memo.get(org.id);
  let level;
  if (TRUNK_TITLES.has(org.title)) level = 1;
  else if (LANE_TITLES.has(org.title)) level = 2;
  else {
    seen.add(org.id);
    const parentLevels = org.intervals.flatMap((interval) => interval.parents)
      .map((id) => model.orgById.get(id)).filter((parent) => parent && !seen.has(parent.id))
      .map((parent) => levelOf(model, parent, memo, seen));
    level = parentLevels.length ? Math.min(...parentLevels) + 1 : 2;
  }
  memo.set(org.id, level);
  return level;
}
/**
 * 按机构视觉层级返回基础标签字号。
 * @param {number} level 视觉层级（1/2/3）
 * @returns {number} 基础字号像素值
 */
const fontOfLevel = (level) => (level <= 1 ? FONT.level1 : level === 2 ? FONT.level2 : FONT.level3);
// 聚焦时焦点各行加高了，名称随之放大到至少二级字号（语义缩放）；同一机构各处名称一致
// 字号编码层级：焦点行只加高、不改字号；上下文细带上的字各级按同一比例缩小（层级大小次序不变），压在细带里不出界
const CTX_FONT_SCALE = 0.72;
/**
 * 结合当前是否处于聚焦放大模式计算单个布局行项的目标标题字号。
 * @param {{ level: number, org: { id: number } }} item 布局行项
 * @returns {number} 实际标题字号
 */
const fontOfItem = (item) => {
  const base = fontOfLevel(item.level);
  if (!FOCUS_IDS) return base;
  if (FOCUS_IDS.has(item.org.id)) return base * FOCUS_ZOOM;
  return CTX_ROW + ALL_ROW_EXTRA < 14 ? base * CTX_FONT_SCALE : base;
};
// ── 名称排字：字号不再按层级（层级由嵌套表达），以名字写全为先——按色带可用的宽、高取能放下的最大字号，
// 一行写不下就分两行（“、”处断开，否则从中间断）；最小 LABEL_MIN，再小就不写（悬停补出）
const LABEL_MIN = 9;
/**
 * 返回常规全览或聚焦模式下的非焦点色带最大字号上限。
 * @param {object} item 布局行项
 * @returns {number} 字号上限（px）
 */
const labelCap = (item) => (!FOCUS_IDS ? 14 : 10);
// 聚焦时焦点内所有名字（含部名）同一字号：取焦点最矮一行放得下的，至多 16；宽度不够由横向鱼眼拉宽时段
const FOCUS_FONT_MAX = 16;
/**
 * 计算聚焦机构放大后的主色带标题字号。
 * @returns {number} 聚焦标题字号（px）
 */
const focusFont = () => Math.max(LABEL_MIN, Math.min(FOCUS_FONT_MAX, Math.floor(ROW * FOCUS_ZOOM * 0.85)));
/**
 * 判断指定机构 ID 当前是否处于用户聚焦集合中。
 * @param {number} id 机构实体 ID
 * @returns {boolean} 是否为聚焦机构
 */
const isFocusOrg = (id) => !!FOCUS_IDS?.has(id);
/**
 * 将较长机构名称优先在顿号处或中点拆分为上下两行短语。
 * @param {string} title 原始机构名称
 * @returns {[string, string]} 双行文本二元组
 */
function splitTwo(title) {
  const chars = [...title];
  const mark = chars.indexOf("、");
  if (mark > 0 && mark < chars.length - 1) return [chars.slice(0, mark + 1).join(""), chars.slice(mark + 1).join("")];
  const half = Math.ceil(chars.length / 2);
  return [chars.slice(0, half).join(""), chars.slice(half).join("")];
}
/**
 * 在色带可用像素宽高与字号上限内自适应计算单行或双行最佳字号。
 * @param {string} title 机构标题
 * @param {number} room 可用水平像素宽度
 * @param {number} height 色带垂直高度
 * @param {number} cap 最大字号上限
 * @returns {{ size: number, lines: string[] }|null} 适配成功的字号与分行结果
 */
function fitLabel(title, room, height, cap) {
  if (!(room > 0) || !(height > 0)) return null;
  const one = Math.min(cap, room / textWidth(title, 1), height * 1.05);
  const parts = splitTwo(title);
  const two = [...title].length > 2 ? Math.min(cap, room / Math.max(...parts.map((part) => textWidth(part, 1))), height / 2.15) : 0;
  if (one >= LABEL_MIN && one >= two * 0.8) return { size: one, lines: [title] };
  if (two >= LABEL_MIN) return { size: two, lines: parts };
  return null;
}
// 焦点内机构用统一字号：一行放得下写一行，否则高够写两行，再不行返回 null（由补写处出格照写）
/**
 * 按固定目标字号尝试以单行或双行排入给定宽高空间。
 * @param {string} title 机构标题
 * @param {number} room 可用水平宽度
 * @param {number} height 可用高度
 * @param {number} size 指定字号
 * @returns {{ size: number, lines: string[] }|null} 排入方案或放不下时的 `null`
 */
function fixedLabel(title, room, height, size) {
  if (!(room > 0) || !(height > 0)) return null;
  if (textWidth(title, size) <= room && height >= size * 0.9) return { size, lines: [title] };
  const parts = splitTwo(title);
  if ([...title].length > 2 && Math.max(...parts.map((part) => textWidth(part, size))) <= room && height >= size * 2.1) return { size, lines: parts };
  return null;
}
/**
 * 根据行项是否为聚焦机构分派固定放大字号或自适应缩放字号排版。
 * @param {object} item 布局行项
 * @param {string} title 待排布标题文本
 * @param {number} room 可用水平宽度
 * @param {number} height 色带高度
 * @returns {{ size: number, lines: string[] }|null} 标签排版结果
 */
const fitItemLabel = (item, title, room, height) => (isFocusOrg(item.org.id)
  ? fixedLabel(title, room, height, focusFont()) : fitLabel(title, room, height, labelCap(item)));
/**
 * 在指定 D3 图层挂载垂直居中的单行或多行 `<text>`/`<tspan>` 色带标签。
 * @param {any} layer D3 容器选择集
 * @param {object} options 坐标、排版结果、类名、对齐方式与字体颜色参数
 * @returns {any} 创建的 D3 `<text>` 选择集
 */
function appendLabel(layer, { x, cy, fit, cls = "band-label", anchor = null, family = LEVEL_FONT_FAMILY, fill = null }) {
  const text = layer.append("text").attr("class", cls).attr("x", x).attr("font-size", fit.size)
    .attr("text-anchor", anchor).style("font-family", family).style("fill", fill);
  const lh = fit.size * 1.1;
  fit.lines.forEach((line, index) => text.append("tspan").attr("x", x)
    .attr("y", cy + (index - (fit.lines.length - 1) / 2) * lh + fit.size * 0.36).text(line));
  return text;
}

// 名称要写得下所需的最小宽度：每个机构每段连续存续的起点都写一次名称
/**
 * 收集全图机构连续存续链为容纳各自完整名称所需的最小水平像素宽度约束，供变形时间轴求解。
 * @param {object} model 沿革基础模型
 * @returns {Array<{ a: number, b: number, minPx: number }>} 区间最小像素约束列表
 */
function labelConstraints(model) {
  const memo = new Map();
  const constraints = [];
  const chains = (org) => {
    const list = [];
    for (const interval of org.intervals) {
      const last = list.at(-1);
      if (last && Math.abs(last.b - interval.end) > EPS && Math.abs(last.b - interval.start) < EPS) last.b = interval.end;
      else list.push({ a: interval.start, b: interval.end });
    }
    return list;
  };
  for (const spec of BANDS) {
    for (const title of spec.lanes || []) {
      const org = model.orgByTitle.get(title);
      if (!org) continue;
      const size = spec.trunk ? FONT.level1 : FONT.level2;
      const spacing = (spec.trunk ? 6 : 2) * title.length;
      // 同一行里另写的下级名称（总计司之后的左计司、右计司）也要放得下
      for (const { a, b } of chains(org)) constraints.push({ a, b, w: textWidth(title, size) + spacing + 18 });
    }
    for (const [title, , member] of spec.items || []) {
      const org = member || model.orgByTitle.get(title);
      if (!org) continue;
      const size = fontOfLevel(levelOf(model, org, memo));
      const text = isUndatedMember(org) ? `${title}${undatedSuffix(org)}` : title;
      for (const { a, b } of chains(org)) {
        // 细带在本色带还在时结束的（撤销或改隶），末端有一段去向标注，名称要让开
        const pad = b < CONFIG.endNear ? 36 : 10;
        constraints.push({ a, b, w: textWidth(text, size) + pad });
      }
    }
  }
  return constraints;
}

// A span inherited from the parent is not a dated observation of this child.
/**
 * 判断机构是否因缺乏可定位纪年而应归入“起讫未载”单独收纳区。
 * @param {object} org 机构对象
 * @returns {boolean} 是否为无纪年成员
 */
const isUndatedMember = (org) => !hasLocatedRecord(org);
/**
 * 返回无纪年机构的标题后缀（当前统一由专门收纳区表达，返回空串）。
 * @returns {string} 后缀字符串
 */
const undatedSuffix = () => "";

// 新设机构（按例图：平头起笔，下方 ▲ 注记设立年份）：起点不在宋初、也不是由图中已有机构分合而来的区间起点，
// 取起点那一刻的记载，挑含“置、设、分、改”的一句作注
const NOTE_ROW = 12;
// 聚焦（焦点 + 上下文）：与选中机构无关的行压成细带、不写字，省下的纵向空间由整体放大让给焦点各行
let CTX_ROW = 4;            // 上下文行高（由 drawNow 按屏幕高度在 4—18 间取：放得下就不压）
const CTX_GAP = 1;
const CTX_LABEL_MIN = 11;   // 上下文行高到这个数才写名称
let FOCUS_IDS = null;
// 顶部主带上的根机构（含改名后继）：选中或悬停它们时不淡化别的机构（全图都是它的下级）
let ROOT_BAND_IDS = new Set();
let FOCUS_ROW_COUNT = 0;
// 聚焦的语义缩放：焦点各行的行高与字号同乘 FOCUS_ZOOM（至多 FOCUS_ZOOM_MAX），字号的层级次序不变；
// FOCUS_NAT 为焦点各行（含焦点主带的标题行）未放大时的总高，drawNow 据此算出放大倍数
let FOCUS_ZOOM = 1;
let FOCUS_NAT = 0;
let CTX_ROWS = [];
// 聚焦时并成“其余 N 个机构”灰带的机构（见布局），这些机构的色带、名称、注记不画，连线停在灰带上缘
let CTX_COLLAPSED = new Set();
let CTX_SUMMARY_AT = null;   // 灰带所在 { band, summary }
const CTX_SUMMARY_HEAD = 20;   // 灰带首行（“其余 N 个机构 ＋展开”）
let CTX_SUMMARY_LANE = 6;      // 灰带内存续细线每行高（drawNow 按屏幕余量放大，铺满一屏）
let CTX_LANE_COUNT = 0;        // 灰带内细线的行数
// 灰带的上下界与细线行高：灰带一直铺到所在组的底边（组底与外框的内边距不再空着），细线按整块高度均匀排开
/**
 * 计算聚焦模式下折叠无关机构的“其余 N 个机构”灰色汇总带垂直位置与不遮挡后续活跃行的安全高度。
 * @param {object} band 所属分组带对象
 * @param {object} summary 折叠汇总信息
 * @returns {{ top: number, h: number }} 灰带顶部 Y 与像素高度
 */
function ctxSummaryBox(band, summary) {
  const top = band.rowsTop + band.rowOff[summary.row0] + summary.after + 3;
  // 铺到组底，但不能盖住收起框之后仍逐行画出的机构（如与焦点相关、未收起的右计司）
  const nextRow = band.rowH.findIndex((h, row) => row > summary.row0 && h > 0);
  const limit = nextRow >= 0 ? band.rowsTop + band.rowOff[nextRow] - 2 : band.y + band.h - 1;
  const h = Math.max(summary.height - 6, limit - top);
  const lanes = Math.max(1, ...summary.labels.map((entry) => entry.lane + 1));
  return { top, h, laneH: (h - CTX_SUMMARY_HEAD - 2) / lanes };
}
let ALL_ROW_EXTRA = 0;     // 上下文与焦点都放足后仍有余，各行再平均加高
/**
 * 查找机构存续区间起点处对应的始设/复置原始事件注记。
 * @param {object} org 机构对象
 * @param {{ start: number, end: number }} interval 存续区间
 * @returns {object|null} 起点设立事件注记或 `null`
 */
function foundingNote(org, interval) {
  if (interval.start <= START + EPS) return null;
  const events = org.events.filter((event) => Math.abs(event.moment - interval.start) < 0.05);
  // 区间只记到年、记载写到月的（行在三司太平兴国四年四月置），同年的设立记载也算
  const event = events.find((e) => ["establish", "split", "restore", "reorganize", "rename"].includes(e.type)) || events[0]
    || org.events.find((e) => (e.type === "establish" || /置/.test(e.event)) && Math.floor(e.moment) === Math.floor(interval.start + EPS));
  if (!event) return null;
  const clauses = event.event.split(/[，；]/).filter(Boolean);
  let clause = clauses.find((c) => /[置设分改]/.test(c)) || clauses[0] || "";
  if (clause.length > 10 && /置/.test(clause)) clause = /创置/.test(clause) ? "创置" : "始置";
  return { moment: interval.start, text: clause.length > 10 ? `${clause.slice(0, 9)}…` : clause, full: clause, event };
}

// ── 事件图标：按记载的事件类型（主库时间点 event_type）分十种；没有类型的看分合关系的类型，再看是否终点注记，最后才按字面
// 机构事件用注记红，编制事件用编制金。几何与层级视图一致：新设空心圆、撤销实心方
const EVENT_ICONS = [
  ["establish", "设立、始置"], ["restore", "复置"], ["abolish", "罢废"], ["rename", "改名"], ["reorganize", "改置"],
  ["merge", "合并、并入"], ["split", "分出"], ["reparent", "改隶"], ["firstSeen", "始见（无设立记载）"], ["staff", "编制变化"],
  ["staffEnd", "编制罢"],
];
const EVENT_TYPE_ICON = { establish: "establish", restore: "restore", abolish: "abolish", rename: "rename", reorganize: "reorganize",
  duty_transfer: "reorganize", merge: "merge", incorporate: "merge", split: "split", affiliation_change: "reparent", staffing_change: "staff" };
/**
 * 将时间点事件类型或编制变动映射为沿革图统一事件图标种类。
 * @param {object} note 事件或编制注记对象
 * @returns {string} 图标种类标识
 */
function noteKind(note) {
  if (note.staff) return note.end ? "staffEnd" : "staff";
  const type = note.event?.type;
  if (EVENT_TYPE_ICON[type]) return EVENT_TYPE_ICON[type];
  if (type === "record" && note.event?.effect === "deactivate") return "abolish";
  if (EVENT_TYPE_ICON[note.linkKind]) return EVENT_TYPE_ICON[note.linkKind];
  if (note.end) return "abolish";
  const text = note.text || "";
  if (/始见/.test(text)) return "firstSeen";
  if (/复置|复设/.test(text)) return "restore";
  if (/改名|改称|更名/.test(text)) return "rename";
  if (/改隶|隶/.test(text)) return "reparent";
  if (/改置|改为/.test(text)) return "reorganize";
  if (/并|合/.test(text)) return "merge";
  if (/分/.test(text)) return "split";
  if (/罢|废|撤|省/.test(text)) return "abolish";
  if (/置|设/.test(text)) return "establish";
  return "firstSeen";
}
// ── 事件图标与左栏时间线、详情联动：每个图标记下所据的记载（时间点编号）与关系编号。
// 点图标：聚焦该机构，图标保持高亮，并告诉原项目（左栏时间线定位到那条记载，详情显示其原文）；
// 悬停图标：原项目时间线临时高亮对应记载。反过来，原项目时间线悬停、点选某条记载，图上对应图标高亮
/**
 * 提取单条沿革事件注记关联的时间点 ID 与关系 ID 数组。
 * @param {object} note 事件注记对象
 * @returns {{ timepointIds: number[], relationIds: number[] }} 关联证据 ID 结构
 */
const noteEvidence = (note) => ({
  timepointIds: [note.event?.id, ...(note.timepointIds || [])].filter((id) => Number.isSafeInteger(id)),
  relationIds: [note.linkId, ...(note.relationIds || [])].filter((id) => Number.isSafeInteger(id)),
});
let LINKED_EVENT = null;       // 点选保持的 { timepointIds, relationIds }
let HOVER_LINKED_EVENT = null; // 原项目时间线悬停的
/**
 * 从 DOM 事件标记节点的 `data-*` 属性解析绑定的时间点与关系 ID 列表。
 * @param {Element} node 事件标记 SVG 节点
 * @returns {{ timepointIds: number[], relationIds: number[] }} 节点绑定的证据 ID
 */
const evidenceOf = (node) => ({
  timepointIds: (node.getAttribute("data-timepoint-ids") || "").split(",").filter(Boolean).map(Number),
  relationIds: (node.getAttribute("data-relation-ids") || "").split(",").filter(Boolean).map(Number),
});
// 同一条机构记载常被几条编制关系共用作端点（如盐铁“乾德四年置本部推官”一条兼作胄案推官、巡官等的端点），
// 按关系编号匹配时还须年份相同，不把别年的编制变化一并高亮
/**
 * 判断图上事件图标节点是否命中外部联动高亮或选中的时间点/关系证据。
 * @param {Element} node 事件标记 SVG 节点
 * @param {{ timepointIds?: number[], relationIds?: number[], year?: number }|null} target 目标联动证据
 * @returns {boolean} 是否匹配高亮条件
 */
const matchesEvidence = (node, target) => {
  if (!target) return false;
  const own = evidenceOf(node);
  if (own.timepointIds.some((id) => target.timepointIds?.includes(id))) return true;
  const year = node.getAttribute("data-year");
  return own.relationIds.some((id) => target.relationIds?.includes(id)) && (target.year == null || year == null || Number(year) === Number(target.year));
};
/**
 * 根据当前外部联动悬停与选中证据批量更新图上全部事件图标与编制标记的高亮类名。
 */
function applyLinkedMarks() {
  for (const node of document.querySelectorAll("#chart .event-note-mark, #chart .staff-mark, #chart .staff-change")) {
    node.classList.toggle("is-linked", matchesEvidence(node, LINKED_EVENT));
    node.classList.toggle("is-hover-linked", matchesEvidence(node, HOVER_LINKED_EVENT));
  }
}
/**
 * 在嵌入模式下向宿主画布发送事件悬停、离开或点击联动消息。
 * @param {string} type 消息类型
 * @param {number|null} orgId 关联机构 ID
 * @param {{ timepointIds: number[], relationIds: number[] }} evidence 关联证据 ID
 * @param {number} moment 事件浮点时刻
 */
const postEventLink = (type, orgId, evidence, moment) => {
  if (EMBED) window.parent.postMessage({ type, entityId: orgId ?? null, ...evidence,
    year: Number.isFinite(moment) ? Math.floor(moment + EPS) : null }, window.location.origin);
};
/**
 * 为沿革图事件图标 D3 选择集绑定证据属性、指针联动高亮及点击详情同步事件。
 * @param {any} selection D3 图元选择集
 * @param {number} orgId 所属机构 ID
 * @param {{ timepointIds: number[], relationIds: number[] }} evidence 证据 ID 集合
 * @param {number} moment 事件时刻
 * @returns {any} 原 D3 选择集
 */
function bindEventLink(selection, orgId, evidence, moment) {
  if (!evidence.timepointIds.length && !evidence.relationIds.length) return selection;
  selection.attr("data-year", Number.isFinite(moment) ? Math.floor(moment + EPS) : null)
    .attr("data-timepoint-ids", evidence.timepointIds.join(",") || null)
    .attr("data-relation-ids", evidence.relationIds.join(",") || null)
    .classed("event-link", true).style("cursor", "pointer").style("pointer-events", "all")
    .on("click.event-link", (event) => {
      event.stopPropagation();
      LINKED_EVENT = { ...evidence, year: Number.isFinite(moment) ? Math.floor(moment + EPS) : null };
      if (orgId != null && sideState.selected !== orgId) selectOrg(orgId, { preserve: true });
      applyLinkedMarks();
      postEventLink("evolution:event", orgId, evidence, moment);
      if (!EMBED) highlightSideTimeline(evidence);
    })
    .on("mouseenter.event-link", () => postEventLink("evolution:event-hover", orgId, evidence, moment))
    .on("mouseleave.event-link", () => postEventLink("evolution:event-hover", orgId, { timepointIds: [], relationIds: [] }, moment));
  if (matchesEvidence(selection.node(), LINKED_EVENT)) selection.classed("is-linked", true);
  return selection;
}
// 独立页：左栏时间线里对应的记载高亮并滚到可见处
/**
 * 在独立页面侧边时间线列表中高亮并滚动定位匹配当前证据的记录行。
 * @param {{ timepointIds: number[], relationIds: number[] }} evidence 目标证据集合
 */
function highlightSideTimeline(evidence) {
  const list = document.getElementById("side-timeline");
  if (!list) return;
  let first = null;
  for (const row of list.querySelectorAll("[data-timepoint-id], [data-relation-id]")) {
    const hit = evidence.timepointIds.includes(Number(row.dataset.timepointId)) || evidence.relationIds.includes(Number(row.dataset.relationId));
    row.classList.toggle("is-linked", hit);
    if (hit && !first) first = row;
  }
  first?.scrollIntoView({ block: "nearest" });
}

/**
 * 在给定坐标处绘制代表设立、罢废、改隶、改组或编制变动的几何事件微图标。
 * @param {any} g D3 `<g>` 容器选择集
 * @param {string} kind 事件图标类型
 * @param {number} cx 中心 X 坐标
 * @param {number} cy 中心 Y 坐标
 * @param {number} [r=3.4] 基准半径
 */
function drawEventIcon(g, kind, cx, cy, r = 3.4) {
  const ink = kind === "staff" || kind === "staffEnd" ? NOTE_INK.staffDate : NOTE_INK.selfDate;
  const solid = { fill: ink, stroke: "none" };
  const hollow = { fill: "none", stroke: ink, "stroke-width": 1.1 };
  const add = (tag, attrs) => { const el = g.append(tag); for (const [k, v] of Object.entries(attrs)) el.attr(k, v); return el; };
  const tri = (points, style) => add("path", { d: `M${points.map(([x, y]) => `${x},${y}`).join(" L")} Z`, ...style });
  if (kind === "establish") add("circle", { cx, cy, r: r - 0.4, ...hollow });
  else if (kind === "restore") { add("circle", { cx, cy, r: r - 0.4, ...hollow }); add("circle", { cx, cy, r: 1.2, ...solid }); }
  else if (kind === "abolish" || kind === "staffEnd") add("rect", { x: cx - r + 0.6, y: cy - r + 0.6, width: 2 * r - 1.2, height: 2 * r - 1.2, ...solid });
  else if (kind === "rename") { add("circle", { cx, cy, r: r - 0.4, ...hollow }); add("path", { d: `M${cx},${cy - r + 0.4} A${r - 0.4},${r - 0.4} 0 0 0 ${cx},${cy + r - 0.4} Z`, ...solid }); }
  else if (kind === "reorganize") add("rect", { x: cx - r + 1, y: cy - r + 1, width: 2 * r - 2, height: 2 * r - 2, ...hollow });
  else if (kind === "merge") tri([[cx - r, cy - r + 0.6], [cx + r, cy - r + 0.6], [cx, cy + r]], solid);
  else if (kind === "split") tri([[cx - r, cy + r - 0.6], [cx + r, cy + r - 0.6], [cx, cy - r]], solid);
  else if (kind === "reparent") tri([[cx - r + 0.6, cy - r], [cx + r, cy], [cx - r + 0.6, cy + r]], solid);
  else if (kind === "staff") tri([[cx, cy - r], [cx + r, cy], [cx, cy + r], [cx - r, cy]], solid);
  else tri([[cx - r + 0.4, cy + r - 0.8], [cx + r - 0.4, cy + r - 0.8], [cx, cy - r + 0.4]], hollow);
  return g;
}

// 撤销（按例图平头截止）：取终点那一刻或同年的罢废记载，挑含“罢、废、撤、省、并”的一句作注
// 彻底废置：末段在元丰改制前以“撤”结束，末了有废罢记载，且没有并入、改名、取代等承接它的后继。
// 直属版在其末端画主项目时间线的“机构终止”竖杠（institution-end）；行位不因此区分，空位照常排别的机构
/**
 * 判断机构在最后一段存续区间结束时是否确系宋代永久罢废且无后续复置或改名承接。
 * @param {object} model 沿革基础模型
 * @param {object} org 机构对象
 * @returns {boolean} 是否永久罢废
 */
function permanentlyAbolished(model, org) {
  const last = org.intervals.reduce((a, b) => (b.end > a.end ? b : a), org.intervals[0]);
  if (!last || last.end >= CONFIG.endNear || last.exit?.kind !== "撤") return false;
  if (!org.events.some((e) => e.type === "abolish" && Math.abs(e.moment - last.end) < 1.2)) return false;
  return !model.links.some((link) => link.source === org.id && link.target !== org.id && Math.abs(link.moment - last.end) < 1.2);
}

// 终点注记：废罢、并入、合并三种终止一样标 ▲（编码统一：凡色带因本机构的记载而止，都注年份与原文短语）
const ENDING_TYPES = new Set(["abolish", "incorporate", "merge"]);
/**
 * 查找机构存续区间终点处对应的罢废/并省事件注记。
 * @param {object} org 机构对象
 * @param {{ start: number, end: number }} interval 存续区间
 * @returns {object|null} 终点罢废事件注记或 `null`
 */
function abolishNote(org, interval) {
  const event = org.events.find((e) => ENDING_TYPES.has(e.type) && Math.abs(e.moment - interval.end) < 0.05)
    || org.events.find((e) => ENDING_TYPES.has(e.type) && Math.abs(e.moment - interval.end) < 1.2);
  if (!event) return null;
  const clauses = event.event.split(/[，；（(]/).filter(Boolean);
  let clause = clauses.find((c) => /[罢废撤省并合]/.test(c)) || (event.type === "abolish" ? "罢" : "并入");
  if (clause.length > 10) clause = /并|合/.test(clause) ? "并入" : "罢";
  return { moment: interval.end, text: clause, end: true, event };
}

// ── 编制变化（◆ 注记）：长官由谁设置已由时期颜色表达，这里只注属官、吏员的设、罢与员额增减。
// 权、权发遣之类是差遣的临时名目，不算编制；随本机构设撤而起止的职位不另注（机构设撤已有 ▲ 注记）
const CHIEF_TITLES = new Set(STRIPS[0].groups.flatMap((group) => group.members.map(([, title]) => title)));
const STAFF_PREFIX = new RegExp(CONFIG.staffPrefix, "g");   // 职名去掉的根机构前缀
/**
 * 去除官职名开头与所属机构重复的冗长前缀（保留至少两字核心官称）。
 * @param {string} title 原始官职全称
 * @returns {string} 精简后的官称
 */
const shortPost = (title) => title.replace(new RegExp(`^${CONFIG.staffPrefix}(?=.{2,})`), "");
/**
 * 收集机构存续期内非正副长官的重要属官置废事件注记列表。
 * @param {object} model 沿革基础模型
 * @param {object} org 机构对象
 * @returns {Array<object>} 编制置废注记数组
 */
function staffNotes(model, org) {
  const active = (moment) => org.intervals.some((span) => span.start < moment && moment < span.end);
  const notes = [];
  for (const post of model.staffByOrg.get(org.id) || []) {
    if (CHIEF_TITLES.has(post.title) || /^权/.test(post.title)) continue;
    const name = shortPost(post.title);
    const count = (quota) => (quota === "" || quota == null ? "" : `${quota}员`);
    post.intervals.forEach((span, index) => {
      const prev = post.intervals[index - 1];
      const next = post.intervals[index + 1];
      if (prev && prev.quota !== "" && span.quota !== "" && prev.quota != null && span.quota != null && prev.quota !== span.quota) {
        notes.push({ moment: span.start, text: `${name}${span.quota > prev.quota ? "增" : "减"}为${span.quota}员`, staff: true, relationIds: span.evidenceRelationIds });
      } else if (span.start > START + EPS && active(span.start - 0.02) && !(prev && Math.abs(prev.end - span.start) < EPS)) {
        notes.push({ moment: span.start, text: `${prev ? "复置" : "置"}${name}${count(span.quota)}`, staff: true, relationIds: span.evidenceRelationIds });
      }
      if (span.end < CONFIG.endNear && active(span.end + 0.02) && !(next && Math.abs(next.start - span.end) < EPS)) {
        notes.push({ moment: span.end, text: `罢${name}`, staff: true, end: true, relationIds: span.evidenceRelationIds });
      }
    });
  }
  return notes;
}

// 宋初在场须有记载（宋初、北宋初、建隆、宋前期）。区间起于 960 而无此类记载的，
// 只是缺年份时落在起点的默认值：不能据此从三司根部连出（按“有前身才连”的编码，根部连线表示宋初沿置）
/**
 * 判断机构是否拥有宋初（960 年前后）即已明确见载的时间点证据。
 * @param {object} org 机构对象
 * @returns {boolean} 是否宋初实载
 */
const songStartAttested = (org) => org.events.some((event) => event.moment <= START + EPS
  && CONFIG.startPattern.test(event.time || "") && !/未载/.test(event.time || ""));

// 有日期的机构统一参与按起始时间排序和空档拼行；只有无法定年的占位机构单独放置。
/**
 * 返回机构按纪年完备度划分的排序层级（有纪年为 0，无纪年为 2）。
 * @param {object} org 机构对象
 * @returns {number} 完备度层级值
 */
const lifespanTier = (org) => isUndatedMember(org) ? 2 : 0;
/**
 * 计算同组下属机构的纵向排布优先级（宋初即存优先于中途新设，无纪年排后）。
 * @param {object} org 机构对象
 * @returns {number} 排序优先级值
 */
const placementRank = (org) => lifespanTier(org) ? lifespanTier(org) + 1
  : songStartAttested(org) && org.intervals.some((span) => span.start <= START + EPS) ? 0 : 1;

// 宋初未见记载的：有设立、分置记载的（西染院开宝九年由染院分置、京西河洛抽税竹木务淳化至道间已设）从该记载起画；
// 连设立记载也没有的（祗候库、药蜜库、催驱司、三司使厅）标“始设未载”，不画成宋初已有
/**
 * 对未附带截面存在状态分段且缺乏宋初设立实证的机构裁剪掉默认顶到 960 年的虚长起点。
 * @param {object} data 沿革数据对象
 */
function trimUnattestedStarts(data) {
  for (const org of data.orgs) {
    // 已带存在状态分段的（截面计算已按模糊时期起点算“可能存在”），起点以截面为准，不再按设立记载裁掉。
    if (org.existence?.length) continue;
    if (!org.intervals.length || org.intervals[0].start > START + EPS || songStartAttested(org)) continue;
    const founding = org.events.find((event) => event.moment > START + EPS && ["establish", "split"].includes(event.type));
    if (!founding) { if (org.events.length) org.unattestedStart = true; continue; }
    org.intervals = org.intervals.filter((span) => span.end > founding.moment + EPS);
    if (org.intervals[0] && org.intervals[0].start < founding.moment) Object.assign(org.intervals[0], { start: founding.moment, startLabel: founding.time });
  }
}

// 三部分治期间三司未撤：数据生成时已按三司连续存续处理（build/sanbu_continuity.mjs），这里不再补段
const TRUNK_ROOT_TITLES = CONFIG.root;


Object.defineProperties(globalThis, {
  d3: { get: () => d3, configurable: true },
  HISTORY: { get: () => HISTORY, configurable: true },
  EMBED: { get: () => EMBED, configurable: true },
  tellParent: { get: () => tellParent, configurable: true },
  COLOR: { get: () => COLOR, configurable: true },
  PERIOD_COLORS: { get: () => PERIOD_COLORS, configurable: true },
  PALETTE: { get: () => PALETTE, configurable: true },
  PALETTES: { get: () => PALETTES, configurable: true },
  ON_BAND: { get: () => ON_BAND, configurable: true },
  PERIOD_OF_PHASE: { get: () => PERIOD_OF_PHASE, configurable: true },
  periodColor: { get: () => periodColor, configurable: true },
  ROW: { get: () => ROW, configurable: true },
  STRIPE: { get: () => STRIPE, configurable: true },
  SEAM: { get: () => SEAM, configurable: true },
  NOTE_H: { get: () => NOTE_H, configurable: true },
  KEY_TYPES: { get: () => KEY_TYPES, configurable: true },
  NOTE_INK: { get: () => NOTE_INK, configurable: true },
  STAFF_ROW: { get: () => STAFF_ROW, configurable: true },
  STAFF_STRIPE: { get: () => STAFF_STRIPE, configurable: true },
  STAFF_FILL: { get: () => STAFF_FILL, configurable: true },
  TRUNK_ONLY: { get: () => TRUNK_ONLY, configurable: true },
  FONT: { get: () => FONT, configurable: true },
  TYPE: { get: () => TYPE, configurable: true },
  LINK_INK: { get: () => LINK_INK, configurable: true },
  LINK_HALO: { get: () => LINK_HALO, configurable: true },
  LEVEL_FONT_FAMILY: { get: () => LEVEL_FONT_FAMILY, configurable: true },
  ROOT_BAR: { get: () => ROOT_BAR, configurable: true },
  ROOT_FAN: { get: () => ROOT_FAN, configurable: true },
  ROOT_FRAME_PAD: { get: () => ROOT_FRAME_PAD, configurable: true },
  ROOT_NAME_SIZE: { get: () => ROOT_NAME_SIZE, configurable: true },
  ROW2: { get: () => ROW2, configurable: true },
  BANDS: { get: () => BANDS, configurable: true },
  svg: { get: () => svg, configurable: true },
  SHOW_STAFF: { get: () => SHOW_STAFF, configurable: true },
  TRUNK_TITLES: { get: () => TRUNK_TITLES, configurable: true },
  LANE_TITLES: { get: () => LANE_TITLES, configurable: true },
  levelOf: { get: () => levelOf, configurable: true },
  fontOfLevel: { get: () => fontOfLevel, configurable: true },
  CTX_FONT_SCALE: { get: () => CTX_FONT_SCALE, configurable: true },
  fontOfItem: { get: () => fontOfItem, configurable: true },
  LABEL_MIN: { get: () => LABEL_MIN, configurable: true },
  labelCap: { get: () => labelCap, configurable: true },
  FOCUS_FONT_MAX: { get: () => FOCUS_FONT_MAX, configurable: true },
  focusFont: { get: () => focusFont, configurable: true },
  isFocusOrg: { get: () => isFocusOrg, configurable: true },
  splitTwo: { get: () => splitTwo, configurable: true },
  fitLabel: { get: () => fitLabel, configurable: true },
  fixedLabel: { get: () => fixedLabel, configurable: true },
  fitItemLabel: { get: () => fitItemLabel, configurable: true },
  appendLabel: { get: () => appendLabel, configurable: true },
  labelConstraints: { get: () => labelConstraints, configurable: true },
  isUndatedMember: { get: () => isUndatedMember, configurable: true },
  undatedSuffix: { get: () => undatedSuffix, configurable: true },
  NOTE_ROW: { get: () => NOTE_ROW, configurable: true },
  CTX_GAP: { get: () => CTX_GAP, configurable: true },
  CTX_LABEL_MIN: { get: () => CTX_LABEL_MIN, configurable: true },
  CTX_SUMMARY_HEAD: { get: () => CTX_SUMMARY_HEAD, configurable: true },
  ctxSummaryBox: { get: () => ctxSummaryBox, configurable: true },
  foundingNote: { get: () => foundingNote, configurable: true },
  EVENT_ICONS: { get: () => EVENT_ICONS, configurable: true },
  EVENT_TYPE_ICON: { get: () => EVENT_TYPE_ICON, configurable: true },
  noteKind: { get: () => noteKind, configurable: true },
  noteEvidence: { get: () => noteEvidence, configurable: true },
  evidenceOf: { get: () => evidenceOf, configurable: true },
  matchesEvidence: { get: () => matchesEvidence, configurable: true },
  applyLinkedMarks: { get: () => applyLinkedMarks, configurable: true },
  postEventLink: { get: () => postEventLink, configurable: true },
  bindEventLink: { get: () => bindEventLink, configurable: true },
  highlightSideTimeline: { get: () => highlightSideTimeline, configurable: true },
  drawEventIcon: { get: () => drawEventIcon, configurable: true },
  permanentlyAbolished: { get: () => permanentlyAbolished, configurable: true },
  ENDING_TYPES: { get: () => ENDING_TYPES, configurable: true },
  abolishNote: { get: () => abolishNote, configurable: true },
  CHIEF_TITLES: { get: () => CHIEF_TITLES, configurable: true },
  STAFF_PREFIX: { get: () => STAFF_PREFIX, configurable: true },
  shortPost: { get: () => shortPost, configurable: true },
  staffNotes: { get: () => staffNotes, configurable: true },
  songStartAttested: { get: () => songStartAttested, configurable: true },
  lifespanTier: { get: () => lifespanTier, configurable: true },
  placementRank: { get: () => placementRank, configurable: true },
  trimUnattestedStarts: { get: () => trimUnattestedStarts, configurable: true },
  TRUNK_ROOT_TITLES: { get: () => TRUNK_ROOT_TITLES, configurable: true },
  institutionRelationCandidates: { get: () => institutionRelationCandidates, configurable: true },
  buildExternalEndpointGroups: { get: () => buildExternalEndpointGroups, configurable: true },
  hasLocatedRecord: { get: () => hasLocatedRecord, configurable: true },
  loadTimelineBootstrap: { get: () => loadTimelineBootstrap, configurable: true },
  updateFocusSelection: { get: () => updateFocusSelection, configurable: true },
  buildStaffRows: { get: () => buildStaffRows, configurable: true },
  staffSegmentGeometry: { get: () => staffSegmentGeometry, configurable: true },
  bindHoverIntent: { get: () => bindHoverIntent, configurable: true },
  applyPossibleOutline: { get: () => applyPossibleOutline, configurable: true },
  d3Module: { get: () => d3Module, configurable: true },
  projectInstitutionScope: { get: () => projectInstitutionScope, configurable: true },
  adaptRelationData: { get: () => adaptRelationData, configurable: true },
  expandCollectiveLinks: { get: () => expandCollectiveLinks, configurable: true },
  inferLifecycleKinds: { get: () => inferLifecycleKinds, configurable: true },
  splitReassignedSegments: { get: () => splitReassignedSegments, configurable: true },
  isDirectExpanded: { get: () => isDirectExpanded, configurable: true },
  toggleDirectExpansion: { get: () => toggleDirectExpansion, configurable: true },
  revealDirectExpansion: { get: () => revealDirectExpansion, configurable: true },
  buildDirectGroups: { get: () => buildDirectGroups, configurable: true },
  buildDirectFocus: { get: () => buildDirectFocus, configurable: true },
  traceLineage: { get: () => traceLineage, configurable: true },
  familyDescendants: { get: () => familyDescendants, configurable: true },
  familyTemporalSections: { get: () => familyTemporalSections, configurable: true },
  canPlaceFamilyBlock: { get: () => canPlaceFamilyBlock, configurable: true },
  createDisplayParentResolver: { get: () => createDisplayParentResolver, configurable: true },
  bindHierarchyHistory: { get: () => bindHierarchyHistory, configurable: true },
  HISTORY_GEOMETRY: { get: () => HISTORY_GEOMETRY, configurable: true },
  START: { get: () => START, configurable: true },
  END: { get: () => END, configurable: true },
  LEFT: { get: () => LEFT, configurable: true },
  EPS: { get: () => EPS, configurable: true },
  GOLD: { get: () => GOLD, configurable: true },
  STRIP_FILL: { get: () => STRIP_FILL, configurable: true },
  PHASES: { get: () => PHASES, configurable: true },
  MILESTONES: { get: () => MILESTONES, configurable: true },
  STRIPS: { get: () => STRIPS, configurable: true },
  COLLECTIVE_ALIASES: { get: () => COLLECTIVE_ALIASES, configurable: true },
  escapeHtml: { get: () => escapeHtml, configurable: true },
  textWidth: { get: () => textWidth, configurable: true },
  unionIntervals: { get: () => unionIntervals, configurable: true },
  buildTimeScale: { get: () => buildTimeScale, configurable: true },
  prepareBase: { get: () => prepareBase, configurable: true },
  orgAt: { get: () => orgAt, configurable: true },
  exitText: { get: () => exitText, configurable: true },
  bandHtml: { get: () => bandHtml, configurable: true },
  stripHtml: { get: () => stripHtml, configurable: true },
  showTooltip: { get: () => showTooltip, configurable: true },
  hideTooltip: { get: () => hideTooltip, configurable: true },
  openDrawer: { get: () => openDrawer, configurable: true },
  bindPageControls: { get: () => bindPageControls, configurable: true },
  CONFIG: { get: () => CONFIG, configurable: true },
  applyPhaseResponse: { get: () => applyPhaseResponse, configurable: true },
  loadPhaseSummary: { get: () => loadPhaseSummary, configurable: true },
  phaseProgressLabel: { get: () => phaseProgressLabel, configurable: true },
  rootEventMarkers: { get: () => rootEventMarkers, configurable: true },
  phaseSummaryState: { get: () => phaseSummaryState, set: (v) => { phaseSummaryState = v; }, configurable: true },
  retryPhaseSummary: { get: () => retryPhaseSummary, set: (v) => { retryPhaseSummary = v; }, configurable: true },
  EMBED_AXIS: { get: () => EMBED_AXIS, set: (v) => { EMBED_AXIS = v; }, configurable: true },
  EMBED_SCALE: { get: () => EMBED_SCALE, set: (v) => { EMBED_SCALE = v; }, configurable: true },
  CTX_ROW: { get: () => CTX_ROW, set: (v) => { CTX_ROW = v; }, configurable: true },
  FOCUS_IDS: { get: () => FOCUS_IDS, set: (v) => { FOCUS_IDS = v; }, configurable: true },
  ROOT_BAND_IDS: { get: () => ROOT_BAND_IDS, set: (v) => { ROOT_BAND_IDS = v; }, configurable: true },
  FOCUS_ROW_COUNT: { get: () => FOCUS_ROW_COUNT, set: (v) => { FOCUS_ROW_COUNT = v; }, configurable: true },
  FOCUS_ZOOM: { get: () => FOCUS_ZOOM, set: (v) => { FOCUS_ZOOM = v; }, configurable: true },
  FOCUS_NAT: { get: () => FOCUS_NAT, set: (v) => { FOCUS_NAT = v; }, configurable: true },
  CTX_ROWS: { get: () => CTX_ROWS, set: (v) => { CTX_ROWS = v; }, configurable: true },
  CTX_COLLAPSED: { get: () => CTX_COLLAPSED, set: (v) => { CTX_COLLAPSED = v; }, configurable: true },
  CTX_SUMMARY_AT: { get: () => CTX_SUMMARY_AT, set: (v) => { CTX_SUMMARY_AT = v; }, configurable: true },
  CTX_SUMMARY_LANE: { get: () => CTX_SUMMARY_LANE, set: (v) => { CTX_SUMMARY_LANE = v; }, configurable: true },
  CTX_LANE_COUNT: { get: () => CTX_LANE_COUNT, set: (v) => { CTX_LANE_COUNT = v; }, configurable: true },
  ALL_ROW_EXTRA: { get: () => ALL_ROW_EXTRA, set: (v) => { ALL_ROW_EXTRA = v; }, configurable: true },
  LINKED_EVENT: { get: () => LINKED_EVENT, set: (v) => { LINKED_EVENT = v; }, configurable: true },
  HOVER_LINKED_EVENT: { get: () => HOVER_LINKED_EVENT, set: (v) => { HOVER_LINKED_EVENT = v; }, configurable: true }
});

export { d3, HISTORY, EMBED, tellParent, COLOR, PERIOD_COLORS, PALETTE, PALETTES, ON_BAND, PERIOD_OF_PHASE, periodColor, ROW, STRIPE, SEAM, NOTE_H, KEY_TYPES, NOTE_INK, STAFF_ROW, STAFF_STRIPE, STAFF_FILL, TRUNK_ONLY, FONT, TYPE, LINK_INK, LINK_HALO, LEVEL_FONT_FAMILY, ROOT_BAR, ROOT_FAN, ROOT_FRAME_PAD, ROOT_NAME_SIZE, ROW2, BANDS, svg, SHOW_STAFF, TRUNK_TITLES, LANE_TITLES, levelOf, fontOfLevel, CTX_FONT_SCALE, fontOfItem, LABEL_MIN, labelCap, FOCUS_FONT_MAX, focusFont, isFocusOrg, splitTwo, fitLabel, fixedLabel, fitItemLabel, appendLabel, labelConstraints, isUndatedMember, undatedSuffix, NOTE_ROW, CTX_GAP, CTX_LABEL_MIN, CTX_SUMMARY_HEAD, ctxSummaryBox, foundingNote, EVENT_ICONS, EVENT_TYPE_ICON, noteKind, noteEvidence, evidenceOf, matchesEvidence, applyLinkedMarks, postEventLink, bindEventLink, highlightSideTimeline, drawEventIcon, permanentlyAbolished, ENDING_TYPES, abolishNote, CHIEF_TITLES, STAFF_PREFIX, shortPost, staffNotes, songStartAttested, lifespanTier, placementRank, trimUnattestedStarts, TRUNK_ROOT_TITLES, phaseSummaryState, retryPhaseSummary, EMBED_AXIS, EMBED_SCALE, CTX_ROW, FOCUS_IDS, ROOT_BAND_IDS, FOCUS_ROW_COUNT, FOCUS_ZOOM, FOCUS_NAT, CTX_ROWS, CTX_COLLAPSED, CTX_SUMMARY_AT, CTX_SUMMARY_LANE, CTX_LANE_COUNT, ALL_ROW_EXTRA, LINKED_EVENT, HOVER_LINKED_EVENT };
