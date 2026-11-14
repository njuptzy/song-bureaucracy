import { institutionRelationCandidates } from './relation_candidates.js';
import { buildExternalEndpointGroups } from "./external_endpoints.js";
import { hasLocatedRecord } from "./lifespan_evidence.js";
import { loadTimelineBootstrap } from "./timeline_bootstrap.js?v=parallel-1";
import { updateFocusSelection } from "./focus_selection.js?v=multi-focus-1";
import { buildStaffRows } from "./staff_rows.js?v=withorg-3";
import { staffSegmentGeometry } from "./staff_geometry.js?v=joint-1";
import { bindHoverIntent } from "./hover_intent.js?v=1";
import { applyPossibleOutline } from "./possible_outline.js?v=connected-corners-4";
// 引用加 ?v= 版本号：8768 早先没发缓存头，浏览器里留着旧脚本；改了这些文件就把版本号一并改掉
// 宋代三司机构设置沿革图（色带版）：按“研究生院机构设置沿革”图的形式。
// 一条色带一个机构，色带之间留空；三层变化各有位置：
//   第一层 机构自身——色带本身（换名、断开、终止），带下 ▲ 注记；
//   第二层 下属机构——自三司分叉出的各条色带，及色带内部的细带（下级），下级后设时自带内分出；
//   第三层 官职编制——三司带内的长官、副贰细条，各机构带下 ◆ 注记编制增减。
// 取舍：三部勾院、三部凭由司本隶各部，为让分合直接汇成一股，各与合并后的三司直属机构编成一条辫带。
// 三司直属诸司、所领库务不再合成组带：每个都是一条单独的机构色带，直接叠在三司色块上。

import { projectInstitutionScope } from "./institution_scope.js?v=rename-chain-1";
import { adaptRelationData } from "./relation_adapter.js?v=relation-evidence-2";
import { expandCollectiveLinks, inferLifecycleKinds } from "./relation_inference.js?v=1";
import { splitReassignedSegments } from "./reassignment_split.js?v=reassign-2";

const d3 = globalThis.d3;

import { isDirectExpanded, toggleDirectExpansion, revealDirectExpansion } from "./direct_expansion.js?v=explicit-collapse-1";
import { buildDirectGroups } from "./direct_groups.js?v=tier-1";
import { buildDirectFocus, traceLineage } from "./direct_focus.js?v=lineage-1";
import { rootFamilyOutlets, familyDescendants, familyTemporalSections } from "./root_family_outlets.js?v=temporal-family-2";
import { canPlaceFamilyBlock } from "./family_row_reuse.js?v=temporal-occupancy-1";
import { createDisplayParentResolver } from "./display_parent.js?v=specific-parent-1";
import { rootFanGeometry } from "./direct_focus_layout.js?v=focus-fit-2";
// 主项目的历史时间轴（重大事件、帝王、年号、年份）：原稿 SVG 与绑定代码原样拷自主项目，见 main-project/SOURCE.md
import { bindHierarchyHistory } from "./main-project/hierarchy_history.js";
import { HISTORY_GEOMETRY } from "./main-project/history_geometry.js";
const HISTORY = { svg: null, meta: null };

import {
  START, END, LEFT, EPS, GOLD, STRIP_FILL, PHASES, MILESTONES, STRIPS, COLLECTIVE_ALIASES,
  escapeHtml, textWidth, unionIntervals, buildTimeScale, prepareBase, orgAt, exitText,
  bandHtml, stripHtml, showTooltip, hideTooltip, openDrawer, bindPageControls,
} from "./common.js?v=eventlink-4";
// 与具体机构有关的规则（根机构、主带、分期、分组表、终点等）都在机构配置里：config.js → configs/<id>.js（?org=<id>）
import CONFIG from "./config.js";
import { applyPhaseResponse, loadPhaseSummary, phaseProgressLabel } from "./phase_summary_client.js?v=empty-result-reset-2";
import { rootEventMarkers } from "./root_history_header.js";
let phaseSummaryState = { status: "idle", error: "" };
let retryPhaseSummary = null;

// 直属机构版（<body data-depth="direct">）：只画三司及其直属机构，不画下属的下属（诸案、左藏诸库、开拆司下各司等）
const DIRECT_ONLY = document.body.dataset.depth === "direct";
// 嵌入主项目（?embed=1，放在原项目层级视图的主区里）：不画自己的左栏与图例，选中与原项目左栏互通（postMessage）
const EMBED = new URLSearchParams(location.search).has("embed") && window.parent !== window;
if (EMBED) document.body.classList.add("is-embedded");
// 嵌入时横轴与原项目底部时间线逐年对齐：原项目告知 960 年与 END 年在本页的横坐标（sansi:axis），
// 本图不画自带的时间线，不整体缩放（图高出主区就上下滚动）
let EMBED_AXIS = null;
// 嵌入时图高出主区：整图按 EMBED_SCALE 缩小放进一屏；排版时对齐坐标先除以它，缩小后正好落回原时间线的刻度
let EMBED_SCALE = 1;
const tellParent = (id) => { if (EMBED) window.parent.postMessage({ type: "sansi:selected", id: id ?? null }, "*"); };

// 配色取自主项目（ch1t12-design-vis 设计稿）：深褐、暗褐、灰褐、灰紫褐，纸色底；朱褐只作少量强调
const COLOR = {
  ink: "#563905",         // 暗褐墨色：虚线框、写在纸上的机构名（不随条带配色变）
  trunk: "#351704",       // 深褐：三司本身
  institution: "#563905", // 暗褐：各机构色带
  braid: "#563905",       // 辫带各股（勾院、凭由）与其他机构同色；股与股靠留缝区分
  successor: "#756156",   // 同一色带内的改置（左计司、右计司）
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
// 直属版默认用书脊式（白底橄榄灰细边、三司灰褐实心），与主项目层级视图节点一致
const PALETTE = DIRECT_ONLY ? (new URLSearchParams(location.search).get("palette") || "spine") : "solid";
const PALETTES = {
  spine: { trunk: "#918069", institution: "rgba(145, 128, 105, 0.1)", text: "#351704", periods: ["#918069", "#998770", "#8f7d7a"] },
  olive: { trunk: "#756156", institution: "#a5a68d", text: "#351704", periods: ["#756156", "#7e6a57", "#776565"] },
  taupe: { trunk: "#756156", institution: "#cdbda8", text: "#351704", periods: ["#756156", "#7e6a57", "#776565"] },
};
// 写在条带上的字：实心深色带上用浅字，浅色带上用深字
const ON_BAND = PALETTES[PALETTE] ? { text: PALETTES[PALETTE].text, date: "#a0432e", dest: "#866d6d" } : { text: "#f5f3ec", date: "#d9d7a9", dest: "#eceade" };
if (PALETTES[PALETTE]) {
  const p = PALETTES[PALETTE];
  Object.assign(COLOR, { trunk: p.trunk, institution: p.institution, braid: p.institution, group: p.institution, branch: p.institution, successor: p.institution });
  Object.keys(PERIOD_COLORS).forEach((name, index) => Object.assign(PERIOD_COLORS[name], { inst: p.institution, trunk: p.periods[index % p.periods.length] }));
  document.documentElement.style.setProperty("--band-text", p.text);
  document.documentElement.dataset.palette = PALETTE;
}
const PERIOD_OF_PHASE = CONFIG.periodOf;
const periodColor = (phase) => PERIOD_COLORS[PERIOD_OF_PHASE[phase.name]];
const ROW = 12;  // 带内一行（各支带间留出纸色细缝）
const STRAND = 11;      // 辫带一股的厚度
const STRAND_GAP = 3;   // 辫带分开时股间的空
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


const svg = d3.select("#chart");
// 页面文字按机构配置填写（标题、简介、左栏初始详情、机构分类）；页面上原写的是三司的，换机构时在此改掉
(function applyPageText() {
  const page = CONFIG.page;
  const set = (selector, apply) => { const node = document.querySelector(selector); if (node) apply(node); };
  document.title = page.title;
  svg.attr("aria-label", page.chartLabel);
  set(".help-content h1", (node) => { node.textContent = page.heading; });
  set(".help-content .range", (node) => { if (node.firstChild?.nodeType === 3) node.firstChild.textContent = `${page.range}· 直属机构版 · `; });
  set(".help-content .intro", (node) => { node.textContent = page.intro; });
  set("#side-detail", (node) => { node.innerHTML = `<h3>${escapeHtml(CONFIG.rootLabel)}</h3><p class="muted">${escapeHtml(page.summary)}</p>`; });
  for (const spine of document.querySelectorAll(".spines .spine")) {
    const on = spine.textContent.trim() === page.category;
    spine.classList.toggle("is-active", on);
    spine.title = `${CONFIG.rootLabel}${on ? "属" : "不属"}${spine.textContent.trim()}`;
  }
})();
// 机构版页面（<body data-staff="off">）不画编制：不要编制细带、员额与 ◆ 注记
const SHOW_STAFF = document.body.dataset.staff !== "off";

// ── 层级：三司（及总计司）一级；三部、左右计与其他直属三司者二级；其下三级（再下仍按三级字号）
const TRUNK_TITLES = new Set(CONFIG.root);
const LANE_TITLES = new Set(BANDS.filter((spec) => !spec.trunk).flatMap((spec) => spec.lanes || []));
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
const fontOfLevel = (level) => (level <= 1 ? FONT.level1 : level === 2 ? FONT.level2 : FONT.level3);
// 聚焦时焦点各行加高了，名称随之放大到至少二级字号（语义缩放）；同一机构各处名称一致
// 字号编码层级：焦点行只加高、不改字号；上下文细带上的字各级按同一比例缩小（层级大小次序不变），压在细带里不出界
const CTX_FONT_SCALE = 0.72;
const fontOfItem = (item) => {
  const base = fontOfLevel(item.level);
  if (!FOCUS_IDS) return base;
  if (FOCUS_IDS.has(item.org.id)) return base * FOCUS_ZOOM;
  return CTX_ROW + ALL_ROW_EXTRA < 14 ? base * CTX_FONT_SCALE : base;
};
// ── 名称排字：字号不再按层级（层级由嵌套表达），以名字写全为先——按色带可用的宽、高取能放下的最大字号，
// 一行写不下就分两行（“、”处断开，否则从中间断）；最小 LABEL_MIN，再小就不写（悬停补出）
const LABEL_MIN = 9;
const labelCap = (item) => (!FOCUS_IDS ? 14 : 10);
// 聚焦时焦点内所有名字（含部名）同一字号：取焦点最矮一行放得下的，至多 16；宽度不够由横向鱼眼拉宽时段
const FOCUS_FONT_MAX = 16;
const focusFont = () => Math.max(LABEL_MIN, Math.min(FOCUS_FONT_MAX, Math.floor(ROW * FOCUS_ZOOM * 0.85)));
const isFocusOrg = (id) => !!FOCUS_IDS?.has(id);
function splitTwo(title) {
  const chars = [...title];
  const mark = chars.indexOf("、");
  if (mark > 0 && mark < chars.length - 1) return [chars.slice(0, mark + 1).join(""), chars.slice(mark + 1).join("")];
  const half = Math.ceil(chars.length / 2);
  return [chars.slice(0, half).join(""), chars.slice(half).join("")];
}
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
function fixedLabel(title, room, height, size) {
  if (!(room > 0) || !(height > 0)) return null;
  if (textWidth(title, size) <= room && height >= size * 0.9) return { size, lines: [title] };
  const parts = splitTwo(title);
  if ([...title].length > 2 && Math.max(...parts.map((part) => textWidth(part, size))) <= room && height >= size * 2.1) return { size, lines: parts };
  return null;
}
const fitItemLabel = (item, title, room, height) => (isFocusOrg(item.org.id)
  ? fixedLabel(title, room, height, focusFont()) : fitLabel(title, room, height, labelCap(item)));
function appendLabel(layer, { x, cy, fit, cls = "band-label", anchor = null, family = LEVEL_FONT_FAMILY, fill = null }) {
  const text = layer.append("text").attr("class", cls).attr("x", x).attr("font-size", fit.size)
    .attr("text-anchor", anchor).style("font-family", family).style("fill", fill);
  const lh = fit.size * 1.1;
  fit.lines.forEach((line, index) => text.append("tspan").attr("x", x)
    .attr("y", cy + (index - (fit.lines.length - 1) / 2) * lh + fit.size * 0.36).text(line));
  return text;
}

// 名称要写得下所需的最小宽度：每个机构每段连续存续的起点都写一次名称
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
        // 细带在本色带还在时结束的（撤销或改隶），末端有一段渐隐或去向标注，名称要让开
        const pad = spec.braid ? (a <= START + EPS ? 24 : 36) : b < CONFIG.endNear ? 36 : 10;
        constraints.push({ a, b, w: textWidth(text, size) + pad });
      }
    }
  }
  return constraints;
}

// A span inherited from the parent is not a dated observation of this child.
const isUndatedMember = (org) => !hasLocatedRecord(org);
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
const noteEvidence = (note) => ({
  timepointIds: [note.event?.id, ...(note.timepointIds || [])].filter((id) => Number.isSafeInteger(id)),
  relationIds: [note.linkId, ...(note.relationIds || [])].filter((id) => Number.isSafeInteger(id)),
});
let LINKED_EVENT = null;       // 点选保持的 { timepointIds, relationIds }
let HOVER_LINKED_EVENT = null; // 原项目时间线悬停的
const evidenceOf = (node) => ({
  timepointIds: (node.getAttribute("data-timepoint-ids") || "").split(",").filter(Boolean).map(Number),
  relationIds: (node.getAttribute("data-relation-ids") || "").split(",").filter(Boolean).map(Number),
});
// 同一条机构记载常被几条编制关系共用作端点（如盐铁“乾德四年置本部推官”一条兼作胄案推官、巡官等的端点），
// 按关系编号匹配时还须年份相同，不把别年的编制变化一并高亮
const matchesEvidence = (node, target) => {
  if (!target) return false;
  const own = evidenceOf(node);
  if (own.timepointIds.some((id) => target.timepointIds?.includes(id))) return true;
  const year = node.getAttribute("data-year");
  return own.relationIds.some((id) => target.relationIds?.includes(id)) && (target.year == null || year == null || Number(year) === Number(target.year));
};
function applyLinkedMarks() {
  for (const node of document.querySelectorAll("#chart .event-note-mark, #chart .staff-mark, #chart .staff-change")) {
    node.classList.toggle("is-linked", matchesEvidence(node, LINKED_EVENT));
    node.classList.toggle("is-hover-linked", matchesEvidence(node, HOVER_LINKED_EVENT));
  }
}
const postEventLink = (type, orgId, evidence, moment) => {
  if (EMBED) window.parent.postMessage({ type, entityId: orgId ?? null, ...evidence,
    year: Number.isFinite(moment) ? Math.floor(moment + EPS) : null }, window.location.origin);
};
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
      postEventLink("sansi:event", orgId, evidence, moment);
      if (!EMBED) highlightSideTimeline(evidence);
    })
    .on("mouseenter.event-link", () => postEventLink("sansi:event-hover", orgId, evidence, moment))
    .on("mouseleave.event-link", () => postEventLink("sansi:event-hover", orgId, { timepointIds: [], relationIds: [] }, moment));
  if (matchesEvidence(selection.node(), LINKED_EVENT)) selection.classed("is-linked", true);
  return selection;
}
// 独立页：左栏时间线里对应的记载高亮并滚到可见处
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
function permanentlyAbolished(model, org) {
  const last = org.intervals.reduce((a, b) => (b.end > a.end ? b : a), org.intervals[0]);
  if (!last || last.end >= CONFIG.endNear || last.exit?.kind !== "撤") return false;
  if (!org.events.some((e) => e.type === "abolish" && Math.abs(e.moment - last.end) < 1.2)) return false;
  return !model.links.some((link) => link.source === org.id && link.target !== org.id && Math.abs(link.moment - last.end) < 1.2);
}

// 终点注记：废罢、并入、合并三种终止一样标 ▲（编码统一：凡色带因本机构的记载而止，都注年份与原文短语）
const ENDING_TYPES = new Set(["abolish", "incorporate", "merge"]);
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
const shortPost = (title) => title.replace(new RegExp(`^${CONFIG.staffPrefix}(?=.{2,})`), "");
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
const songStartAttested = (org) => org.events.some((event) => event.moment <= START + EPS
  && CONFIG.startPattern.test(event.time || "") && !/未载/.test(event.time || ""));

// 有日期的机构统一参与按起始时间排序和空档拼行；只有无法定年的占位机构单独放置。
const lifespanTier = (org) => isUndatedMember(org) ? 2 : 0;
const placementRank = (org) => lifespanTier(org) ? lifespanTier(org) + 1
  : songStartAttested(org) && org.intervals.some((span) => span.start <= START + EPS) ? 0 : 1;

// 宋初未见记载的：有设立、分置记载的（西染院开宝九年由染院分置、京西河洛抽税竹木务淳化至道间已设）从该记载起画；
// 连设立记载也没有的（祗候库、药蜜库、催驱司、三司使厅）标“始设未载”，不画成宋初已有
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

// ── 布局
function layout(model, x, contentTop = 104) {
  const bands = [];
  const itemByOrg = new Map();
  let y = contentTop;
  const stripLanes = buildStrips(model);
  const levels = new Map();
  // 聚焦时与焦点无关的行一律并进“其余 N 个机构”灰带：主带（三部等）整条与焦点无关的，整条不画，
  // 记在这里，由后面直属机构组的灰带一并收下（规则与直属机构的行相同，不按名称或带的种类区别对待）
  const pendingCtx = [];
  const ctxHost = FOCUS_IDS && DIRECT_ONLY && !directState.ctxExpanded && BANDS.some((spec) => spec.virtualNodeId);
  CTX_SUMMARY_AT = null;
  for (const spec of BANDS) {
    const lanes = (spec.lanes || []).map((title) => model.orgByTitle.get(title)).filter(Boolean);
    if (ctxHost && lanes.length && !spec.trunk && !spec.braid) {
      const members = [...lanes, ...(spec.items || []).map(([title]) => model.orgByTitle.get(title)).filter(Boolean)];
      if (!members.some((org) => FOCUS_IDS.has(org.id))) {
        for (const org of members) { pendingCtx.push(org); CTX_COLLAPSED.add(org.id); }
        continue;
      }
    }
    const band = { ...spec, lanes, items: [] };
    // 带内成员排行：先放指定行的，再把其余的按时间与名称宽度自动排
    const rows = [];
    const reserve = (row, extent) => { (rows[row] ||= []).push(extent); };
    // 中途改隶他司的（元丰改制前），截止处之后要写“→ 改隶某某”，占位一并算上，不让后设的机构挤进同一行
    const exitRoom = (interval) => (interval.exit?.kind === "移出" && interval.exit.to.length && interval.end < CONFIG.endNear
      ? textWidth(`→ ${exitText(interval.exit)}`, 10) + 12 : 0);
    const extentOf = (org) => org.intervals.map((interval) => {
      const x0 = x(interval.start);
      // 存续概览按真实区间复用行；首尾相接不因文字预留量被挤到下一行。
      if (spec.existenceOnly) return [x0, x(interval.end)];
      return [x0 - 2, Math.max(x(interval.end) + exitRoom(interval), x0 + textWidth(org.title, fontOfLevel(levelOf(model, org, levels))) + 8) + 4];
    });
    for (const [title, fixed] of spec.items || []) {
      const org = model.orgByTitle.get(title);
      if (!org || !fixed) continue;
      const item = { org, row0: fixed[0], row1: fixed[1] };
      for (let row = fixed[0]; row <= fixed[1]; row += 1) extentOf(org).forEach((extent) => reserve(row, extent));
      band.items.push(item);
    }
    // 直属版分组：有下级的机构连同下级占连续的行（上级在上、下级依次在下），整块找空位放，
    // 免得下级被排到远处、上级鼓出时压住中间别的机构
    if (spec.virtualNodeId) {
      // 直属版布局：一行只放一条“谱系”——一个机构，连同经改名、并入、分合直接承接它的后继（如三司都凭由司→三司都理欠、凭由司）；
      // 不相干的机构不拼在同一行。行序：宋初在场的在前，后设的按始见先后，时间未载的最后；
      // 展开的下级紧接在上级那行之下。行高、行距一律相同。
      const members = (spec.items || []).map(([title, , member]) => member || model.orgByTitle.get(title)).filter(Boolean);
      const memberIds = new Set(members.map((org) => org.id));
      const upper = (org) => {
        // 与收展、搜索揭示使用同一展示树；原始多父关系继续用于证据和连线。
        if (DIRECT_ONLY && directParentOf) {
          const parent = directParentOf(org);
          return parent && memberIds.has(parent.id) ? parent.id : null;
        }
        const length = new Map();
        for (const span of org.intervals) for (const id of span.parents) if (memberIds.has(id) && id !== org.id) length.set(id, (length.get(id) || 0) + span.end - span.start);
        return [...length].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      };
      const firstStart = (org) => Math.min(...org.intervals.map((span) => span.start));
      const lastEnd = (org) => Math.max(...org.intervals.map((span) => span.end));
      // 承接：演变关系前者止、后者起于同一时刻，且同一上级
      const next = new Map(), prev = new Map();
      for (const link of model.links) {
        const a = model.orgById.get(link.source), b = model.orgById.get(link.target);
        if (!a || !b || a === b || !memberIds.has(a.id) || !memberIds.has(b.id) || next.has(a.id) || prev.has(b.id)) continue;
        if (Math.abs(lastEnd(a) - link.moment) > 0.6 || Math.abs(firstStart(b) - link.moment) > 0.6 || firstStart(b) < lastEnd(a) - 0.05) continue;
        if (upper(a) !== upper(b)) continue;
        next.set(a.id, b); prev.set(b.id, a);
      }
      const chainOf = (org) => { const list = [org]; for (let o = next.get(org.id); o && !list.includes(o); o = next.get(o.id)) list.push(o); return list; };
      const order = (a, b) => placementRank(a) - placementRank(b) || firstStart(a) - firstStart(b);
      // 一个谱系（及其展开的下级）的占位：色带本身，加上名称、▲ 注记与改隶去向要的宽度，免得拼行后文字相撞
      const NOTE_ROOM = 64;
      const extentWithText = (org) => org.intervals.map((span) => {
        const x0 = x(span.start);
        const label = textWidth(org.title, fontOfLevel(levelOf(model, org, levels))) + 10;
        // 色带本身写不下名称的短机构：只占色带（名称、注记放不下就不写，悬停与详情里仍有）；
        // 有“＋N／－”按钮的，按钮紧跟在第一段后面，再留出按钮的宽度
        if (x(span.end) - x0 < label) {
          // 有“＋N／－”的，角标骑在色带右上角，略探出右缘，留出这一点
          const count = DIRECT_ONLY ? directState.hidden.get(org.id) || 0 : 0;
          const toggleRoom = span === org.intervals[0] && (count || isDirectExpanded(directState, org.id))
            ? (textWidth(count ? `＋${count}` : "－", 9) + 6) / 2 : 0;
          return [x0 + 0.5, Math.max(x0 + 1, x(span.end) - 0.5 + toggleRoom)];   // 只占色带本身，首尾相接的可以紧挨
        }
        return [x0 - 6, Math.max(x(span.end) + exitRoom(span), x0 + Math.max(label, NOTE_ROOM)) + 8];
      });
      const placed = new Set();
      const blocks = [];
      const collect = (head, rowsOut) => {
        const chain = chainOf(head).filter((org) => !placed.has(org.id));
        if (!chain.length) return;
        chain.forEach((org) => placed.add(org.id));
        rowsOut.push(chain);
        const ids = new Set(chain.map((org) => org.id));
        members.filter((org) => !placed.has(org.id) && ids.has(upper(org)) && !prev.has(org.id)).sort(order).forEach((child) => collect(child, rowsOut));
      };
      for (const head of [...members.filter((org) => !prev.has(org.id) && !memberIds.has(upper(org))).sort(order), ...members.sort(order)]) {
        if (placed.has(head.id)) continue;
        const rowsOut = [];
        collect(head, rowsOut);
        if (rowsOut.length) blocks.push(rowsOut);
      }
      // 填空：各块的上级那一行放进“前一占用者结束得最接近它开始”的行（最贴合），放不下才另起新行；
      // 展开的下级不另找空位，紧接在上级那行之下插入新行（其后各行顺次下移），点开“＋N”时下级就出在它下面。
      // 有日期的机构共用拼行空档；无法定年的占位机构不与时间色带拼行。
      // 每行记占位区间（含文字），可放进前后两个占用者之间的空档
      const rowList = [];   // { taken: [[a, b]...], tier, chains: [] }，最后按次序编行号
      const fits = (row, list) => !row.taken.some(([a, b]) => list.some(([c, d]) => c < b && d > a));
      const slackOf = (row, left) => left - Math.max(-1e6, ...row.taken.map(([, b]) => b).filter((b) => b <= left));
      for (const block of blocks) {
        const extents = block.map((chain) => chain.flatMap(extentWithText));
        const left = Math.min(...extents[0].map(([a]) => a));
        const tier = Math.min(...block.flat().map(lifespanTier));
        let best = -1, bestSlack = Infinity;
        if (tier < 2) rowList.forEach((row, index) => {
          if (row.tier !== tier || !fits(row, extents[0])) return;
          // 时间不重叠还不够：插入整块后不能把异族塞进当时撑开的家族框。
          // 已收回外框的旧子行仍可复用，不把上级整个存续期锁成空白。
          if (!canPlaceFamilyBlock(rowList, index, block)) return;
          const slack = slackOf(row, left);
          if (slack < bestSlack) { best = index; bestSlack = slack; }
        });
        if (best < 0) { best = rowList.length; rowList.push({ taken: [], tier, chains: [] }); }
        rowList[best].taken.push(...extents[0]);
        rowList[best].chains.push(block[0]);
        block.slice(1).forEach((chain, k) => rowList.splice(best + 1 + k, 0, { taken: [...extents[k + 1]], tier, chains: [chain] }));
      }
      rowList.forEach((entry, row) => {
        for (const chain of entry.chains) for (const org of chain) {
          extentOf(org).forEach((extent) => reserve(row, extent));
          band.items.push({ org, row0: row, row1: row });
        }
      });
    }
    for (const [title, fixed] of spec.virtualNodeId ? [] : spec.items || []) {
      const org = model.orgByTitle.get(title);
      if (!org || fixed) continue;
      const extents = extentOf(org);
      // 后设成员留在本虚拟节点的宋初成员下方；未知纪年的在后（见 placementRank）
      const rank = placementRank(org);
      let row = spec.virtualNodeId ? Math.max(0, ...band.items
        .filter((item) => placementRank(item.org) < rank).map((item) => item.row1 + 1)) : 0;
      while ((rows[row] || []).some(([a, b]) => extents.some(([c, d]) => c < b && d > a))) row += 1;
      extents.forEach((extent) => reserve(row, extent));
      band.items.push({ org, row0: row, row1: row });
    }
    // Keep undated placeholders below dated rows while preserving merge/split adjacency.
    if (!spec.braid && lanes.length) {
      // 收展后只保留实际占用的行；跨行合并覆盖的中间行也必须保留。
      const occupied = new Set(band.items.flatMap((item) => d3.range(item.row0, item.row1 + 1)));
      const order = [...occupied].sort((a, b) => {
        // 行按其中最确定的成员归档（见 lifespanTier），档低的在上
        const tierOfRow = (r) => Math.min(...band.items.filter((item) => item.row0 <= r && r <= item.row1).map((item) => lifespanTier(item.org)));
        return tierOfRow(a) - tierOfRow(b) || a - b;
      });
      const positions = new Map(order.map((row, index) => [row, index]));
      for (const item of band.items) {
        item.row0 = positions.get(item.row0);
        item.row1 = positions.get(item.row1);
      }
      rows.length = order.length;
    }
    const rowCount = spec.braid ? 0 : rows.length;
    // 每行的高：有二级机构的行加高到能容下二级字号
    const memberIds = new Set(band.items.map((item) => item.org.id));
    const hasInternalMerge = lanes.length && model.links.some((link) => memberIds.has(link.source) && memberIds.has(link.target) && link.source !== link.target);
    // 只放时间未定成员的行（虚线细条）略加高，名称不被上下虚线穿过
    const inRow = (row) => band.items.filter((item) => item.row0 <= row && row <= item.row1);
    const ctxRow = (row) => FOCUS_IDS && !inRow(row).some((item) => FOCUS_IDS.has(item.org.id));
    const lowerH = (row) => (inRow(row).length && inRow(row).every((item) => isUndatedMember(item.org)) ? ROW + 3 : hasInternalMerge ? 18 : ROW);
    // 聚焦时各行标准行高统一（不分级别），榫卯接头的尖、口在各行一样大，才拼得上
    const naturalH = (row) => (DIRECT_ONLY && FOCUS_IDS && !ctxRow(row) ? ROW2
      : inRow(row).some((item) => levelOf(model, item.org, levels) <= 2) ? ROW2 : lowerH(row));
    // 选中的机构：框内底部加编制行（三部主带加在带底，其余机构加高本行）
    const staffOrg = DIRECT_ONLY && FOCUS_IDS && sideState.staffOpen && sideState.selected != null ? model.orgById.get(sideState.selected) : null;
    const staffItem = staffOrg && band.items.find((item) => item.org.id === staffOrg.id && item.row0 === item.row1);
    // 直属版的主带不画（根机构即左端根块与顶部主带），不在主带里空留根机构的编制行
    const staffInBand = staffItem || (lanes.includes(staffOrg) && !(DIRECT_ONLY && spec.trunk));
    const staffRows = staffOrg && staffInBand ? staffRowsOf(model, staffOrg) : [];
    const staffH = staffHeightOf(staffRows);
    const heightOf = (row, natural) => (FOCUS_IDS ? ALL_ROW_EXTRA : 0) + (ctxRow(row) ? Math.min(CTX_ROW, natural)
      : natural * (FOCUS_IDS ? FOCUS_ZOOM : 1)) + (staffItem && staffItem.row0 === row ? staffH : 0);
    // 榫卯接头要拼得上：每个尖、每个口都是一个标准行高。聚焦时，本行机构分成几处（或由几处合成）就把这一行的框加高到几倍，
    // 这样尖头占满端头整条边，几个尖各占一个标准行高，正好对上对面各机构的凹口
    const jointMult = (row) => {
      if (!DIRECT_ONLY || !FOCUS_IDS || ctxRow(row)) return 1;
      // 只按聚焦相关（不淡化）的机构算：淡化的上下文机构不把整行撑高，它的框按行高截齐
      return Math.max(1, ...inRow(row).filter((item) => FOCUS_IDS.has(item.org.id))
        .flatMap((item) => item.org.intervals.map((span) => jointUnits(model, item.org.id, span))));
    };
    const BOX_GAP = ROW - STRIPE;
    // 每行一个标准框高（不含编制行），各段色带按自己的尖、口数取它的几倍（见画色带处）
    band.jointUnit = d3.range(rowCount).map((row) => heightOf(row, naturalH(row)) - (staffItem && staffItem.row0 === row ? staffH : 0) - BOX_GAP);
    const rowH = d3.range(rowCount).map((row) => {
      const k = jointMult(row);
      const staffPart = staffItem && staffItem.row0 === row ? staffH : 0;
      const base = heightOf(row, naturalH(row)) - staffPart;
      return k > 1 ? k * (base - BOX_GAP) + BOX_GAP + staffPart : base + staffPart;
    });
    // 三级及以下机构与二级机构同排一行时，行高按二级，框高仍按自己的级别，同级的框一样高（贴行顶画）
    // 聚焦时（榫卯接头要拼得上）不再按级别压低框高，各框按本段所需的标准行高（见画色带处）
    const ownRowH = (item, row) => (DIRECT_ONLY && FOCUS_IDS && !ctxRow(row) ? rowH[row]
      : levelOf(model, item.org, levels) <= 2 || naturalH(row) !== ROW2 ? rowH[row]
      : Math.min(rowH[row], heightOf(row, lowerH(row))));
    if (staffItem) { staffItem.staffRows = staffRows; staffItem.staffH = staffH; }
    if (FOCUS_IDS) for (let row = 0; row < rowCount; row += 1) if (!ctxRow(row)) { FOCUS_ROW_COUNT += 1; FOCUS_NAT += naturalH(row) * jointMult(row); }
    // 诸司、库务这类成员直属三司的组：有新设成员的行下方留一行写 ▲ 注记（隶于组内上级、从其带里鼓出的不另注）
    if (!spec.braid && !lanes.length) {
      const memberIds = new Set(band.items.map((item) => item.org.id));
      for (const item of band.items) {
        item.notes = item.org.intervals
          .filter((span, index, spans) => !span.parents.some((id) => memberIds.has(id))
            && !item.org.intervals.some((other) => Math.abs(other.end - span.start) < 0.05))
          .map((span) => foundingNote(item.org, span)).filter(Boolean)
          .filter((note) => !model.links.some((link) => link.target === item.org.id && Math.abs(link.moment - note.moment) < 0.05
            && memberIds.has(link.source)));
        if (spec.existenceOnly) {
          // 概览隐藏演变轮廓，但每次出现仍须标明原因；不能只认 establish。
          item.notes = item.org.intervals.flatMap((span) => {
            if (item.org.intervals.some((other) => other !== span && Math.abs(other.end - span.start) < EPS)) return [];
            // 宋初在场的已由三司根部连线表达，不再标“960 始见”
            if (span.start <= START + EPS) return [];
            const event = item.org.events.find((e) => e.effect !== "deactivate"
              && ["establish", "merge", "restore", "split", "rename", "reorganize"].includes(e.type)
              && Math.abs(e.moment - span.start) < 0.05);
            const labels = { establish: "始置", merge: "合置", restore: "复置", split: "分置", rename: "改名", reorganize: "改置", incorporate: "合置" };
            // 记载类型未写明的，看这一刻连进本机构的分合关系（类型可能由两端存废判定，见 relation_inference.js）
            const incoming = !event && model.links.find((link) => link.target === item.org.id && Math.abs(link.moment - span.start) < 0.05 && labels[link.kind]);
            return [{ moment: span.start, text: event ? labels[event.type] : incoming ? labels[incoming.kind] : "始见", onset: true,
              linkKind: incoming?.kind, linkId: incoming?.id,
              event: event || { time: span.startLabel || "时间未载", event: "此段存在记录的起点，不代表确切始置时间" } }];
          });
        }
        // 撤销：本机构罢废、没有后继（不是并入、改名、改隶）的，终点也下注
        for (const span of item.org.intervals) {
          if (span.exit?.kind !== "撤" || span.end >= CONFIG.endNear) continue;
          // 并入图中别的机构的，由并入的形态表达；并到图外（河渠司由都水监代之）的照注
          if (model.links.some((link) => link.source === item.org.id && Math.abs(link.moment - span.end) < 0.05 && memberIds.has(link.target))) continue;
          if (item.org.intervals.some((other) => Math.abs(other.start - span.end) < 0.05)) continue;
          const note = abolishNote(item.org, span);
          if (!note) continue;
          // 同年设、罢的（行在三司）并成一条
          const same = item.notes.find((other) => other.event === note.event || Math.floor(other.moment + EPS) === Math.floor(note.moment + EPS));
          if (same) { if (!same.text.includes(note.text)) same.text = `${same.text}，${note.text}`; }
          else item.notes.push(note);
        }
        if (SHOW_STAFF) item.notes.push(...staffNotes(model, item.org));   // 不画编制的版本，编制注记也不写
      }
      // 自己带下还鼓出下级的（左藏库、东西八作司），注记写到整个家族的最下一行下方，不压在鼓出部分里
      for (const item of band.items) {
        const family = new Set([item.org.id]);
        for (let changed = true; changed;) {
          changed = false;
          for (const other of band.items) {
            if (!family.has(other.org.id) && other.org.intervals.some((span) => span.parents.some((id) => family.has(id)))) { family.add(other.org.id); changed = true; }
          }
        }
        item.noteRow = Math.max(...band.items.filter((other) => family.has(other.org.id)).map((other) => other.row1));
      }
    }
    // 注记行只加在行下方的间距里，不算进该行色带的高度
    // 直属版行距一律：每行下都留注记位，有无注记行距相同
    const normalGap = (row) => (spec.virtualNodeId && DIRECT_ONLY ? NOTE_ROW
      : band.items.some((item) => (item.noteRow ?? item.row0) === row && item.notes?.length) ? NOTE_ROW : 0);
    const noteGap = rowH.map((_, row) => ctxRow(row) ? CTX_GAP : normalGap(row));
    // 聚焦时：直属机构组里与焦点无关的行（三行以上时）并成一条“其余 N 个机构”灰带：这些行高度归零，
    // 灰带占在最后一个这样的行之后；点灰带恢复成逐行的细条
    band.ctxSummaries = [];
    if (ctxHost && !spec.braid && !lanes.length && rowCount && !CTX_SUMMARY_AT) {
      const rowsCtx = d3.range(rowCount).filter(ctxRow);
      const orgs = [...new Set([...pendingCtx, ...rowsCtx.flatMap((r) => inRow(r).map((item) => item.org))])];
      if (orgs.length >= 3) {
        for (const r of rowsCtx) { rowH[r] = 0; noteGap[r] = 0; }
        const anchor = rowsCtx.at(-1) ?? rowCount - 1;
        // 带内编码：每个机构压成一根存续细线（长度即有记载的起止，不写名字），按起止排成几行，互不重叠
        const labels = orgs.map((org) => ({ org,
          x0: x(Math.min(...org.intervals.map((span) => span.start))), x1: x(Math.max(...org.intervals.map((span) => span.end))) }))
          .sort((a, b) => a.x0 - b.x0 || a.x1 - b.x1);
        const laneEnds = [];
        for (const label of labels) {
          let lane = laneEnds.findIndex((end) => end <= label.x0);
          if (lane < 0) { lane = laneEnds.length; laneEnds.push(0); }
          label.lane = lane;
          laneEnds[lane] = label.x1 + 4;
        }
        CTX_LANE_COUNT = laneEnds.length;
        const height = CTX_SUMMARY_HEAD + laneEnds.length * CTX_SUMMARY_LANE + 6;
        noteGap[anchor] += height;
        for (const org of orgs) CTX_COLLAPSED.add(org.id);
        // 灰带画在该行（高度已归零）之后；没有上下文行时接在组的最后一行之后
        const summary = { row0: anchor, after: rowsCtx.length ? 0 : rowH[anchor], orgs, labels, height };
        band.ctxSummaries.push(summary);
        CTX_SUMMARY_AT = { band, summary };
      }
    }
    // 记下各上下文行的原高与原注记间距，drawNow 据此直接算出铺满屏幕的行高，不必反复重排
    if (FOCUS_IDS) for (let row = 0; row < rowCount; row += 1) if (ctxRow(row) && rowH[row] > 0) CTX_ROWS.push(naturalH(row));
    band.rowH = rowH;
    band.rowOff = d3.cumsum([0, ...rowH.map((h, row) => h + noteGap[row])]);
    // 直属版不画三司主带（三司即左端根块，时期见顶部表头），只留上下两组之间的一道间隔
    // 焦点主带（如选中盐铁）：标题行与带名同随焦点放大
    const laneFocus = Boolean(FOCUS_IDS && !spec.trunk && spec.lanes && lanes.some((org) => FOCUS_IDS.has(org.id)));
    band.focusZoom = laneFocus ? FOCUS_ZOOM : 1;
    if (laneFocus) FOCUS_NAT += 19;
    band.titleH = spec.braid ? 0 : spec.trunk ? (DIRECT_ONLY ? 6 : 28) : spec.lanes ? 19 * band.focusZoom : 6;
    band.staffLanes = !SHOW_STAFF || spec.trunk || !lanes.length ? null : buildStaffLanes(model, lanes);
    band.stripH = spec.trunk ? (SHOW_STAFF ? d3.sum(stripLanes, (lane) => lane.rows * 10.5) + 4 : 0)
      : band.staffLanes?.length ? d3.sum(band.staffLanes, (lane) => lane.rows) * STAFF_ROW + 3 : 0;
    band.y = y;
    // 分支版：支带与上级色带之间留一道缝，支带从缝上弯出
    const branchGap = rowCount && spec.lanes ? 2 : 0;
    band.rowsTop = y + band.titleH + band.stripH + branchGap;
    band.strand = spec.strand || STRAND;
    for (const item of band.items) item.level = levelOf(model, item.org, levels);
    band.unit = spec.unit || 1;
    band.h = spec.braid ? spec.braid * band.strand + (spec.braid / band.unit - 1) * STRAND_GAP
      : band.titleH + band.stripH + branchGap + (band.rowOff[rowCount] || 0) + (rowCount ? 3 : 0);
    if (!staffItem && staffRows.length) {
      band.staffRows = staffRows;
      band.staffOff = band.h + 2;   // 相对带顶（带的纵向位置之后还会因聚焦重排而移动）
      band.h += staffH;
    }
    band.noteTop = y + band.h + 1;
    // 虚拟分组的注记已占各机构行下空间，不再额外空出一整行组下注记。
    band.fullH = band.h + (band.virtualNodeId ? 3 : NOTE_H + 1);
    // 直属图的根已画成左侧根块。无可见编制或成员时，隐藏主带不应占一整行。
    band.emptyTrunk = DIRECT_ONLY && spec.trunk && !band.items.length && !band.staffRows?.length && !band.stripH;
    if (band.emptyTrunk) {
      band.titleH = 0;
      band.h = 0;
      band.fullH = 0;
      band.rowsTop = band.y;
    }
    band.stripLanes = spec.trunk && SHOW_STAFF ? stripLanes : null;
    for (const item of band.items) {
      item.band = band;
      if (spec.braid) {
        item.y = band.y + item.row0 * band.strand;
        item.h = (item.row1 - item.row0 + 1) * band.strand;
      } else {
        item.y = band.rowsTop + band.rowOff[item.row0] + 0.8;
        item.h = band.rowOff[item.row1] + ownRowH(item, item.row1) - band.rowOff[item.row0] - (ROW - STRIPE);
        item.stripe = ownRowH(item, item.row0) - (ROW - STRIPE);
      }
      itemByOrg.set(item.org.id, item);
    }
    const memberOrgs = band.items.map((item) => item.org);
    band.spans = unionIntervals((lanes.length ? lanes : memberOrgs).flatMap((org) => org.intervals));
    bands.push(band);
    y = band.y + band.fullH + (band.emptyTrunk ? 0 : SEAM);
  }
  // Position the parent among its branches, choosing the nearest whole-family
  // boundary to the vertical midpoint. Keep each family's internal braid intact.
  // `bands[0]` remains the trunk for the existing rendering/interaction contract.
  {
    const trunk = bands[0];
    const families = bands.slice(1);
    let nextY = contentTop;
    for (const band of [trunk, ...families]) {
      const delta = nextY - band.y;
      band.y += delta;
      band.rowsTop += delta;
      band.noteTop += delta;
      for (const item of band.items) item.y += delta;
      nextY += band.fullH + (band.emptyTrunk ? 0 : SEAM);
    }
    y = nextY;
  }
  const laneBand = new Map(bands.flatMap((band) => band.lanes.map((org) => [org.id, band])));
  return { bands, itemByOrg, laneBand, bottom: y };
}

// 编制细带上的员额：逐段合计在任各官的员额（权、权发遣等无定员的不计），员额变了另起一段
function quotaRuns(segment) {
  const numeric = segment.parts.filter((part) => /^\d+$/.test(String(part.quota)));
  if (!numeric.length) return [];
  const cuts = [...new Set([segment.start, ...segment.parts.flatMap((part) => [part.start, part.end])])]
    .filter((moment) => moment >= segment.start - EPS && moment < segment.end - EPS).sort((a, b) => a - b);
  const runs = [];
  for (const moment of cuts) {
    const covering = numeric.filter((part) => part.start <= moment + EPS && moment < part.end - EPS);
    const quota = covering.length ? d3.sum(covering, (part) => Number(part.quota)) : null;
    if (runs.length && runs.at(-1).quota === quota) continue;
    runs.push({ start: moment, quota });
  }
  return runs;
}

// 细带名称与员额：首段写“名称 N员”，员额变化处再写“N员”
function drawStaffLabels(layer, segment, x, y, size, clipEnd) {
  const runs = quotaRuns(segment);
  const x0 = x(segment.start);
  const x1 = clipEnd;
  // 首段员额：细带起点的员额；起点无定员而紧接着就有的（如权副使在前、副使稍后），也写在名称后
  const firstKnown = runs.find((run) => run.quota != null);
  const first = firstKnown && x(firstKnown.start) < x0 + textWidth(`${segment.name} 00员`, size) + 10 ? firstKnown : null;
  const head = first?.quota != null ? `${segment.name} ${first.quota}员` : segment.name;
  const headEnd = x0 + 3 + textWidth(head, size);
  if (x1 - x0 > textWidth(head, size) + 6) {
    layer.append("text").attr("class", "band-label").attr("x", x0 + 3).attr("y", y).attr("font-size", size).text(head);
  } else if (x1 - x0 > textWidth(segment.name, size) + 6) {
    layer.append("text").attr("class", "band-label").attr("x", x0 + 3).attr("y", y).attr("font-size", size).text(segment.name);
  }
  let lastEnd = headEnd;
  runs.forEach((run, index) => {
    if (run === first || run.start < (first?.start ?? -Infinity)) return;
    if (run.quota == null) return;
    const px = x(run.start);
    const text = `${run.quota}员`;
    const next = runs[index + 1] ? x(runs[index + 1].start) : x1;
    if (px < lastEnd + 4 || next - px < textWidth(text, size) + 6) return;
    layer.append("line").attr("x1", px).attr("x2", px).attr("y1", y - size * 0.9).attr("y2", y + size * 0.25)
      .attr("stroke", "#fff").attr("stroke-opacity", 0.8).attr("stroke-width", 0.8);
    layer.append("text").attr("class", "band-label").attr("x", px + 3).attr("y", y).attr("font-size", size).text(text);
    lastEnd = px + 3 + textWidth(text, size);
  });
}

// 各机构自身的编制：按长官、副贰、属官分行，同名（含权、权发遣）并为一条细带
function staffRole(name) {
  if (/副使|^同/.test(name)) return "副贰";
  if (/使$|^都?提举|^判/.test(name)) return "长官";
  return "属官";
}

function buildStaffLanes(model, orgs) {
  const groups = new Map();
  for (const org of orgs) {
    for (const item of model.staffByOrg.get(org.id) || []) {
      // 权、权发遣与正官并为一条；名称去掉本机构名（“、”不计），剩不下两字的保留全称
      const full = item.title.replace(/^(权发遣|权)/, "").replace(/公事$/, "").replace(/、/g, "");
      const short = full.replace(org.title.replace(/、/g, ""), "").replace(STAFF_PREFIX, "");
      // 如“权发遣三司户部公事”：去掉权发遣后只剩机构名，实为代行本部长官
      const acting = !short && /^权发遣/.test(item.title) && staffRole(full) === "属官";
      const name = acting ? item.title.replace(/公事$/, "").replace(STAFF_PREFIX, "") : short.length < 2 ? full : short;
      const role = acting ? "长官" : staffRole(full);
      const key = `${role}|${name}`;
      if (!groups.has(key)) groups.set(key, { role, name, intervals: [] });
      for (const interval of item.intervals) groups.get(key).intervals.push({ ...interval, orgTitle: org.title, officialTitle: item.title });
    }
  }
  const lanes = [];
  for (const role of ["长官", "副贰", "属官"]) {
    const segments = [...groups.values()].filter((group) => group.role === role)
      .flatMap((group) => unionIntervals(group.intervals).map((merged) => ({ ...merged, name: group.name, strip: `${orgs[0].title}·${role}` })));
    if (!segments.length) continue;
    const rows = [];
    for (const segment of segments.sort((a, b) => a.start - b.start || b.end - a.end)) {
      let index = rows.findIndex((row) => row.every((other) => segment.start >= other.end - EPS || segment.end <= other.start + EPS));
      if (index < 0) { rows.push([]); index = rows.length - 1; }
      rows[index].push(segment);
      segment.row = index;
    }
    lanes.push({ label: role, rows: rows.length, segments });
  }
  return lanes;
}

// ── 编制层（直属版）：选中机构时在框内底部展开，每个职位一行（权、权发遣并入正官），员额相同的连成一段；官在上、吏在下。
// 全图只在员额变化处标 ◆（见 render 内“编制”）
const STAFF_LINE = 14;
const STAFF_ROLE_ORDER = { 长官: 0, 副贰: 1, 属官: 2 };
// 榫卯接头的尺寸（以标准行高为单位）：某机构某一段的框高 H =
//   max(1, 分出的处数, 并入它的各来源尖头大小之和)；来源的每个尖 = 来源框高 / 来源分出的处数。
// 凹口的大小直接取对面尖头的大小，按来源上下顺序叠放，于是尖与口一一拼得上。
const jointMemo = new WeakMap();
function jointLinks(model, orgId, moment, side) {
  return model.links.filter((link) => link.source !== link.target && Math.abs(link.moment - moment) < 0.05
    && (side === "out" ? link.source === orgId : link.target === orgId));
}
function jointUnits(model, orgId, interval, visiting = new Set()) {
  if (!jointMemo.has(model)) jointMemo.set(model, new Map());
  const memo = jointMemo.get(model);
  const key = `${orgId}:${interval.start.toFixed(3)}`;
  if (memo.has(key)) return memo.get(key);
  if (visiting.has(key)) return 1;
  visiting.add(key);
  const outN = new Set(jointLinks(model, orgId, interval.end, "out").map((link) => link.target)).size;
  const inSizes = jointInSizes(model, orgId, interval, visiting).map((item) => item.size);
  const units = Math.max(1, outN, d3.sum(inSizes));
  memo.set(key, units);
  return units;
}
// 并入本段的各来源及其尖头大小（单位：标准行高）
function jointInSizes(model, orgId, interval, visiting = new Set()) {
  const sources = [...new Set(jointLinks(model, orgId, interval.start, "in").map((link) => link.source))];
  return sources.map((source) => {
    const org = model.orgById.get(source);
    const span = org?.intervals.find((item) => Math.abs(item.end - interval.start) < 0.05);
    if (!span) return { source, size: 1 };
    const n = Math.max(1, new Set(jointLinks(model, source, span.end, "out").map((link) => link.target)).size);
    return { source, size: jointUnits(model, source, span, visiting) / n };
  });
}
function staffRowsOf(model, org) {
  return buildStaffRows(model.staffByOrg.get(org.id) || [], {
    orgTitle: org.title, staffPrefix: STAFF_PREFIX, staffRole, roleOrder: STAFF_ROLE_ORDER,
    orgIntervals: (org.intervals || []).filter((span) => !span.displayOnly),
  });
}

const staffHeightOf = (rows) => (rows.length ? rows.length * STAFF_LINE + 10 : 0);

function buildStrips(model) {
  const lanes = [];
  for (const strip of STRIPS) {
    const segments = [];
    for (const group of strip.groups) {
      if (!group.members.every(([orgTitle]) => TRUNK_ONLY.has(orgTitle))) continue;
      const intervals = [];
      for (const [orgTitle, officialTitle] of group.members) {
        const org = model.orgByTitle.get(orgTitle);
        const item = (model.staffByOrg.get(org?.id) || []).find((staff) => staff.title === officialTitle);
        for (const interval of item?.intervals || []) intervals.push({ ...interval, orgTitle, officialTitle });
      }
      for (const merged of unionIntervals(intervals)) segments.push({ ...merged, name: group.name, strip: strip.label });
    }
    const rows = [];
    for (const segment of segments.sort((a, b) => a.start - b.start)) {
      let index = rows.findIndex((row) => row.every((other) => segment.start >= other.end - EPS || segment.end <= other.start + EPS));
      if (index < 0) { rows.push([]); index = rows.length - 1; }
      rows[index].push(segment);
      segment.row = index;
    }
    lanes.push({ label: strip.label, rows: rows.length, segments });
  }
  return lanes;
}

// ── 绘制
// 直属版的收展状态：默认只画三司、三部与三司直属机构；下级、时间未载的收起，点“＋N”展开
const directState = { expanded: new Set(), collapsed: new Set(), autoExpanded: new Set(), showUndated: false, hidden: new Map(), undatedHidden: [], ctxExpanded: false };
let ORIGINAL_BANDS = null;
let lastData = null;
// 直属版两种放大（对应触控板两种手势）：
//   双指上下滑（普通滚轮）——时段缩放，TimeScape 式：只看 viewRange 这段，按比例重排，时间轴随之变细；
//   双指捏合（浏览器里是带 Ctrl 的滚轮）——局部放大：图层整体几何放大（见 zoom），字随之变大，可按住拖动
let viewRange = [START, END];
const MIN_VIEW_SPAN = 3;
let historyDrag = null;
// 局部放大：图层整体以 (tx, ty) 平移、k 倍放大；底部时间轴不随之缩放，按可见年份重排
const zoom = { k: 1, tx: 0, ty: 0 };
let zoomCtx = null;
// 左栏：搜索命中、点选的机构；render 记下 model 与上级关系供左栏用
// staffOpen：选中机构时是否在框内展开编制行，默认不展开（左栏“编制”按钮切换）
const sideState = { query: "", matches: new Set(), selected: null, expandAll: false, staffOpen: false };
sideState.focusIds = new Set();
let lastViewStateSignature = null;
function currentDirectViewState() {
  return {
    expanded: [...directState.expanded].sort((a, b) => a - b),
    collapsed: [...directState.collapsed].sort((a, b) => a - b),
    showUndated: directState.showUndated,
    expandAll: sideState.expandAll,
    focusIds: [...sideState.focusIds],
    focusedId: sideState.selected,
  };
}
let viewStateNotifyTimer = 0;
function notifyDirectViewState(initial = false) {
  clearTimeout(viewStateNotifyTimer);
  viewStateNotifyTimer = 0;
  if (!EMBED || !lastModel) return;
  const rootId = lastModel.orgByTitle.get(CONFIG.root[0])?.id;
  if (!Number.isSafeInteger(rootId)) return;
  // Updating the host focus set rebuilds details and starts detail hydration.
  // Let the chart transition finish first; rapid clicks publish only the latest
  // full focus set. Read state at delivery time, never replay a stale selection.
  const wait = initial ? 0 : flipUntil - performance.now();
  if (wait > 0) {
    viewStateNotifyTimer = setTimeout(() => notifyDirectViewState(initial), wait);
    return;
  }
  const state = currentDirectViewState();
  const signature = JSON.stringify(state);
  if (!initial && signature === lastViewStateSignature) return;
  lastViewStateSignature = signature;
  window.parent.postMessage({ type: 'sansi:view-state', rootId, state, initial }, window.location.origin);
}
function restoreDirectViewState(event) {
  if (!EMBED || event.source !== window.parent || event.origin !== window.location.origin
    || event.data?.type !== 'sansi:restore-view-state'
    || Number(event.data.rootId) !== lastModel?.orgByTitle.get(CONFIG.root[0])?.id) return;
  const state = event.data.state;
  if (!state || typeof state !== 'object') return;
  clearTimeout(viewStateNotifyTimer);
  viewStateNotifyTimer = 0;
  const ids = values => new Set((Array.isArray(values) ? values : [])
    .filter(id => Number.isSafeInteger(id) && lastModel.orgById.has(id)));
  directState.collapsed = ids(state.collapsed);
  directState.expanded = ids(state.expanded);
  for (const id of directState.collapsed) directState.expanded.delete(id);
  directState.showUndated = state.showUndated === true;
  sideState.expandAll = state.expandAll === true;
  if (Array.isArray(state.focusIds)) {
    sideState.focusIds = ids(state.focusIds);
    sideState.selected = sideState.focusIds.has(state.focusedId) ? state.focusedId : [...sideState.focusIds].at(-1) ?? null;
  }
  lastViewStateSignature = JSON.stringify(currentDirectViewState());
  const button = document.getElementById('side-expand');
  if (button) {
    button.classList.toggle('is-on', sideState.expandAll);
    button.textContent = sideState.expandAll ? '收起' : '展开';
  }
  animateNext = true;
  if (lastData) draw(lastData);
}
// 直属版的常驻聚焦：点选某机构后保持它聚焦，悬停别的机构只是临时看，移开即回到选中的；render 时赋值
let restSelection = () => {};
let lastModel = null;
// 展开、收起下级时的过渡：记下上一次各行的位置，重排后各行从旧位置平滑移到新位置（见 flipFrom）
let renderInfo = null;
let animateNext = false;
let ignoreBlankClickUntil = 0;   // 按下即生效的控件（编制菱形）重绘后，随后落在空白处的点击不算“点空白取消选中”
let directParentOf = null;
let reorderTimer = 0;
let disposeHoverIntent = () => {};
// ── 聚焦的横向鱼眼：焦点机构各段（相接的连成一段）按“名字两行写得下”所需的宽度拉宽，
// 其余时段等比压窄（至多压到原来的 WARP_FLOOR）；返回分段线性的年份 → 横向比例（0—1），null 为不变形
// 下级与上级起止重合的一端内缩的宽度（见 render 内“层级靠嵌套表达”）；拉宽、排字都要扣掉两端的内缩
const NEST_PAD = DIRECT_ONLY ? 7 : 0;
const WARP_FLOOR = 0.25;
const WARP_FLOOR_MIN = 0.1;
const PHASE_MIN = 48;
const WARP_MAX = 60;
let CURRENT_WARP = null;
let lastWarpKey = "null";
// 时间轴起点跟随当前画出的机构（展开、收起随之伸缩）；嵌入时把它告诉原项目，底部时间线同步
let SHOWN_START = null;
let lastCaseMessage = null;
let lastSentStart = null;
function buildFocusWarp(model, ids, range, available) {
  const [r0, r1] = range;
  const d0 = available / (r1 - r0);
  const runs = [];
  for (const id of ids) {
    const org = model.orgById.get(id);
    if (!org) continue;
    for (const span of org.intervals) {
      const last = runs.at(-1);
      if (last && last.org === org && Math.abs(last.b - span.start) < 0.05) last.b = span.end;
      else runs.push({ org, a: span.start, b: span.end });
    }
  }
  const needs = [];
  // 每一格（分格画的各段）至少能用最小字号分两行写下名字
  for (const id of ids) {
    const org = model.orgById.get(id);
    if (!org) continue;
    const parts = splitTwo(org.title);
    // 按一行写下算（行矮时写不了两行）；框内左缩进（起头有演变箭头指入时让到 24）、右内缩 NEST_PAD 再留 4
    const need = textWidth(org.title, focusFont()) + 30 + NEST_PAD;
    for (const span of org.intervals) {
      // 首尾相接的后续各格不写名字（悬停显示），不为它们拉宽；整段的宽度由下面按“连成一段”另算
      if (org.intervals.some((other) => Math.abs(other.end - span.start) < 0.05)) continue;
      const a = Math.max(r0, span.start), b = Math.min(r1, span.end);
      // 原宽够写的也记下：别处拉宽时其余时段要压窄，这些段不能被压到写不下
      if (b - a > 1e-6) needs.push({ a, b, density: Math.min(d0 * WARP_MAX, need / (b - a)) });
    }
  }
  for (const run of runs) {
    const a = Math.max(r0, run.a), b = Math.min(r1, run.b);
    if (b - a < 1e-6) continue;
    const need = textWidth(run.org.title, focusFont()) + 30 + NEST_PAD;
    if ((b - a) * d0 < need) needs.push({ a, b, density: Math.min(d0 * WARP_MAX, need / (b - a)) });
  }
  // 带榫卯接头（尖头、凹口）的段至少留 JOINT_MIN 宽，接头形状画得完整；只为画完形状，不为写名字（名字放不下照旧写在框外）
  const JOINT_MIN = 24;
  const linked = (orgId, moment, side) => model.links.some((link) => link.source !== link.target && Math.abs(link.moment - moment) < 0.05
    && (side === "out" ? link.source === orgId : link.target === orgId));
  for (const id of ids) {
    const org = model.orgById.get(id);
    if (!org) continue;
    for (const span of org.intervals) {
      if (!linked(id, span.end, "out") && !linked(id, span.start, "in")) continue;
      const a = Math.max(r0, span.start), b = Math.min(r1, span.end);
      if (b - a > 1e-6 && (b - a) * d0 < JOINT_MIN) needs.push({ a, b, density: JOINT_MIN / (b - a) });
    }
  }
  // 各分期（如总计司、复置三司使，都只一年上下）至少留出 PHASE_MIN 宽（表头竖写一列加些余地），不被挤成一条缝；
  // 不为横写分期名去抢宽度（总计司期间三部不在，拉得太宽中间只是空白）
  const phaseNeeds = PHASES.flatMap((phase) => {
    const a = Math.max(r0, phase.from), b = Math.min(r1, phase.to);
    return b - a > 1e-6 ? [{ a, b, density: Math.min(d0 * WARP_MAX * 4, PHASE_MIN / (b - a)) }] : [];
  });
  return distribute([...needs, ...phaseNeeds], range, available, d0).warp;
}
function distribute(needs, [r0, r1], available, d0) {
  if (!needs.some((n) => n.density > d0 + 1e-9)) return { warp: null, fits: true };
  const cuts = [...new Set([r0, r1, ...needs.flatMap((n) => [n.a, n.b])].map((t) => +t.toFixed(6)))].sort((p, q) => p - q);
  const pieces = cuts.slice(0, -1).map((t, i) => ({ a: t, b: cuts[i + 1], need: 0 }));
  for (const piece of pieces) {
    for (const n of needs) if (n.a <= piece.a + 1e-5 && n.b >= piece.b - 1e-5) piece.need = Math.max(piece.need, n.density);
  }
  const len = (piece) => piece.b - piece.a;
  // 注水式分配：各段保底为写得下名字的密度，其余宽度按同一水位 λ 补齐（密度取 max(保底, λ)）；
  // 水位不低于 WARP_FLOOR × 原密度，到了下限仍放不下就整体同比收窄
  const widthAt = (level) => d3.sum(pieces, (p) => Math.max(p.need, level) * len(p));
  // 其余时段先只压到 WARP_FLOOR；放不下再逐步放宽到 WARP_FLOOR_MIN，仍不够才整体同比收窄
  let floor = d0 * WARP_FLOOR;
  while (widthAt(floor) > available && floor > d0 * WARP_FLOOR_MIN + 1e-9) floor = Math.max(d0 * WARP_FLOOR_MIN, floor - d0 * 0.02);
  let level = floor;
  const fits = widthAt(floor) <= available;
  if (fits) {
    let lo = floor, hi = d0 * WARP_MAX;
    for (let i = 0; i < 50; i += 1) { const mid = (lo + hi) / 2; if (widthAt(mid) > available) hi = mid; else lo = mid; }
    level = lo;
  }
  for (const p of pieces) p.density = Math.max(p.need, level);
  const total = d3.sum(pieces, (p) => p.density * len(p));
  const years = [r0];
  const fr = [0];
  let acc = 0;
  for (const p of pieces) { acc += p.density * len(p); years.push(p.b); fr.push(acc / total); }
  return { warp: { years, fr }, fits };
}
const warpAt = (warp, m) => {
  const { years, fr } = warp;
  if (m <= years[0]) return fr[0] + (m - years[0]) * (fr[1] - fr[0]) / (years[1] - years[0]);
  for (let i = 1; i < years.length; i += 1) if (m <= years[i]) return fr[i - 1] + (m - years[i - 1]) * (fr[i] - fr[i - 1]) / (years[i] - years[i - 1]);
  const n = years.length - 1;
  return fr[n] + (m - years[n]) * (fr[n] - fr[n - 1]) / (years[n] - years[n - 1]);
};
const warpInvert = (warp, f) => {
  const { years, fr } = warp;
  for (let i = 1; i < fr.length; i += 1) if (f <= fr[i]) return years[i - 1] + (f - fr[i - 1]) * (years[i] - years[i - 1]) / ((fr[i] - fr[i - 1]) || 1);
  return years.at(-1);
};

function render(raw, widthOverride = null, { measureOnly = false, preparedContext = null, viewportHeight = 0 } = {}) {
  const model = preparedContext?.model || prepareBase(raw);
  let focusKeep = null;
  let shownStart = START;
  const undatedList = [];
  // 根机构及其有证据的后继（改名等）：不和下级一样排成行，统一画在图顶的根机构主带里
  let rootHistoryOrgs = [];
  // 所有成员保留在所属虚拟节点内，后设与时间未载者也不另拆分组。
  // 是否从根部连出仍由各机构的宋初存续证据决定。
  // 直属机构版按层级视图的真实虚拟节点重新排布，只保留直属机构的存续条带。
  if (DIRECT_ONLY) {
    if (!ORIGINAL_BANDS) ORIGINAL_BANDS = BANDS.map((spec) => ({ ...spec }));
    else BANDS.splice(0, BANDS.length, ...ORIGINAL_BANDS.map((spec) => ({ ...spec })));
    const historyIds = new Set((model.rootHistoryIds || []).map(String));
    const primarySpecs = BANDS.filter((spec) => spec.trunk);
    // 已有可见主带的实体不再作为“本机构沿革”成员重复绘制；隐藏的根主带不算。
    const displayedPrimaryIds = new Set(primarySpecs.filter(spec => !spec.trunk)
      .flatMap(spec => (spec.lanes || []).map(title => model.orgByTitle.get(title)?.id)).filter(id => id != null));
    const historyOrgs = model.orgs.filter(org => !displayedPrimaryIds.has(org.id)
      && (historyIds.has(String(org.id)) || TRUNK_TITLES.has(org.title)));
    // 主带只放根机构的各个名称，以及与它们不同时并存的后继；与根机构同期并存的（如总计司下的左、右计司）仍作普通行
    const spansOf = (org) => org.intervals.filter((span) => !span.displayOnly);
    const rootNamed = historyOrgs.filter((org) => TRUNK_TITLES.has(org.title));
    rootHistoryOrgs = historyOrgs.filter((org) => TRUNK_TITLES.has(org.title) || !rootNamed.some((named) =>
      spansOf(named).some((a) => spansOf(org).some((b) => a.start < b.end - EPS && b.start < a.end - EPS))));
    const rootBandIds = new Set(rootHistoryOrgs.map((org) => String(org.id)));
    const primaryTitles = new Set(primarySpecs.flatMap((spec) => spec.lanes));
    // 下级机构也画：每个机构挂在存续最久的上级下；上溯到三部的放回该部带内（与完整版同），
    // 上溯到三司直属机构的随其归组、排在其下
    const parentOf = preparedContext?.parentOf || createDisplayParentResolver(model.orgs);
    lastModel = model;
    directParentOf = parentOf;
    const deptOf = (org) => {
      const seen = new Set();
      for (let node = parentOf(org); node && !seen.has(node.id); node = parentOf(node)) {
        seen.add(node.id);
        if (TRUNK_TITLES.has(node.title)) return null;
        if (PRIMARY_KEYS.includes(node.title)) return node.title;
      }
      return null;
    };
    const fixedTitles = new Set(primarySpecs.flatMap((spec) => (spec.items || []).map(([title]) => title)));
    const allOthers = raw.orgs.map((org) => model.orgById.get(org.id)).filter((org) => org && !primaryTitles.has(org.title) && !rootBandIds.has(String(org.id)));
    // 收展：三部下属看该部是否展开；其余下级看直接上级是否展开（且上级本身画出）；
    // 网址 ?expand=户部,盐铁 打开时先展开这些机构（便于截图核对），只在首次绘制时用
    if (!directState.urlExpandDone) {
      directState.urlExpandDone = true;
      for (const title of (new URLSearchParams(location.search).get("expand") || "").split(/[,，]/).filter(Boolean)) {
        const org = model.orgByTitle.get(title.trim());
        if (org) directState.expanded.add(org.id);
      }
    }
    // 时间未载的机构（不论哪一层，含展开后的下级）一律看“时间未载”摘要是否展开；
    // reachable：不管时间未载与否，按收展状态它是否该出现（上级已展开且上级本身画出）
    const reachMemo = new Map();
    // 点选聚焦三部（盐铁、度支、户部）时临时视作展开：部带里的下级成为焦点行放大显示（只在聚焦期间，不改用户的收展状态）；
    // 其他机构选中不自动展开下级，照旧由“＋N”收展
    directState.autoExpanded = new Set(sideState.focusIds.size === 1 && primaryTitles.has(model.orgById.get(sideState.selected)?.title) ? [sideState.selected] : []);
    const openNow = id => isDirectExpanded(directState, id);
    const reachable = (org, seen = new Set()) => {
      if (reachMemo.has(org.id)) return reachMemo.get(org.id);
      let result;
      const parent = parentOf(org);
      if (!parent || TRUNK_TITLES.has(parent.title) || seen.has(org.id)) result = true;
      else if (primaryTitles.has(parent.title)) result = openNow(parent.id);
      else { seen.add(org.id); result = openNow(parent.id) && isVisible(parent, seen); }
      reachMemo.set(org.id, result);
      return result;
    };
    // 有可定位记载就按现有存在、隶属不确定性绘制；始设和罢废未载不构成折叠理由。
    // 只有自身记载无法定年的机构收进“时间未载”摘要。
    const foldable = isUndatedMember;
    const isVisible = (org, seen = new Set()) => reachable(org, seen) && (!foldable(org) || directState.showUndated);
    const visibleAll = allOthers.filter((org) => isVisible(org));
    const visibleIds = new Set([...visibleAll.map((org) => org.id),
      ...primarySpecs.flatMap((spec) => spec.lanes || []).map((title) => model.orgByTitle.get(title)?.id).filter((id) => id != null)]);
    // 关系端点及定位所需上级临时加入画面，不改用户原有的展开状态。
    // 根机构（顶部主带）是全图的上级：选中它若也按聚焦排版，全部下级都成焦点行、整图缩小。
    // 选中根机构只高亮主带、看详情，不参与聚焦排版
    const rootIds = new Set(rootHistoryOrgs.map((org) => org.id));
    const focusSelected = rootIds.has(sideState.selected) ? null : sideState.selected;
    const focusSeeds = [...sideState.focusIds].filter((id) => !rootIds.has(id));
    const focus = buildDirectFocus({ orgs: model.orgs, links: model.links, selectedId: focusSelected, selectedIds: focusSeeds,
      parentOf, visibleIds });
    focusKeep = focus?.ids ?? null;
    if (focusKeep) {
      const reachableInFocus = (org, seen = new Set()) => {
        if (focusKeep.has(org.id)) return true;
        if (seen.has(org.id) || (foldable(org) && !directState.showUndated)) return false;
        seen.add(org.id);
        const parent = parentOf(org);
        return Boolean(parent && openNow(parent.id) && reachableInFocus(parent, seen));
      };
      const expandedFocus = buildDirectFocus({ orgs: model.orgs, links: model.links, selectedId: focusSelected, selectedIds: focusSeeds,
        parentOf, visibleIds: new Set(model.orgs.filter((org) => reachableInFocus(org)).map((org) => org.id)) });
      focusKeep = expandedFocus.ids;
    }
    // 选中根机构：焦点只有顶部主带本身（主带放大、其余各行作上下文行），不把全部下级都当焦点
    if (!focusKeep && rootIds.has(sideState.selected)) focusKeep = new Set([sideState.selected]);
    // 聚焦只改变强调程度，原来可见的机构始终保留；额外补出关联端点。
    // 聚焦时，某上级下与焦点无关的下级（如聚焦三司盐铁勾院时它的同级盐铁凭由司）不画：
    // 只留焦点、与焦点有分合关系的机构及其上级；直属三司的无关机构仍收进“其余 N 个机构”
    const internal = (org) => { const parent = parentOf(org); return Boolean(parent && !TRUNK_TITLES.has(parent.title)); };
    const shownNow = (org) => (focusKeep ? focusKeep.has(org.id) || (isVisible(org) && !internal(org)) : isVisible(org));
    const others = focusKeep ? allOthers.filter(shownNow) : visibleAll;
    // “＋N”只数按收展收起的下级；时间未载的不算在内（由“时间未载”摘要统一收放）
    directState.hidden = new Map();
    for (const org of allOthers) {
      if (shownNow(org) || foldable(org)) continue;
      const parent = parentOf(org);
      if (parent && !TRUNK_TITLES.has(parent.title)) directState.hidden.set(parent.id, (directState.hidden.get(parent.id) || 0) + 1);
    }
    const relevantUndated = allOthers.filter(foldable);
    directState.undatedHidden = relevantUndated.filter((org) => reachable(org) && !shownNow(org));
    directState.undatedShown = directState.showUndated && relevantUndated.some(shownNow);
    const primary = primarySpecs.map((spec) => ({
      ...spec,
      items: [
        // 三司带内的左、右计司由总计司段另写，直属版向来不放（放了会在三司带下重影）
        ...(spec.trunk ? [] : (spec.items || []).filter(([title]) => { const org = model.orgByTitle.get(title); return org && deptOf(org) === spec.key && shownNow(org); })),
        ...(spec.trunk ? [] : others.filter((org) => !fixedTitles.has(org.title) && deptOf(org) === spec.key).map((org) => [org.title])),
      ],
    }));
    const inPrimary = new Set(primary.flatMap((spec) => spec.items.map(([title]) => title)));
    const orgs = others.filter((org) => !inPrimary.has(org.title));
    const virtualGroups = buildDirectGroups(orgs, model.orgByTitle.get(CONFIG.root[0]).id, {
      isInitial: (org) => songStartAttested(org) && org.intervals.some((span) => span.start <= START + EPS),
      isUndated: isUndatedMember,
      parentOf,
      single: "直属机构",   // 不按类分段，所有直属机构排成一列
    });
    BANDS.splice(0, BANDS.length, ...primary, ...virtualGroups);
    // 无定年机构从时间布局中移出，避免借用区间生成空行、连线或“始见”注记。
    const collectedUndated = new Set();
    for (const spec of BANDS) {
      spec.items = (spec.items || []).filter(entry => {
        const org = entry[2] || model.orgByTitle.get(entry[0]);
        if (!org || !isUndatedMember(org)) return true;
        if (!collectedUndated.has(org.id)) { undatedList.push(org); collectedUndated.add(org.id); }
        return false;
      });
    }

    // 左边没有任何机构存续时不留空白：起点取当前画出的机构里最早的存续起点
    const drawnOrgs = [...rootHistoryOrgs, ...primarySpecs.flatMap((spec) => spec.lanes || []).map((title) => model.orgByTitle.get(title)), ...others];
    const drawnStarts = drawnOrgs.filter(Boolean).flatMap((org) => org.intervals).filter((span) => span.end > span.start + EPS).map((span) => span.start);
    shownStart = drawnStarts.length ? Math.max(START, Math.floor(Math.min(...drawnStarts))) : START;
  }
  SHOWN_START = shownStart;
  const shownRange = [Math.max(viewRange[0], shownStart), viewRange[1]];
  // SVG 内部宽度与窗口一致，避免整体缩放导致文字变小。
  const viewWidth = widthOverride ?? Math.max(1100, Math.floor(document.getElementById("chart-scroll").clientWidth));
  // 时间分配受窗口宽度约束，字号和行高保持可读。
  // 放大到宋初之后的时段时，三司根部那一束在时段外，可视区向左铺满（留出左缘钉住的名称）
  const zoomedStart = DIRECT_ONLY && shownRange[0] > START + 1e-6;
  const plotLeft = EMBED_AXIS ? EMBED_AXIS.left / EMBED_SCALE : zoomedStart ? 36 : DIRECT_ONLY ? 36 + ROOT_FRAME_PAD : LEFT;
  const right = EMBED_AXIS ? viewWidth - EMBED_AXIS.right / EMBED_SCALE : 24;
  // 三司根块左缘：独立页留 36；嵌入时贴住左缘，弧线拉长连到 960 年（整图缩小时也不在左边空出一块）
  const ROOT_X = EMBED_AXIS ? 2 : 36;
  const linearScale = buildTimeScale(model, viewWidth, right, labelConstraints(model), { linear: DIRECT_ONLY, range: DIRECT_ONLY ? shownRange : [START, END], left: plotLeft });
  const { width } = linearScale;
  let { x, invert } = linearScale;
  // 聚焦（时段未放大时）：横向鱼眼，焦点各段拉宽到名字写得下
  const available = width - plotLeft - right;
  const warp = DIRECT_ONLY && focusKeep && viewRange[0] <= START + 1e-6 && viewRange[1] >= END - 1e-6
    ? buildFocusWarp(model, focusKeep, shownRange, available) : null;
  CURRENT_WARP = warp;
  if (warp) {
    x = (moment) => plotLeft + warpAt(warp, moment) * available;
    invert = (px) => Math.max(shownRange[0], Math.min(END, warpInvert(warp, (px - plotLeft) / available)));
  }
  const zoomed = DIRECT_ONLY && (shownRange[0] > START + 1e-6 || viewRange[1] < END - 1e-6);
  const viewLeft = zoomedStart ? plotLeft : -Infinity;   // 时段起点之前的部分裁掉
  const summaryRows = Number(directState.undatedHidden.length > 0 || directState.undatedShown) + Number(focusKeep != null);
  // 嵌入时底下没有自带时间线：只给底部按钮留位，不另留边距
  const footerGap = EMBED_AXIS ? (14 / Math.max(0.1, EMBED_SCALE)) : Math.max(38, 22 * summaryRows + 16);
  const HISTORY_H = EMBED_AXIS ? 0 : 156;   // 原稿时间轴高（事件、帝王、年号、年份四行）；嵌入时用原项目的时间线
  FOCUS_IDS = focusKeep;
  FOCUS_ROW_COUNT = 0;
  FOCUS_NAT = 0;
  CTX_ROWS = [];
  CTX_COLLAPSED = new Set();
  CTX_LANE_COUNT = 0;
  const phaseTop = 20;
  // 自动生成的名称区间用于数据配色，不等于已划分的历史阶段。
  const headerPhases = CONFIG.hasConfiguredPhases ? PHASES : PHASES.filter(phase => phase.modelSuggested);
  // 顶部注记下画根机构自己的主带（深色粗带、带内写名），示其存续、改名、撤并与复置
  const rootStripOrgs = !DIRECT_ONLY ? [] : rootHistoryOrgs.length ? rootHistoryOrgs
    : CONFIG.root.map((title) => model.orgByTitle.get(title)).filter(Boolean);
  // 有分期（模型建议或配置）时，直属版不另画分期表头：分期名写进根机构主带里，按分期分格（见“根机构主带”）
  const phasesInStrip = DIRECT_ONLY && rootStripOrgs.length > 0 && headerPhases.length > 0;
  const phaseH = headerPhases.length && !phasesInStrip ? 58 : 0;
  // 选中根机构时，主带本身高亮，并在主带下展开它的编制行（与其他机构选中时框底展开编制同一画法）
  const rootSelected = rootStripOrgs.find((org) => org.id === sideState.selected) || null;
  const rootStaffRows = rootSelected && sideState.staffOpen ? staffRowsOf(model, rootSelected) : [];
  // 选中时主带作焦点行，与焦点行同倍放大（倍数由 drawNow 按屏高分配，见 FOCUS_ZOOM）
  // 根机构主带是全图外框的标题条，比下级各行显著粗大
  const ROOT_STRIP_BASE = 32;
  const stripH = rootSelected ? Math.round(ROOT_STRIP_BASE * FOCUS_ZOOM) : ROOT_STRIP_BASE;
  const ROOT_STRIP_H = rootStripOrgs.length ? stripH + 10 + staffHeightOf(rootStaffRows) : 0;
  // 分期写进主带时，顶部的 ▲ 时间点改画在主带下方、与分格线对齐：主带上移到顶，下面多留一行写时间点
  const NOTES_BELOW = phasesInStrip ? 14 : 0;
  const ROOT_STRIP_GEOMETRY = { STRIP_TOP: phasesInStrip ? phaseTop + 2 : phaseTop + phaseH + 18, STRIP_H: stripH };
  ROOT_BAND_IDS = new Set(rootStripOrgs.map((org) => org.id));
  const { bands, itemByOrg, laneBand, bottom: layoutBottom } = layout(model, x, phasesInStrip
    ? ROOT_STRIP_GEOMETRY.STRIP_TOP + stripH + staffHeightOf(rootStaffRows) + NOTES_BELOW + 2
    : ROOT_STRIP_GEOMETRY.STRIP_TOP + 8 + ROOT_STRIP_H);
  if (rootSelected) { FOCUS_NAT += ROOT_STRIP_BASE; FOCUS_ROW_COUNT += 1; }
  // 外框底边在最后一行之下留出内边距（见“根机构外框”）
  // 无定年机构紧凑排在图底，沿用机构字号；不画分隔栏或时间长度。
  const listCells = [];
  const font = FONT.level2;
  const rowH = font + 10;
  const left = plotLeft + 12;
  const rightEdge = width - right - 12;
  let px = left, row = 0;
  for (const org of undatedList) {
    const cellW = textWidth(org.title, font) + 24;
    if (px > left && px + cellW > rightEdge) { px = left; row++; }
    listCells.push({ org, x: px, y: layoutBottom + 4 + row * rowH, width: cellW, font, rowH });
    px += cellW;
  }
  const listHeight = listCells.length ? 4 + (row + 1) * rowH : 0;
  const bottom = layoutBottom + listHeight + (DIRECT_ONLY ? ROOT_FRAME_PAD : 0);
  // 嵌入时不写顶部操作提示：分期表头（y=20 起）以上的留白裁掉，只留 2
  const TOP_TRIM = EMBED ? 18 : 0;
  // 排版试算只测内容；最终画布覆盖整个可视区。否则捏合放大后仍在
  // 未放大内容的底边裁切，时间轴上方虽有空间，下级与编制却被截掉。
  const axisY = Math.max(bottom + footerGap,
    !measureOnly && EMBED_AXIS ? viewportHeight + TOP_TRIM - HISTORY_H - (EMBED_AXIS ? 0 : 6) : 0);
  const height = axisY + HISTORY_H + (EMBED_AXIS ? 0 : 6);
  if (measureOnly) return { width, height: height - TOP_TRIM, selected: focusKeep != null };
  hideTooltip(); // 重绘删除悬停节点时不会触发 mouseleave。
  clearTimeout(reorderTimer);
  disposeHoverIntent();
  svg.classed("is-reordered", false);
  svg.attr("width", width).attr("height", height - TOP_TRIM).attr("viewBox", `0 ${TOP_TRIM} ${width} ${height - TOP_TRIM}`);
  // 选中根机构时不淡化其余机构（全图都是它的下级）
  svg.classed("is-selected-view", focusKeep != null && !rootSelected);
  svg.selectAll("*").remove();

  const defs = svg.append("defs");
  const phaseGradient = defs.append("linearGradient").attr("id", "phase-fill-r").attr("x1", 0).attr("x2", 0).attr("y1", 0).attr("y2", 1);
  phaseGradient.append("stop").attr("offset", 0).attr("stop-color", "#eceade");
  phaseGradient.append("stop").attr("offset", 1).attr("stop-color", "#e4e1d3");
  const hatch = defs.append("pattern").attr("id", "dual-parent-r").attr("width", 6).attr("height", 6)
    .attr("patternUnits", "userSpaceOnUse").attr("patternTransform", "rotate(45)");
  hatch.append("rect").attr("width", 2).attr("height", 6).attr("fill", GOLD).attr("opacity", 0.9);

  // 直属版：图层放进裁到时间轴上方的框里，可整体局部放大；时间轴另放一层，不随之缩放
  const chartFrame = DIRECT_ONLY ? svg.append("g").attr("class", "chart-frame") : null;
  if (chartFrame) defs.append("clipPath").attr("id", "chart-frame-clip").append("rect").attr("x", 0).attr("y", 0).attr("width", width).attr("height", axisY - 1);
  if (chartFrame) chartFrame.attr("clip-path", "url(#chart-frame-clip)");
  const root = chartFrame ? chartFrame.append("g").attr("class", "chart-zoom") : svg.append("g");
  const hoverDetails = new WeakMap();
  if (zoomed) {
    // 时段外照比例画出可视区，这里裁掉；左缘从时段起点处裁（三司根部那一束随之隐去）
    const clipX = Number.isFinite(viewLeft) ? viewLeft - 1 : 0;
    defs.append("clipPath").attr("id", "view-clip").append("rect")
      .attr("x", clipX).attr("y", 0).attr("width", width - clipX).attr("height", height);
    root.attr("clip-path", "url(#view-clip)");
  }
  const gridLayer = root.append("g").attr("class", "grid-layer");
  const branchLayer = root.append("g").attr("class", "branch-layer");
  const bandLayer = root.append("g");
  const itemLayer = root.append("g");
  const linkLayer = root.append("g").style("pointer-events", "none");
  const textLayer = root.append("g").style("pointer-events", "none");
  const overlay = root.append("g").style("pointer-events", "none");
  if (listCells.length) {
    // 与机构图使用同一缩放图层，底部标记不附加分隔线。
    const panel = root.append("g").attr("class", "undated-institution-list");
    for (const cell of listCells) {
      const activate = event => { event.stopPropagation(); event.preventDefault(); selectOrg(cell.org.id, { toggle: event.shiftKey }); };
      const group = panel.append("g").attr("role", "button").attr("tabindex", 0)
        .attr("aria-label", cell.org.title).style("cursor", "pointer")
        .on("click", activate).on("keydown", event => { if (["Enter", " "].includes(event.key)) activate(event); });
      group.append("rect").attr("x", cell.x).attr("y", cell.y)
        .attr("width", cell.width).attr("height", cell.rowH).attr("fill", "transparent");
      const cy = cell.y + cell.rowH / 2;
      group.append("text").attr("x", cell.x).attr("y", cy + cell.font * 0.36)
        .attr("font-size", cell.font).style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", "#351704").text(cell.org.title);
    }
  }


  const phaseTooltipOf = (phase) => (phase.modelSuggested ? [
    `模型建议：${phase.name}`, phase.summary, `依据：${phase.evidenceIds.join("、")}`,
    phase.uncertainties?.length ? `不确定性：${phase.uncertainties.join("；")}` : "",
    phaseSummaryState.disclosure || ""
  ].filter(Boolean).join("\n") : phase.name);
  // 分期表头（分期写进根机构主带时不画）
  (phasesInStrip ? [] : headerPhases).forEach((phase, index) => {
    const phaseTooltip = phaseTooltipOf(phase);
    const x0 = index === 0 ? ROOT_X : x(phase.from);
    const x1 = x(phase.to);
    const width = x1 - x0;
    const headingWidth = textWidth(phase.name, 20) + Math.max(0, Array.from(phase.name).length - 1) * 4;
    const verticalChars = Math.max(2, Math.floor((phaseH - 8) / 10));
    const nameChars = Array.from(phase.name);
    const verticalName = nameChars.length > verticalChars ? nameChars.slice(0, verticalChars - 1).join("") + "…" : phase.name;
    // 样式照原项目底部时间线的帝号一行：纸底不填色，上下细线，分期之间短竖线隔开，墨色字
    if (width > headingWidth + 20) {
      gridLayer.append("text").attr("class", "phase-name").attr("x", (x0 + x1) / 2).attr("y", phaseTop + 30)
        .attr("text-anchor", "middle").attr("font-size", 20).attr("letter-spacing", 4).text(phase.name).append("title").text(phaseTooltip);
      if (phase.sub && !(index === 0 && !CONFIG.hasConfiguredPhases && phaseSummaryState.status !== "idle")
        && width > textWidth(phase.sub, 11) + 16) {
        gridLayer.append("text").attr("class", "phase-sub").attr("x", (x0 + x1) / 2).attr("y", phaseTop + 48)
          .attr("text-anchor", "middle").attr("font-size", 11).text(phase.sub);
      }
    } else {
      gridLayer.append("text").attr("class", "phase-name").attr("x", (x0 + x1) / 2).attr("y", phaseTop + 8)
        .attr("font-size", 10).attr("writing-mode", "vertical-rl").text(verticalName).append("title").text(phaseTooltip);   // 窄的分期竖写，字号一律 10（最长五字放得进表头），不随宽窄变
    }
    if (index === 0 && !CONFIG.hasConfiguredPhases && phaseSummaryState.status !== "idle") {
      const label = phaseSummaryState.status === "loading" ? (phaseSummaryState.progressLabel || "等待模型…") : phaseSummaryState.status === "error" ? "阶段重试" : phaseSummaryState.status === "insufficient" ? "阶段证据不足" : "模型建议";
      if (width > textWidth(label, 11) + 16 && width > headingWidth + 20) {
        const status = gridLayer.append("text").attr("class", "phase-sub").attr("x", (x0 + x1) / 2)
          .attr("y", phaseTop + 48).attr("text-anchor", "middle").attr("font-size", 11).text(label);
        status.append("title").text([phaseSummaryState.error || "阶段由模型依据史料提出，仅供核对；悬停阶段名称查看说明与证据 ID。", phaseSummaryState.disclosure || ""].filter(Boolean).join("\n"));
        if (phaseSummaryState.status === "error") status.attr("role", "button").attr("tabindex", 0).style("cursor", "pointer")
          .on("click", event => { event.stopPropagation(); retryPhaseSummary?.(); })
          .on("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); retryPhaseSummary?.(); } });
      }
    }
    if (index > 0) {
      gridLayer.append("line").attr("class", "phase-separator").attr("x1", x0).attr("x2", x0)
        .attr("y1", phaseTop + 10).attr("y2", phaseTop + phaseH - 10);
    }
  });
  for (const y of (headerPhases.length && !phasesInStrip ? [phaseTop, phaseTop + phaseH] : [])) {
    gridLayer.append("line").attr("class", "phase-rule").attr("x1", ROOT_X).attr("x2", x(END)).attr("y1", y).attr("y2", y);
  }

  const trunk = bands[0];
  const titleSpans = new Map();

  // 左侧只连接有宋初存续依据的机构，按虚拟节点归组。
  // 后设成员保留在同组区域，不额外绘制虚拟连接带。
  const junctionX = DIRECT_ONLY ? ROOT_X + ROOT_BAR : 170;
  const parentTop = trunk.y;
  // 根机构（及其改名后的名称）在库中的编号：宋初自根部连出的机构，其隶属指向这些编号
  const rootIds = CONFIG.root.map((title) => model.orgByTitle.get(title)?.id).filter((id) => id != null);
  const initialChildren = [];
  for (const band of bands.slice(1)) {
    if (band.braid) {
      // 勾院、凭由辫带里宋初在场的各股（三部勾院、三部凭由司）同属三司系统，也从根部分出：
      // 按辫带的排位（各股原位，合并者居所占各股中线）算出它们在起点的位置，由同组合股再散开落到各股
      const strand = band.strand;
      const base = (slot) => band.y + slot * strand + Math.floor(slot / band.unit) * STRAND_GAP + strand / 2;
      for (const item of band.items) {
        if (!item.org.intervals.some((i) => i.start <= START + EPS)) continue;
        const count = item.row1 - item.row0 + 1;
        const center = d3.mean(d3.range(item.row0, item.row1 + 1), base);
        initialChildren.push({ org: item.org, y: center - (count * strand) / 2, h: count * strand, braidBand: band });
      }
      continue;
    }
    if (band.lanes.length) {
      const org = band.lanes.find((org) => org.intervals.some((i) => i.start <= START + EPS && i.parents.some((id) => rootIds.includes(id))));
      if (org) initialChildren.push({org, y: band.y, h: familyBottom(band, org, START + EPS, band.y + band.titleH + band.stripH) - band.y});
    } else {
      initialChildren.push(...rootFamilyOutlets({
        items: band.items, rootIds, moment: START + EPS, isAttested: songStartAttested,
        bottomOf: item => familyBottom(band, item.org, START + EPS, item.y + item.stripe),
      }));
    }
  }
  // Tile all outgoing ribbons edge-to-edge inside the parent body. The parent
  // is the joined band surface, not a narrow bar with overlaid connector strokes.
  // 直属版三司自身不连出一股，根块只由各直属机构的出口拼成
  const outlets = [...initialChildren, ...(DIRECT_ONLY ? [] : [{ org: trunk.lanes[0], y: parentTop, h: trunk.titleH, trunk: true }])]
    .sort((a, b) => a.y - b.y);
  const rootGeometry = rootFanGeometry({ outlets, fallbackTop: parentTop,
    minHeight: DIRECT_ONLY ? FONT.level1 * trunk.lanes[0].title.length * 1.15 + 14 : 0 });
  const sourceHeight = rootGeometry.height;
  // 三司带（含总计司时期）就是三司本身，不是它的下属：根块上下定位，使三司这一股与三司带同高、水平直通，
  // 读作根块向右的延续；其他直属机构才从根块上下分出
  const heightAbove = d3.sum(outlets.slice(0, outlets.findIndex((outlet) => outlet.trunk)), (outlet) => outlet.h);
  // 直属版：根块居于各出口所落各行的正中，上面的弧线向下展开、下面的向上，弧度上下对称
  const sourceTopY = DIRECT_ONLY
    ? rootGeometry.top
    : parentTop - heightAbove;
  const rootGradient = defs.append("linearGradient").attr("id", "root-unfold-fill")
    .attr("gradientUnits", "userSpaceOnUse").attr("x1", junctionX).attr("x2", x(START));
  rootGradient.append("stop").attr("offset", 0).attr("stop-color", COLOR.trunk);
  rootGradient.append("stop").attr("offset", 1).attr("stop-color", COLOR.institution);
  // 连到辫带的几条渐变到辫带色，接上时不见色差
  const braidGradient = defs.append("linearGradient").attr("id", "root-unfold-braid")
    .attr("gradientUnits", "userSpaceOnUse").attr("x1", junctionX).attr("x2", x(START));
  braidGradient.append("stop").attr("offset", 0).attr("stop-color", COLOR.trunk);
  braidGradient.append("stop").attr("offset", 1).attr("stop-color", COLOR.braid);
  // 直属版不画左侧根块与出根弧线：隶属由根机构的外框表达（见“根机构外框”）
  if (!DIRECT_ONLY) {
  branchLayer.append("rect").attr("class", "band parent-ribbon-body").datum({ org: trunk.lanes[0], band: trunk })
    .attr("x", ROOT_X).attr("y", sourceTopY).attr("width", junctionX - ROOT_X + 0.4)
    .attr("height", sourceHeight).attr("fill", COLOR.trunk);
  if (DIRECT_ONLY) {
    // 名称竖写在根块里
    const label = textLayer.append("text").attr("class", "band-label trunk-label").attr("font-size", FONT.level1)
      .attr("data-entity-id", trunk.lanes[0].id)
      .attr("text-anchor", "middle").style("font-family", LEVEL_FONT_FAMILY);
    [...trunk.lanes[0].title].forEach((char, index) => label.append("tspan")
      .attr("x", ROOT_X + ROOT_BAR / 2).attr("y", sourceTopY + 6 + FONT.level1 * (index + 1) * 1.15).text(char));
  }
  // 同一组里的多个直属机构（原直属诸司、所领库务）先合成一股粗带出去，临近起点再散开到各自的行，
  // 不让二十多条细带各自从根部拉到图下方。单独成带的（三部等）仍各自一条。
  const ribbon = (xa, ya0, ya1, xb, yb0, yb1) => {
    const mid = (xb - xa) * 0.45;
    return `M${xa},${ya0} C${xa + mid},${ya0} ${xb - mid},${yb0} ${xb},${yb0} L${xb},${yb1} C${xb - mid},${yb1} ${xa + mid},${ya1} ${xa},${ya1} Z`;
  };
  const targetX = x(START) + 0.5;
  const fanX = targetX - 34;      // 粗带在此散开
  const groups = [];
  const groupsByNode = new Map();
  for (const outlet of outlets) {
    // 直属版使用共享分类返回的节点 ID；完整版仍保留其原有多层条带布局。
    // 分组不代表历史机构合并，也不为后设或时间未载的机构补造宋初连线。
    const band = outlet.trunk ? null : outlet.braidBand || bands.find((candidate) =>
      candidate.items.some((item) => item.org === outlet.org) || candidate.lanes.includes(outlet.org));
    // 直属版：每个机构各自一条直接从三司连出，不按组先并成一股
    const nodeKey = DIRECT_ONLY ? null : band?.virtualNodeId || band?.key;
    const existing = nodeKey && groupsByNode.get(nodeKey);
    if (existing) existing.members.push(outlet);
    else {
      const group = { band, members: [outlet] };
      groups.push(group);
      if (nodeKey) groupsByNode.set(nodeKey, group);
    }
  }
  let sourceY = DIRECT_ONLY ? rootGeometry.outletTop : sourceTopY;
  for (const group of groups) {
    const fill = group.members[0].trunk ? COLOR.trunk : group.members[0].braidBand ? "url(#root-unfold-braid)" : "url(#root-unfold-fill)";
    const height = d3.sum(group.members, (member) => member.h);
    const y0 = sourceY;
    const y1 = sourceY + height;
    sourceY = y1;
    if (!group.band || group.members.length < 2) {
      const [outlet] = group.members;
      // 三部整块（即三司）一股出根，顺缓弧向上扬起，由三司色渐为机构色
      if (outlet.trunk && DIRECT_ONLY) continue;   // 三司自身不再连出一条主带
      branchLayer.append("path").attr("class", "hierarchy-join")
        .attr("data-source-top", y0).attr("data-source-bottom", y1)
        .attr("data-entity-id", outlet.org.id)
        .property("__ribbon", { build: ribbon, args: [junctionX, y0, y1, targetX, outlet.y, outlet.y + outlet.h] })
        .attr("d", ribbon(junctionX, y0, y1, targetX, outlet.y, outlet.y + outlet.h))
        .attr("fill", fill).style("pointer-events", "none");
      continue;
    }
    // 粗带落点：居于这组各行的正中，厚度为各行厚度之和，散开时上下斜度均匀
    const last = group.members.at(-1);
    const bundleTop = (group.members[0].y + last.y + last.h) / 2 - height / 2;
    branchLayer.append("path").attr("class", "hierarchy-join hierarchy-bundle")
      .attr("data-virtual-node", group.band.key)
      .attr("data-source-top", y0).attr("data-source-bottom", y1)
      .attr("d", ribbon(junctionX, y0, y1, fanX + 0.5, bundleTop, bundleTop + height))
      .attr("fill", fill).style("pointer-events", "none");
    let slotY = bundleTop;
    for (const member of group.members) {
      branchLayer.append("path").attr("class", "hierarchy-join")
        .attr("d", ribbon(fanX, slotY, slotY + member.h, targetX, member.y, member.y + member.h))
        .attr("fill", COLOR.institution).style("pointer-events", "none");
      slotY += member.h;
    }
  }
  }

  // 后设的色带按例图平头起笔，设立年份见 ▲ 注记（不再渐显）

  // Parent contours come from the active descendant set at each event boundary.
  // Unknown-date spans keep the source data's extent; no dates are inferred here.
  function familyBottom(band, root, moment, base) {
    const active = new Set([root.id]);
    for (let changed = true; changed;) {
      changed = false;
      for (const item of band.items) {
        if (!isUndatedMember(item.org) && !active.has(item.org.id) && item.org.intervals.some((span) =>
          span.start <= moment && moment < span.end && span.parents.some((id) => active.has(id)))) {
          active.add(item.org.id); changed = true;
        }
      }
    }
    const occupied = band.items.filter((item) => active.has(item.org.id) && item.org.id !== root.id);
    // A merged member occupies its incoming pair's center and combined height.
    for (const link of model.links) {
      if (link.moment > moment || !active.has(link.target)) continue;
      const source = itemByOrg.get(link.source);
      const target = itemByOrg.get(link.target);
      // 来源此刻仍存在（只是分出，没有被并掉）的，那一行仍归来源自己，不算进本组框
      const sourceAlive = source?.org.intervals.some((span) => span.start <= moment && moment < span.end);
      if (source?.band === band && target?.band === band && Math.abs(source.row0 - target.row0) === 1 && !sourceAlive) occupied.push(source);
    }
    return Math.max(base, ...occupied.map((item) => item.y + item.h + 3));
  }
  // ease：本段前后紧接同一色带的另一段时（三司→总计司→三司），凸出部分两端顺着弧线从下缘鼓出、收回，
  // 与帐籍司自开拆司下缘鼓出的样子一致
  // 弧线宽度随下沉深度加大，坡度与帐籍司自开拆司鼓出时一致（下沉一行约 12 像素宽，两行约加倍）
  const bendFor = (width, drop) => Math.min(width / 3, Math.max(12, Math.abs(drop)));
  function familyPath(band, root, interval, top, base, ease = {}) {
    // flat：只画上级自己那一行，不往下伸去包下级（聚焦时用，见画组框处）
    const sections = familyTemporalSections(band.items, root.id, interval).map(section => ({
      a: x(section.start), b: x(section.end),
      bottom: ease.flat ? base : familyBottom(band, root, section.start, base),
    }));
    // box：外边框画成一个整的长方形，底边取整段里最深的那一行（不随年份上下折）
    if (ease.box && sections.length) {
      const deepest = Math.max(...sections.map(part => part.bottom));
      for (const part of sections) part.bottom = deepest;
    }
    if (!sections.length) return '';
    // 直属框只包含当时的后裔；转隶边界处收放，不能把全期最深行铺满。
    if (DIRECT_ONLY && (!band.trunk || ease.frame)) {
      const left = sections[0].a + (ease.leftInset || 0);
      const right = sections.at(-1).b - (ease.rightInset || 0);
      if (right <= left) return '';
      const visible = sections.filter(part => part.b > left && part.a < right);
      let path = `M${left},${top} H${right} V${visible.at(-1).bottom}`;
      for (let i = visible.length - 1; i >= 0; i -= 1) {
        path += ` H${Math.max(left, visible[i].a)}`;
        if (i > 0) path += ` V${visible[i - 1].bottom}`;
      }
      return path + (ease.openLeft ? '' : ' Z');
    }
    // Trace the lower boundary chronologically, easing only within the new segment.
    let lower = `M${sections[0].a},${ease.in ? base : sections[0].bottom}`;
    let last = ease.in ? base : sections[0].bottom;
    for (const part of sections) {
      if (last !== part.bottom) {
        // 起头鼓出（三司带下缘鼓出左计、右计）按落差放宽弧线；其余轮廓变化维持原来的窄弧
        const bend = ease.in && part === sections[0] ? bendFor(part.b - part.a, part.bottom - last) : Math.min(12, (part.b - part.a) / 3);
        lower += ` C${part.a + bend / 2},${last} ${part.a + bend / 2},${part.bottom} ${part.a + bend},${part.bottom}`;
      }
      lower += ` H${part.b}`;
      last = part.bottom;
    }
    if (ease.out && last !== base) {
      // 末端收回：最后一小段内弧线回到下缘
      const part = sections.at(-1);
      const bend = bendFor(part.b - part.a, last - base);
      lower = lower.replace(/ H([\d.]+)$/, ` H${part.b - bend}`);
      lower += ` C${part.b - bend / 2},${last} ${part.b - bend / 2},${base} ${part.b},${base}`;
    }
    return `${lower} L${sections.at(-1).b},${top} H${sections[0].a} Z`;
  }

  // 直属版：从三司根部弧线接出的框（宋初即在），左缘不描竖边，弧线直接顺进框的上下边
  function openAtRoot(rect, start) {
    if (!DIRECT_ONLY || start == null || start > START + EPS) return;
    const w = +rect.attr("width"), h = +rect.attr("height");
    rect.attr("rx", 0).style("stroke-dasharray", `${2 * w + h} ${h}`);
  }
  // ── 色带本体（第一层：机构自身）
  const bandFill = (band, org) => band.trunk ? COLOR.trunk
    : !band.lanes.length ? COLOR.group
      : org && band.lanes.indexOf(org) > 0 ? COLOR.successor : COLOR.institution;
  for (const band of bands) {
    const sources = band.lanes.length ? band.lanes : null;
    if (sources) {
      for (const org of sources) {
        org.intervals.forEach((interval, index) => {
          const previous = org.intervals[index - 1];
          const x0 = x(interval.start);
          const x1 = Math.max(x0 + 2, x(interval.end));
          if (DIRECT_ONLY && band.trunk) {   // 只在根块上写“三司”
            if (index === 0 && interval.start <= START + EPS) drawBandTitle(band, org.title, ROOT_X, x1);
            return;
          }
          const g = bandLayer.append("g").attr("class", "band").attr("data-depth", 1).datum({ org, band, interval });
          const fill = bandFill(band, org);
          let paint = fill;
          // 元丰改制时的改隶，去向写在色带右端内侧，末端不渐隐，免得去向文字一起淡掉
          if (interval.exit?.kind === "移出" && interval.end < CONFIG.endNear) {
            const id = `fade-r-${org.id}-${index}`;
            const gradient = defs.append("linearGradient").attr("id", id).attr("x1", 0).attr("x2", 1);
            gradient.append("stop").attr("offset", Math.max(0, 1 - 40 / Math.max(1, x1 - x0))).attr("stop-color", fill);
            gradient.append("stop").attr("offset", 1).attr("stop-color", fill).attr("stop-opacity", 0.05);
            paint = `url(#${id})`;
          }
          // 三司带也按下级撑开轮廓：只在总计司时期撑开以容纳左、右计司
          {
            // 只在换名处（三司→总计司→三司）两端收放；同一机构因上级变动切成的几段首尾相接，不能在接缝处收回
            const joinedBefore = band.lanes.some((lane) => lane !== org && lane.intervals.some((span) => Math.abs(span.end - interval.start) < EPS));
            const joinedAfter = band.lanes.some((lane) => lane !== org && lane.intervals.some((span) => Math.abs(span.start - interval.end) < EPS));
            g.append("path").attr("class", "family-contour")
              .attr("d", familyPath(band, org, interval, band.y, band.staffRows ? band.y + band.h : band.y + band.titleH + band.stripH, { in: joinedBefore, out: joinedAfter }))
              .attr("fill", paint);
          }
          if (interval.parents.length > 1) {
            g.append("rect").attr("x", x0).attr("y", band.y).attr("width", x1 - x0).attr("height", band.titleH)
              .attr("fill", "url(#dual-parent-r)").attr("opacity", 0.5);
          }
          const continues = previous && Math.abs(previous.end - interval.start) < EPS;
          // 前一段是另一名称（如总计司之后复为三司）且其名称伸到本段时，本段名称往右让开
          const before = band.lanes.flatMap((lane) => lane.intervals.map((span) => ({ lane, span })))
            .find(({ lane, span }) => lane !== org && Math.abs(span.end - interval.start) < EPS);
          const beforeEnd = before ? x(before.span.start) + 8 + textWidth(before.lane.title, band.trunk ? FONT.level1 : FONT.level2)
            + (band.trunk ? 6 : 2) * before.lane.title.length : -Infinity;
          const titleX0 = Math.max(x0, beforeEnd + 4);
          if (!continues) drawBandTitle(band, org.title, band.trunk && interval.start <= START + EPS ? ROOT_X : titleX0, x1);
        });
      }
    } else if (band.braid) {
      drawBraid(band);
    }
    // 直属诸司、所领库务：没有带底，各机构直接是三司色块上的一条条机构色带
  }

  // 辫带：逐时段按在任机构把各股排开或贴拢，股的上下边缘平滑弯曲——分合即色带本身的汇与分。
  function drawBraid(band) {
    const cuts = new Set();
    for (const item of band.items) for (const interval of item.org.intervals) { cuts.add(interval.start); cuts.add(interval.end); }
    const moments = [...cuts].sort((a, b) => a - b);
    const segments = [];
    for (let index = 0; index + 1 < moments.length; index += 1) {
      const a = moments[index];
      const b = moments[index + 1];
      if (b - a < EPS) continue;
      const mid = (a + b) / 2;
      const groups = band.items.filter((item) => orgAt([item.org], mid)).sort((p, q) => p.row0 - q.row0);
      // 每股有固定的原位；合并的一组以所占各股原位的中线为中心贴拢。别的股出现或消失，已有的股不动。
      const strand = band.strand;
      const base = (slot) => band.y + slot * strand + Math.floor(slot / band.unit) * STRAND_GAP + strand / 2;
      const slots = new Map();
      for (const item of groups) {
        const count = item.row1 - item.row0 + 1;
        const center = d3.mean(d3.range(item.row0, item.row1 + 1), base);
        let cursor = center - (count * strand) / 2;
        for (let slot = item.row0; slot <= item.row1; slot += 1) {
          slots.set(slot, { y0: cursor, y1: cursor + strand, item, last: slot === item.row1 });
          cursor += strand;
        }
      }
      segments.push({ a, b, slots, groups });
    }
    // 前后两段之间只隔几天或半月的空档（如三部勾院“十月”止、左右计勾院“十月十六日”起），
    // 沿用前一段的形态让色带连着流过去，不画成断开。
    const SHORT_GAP = 0.05;
    for (let index = 1; index + 1 < segments.length; index += 1) {
      const segment = segments[index];
      if (segment.b - segment.a >= SHORT_GAP) continue;
      const previous = segments[index - 1];
      const next = segments[index + 1];
      const bridged = [...previous.slots.keys()].some((slot) => !segment.slots.has(slot) && next.slots.has(slot));
      const empty = !segment.groups.length && previous.groups.length && next.groups.length;
      if (bridged || empty) {
        segment.slots = new Map(previous.slots);
        segment.groups = previous.groups;
      }
    }
    const area = d3.area().x((point) => point[0]).y0((point) => point[1]).y1((point) => point[2]).curve(d3.curveMonotoneX);
    for (let slot = 0; slot < band.braid; slot += 1) {
      // 在任的连续各段画成一片，股间分合处平滑弯曲；不在任处断开，新出现的一股平头起笔
      if (!segments.some((segment) => segment.slots.has(slot))) continue;
      const points = [];
      segments.forEach((segment, index) => {
        const pos = segment.slots.get(slot);
        const xa = x(segment.a);
        const xb = x(segment.b);
        if (!pos) { points.push([xa, 0, 0, false]); return; }
        const before = segments[index - 1]?.slots.has(slot);
        const after = segments[index + 1]?.slots.has(slot);
        const ease = Math.min(18, (xb - xa) / 2.5);
        const y0 = pos.y0;
        const y1 = pos.last ? pos.y1 : pos.y1 + 0.8; // 同一股内相邻行略叠，免出缝
        points.push([before ? xa + ease : xa, y0, y1, true], [after ? xb - ease : xb, y0, y1, true]);
      });
      bandLayer.append("path").attr("class", "band").attr("d", area.defined((point) => point[3])(points)).attr("fill", COLOR.braid)
        .datum({ braid: band, slot, segments });
    }
    // 名称：每股（或合成的一股）在任一段的起点写一次，长段隔一段再写
    const runs = [];
    for (const segment of segments) {
      for (const item of segment.groups) {
        const last = runs.findLast((run) => run.item === item);
        if (last && Math.abs(last.b - segment.a) < EPS) { last.b = segment.b; last.segs.push(segment); }
        else runs.push({ item, a: segment.a, b: segment.b, segs: [segment] });
      }
    }
    for (const run of runs) {
      const atStart = run.a <= START + EPS;
      // 图最左端起的股没有汇合弯道，名称可以贴近起点写
      // 从图最左端起的股：左边没有弯道；右端汇合时股只挪两三个像素，名称可以写到汇合处（如 960—972 年的三司盐铁、户部勾院）
      const x0 = x(run.a) + (atStart ? 3 : 18);
      const x1 = x(run.b) - (atStart ? 0 : 14);
      // 字号按层级；写不下的情况已由比例尺拉宽避免
      const title = run.item.org.title;
      const segment = run.segs[0];
      const pos = segment.slots.get(run.item.row0);
      const posEnd = segment.slots.get(run.item.row1);
      const fit = fitItemLabel(run.item, title, x1 - x0, posEnd.y1 - pos.y0 - 1);
      if (fit) appendLabel(textLayer, { x: x0, cy: (pos.y0 + posEnd.y1) / 2, fit, family: LEVEL_FONT_FAMILY });
    }
  }

  function drawBandTitle(band, title, x0, x1) {
    // 直属版：三司主带的名称只竖写在左端根块上；中途改称总计司、复称三司由顶部表头标出，带上不再重复写（总计司只一年，写不下）
    if (DIRECT_ONLY && band.trunk) return;
    const size = band.trunk ? FONT.level1 : band.lanes.some((org) => isFocusOrg(org.id)) ? focusFont() : FONT.level2 * (band.focusZoom || 1);
    const spans = titleSpans.get(band) || [];
    for (let px = x0 + 8; px < x1 - textWidth(title, size) - 6; px = Infinity) spans.push([px, px + textWidth(title, size)]);
    titleSpans.set(band, spans);
    const y = band.y + band.titleH / 2 + size * 0.36;
    const fontFamily = band.lanes.length ? "FZQingKeBenYueSongS, Songti SC, serif" : null;
    const width = textWidth(title, size);
    // 与下面带内写名称的条件一致（x0+8 起写、右留 6），避免两头都不写
    // 三司带左右都是它自己，没有“带外”可写：名称始终写在带内，放不下时由其后的名称让开
    if (!band.trunk && x1 - x0 < width + 14) {
      // 色带太短放不下名称的（如提举三司帐司、勾院磨勘司，1072—1080），写在色带左侧
      // 让开色带起头 36 像素的渐显段，不压在渐变上
      const outX = x0 - 36 - 6;
      textLayer.append("text").attr("class", "note").attr("x", outX).attr("y", y).attr("text-anchor", "end")
        .attr("font-size", size).style("fill", NOTE_INK.self)
        .style("font-family", fontFamily).text(title);
      spans.push([outX - textWidth(title, size), outX]);
      return;
    }
    for (let px = x0 + 8; band.trunk ? px < Infinity : px < x1 - width - 6; px = Infinity) {
      textLayer.append("text").attr("class", band.trunk ? "band-label trunk-label" : "band-label").attr("x", px).attr("y", y).attr("font-size", size)
        .attr("letter-spacing", band.trunk ? 6 : 2).attr("opacity", px === x0 + 8 ? 1 : 0.7)
        .style("font-family", fontFamily).text(title);
    }
  }

  // 三司带内：长官、副贰（第三层）
  if (trunk.stripLanes) {
    let laneTop = trunk.y + trunk.titleH;
    for (const lane of trunk.stripLanes) {
      textLayer.append("text").attr("class", "note").attr("x", LEFT - 22).attr("y", laneTop + 8).attr("text-anchor", "end")
        .attr("font-size", TYPE.small).text(lane.label);
      for (const segment of lane.segments) {
        const x0 = x(segment.start);
        const x1 = Math.max(x0 + 2, x(Math.min(segment.end, CONFIG.endMoment)));
        const y = laneTop + segment.row * 10.5;
        itemLayer.append("rect").attr("class", "band").attr("x", x0).attr("y", y).attr("width", x1 - x0).attr("height", 9)
          .attr("rx", 1.5).attr("fill", STRIP_FILL[lane.label]).datum({ strip: segment });
        drawStaffLabels(textLayer, segment, x, y + 7.2, 8, x1);
      }
      laneTop += lane.rows * 10.5;
    }
  }

  // 各机构带内：自身的长官、副贰、属官（第三层，编制）
  for (const band of bands) {
    if (!band.staffLanes?.length) continue;
    let laneTop = band.y + band.titleH;
    for (const lane of band.staffLanes) {
      // 后设的机构（色带起点在右）：分行名写在色带起点左侧，不留在最左边
      const bandStart = x(band.spans[0]?.start ?? START);
      const labelX = bandStart > LEFT + 40 ? bandStart - 40 : LEFT - 22;
      textLayer.append("text").attr("class", "note").attr("x", labelX).attr("y", laneTop + 6.5).attr("text-anchor", "end")
        .attr("font-size", TYPE.small).style("fill", labelX > LEFT ? NOTE_INK.self : null).text(lane.label);
      for (const segment of lane.segments) {
        const x0 = x(segment.start);
        const x1 = Math.max(x0 + 2, x(Math.min(segment.end, CONFIG.endMoment)));
        const y = laneTop + segment.row * STAFF_ROW;
        itemLayer.append("rect").attr("class", "band").attr("x", x0).attr("y", y).attr("width", x1 - x0).attr("height", STAFF_STRIPE)
          .attr("rx", 1.2).attr("fill", STAFF_FILL[lane.label]).attr("opacity", 0.9).datum({ strip: segment });
        drawStaffLabels(textLayer, segment, x, y + 6, 7, x1);
      }
      laneTop += lane.rows * STAFF_ROW;
    }
  }

  // ── 普通下级仅显示带内名称；实际演变才切开母带形成支带。
  // 各机构首段实际写出的名称右缘（含“（起止未载）”等括注），收展按钮紧跟其后
  const labelRightOf = new Map();
  const labelMidOf = new Map();   // 名称实际写出的竖向中线，收展按钮与之对齐
  const linkTargets = new Set(model.links.map((link) => `${link.target}:${link.moment.toFixed(3)}`));
  // 榫卯接头（直属版）：色带本身的外形表示分合——有去向的段末端向外伸出尖头（几处去向几个尖），
  // 有来源的段开头向里切出凹口（几处来源几个口）；框线（含选中时的红框）沿整个外形一笔走，不另叠形状。详见连线层的去向文字与分合小图。
  const jointCount = (orgId, moment, side) => new Set(model.links
    .filter((link) => link.source !== link.target && Math.abs(link.moment - moment) < 0.05
      && (side === "out" ? link.source === orgId : link.target === orgId))
    .map((link) => (side === "out" ? link.target : link.source))).size;
  // 尖头与凹口：占满端头整条边，几处就几个；框高在排行时已按处数加高（见 jointMult），每个尖、口约一个标准行高，
  // 去向的尖头和来源的凹口大小一致、拼得上。展开编制的高框只占名称那一段
  const JOINT_TOOTH = { h: 16, d: 7 };
  const jointTeeth = (y0, rowH, n, w) => {
    // 尖、口占满端头整条边（框高已按处数加高，每个约一个标准行高），边上不留直的竖段
    const th = rowH / n;
    const d = Math.min(JOINT_TOOTH.d, th * 0.5, Math.max(0, w - 4));
    const start = y0 + (rowH - th * n) / 2;
    return { th, d, start };
  };
  const jointShape = (x0, x1, y0, y1, inN, outN, headH = y1 - y0, inSizes = null) => {
    const h = y1 - y0, w = x1 - x0, rowH = Math.min(h, headH);
    const out = outN ? jointTeeth(y0, rowH, outN, w) : null;
    const inn = inN ? jointTeeth(y0, rowH, inN, w) : null;
    let d = `M${x0},${y0} H${x1}`;
    if (out) {
      d += ` V${out.start}`;
      for (let i = 0; i < outN; i += 1) d += ` L${x1 + out.d},${out.start + (i + 0.5) * out.th} L${x1},${out.start + (i + 1) * out.th}`;
    }
    d += ` V${y1} H${x0}`;
    if (inn && inSizes?.length) {
      // 各口按给定大小自上而下叠放，余下的左缘保持平直
      const tops = inSizes.reduce((list, size) => [...list, list.at(-1) + size], [y0]);
      const end = Math.min(y1, tops.at(-1));
      // 凹口一律同一深度（不随框宽缩），框窄时只留出 4px 余量
      const dd = Math.min(JOINT_TOOTH.d, Math.max(0, w - 4));
      d += ` V${end}`;
      for (let i = inSizes.length - 1; i >= 0; i -= 1) {
        const a = tops[i], b = Math.min(y1, tops[i + 1]);
        if (b - a < 1) continue;
        d += ` L${x0 + Math.min(dd, (b - a) * 0.5)},${(a + b) / 2} L${x0},${a}`;
      }
    } else if (inn) {
      const end = inn.start + inn.th * inN;
      d += ` V${end}`;
      for (let i = inN - 1; i >= 0; i -= 1) d += ` L${x0 + inn.d},${inn.start + (i + 0.5) * inn.th} L${x0},${inn.start + i * inn.th}`;
    }
    return { d: `${d} Z`, dIn: inn?.d || 0 };
  };
  const headNotch = new Map();
  // 某段框实际画出的高度：聚焦时带尖、口的段按格数定高（与画色带处同一算法），其余为整个占行高度
  const drawnHeight = (item, interval) => {
    const band = item.band;
    const unit = DIRECT_ONLY && FOCUS_IDS && item.row0 === item.row1 ? band?.jointUnit?.[item.row0] : null;
    const hasTeeth = jointCount(item.org.id, interval.end, "out") > 0 || jointCount(item.org.id, interval.start, "in") > 0;
    if (!(unit > 0) || !hasTeeth) return item.h;
    return Math.min(item.h, jointUnits(model, item.org.id, interval) * unit + (item.staffH || 0));
  };
  const sprouts = new Map();
  // 同一色带内的并入（如秋税案并入两税案）：并入者末段画成收窄的水流弯进目标行
  const mergeOut = new Map();
  const absorbs = new Map();
  for (const link of model.links) {
    const source = itemByOrg.get(link.source);
    const target = itemByOrg.get(link.target);
    if (!source || !target || source.band !== target.band || source.band.braid || source.band.existenceOnly || source === target) continue;
    // 同一行前后相接（夏税案→两税案）是延续；只有从别的行并入的才算合并
    if (source.row0 === target.row0) continue;
    // 并成的机构本就占着来源那一行（马步军粮料院占马军、步军两行）：也是延续
    if (source.row0 >= target.row0 && source.row1 <= target.row1) continue;
    // 一分为几（粮料院分为三院、马步军粮料院复分）不是并入：各分支在自己的行上接着走
    const sameMoment = (l) => Math.abs(l.moment - link.moment) < 0.02;
    const fanOut = model.links.filter((l) => l.source === link.source && sameMoment(l) && itemByOrg.get(l.target)?.band === source.band).length;
    const fanIn = model.links.filter((l) => l.target === link.target && sameMoment(l) && itemByOrg.get(l.source)?.band === source.band).length;
    if (fanOut > 1 && fanIn === 1) continue;
    const adjacent = source.row0 === target.row1 + 1 || source.row1 === target.row0 - 1;
    mergeOut.set(`${link.source}:${link.moment.toFixed(3)}`, { target, adjacent });
    // 相邻并入：并入之后目标细带把来源那一行也占上，两条并成一条粗带
    if (adjacent) {
      if (!absorbs.has(link.target)) absorbs.set(link.target, []);
      absorbs.get(link.target).push({ moment: link.moment, row0: source.row0, row1: source.row1 });
    }
  }
  // 直属版：带内两股并一股（夏税案、秋税案并为两税案等），合并后的结果段画成一个跨两行的完整方框，
  // 结果机构自己那一行不再另画（否则它的下框正好横穿方框中间，名称压在线上）
  // 结果机构此前已在（修造案并竹木案、衣粮案并仓案）：它那一行的方框画到合并那年为止，之后交给跨两行的方框
  const laneMergeResults = new Set();
  const laneMergeCut = new Map();
  if (DIRECT_ONLY) for (const [targetId, entries] of absorbs) {
    const target = itemByOrg.get(targetId);
    if (!target?.band.lanes.length || target.band.braid) continue;
    for (const moment of new Set(entries.map((entry) => entry.moment))) {
      const result = target.org.intervals.find((span) => span.start <= moment + EPS && span.end > moment + EPS);
      if (result && result.start >= moment - EPS) laneMergeResults.add(`${targetId}:${result.start.toFixed(3)}`);
      else if (result) laneMergeCut.set(`${targetId}:${result.start.toFixed(3)}`, moment);
    }
  }
  const memberCenter = (item, moment) => {
    const incoming = (absorbs.get(item.org.id) || []).filter((entry) => entry.moment <= moment + EPS);
    const rows = [item, ...incoming.flatMap((entry) => item.band.items.filter((other) => other.row0 === entry.row0 && other.row1 === entry.row1))];
    return (Math.min(...rows.map((row) => row.y)) + Math.max(...rows.map((row) => row.y + row.h))) / 2;
  };
  const rowsY = (band, row0, row1) => ({
    y0: band.rowsTop + band.rowOff[row0] + 0.8,
    y1: band.rowsTop + band.rowOff[row1] + 0.8 + band.rowH[row1] - (ROW - STRIPE),
  });
  // 细带的颜色：机构色带内的下级为浅色细带；直接隶三司的（原诸司、库务）为机构色，其下再分的（左藏诸库等）稍浅
  const tailHighlight = defs.append("linearGradient").attr("id", "member-tail-highlight")
    .attr("x1", "0%").attr("x2", "100%");
  for (const [offset, opacity] of [[0, 0], [0.35, 0.34], [0.65, 0.34], [1, 0]]) {
    tailHighlight.append("stop").attr("offset", offset).attr("stop-color", "#f5f3ec").attr("stop-opacity", opacity);
  }
  // 按例图，层级只靠包含（下级写在上级带内或自上级带鼓出）、粗细与字号表示，不另换色；颜色留给时期（见末尾着色）
  const memberFill = () => COLOR.institution;
  // ── 层级靠嵌套表达：主带为第 1 层，带内机构第 2 层，其下级再逐层加深（直属版书脊配色下，层越深底越浅、边越细，见 CSS）；
  // 下级与上级起止重合的一端内缩 NEST_PAD，框套框看得出谁装着谁（只缩重合处，不改年份位置）
  // 按真实隶属定层：直属三司的（三部与各直属机构）为第 1 层，隶于三部的第 2 层，再下依次加一
  const depthOf = (item, seen = new Set()) => {
    if (seen.has(item.org.id)) return 2;
    seen.add(item.org.id);
    const parentIds = item.org.intervals.flatMap((span) => span.parents);
    const parent = parentIds.map((id) => itemByOrg.get(id)).find((other) => other && other.band === item.band);
    if (parent) return depthOf(parent, seen) + 1;
    return parentIds.some((id) => laneBand.get(id) === item.band && !item.band.trunk) ? 2 : 1;
  };
  // 上级在 [a, b] 时段内所在的那一段（无则 null）
  const enclosingSpan = (item, a, b) => {
    const parents = item.org.intervals.filter((span) => span.start < b && span.end > a).flatMap((span) => span.parents);
    for (const id of parents) {
      const owner = itemByOrg.get(id)?.band === item.band ? itemByOrg.get(id).org : laneBand.get(id) === item.band ? model.orgById.get(id) : null;
      const span = owner?.intervals.find((other) => other.start <= a + EPS && other.end >= b - EPS);
      if (span) return span;
    }
    return null;
  };
  for (const item of itemByOrg.values()) {
    const { org, band } = item;
    if (band.braid) continue;
    if (isUndatedMember(org)) {
      // 无自身定年证据：固定长度点线只标识机构，不把借来的显示区间画成存续色带。
      const label = itemLayer.append("g").attr("class", "band undated-member")
        .attr("data-entity-id", org.id).attr("data-virtual-node", band.virtualNodeId || null)
        .datum({ org, band, item });
      const size = fontOfItem(item);
      const left = Math.max(x(SHOWN_START), Number.isFinite(viewLeft) ? viewLeft : -Infinity) + 6;
      const cy = item.y + item.stripe / 2;
      label.append("line").attr("x1", left).attr("x2", left + 34)
        .attr("y1", cy).attr("y2", cy).attr("stroke", "#756156")
        .attr("stroke-opacity", 0.9).attr("stroke-width", 1).attr("stroke-dasharray", "1 4");
      label.append("text").attr("x", left + 50).attr("y", cy + size * 0.36)
        .attr("font-size", size).style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", COLOR.ink).text(org.title);
      continue;
    }
    let runLabeled = false;   // 相接的各段（只是隶属变化）算一段：开头写不下名字的，在其后第一个写得下的段补写
    org.intervals.forEach((interval, index) => {
      const fill = memberFill(item);
      const previous = org.intervals[index - 1];
      const x0 = x(interval.start);
      const x1 = Math.max(x0 + 2, x(interval.end));
      const y0 = item.y;
      const y1 = item.y + item.stripe;
      // 直属版：上级那一行在本行之上、家族框才罩得住本行；上级排在下方的（如后来加挂的上级）不算框内下级
      const parentItem = interval.parents.map((id) => itemByOrg.get(id))
        .find((parent) => parent && parent.band === band && (!DIRECT_ONLY || parent.row0 < item.row0));
      const parentLane = interval.parents.map((id) => laneBand.get(id)).find((parent) => parent === band);
      const contained = Boolean(parentItem || parentLane);
      const inset = contained ? 12 : 3;
      // In a family without a separate header band (e.g. 左藏库), let the
      // actual parent's surface contain its descendants as well.
      const descendants = familyDescendants(band.items, org.id, interval);
      const depth = depthOf(item);
      if (descendants.size > 1 && (!contained || DIRECT_ONLY)) {
        const maskId = `family-mask-${org.id}-${index}`;
        // 遮罩四周留出线宽余量，否则组框外沿的半条线被裁掉，框线发虚
        const mpad = 3;
        const mask = defs.append("mask").attr("id", maskId).attr("maskUnits", "userSpaceOnUse")
          .attr("x", x0 - mpad).attr("y", y0 - mpad).attr("width", Math.max(1, x1 - x0) + 2 * mpad).attr("height", band.h + 2 * mpad);
        mask.append("rect").attr("x", x0 - mpad).attr("y", y0 - mpad).attr("width", Math.max(1, x1 - x0) + 2 * mpad).attr("height", band.h + 2 * mpad).attr("fill", "white");
        // Fixed rows can interleave other families. Do not visually absorb them.
        // 只遮掉别家机构实际在场的那几段；同一行在别的年份空着时（如左藏钱库那两行 993 年前曾排给别的机构），不能整行挖空
        for (const section of familyTemporalSections(band.items, org.id, interval)) {
          for (const other of band.items.filter(entry => !section.descendants.has(entry.org.id))) {
            const otherSpan = other.org.intervals.find(span => span.start <= section.start && section.start < span.end);
            if (!otherSpan) continue;
            // 挖空的高度按那段框实际画出的高度（聚焦时带尖、口的框按格数定高，可能比整行矮）
            mask.append("rect").attr("x", x(section.start)).attr("y", other.y - 1)
              .attr("width", x(section.end) - x(section.start)).attr("height", drawnHeight(other, otherSpan) + 2).attr("fill", "black");
          }
        }
        // 有下级的机构：画一个把下级都框进去的家族框（上级本行即框顶的标题条）
        const frameIn = contained ? NEST_PAD : 0;
        const span = contained ? enclosingSpan(item, interval.start, interval.end) : null;
        const fx0 = span && Math.abs(x(span.start) - x0) < 1 ? frameIn : 0, fx1 = span && Math.abs(x(span.end) - x1) < 1 ? frameIn : 0;
        const framePath = familyPath(band, org, interval, y0, y1, {
          frame: true, leftInset: fx0, rightInset: fx1,
        });
        // 聚焦时组框照旧画完整外框（往下伸包住下级），但下伸部分不铺底色：底色只铺在上级自己那一行
        // （只剩几个相关下级时，下伸那段的底色像多出来的一块）
        const flat = DIRECT_ONLY && FOCUS_IDS;
        if (flat) {
          const headPath = familyPath(band, org, interval, y0, y1, {
            frame: true, flat: true, leftInset: fx0, rightInset: fx1,
          });
          bandLayer.append("path").attr("class", "contained-family-surface family-frame-head")
            .attr("data-depth", depth).attr("data-entity-id", org.id)
            .attr("d", headPath).attr("fill", contained ? "transparent" : fill).attr("mask", `url(#${maskId})`)
            .style("stroke", "none");
        }
        const framePathDrawn = flat ? familyPath(band, org, interval, y0, y1, {
          frame: true, box: true, leftInset: fx0, rightInset: fx1,
        }) : framePath;
        const frameNode = bandLayer.append("path").attr("class", "contained-family-surface family-contour family-frame")
          .datum({ org, interval })
          .attr("data-depth", depth).attr("data-entity-id", org.id)
          .attr("d", framePathDrawn).attr("fill", contained ? "transparent" : fill).attr("mask", `url(#${maskId})`);
        if (flat) frameNode.style("fill", "none");
      }

      const continues = previous && Math.abs(previous.end - interval.start) < EPS;
      const merge = mergeOut.get(`${org.id}:${interval.end.toFixed(3)}`);
      const mergeTarget = merge && !merge.adjacent ? merge.target : null;
      // 结束方式：相邻并入——平头接进并成的粗带，两带间的缝收拢；隔行并入——收窄流进目标；撤销——收尖；延续或随本机构终止——平头
      const flowLen = 36;
      // 撤销：按例图平头截止，不再渐隐（罢废年份见 ▲ 注记）
      const bodyEnd = mergeTarget ? Math.max(x0, x1 - flowLen) : x1;
      const g = itemLayer.append("g").attr("class", contained ? "band contained-member" : "band")
        .attr("data-depth", depth).attr("data-continues", previous && Math.abs(previous.end - interval.start) < 0.05 ? 1 : null).attr("data-virtual-node", band.virtualNodeId || null).attr("data-entity-id", org.id).datum({ org, band, item, interval });
      // 本段内的占行：并入发生后把来源行也占上
      const cuts = [interval.start, ...(absorbs.get(org.id) || []).map((entry) => entry.moment)
        .filter((moment) => moment > interval.start + EPS && moment < interval.end - EPS), interval.end].sort((a, b) => a - b);
      let firstRows = null;
      for (let index = 0; index + 1 < cuts.length; index += 1) {
        const a = cuts[index];
        const b = cuts[index + 1];
        const taken = (absorbs.get(org.id) || []).filter((entry) => entry.moment <= a + EPS);
        const row0 = contained ? item.row0 : Math.min(item.row0, ...taken.map((entry) => entry.row0));
        const row1 = contained ? item.row1 : Math.max(item.row1, ...taken.map((entry) => entry.row1));
        const fullRows = rowsY(band, row0, row1);
        // 框高按本机构自己的级别（与二级同行时不被撑高），并入他行后的粗带仍按所占各行
        let rows = row0 === item.row0 && row1 === item.row1 ? { ...fullRows, y1: Math.min(fullRows.y1, fullRows.y0 + item.h) } : fullRows;
        // 聚焦时按本段自己的尖、口数定框高（几处就几个标准框高，顶端对齐），各尖、口都是一个标准框高，与对面拼得上；
        // 行高取本行各段所需的最大值（见排行处 jointMult），本段用不满的部分空着
        const unit = DIRECT_ONLY && FOCUS_IDS && row0 === row1 ? band.jointUnit?.[row0] : null;
        // 没有尖、口的段不必对齐，照旧填满整行（免得行被同行别的段撑高时下面空出一块）
        const hasTeeth = jointCount(org.id, interval.end, "out") > 0 || jointCount(org.id, interval.start, "in") > 0;
        if (unit > 0 && hasTeeth) {
          const k = jointUnits(model, org.id, interval);
          rows = { ...rows, y1: Math.min(rows.y1, rows.y0 + k * unit + (item.staffH || 0)) };
        }
        firstRows ||= rows;
        const abutsOther = band.existenceOnly && index === 0 && band.items.some((other) =>
          other.org.id !== org.id && other.row0 === item.row0
          && other.org.intervals.some((span) => Math.abs(span.end - interval.start) < EPS));
        // 相邻实体仍共用一行，但留出窄缝，避免被读成同一实体连续存续。
        const boundaryGap = abutsOther ? Math.min(3, (bodyEnd - x0) / 4) : 0;
        const sx0 = index === 0 ? x0 + boundaryGap : x(a);
        const sx1 = index + 2 === cuts.length ? bodyEnd : x(b);
        if (contained && laneMergeResults.has(`${org.id}:${interval.start.toFixed(3)}`)) continue;   // 由下面跨两行的方框画
        const cut = contained ? laneMergeCut.get(`${org.id}:${interval.start.toFixed(3)}`) : undefined;
        let ex1 = cut != null ? Math.min(sx1, x(cut)) : sx1;
        let nx0 = sx0;
        const outer = contained ? enclosingSpan(item, a, b) : null;
        if (outer && Math.abs(x(outer.start) - nx0) < 1) nx0 += NEST_PAD;
        if (outer && Math.abs(x(outer.end) - ex1) < 1) ex1 -= NEST_PAD;
        if (ex1 - nx0 < 0.5) continue;
        const outN = DIRECT_ONLY && index + 2 === cuts.length && ex1 === sx1 ? jointCount(org.id, interval.end, "out") : 0;
        const inN = DIRECT_ONLY && index === 0 && !continues ? jointCount(org.id, interval.start, "in") : 0;
        if (outN || inN) {
          // 凹口大小取对面尖头的大小（聚焦时按标准行高换算），按来源的上下顺序叠放
          // 同一行紧挨着的来源（两框顶端对齐）排在最上，凹口正对它的尖头；远处的来源再按上下次序排在下面
          const sameRow = (source) => itemByOrg.get(source)?.row0 === item.row0 && itemByOrg.get(source)?.band === band;
          const inSizes = inN && unit > 0 ? jointInSizes(model, org.id, interval)
            .sort((p, q) => (sameRow(q.source) - sameRow(p.source)) || ((itemByOrg.get(p.source)?.y ?? 0) - (itemByOrg.get(q.source)?.y ?? 0)))
            .map((item) => item.size * unit) : null;
          const shape = jointShape(nx0, Math.max(nx0 + 1, ex1), rows.y0, rows.y1, inN, outN, rows.y1 - rows.y0 - (item.staffH || 0), inSizes);
          if (index === 0) headNotch.set(`${org.id}:${interval.start.toFixed(3)}`, shape.dIn);
          g.append("path").attr("class", "band-shape").attr("d", shape.d).attr("fill", contained ? "transparent" : fill);
        } else {
          g.append("rect").attr("x", nx0).attr("y", rows.y0).attr("width", Math.max(1, ex1 - nx0)).attr("height", Math.max(0, rows.y1 - rows.y0))
            .attr("fill", contained ? "transparent" : fill).call(openAtRoot, contained || index > 0 ? null : a);
        }
        // 中途并入后变粗的一段（如修造案并竹木案），在粗带起点重写名称
        const reFit = index > 0 ? fitItemLabel(item, org.title, sx1 - sx0 - (contained ? 28 + NEST_PAD : 8), rows.y1 - rows.y0 - 1 - (item.staffH || 0)) : null;
        if (reFit) appendLabel(textLayer, { x: sx0 + (contained ? 24 : 3), cy: contained && !item.staffH ? memberCenter(item, a) : (rows.y0 + rows.y1 - (item.staffH || 0)) / 2, fit: reFit });
      }
      if (merge?.adjacent && !contained) {
        // 两带之间的缝在并入处收拢
        const target = merge.target;
        const gapTop = target.y < y0 ? target.y + target.stripe : y1;
        const gapBottom = target.y < y0 ? y0 : target.y;
        g.append("path").attr("d", `M${x1 - 18},${(gapTop + gapBottom) / 2} L${x1},${gapTop - 0.3} L${x1},${gapBottom + 0.3} Z`)
          .attr("fill", fill);
      }
      if (mergeTarget && !contained) {
        const ty0 = mergeTarget.y + mergeTarget.stripe * 0.2;
        const ty1 = mergeTarget.y + mergeTarget.stripe * 0.8;
        const b = x1 + 4;
        g.append("path")
          .attr("d", `M${bodyEnd},${y0} C${bodyEnd + flowLen * 0.55},${y0} ${b - flowLen * 0.45},${ty0} ${b},${ty0} L${b},${ty1} C${b - flowLen * 0.45},${ty1} ${bodyEnd + flowLen * 0.55},${y1} ${bodyEnd},${y1} Z`)
          .attr("fill", fill);
      }
      // 后设的下级一律平头起笔（按例图），设立年份见 ▲ 注记
      const bandSpan = band.spans.find((span) => span.start < interval.start - 0.01 && interval.start < span.end);
      const withLane = band.lanes.some((lane) => lane.intervals.some((span) => Math.abs(span.start - interval.start) < 0.01));
      // 没有任何可定时刻的记载（如衣料案只有“宋代（未载具体年月）”），视为时间未载
      const undated = isUndatedMember(org);
      if (bandSpan && !withLane && !continues && !linkTargets.has(`${org.id}:${interval.start.toFixed(3)}`)) {
        const key = `${band.key}|${interval.start.toFixed(3)}`;
        if (!sprouts.has(key)) sprouts.set(key, { band, moment: interval.start, x0, items: [] });
        sprouts.get(key).items.push(item);
      }
      const labelText = org.title;
      const family = LEVEL_FONT_FAMILY;
      const staffCut = item.staffH || 0;   // 框内底部是编制行，名称写在上部
      const labelCy = contained && !staffCut ? memberCenter(item, interval.start) : ((firstRows?.y0 ?? y0) + (firstRows?.y1 ?? y1) - staffCut) / 2;
      const labelH = (firstRows ? firstRows.y1 - firstRows.y0 : y1 - y0) - 1 - staffCut;
      // 三司带下缘鼓出的（左计司、右计司）：名称在鼓出部分里居中，避开两头的斜坡
      if (band.trunk && !continues) {
        const fit = fitItemLabel(item, labelText, x1 - x0 - 8, labelH);
        if (fit) appendLabel(textLayer, { x: (x0 + x1) / 2, cy: labelCy, fit, anchor: "middle", family });
      } else if (!continues || !runLabeled) {
        if (!continues) runLabeled = false;
        // 本机构紧接着的各段（只是隶属变化）连成一段算：本段短而整条够长的，名称照常写在带内（各段分格画的不跨格）
        let runEnd = interval.end;
        for (const span of org.intervals) if (span.start > interval.start && Math.abs(span.start - runEnd) < 0.05) runEnd = span.end;
        const runX = x(runEnd);
        const notch = headNotch.get(`${org.id}:${interval.start.toFixed(3)}`) || 0;
        const startX = x0 + (contained && linkTargets.has(`${org.id}:${interval.start.toFixed(3)}`) ? Math.max(inset, 24) : inset + notch);
        // 直属版各段画成整框（末端不收窄流入），可写到框的右缘
        const boxEnd = DIRECT_ONLY ? x1 : bodyEnd;
        const fit = fitItemLabel(item, labelText, (contained ? boxEnd - NEST_PAD : Math.max(boxEnd, runX)) - startX - 4, labelH);
        if (fit) {
          appendLabel(textLayer, { x: startX, cy: labelCy, fit, family, fill: undated ? COLOR.ink : null }); runLabeled = true;
          if (!labelRightOf.has(org.id)) {
            labelRightOf.set(org.id, startX + d3.max(fit.lines, (line) => textWidth(line, fit.size)));
            labelMidOf.set(org.id, labelCy);
          }
        }
      }
    });
  }

  // ── 编制：选中机构框内底部的编制行；全图在各机构员额变化处标 ◆（悬停看变化）
  if (DIRECT_ONLY) {
    const staffLayer = textLayer.append("g").attr("class", "staff-layer");
    const boxesOf = (org) => {
      const item = itemByOrg.get(org.id);
      if (item && !item.band.braid) {
        const full = rowsY(item.band, item.row0, item.row1);
        const rows = { ...full, y1: Math.min(full.y1, full.y0 + item.h) };
        return { spans: org.intervals, bottom: rows.y1, staffTop: item.staffRows ? rows.y1 - item.staffH + 4 : null, rows: item.staffRows };
      }
      const band = laneBand.get(org.id);
      if (band && !band.trunk) return { spans: org.intervals, bottom: band.y + band.h, staffTop: band.staffRows ? band.y + band.staffOff : null, rows: band.staffRows };
      // 选中的根机构：编制行展开在顶部主带之下
      if (rootSelected === org && rootStaffRows.length) {
        const top = ROOT_STRIP_GEOMETRY.STRIP_TOP + ROOT_STRIP_GEOMETRY.STRIP_H + 4;
        return { spans: org.intervals.filter((span) => !span.displayOnly), bottom: top + staffHeightOf(rootStaffRows), staffTop: top, rows: rootStaffRows };
      }
      return null;
    };
    const diamond = (g, px, py, size = 3.5) => g.append("path")
      .attr("d", `M${px},${py - size} L${px + size},${py} L${px},${py + size} L${px - size},${py} Z`).attr("fill", NOTE_INK.staffDate);
    for (const org of model.orgs) {
      if (!(model.staffByOrg.get(org.id) || []).length) continue;
      const box = boxesOf(org);
      if (!box) continue;
      const inBox = (moment) => box.spans.some((span) => span.start - EPS <= moment && moment < span.end - EPS);
      if (box.rows) {
        // 展开的编制行：职位名与员额写在段内，员额变化处段首标 ◆；吏用虚线框。
        // ◆、■ 统一画在本机构各条带之上（相接的后一段条带从接缝起画，否则会盖住接缝上的标记）
        const markLayer = staffLayer.append("g").attr("class", "staff-row staff-marks").attr("data-entity-id", org.id);
        // 编制格的确定程度与色带同一编码：可能淡化并加虚线上下边，推定、弱推定淡化；格内文字不受影响。
        const STAFF_ALPHA = { possible: 0.35, presumed: 0.55, weak: 0.2 };
        let staffMaskCount = 0;
        const styleStaffExistence = (host, cell, row, cx0, cx1, cy, ch) => {
          const parts = (row.existence || []).filter((part) => part.state !== "certain" && x(part.end) > cx0 && x(part.start) < cx1);
          if (!parts.length || measureOnly) return;
          const id = `staff-existence-${org.id}-${staffMaskCount += 1}`;
          const mask = defs.append("mask").attr("id", id).attr("maskUnits", "userSpaceOnUse")
            .attr("x", cx0 - 2).attr("y", cy - 2).attr("width", cx1 - cx0 + 4).attr("height", ch + 4);
          mask.append("rect").attr("x", cx0 - 2).attr("y", cy - 2).attr("width", cx1 - cx0 + 4).attr("height", ch + 4).attr("fill", "#fff");
          for (const part of parts) {
            const level = Math.round(255 * STAFF_ALPHA[part.state]);
            const px0 = Math.max(cx0 - 2, x(part.start)), px1 = Math.min(cx1 + 2, x(part.end));
            mask.append("rect").attr("x", px0).attr("y", cy - 2).attr("width", Math.max(0, px1 - px0)).attr("height", ch + 4)
              .attr("fill", `rgb(${level},${level},${level})`);
            if (part.state !== "possible") continue;
            const dx0 = Math.max(cx0, x(part.start)), dx1 = Math.min(cx1, x(part.end));
            for (const ly of [cy, cy + ch]) {
              host.append("line").attr("class", "staff-existence-dash").attr("x1", dx0).attr("x2", dx1).attr("y1", ly).attr("y2", ly)
                .attr("stroke", COLOR.ink).attr("stroke-width", 0.8).attr("stroke-dasharray", "3 2").style("pointer-events", "none");
            }
          }
          cell.attr("mask", `url(#${id})`);
        };
        box.rows.forEach((row, index) => {
          const top = box.staffTop + index * STAFF_LINE;
          // 分组小标题（官员、吏员）：写在机构各段的起点，不画条带
          if (row.header) {
            for (const span of box.spans) {
              const a = span.start, b = span.end;
              if (!(b > a) || x(b) - x(a) < 2 * NEST_PAD + 20) continue;
              staffLayer.append("text").attr("class", "staff-header").attr("data-entity-id", org.id)
                .attr("x", x(a) + NEST_PAD + 3).attr("y", top + 9.5).attr("font-size", TYPE.note).attr("font-weight", 700)
                .attr("fill", NOTE_INK.staffDate).text(row.name);
            }
            return;
          }
          for (const segment of row.segments) for (const span of box.spans) {
            // 段首 ◆（置、复置、员额增减）、段尾 ■（罢，编制金的实心小方块），悬停看是什么变化，点击与左栏联动
            // 只标这个官自己的变化：段首“置、复”或员额增减，段尾“罢”，用朱红短竖线加小字；
            // 随机构一同设、罢、复置的不标，色带的起止已经说明。
            const ownStart = segment.startChange && !/^随机构/.test(segment.startChange) ? segment.startChange : null;
            const ownEnd = segment.endChange && !/^随机构/.test(segment.endChange) ? segment.endChange : null;
            const quotaChange = ownStart?.match(/(\S+→\S+员)$/)?.[1] ?? null;
            const startTag = !ownStart ? "" : quotaChange ? "" : /^复置/.test(ownStart) ? "复" : "置";
            const drawStaffMarks = (_row, x0, x1, a, b) => {
              const host = markLayer;
              // 起（置、复）：细竖线顶端一面向右小旗，呼应 ▲ 始置；员额增减：只画细竖线；止（罢）：粗竖杠，呼应机构终止竖杠
              const tick = (tx, moment, text, ids, kind) => {
                const mark = host.append("g").attr("class", "staff-mark").attr("data-mark", kind);
                mark.append("rect").attr("x", tx - 4).attr("y", top - 2).attr("width", 8).attr("height", STAFF_LINE + 1).attr("fill", "transparent");
                if (kind === "end") {
                  mark.append("rect").attr("x", tx - 1.6).attr("y", top - 2).attr("width", 3.2).attr("height", STAFF_LINE + 1).attr("fill", ON_BAND.date);
                } else {
                  mark.append("line").attr("x1", tx).attr("x2", tx).attr("y1", top - 1).attr("y2", top + STAFF_LINE - 2)
                    .attr("stroke", ON_BAND.date).attr("stroke-width", 1.2);
                  if (kind === "start") mark.append("path").attr("d", `M${tx},${top - 2.5} L${tx + 5},${top} L${tx},${top + 2.5} Z`).attr("fill", ON_BAND.date);
                }
                mark.append("title").text(`${Math.floor(moment + EPS)}年 ${text}`);
                bindEventLink(mark, org.id, ids, moment);
              };
              if (ownStart && Math.abs(a - segment.start) < EPS) {
                tick(x0, segment.start, ownStart, { timepointIds: segment.startTimepointIds || [], relationIds: segment.startRelationIds || [] }, quotaChange ? "quota" : "start");
              }
              if (ownEnd && Math.abs(b - segment.end) < EPS) {
                tick(x1, segment.end, ownEnd, { timepointIds: segment.endTimepointIds || [], relationIds: segment.endRelationIds || [] }, "end");
              }
            };
            const segmentIndex = row.segments.indexOf(segment);
            const geometry = staffSegmentGeometry(segment, span, x, NEST_PAD + 2, 2, {
              joinStart: Math.abs((row.segments[segmentIndex - 1]?.end ?? -Infinity) - segment.start) < EPS,
              joinEnd: Math.abs((row.segments[segmentIndex + 1]?.start ?? Infinity) - segment.end) < EPS });
            if (!geometry) {
              // 段窄得画不下（如咸平六年先后两条复置记载之间只隔几个月），变化标记仍画在它的起止处
              const a = Math.max(segment.start, span.start), b = Math.min(segment.end, span.end);
              if (b > a) {
                const mx = Math.min(x(a) + NEST_PAD + 2, x(span.end) - NEST_PAD - 2);
                drawStaffMarks(staffLayer.append("g").attr("class", "staff-row").attr("data-entity-id", org.id), mx, mx, a, b);
              }
              continue;
            }
            const { start: a, end: b, x0, x1 } = geometry;
            const g = staffLayer.append("g").attr("class", "staff-row").attr("data-entity-id", org.id);
            const name = segment.name ?? row.name;
            g.style("pointer-events", "all")
              .on("click.staff", (event) => event.stopPropagation());
            const cell = g.append("rect").attr("x", x0).attr("y", top).attr("width", x1 - x0).attr("height", STAFF_LINE - 3)
              .attr("class", "staff-cell");
            styleStaffExistence(g, cell, row, x0, x1, top, STAFF_LINE - 3);
            const quota = segment.displayQuota ?? (segment.quota == null ? "" : ` ${segment.quota}员`);
            const showEnd = ownEnd && Math.abs(b - segment.end) < EPS;
            const showStart = Math.abs(a - segment.start) < EPS;
            const tagW = (t) => (t ? textWidth(t, 9) + 3 : 0);
            const endW = showEnd ? tagW("罢") + 2 : 0;
            const room = x1 - x0 - 6 - endW;
            const lead = showStart ? startTag : "";
            const trail = showStart && quotaChange ? ` ${quotaChange}` : "";
            const body = trail ? name : `${name}${quota}`;
            // 依次退让：全称加员额 → 只写官名 → 只留变化小字 → 不写
            let text = [body, name, quota.trim()].find((t) => t && tagW(lead) + textWidth(t, 11) + (trail ? tagW(trail) : 0) <= room) ?? "";
            if (!text && row.summary) {   // 合并行写不下就截断加“…”，全文见悬停
              for (let n = name.length - 1; n > 1 && !text; n -= 1) if (tagW(lead) + textWidth(`${name.slice(0, n)}…`, 11) <= room) text = `${name.slice(0, n)}…`;
            }
            const label = g.append("text").attr("class", "staff-text").attr("x", x0 + 3).attr("y", top + 9.5).attr("font-size", 11);
            const fullText = `${name}${quota}`;
            let expandedLabel = null;
            const closeLabel = () => {
              expandedLabel?.remove(); expandedLabel = null;
              label.style("visibility", null);
            };
            const revealLabel = () => {
              // 编制格保留当前行位；机构高亮由统一的指针处理负责。
              if (DIRECT_ONLY) pauseHoverReorder(org.id);
              if (text === fullText || expandedLabel) return;
              hideTooltip();
              // 只展开这一行的文字，不改变表示年代的原始编制条带。
              const maxWidth = Math.max(20, width - right - plotLeft - 6);
              const lines = [];
              let line = "";
              for (const char of fullText) {
                if (line && textWidth(line + char, 11) > maxWidth - 6) { lines.push(line); line = ""; }
                line += char;
              }
              if (line) lines.push(line);
              const revealWidth = Math.min(maxWidth, Math.max(...lines.map(value => textWidth(value, 11))) + 6);
              const left = Math.max(plotLeft, Math.min(x0, width - right - revealWidth));
              const revealTop = Math.max(TOP_TRIM, Math.min(top - 1, axisY - lines.length * STAFF_LINE));
              expandedLabel = root.append("g").attr("class", "overlay-layer staff-inline-reveal").style("pointer-events", "none");
              const local = g.node().getCTM(), parent = root.node().getCTM();
              if (local && parent) {
                const matrix = parent.inverse().multiply(local);
                expandedLabel.attr("transform", `matrix(${matrix.a} ${matrix.b} ${matrix.c} ${matrix.d} ${matrix.e} ${matrix.f})`);
              }
              label.style("visibility", "hidden");
              expandedLabel.append("rect").attr("x", left).attr("y", revealTop)
                .attr("width", revealWidth).attr("height", lines.length * STAFF_LINE)
                .attr("fill", "#fffefb");
              const full = expandedLabel.append("text").attr("class", "staff-text").attr("font-size", 11);
              lines.forEach((line, index) => full.append("tspan").attr("x", left + 3)
                .attr("y", revealTop + 10.5 + index * STAFF_LINE).text(line));
            };
            if (DIRECT_ONLY) hoverDetails.set(g.node(), { enter: revealLabel, leave: closeLabel });
            else g.on("mouseenter.staff", revealLabel).on("mouseleave.staff", closeLabel);

            // 编制变化：段首“置、复”或员额增减写在官名前后，段尾写“罢”，都用朱红小字
            const fits = (t) => tagW(t) <= room;
            const showLead = lead && fits(lead);
            if (showLead) label.append("tspan").attr("font-size", 9).attr("font-weight", 700).attr("fill", ON_BAND.date).text(lead);
            if (text) label.append("tspan").attr("dx", showLead ? 3 : 0).text(text);
            if (trail && tagW(lead) + textWidth(text, 11) + tagW(trail) <= room) {
              label.append("tspan").attr("font-size", 9).attr("font-weight", 700).attr("fill", ON_BAND.date).text(trail);
            }
            const endInside = showEnd && x1 - x0 > tagW("罢") + 6;
            if (endInside) {
              g.append("text").attr("class", "staff-end-tag").attr("x", x1 - 3).attr("y", top + 9.5).attr("text-anchor", "end")
                .attr("font-size", 9).attr("font-weight", 700).attr("fill", ON_BAND.date).text("罢");
            }
            // 格子太窄写不下的“置、复、罢”：挪到格子外本行空着的地方，起写在格前、罢写在格后；
            // 一边放不下就和另一个并写到另一边（如“复 罢”），都放不下只留竖线，悬停看详情
            const missStart = showStart && lead && !showLead ? lead : "";
            const missEnd = showEnd && !endInside ? "罢" : "";
            if (missStart || missEnd) {
              const prevSeg = row.segments[segmentIndex - 1], nextSeg = row.segments[segmentIndex + 1];
              const leftRoom = (x0 - 4) - Math.max(x(span.start) + NEST_PAD, prevSeg ? x(prevSeg.end) + 4 : -Infinity);
              const rightRoom = Math.min(x(span.end) - NEST_PAD, nextSeg ? x(nextSeg.start) - 4 : Infinity) - (x1 + 4);
              const put = (t, side) => g.append("text").attr("class", "staff-end-tag").attr("x", side === "left" ? x0 - 4 : x1 + 4)
                .attr("y", top + 9.5).attr("text-anchor", side === "left" ? "end" : "start")
                .attr("font-size", 9).attr("font-weight", 700).attr("fill", ON_BAND.date).text(t);
              const both = [missStart, missEnd].filter(Boolean).join(" ");
              const startOk = missStart && tagW(missStart) <= leftRoom, endOk = missEnd && tagW(missEnd) <= rightRoom;
              if ((!missStart || startOk) && (!missEnd || endOk)) {
                if (missStart) put(missStart, "left");
                if (missEnd) put(missEnd, "right");
              } else if (tagW(both) <= rightRoom) put(both, "right");
              else if (tagW(both) <= leftRoom) put(both, "left");
              else if (startOk) put(missStart, "left");
              else if (endOk) put(missEnd, "right");
            }
            // 这个官自己的变化：段首、段尾画朱红短竖线，悬停看是什么变化
            drawStaffMarks(g, x0, x1, a, b);
          }
        });
        markLayer.raise();
        continue;
      }
      // 全图：凡有编制变化（含随机构设置、罢、复置的新增编制）都在框下缘内侧标一条短竖线，同一刻几处变化并成一个；
      // 落在段首、段尾的（随机构设、罢）标在框内侧 2px，不压框线
      const atEdge = (moment) => box.spans.some((span) => Math.abs(span.end - moment) < 0.05);
      const changes = d3.group(staffRowsOf(model, org).flatMap((row) => row.changes)
        .filter((change) => inBox(change.moment) || atEdge(change.moment)), (change) => change.moment.toFixed(2));
      // 聚焦的机构：框底画一条编制细轨，变化处放菱形——实心◆编制自身增减，空心◇随机构设罢复置；
      // 同一刻几项合成一个；轨线两端让开尖头、凹口；悬停看说明，点菱形在框内展开编制行
      if (FOCUS_IDS?.has(org.id)) {
        const item = itemByOrg.get(org.id);
        const spanBottom = (span) => (item ? Math.min(box.bottom, item.y + drawnHeight(item, span)) : box.bottom);
        const railY = (span) => spanBottom(span) - 6;
        const INSET = JOINT_TOOTH.d + 3;
        const rail = staffLayer.append("g").attr("class", "staff-rail").attr("data-entity-id", org.id);
        for (const span of box.spans.filter((item) => !item.displayOnly)) {
          const a = x(span.start) + INSET, b = x(span.end) - INSET;
          if (b - a > 2) rail.append("line").attr("x1", a).attr("x2", b).attr("y1", railY(span)).attr("y2", railY(span))
            .attr("stroke", "#b4b2a9").attr("stroke-width", 0.8).attr("stroke-dasharray", "2 2").style("pointer-events", "none");
        }
        for (const list of changes.values()) {
          const m = list[0].moment;
          const span = box.spans.find((item) => item.start - EPS <= m && m <= item.end + 0.05) || box.spans[0];
          const mx = Math.max(x(span.start) + INSET, Math.min(x(span.end) - INSET, x(m)));
          const my = railY(span);
          const own = list.some((change) => !/^随机构/.test(change.text));
          const g = staffLayer.append("g").attr("class", "staff-change staff-diamond").attr("data-entity-id", org.id)
            .attr("role", "button").attr("tabindex", 0).style("cursor", "pointer").style("pointer-events", "all");
          g.append("rect").attr("x", mx - 6).attr("y", my - 6).attr("width", 12).attr("height", 12).attr("fill", "transparent");
          const shape = g.append("path").attr("d", `M${mx},${my - 4} L${mx + 4},${my} L${mx},${my + 4} L${mx - 4},${my} Z`)
            .attr("fill", own ? NOTE_INK.staffDate : "#fffdf8").attr("stroke", NOTE_INK.staffDate).attr("stroke-width", own ? 0 : 1.1);
          const html = `<h3>${Math.floor(m + EPS)} 年 · ${escapeHtml(org.title)}编制</h3>`
            + list.map((change) => `<div class="tip-note">${/^随机构/.test(change.text) ? "◇" : "◆"} ${escapeHtml(change.text)}</div>`).join("")
            + `<div class="hint">点菱形在框内展开编制行</div>`;
          g.on("mouseenter", (event) => { shape.attr("transform", `translate(${mx},${my}) scale(1.25) translate(${-mx},${-my})`).attr("stroke", "#351704").attr("stroke-width", 1.2); showTooltip(event, html); })
            .on("mousemove", (event) => showTooltip(event, html))
            .on("mouseleave", () => { shape.attr("transform", null).attr("stroke", NOTE_INK.staffDate).attr("stroke-width", own ? 0 : 1.1); hideTooltip(); })
            // 按下即生效：按下后图会重绘、菱形被替换，松开时的点击会落到空白处，故屏蔽随后这一次空白点击
            .on("mousedown", (event) => event.stopPropagation())
            .on("click", (event) => event.stopPropagation())
            .on("pointerdown", (event) => {
              if (event.button !== 0) return;
              event.stopPropagation();
              event.preventDefault();
              hideTooltip();
              ignoreBlankClickUntil = performance.now() + 800;
              if (sideState.selected !== org.id) { sideState.staffOpen = true; document.getElementById("side-staff")?.classList.add("is-on"); selectOrg(org.id); }
              else toggleStaff();
            });
        }
        continue;
      }
      for (const list of changes.values()) {
        const g = staffLayer.append("g").attr("class", "staff-change").attr("data-entity-id", org.id);
        g.append("title").text(`${Math.floor(list[0].moment + EPS)}年 ${org.title}：${list.map((change) => change.text).join("；")}`);
        // 折叠时只示意“这一年编制有变化”，不分置、罢、员额：下边线内侧一条朱红短竖线，具体变化见悬停或展开
        const m = list[0].moment;
        const span = box.spans.find((item) => item.start - EPS <= m && m <= item.end + 0.05);
        const mx = span ? Math.max(x(span.start) + 2, Math.min(x(span.end) - 2, x(m))) : x(m);
        const mark = g.append("g").attr("class", "staff-mark");
        mark.append("rect").attr("x", mx - 3).attr("y", box.bottom - 9).attr("width", 6).attr("height", 9).attr("fill", "transparent");
        mark.append("line").attr("x1", mx).attr("x2", mx).attr("y1", box.bottom - 7).attr("y2", box.bottom - 1.5)
          .attr("stroke", ON_BAND.date).attr("stroke-width", 1.4);
        bindEventLink(g, org.id, { timepointIds: [...new Set(list.flatMap((change) => change.timepointIds || []))],
          relationIds: [...new Set(list.flatMap((change) => change.relationIds || []))] }, list[0].moment);
      }
    }
  }

  // 直属版：彻底废置的机构，末端画“机构终止”竖杠（#563905 粗竖线，略高出色带）
  if (DIRECT_ONLY) {
    for (const item of itemByOrg.values()) {
      if (isUndatedMember(item.org) || !item.band.virtualNodeId || !permanentlyAbolished(model, item.org)) continue;
      const end = x(Math.max(...item.org.intervals.map((span) => span.end)));
      itemLayer.append("rect").attr("class", "abolish-end").attr("x", end - 2).attr("y", item.y - 1.5)
        .attr("width", 4).attr("height", item.stripe + 3).attr("fill", "#563905")
        .append("title").text(`${item.org.title}：彻底废置`);
    }
  }

  // Rebuild each real internal merge as positive ribbon geometry. Its
  // sources have independent surfaces carrying the existing labels, and
  // share a single filled cross-section only at the recorded merge date.
  for (const [targetId, entries] of absorbs) {
    const target = itemByOrg.get(targetId);
    const band = target?.band;
    if (!band?.lanes.length || band.braid) continue;
    for (const moment of [...new Set(entries.map((entry) => entry.moment))]) {
      const incoming = entries.filter((entry) => entry.moment === moment);
      const row0 = Math.min(target.row0, ...incoming.map((entry) => entry.row0));
      const row1 = Math.max(target.row1, ...incoming.map((entry) => entry.row1));
      const sources = band.items.filter((item) => item.row0 >= row0 && item.row1 <= row1
        && item.org.intervals.some((span) => span.start < moment && span.end >= moment - EPS));
      const result = target.org.intervals.find((span) => span.start <= moment + EPS && span.end > moment + EPS);
      if (sources.length !== 2 || !result) continue;
      sources.sort((a, b) => a.y - b.y);
      const start = Math.max(...sources.map((item) => item.org.intervals.find((span) => span.start < moment && span.end >= moment - EPS).start));
      const left = x(start), join = x(moment), end = x(result.end);
      const top = sources[0].y, bottom = sources[1].y + sources[1].h;
      const center = (top + bottom) / 2;
      const transition = Math.min(44, (join - left) * .3);
      const bend = join - transition;
      const gapY = (sources[0].y + sources[0].h + sources[1].y) / 2;
      const gapStart = left + Math.min(12, (join - left) * .1);
      const gapShoulder = gapStart + Math.min(20, (join - gapStart) * .2);
      if (!DIRECT_ONLY) itemLayer.append("path").attr("class", "merge-group-space")
        .attr("d", `M${gapStart},${gapY} C${gapStart + 8},${gapY} ${gapShoulder - 8},${gapY - 1.5} ${gapShoulder},${gapY - 1.5} H${join} V${gapY + 1.5} H${gapShoulder} C${gapShoulder - 8},${gapY + 1.5} ${gapStart + 8},${gapY} ${gapStart},${gapY} Z`)
        .attr("fill", "url(#member-tail-highlight)").style("pointer-events", "none");
      for (const [index, source] of DIRECT_ONLY ? [] : sources.entries()) {
        const upper = index === 0;
        const a = upper ? top : source.y + 1;
        const b = upper ? source.y + source.h - 1 : bottom;
        const toTop = upper ? top : center;
        const toBottom = upper ? center : bottom;
        const d = `M${left},${a} H${bend} C${bend + transition * .55},${a} ${join - transition * .45},${toTop} ${join},${toTop} L${join},${toBottom} C${join - transition * .45},${toBottom} ${bend + transition * .55},${b} ${bend},${b} H${left} Z`;
        itemLayer.append("path").attr("class", "band merge-source-surface")
          .datum({org: source.org, band, item: source}).attr("d", d).attr("fill", COLOR.institution);
      }
      itemLayer.append("rect").attr("class", "band merge-result-surface")
        .datum({org: target.org, band, item: target})
        .attr("x", join - .3).attr("y", top).attr("width", end - join + .3).attr("height", bottom - top)
        .attr("fill", DIRECT_ONLY ? "transparent" : COLOR.institution)
        .attr("stroke", DIRECT_ONLY ? "#918069" : null).attr("stroke-width", DIRECT_ONLY ? 0.8 : null);
      // 结果机构此前已在的（修造案、衣粮案），名称原只写在它原来那一行的开头：在跨两行的方框里再写一次
      const resultFit = DIRECT_ONLY && result.start < moment - EPS ? fitItemLabel(target, target.org.title, end - join - 16, bottom - top - 2) : null;
      if (resultFit) appendLabel(textLayer, { x: join + 12, cy: center, fit: resultFit });

    }
  }

  // Separate adjacent active members, not only members that eventually merge.
  // Coalesce uninterrupted boundaries so unrelated events do not restart a seam.
  // 直属版不画行间接缝高光（看上去像一条线穿过合并后的方框）
  for (const band of DIRECT_ONLY ? [] : bands.filter((entry) => entry.lanes.length && !entry.braid && !entry.trunk)) {
    const members = band.items.filter((item) => !isUndatedMember(item.org));
    const cuts = [...new Set(members.flatMap((item) => item.org.intervals.flatMap((span) => [span.start, span.end])))].sort((a, b) => a - b);
    const boundaries = new Map();
    for (let i = 0; i + 1 < cuts.length; i++) {
      const a = cuts[i], b = cuts[i + 1], moment = (a + b) / 2;
      const active = members.filter((item) => item.org.intervals.some((span) => span.start <= moment && moment < span.end)).sort((u, v) => u.y - v.y);
      for (let j = 0; j + 1 < active.length; j++) {
        const upper = active[j], lower = active[j + 1];
        // Existing source geometry owns the seam that closes at its merge.
        const lowerSpan = lower.org.intervals.find((span) => span.start <= moment && moment < span.end);
        const outgoing = lowerSpan && mergeOut.get(`${lower.org.id}:${lowerSpan.end.toFixed(3)}`);
        if (outgoing?.adjacent && outgoing.target.row0 === upper.row0) continue;
        const edge = 2 * memberCenter(upper, moment) - upper.y;
        const seamY = (edge + lower.y) / 2;
        if (edge > lower.y + 1) continue;
        const key = `${upper.org.id}:${lower.org.id}:${seamY}`;
        if (!boundaries.has(key)) boundaries.set(key, []);
        const spans = boundaries.get(key), last = spans.at(-1);
        if (last && Math.abs(last.b - a) < EPS) last.b = b;
        else spans.push({a, b, y: seamY});
      }
    }
    for (const spans of boundaries.values()) for (const span of spans) {
      const left = x(span.a) + 12, right = x(span.b) - 8;
      if (right - left < 20) continue;
      const taper = Math.min(18, (right - left) / 4), y = span.y;
      itemLayer.append("path").attr("class", "member-boundary-seam")
        .attr("d", `M${left},${y} C${left + taper / 2},${y} ${left + taper / 2},${y - 1.5} ${left + taper},${y - 1.5} H${right - taper} Q${right},${y - 1.5} ${right},${y} Q${right},${y + 1.5} ${right - taper},${y + 1.5} H${left + taper} C${left + taper / 2},${y + 1.5} ${left + taper / 2},${y} ${left},${y} Z`)
        .attr("fill", "url(#member-tail-highlight)").style("pointer-events", "none");
    }
  }

  // ── 上级暂不设立期间（总计司时期三部不设）下级的记载中断：辞典并未载诸案被撤，
  // 用虚线细条连起前后两段，并注明“隶属未载”，不把它们硬挂到左计或右计之下
  const gapNoted = new Set();
  for (const item of itemByOrg.values()) {
    const { org, band } = item;
    if (band.braid || band.trunk || !band.lanes.length || isUndatedMember(org)) continue;
    org.intervals.forEach((interval, index) => {
      const previous = org.intervals[index - 1];
      if (!previous) return;
      const gap = interval.start - previous.end;
      // 只处理三司改称总计司、三部暂不设的那一段；机构自身废罢又复置（如开拆司 1075 年）不算
      const mid = (previous.end + interval.start) / 2;
      const underRenamedTrunk = trunk.lanes.slice(1).some((lane) => lane.intervals.some((span) => span.start <= mid && mid < span.end));
      if (gap < 0.01 || gap > 2 || !underRenamedTrunk) return;
      const gx0 = x(previous.end);
      const gx1 = x(interval.start);
      itemLayer.append("rect").attr("class", "parent-gap").attr("x", gx0 + 0.5).attr("y", item.y + 0.5)
        .attr("width", Math.max(1, gx1 - gx0 - 1)).attr("height", item.stripe - 1)
        .attr("fill", COLOR.institution).attr("fill-opacity", 0.1)
        .attr("stroke", COLOR.institution).attr("stroke-opacity", 0.6).attr("stroke-dasharray", "4 3").attr("stroke-width", 0.8)
        .style("pointer-events", "none");
      // 同一带同一道缝只写一次（各下级止年略有先后，按复起之年认作同一道缝）
      const key = `${band.key}|${Math.round(interval.start)}`;
      if (gapNoted.has(key)) return;
      gapNoted.add(key);
      // 缝里写得下才写（写不下由虚线框示意，悬停详情里有记载）；用墨色，浅色配色下色带色几近透明
      if (gx1 - gx0 < textWidth("诸案存废未载", 10) + 4) return;
      textLayer.append("text").attr("x", (gx0 + gx1) / 2).attr("y", band.y + band.titleH / 2 + 12 * 0.36)
        .attr("text-anchor", "middle").attr("font-size", 10).attr("fill", COLOR.ink).text("诸案存废未载");
    });
  }

  const externalLayer = root.append("g").attr("class", "external-endpoint-layer overlay-layer");
  const showDestinations = id => {
    externalLayer.selectAll('*').remove();
    if (!DIRECT_ONLY || id == null) return;
    const item = itemByOrg.get(Number(id));
    if (!item) return;
    const records = (model.externalEndpointGroups?.get(Number(id)) || []).filter(record => record.direction === 'outgoing');
    let destinationOffset = 0;
    for (const record of records) {
      // 终止点与机构终止竖杠使用同一纪年，不能取最长段或视窗裁边。
      const end = Math.max(...item.org.intervals.map(span => span.end));
      if (!Number.isFinite(end) || end < shownRange[0] || end > shownRange[1]) continue;
      const px = x(end) + 8;
      // 年份轴右侧至详情栏之间的留白同样可用；文字绝不向左压回条带。
      const room = width - px - 4;
      if (room < 18) continue;
      const prefix = '去向：';
      const fullLabel = `→ ${record.externalTitle}`;
      // 按实际屏幕缩放控制字号，完整保留名称，空间不足只换行。
      const screenScale = Math.abs(root.node().getScreenCTM()?.a || 1);
      const font = Math.min(10, 14 / screenScale);
      const lineHeight = font * 1.5;
      const lines = [];
      let line = '';
      for (const char of fullLabel) {
        if (line && textWidth(line + char, font) > room) { lines.push(line); line = ''; }
        line += char;
      }
      if (line) lines.push(line);
      const labelWidth = Math.max(...lines.map(line => textWidth(line, font)));
      const py = item.y + rowShift(item.y) + item.stripe / 2 + font * .36 + destinationOffset;
      const labelHeight = lines.length * lineHeight;
      destinationOffset += labelHeight + 5;
      const group = externalLayer.append('g').attr('class', 'external-endpoint-badge')
        .attr('data-entity-id', item.org.id).attr('data-relation-id', record.id)
        .attr('data-external-id', record.externalId).attr('role', 'button').attr('tabindex', 0)
        .attr('aria-label', `${item.org.title}，${fullLabel}，查看关系原文`);
      group.append('rect').attr('class', 'destination-paper')
        .attr('x', px - 2).attr('y', py - font).attr('width', labelWidth + 4).attr('height', labelHeight + 2);
      const text = group.append('text').attr('x', px).attr('y', py).attr('font-size', font)
        .attr('fill', COLOR.ink).style('font-family', LEVEL_FONT_FAMILY);
      lines.forEach((line, index) => text.append('tspan').attr('x', px).attr('dy', index ? lineHeight : 0).text(line));
      const evidence = record.evidence || record.relation;
      const quotes = evidence.citations || record.relation.citations || [];
      const quotation = evidence.quotation || record.relation.quotation || '';
      const html = `<h3>${escapeHtml(record.sourceTitle)} → ${escapeHtml(record.targetTitle)}</h3>`
        + `<div>${escapeHtml(prefix + record.externalTitle)}</div>`
        + `<div>来源纪年：${escapeHtml(record.relation.sourceTime?.raw_time || record.relation.time || '未载')}</div>`
        + `<div>目标纪年：${escapeHtml(record.relation.targetTime?.raw_time || '未载')}</div>`
        + `<blockquote>${escapeHtml(quotation || '引文待加载')}</blockquote>`
        + quotes.map(q => `<div class="muted">${escapeHtml(q.citation || '')}</div>`).join('')
        + '<div class="hint">点击在详情栏核对原文</div>';
      hoverDetails.set(group.node(), {
        enter: event => showTooltip(event, html, 'destination'),
        move: event => showTooltip(event, html, 'destination'),
        leave: hideTooltip,
      });
      const activate = event => {
        event.stopPropagation(); event.preventDefault(); hideTooltip();
        if (EMBED) window.parent.postMessage({ type: 'sansi:external-relation', id: record.id,
          source: record.source, target: record.target }, window.location.origin);
        else openDrawer(model, item.org);
      };
      group.on('click', activate).on('keydown', event => { if (event.key === 'Enter' || event.key === ' ') activate(event); });
  }
    externalLayer.raise();
  };

  // ── 分合曲线（带内与带间）
  const placeOf = (orgId, moment, side) => {
    const item = itemByOrg.get(orgId);
    // 并入灰带的机构（含整条不画的主带）：连线停在灰带上缘
    if (CTX_COLLAPSED.has(orgId) && CTX_SUMMARY_AT) {
      // 落到灰带里该机构名签所在的那一行
      const { band: host, summary } = CTX_SUMMARY_AT;
      const { top, laneH } = ctxSummaryBox(host, summary);
      const label = summary.labels.find((entry) => entry.org.id === orgId);
      const y = label ? top + CTX_SUMMARY_HEAD + label.lane * laneH + laneH / 2 - 1 : top;
      return { y, h: 0, top: host.y, bottom: host.y + host.h };
    }
    if (item) return { y: item.y + item.h / 2, h: item.h, top: item.band.y, bottom: item.band.y + item.band.h };
    const band = laneBand.get(orgId);
    if (band) return { y: band.y + band.titleH / 2, h: band.titleH * 0.6, top: band.y, bottom: band.y + band.h };
    return null;
  };
  const aliasIds = (title) => (COLLECTIVE_ALIASES[title] || []).map((alias) => model.orgByTitle.get(alias)?.id).filter(Boolean);
  const drawn = new Set();
  const farLinks = [];
  const isKnown = (id) => itemByOrg.has(id) || laneBand.has(id);
  for (const link of model.links) {
    const sources = isKnown(link.source) ? [link.source] : aliasIds(link.sourceTitle);
    const targets = isKnown(link.target) ? [link.target] : aliasIds(link.targetTitle);
    for (const source of sources) for (const target of targets) {
      const a = placeOf(source);
      const b = placeOf(target);
      if (!a || !b || source === target) continue;
      // 同一行首尾相接的承接（如盐铁、户部勾院接三司勾院）：单独不画；但若同一刻还有别处并入同一目标，
      // 作为这次合并的一个来源在接缝处补一个圆点（见 drawBundle），免得“合”看起来只有一个来源
      const sameRow = Math.abs(a.y - b.y) < 0.5;
      const key = `${source}:${target}:${link.moment.toFixed(4)}`;
      if (drawn.has(key)) continue;
      drawn.add(key);
      const mx = x(link.moment);
      const bandA = itemByOrg.get(source)?.band || laneBand.get(source);
      const bandB = itemByOrg.get(target)?.band || laneBand.get(target);
      if (bandA === bandB && bandA?.braid) continue; // 辫带的分合由形状本身表达
      if (DIRECT_ONLY && (bandA?.trunk || bandB?.trunk)) continue; // 直属版三司只画左端根块，与三司的隶属已由出根连线表达
      if (bandA === bandB && (laneBand.has(source) || laneBand.has(target))) continue; // 同一色带内换名，不是分合
      if (bandA === bandB && (!DIRECT_ONLY || bandA?.lanes.length)) {   // 直属版三部主带内的分合由方框表达，不另画线
        // 同一色带内：由分隔线收掉来表示（见带内下级），不另画线
        continue;
      } else {
        // 直属版各机构各占一行（同组也是分行排的），不在同一行就画竖线
        // 跨带：不画线，悬停时再显示
        // 直属版：竖直落在演变那一刻，前者止、后者起都在这条竖线上
        farLinks.push({ source, target, x: mx, y0: a.y, y1: b.y, h0: a.h, h1: b.h, moment: link.moment, inferredTime: Boolean(link.inferredTime), sameRow,
          d: DIRECT_ONLY ? `M${mx},${a.y} V${b.y}` : `M${mx - 16},${a.y} C${mx + 6},${a.y} ${mx - 6},${b.y} ${mx + 16},${b.y}`,
          title: `${link.time}：${link.sourceTitle} → ${link.targetTitle}` });
      }
    }
  }

  // ▲ 机构变化；◆ 编制变化（颜色取编制的金褐色）
  // 写不全（截成“…”）的注记：悬停时原处改写全文，与悬停补名同一画法（原字体、原颜色，字外一圈纸色描边，不加底框），
  // 截断的原字暂时透明，移开即复原；data-full 记着全文
  const bindFullTextReveal = () => {
    root.selectAll("text[data-full]").style("pointer-events", "all").each(function () {
      const node = this;
      const reveal = () => {
        const full = node.getAttribute("data-full");
        if (!full || node.__reveal) return;
        const local = node.getCTM(), parent = root.node().getCTM();
        if (!local || !parent) return;
        const matrix = parent.inverse().multiply(local);
        const g = root.append("g").attr("class", "overlay-layer full-text-reveal").style("pointer-events", "none")
          .attr("transform", `matrix(${matrix.a} ${matrix.b} ${matrix.c} ${matrix.d} ${matrix.e} ${matrix.f})`);
        const copy = node.cloneNode(false);
        copy.removeAttribute("data-full");
        g.node().appendChild(copy);
        // 原注记的分段着色（年份一色、文字一色）照搬：首段照旧，其余合成一段写全文
        const spans = [...node.querySelectorAll("tspan")];
        const year = /^(\d+ )/.exec(full);
        if (spans.length >= 2 && year) {
          for (const [index, text] of [year[1], full.slice(year[1].length)].entries()) {
            const tspan = spans[index].cloneNode(false);
            tspan.textContent = text;
            copy.appendChild(tspan);
          }
        } else copy.textContent = full;
        d3.select(copy).style("pointer-events", "none").style("opacity", null).style("paint-order", "stroke").style("stroke", "rgba(245, 243, 236, 0.95)")
          .style("stroke-width", "3px").style("stroke-linejoin", "round");
        // 原字只设透明（仍接收鼠标），否则一藏起就触发移开
        node.style.opacity = "0";
        node.__reveal = g;
      };
      const close = () => { node.__reveal?.remove(); node.__reveal = null; node.style.opacity = ""; };
      if (DIRECT_ONLY && node.closest('[data-entity-id]')) hoverDetails.set(node, { enter: reveal, leave: close });
      else d3.select(node).on("mouseenter.full", reveal).on("mouseleave.full", close);
    });
  };
  // 注记图标：色带的起止、断开表示存续，图标表示是哪一种变化，两者一起读（图例见 EVENT_ICONS）
  const drawNoteMark = (px, mid, kind, note, orgId) => {
    const g = textLayer.append("g").attr("class", "event-note-mark").attr("data-kind", kind).attr("data-staff", kind === "staff" || kind === "staffEnd" ? "true" : "false");
    // 机构事件先不分种类，统一画回 ▲；编制变化仍用 ◆ / ■
    if (kind === "staff" || kind === "staffEnd") drawEventIcon(g, kind, px, mid);
    else g.append("path").attr("d", `M${px - 3.5},${mid + 3} L${px + 3.5},${mid + 3} L${px},${mid - 3} Z`).attr("fill", NOTE_INK.selfDate);
    if (orgId != null) g.attr("data-entity-id", orgId);
    bindEventLink(g, orgId, noteEvidence(note), note.moment);
    return g;
  };

  const topNotes = [];
  // ── 关键变化注记：只给主要机构（三司、三部、勾院、开拆司、凭由等有自身色带或辫带的）写设撤、改名、分合，每带一行
  for (const band of bands) {
    const notes = [];
    for (const org of band.lanes) {
      for (const event of org.events) {
        if (!KEY_TYPES.has(event.type) || event.event.startsWith("所属")) continue;
        notes.push({ moment: event.moment, text: event.event, event });
      }
    }
    if (band.lanes.length && !band.trunk) {
      // 三部带内的并案只记一次
      for (const link of model.links) {
        const target = itemByOrg.get(link.target);
        const source = itemByOrg.get(link.source);
        if (target?.band === band && source?.band === band && link.kind === "merge") notes.push({ moment: link.moment, text: "并案", linkKind: link.kind, linkId: link.id });
      }
    }
    if (band.braid) {
      for (const link of model.links) {
        const ids = [link.source, link.target, ...aliasIds(link.sourceTitle), ...aliasIds(link.targetTitle)];
        if (ids.some((id) => itemByOrg.get(id)?.band === band) && link.event) notes.push({ moment: link.moment, text: link.event, linkKind: link.kind, linkId: link.id });
      }
    }
    if ((band.braid || band.lanes.length) && !band.trunk) {
      // 带内新设的成员（征欠司、常平案、帐籍司等）：不是由带内已有机构分合而来的，注其设立
      const memberIds = new Set([...band.lanes, ...band.items.map((item) => item.org)].map((org) => org.id));
      for (const item of band.items) {
        for (const span of item.org.intervals) {
          if (model.links.some((link) => link.target === item.org.id && Math.abs(link.moment - span.start) < 0.05)) continue;
          if (item.org.intervals.some((other) => Math.abs(other.end - span.start) < 0.05)) continue;
          if (band.items.some((other) => other.org !== item.org && other.org.intervals.some((o) => Math.abs(o.end - span.start) < 0.05)
            && model.links.some((link) => link.source === other.org.id && link.target === item.org.id))) continue;
          if (isUndatedMember(item.org) || memberIds.size === 0) continue;
          const note = foundingNote(item.org, span);
          if (note) notes.push(note);
        }
      }
    }
    // 编制注记：带本身（三部等）的照写；带内成员已在各自注记里写过的不重复
    if (SHOW_STAFF) {
      for (const org of [...band.lanes, ...band.items.filter((item) => !item.notes).map((item) => item.org)]) notes.push(...staffNotes(model, org));
    }
    if (band.trunk) { topNotes.push(...notes); continue; }
    const rowTaken = new Map();
    for (const item of band.items) {
      const ordered = [...(item.notes || [])].sort((a, b) => Number(Boolean(a.staff)) - Number(Boolean(b.staff)) || a.moment - b.moment);
      for (const note of ordered) {
        const px = x(note.moment);
        const noteRow = item.noteRow ?? item.row0;
        const ty = band.rowsTop + band.rowOff[noteRow] + 0.8 + band.rowH[noteRow] - (ROW - STRIPE) + 10;
        const mid = ty - TYPE.note * 0.36;
        const w = textWidth(`${Math.floor(note.moment + EPS)} ${note.text}`, TYPE.note) + 10;
        const [left, right] = note.end ? [px - w, px] : [px, px + w];
        const taken = rowTaken.get(noteRow) || [];
        // 直属版：注记字不超出本机构色带（连同前后相接的各段）；放不下只留 ▲，原文见悬停
        let tooWide = false;
        if (DIRECT_ONLY && band.existenceOnly) {
          const span = item.org.intervals.find((entry) => note.moment >= entry.start - 0.05 && note.moment <= entry.end + 0.05);
          let a = span?.start ?? note.moment, b = span?.end ?? note.moment;
          for (let changed = true; changed;) {
            changed = false;
            for (const entry of item.org.intervals) {
              if (Math.abs(entry.end - a) < 0.05 && entry.start < a) { a = entry.start; changed = true; }
              if (Math.abs(entry.start - b) < 0.05 && entry.end > b) { b = entry.end; changed = true; }
            }
          }
          tooWide = note.end ? px - w < x(a) - 2 : px + w > x(b) + 2;
        }
        if (tooWide || taken.some(([a, b]) => left < b + 4 && right > a - 4)) {
          // 注记画时就记下属于哪个机构（▲ 常落在前后两段的分界上，按位置认会认错）
          if (band.existenceOnly && note.onset && !tooWide) drawNoteMark(px, mid, noteKind(note), note, item.org.id).append("title").text(`${item.org.title}：${note.event?.time ?? Math.floor(note.moment + EPS)} ${note.text}`);
          continue;
        }
        taken.push([left, right]);
        rowTaken.set(noteRow, taken);
        drawNoteMark(px, mid, noteKind(note), note, item.org.id);
        // 撤销的注记写在 ▲ 左侧、右对齐，留在色带正下方
        const t = textLayer.append("text").attr("class", "annotation").attr("data-entity-id", item.org.id).attr("x", note.end ? px - 5 : px + 5).attr("y", ty).attr("font-size", TYPE.note)
          .attr("text-anchor", note.end ? "end" : "start");
        t.append("tspan").attr("fill", note.staff ? NOTE_INK.staffDate : NOTE_INK.selfDate).text(`${Math.floor(note.moment + EPS)} `);
        t.append("tspan").attr("fill", note.staff ? NOTE_INK.staff : NOTE_INK.self).text(note.text);
        if (note.full && note.full !== note.text) t.attr("data-full", `${Math.floor(note.moment + EPS)} ${note.full}`);
      }
    }
    const taken = [];
    const seen = new Set();
    // 三司带下预留了总计司时期鼓出左、右计司的两行：注记紧贴三司带下缘写，只有落在鼓出范围内的才写到鼓出部分下方
    const bulges = band.trunk ? band.items.flatMap((item) => item.org.intervals.map((span) => [x(span.start), x(span.end)])) : [];
    const bulgeLeft = bulges.length ? Math.min(...bulges.map(([a]) => a)) : Infinity;
    const bulgeRight = bulges.length ? Math.max(...bulges.map(([, b]) => b)) : -Infinity;
    // ▲ 机构变化先占位，◆ 编制变化填在余下的空处
    for (const note of notes.sort((a, b) => Number(Boolean(a.staff)) - Number(Boolean(b.staff)) || a.moment - b.moment)) {
      if (band.trunk && note.moment >= Math.floor(CONFIG.endMoment)) continue; // final transfer gets its own end-aligned caption
      const year = String(Math.floor(note.moment + EPS));
      if (seen.has(`${Boolean(note.staff)}${year}`)) continue;
      // 写不下全文时取首个分句（如“三司改为总计司”），仍过长才截断；全文见悬停
      const clause = note.text.split(/[，；、（(]/)[0] || note.text;
      const text = note.text.length <= 10 ? note.text : clause.length <= 10 ? clause : `${clause.slice(0, 9)}…`;
      const px = x(note.moment);
      const w = textWidth(year, TYPE.note) + textWidth(text, TYPE.note) + 12;
      const alignEnd = note.end || px + w > x(CONFIG.endMoment) - 4;
      const left = alignEnd ? px - w : px;
      const underBulge = band.trunk && left < bulgeRight + 4 && left + w > bulgeLeft - 4;
      const noteTop = band.trunk && !underBulge ? band.y + band.titleH + band.stripH + 1 : band.noteTop;
      if (taken.some(([a, b, top]) => top === noteTop && left < b + 6 && left + w > a - 6)) continue;
      taken.push([left, left + w, noteTop]);
      seen.add(`${Boolean(note.staff)}${year}`);
      // ▲ 与年份同一行、上下居中：▲ 顶点正对该年份时刻，文字紧接其右
      const ty = noteTop + 11;
      const mid = ty - TYPE.note * 0.36;
      drawNoteMark(px, mid, noteKind(note), note, band.lanes[0]?.id);
      const t = textLayer.append("text").attr("class", "annotation").attr("x", alignEnd ? left : px + 5).attr("y", ty).attr("font-size", TYPE.note)
        .attr("data-px", px);
      t.append("tspan").attr("fill", note.staff ? NOTE_INK.staffDate : NOTE_INK.selfDate).text(`${year} `);
      t.append("tspan").attr("fill", note.staff ? NOTE_INK.staff : NOTE_INK.self).text(text);
      if (text !== note.text) t.attr("data-full", `${year} ${note.text}`);
    }
  }

  // ── 改隶他司：自色带下缘分流而出，汇到去向名下
  const exits = [];
  for (const band of bands) {
    const orgs = [...band.lanes, ...band.items.map((item) => item.org)];
    for (const org of orgs) for (const interval of org.intervals) {
      if (interval.exit?.kind !== "移出" || !interval.exit.to.length) continue;
      // 去向在图内的不写（有连线或同行承接）；中途改隶拆出的分身例外：本机构已另起一行，去向要写明
      if (!org.displayOf && interval.exit.to.every((to) => itemByOrg.has(to.id) || laneBand.has(to.id))) continue;
      exits.push({ band, org, interval, dest: exitText(interval.exit) });
    }
  }
  // 元丰改制时改隶的：本版右边距很窄（单屏适宽），去向写在各条细带右端内侧、右对齐，
  // 细带本身就是机构，不再拉线汇到带外。
  const AT_REFORM = CONFIG.endNear;
  for (const entry of exits.filter((item) => item.interval.end >= AT_REFORM)) {
    const from = placeOf(entry.org.id);
    if (!from) continue;
    textLayer.append("text").attr("class", "band-label exit-inside").attr("data-entity-id", entry.org.id).attr("x", x(entry.interval.end) - 6).attr("y", from.y + 12 * 0.36)
      // 浅底虚线框（未载）上用深色字
      .attr("text-anchor", "end").attr("font-size", 10).style("fill", isUndatedMember(entry.org) ? COLOR.ink : ON_BAND.dest).text(entry.dest.replace(/^改隶/, "→ "));
  }
  // 中途改隶的下级：细带平头截止，去向就写在本行截止处之后（此后本行空着），不再拉线穿过其他细带
  const inlineExit = (entry) => {
    const item = itemByOrg.get(entry.org.id);
    if (!item || entry.band.braid) return false;
    const px = x(entry.interval.end);
    // 本行之后的色带：同行的其他机构，以及本机构自己的后续各段（撤后复置的后段与去向注不能相叠）
    const nextStart = Math.min(x(CONFIG.endMoment) - 4, ...[...itemByOrg.values()]
      .filter((other) => other.band === item.band && other.row0 <= item.row1 && other.row1 >= item.row0)
      .flatMap((other) => other.org.intervals.map((interval) => x(interval.start)))
      .filter((start) => start > px + 1));
    const text = `→ ${entry.dest.replace(/^改隶/, "改隶")}`;
    const room = nextStart - px - 8;
    if (room < textWidth("→ 改隶", 10) + 20) {
      // 截止处之后写不下（贴近图右端）：写进色带末端内侧、右对齐，不再拉线汇到带外
      const inside = `→ ${entry.dest.replace(/^改隶/, "")}`;
      const x0 = x(entry.interval.start);
      if (px - x0 < textWidth(inside, 10) + 12) return false;
      textLayer.append("text").attr("class", "band-label exit-inside").attr("data-entity-id", entry.org.id).attr("x", px - 6).attr("y", item.y + item.stripe / 2 + 10 * 0.36)
        .attr("text-anchor", "end").attr("font-size", 10).style("fill", ON_BAND.dest).text(inside);
      return true;
    }
    const fit = textWidth(text, 10) <= room ? text : `${text.slice(0, Math.max(3, Math.floor(room / 10) - 1))}…`;
    const fullExit = fit === text ? null : text;
    const y = item.y + item.stripe / 2 + 10 * 0.36;
    textLayer.append("text").attr("class", "band-label").attr("data-entity-id", entry.org.id).attr("x", px + 4).attr("y", y).attr("font-size", 10)
      .style("fill", "#866d6d").attr("data-full", fullExit).text(fit);
    return true;
  };
  const exitRows = new Map();
  const leftoverExits = exits.filter((entry) => entry.interval.end < AT_REFORM && !inlineExit(entry));
  // 直属版一屏放下、一机构一行：本行写不下的去向不再拉线引到组底（去向见悬停与详情）
  for (const [, entries] of d3.groups(DIRECT_ONLY ? [] : leftoverExits, (entry) => `${entry.band.key}|${entry.interval.end.toFixed(3)}|${entry.dest}`)) {
    const { band, interval, dest } = entries[0];
    const mx = x(interval.end);
    const destX = mx + 30;
    // 写在两行注记之下；与同一色带已写的去向左右相撞时下移一行
    const names = entries.map((entry) => entry.org.title).join("、");
    const spanEnd = Math.min(width - 6, destX + 3 + textWidth(dest, 10) + 6 + textWidth(names, 9));
    const taken = exitRows.get(band.key) || [];
    let row = 0;
    while (taken.some((span) => span.row === row && destX < span.b + 8 && spanEnd > span.a - 8)) row += 1;
    taken.push({ row, a: destX, b: spanEnd });
    exitRows.set(band.key, taken);
    const destY = band.y + band.fullH + 14 + row * 13;
    for (const entry of entries) {
      const from = placeOf(entry.org.id);
      linkLayer.append("path").attr("d", `M${mx - 10},${from.y} C${mx + 12},${from.y} ${destX - 20},${destY} ${destX},${destY}`)
        .attr("fill", "none").attr("stroke", COLOR.group).attr("stroke-opacity", 0.55).attr("stroke-width", Math.max(1.4, Math.min(from.h, 5)));
    }
    textLayer.append("text").attr("class", "note note-exit").attr("x", destX + 3).attr("y", destY + 3.5).attr("font-size", 10)
      .attr("font-weight", "bold").text(dest);
    const namesX = destX + 3 + textWidth(dest, 10) + 6;
    const room = Math.max(0, Math.floor((width - 6 - namesX) / 9));
    if (room >= 3) {
      textLayer.append("text").attr("class", "note").attr("x", namesX).attr("y", destY + 3.5).attr("font-size", TYPE.small)
        .text(names.length > room ? `${names.slice(0, room - 1)}…` : names);
    }
  }
  // 已核对案例保持阶段标记；通用机构的根变化按真实日期标出，不依赖模型分期。
  const topLayer = root.append("g").attr("class", "top-event-notes");
  const boundaries = rootEventMarkers({ phases: PHASES, notes: topNotes, start: START, end: END,
    endMoment: CONFIG.endMoment, endText: CONFIG.endNote.text, configured: CONFIG.hasConfiguredPhases })
    // 显示截止不是历史事件；与最后一个真实事件挤在同一图标宽度时，
    // 保留真实事件和原年份坐标，截止范围仍由时间轴右端表达。
    .filter((marker, index, all) => CONFIG.hasConfiguredPhases || !marker.terminal || marker.notes.length
      || index === 0 || x(marker.moment) - x(all[index - 1].moment) >= 10);
  let lastTopCaptionRight = -Infinity;
  for (const [eventIndex, boundary] of boundaries.entries()) {
    const moment = boundary.moment;
    const px = x(moment);
    const py = phasesInStrip ? ROOT_STRIP_GEOMETRY.STRIP_TOP + ROOT_STRIP_GEOMETRY.STRIP_H + staffHeightOf(rootStaffRows) + 8 : phaseTop + phaseH + 12;
    const nextMoment = boundaries[eventIndex + 1]?.moment ?? END;
    const notes = boundary.notes;
    const unique = [...new Map(notes.map((note) => [`${note.moment}:${note.text}`, note])).values()];
    const heading = `${Math.floor(moment + EPS)}年 · ${boundary.text}`;
    const html = `<h3>${escapeHtml(heading)}</h3>${unique.map((note) =>
      `<p>${escapeHtml(note.event?.time || `${Math.floor(note.moment + EPS)}年`)}：${escapeHtml(note.text)}</p>${(note.event?.quotes || []).map((quote) =>
        `<blockquote>${escapeHtml(quote.quotation || "")}</blockquote><p>${escapeHtml(quote.citation || "")}</p>`).join("")}`).join("")}`;
    // 悬停只给简要：每条记载一行（时间、事由），引文只摘一句、出处一行；全文点开后在侧栏看
    const clip = (text, n) => { const chars = Array.from(String(text || "").replace(/\s+/g, "")); return chars.length > n ? `${chars.slice(0, n).join("")}…` : chars.join(""); };
    const hoverHtml = `<h3>${escapeHtml(heading)}</h3>${unique.slice(0, 4).map((note) => {
      const quote = (note.event?.quotes || [])[0];
      return `<div class="tip-note"><span class="muted">${escapeHtml(note.event?.time || `${Math.floor(note.moment + EPS)}年`)}</span> ${escapeHtml(note.text)}</div>`
        + (quote?.quotation ? `<blockquote>${escapeHtml(clip(quote.quotation, 48))}</blockquote>` : "")
        + (quote?.citation ? `<div class="tip-cite">${escapeHtml(clip(quote.citation, 30))}</div>` : "");
    }).join("")}${unique.length > 4 ? `<div class="muted">另有 ${unique.length - 4} 条</div>` : ""}<div class="hint">点击查看全部原文</div>`;
    const open = () => {
      hideTooltip();
      document.getElementById("drawer-body").innerHTML = html;
      document.getElementById("drawer").hidden = false;
    };
    const icon = topLayer.append("g").attr("transform", `translate(${px},${py})`)
      .attr("role", "button").attr("tabindex", 0).attr("aria-label", `${heading}：${unique.map((note) => note.text).join("；")}`)
      .style("cursor", "pointer").on("mouseenter", (event) => showTooltip(event, hoverHtml)).on("mouseleave", hideTooltip)
      .on("click", open).on("keydown", (event) => { if (["Enter", " "].includes(event.key)) { event.preventDefault(); open(); } });
    const staff = false;
    icon.append("rect").attr("x", -5).attr("y", -5).attr("width", 10).attr("height", 10).attr("fill", "transparent");
    icon.append("path").attr("d", staff
      ? "M0,-3.5 L3.5,0 L0,3.5 L-3.5,0 Z"
      : "M-3.5,3 L3.5,3 L0,-3 Z")
      .attr("fill", staff ? NOTE_INK.staffDate : NOTE_INK.selfDate);
    const terminal = boundary.terminal;
    const caption = `${Math.floor(moment + EPS)} ${boundary.text}`;
    const rightRoom = x(nextMoment) - px - 16;
    const leftRoom = Math.min(160, px - lastTopCaptionRight - 16);
    // 右边写不全而左边写得下（或左边更宽）时写在左边，免得贴近图右端的注记被截成“1155…”
    const fullWidth = textWidth(caption, 10);
    const labelOnLeft = terminal || (rightRoom < fullWidth && (leftRoom >= fullWidth || leftRoom > rightRoom) && leftRoom >= 30);
    const room = labelOnLeft ? (CONFIG.hasConfiguredPhases && terminal ? 160 : leftRoom) : rightRoom;
    if (room >= 30) {
      let label = caption;
      while (label.length > 1 && textWidth(label + (label === caption ? "" : "…"), 10) > room) label = label.slice(0, -1);
      const shownLabel = label === caption ? label : `${label}…`;
      icon.append("text").attr("data-full", shownLabel === caption ? null : caption).attr("x", labelOnLeft ? -8 : 8).attr("text-anchor", labelOnLeft ? "end" : "start").attr("y", 3.6).attr("font-size", 10)
        .attr("fill", staff ? NOTE_INK.staff : NOTE_INK.self).text(shownLabel);
      lastTopCaptionRight = labelOnLeft ? px - 8 : px + 8 + textWidth(shownLabel, 10);
    }
  }

  // ── 根机构主带：图顶一条深色粗带，与下级的浅色细条显然不同。同一名称首尾相接的各段连成一段，
  // 改名处留一道细缝并在带内换写新名；撤并处断开，断处写本机构在该时刻的记载（复置已由上面的 ▲ 注明）
  if (rootStripOrgs.length) {
    const stripLayer = root.append("g").attr("class", "root-strip");
    const { STRIP_TOP, STRIP_H } = ROOT_STRIP_GEOMETRY, cy = STRIP_TOP + STRIP_H / 2;
    const runs = [];
    for (const { org, span } of rootStripOrgs.flatMap((org) => org.intervals.filter((entry) => !entry.displayOnly).map((span) => ({ org, span })))
      .sort((a, b) => a.span.start - b.span.start)) {
      const last = runs.at(-1);
      if (last && last.org === org && Math.abs(span.start - last.end) < 0.05) { last.end = Math.max(last.end, span.end); last.endSpan = span; }
      else runs.push({ org, start: span.start, end: span.end, startSpan: span, endSpan: span });
    }
    // ── 根机构外框（直属版）：与下级家族框同一编码——根机构主带即框顶的标题条，全部下级都在框内。
    // 首尾相接的改名（如三司→总计司→三司）同属一框；撤后复置的另起一框。框线用根机构的深色，比下级框粗
    const frameOf = new Map();
    if (DIRECT_ONLY) {
      const frames = [];
      for (const run of runs) {
        const last = frames.at(-1);
        if (last && run.start <= last.end + 0.05) { last.end = Math.max(last.end, run.end); last.runs.push(run); }
        else frames.push({ start: run.start, end: run.end, runs: [run] });
      }
      for (const frame of frames) {
        for (const run of frame.runs) frameOf.set(run, frame);
        const fx0 = Math.max(x(frame.start) - ROOT_FRAME_PAD, Number.isFinite(viewLeft) ? viewLeft : -Infinity);
        const fx1 = x(frame.end) + ROOT_FRAME_PAD;
        stripLayer.append("rect").attr("class", "root-frame").attr("x", fx0).attr("y", STRIP_TOP)
          .attr("width", Math.max(0, fx1 - fx0)).attr("height", bottom - STRIP_TOP)
          .attr("fill", "none").attr("stroke", COLOR.trunk).attr("stroke-width", 1.6).style("pointer-events", "none");
      }
    }
    runs.forEach((run, index) => {
      const next = runs[index + 1];
      const renamedNext = next && next.start <= run.end + 0.05;
      // 外框首尾的标题条铺到框边
      const frame = frameOf.get(run);
      const padLeft = frame && frame.runs[0] === run ? ROOT_FRAME_PAD : 0, padRight = frame && frame.runs.at(-1) === run ? ROOT_FRAME_PAD : 0;
      // 改名处原留 2px 细缝表示改名；分期写进主带时不留缝（改名由阶段分界与下方 ▲ 注记表示，主带只有一种分界细线）
      const gap = phasesInStrip ? 0 : 1;
      const sx0 = Math.max(x(run.start) - padLeft, Number.isFinite(viewLeft) ? viewLeft : -Infinity) + (index > 0 && run.start <= runs[index - 1].end + 0.05 ? gap : 0);
      const sx1 = Math.max(sx0 + 2, x(run.end) + padRight - (renamedNext ? gap : 0));
      const rect = stripLayer.append("rect").attr("x", sx0).attr("y", STRIP_TOP).attr("width", sx1 - sx0).attr("height", STRIP_H).attr("fill", COLOR.trunk)
        .attr("stroke", rootSelected === run.org ? "#a0432e" : null).attr("stroke-width", rootSelected === run.org ? 1.6 : null)
        .attr("data-entity-id", run.org.id).style("cursor", "pointer").on("click", (event) => { event.stopPropagation(); if (DIRECT_ONLY) selectOrg(run.org.id); });
      rect.append("title").text(`${run.org.title}：${run.startSpan.startLabel || Math.floor(run.start + EPS)}—${run.endSpan.endLabel || Math.floor(run.end + EPS)}`);
      // 带内写名：写得下全名写全名，只够一字的写首字
      const nameSize = rootSelected === run.org ? Math.max(ROOT_NAME_SIZE, focusFont()) : ROOT_NAME_SIZE;
      const name = run.org.title, nameRoom = sx1 - sx0 - 10;
      const shownName = textWidth(name, nameSize) <= nameRoom ? name : nameRoom >= nameSize + 1 ? name[0] : "";
      if (shownName && !phasesInStrip) stripLayer.append("text").attr("class", "root-strip-name").attr("x", sx0 + 8).attr("y", cy + nameSize * 0.36)
        .attr("font-size", nameSize).attr("letter-spacing", 4).style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", "#f5f1e6").attr("pointer-events", "none").text(shownName);
      if (run.end >= END - 0.05 || renamedNext) return;
      const atEnd = run.org.events.filter((event) => Math.abs(event.moment - run.end) < 0.05 && event.event)
        .sort((a, b) => Number(b.effect === "deactivate") - Number(a.effect === "deactivate"));
      const ending = atEnd[0]?.event || (run.endSpan.exit?.to?.length ? exitText(run.endSpan.exit) : "");
      if (!ending) return;
      const caption = `${Math.floor(run.end + EPS)} ${ending}`;
      const fit = (room) => {
        let label = caption;
        while (label.length > 1 && textWidth(label + (label === caption ? "" : "…"), 10) > room) label = label.slice(0, -1);
        return label === caption ? label : `${label}…`;
      };
      // 断处之后写得下就写在断处右侧；否则写进本段末端内侧、右对齐（浅色字）；都写不下只留悬停
      const rightRoom = (next ? x(next.start) : x(END)) - sx1 - 12;
      const insideRoom = phasesInStrip ? 0 : sx1 - sx0 - 12 - (shownName ? textWidth(shownName, nameSize) + 16 : 0);
      const outside = rightRoom >= Math.min(textWidth(caption, 10), 60);
      const room = outside ? rightRoom : insideRoom;
      if (room < 30) return;
      const shown = fit(room);
      const t = stripLayer.append("text").attr("class", "annotation").attr("data-full", shown === caption ? null : caption).attr("x", outside ? sx1 + 5 : sx1 - 6).attr("y", cy + 3.6)
        .attr("font-size", 10).attr("text-anchor", outside ? "start" : "end").attr("pointer-events", "none");
      t.append("tspan").attr("fill", outside ? NOTE_INK.selfDate : "#f5f1e6").text(shown.slice(0, shown.indexOf(" ") + 1));
      t.append("tspan").attr("fill", outside ? NOTE_INK.self : "#f5f1e6").text(shown.slice(shown.indexOf(" ") + 1));
      rect.select("title").text(`${rect.select("title").text()}\n${caption}`);
    });
    // 分期写进主带：按分期分格，分期之间一道浅色细线；格内写分期名（写不下竖写，再不下只留悬停）。
    // 机构名（如改名后的总计司）仍以主带断缝与悬停表示；模型建议的分期在首格后注“模型建议”
    if (phasesInStrip) {
      const stripLeft = Math.min(...runs.map((run) => x(run.start))) - ROOT_FRAME_PAD;
      const ink = "#f5f1e6";
      headerPhases.forEach((phase, index) => {
        const px0 = index === 0 ? Math.max(stripLeft, Number.isFinite(viewLeft) ? viewLeft : -Infinity) : x(phase.from);
        const px1 = x(phase.to);
        const w = px1 - px0;
        if (w <= 0) return;
        const g = stripLayer.append("g").attr("class", "strip-phase");
        // 悬停即显示完整阶段名与说明（格窄写不全时也能看全）
        const tip = phase.modelSuggested
          ? `<h3>${escapeHtml(phase.name)}</h3><div class="muted">模型建议 · ${Math.floor(phase.from + EPS)}—${Math.floor(phase.to + EPS)}</div>`
            + `${phase.summary ? `<p>${escapeHtml(phase.summary)}</p>` : ""}<div class="muted">依据：${escapeHtml(phase.evidenceIds.join("、"))}</div>`
            + `${phase.uncertainties?.length ? `<div class="muted">不确定性：${escapeHtml(phase.uncertainties.join("；"))}</div>` : ""}`
          : `<h3>${escapeHtml(phase.name)}</h3><div class="muted">${Math.floor(phase.from + EPS)}—${Math.floor(phase.to + EPS)}</div>`;
        g.append("rect").attr("x", px0).attr("y", STRIP_TOP).attr("width", w).attr("height", STRIP_H)
          .attr("fill", "transparent").style("pointer-events", "all").style("cursor", "default")
          .on("mouseenter mousemove", (event) => showTooltip(event, tip))
          .on("mouseleave", hideTooltip);
        if (index > 0) g.append("line").attr("x1", px0).attr("x2", px0).attr("y1", STRIP_TOP + 5).attr("y2", STRIP_TOP + STRIP_H - 5)
          .attr("stroke", ink).attr("stroke-opacity", 0.55).attr("stroke-width", 1).style("pointer-events", "none");
        const size = Math.min(ROOT_NAME_SIZE, 18);
        const nameW = textWidth(phase.name, size) + (Array.from(phase.name).length - 1) * 2;
        const status = index === 0 && phase.modelSuggested ? "模型建议" : "";
        if (w > nameW + 14) {
          g.append("text").attr("class", "root-strip-name").attr("x", px0 + 8).attr("y", STRIP_TOP + STRIP_H / 2 + size * 0.36)
            .attr("font-size", size).attr("letter-spacing", 2).style("font-family", LEVEL_FONT_FAMILY)
            .attr("fill", ink).attr("pointer-events", "none").text(phase.name);
          if (status && w > nameW + textWidth(status, 10) + 30) g.append("text").attr("x", px0 + 16 + nameW).attr("y", STRIP_TOP + STRIP_H / 2 + 3.6)
            .attr("font-size", 10).attr("fill", ink).attr("fill-opacity", 0.7).attr("pointer-events", "none").text(status);
        } else {
          // 写不全：横写放得下的前几个字加“…”，一个字都放不下就不写（悬停看全）
          const small = Math.min(size, 13);
          const list = Array.from(phase.name);
          let shown = "";
          for (let n = list.length - 1; n >= 1; n -= 1) {
            const text = `${list.slice(0, n).join("")}…`;
            if (textWidth(text, small) + 8 <= w) { shown = text; break; }
          }
          if (shown) g.append("text").attr("class", "root-strip-name").attr("x", px0 + 4).attr("y", STRIP_TOP + STRIP_H / 2 + small * 0.36)
            .attr("font-size", small).style("font-family", LEVEL_FONT_FAMILY).attr("fill", ink).attr("pointer-events", "none").text(shown);
        }
      });
    }
  }

  // ── 底部时间轴：直接用主项目的历史时间轴原稿，年份比例尺换成本图的 x(year)，与色带逐年对齐。
  // 直属版局部放大时按可见的年份段重画（yearScale 为屏幕上的年份位置）
  const historyHost = DIRECT_ONLY ? svg.append("g").attr("class", "history-host") : root;
  const paintHistory = (yearScale, h0, h1) => {
    if (!HISTORY.svg || EMBED_AXIS) return;   // 嵌入时用原项目的时间线
    historyHost.selectAll("*").remove();
    const H = HISTORY_GEOMETRY;
    const hist = document.importNode(new DOMParser().parseFromString(HISTORY.svg, "image/svg+xml").documentElement, true);
    const x0 = yearScale(h0), x1 = yearScale(h1);
    // 原稿框线：起点左侧、终点右侧的固定留白照搬，中间按可见时段线性映射（数据标签由 bindHierarchyHistory 重排）
    const sx = (xo) => (xo <= H.startX ? x0 - (H.startX - xo) : xo >= H.endX ? x1 + Math.min(8.45, xo - H.endX) : x0 + (xo - H.startX) / (H.endX - H.startX) * (x1 - x0));
    for (const e of hist.querySelectorAll("line,rect,text")) {
      const t = e.getAttribute("transform")?.match(/translate\(([-.\d]+)/);
      const ox = e.tagName === "line" ? Math.max(+e.getAttribute("x1"), +e.getAttribute("x2")) : t ? +t[1] : +(e.getAttribute("x") ?? 999);
      if (ox < 190) { e.style.display = "none"; continue; }   // 与主项目同：去掉左侧行名栏
      for (const attr of ["x1", "x2"]) if (e.hasAttribute(attr)) e.setAttribute(attr, sx(+e.getAttribute(attr)));
      if (e.tagName === "rect" && e.hasAttribute("x")) { const rx = +e.getAttribute("x"), rw = +e.getAttribute("width"); e.setAttribute("x", sx(rx)); e.setAttribute("width", Math.max(0, sx(rx + rw) - sx(rx))); }
      if (e.tagName === "text") {
        const tr = e.getAttribute("transform");
        if (tr) e.setAttribute("transform", tr.replace(/translate\(([-.\d]+)[ ,]([-.\d]+)\)/, (_, tx, ty) => `translate(${sx(+tx)} ${ty})`));
      }
    }
    hist.setAttribute("x", 0);
    hist.setAttribute("y", axisY);
    hist.setAttribute("width", width);
    hist.setAttribute("height", HISTORY_H);
    hist.setAttribute("viewBox", `0 ${H.top} ${width} ${HISTORY_H}`);
    hist.style.overflow = "visible";
    bindHierarchyHistory(hist, { meta: HISTORY.meta, yearScale, YEAR_MIN: Math.ceil(h0), YEAR_MAX: Math.max(Math.ceil(h0), Math.ceil(h1) - 1), TIMELINE_SCALE_END: h1 });
    historyHost.node().appendChild(hist);
    // 年份字与主项目一样逢十年写一个；可见时段越短写得越密，重叠的再往后让，隐去
    const viewSpan = h1 - h0;
    const labelStep = viewSpan > 70 ? 10 : viewSpan > 30 ? 5 : viewSpan > 12 ? 2 : 1;
    for (const t of hist.querySelectorAll("text")) {
      const m = /^(\d+)年$/.exec((t.textContent || "").trim());
      if (m && +m[1] % labelStep !== 0) {
        const y = +(t.getAttribute("transform")?.match(/translate\([-.\d]+[ ,]([-.\d]+)/)?.[1] ?? t.getAttribute("y") ?? 0);
        if (Math.abs(y - 1008.07) < 3) t.style.display = "none";
      }
    }
    const yearTexts = [...hist.querySelectorAll("text")].filter((t) => /^\d+年$/.test((t.textContent || "").trim()) && t.style.display !== "none")
      .map((t) => ({ t, box: t.getBBox() })).filter(({ box }) => box.width > 0).sort((a, b) => a.box.x - b.box.x);
    let lastRight = -Infinity;
    for (const { t, box } of yearTexts) {
      if (box.x < lastRight + 6) t.style.display = "none";
      else lastRight = box.x + box.width;
    }
  };
  if (!EMBED_AXIS) paintHistory(x, START, END);
  // ── 交互
  const cursor = overlay.append("g").style("display", "none");
  cursor.append("line").attr("class", "cursor-line").attr("y1", phaseTop + phaseH).attr("y2", axisY);
  const cursorLabel = cursor.append("text").attr("class", "cursor-label").attr("font-size", 11).attr("y", phaseTop + phaseH + 13);
  svg.on("mousemove.cursor", (event) => {
    const [px, py] = d3.pointer(event, root.node());   // 图层坐标（局部放大后照样对）
    if (px < plotLeft || px > Math.min(x(END), width) || py < phaseTop || py > axisY) { cursor.style("display", "none"); return; }
    cursor.style("display", null).attr("transform", `translate(${px},0)`);
    cursorLabel.attr("x", 5).attr("text-anchor", "start").text(`${Math.floor(invert(px))}年`);
    // 用屏幕边界判断剩余空间，兼容图层局部放大与 iframe 宽度。
    const matrix = cursorLabel.node().getScreenCTM();
    if (matrix) {
      const labelWidth = cursorLabel.node().getComputedTextLength();
      const right = new DOMPoint(5 + labelWidth, 0).matrixTransform(matrix).x;
      const viewportRight = Math.min(svg.node().getBoundingClientRect().right, window.innerWidth);
      if (right > viewportRight - 4) cursorLabel.attr("x", -5).attr("text-anchor", "end");
    }
  }).on("mouseleave.cursor", () => cursor.style("display", "none"));

  const hitOf = (datum, event) => {
    const moment = invert(d3.pointer(event, root.node())[0]);
    if (datum.strip) return { html: stripHtml(datum.strip) };
    if (datum.braid) {
      const segment = datum.segments.find((item) => item.a <= moment + EPS && moment < item.b - EPS);
      const item = segment?.slots.get(datum.slot)?.item;
      const hit = item && orgAt([item.org], moment);
      return hit ? { html: bandHtml(model, hit, moment), org: item.org } : null;
    }
    if (datum.org) {
      const hit = orgAt([datum.org], moment);
      return hit ? { html: bandHtml(model, hit, moment), org: datum.org } : null;
    }
    // 组带：列出此刻带内成员
    const members = datum.band.items.map((item) => orgAt([item.org], moment)).filter(Boolean).map((hit) => hit.org.title);
    return { html: `<h3>〔${escapeHtml(datum.band.label)}〕</h3><div class="muted">${Math.floor(moment)}年在任：</div><div>${escapeHtml(members.join("、") || "无")}</div>` };
  };
  overlay.attr("class", "overlay-layer");   // 悬停时不虚化（演变连线、游标都在这层）
  // 悬停层的连线不接收鼠标：否则鼠标一碰到线就算离开了色带，连线恢复全亮、别处仍淡，强调错乱
  const hoverLinks = overlay.append("g").attr("class", "hover-links").style("pointer-events", "none");
  // 直属版演变线：竖直落在演变那一刻，前者一端圆点、后者一端箭头，读作“由此到彼”。
  // 默认就画（细、淡，压在名称之下）；悬停或选中时，相关的几条在上层再画一遍（粗、实）
  // 悬停时新画的连线与名称淡入；要挪行的，等行滑到位再淡入（appear-late）
  let appearClass = "appear";
  // 三档：faint 默认底图（细、淡），mid 焦点内其他机构之间的连线（次要），strong 选中或悬停机构自己的连线
  // 演变线用独立的花青色（与色带的褐、选中的朱红都分得开），线下垫一道纸色描边，压过色带时也清楚；
  // 默认（底图）即清楚可见，悬停、选中时相关的再加粗，无关的淡下去
  const LINK_STYLE = {
    faint: { opacity: 0.85, width: 1.4, dash: "4 3", head: 7, half: 3.6, r: 2.6, label: TYPE.small },
    mid: { opacity: 0.45, width: 1.3, dash: "4 3", head: 6, half: 3.2, r: 2.4, label: TYPE.small },
    strong: { opacity: 1, width: 1.8, dash: "4 3", head: 9, half: 4.5, r: 3.2, label: TYPE.note },
    // 有焦点（选中、悬停）时与之无关的连线：随无关的行一起淡下去（行淡到约 0.26），仍可见但不抢眼
    context: { opacity: 0.1, width: 1, dash: "3 2", head: 4, half: 2.4, r: 1.6, label: TYPE.small },
  };
  // 分合的类型：几处并成一处为“合”，一处分成几处为“分”；一对一的见 kindOf 内说明
  const covers = (id, moment) => model.orgById.get(id)?.intervals.some((span) => span.start < moment - 0.05 && span.end > moment + 0.05);
  // 按库中全部演变记载数来源、去向（同一行首尾相接的那条不画竖线，但仍算在内，如 980 年盐铁户部勾院与度支勾院合为三司勾院）
  const sameMoment = (p, q) => Math.abs(p.moment - q.moment) < 0.05;
  // 库中写明（或据引文定出）变化类型的，按记载标：改称、改置为“改”，合并、并入为“合”，分拆为“分”；
  // 同一束里类型一致才按记载，否则再按来源、去向的数目判断
  const RECORDED_KIND = { rename: "改", reorganize: "改", merge: "合", incorporate: "合", split: "分" };
  const kindOf = (bundle) => {
    const recorded = new Set(bundle.links.map((l) => RECORDED_KIND[model.links.find((other) => other.source === l.source && other.target === l.target && sameMoment(other, l))?.kind]));
    if (recorded.size === 1 && !recorded.has(undefined)) return [...recorded][0];
    const [link] = bundle.links;
    const into = model.links.filter((other) => other.target === link.target && sameMoment(other, link));
    const outOf = model.links.filter((other) => other.source === link.source && sameMoment(other, link));
    const sources = new Set([...bundle.links.map((l) => l.source), ...into.map((l) => l.source)]);
    const targets = new Set([...bundle.links.map((l) => l.target), ...outOf.map((l) => l.target)]);
    // 几处改成另几处（如三部勾院改为左、右计勾院）既不是单纯的合，也不是单纯的分
    if (sources.size > 1 && targets.size > 1) return "改";
    if (sources.size > 1) return "合";
    if (targets.size > 1) return "分";
    // 一对一的：记载明说改名、改置的为“改”，否则看目标原已在场（并入）为合、来源仍在（分出）为分
    const record = model.links.find((other) => other.source === link.source && other.target === link.target && sameMoment(other, link));
    if (record && (["rename", "reorganize"].includes(record.kind) || /改为|改置|改名|更名/.test(record.event || ""))) return "改";
    if (covers(link.target, link.moment)) return "合";
    if (covers(link.source, link.moment)) return "分";
    return "改";
  };
  // 合、分、改写在花青小牌里（底色同连线，字为纸色）
  const linkLabel = (g, px, py, kind, st) => {
    const w = textWidth(kind, st.label) + 6, h = st.label + 4;
    g.append("rect").attr("class", "link-kind-pill").attr("x", px - w / 2).attr("y", py - h / 2).attr("width", w).attr("height", h)
      .attr("rx", 3).attr("fill", LINK_INK);
    g.append("text").attr("class", "link-kind").attr("x", px).attr("y", py + st.label * 0.36)
      .attr("text-anchor", "middle").attr("font-size", st.label).text(kind);
  };
  // 默认（及悬停、选中别处时与之无关的连线）只在两端留短标记，不画贯穿各行的竖线，免得压过名字：
  // 来源一端一截短箭头，注“合入”“改为”或“分为几处”；目标起头处一个小三角，几处合入的注明处数。悬停、选中时才画整条
  // 榫卯接头：色带末端的尖头表示“去往别处”（分成几处就几个尖头），开头的凹口表示“接自别处”（几处并入就几个凹口）。
  // 形状只画在色带自己的端头上，不连线、不挪行；尖头旁写去向名称。点接头就地展开这次分合的小图（见 toggleLinkCard）。
  // 接头的形状由色带本身画出（见 jointShape）；这里只在接头处放一块透明的点击区，点开分合小图
  const drawJoint = (g, { px, y, h, head, bundle, kind }) => {
    const rowH = Math.min(h, 26), top = y - h / 2;
    g.append("rect").attr("class", `band-joint ${head ? "joint-head" : "joint-tail"}`).attr("data-joint-key", bundleKey(bundle))
      .attr("x", head ? px : px - 3).attr("y", top).attr("width", head ? 9 : 12).attr("height", rowH).attr("fill", "transparent")
      .style("pointer-events", "all").style("cursor", "pointer")
      .on("click", (event) => { event.stopPropagation(); toggleLinkCard(bundle, kind, px, y + h / 2, true); })
      .append("title").text("点开看这次分合的前后与原文");
    return 7;
  };
  // 悬停、选中某机构时，它的分合涉及的各段色带框线加深（代替原来的竖线）
  const markRelated = (bundle) => {
    const ids = new Set(bundle.links.flatMap((link) => [String(link.source), String(link.target)]));
    root.selectAll(".band[data-entity-id]").filter(function () { return ids.has(this.getAttribute("data-entity-id")); })
      .classed("joint-related", true);
  };
  // 接头所在那一段色带此刻的实际位置（聚焦时行会挪动，连线数据里的 y 是挪动前的）：
  // 按屏幕位置找本机构在该时刻收尾（out）或起头（in）的那一段，取接头所在的名称行中线，换回连线层坐标
  const jointAnchorY = (layer, id, px, side) => {
    const matrix = layer.node().getScreenCTM?.();
    if (!matrix) return null;
    const sx = new DOMPoint(px, 0).matrixTransform(matrix).x;
    const shapes = [...root.node().querySelectorAll(`.band[data-entity-id="${id}"] > path.band-shape, .band[data-entity-id="${id}"] > rect`)]
      .map((node) => node.getBoundingClientRect()).filter((r) => r.width && r.height)
      .filter((r) => (side === "out" ? Math.abs(r.right - sx) < 14 : Math.abs(r.left - sx) < 4));
    if (!shapes.length) return null;
    const r = shapes[0];
    const sy = r.height > 60 ? r.top + 14 : (r.top + r.bottom) / 2;
    return new DOMPoint(sx, sy).matrixTransform(matrix.inverse()).y;
  };
  const titleOfOrg = (id) => model.orgById.get(id)?.title || String(id);
  const STUB = { len: 7, head: 4, half: 3.2 };
  const VERB = { 合: "合入", 分: "分出", 改: "改为" };
  const drawStubs = (layer, bundle, level, kind) => {
    const outer = layer.append("g").attr("class", `${level === "faint" ? "" : appearClass} link-bundle link-stub`).attr("data-level", level);
    const g = outer.append("g").attr("opacity", level === "faint" ? 0.9 : level === "context" ? LINK_STYLE.context.opacity : 1);
    const inferredTime = bundle.links.some((link) => link.inferredTime);
    outer.append("title").text([...new Set(bundle.links.map((link) => link.title))].join("\n") + (inferredTime ? "\n（时间推定，辞典未载）" : ""));
    const px = bundle.x;
    const q = inferredTime ? "?" : "";
    // 同一处已写了别的连线标记（如粮料院分出处紧挨着另一条“合入”），后写的不再写字，只留箭头，详情见悬停
    const extentOf = (tx, text, anchor) => {
      const w = textWidth(text, TYPE.small);
      const x0 = anchor === "end" ? tx - w : tx;
      return [x0, x0 + w];
    };
    const tag = (tx, y, text, anchor) => {
      const [x0, x1] = extentOf(tx, text, anchor);
      // 与本图层里已写的标记比（按已画出的文字算，重画时不会累计）
      const clash = [...layer.node().querySelectorAll(".link-stub-tag")].some((node) => {
        const ox = Number(node.getAttribute("x")), oy = Number(node.getAttribute("y")) - TYPE.small * 0.36;
        const [o0, o1] = extentOf(ox, node.textContent, node.getAttribute("text-anchor"));
        return Math.abs(oy - y) < TYPE.small && o0 < x1 + 3 && x0 < o1 + 3;
      });
      if (clash) return null;
      return g.append("text").attr("class", "link-stub-tag").attr("x", tx).attr("y", y + TYPE.small * 0.36)
        .attr("text-anchor", anchor).attr("font-size", TYPE.small).text(text);
    };
    // 箭头所在行：右边到同行下一段色带之间的空隙，左边到本段色带起点的长度
    const rowRoom = (y) => {
      const inRow = [...itemByOrg.values()].filter((item) => item.y - 1 <= y && y <= item.y + item.stripe + 1);
      // 紧接着在本处起头的别的色带（如粮料院 980 年分出、同行接着画的马军粮料院）也算挡住右边
      const starts = inRow.flatMap((item) => item.org.intervals.filter((span) => Math.abs(x(span.end) - px) >= 2).map((span) => x(span.start)))
        .filter((sx) => sx > px - 1);
      const ends = inRow.flatMap((item) => item.org.intervals.filter((span) => Math.abs(x(span.end) - px) < 2).map((span) => x(span.start)));
      return { right: Math.min(Infinity, ...starts) - px, left: ends.length ? px - Math.max(...ends) : 0 };
    };
    // 末端尖头，旁边写去向名称；右边放不下就写进本段末端内侧，名称放不下退回短语（合入、分为几处），再放不下只留形状
    const out = (link, n, names, short) => {
      let y = link.y0;
      const inner = drawJoint(g, { id: link.source, px, y, h: link.h0, n, head: false, bundle, kind });
      y = jointAnchorY(layer, link.source, px, "out") ?? y;
      const room = rowRoom(y);
      // 去向名称写在色带末端右侧；放不下就写进末端内侧（让开接头）
      for (const text of [`→ ${names}${q}`, short]) {
        const need = textWidth(text, TYPE.small) + 4;
        // 只写在色带末端右侧的空白里；写进框内会压住机构名，放不下就换短语，再放不下不写（点接头看小图）
        if (room.right - 12 >= need) { tag(px + 11, y, text, "start"); return; }
      }
    };
    const into = (link, n) => drawJoint(g, { id: link.target, px, y: link.y1, h: link.h1, n, head: true, bundle, kind });
    const namesOf = (ids) => [...new Set(ids.map(titleOfOrg))].join("、");
    if (bundle.kind === "merge") {
      const last = bundle.links[0];
      const sources = new Set([...bundle.links, ...model.links.filter((other) => other.target === last.target && sameMoment(other, last))]
        .map((link) => link.source)).size;
      const seen = new Set();
      for (const link of bundle.links.filter((item) => !item.sameRow)) {
        if (seen.has(link.y0)) continue;
        seen.add(link.y0);
        out(link, 1, titleOfOrg(link.target), (VERB[kind] || kind) + q);
      }
      into(last, Math.max(1, sources));
    } else {
      // 处数按同一来源同一时刻的全部去向数（去向分在不同行时连线会拆成几束，不能只数本束）
      const first = bundle.links[0];
      const targets = new Set([...bundle.links, ...model.links.filter((other) => other.source === first.source && sameMoment(other, first))]
        .map((link) => link.target));
      out(first, targets.size, namesOf([...targets]), targets.size > 1 ? `${kind === "改" ? "改为" : "分为"}${targets.size}处${q}` : `${VERB[kind] || kind}${q}`);
      const seen = new Set();
      for (const link of bundle.links) { if (!seen.has(link.y1)) { seen.add(link.y1); into(link, 1); } }
    }
  };
  // 选中机构时它的连线（强）上的“合／分／改”小牌可点：就地展开这次分合的时间与原文，再点或点卡片收起
  const linkCardLayer = overlay.append("g").attr("class", "link-card-layer");
  let linkCardKey = null;
  const bundleKey = (bundle) => bundle.links.map((link) => `${link.source}:${link.target}:${link.moment.toFixed(3)}`).sort().join("|");
  // 小图展开时，这次分合涉及的各段色带框线加深
  const markJoints = (key, on) => {
    const ids = new Set(key.split("|").flatMap((part) => part.split(":").slice(0, 2)));
    root.selectAll(".band[data-entity-id]").filter(function () { return ids.has(this.getAttribute("data-entity-id")); })
      .classed("joint-active", on);
  };
  const closeLinkCard = () => { if (linkCardKey) markJoints(linkCardKey, false); linkCardLayer.selectAll("*").remove(); linkCardKey = null; };
  const toggleLinkCard = (bundle, kind, px, py, below = false) => {
    const key = bundleKey(bundle);
    const reopen = linkCardKey !== key;
    closeLinkCard();
    if (!reopen) return;
    linkCardKey = key;
    const records = bundle.links.map((link) => model.links.find((other) => other.source === link.source && other.target === link.target && sameMoment(other, link))).filter(Boolean);
    const titleOf = (id) => model.orgById.get(id)?.title || String(id);
    const names = (ids) => [...new Set(ids.map(titleOf))].join("、");
    const word = { 合: "合并", 分: "分出", 改: "改置" }[kind] || kind;
    const SIZE = TYPE.small, W = 250, PAD = 8, LINE = SIZE + 5;
    const wrap = (text, max) => {
      const lines = [];
      let line = "";
      for (const ch of [...text]) {
        if (textWidth(line + ch, SIZE) > W - PAD * 2) { lines.push(line); line = ""; if (lines.length === max) break; }
        line += ch;
      }
      if (lines.length < max && line) lines.push(line);
      else if (lines.length === max && lines.length) lines[max - 1] = lines[max - 1].slice(0, -1) + "…";
      return lines;
    };
    markJoints(key, true);
    // 小图：左列是之前的机构、右列是之后的机构（同一时刻同一去向或同一来源的全部算上，含同一行承接的），中间连线
    const first = bundle.links[0];
    const all = model.links.filter((other) => sameMoment(other, first)
      && (bundle.links.some((l) => l.target === other.target) || bundle.links.some((l) => l.source === other.source)));
    const before = [...new Set([...bundle.links, ...all].map((l) => titleOf(l.source)))];
    const after = [...new Set([...bundle.links, ...all].map((l) => titleOf(l.target)))];
    const head = [`${Math.floor(first.moment)}年 · ${word}`];
    const time = records[0]?.time ? [records[0].time] : [];
    // 引文常是整条词条释文：只留写到这次年份的句子（按年号纪年“至道二年”等匹配，与详情栏同一做法），匹配不到才用全文
    const relevant = (text, rawTime) => {
      const key = /([\u4e00-\u9fff]{2}(?:元|[〇一二三四五六七八九十]+)年)/.exec(String(rawTime || "").replace(/^[北南]宋/, ""))?.[1];
      const clauses = String(text || "").split(/(?<=[。；])/).map((item) => item.replace(/^[①-⑳\s]+/, "").trim()).filter(Boolean);
      const picked = key ? clauses.filter((item) => item.includes(key)) : [];
      return (picked.length ? picked : clauses).join("");
    };
    const quote = [...new Set(records.map((record) => relevant(record.quotation, record.time)).filter(Boolean))].join("");
    const body = quote ? wrap(`原文：${quote}`, 4) : ["原文：未载"];
    const topLines = [...head.map((t) => ["head", t]), ...time.map((t) => ["muted", t])];
    const BOX_H = SIZE + 8, BOX_GAP = 5, TRUNK = 26;
    const boxW = (list) => Math.min((W - PAD * 2 - TRUNK) / 2, Math.max(...list.map((t) => textWidth(t, SIZE))) + 12);
    const wBefore = boxW(before), wAfter = boxW(after);
    const colH = (list) => list.length * BOX_H + (list.length - 1) * BOX_GAP;
    const diagramH = Math.max(colH(before), colH(after));
    const diagramTop = PAD + topLines.length * LINE + 4;
    const bodyTop = diagramTop + diagramH + 8;
    const h = bodyTop + body.length * LINE + PAD - 4;
    // 从接头点开的：放在色带下方、略偏左，不盖住色带本身；从“合／分”小牌点开的：放在小牌右侧
    const bx = below ? Math.max(4, Math.min(px - 24, viewWidth - W - 6)) : Math.min(px + 14, viewWidth - W - 6);
    const by = below ? py + 24 : Math.max(4, py - h / 2);
    const card = linkCardLayer.append("g").attr("class", "link-card").style("pointer-events", "all").style("cursor", "pointer")
      .on("click", (event) => { event.stopPropagation(); closeLinkCard(); });
    card.append("path").attr("d", below ? `M${px},${py} V${by}` : `M${px + 4},${py} H${bx}`).attr("stroke", LINK_INK).attr("stroke-width", 0.8).attr("stroke-dasharray", "3 2");
    card.append("rect").attr("x", bx).attr("y", by).attr("width", W).attr("height", h).attr("rx", 3)
      .attr("fill", "#fbf8f1").attr("stroke", LINK_INK).attr("stroke-width", 0.9);
    topLines.forEach(([cls, text], index) => card.append("text").attr("class", `link-card-${cls}`).attr("x", bx + PAD)
      .attr("y", by + PAD + SIZE + index * LINE - 2).attr("font-size", SIZE).text(text));
    const fitName = (text, width) => {
      let name = text;
      while (name.length > 2 && textWidth(name, SIZE) > width - 8) name = `${name.slice(0, -2)}…`;
      return name;
    };
    const column = (list, left, width) => {
      const y0 = by + diagramTop + (diagramH - colH(list)) / 2;
      return list.map((text, index) => {
        const y = y0 + index * (BOX_H + BOX_GAP);
        card.append("rect").attr("class", "link-card-box").attr("x", left).attr("y", y).attr("width", width).attr("height", BOX_H).attr("rx", 2);
        card.append("text").attr("class", "link-card-name").attr("x", left + width / 2).attr("y", y + BOX_H / 2 + SIZE * 0.36)
          .attr("text-anchor", "middle").attr("font-size", SIZE).text(fitName(text, width));
        return y + BOX_H / 2;
      });
    };
    const leftX = bx + PAD, rightX = leftX + wBefore + TRUNK;
    const ysBefore = column(before, leftX, wBefore), ysAfter = column(after, rightX, wAfter);
    const trunkX = leftX + wBefore + TRUNK / 2;
    const ys = [...ysBefore, ...ysAfter];
    const wire = [`M${trunkX},${Math.min(...ys)} V${Math.max(...ys)}`,
      ...ysBefore.map((y) => `M${leftX + wBefore},${y} H${trunkX}`), ...ysAfter.map((y) => `M${trunkX},${y} H${rightX}`)].join(" ");
    card.append("path").attr("class", "link-card-wire").attr("d", wire);
    body.forEach((text, index) => card.append("text").attr("class", "link-card-body").attr("x", bx + PAD)
      .attr("y", by + bodyTop + SIZE + index * LINE - 2).attr("font-size", SIZE).text(text));
  };
  // 名字、注记在连线层坐标下的框（屏幕框按连线层的变换换算回来）；一次悬停、选中重画时只量一遍
  let textBoxCache = null;
  const textBoxesIn = (layerNode, selector) => {
    const matrix = layerNode.getScreenCTM?.();
    if (!matrix) return [];
    const inverse = matrix.inverse();
    return [...root.node().querySelectorAll(selector)].flatMap((node) => {
      const r = node.getBoundingClientRect();
      if (!r.width || !r.height) return [];
      const a = new DOMPoint(r.left, r.top).matrixTransform(inverse), b = new DOMPoint(r.right, r.bottom).matrixTransform(inverse);
      return [{ x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x), y0: Math.min(a.y, b.y), y1: Math.max(a.y, b.y) }];
    });
  };
  const boxesIn = (layerNode) => {
    if (textBoxCache?.node !== layerNode) {
      textBoxCache = { node: layerNode, names: textBoxesIn(layerNode, "text.band-label, text.staff-text, text.staff-header"),
        notes: textBoxesIn(layerNode, "text.annotation, text.note"), pills: [] };
    }
    return textBoxCache;
  };
  const overlaps = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
  // “合／分／改”小牌不压注记：先放在连线左侧（原位），压到注记或别的小牌就换到右侧，再沿连线上下挪一格、两格
  const placePill = (layer, g, lineX, py, kind, st) => {
    const w = textWidth(kind, st.label) + 6, h = st.label + 4;
    const boxes = boxesIn(layer.node());
    const boxAt = ([cx, cy]) => ({ x0: cx - w / 2, x1: cx + w / 2, y0: cy - h / 2, y1: cy + h / 2 });
    const candidates = [0, 1, -1, 2, -2].flatMap((k) => [-1, 1].map((side) => [lineX + side * 8, py + k * (h + 3)]));
    const pick = candidates.find((c) => ![...boxes.notes, ...boxes.pills].some((other) => overlaps(boxAt(c), other))) || candidates[0];
    boxes.pills.push(boxAt(pick));
    linkLabel(g, pick[0], pick[1], kind, st);
    return pick;
  };
  // 同一时刻、流向同一目标的几条（合），或同一来源流向几处的（分），并成一根竖线——
  // 来源各点一个圆点，目标各画一个箭头；合画实线、分画虚线，每束只在箭头旁注一个字
  const drawBundle = (layer, bundle, level) => {
    const st = LINK_STYLE[level];
    const kind = kindOf(bundle);
    if (DIRECT_ONLY && (level === "faint" || level === "context")) { drawStubs(layer, bundle, level, kind); return; }
    // 直属版不再画竖线：分合一律由色带的接头形状与去向文字表示；悬停、选中时只把这次分合涉及的色带框线加深
    if (DIRECT_ONLY) {
      drawStubs(layer, bundle, level, kind);
      if (level === "strong") markRelated(bundle);
      return;
    }
    // 淡入动画管外层的透明度，强弱分级（如无关连线淡到 0.2）放在里层；放在同一层会被动画结束时的不透明盖掉
    const outer = layer.append("g").attr("class", `${level === "faint" ? "" : appearClass} link-bundle`).attr("data-level", level);
    const g = outer.append("g").attr("opacity", st.opacity);
    // 时间据他书推定的（原文写“据 CBDB”等）：字后加“?”，悬停注明
    const inferredTime = bundle.links.some((link) => link.inferredTime);
    outer.append("title").text([...new Set(bundle.links.map((link) => link.title))].join("\n") + (inferredTime ? "\n（时间推定，辞典未载）" : ""));
    const px = bundle.x;
    const dash = kind === "分" ? st.dash : null;
    const segment = (from, to, arrow) => {
      const dir = Math.sign(to - from) || 1;
      const end = arrow ? to - dir * (st.head - 1) : to;
      // 经过机构名字（含编制行的职名）的那几段画淡，字完整可读；其余照常
      const lo = Math.min(from, end), hi = Math.max(from, end);
      const cuts = boxesIn(layer.node()).names.filter((b) => px >= b.x0 - 1 && px <= b.x1 + 1 && b.y1 > lo && b.y0 < hi)
        .map((b) => [Math.max(lo, b.y0 - 1), Math.min(hi, b.y1 + 1)]).sort((a, b) => a[0] - b[0])
        .reduce((merged, cut) => { const last = merged.at(-1); if (last && cut[0] <= last[1]) last[1] = Math.max(last[1], cut[1]); else merged.push(cut); return merged; }, []);
      const solid = [];
      let at = lo;
      for (const [a, b] of cuts) { if (a > at) solid.push([at, a]); at = Math.max(at, b); }
      if (hi > at) solid.push([at, hi]);
      for (const [a, b] of cuts) g.append("path").attr("d", `M${px},${a} V${b}`).attr("fill", "none")
        .attr("stroke", LINK_INK).attr("stroke-width", st.width).attr("stroke-opacity", 0.22).attr("stroke-dasharray", dash);
      for (const [a, b] of solid) {
        const d = `M${px},${a} V${b}`;
        // 纸色描边窄而半透明：压过色带时让线清楚
        g.append("path").attr("d", d).attr("fill", "none").attr("stroke", LINK_HALO).attr("stroke-width", st.width + 1.6).attr("stroke-opacity", 0.55);
        g.append("path").attr("d", d).attr("fill", "none")
          .attr("stroke", LINK_INK).attr("stroke-width", st.width).attr("stroke-dasharray", dash);
      }
      if (arrow) g.append("path").attr("d", `M${px - st.half},${to - dir * st.head} L${px},${to} L${px + st.half},${to - dir * st.head} Z`).attr("fill", LINK_INK);
    };
    let labelAt;
    if (bundle.kind === "merge") {
      const to = bundle.links[0].y1;
      for (const side of [-1, 1]) {
        const ys = bundle.links.map((link) => link.y0).filter((y) => Math.sign(y - to) === side);
        if (ys.length) segment(side < 0 ? Math.min(...ys) : Math.max(...ys), to, true);
      }
      for (const link of bundle.links) {
        // 同一行的来源：圆点放在接缝左侧，一小段横线接进合并点
        const cx = link.sameRow ? px - st.r * 2 - 4 : px;
        if (link.sameRow) g.append("path").attr("d", `M${cx},${link.y0} H${px}`).attr("stroke", LINK_INK).attr("stroke-width", st.width);
        g.append("circle").attr("cx", cx).attr("cy", link.y0).attr("r", st.r).attr("fill", LINK_INK).attr("stroke", LINK_HALO).attr("stroke-width", 1.2);
      }
      const near = bundle.links.filter((link) => !link.sameRow).map((link) => link.y0).reduce((best, y) => (Math.abs(y - to) < Math.abs(best - to) ? y : best));
      labelAt = to + Math.sign(near - to) * Math.min(bundle.links[0].h1 / 2 + 8, Math.abs(near - to) / 2);
    } else {
      const from = bundle.links[0].y0;
      for (const side of [-1, 1]) {
        const ys = bundle.links.map((link) => link.y1).filter((y) => Math.sign(y - from) === side).sort((a, b) => (a - b) * side);
        ys.forEach((y, index) => segment(index ? ys[index - 1] : from, y, true));
      }
      g.append("circle").attr("cx", px).attr("cy", from).attr("r", st.r).attr("fill", LINK_INK).attr("stroke", LINK_HALO).attr("stroke-width", 1.2);
      const near = bundle.links.map((link) => link.y1).reduce((best, y) => (Math.abs(y - from) < Math.abs(best - from) ? y : best));
      labelAt = from + Math.sign(near - from) * Math.min(bundle.links[0].h0 / 2 + 8, Math.abs(near - from) / 2);
    }
    // 底图上的细线不注字（全图连线多，字一多就乱）；悬停、选中时才注
    // 注在竖线左侧（此刻之前目标尚未开始，右侧起头处有名称与 ▲ 注记）
    const pill = level !== "faint" && level !== "context" ? placePill(layer, g, px, labelAt, inferredTime ? `${kind}?` : kind, st) : null;
    if (level === "strong") {
      g.select("rect.link-kind-pill:last-of-type").style("pointer-events", "all").style("cursor", "pointer")
        .on("click", (event) => { event.stopPropagation(); toggleLinkCard(bundle, kind, pill[0], pill[1]); })
        .append("title").text("点开看这次分合的时间与原文");
    }
  };
  // 把连线分束：先按（时刻、目标）并合并的，余下按（时刻、来源）并分出的，再余下的各自一束
  const bundleLinks = (links) => {
    const at = (link) => Math.round(link.x * 2) / 2;
    const groups = d3.group(links, (link) => `${at(link)}>${link.target}`);
    const bundles = [];
    const rest = [];
    for (const group of groups.values()) {
      if (new Set(group.map((link) => link.source)).size > 1) bundles.push({ kind: "merge", x: group[0].x, links: group });
      else rest.push(...group);
    }
    for (const group of d3.group(rest, (link) => `${at(link)}<${link.source}`).values()) {
      bundles.push({ kind: group.length > 1 ? "split" : "merge", x: group[0].x, links: group });
    }
    // 只有同一行承接、没有别处来源或去向的束不画（同行首尾相接本身即表示承接）；分出时同行的去向也不另画
    return bundles.map((bundle) => (bundle.kind === "merge" ? bundle : { ...bundle, links: bundle.links.filter((link) => !link.sameRow) }))
      .filter((bundle) => bundle.links.some((link) => !link.sameRow));
  };
  const shifted = (link) => ({ ...link, y0: link.y0 + rowShift(link.y0), y1: link.y1 + rowShift(link.y1) });
  let farLayer = null;
  if (DIRECT_ONLY) {
    farLayer = root.insert("g", () => textLayer.node()).attr("class", "far-links").style("pointer-events", "none");
    for (const bundle of bundleLinks(farLinks)) drawBundle(farLayer, bundle, "faint");
  }
  // 悬停、选中时整套连线改在悬停层重画（相关的加粗、其余仍为底图细线），底图层暂隐，免得同一条线叠画两遍
  const clearHoverLinks = () => {
    hoverLinks.selectAll("*").remove();
    root.selectAll(".band.joint-related").classed("joint-related", false);
    textBoxCache = null;
    farLayer?.style("display", null);
  };
  // 展开的分合卡片只跟着它那条连线：连线不再加粗（换了选中、取消选中）就收起
  const syncLinkCard = (strongBundles) => {
    if (linkCardKey && !strongBundles.some((bundle) => bundleKey(bundle) === linkCardKey)) closeLinkCard();
  };
  // primary：选中或悬停的机构，其连线（所在的整束）为主；secondary：焦点内其他机构，其连线降为次要
  const showLinksOf = (primary, secondary = []) => {
    clearHoverLinks();
    const touches = (ids) => (link) => ids.includes(link.source) || ids.includes(link.target);
    // 演变链：自选中（或悬停）的机构前后一直追到底，链上的线（含合并、分出后去向此后的变化）都按主要的画
    const linkKey = (link) => `${link.source}:${link.target}:${link.moment.toFixed(3)}`;
    const chain = new Set([...traceLineage(farLinks, primary.filter((id) => id != null)).links].map(linkKey));
    const onChain = (link) => chain.has(linkKey(link));
    const links = farLinks.filter((link) => touches([...primary, ...secondary])(link) || onChain(link));
    if (!DIRECT_ONLY) {
      for (const link of links) hoverLinks.append("path").attr("d", link.d).attr("fill", "none").attr("stroke", GOLD).attr("stroke-width", 3)
        .attr("stroke-dasharray", "4 3");
      return;
    }
    // 悬停的机构自己没有演变线（如度支这类分部）：有选中的照常显示选中机构的连线；
    // 没有选中的，其余连线照样按淡化画出，不能整图一条都没有
    if (!links.length) {
      const focus = [...sideState.focusIds];
      if (focus.length && !focus.every((id) => primary.includes(id))) return showLinksOf(focus, [...(focusKeep || [])]);
      if (![...primary, ...secondary].some((id) => id != null)) return;
    }
    // 其余连线按（重排后的）位置补画，所有演变线始终可见；与焦点无关，随无关的行一起淡化
    farLayer?.style("display", "none");
    for (const bundle of bundleLinks(farLinks.filter((link) => !links.includes(link)).map(shifted))) drawBundle(hoverLinks, bundle, "context");
    const bundles = bundleLinks(links.map(shifted));
    // 次要的先画，主要的压在上面
    const isPrimary = (bundle) => bundle.links.some((link) => touches(primary)(link) || onChain(link));
    for (const bundle of bundles.filter((b) => !isPrimary(b))) drawBundle(hoverLinks, bundle, "mid");
    for (const bundle of bundles.filter(isPrimary)) drawBundle(hoverLinks, bundle, "strong");
    syncLinkCard(bundles.filter(isPrimary));
  };
  // ── 时期着色：各色带按所在时期上色。沿横轴的渐变，时期交替处前后各 5 像素过渡；
  // 只替换实色填充（文字、虚线框等带透明度的不动）
  for (const [id, key] of [["period-inst", "inst"], ["period-trunk", "trunk"]]) {
    const gradient = defs.append("linearGradient").attr("id", id).attr("gradientUnits", "userSpaceOnUse")
      .attr("x1", x(START)).attr("x2", x(END)).attr("y1", 0).attr("y2", 0);
    const span = x(END) - x(START);
    const offset = (px) => Math.max(0, Math.min(1, (px - x(START)) / span));
    PHASES.forEach((phase, index) => {
      const color = periodColor(phase)[key];
      const a = index === 0 ? x(START) : x(phase.from) + 5;
      const b = index === PHASES.length - 1 ? x(END) : x(phase.to) - 5;
      gradient.append("stop").attr("offset", offset(Math.min(a, (x(phase.from) + x(phase.to)) / 2))).attr("stop-color", color);
      gradient.append("stop").attr("offset", offset(Math.max(b, (x(phase.from) + x(phase.to)) / 2))).attr("stop-color", color);
    });
  }
  // 直属版：时期是三司长官制度的变化，只着在三司主带（与顶部表头）上；其余机构一律暗褐，不随三司的时期变色
  const periodFill = DIRECT_ONLY ? new Map([[COLOR.trunk, "url(#period-trunk)"]])
    : new Map([[COLOR.institution, "url(#period-inst)"], [COLOR.branch, "url(#period-inst)"], [COLOR.group, "url(#period-inst)"], [COLOR.trunk, "url(#period-trunk)"]]);
  root.selectAll("rect, path").each(function () {
    const fill = this.getAttribute("fill");
    if (periodFill.has(fill) && !this.hasAttribute("fill-opacity") && !this.hasAttribute("opacity")) this.setAttribute("fill", periodFill.get(fill));
  });

  // 聚焦某机构：它的演变虚线画出，虚线另一头的机构稍淡显示，其余虚化；null 取消
  // 色带太短而没写名称的：聚焦时补写名称（纸色底）。聚焦的机构写在最长一段旁；
  // 虚线另一头的机构写在虚线落到的那一段旁——那一段本身没写名称就补（即使它别的段写了，离得远也认不出），稍淡
  const labelIfHidden = (id, related, atX = null, done = new Set()) => {
    const org = model.orgById.get(id);
    const chart = root.node();
    if (!org) return;
    const boxes = [...chart.querySelectorAll(`.band[data-entity-id="${id}"]`)].map((node) => node.getBBox()).filter((box) => box.width || box.height);
    if (!boxes.length) return;
    const names = [...chart.querySelectorAll(`text[data-entity-id="${id}"]:not(.ctx-hidden)`)].filter((t) => t.textContent.includes(org.title)).map((t) => t.getBBox());
    let box;
    if (atX == null) {
      if (names.length) return;
      box = boxes.reduce((p, q) => (q.width > p.width ? q : p));
    } else {
      const gap = (b) => (atX < b.x ? b.x - atX : atX > b.x + b.width ? atX - b.x - b.width : 0);
      box = boxes.reduce((p, q) => (gap(q) < gap(p) ? q : p));
      // 这一段上、或同一行附近（150 像素内）已写着它的名称的，不再补写，免得一行里出现两个同名
      const near = 150;
      if (names.some((n) => n.x < box.x + box.width + near && n.x + n.width > box.x - near && Math.abs(n.y + n.height / 2 - (box.y + box.height / 2)) < box.height)) return;
    }
    const key = `${id}:${Math.round(box.x)}:${Math.round(box.y)}`;
    if (done.has(key)) return;
    done.add(key);
    const shift = rowShift(box.y + box.height / 2);
    box = { x: box.x, y: box.y + shift, width: box.width, height: box.height };
    // 名称写成带纸色描边的字，由一小段引线从色带端头引出；不加方框（方框像一段色带，会被误读成时段）
    // 字号、字体与该机构图上原有的名称一致（按层级），同一机构两处名称不能一大一小
    const level = itemByOrg.get(id)?.level ?? levelOf(model, org, new Map());
    const size = isFocusOrg(id) ? focusFont() : 13, lead = 8, width = textWidth(org.title, size) + lead + 2;
    // 同一行紧跟着“＋N”的，名称写在按钮后面，不盖住按钮
    const toggle = chart.querySelector(`g.direct-toggles > g[data-entity-id="${id}"]`)?.getBBox();
    const after = toggle && Math.abs(toggle.y + toggle.height / 2 - (box.y + box.height / 2)) < box.height && toggle.x >= box.x ? toggle.x + toggle.width : box.x + box.width;
    const right = after + 4;
    const mid0 = box.y + box.height / 2;
    // 补写的名称彼此、与图上已写的字都不能相压：右边放不下或压字就放左边，两边都压就不写
    const placed = done.boxes || (done.boxes = [...chart.querySelectorAll("text:not(.ctx-hidden)")]
      .filter((t) => !t.closest(".hover-names, .grid-layer, .top-event-notes"))
      .map((t) => { try { const b = t.getBBox(); const dy = rowShift(b.y + b.height / 2); return { x0: b.x, x1: b.x + b.width, y0: b.y + dy, y1: b.y + b.height + dy }; } catch { return null; } })
      .filter((b) => b && b.x1 > b.x0));
    const rectAt = (left) => (left ? { x0: Math.max(x(START), box.x - 4 - width), x1: box.x - 2 } : { x0: right + 2, x1: right + width });
    const clear = (r) => r.x1 <= x(END) + 2 && r.x0 >= x(START) - 2
      && !placed.some((b) => b.x0 < r.x1 + 3 && b.x1 > r.x0 - 3 && b.y0 < mid0 + size / 2 + 1 && b.y1 > mid0 - size / 2 - 1);
    // 两边都压字时仍要写（悬停补名是临时的，字带纸色描边可压在别的字上）：放在出界少、压字少的一边
    const inside = (r) => r.x1 <= x(END) + 2 && r.x0 >= x(START) - 2;
    let toLeft = !clear(rectAt(false));
    if (toLeft && !clear(rectAt(true))) toLeft = !inside(rectAt(false)) && inside(rectAt(true));
    placed.push({ ...rectAt(toLeft), y0: mid0 - size / 2 - 1, y1: mid0 + size / 2 + 1 });
    const px = toLeft ? Math.max(x(START), box.x - 4 - width) : right;
    // 名称画在最上层（收展按钮之上），免得被“＋N”挡住
    let layer = root.select("g.hover-names");
    if (layer.empty()) layer = root.append("g").attr("class", "overlay-layer hover-names").style("pointer-events", "none");
    else layer.raise();
    // 淡入动画管外层的透明度，稍淡（相关机构）放在里层，免得被动画盖掉
    const g = layer.append("g").attr("class", `hover-name ${appearClass}`).append("g").attr("opacity", related && !focusKeep ? 0.75 : 1);
    const mid = box.y + box.height / 2;
    const edge = toLeft ? box.x : after;
    const textX = toLeft ? px : px + lead;
    g.append("path").attr("d", `M${edge},${mid} H${toLeft ? px + width - lead + 2 : px + lead - 2}`)
      .attr("stroke", COLOR.ink).attr("stroke-width", 0.8).attr("fill", "none");
    g.append("text").attr("x", textX).attr("y", mid + size * 0.36).attr("font-size", size)
      .style("fill", COLOR.ink).style("font-family", LEVEL_FONT_FAMILY)
      .style("paint-order", "stroke").style("stroke", "rgba(245, 243, 236, 0.95)").style("stroke-width", "3px").style("stroke-linejoin", "round")
      .text(org.title);
  };
  // 悬停或选中某机构时，与它有演变关系、排在它下方的行临时移到它紧下面（动画），取消时移回；
  // rowShift(y) 给出 y 所在行当前的临时位移，连线与补写的名称按移动后的位置画
  let rowShift = () => 0;
  let reorderRows = () => {};
  // 色带内写不下的名称（补在色带外，会压住连线、注记）只在悬停时补；选中后静止的状态不补
  let hovering = false;
  let pendingReorder = false;
  const drawFocusMarks = (id, late) => {
    clearHoverLinks();
    root.select("g.hover-names").selectAll("*").remove();
    appearClass = late ? "appear-late" : "appear";
    const selectedFocus = focusKeep && sideState.focusIds.has(id);
    showLinksOf(selectedFocus ? [...sideState.focusIds] : [id], selectedFocus ? [...focusKeep] : []);
    if (!DIRECT_ONLY) return;
    const done = new Set();
    if (!hovering) return;
    showDestinations(id);
    labelIfHidden(id, false, null, done);
    for (const link of farLinks) {
      if (selectedFocus) continue; // 同一机构已有独立行和名称，短段不再重复补名压住相邻段
      if (!selectedFocus && link.source !== id && link.target !== id) continue;
      labelIfHidden(link.source, link.source !== id, link.x, done);
      labelIfHidden(link.target, link.target !== id, link.x, done);
    }
  };
  const focusWithLinks = (id, { reorder = true } = {}) => {
    // 切换到不重排的官职或已选机构时，也必须取消上一对象的待执行重排。
    clearTimeout(reorderTimer);
    pendingReorder = false;
    externalLayer.selectAll('*').remove();
    clearHoverLinks();
    root.select("g.hover-names").selectAll("*").remove();
    // 要挪行的，连线与名称等挪完再画（见 reorderRows）；不挪的现在就画
    // 聚焦时只有选中的机构决定布局；悬停别的机构不挪行，免得整图跳动、误触
    const keepLayout = sideState.focusIds.size > 1 || (sideState.selected != null && id !== sideState.selected);
    const moving = DIRECT_ONLY && reorder && !keepLayout ? reorderRows(id) : false;
    if (id == null) { focusOrg(null); return; }
    focusOrg(id, [...(focusKeep || []), ...farLinks.filter((link) => link.source === id || link.target === id)
      .map((link) => (link.source === id ? link.target : link.source))]);
    if (!moving) drawFocusMarks(id, false);
  };
  const pauseHoverReorder = id => {
    if (!pendingReorder) return;
    clearTimeout(reorderTimer);
    pendingReorder = false;
    drawFocusMarks(id, false);
  };
  restSelection = () => { hovering = false; if (DIRECT_ONLY) focusWithLinks(sideState.selected); };
  // 存在状态与层级图一致：确定画实色；可能（时间是区间、未到终点）底色变淡并沿完整轮廓画虚线；
  // 推定、弱推定保留实线并整体淡化（55%、20%）。用遮罩按时间分段改深浅，色带内部不出现竖向接缝；
  // 名称在文字层，不受遮罩影响，始终清晰。
  if (!measureOnly) {
    // “可能”的浅底由轮廓模块单独处理，不能再把边线一起遮淡。
    const EXIST_ALPHA = { possible: 1, presumed: 0.55, weak: 0.2 };
    const orgById = new Map([...itemByOrg.values()].map((item) => [String(item.org.id), item.org]));
    // 遮罩范围只取该机构色带自身的外框。范围设得极大时，悬停换行的位移动画中
    // 浏览器合成整块遮罩层会失败，整页闪成空白（逐帧录屏可见）。
    const maskedByOrg = new Map();
    // 聚焦时组框只在部名那一行铺的底色（family-frame-head）也按存续状态变淡
    // 组框只表示上下级归属，不随存续状态变淡（不确定性由机构自己的框表达）
    root.selectAll(".band, .family-frame-head").each(function (datum) {
      const org = datum?.org || orgById.get(this.getAttribute("data-entity-id"));
      if (!org || isUndatedMember(org) || !(org.existence || []).some((segment) => segment.state !== "certain")) return;
      if (!maskedByOrg.has(org.id)) maskedByOrg.set(org.id, { org, nodes: [] });
      maskedByOrg.get(org.id).nodes.push(this);
    });
    for (const { org, nodes } of maskedByOrg.values()) {
      const boxes = nodes.map((node) => node.getBBox?.()).filter((box) => box && box.width);
      if (!boxes.length) continue;
      const mx0 = Math.min(...boxes.map((box) => box.x)) - 4;
      const my0 = Math.min(...boxes.map((box) => box.y)) - 4;
      const mw = Math.max(...boxes.map((box) => box.x + box.width)) + 4 - mx0;
      const mh = Math.max(...boxes.map((box) => box.y + box.height)) + 4 - my0;
      for (const fillOnly of [false, true]) {
        const targets = nodes.filter(node => node.classList.contains("family-frame-head") === fillOnly);
        if (!targets.length) continue;
        const id = `existence-mask-${org.id}${fillOnly ? '-fill' : ''}`;
        const mask = defs.append("mask").attr("id", id).attr("maskUnits", "userSpaceOnUse")
          .attr("x", mx0).attr("y", my0).attr("width", mw).attr("height", mh);
        mask.append("rect").attr("x", mx0).attr("y", my0).attr("width", mw).attr("height", mh).attr("fill", "#fff");
        for (const segment of org.existence.filter((item) => item.state !== "certain")) {
          const level = Math.round(255 * (fillOnly && segment.state === "possible" ? 0.35 : EXIST_ALPHA[segment.state]));
          const sx0 = Math.max(mx0, x(segment.start)), sx1 = Math.min(mx0 + mw, x(segment.end));
          if (sx1 <= sx0) continue;
          mask.append("rect").attr("x", sx0).attr("y", my0).attr("width", sx1 - sx0).attr("height", mh)
            .attr("fill", `rgb(${level},${level},${level})`);
        }
        for (const node of targets) node.setAttribute("mask", `url(#${id})`);
      }
    }
  }
  if (!measureOnly) {
    let outlineId = 0;
    // 组框不画“可能”虚线：只有机构自己的框表达时间不确定，组框统一实线，避免与下级虚线框混淆
    root.selectAll(".band").each(function (datum) {
      if (!datum?.org || isUndatedMember(datum.org)) return;
      applyPossibleOutline(this, datum.org.existence, datum.interval, x, defs.node(), `possible-outline-${outlineId++}`);
    });
  }
  root.select(".undated-institution-list").raise();
  root.selectAll(".band")
    .style("cursor", "pointer")
    .on("mouseenter", (event, datum) => {
      // 已点选聚焦某机构时，悬停别的机构只高亮、补名、显示连线，不改布局（见 focusWithLinks）
      if (DIRECT_ONLY) return; // 机构聚焦只由真实 pointermove 驱动，动画命中不改焦点。
      const ids = datum.org ? [datum.org.id] : datum.braid ? datum.braid.items.map((item) => item.org.id)
        : datum.band ? [...datum.band.lanes, ...datum.band.items.map((item) => item.org)].map((org) => org.id) : [];
      showLinksOf(ids);
    })
    .on("mouseenter.tip mousemove", (event, datum) => {
      const hit = hitOf(datum, event);
      // 直属版不弹悬停提示框：悬停只做聚焦，详情点击后在左栏看
      if (hit && !DIRECT_ONLY) showTooltip(event, hit.html); else hideTooltip();
    })
    .on("mouseleave", () => {
      if (DIRECT_ONLY) return;
      hideTooltip();
      clearHoverLinks(); root.select("g.hover-names").selectAll("*").remove();
    })
    .on("click", (event, datum) => {
      const hit = hitOf(datum, event);
      if (!hit?.org) return;
      // 选中会同步重绘并拆除旧节点；不能让同次点击再冒泡成“空白取消”。
      event.stopPropagation();
      if (DIRECT_ONLY) { selectOrg(hit.org.id, { toggle: event.shiftKey }); return; }
      openDrawer(model, hit.org);
    });

  // 直属版收展按钮：有收起下级的写“＋N”，已展开的写“－”，点了重画
  if (DIRECT_ONLY) {
    const toggles = root.append("g").attr("class", "direct-toggles");
    // badge：色带太短、写不下名称的，按钮做成贴在色带右上角的圆角小角标（深底浅字），不排在色带右边——
    // 排在右边的方块像是又一段时段
    const button = (px, py, text, title, onClick, orgId = null, badge = false) => {
      const activate = (event) => { event.stopPropagation(); event.preventDefault(); onClick(); animateNext = true; draw(lastData); notifyDirectViewState(); };
      const g = toggles.append("g").attr("data-entity-id", orgId).attr("role", "button").attr("tabindex", 0)
        .attr("aria-label", title).style("cursor", "pointer").on("click", activate)
        .on("keydown", (event) => { if (["Enter", " "].includes(event.key)) activate(event); });
      if (badge) {
        const w = textWidth(text, 9) + 6, h = 12;
        g.append("rect").attr("x", px - w / 2).attr("y", py - h / 2).attr("width", w).attr("height", h).attr("rx", h / 2)
          .attr("fill", "#918069");
        g.append("text").attr("x", px).attr("y", py + 3.2).attr("text-anchor", "middle").attr("font-size", 9).attr("fill", "#fbf8f1").text(text);
      } else {
        // 其余按钮（名称后、主带标题后、“时间未载”摘要）同一样式：深底浅字的圆角胶囊，与色带的浅底方框区分开
        const w = textWidth(text, 10) + 10, h = 14;
        g.append("rect").attr("x", px).attr("y", py - h / 2).attr("width", w).attr("height", h).attr("rx", h / 2)
          .attr("fill", "#918069");
        g.append("text").attr("x", px + 5).attr("y", py + 3.5).attr("font-size", 10).attr("fill", "#fbf8f1").text(text);
      }
      g.append("title").text(title);
    };
    const ids = new Set([...directState.hidden.keys(), ...directState.expanded, ...directState.autoExpanded]);
    for (const id of ids) {
      const org = model.orgById.get(id);
      if (!org) continue;
      const expanded = isDirectExpanded(directState, id);
      const count = directState.hidden.get(id) || 0;
      if (!expanded && !count) continue;
      const toggle = () => toggleDirectExpansion(directState, id);
      const label = expanded ? "－" : `＋${count}`;
      const tip = expanded ? `收起${org.title}的下级` : `展开${org.title}的 ${count} 个下级`;
      const item = itemByOrg.get(id);
      const lane = laneBand.get(id);
      if (item) {
        const start = item.org.intervals[0].start;
        const tw = textWidth(org.title, fontOfItem(item));
        // 色带短、写不下名称的（名称不写），按钮紧跟在色带后面，不留名称的位置，免得落到别的机构旁边
        let runEnd = item.org.intervals[0].end;
        for (const span of item.org.intervals) if (span.start > start && Math.abs(span.start - runEnd) < 0.05) runEnd = span.end;
        const sx0 = Math.max(x(start), viewLeft);   // 放大后起点在时段外的，名称钉在可视区左缘
        // 名称带括注或换了字号时，按实际写出的名称右缘与中线放按钮，不压字；
        // 聚焦放大或框内带编制行时，估算字号与名称位置都会偏，只在没写出名称时才用估算
        const labelEnd = labelRightOf.get(id) ?? sx0 + 6 + tw;
        const fits = x(runEnd) - sx0 > labelEnd - sx0 + 6;
        if (fits) button(labelEnd + 6, labelMidOf.get(id) ?? item.y + item.stripe / 2, label, tip, toggle, id);
        else button(x(runEnd) - 1, item.y, label, tip, toggle, id, true);   // 角标：中心在色带右上角
      } else if (lane && !(DIRECT_ONLY && lane.trunk)) {   // 直属版的根机构是左端根块，主带不占行，不放收展按钮
        button(x(START) + 10 + textWidth(org.title, isFocusOrg(org.id) ? focusFont() : FONT.level2 * (lane.focusZoom || 1)) + 8, lane.y + Math.max(lane.titleH, 18) / 2, label, tip, toggle, id);
      }
    }
    const undated = directState.undatedHidden;
    if (!EMBED && (undated.length || directState.undatedShown)) {
      const text = directState.undatedShown ? "－ 收起时间未载的机构"
        : `＋ 时间未载的 ${undated.length} 个机构：${undated.slice(0, 6).map((org) => org.title).join("、")}${undated.length > 6 ? "……" : ""}`;
      button(Math.max(x(START), Number.isFinite(viewLeft) ? viewLeft : -Infinity), bottom + 16, text, "展开或收起时间未载的机构", () => { directState.showUndated = !directState.showUndated; });
    }
    if (focusKeep) {
      const shown = undated.length || directState.undatedShown;
      button(EMBED ? (plotLeft + width - right) / 2 : Math.max(x(START), Number.isFinite(viewLeft) ? viewLeft : -Infinity),
        EMBED ? bottom + 7 / Math.max(0.1, EMBED_SCALE) : bottom + (shown ? 36 : 16),
        "取消聚焦",
        "取消聚焦，恢复全部机构的强调程度", () => clearSelection());
    }

    // 宋初不在时段内：三司根部那一束（根块与各条出根连线）不画
    if (zoomedStart) branchLayer.selectAll(".parent-ribbon-body, .hierarchy-join").remove();
    // 放大后：起点在时段之前、仍延续到时段内的机构，名称钉在可视区左缘（TimeScape 式），免得整条看不出是谁
    if (Number.isFinite(viewLeft)) {
      const pinned = root.append("g").attr("class", "pinned-labels").style("pointer-events", "none");
      // 只为用户放大的时段补钉名称；自动起点之前本就没有机构，不能再叠写一份
      const at = viewRange[0] + 1e-6;
      for (const item of itemByOrg.values()) {
        const span = item.band.braid || isUndatedMember(item.org) ? null : item.org.intervals.find((entry) => entry.start < at && entry.end > at + 0.2);
        if (!span) continue;
        const size = fontOfItem(item);
        // 连同后面接着的各段算可视长度，写得下才钉
        let runEnd = span.end;
        for (const entry of item.org.intervals) if (entry.start > span.start && Math.abs(entry.start - runEnd) < 0.05) runEnd = entry.end;
        if (x(runEnd) - viewLeft < textWidth(item.org.title, size) + 10) continue;
        const undated = isUndatedMember(item.org);
        pinned.append("text").attr("class", "band-label").attr("x", viewLeft + 4).attr("y", item.y + item.stripe / 2 + size * 0.36)
          .attr("font-size", size).style("font-family", LEVEL_FONT_FAMILY)
          .style("fill", undated ? COLOR.ink : null).text(item.org.title);
      }
      for (const band of bands) for (const org of band.lanes) {
        if (band.trunk || !org.intervals.some((span) => span.start < at && span.end > at + 0.2)) continue;
        pinned.append("text").attr("class", "band-label").attr("x", viewLeft + 4).attr("y", band.y + Math.max(band.titleH, 18) / 2 + FONT.level2 * 0.36)
          .attr("font-size", FONT.level2).style("font-family", LEVEL_FONT_FAMILY).text(org.title);
      }
      const trunkBand = bands[0];
      if (!DIRECT_ONLY && trunkBand.lanes.some((org) => org.intervals.some((span) => span.start < at && span.end > at + 0.2))) {
        pinned.append("text").attr("class", "band-label").attr("x", viewLeft + 6).attr("y", trunkBand.y + Math.max(trunkBand.titleH, 18) / 2 + FONT.level1 * 0.36)
          .attr("font-size", FONT.level1).attr("letter-spacing", 6).style("font-family", LEVEL_FONT_FAMILY).text(CONFIG.rootLabel);
      }
    }

    // 当前看到的年份与操作提示（随放大更新，见 applyZoom）
    // 嵌入原项目时不写这行操作提示（时段缩放已禁用，提示多余），其上方留白也一并裁掉（见 TOP_TRIM）
    const hint = svg.append("text").attr("class", "zoom-hint").attr("x", plotLeft).attr("y", 13).attr("font-size", 11).attr("fill", "#756156")
      .style("display", EMBED ? "none" : null);

    // 底部时间轴拖选：拖出一段，图就放大到正好显示这段年份；双击还原
    const plotRight = x(END);
    const brushLayer = svg.append("g").attr("class", "history-brush").style("display", TIME_ZOOM ? null : "none");
    const brushRect = brushLayer.append("rect").attr("y", axisY).attr("height", HISTORY_H).attr("fill", "#918069")
      .attr("fill-opacity", 0.16).attr("stroke", "#563905").attr("stroke-width", 0.8).style("display", "none");
    const screenYear = (px) => invert((px - zoom.tx) / zoom.k);
    brushLayer.append("rect").attr("x", plotLeft).attr("y", axisY).attr("width", Math.max(1, plotRight - plotLeft)).attr("height", HISTORY_H)
      .attr("fill", "transparent").style("cursor", "crosshair")
      .on("pointerdown", (event) => {
        if (event.button !== 0) return;
        const [px] = d3.pointer(event, svg.node());
        historyDrag = { start: px, end: px, moved: false };
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* 合成事件无指针 */ }
      })
      .on("pointermove", (event) => {
        if (!historyDrag) return;
        historyDrag.end = Math.max(plotLeft, Math.min(plotRight, d3.pointer(event, svg.node())[0]));
        historyDrag.moved ||= Math.abs(historyDrag.end - historyDrag.start) >= 4;
        if (historyDrag.moved) brushRect.style("display", null).attr("x", Math.min(historyDrag.start, historyDrag.end)).attr("width", Math.abs(historyDrag.end - historyDrag.start));
      })
      .on("pointerup", () => {
        const drag = historyDrag;
        historyDrag = null;
        brushRect.style("display", "none");
        if (drag?.moved) { resetZoom(false); setViewRange([Math.floor(screenYear(Math.min(drag.start, drag.end))), Math.ceil(screenYear(Math.max(drag.start, drag.end)))]); }
      })
      .on("pointercancel", () => { historyDrag = null; brushRect.style("display", "none"); })
      .on("dblclick", () => { resetZoom(false); setViewRange([START, END]); });

    // 每一格都要有名字：画完后逐格查，格里没有本机构名字的（接续段、并入后变粗的段等），在格内补写
    {
      const named = [...textLayer.node().querySelectorAll("text")].map((node) => {
        try { const b = node.getBBox(); return { title: node.textContent, cx: b.x + b.width / 2, cy: b.y + b.height / 2 }; } catch { return null; }
      }).filter(Boolean);
      const labelCells = [];
      for (const group of itemLayer.node().querySelectorAll(".band[data-entity-id]")) {
        const datum = d3.select(group).datum();
        const org = datum?.org;
        if (!org) continue;
        // 同一机构首尾相接的后续各格（只是隶属变化）：名字已写在第一格，这里不补写，悬停时显示
        if (group.dataset.continues) continue;
        for (const rect of group.querySelectorAll(":scope > rect, :scope > path.band-shape")) {
          labelCells.push({ org, box: rect.getBBox() });
        }
      }
      // Read every cell before appending labels, so later cells do not force
      // SVG layout again after each earlier label insertion. Preserve DOM order.
      for (const { org, box: b } of labelCells) {
        if (b.width < 6 || b.height < 6) continue;
        if (named.some((n) => n.title.startsWith(org.title) && n.cx > b.x && n.cx < b.x + b.width && n.cy > b.y - 2 && n.cy < b.y + b.height + 2)) continue;
        const item = itemByOrg.get(org.id);
        if (!item) continue;
        // 格里放不下的（窗口窄、拉宽也不够）：用最小字号照写，允许出格，加纸色描边，压在线上也看得清
        const nameH = b.height - (item.staffH || 0);   // 框底的编制行不算
        const fit = fitItemLabel(item, org.title, b.width - 4, nameH - 1)
          || (isFocusOrg(org.id) ? { size: focusFont(), lines: [org.title], overflow: true } : null);
        if (!fit) continue;   // 出格照写只用于焦点内的机构；上下文细带写不下就不写（悬停补出）
        const label = appendLabel(textLayer, { x: b.x + 2, cy: b.y + nameH / 2, fit, family: LEVEL_FONT_FAMILY });
        if (fit.overflow) label.classed("overflow-label", true).style("paint-order", "stroke").style("stroke", "rgba(245, 243, 236, 0.95)")
          .style("stroke-width", "3px").style("stroke-linejoin", "round");
        named.push({ title: org.title, cx: b.x + b.width / 2, cy: b.y + b.height / 2 });
      }
    }
    tagByOrg(root, itemByOrg, x);
    bindFullTextReveal();
    // 上下文细带上不写字、不画注记与收展钮（悬停时仍照常补出名称）；三部等主带名留着作定位
    if (focusKeep) {
      const focusIds = new Set([...focusKeep].map(String));
      const keepIds = new Set([...focusIds, ...bands.filter((band) => !band.virtualNodeId)
        .flatMap((band) => band.lanes.map((org) => String(org.id)))]);
      for (const node of root.node().querySelectorAll("text[data-entity-id], .event-note-mark[data-entity-id], g.direct-toggles > g[data-entity-id], g[data-entity-id] > text")) {
        const id = node.getAttribute("data-entity-id") ?? node.parentNode.getAttribute("data-entity-id");
        if (focusIds.has(String(id))) continue;
        // 上下文行不留注记位：注记一律不画；行高够写名时名称与收展钮照常。
        // 三部主带名照写作定位，主带本身不在焦点内的，其注记（如“993 三司改为总计司”）也不画
        const title = lastModel?.orgById.get(Number(id))?.title;
        const isName = node.matches("text") && title && node.textContent.includes(title);
        const isToggle = node.matches("g.direct-toggles > g, g.direct-toggles > g > text");
        if (node.closest(".external-endpoint-layer")) continue;
        // 与焦点机构同在一行的（随焦点行加高），按本行实际高度判断：写得下名字就写，免得被读成同行焦点机构的延续
        const rowH = (itemByOrg.get(Number(id)) ?? itemByOrg.get(id))?.stripe ?? 0;
        const roomForName = Math.max(CTX_ROW + ALL_ROW_EXTRA, rowH) >= CTX_LABEL_MIN;
        if (keepIds.has(String(id)) ? !(isName || isToggle) : (!roomForName || !(isName || isToggle))) node.classList.add("ctx-hidden");
      }
    }
    // 并入灰带的机构：色带、名称、注记、编制标记都不画（连线照常，停在灰带上缘）；灰带内画逐年仍存续的机构数
    if (CTX_COLLAPSED.size) {
      for (const node of root.node().querySelectorAll("[data-entity-id]")) {
        if (CTX_COLLAPSED.has(Number(node.getAttribute("data-entity-id"))) && !node.closest(".overlay-layer, .far-links")) node.classList.add("ctx-collapsed");
      }
    }
    for (const band of bands) for (const summary of band.ctxSummaries || []) {
      // 收起的部分：虚线细框、不填底色；首行写“其余 N 个机构”与“＋展开”，其下各机构名签写在始置处、后接存续细线
      const { top, h, laneH } = ctxSummaryBox(band, summary);
      const x0 = x(START) + 2, x1 = x(END) - 2;
      const g = bandLayer.append("g").attr("class", "ctx-summary").style("cursor", "pointer");
      g.append("rect").attr("x", x0).attr("y", top).attr("width", x1 - x0).attr("height", h)
        .attr("fill", "rgba(255, 255, 255, 0.01)").attr("stroke", "#b3a692").attr("stroke-width", 0.6).attr("stroke-dasharray", "3 3");
      const label = `其余 ${summary.orgs.length} 个机构`;
      g.append("text").attr("x", x0 + 8).attr("y", top + 14).attr("font-size", 13).style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", "#756156").text(label);
      // “＋展开”与收展按钮“＋N”同一画法（深底浅字的圆角小牌）
      const bx = x0 + 8 + textWidth(label, 13) + 8, bw = textWidth("＋ 展开", 10) + 12;
      g.append("rect").attr("x", bx).attr("y", top + 4).attr("width", bw).attr("height", 13).attr("rx", 6.5).attr("fill", "#918069");
      g.append("text").attr("x", bx + 6).attr("y", top + 13.6).attr("font-size", 10).attr("fill", "#fbf8f1").text("＋ 展开");
      for (const entry of summary.labels) {
        const ly = top + CTX_SUMMARY_HEAD + entry.lane * laneH;
        const mid = ly + laneH / 2 - 1;
        // 每根细线可交互，与图上机构色带一致：悬停聚焦并显示其连线，点击选中（看详情、联动左栏）
        const item = g.append("g").attr("class", "ctx-label").attr("data-entity-id", entry.org.id)
          .on("click", (event) => { event.stopPropagation(); selectOrg(entry.org.id, { toggle: event.shiftKey }); });
        hoverDetails.set(item.node(), { enter: () => item.raise() });
        // 名字平时不写，悬停（或与焦点相关而高亮）时写在细线起点上方
        const nameW = textWidth(entry.org.title, TYPE.note);
        item.append("text").attr("class", "ctx-name").attr("x", Math.min(entry.x0, x(END) - nameW - 4)).attr("y", ly - 1)
          .attr("font-size", TYPE.note).style("font-family", LEVEL_FONT_FAMILY).text(entry.org.title);
        item.append("title").text(`${entry.org.title}：${entry.org.intervals.map((span) => `${span.startLabel || Math.floor(span.start)}—${span.endLabel || Math.floor(span.end)}`).join("；")}`);
        // 透明底块：整行细线都好点中
        item.append("rect").attr("x", entry.x0).attr("y", ly).attr("width", Math.max(entry.x1 - entry.x0, 4)).attr("height", laneH)
          .attr("fill", "rgba(255, 255, 255, 0.01)");
        // 存续细线：本机构各段的起止（撤后复置的中间留空）
        for (const span of entry.org.intervals) {
          const a = x(span.start), b = x(span.end);
          if (b - a > 0.5) item.append("line").attr("x1", a).attr("x2", b).attr("y1", mid).attr("y2", mid)
            .attr("stroke", "#ddd5c7").attr("stroke-width", 2).attr("stroke-linecap", "butt");
        }
      }
      g.append("title").text(`与焦点无关的 ${summary.orgs.length} 个机构：${summary.orgs.map((org) => org.title).join("、")}\n点击展开成逐行`);
      // 点名签以外的地方（虚线框、“＋展开”）展开成逐行
      g.on("click", (event) => { event.stopPropagation(); directState.ctxExpanded = true; animateNext = true; draw(lastData); });
    }
    // ── 行位：三部等整条主带各算一块，直属各组按行；相邻行位首尾相接，铺满纵向
    const slotTops = [...new Set(bands.flatMap((band) => band.virtualNodeId
      ? band.items.map((item) => itemByOrg.get(item.org.id)?.y).filter((y) => y != null)
      : [band.y]))].sort((a, b) => a - b);
    const slotHeight = slotTops.map((top, index) => (slotTops[index + 1] ?? bottom) - top);
    const slotOf = (y) => { let lo = 0; for (let i = 0; i < slotTops.length; i += 1) if (slotTops[i] <= y + 0.5) lo = i; return lo; };
    // 跟着行走的元素：色带、名称、注记、收展按钮（跨好几行的大块不动）；根块弧线另按落点重算
    const movers = [];
    const fanMovers = [];
    // 不属于某个机构的分组（如编制图层）跨好几行，拆开逐个按行挪，里面的图标才跟着所在行走
    const collectMovers = (node) => {
      if (node.__ribbon) { fanMovers.push({ node, slot: slotOf(node.__ribbon.args[4]) }); return; }
      if (node.classList.contains("parent-ribbon-body")) return;
      // 图底的“时间未载”“取消聚焦”按钮不属于任何一行，悬停重排时不能跟着末行挪进“其余 N 个机构”框里
      if (node.parentNode?.classList?.contains("direct-toggles") && !node.hasAttribute("data-entity-id")) return;
      let box;
      try { box = node.getBBox(); } catch { return; }
      if (!box.width && !box.height) return;
      // “其余 N 个机构”收起框整块跟着它起头的那一行让位，框里的标题、“＋展开”和名签不拆开挪
      if (node.classList?.contains("ctx-summary")) { movers.push({ node, slot: slotOf(box.y + 1) }); return; }
      const slot = slotOf(box.y + box.height / 2);
      if (box.height > slotHeight[slot] + 6) {
        if (node.tagName === "g" && !node.hasAttribute("data-entity-id") && !node.classList.contains("family-frame")) [...node.children].forEach(collectMovers);
        return;
      }
      movers.push({ node, slot });
    };
    for (const layer of root.node().children) {
      if (layer.matches(".grid-layer, .overlay-layer, .top-event-notes, .far-links")) continue;
      [...layer.children].forEach(collectMovers);
    }
    const fixedFamilySlots = new Set();
    const familyRanges = [];
    for (const frame of root.node().querySelectorAll(".family-frame")) {
      const box = frame.getBBox();
      const slot = slotOf(box.y + box.height / 2);
      if (box.height <= slotHeight[slot] + 6) continue;
      const range = [slotOf(box.y), slotOf(box.y + box.height - 0.5)];
      familyRanges.push(range);
      for (let i = range[0]; i <= range[1]; i++) fixedFamilySlots.add(i);
    }
    // Geometry reads above include family frames; only now invalidate styles.
    for (const { node } of movers) node.classList.add("row-mover");
    let shiftOfSlot = new Map();
    rowShift = (y) => shiftOfSlot.get(slotOf(y)) || 0;
    const applyShift = () => {
      for (const { node, slot } of movers) node.style.transform = shiftOfSlot.get(slot) ? `translate(0px, ${shiftOfSlot.get(slot)}px)` : "";
      for (const { node, slot } of fanMovers) {
        const { build, args } = node.__ribbon;
        const dy = shiftOfSlot.get(slot) || 0;
        node.style.d = dy ? `path("${build(args[0], args[1], args[2], args[3], args[4] + dy, args[5] + dy)}")` : "";
      }
      svg.node().classList.toggle("is-reordered", shiftOfSlot.size > 0);
    };
    reorderRows = (id) => {
      clearTimeout(reorderTimer);
      const next = new Map();
      if (id != null) {
        const own = [...root.node().querySelectorAll(`.band[data-entity-id="${id}"]`)].map((node) => { const b = node.getBBox(); return slotOf(b.y + b.height / 2); });
        if (own.length) {
          // 选中的机构在某个组框（上级连同下级的外框）里时，挪来的行接在整个组框之后，不插进别人的组框里
          let anchor = Math.min(...own);
          for (let changed = true; changed;) {
            changed = false;
            for (const [first, last] of familyRanges) if (first <= anchor && anchor < last) { anchor = last; changed = true; }
          }
          const related = new Set();
          for (const link of farLinks) {
            if (link.source !== id && link.target !== id) continue;
            const otherY = link.source === id ? link.y1 : link.y0;
            const slot = slotOf(otherY);
            if (slot > anchor && !own.includes(slot) && !fixedFamilySlots.has(slot)) related.add(slot);
          }
          if (related.size) {
            const last = Math.max(...related);
            const order = [...related].sort((a, b) => a - b);
            for (let slot = anchor + 1; slot <= last; slot += 1) if (!related.has(slot)) order.push(slot);
            let top = slotTops[anchor + 1];
            for (const slot of order) {
              if (top !== slotTops[slot]) next.set(slot, top - slotTops[slot]);
              top += slotHeight[slot];
            }
          }
        }
      }
      // 跨行外框不参与临时单行重排；不能把框内成员或其根部出口单独挪走。
      if ([...next.keys()].some(slot => fixedFamilySlots.has(slot))) next.clear();
      const same = next.size === shiftOfSlot.size && [...next].every(([slot, dy]) => shiftOfSlot.get(slot) === dy);
      if (same) return false;
      // 悬停稍停一会儿才挪，移开稍等才回，免得鼠标划过时整图来回跳；挪完后连线与名称再淡入
      pendingReorder = true;
      reorderTimer = setTimeout(() => {
        pendingReorder = false;
        shiftOfSlot = next;
        applyShift();
        if (id != null) drawFocusMarks(id, true);
      }, next.size ? 200 : 140);
      return true;
    };
    restSelection();   // 重画后旧的高亮已随旧元素清掉：有选中的重新聚焦，没有就复位，免得整图虚化
    // ?hover=机构名：打开时即聚焦该机构（核对与截图用）
    const askedHover = new URLSearchParams(location.search).get("hover");
    if (askedHover && sideState.selected == null && model.orgByTitle.get(askedHover)) (hovering = true, focusWithLinks)(model.orgByTitle.get(askedHover).id);
    disposeHoverIntent = bindHoverIntent(svg.node(), {
      initialId: hovering ? model.orgByTitle.get(askedHover)?.id : null,
      focus: (id, options) => { hovering = true; focusWithLinks(id, options); },
      restore: () => { hideTooltip(); restSelection(); },
      resolveTarget: target => {
        if (!root.node().contains(target)) return null;
        // 关系卡片属于当前聚焦的连线，不能按空白退出，否则无法点击原文。
        if (target.closest?.('.link-kind-pill, .link-card, .staff-toggle, .band-joint, .staff-diamond')) return { keepCurrent: true };
        const owner = target.closest?.('.staff-row, .staff-header, .staff-change, .event-note-mark, text[data-full], .external-endpoint-badge, .band, .ctx-label, .direct-toggles > g[data-entity-id]');
        const rawId = owner?.closest('[data-entity-id]')?.getAttribute('data-entity-id');
        if (rawId == null) return null;
        return { id: Number(rawId), reorder: owner.matches('.band, .ctx-label, .direct-toggles > g'), detail: hoverDetails.get(owner) };
      },
    });
    zoomCtx = { width, axisY, plotLeft, plotRight, x, invert, root, paintHistory, hint };
    applyZoom(true);
    applySideFocus();
    drawStaffToggle(root);
    const rows = new Map();
    for (const item of itemByOrg.values()) rows.set(item.org.id, { y: item.y, y0: item.y - 1, y1: item.y + item.h + NOTE_ROW + 1 });
    for (const band of bands) for (const org of band.lanes) if (!rows.has(org.id)) rows.set(org.id, { y: band.y, y0: band.y - 1, y1: band.y + band.fullH + 1 });
    // 三司根部（根块与各条出根连线）的几何也记下，过渡时从旧形状连续变到新形状
    const rowOf = (y) => [...rows].find(([, row]) => y >= row.y0 && y < row.y1)?.[0] ?? null;
    const body = branchLayer.select(".parent-ribbon-body");
    const fans = new Map();
    branchLayer.selectAll("path.hierarchy-join").each(function () {
      try { const id = this.hasAttribute("data-entity-id") ? Number(this.getAttribute("data-entity-id")) : rowOf(this.getPointAtLength(this.getTotalLength() / 2).y); if (id != null) fans.set(id, this.getAttribute("d")); } catch { /* 空路径 */ }
    });
    renderInfo = { root: root.node(), width, plotLeft, available: plotRight - plotLeft, axisY, rows, rowOf, fans,
      rootBody: body.empty() ? null : { y: +body.attr("y"), height: +body.attr("height") } };
  }
}

// ── 悬停聚焦（直属版）：悬停某机构时，它的各段色带、出根连线、名称与注记照常，其余虚化。
// 名称、注记、出根连线画在别的图层，按所在行与横向位置认归属，记在 data-entity-id 上
function tagByOrg(root, itemByOrg, x) {
  const rootNode = root.node();
  // 色带组本身的 data-entity-id 已有；三部等独立带（lanes 带）的色带组用 datum 补上
  for (const node of rootNode.querySelectorAll(".band:not([data-entity-id])")) {
    const datum = d3.select(node).datum();
    if (datum?.org) node.setAttribute("data-entity-id", datum.org.id);
  }
  // 以实际画出的色带为准：每段色带占一行一段横向范围（含其下注记行）
  const segments = [];
  for (const node of rootNode.querySelectorAll(".band[data-entity-id]")) {
    let box;
    try { box = node.getBBox(); } catch { continue; }
    if (!box.width && !box.height) continue;
    segments.push({ id: node.getAttribute("data-entity-id"), x0: box.x, x1: box.x + box.width, y0: box.y, y1: box.y + box.height });
  }
  // 先看是否就落在色带里（否则才算它下方的注记行）；同样落在里面的，横向更近者优先，再取更矮（更具体）的那段
  // ——展开的下级画在上级色带的范围里，下级各行紧挨，下一行的名称不能算到上一行的注记里
  const ownerAt = (cx0, cx1, cy) => {
    const candidates = [];
    for (const seg of segments) {
      if (cy < seg.y0 - 2 || cy > seg.y1 + NOTE_ROW + 2) continue;
      // 横向距离按实距算（首尾相接的两段，名称写在后一段起头处，离前一段末端也只差几像素，不能算平手）
      const distance = cx0 >= seg.x0 - 1 && cx0 < seg.x1 ? 0 : cx1 < seg.x0 ? seg.x0 - cx1 : Math.max(0, cx0 - seg.x1);
      if (distance < 50) candidates.push({ id: seg.id, inside: cy <= seg.y1 + 2 ? 0 : 1, distance, height: seg.y1 - seg.y0 });
    }
    candidates.sort((p, q) => p.inside - q.inside || p.distance - q.distance || p.height - q.height);
    return candidates[0]?.id ?? null;
  };
  for (const node of rootNode.querySelectorAll("text, path, rect, g.direct-toggles > g, g.pinned-labels > text")) {
    if (node.closest(".band[data-entity-id], .grid-layer, .overlay-layer, .far-links, .external-endpoint-layer") || node.hasAttribute("data-entity-id")) continue;
    if (node.parentNode.closest?.("[data-entity-id]") && node.parentNode !== rootNode) continue;
    let box;
    try { box = node.getBBox(); } catch { continue; }
    if (!box.width && !box.height) continue;
    if (node.classList.contains("hierarchy-join")) {
      // 出根连线：看它落在哪段色带的左端
      let end = null;
      try {
        // 连线是闭合的扇形，最右的一点在色带左端那条竖边上
        const length = node.getTotalLength();
        for (let i = 0; i <= 40; i += 1) {
          const point = node.getPointAtLength((length * i) / 40);
          if (!end || point.x > end.x + 0.5) end = point;
        }
        if (end) end = { x: end.x, y: end.y + 1 };
      } catch { /* 空路径 */ }
      if (!end) continue;
      const seg = segments.filter((s) => end.y >= s.y0 - 1 && end.y <= s.y1 + 1)
        .sort((p, q) => Math.abs(p.x0 - end.x) - Math.abs(q.x0 - end.x))[0];
      if (seg && Math.abs(seg.x0 - end.x) < 30) node.setAttribute("data-entity-id", seg.id);
      continue;
    }
    const owner = ownerAt(box.x, box.x + box.width, box.y + box.height / 2);
    if (owner != null) node.setAttribute("data-entity-id", owner);
  }
  void itemByOrg; void x;
}
// 悬停／选中的过渡只在这段时间开着：聚焦时打开，复原后约 0.8 秒关上；收展下级重画时立即关上
let hoverAnimTimer = 0;
let flipUntil = 0;
function hoverAnim(on) {
  clearTimeout(hoverAnimTimer);
  const wait = flipUntil - performance.now();
  if (on && wait > 0) hoverAnimTimer = setTimeout(() => svg.node().classList.add("hover-anim"), wait);
  else if (on) svg.node().classList.add("hover-anim");
  else hoverAnimTimer = setTimeout(() => svg.node().classList.remove("hover-anim"), 800);
}
function focusOrg(id, related = []) {
  const chart = svg.node();
  if (id != null && ROOT_BAND_IDS.has(id)) {
    // 根机构：只标亮主带本身，不淡化其余（全图都是它的下级）
    if (chart.classList.contains("is-hovering")) hoverAnim(false);
    chart.classList.remove("is-hovering");
    for (const node of chart.querySelectorAll(".hover-on, .hover-related")) node.classList.remove("hover-on", "hover-related");
    for (const node of chart.querySelectorAll(`[data-entity-id="${id}"]`)) node.classList.add("hover-on");
    return;
  }
  if (chart.classList.contains("is-hovering") || id != null) hoverAnim(id != null);
  chart.classList.toggle("is-hovering", id != null);
  for (const node of chart.querySelectorAll(".hover-on, .hover-related")) node.classList.remove("hover-on", "hover-related");
  if (id == null) return;
  for (const node of chart.querySelectorAll(`[data-entity-id="${id}"]`)) node.classList.add("hover-on");
  // 演变虚线另一头的机构：清楚但稍淡，看得出虚线连到哪里
  for (const other of related) for (const node of chart.querySelectorAll(`[data-entity-id="${other}"]`)) node.classList.add("hover-related");
  for (const selected of sideState.focusIds) for (const node of chart.querySelectorAll(`[data-entity-id="${selected}"]`)) { node.classList.remove("hover-related"); node.classList.add("hover-on"); }
}

function renderLegend() {
  // 直属版的编码（与图上一致，一种意思只用一种画法）
  const directItems = [
    [`<rect x='0.8' y='0.8' width='28.4' height='12.4' fill='none' stroke='${COLOR.trunk}' stroke-width='1.6'/><rect x='0.8' y='0.8' width='28.4' height='4' fill='${COLOR.trunk}'/>`, `${CONFIG.rootLabel}外框：全部下级都在框内；框顶深色标题条即${CONFIG.rootLabel}本身的存续，改名处换写新名，撤后复置另起一框（${Object.keys(PERIOD_COLORS).join("、")}等时期见顶部表头）`],
    [`<rect y='3' width='30' height='8' rx='1.5' fill='${COLOR.institution}'/>`, `一条色带即一个机构的存续，长短即有记载的起止；${CONFIG.startLabel}在场的自左缘起，后设的平头起笔`],
    [`<rect x='0.5' y='2.5' width='29' height='9' fill='${COLOR.institution}' fill-opacity='0.12' stroke='${COLOR.institution}' stroke-opacity='0.7' stroke-dasharray='4 3'/>`, "虚线浅框：时间未定或始设未载（长度取上级存续期，不是确切起止）"],
    [`<rect x='0.5' y='2.5' width='29' height='9' fill='rgba(145, 128, 105, 0.05)' stroke='#918069' stroke-width='0.6' stroke-dasharray='2 3'/>`, "极淡细虚线框：起止都未载，长度只是有记载的范围，不是确切存续"],
    // 事件图标与图上同一画法：色带表示存续，图标表示变化的种类，注记写年份与原文短语
    [`<path d='M4,11 L10,11 L7,5 Z' fill='${NOTE_INK.selfDate}'/>`, "▲ 年份＋变化：始置、始见（首条记载）、分置、合置、复置、改名、废罢"],
    ...EVENT_ICONS.filter(([kind]) => kind === "staff" || kind === "staffEnd").map(([kind, label]) => [drawEventIcon(d3.create("svg:g"), kind, 7, 7).node().outerHTML,
      `${label}${kind === "staff" ? "：段首置、复置、员额增减、随机构置、随机构复置（全部编制见点击后的详情）" : kind === "staffEnd" ? "：段尾罢（机构仍在）、随机构罢" : ""}`]),
    [`<rect x='0' y='4' width='22' height='7' fill='none' stroke='#918069' stroke-width='0.8'/><rect x='21' y='2' width='4' height='11' fill='#563905'/>`, "粗竖杠：彻底废置（无并入、改名或取代的后继）"],
    [`<text x='0' y='11' font-size='11' fill='#866d6d'>→ 某</text>`, "改隶去向（色带在此止于本图）"],
    [`<rect x='2' y='1' width='26' height='12' rx='6' fill='#918069'/><text x='5' y='10' font-size='9' fill='#fbf8f1'>＋N</text>`, "收起的下级数量；点＋展开，点－收起"],
    [`<circle cx='5' cy='7' r='2.6' fill='${LINK_INK}'/><path d='M7,7 H22' stroke='${LINK_INK}' stroke-width='1.4'/><path d='M21,3 L28,7 L21,11 Z' fill='${LINK_INK}'/>`, "演变关系：圆点为来源，箭头为后继；实线为合、虚线为分，悬停或选中时线旁小牌注“合、分、改”"],
    [`<rect x='1' y='2' width='28' height='10' fill='none' stroke='#a0432e'/>`, "点击机构突出其上下级与三步内演变对象，其他机构淡显并可点击；Shift＋点击增减多选，点击空白或 Esc 清除"],
    [`<rect x='1' y='2' width='28' height='10' fill='${COLOR.institution}' stroke='#918069'/><path d='M1,7 H12' stroke='#918069'/>`, "内部合并以跨行框表示；带高和行距只用于布局，不表示机构规模或员额"],
  ];
  if (DIRECT_ONLY) {
    document.getElementById("legend").innerHTML = directItems.map(([icon, text]) => `<span><svg width="30" height="14" viewBox="0 0 30 14">${icon}</svg>${text}</span>`).join("");
    return;
  }
  const items = [
    // 层级靠包含与字号；颜色表示时期
    [`<rect width='30' height='14' rx='2' fill='${COLOR.trunk}'/><rect x='3' y='3' width='27' height='8' rx='1.5' fill='${COLOR.institution}'/>`, "一条色带即一个机构，下级写在上级带内或自其带中鼓出"],
    [`<rect width='10' height='14' fill='${Object.values(PERIOD_COLORS)[0].inst}'/><rect x='10' width='10' height='14' fill='${Object.values(PERIOD_COLORS)[1 % Object.keys(PERIOD_COLORS).length].inst}'/><rect x='20' width='10' height='14' fill='${Object.values(PERIOD_COLORS)[2 % Object.keys(PERIOD_COLORS).length].inst}'/>`, "时期即长官设置：设三司使一员 · 三部各设使 · 设总计度使与左右计使"],
    [`<rect x='0.5' y='2.5' width='29' height='9' fill='${COLOR.institution}' fill-opacity='0.12' stroke='${COLOR.institution}' stroke-opacity='0.7' stroke-dasharray='4 3'/>`, "时间未定或始设未载"],
    [`<rect width='30' height='14' fill='${COLOR.trunk}'/><path d='M0,1 L6,1 C14,1 14,4 30,4 L30,10 C14,10 14,13 6,13 L0,13 L0,9 L6,9 C10,9 10,5 6,5 L0,5 Z' fill='${COLOR.braid}'/>`, "并入、分合"],
    [`<rect width='30' height='14' fill='${COLOR.trunk}'/><path d='M4,10 L10,10 L7,4 Z' fill='${NOTE_INK.selfDate}'/>`, "关键变化（新设平头起笔、撤销平头截止，下注年份；改名、分合）"],
    [`<rect x='0.5' y='1' width='29' height='12' fill='${COLOR.institution}' stroke='#918069' stroke-width='0.6'/><line x1='15' x2='15' y1='6' y2='12' stroke='${ON_BAND.date}' stroke-width='1.4'/>`, "编制有变化（未展开时；不含随机构一同设、罢）"],
    [`<line x1='4' x2='4' y1='2' y2='12' stroke='${ON_BAND.date}' stroke-width='1.2'/><path d='M4,1.5 L9,4 L4,6.5 Z' fill='${ON_BAND.date}'/><rect x='22.4' y='1' width='3.2' height='12' fill='${ON_BAND.date}'/>`, "展开后：小旗为置、复置，粗竖杠为罢，细竖线为员额增减"],
    ...(SHOW_STAFF ? [
      [`<rect width='30' height='10' rx='2' fill='${STRIP_FILL.长官}'/>`, "编制（标员额）"],
    ] : []),
  ];
  document.getElementById("legend").innerHTML = items.map(([icon, text]) => `<span><svg width="30" height="14" viewBox="0 0 30 14">${icon}</svg>${text}</span>`).join("");
}

bindPageControls();
// ── 局部放大（直属版）：滚轮上下滑以光标处为中心放大缩小，按住拖动平移，横向滚动左右平移；
// 底部时间轴拖选一段即放大到这段，双击时间轴或按 Home 还原。图层只做几何缩放（字随之变大），
// 时间轴不缩放，按可见年份重排帝王、年号、年份
const MAX_ZOOM = 16;
function clampZoom() {
  const c = zoomCtx;
  if (!c) return;
  zoom.k = Math.max(1, Math.min(MAX_ZOOM, zoom.k));
  zoom.tx = Math.min(0, Math.max(c.width - c.width * zoom.k, zoom.tx));
  zoom.ty = Math.min(0, Math.max(c.axisY - c.axisY * zoom.k, zoom.ty));
}
let historyTimer = 0;
function applyZoom(immediate = false) {
  const c = zoomCtx;
  if (!c) return;
  clampZoom();
  c.root.attr("transform", zoom.k === 1 && !zoom.tx && !zoom.ty ? null : `translate(${zoom.tx},${zoom.ty}) scale(${zoom.k})`);
  const y0 = c.invert((c.plotLeft - zoom.tx) / zoom.k);
  const y1 = c.invert((c.plotRight - zoom.tx) / zoom.k);
  c.hint.text(`${Math.floor(y0)}—${Math.max(Math.floor(y0), Math.ceil(y1) - 1)} 年${zoom.k > 1.01 ? ` · 放大 ${zoom.k.toFixed(1)} 倍` : ""} · ${TIME_ZOOM ? "上下滑缩放时段，捏合局部放大（放大后可拖动）；底部时间轴拖选一段，双击还原" : "捏合局部放大（放大后可拖动），Home 还原"}`);
  // 时间轴重排较费时，连续滚动时稍后再画
  const paint = () => { historyTimer = 0; c.paintHistory((year) => zoom.tx + zoom.k * c.x(year), y0, y1); };
  clearTimeout(historyTimer);
  if (immediate) paint(); else historyTimer = setTimeout(paint, 60);
}
function zoomAt(factor, px, py) {
  const k = Math.max(1, Math.min(MAX_ZOOM, zoom.k * factor));
  zoom.tx = px - (px - zoom.tx) * k / zoom.k;
  zoom.ty = py - (py - zoom.ty) * k / zoom.k;
  zoom.k = k;
  applyZoom();
}
function resetZoom(apply = true) {
  Object.assign(zoom, { k: 1, tx: 0, ty: 0 });
  if (apply) applyZoom(true);
}
// 时段缩放：改看的时段后重排（跨度至少 3 年、不越出全时段）；连续滑动时合并重画
let viewFrame = 0;
// 时间轴缩放（上下滑缩放时段、横向滑平移时段、底部时间轴拖选、＋－←→键、?range=）暂时禁用；
// 捏合局部放大照常。改回 true 即恢复
const TIME_ZOOM = false;
function setViewRange(range) {
  if (!TIME_ZOOM) return;
  let [a, b] = range.map(Number);
  if (!Number.isFinite(a + b)) return;
  const span = Math.min(END - START, Math.max(MIN_VIEW_SPAN, b - a));
  a = Math.min(END - span, Math.max(START, a));
  viewRange = [a, a + span];
  if (viewFrame || !lastData) return;
  // 页面在后台时 requestAnimationFrame 不触发，另设定时器兜底，哪个先到用哪个
  const redraw = () => { if (!viewFrame) return; viewFrame = 0; draw(lastData); };
  viewFrame = 1;
  requestAnimationFrame(redraw);
  setTimeout(redraw, 50);
}
// 以某一年为不动点缩放时段
function zoomViewAt(factor, year) {
  const [a, b] = viewRange;
  const ratio = Math.max(0, Math.min(1, (year - a) / (b - a)));
  const span = (b - a) * factor;
  setViewRange([year - span * ratio, year - span * ratio + span]);
}
if (DIRECT_ONLY) {
  const node = svg.node();
  const pointOf = (event) => d3.pointer(event, node);
  node.addEventListener("wheel", (event) => {
    if (!zoomCtx) return;
    if (!TIME_ZOOM && !(event.ctrlKey || event.metaKey)) return;   // 时间轴缩放禁用时，普通滚轮照常滚动页面
    event.preventDefault();
    const [px, py] = pointOf(event);
    const c = zoomCtx;
    if (event.ctrlKey || event.metaKey) {   // 捏合：局部放大
      zoomAt(Math.exp(-event.deltaY * 0.01), px, Math.min(py, c.axisY));
      return;
    }
    const yearAt = c.invert((px - zoom.tx) / zoom.k);
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {   // 横向滑：时段左右平移
      const span = viewRange[1] - viewRange[0];
      setViewRange(viewRange.map((year) => year + event.deltaX / ((c.plotRight - c.plotLeft) * zoom.k) * span));
      return;
    }
    zoomViewAt(Math.exp(event.deltaY * 0.002), yearAt);   // 上下滑：时段缩放，光标所在年份不动
  }, { passive: false });
  // 按住拖动平移（拖过 4 像素才算，免得吞掉点击机构看详情）
  let pan = null;
  let suppressClick = false;
  node.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !zoomCtx || zoom.k <= 1.001) return;
    const [px, py] = pointOf(event);
    if (py >= zoomCtx.axisY) return;
    pan = { px, py, tx: zoom.tx, ty: zoom.ty, moved: false, id: event.pointerId };
  });
  window.addEventListener("pointermove", (event) => {
    if (!pan) return;
    const [px, py] = pointOf(event);
    if (!pan.moved && Math.hypot(px - pan.px, py - pan.py) < 4) return;
    pan.moved = true;
    node.style.cursor = "grabbing";
    zoom.tx = pan.tx + px - pan.px;
    zoom.ty = pan.ty + py - pan.py;
    applyZoom();
  });
  window.addEventListener("pointerup", () => {
    if (pan?.moved) suppressClick = true;
    pan = null;
    node.style.cursor = "";
  });
  node.addEventListener("click", (event) => { if (suppressClick) { suppressClick = false; event.stopPropagation(); event.preventDefault(); } }, true);
  // 键盘：＋－ 放大缩小，←→↑↓ 平移，Home 或 0 还原
  window.addEventListener("keydown", (event) => {
    if (!zoomCtx || event.target.closest?.("input, textarea, select")) return;
    const step = 80;
    const span = viewRange[1] - viewRange[0];
    if (event.key === "Home" || event.key === "0") { resetZoom(false); setViewRange([START, END]); if (!viewFrame) applyZoom(true); }
    else if (!TIME_ZOOM && ["+", "=", "-", "_", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
    else if (["+", "="].includes(event.key)) zoomViewAt(0.7, (viewRange[0] + viewRange[1]) / 2);
    else if (["-", "_"].includes(event.key)) zoomViewAt(1 / 0.7, (viewRange[0] + viewRange[1]) / 2);
    else if (event.key === "ArrowLeft") setViewRange(viewRange.map((year) => year - Math.max(1, Math.round(span / 10))));
    else if (event.key === "ArrowRight") setViewRange(viewRange.map((year) => year + Math.max(1, Math.round(span / 10))));
    else if (event.key === "ArrowUp") { zoom.ty += step; applyZoom(); }
    else if (event.key === "ArrowDown") { zoom.ty -= step; applyZoom(); }
    else return;
    event.preventDefault();
  });
}

// 编制开关画在图上：选中机构（有编制记载的）时，在它最长一段框的右上角放一个“编制”小按钮，点它展开或收起框内的编制行。
// 嵌入主项目时本页左栏不显示，只能靠这个按钮；独立页面左栏的“编制”按钮与它同步
function toggleStaff() {
  sideState.staffOpen = !sideState.staffOpen;
  document.getElementById("side-staff")?.classList.toggle("is-on", sideState.staffOpen);
  animateNext = true;
  if (lastData) draw(lastData);
}
function drawStaffToggle(root) {
  root.selectAll(".staff-toggle").remove();
  const id = sideState.selected;
  if (!DIRECT_ONLY || id == null || !lastModel) return;
  const org = lastModel.orgById.get(id);
  if (!org || !staffRowsOf(lastModel, org).length) return;
  const segments = [...root.node().querySelectorAll(`.band[data-entity-id="${id}"]`)]
    .map((node) => { try { return { node, box: node.getBBox() }; } catch { return null; } })
    .filter((item) => item && item.box.width > 40 && item.box.height > 10);
  if (!segments.length) return;
  const size = 11, h = size + 6;
  const label = sideState.staffOpen ? "编制 ▴" : "编制 ▾";
  const w = textWidth(label, size) + 10;
  // 放在名称右边的空白里：取名称右端之后放得下按钮的那一段（最宽的优先），都放不下就不画在框里，改放在最宽一段框的右上角外侧
  const nameRight = (box) => Math.max(box.x, ...[...root.node().querySelectorAll("text.band-label")]
    .map((t) => { try { return t.getBBox(); } catch { return null; } })
    .filter((b) => b && b.x >= box.x - 2 && b.x < box.x + box.width && b.y < box.y + box.height && b.y + b.height > box.y)
    .map((b) => b.x + b.width));
  const fits = segments.map((item) => ({ ...item, free: item.box.x + item.box.width - 14 - nameRight(item.box) }))
    .filter((item) => item.free >= w + 8).sort((a, b) => b.box.width - a.box.width);
  const pick = fits[0] || segments.reduce((best, item) => (item.box.width > best.box.width ? item : best));
  const { node, box } = pick;
  const x0 = box.x + box.width - w - 14;
  const y0 = fits[0] ? box.y + Math.min(4, (box.height - h) / 2) : box.y - h - 2;
  const g = d3.select(node.parentNode).append("g").attr("class", "staff-toggle")
    .attr("role", "button").attr("tabindex", 0).style("cursor", "pointer");
  g.append("rect").attr("x", x0).attr("y", y0).attr("width", w).attr("height", h).attr("rx", h / 2)
    .attr("fill", sideState.staffOpen ? "#563905" : "#fbf8f1").attr("stroke", "#563905").attr("stroke-width", 0.8);
  g.append("text").attr("x", x0 + w / 2).attr("y", y0 + h / 2 + size * 0.36).attr("text-anchor", "middle")
    .attr("font-size", size).attr("fill", sideState.staffOpen ? "#fbf8f1" : "#563905").style("pointer-events", "none").text(label);
  g.append("title").text(sideState.staffOpen ? "收起编制" : "展开编制");
  const stop = (event) => event.stopPropagation();
  g.on("pointerdown", stop).on("mousedown", stop).on("pointerup", stop).on("mouseup", stop)
    .on("click", (event) => { event.stopPropagation(); event.preventDefault(); toggleStaff(); })
    .on("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggleStaff(); } });
}
// ── 左栏（照主项目层级视图）：折叠小标题、搜索机构或官职、四个按钮，点选后时间线与详情写在左栏
function applySideFocus() {
  const chart = svg.node();
  const focus = new Set([...sideState.matches, ...sideState.focusIds]);
  chart.classList.toggle("has-focus", sideState.matches.size > 0);
  document.getElementById("side-undated")?.classList.toggle("is-on", directState.showUndated);
  for (const node of chart.querySelectorAll(".band[data-entity-id]")) {
    const id = Number(node.getAttribute("data-entity-id"));
    node.classList.toggle("is-match", focus.has(id));
    node.classList.toggle("is-selected", sideState.focusIds.has(id));
  }
}
// 让某机构画出来：展开它的各级上级；直隶三司而时间未载的，展开“时间未载”
function revealOrg(org) {
  if (!directParentOf) return;
  const seen = new Set();
  for (let parent = directParentOf(org); parent && !seen.has(parent.id) && !TRUNK_ROOT_TITLES.includes(parent.title); parent = directParentOf(parent)) {
    seen.add(parent.id);
    revealDirectExpansion(directState, parent.id);
  }
  if (isUndatedMember(org)) directState.showUndated = true;
}
// 多选集合由全局导航记录；空白、Esc和清除按钮统一清空集合。
function clearSelection() {
  directState.ctxExpanded = false;   // 换了焦点，灰带重新收起
  sideState.focusIds.clear();
  sideState.selected = null;
  resetZoom(false);
  tellParent(null);
  if (lastData) { animateNext = true; draw(lastData); } else restSelection();
  notifyDirectViewState();
}
function selectOrg(id, { restoring = false, toggle = false, preserve = false } = {}) {
  if (!preserve) directState.ctxExpanded = false;
  // 中途改隶拆出的显示分身：点它就是点本机构
  id = lastModel?.orgById.get(id)?.displayOf ?? id;
  const org = lastModel?.orgById.get(id);
  if (!org) return;
  const next = updateFocusSelection({ ids: [...sideState.focusIds], activeId: sideState.selected }, id, { toggle, preserve });
  sideState.focusIds = new Set(next.ids);
  sideState.selected = next.activeId;
  if (sideState.selected != null) revealOrg(lastModel.orgById.get(sideState.selected));
  resetZoom(false);
  animateNext = true;
  draw(lastData);
  if (sideState.selected != null) openDrawer(lastModel, lastModel.orgById.get(sideState.selected));
  if (!restoring) { tellParent(sideState.selected); notifyDirectViewState(); }
}

if (DIRECT_ONLY && document.getElementById("side-panel")) {
  for (const button of document.querySelectorAll("#side-panel [data-fold]")) {
    button.addEventListener("click", () => button.closest(".side-section").classList.toggle("is-folded"));
  }
  document.addEventListener("sansi:select", (event) => {
    if (event.detail.id !== sideState.selected) selectOrg(event.detail.id);
  });
  // 原项目左栏（搜索、时间线、详情）选中某机构：图里随之聚焦；选的不是本图的机构则取消聚焦
  window.addEventListener("message", (event) => {
    if (!EMBED || event.source !== window.parent || event.data?.type !== "sansi:axis") return;
    const { left, right } = event.data;
    if (!(right > left)) return;
    if (EMBED_AXIS && Math.abs(EMBED_AXIS.left - left) < 0.5 && Math.abs(EMBED_AXIS.right - right) < 0.5) return;
    EMBED_AXIS = { left, right };
    if (lastData) draw(lastData);
  });
  window.addEventListener("message", (event) => {
    if (!EMBED || event.source !== window.parent || event.origin !== window.location.origin || event.data?.type !== "sansi:select") return;
    const id = event.data.id ?? null;
    if (id === sideState.selected && (event.data.preserveFocus || event.data.restoring || sideState.focusIds.size === 1)) return;
    if (id == null || !lastModel?.orgById.has(id)) { if (sideState.selected != null) clearSelection({ all: true }); return; }
    selectOrg(id, { restoring: event.data.restoring === true, preserve: event.data.preserveFocus === true });
  });
  window.addEventListener("message", event => {
    if (!EMBED || event.source !== window.parent || event.origin !== window.location.origin || event.data?.type !== "sansi:toggle-undated") return;
    directState.showUndated = !directState.showUndated;
    animateNext = true; draw(lastData); notifyDirectViewState();
  });
  window.addEventListener('message', restoreDirectViewState);
  // 独立页左栏：悬停、点选某条记载或编制，图上对应的事件图标高亮
  for (const id of ["side-timeline", "side-detail"]) {
    const host = document.getElementById(id);
    const evidenceAt = (target) => {
      const row = target.closest?.("[data-timepoint-id], [data-relation-id]");
      const tp = Number(row?.dataset.timepointId), rel = Number(row?.dataset.relationId);
      return row ? { timepointIds: Number.isSafeInteger(tp) && tp ? [tp] : [], relationIds: Number.isSafeInteger(rel) && rel ? [rel] : [] } : null;
    };
    host?.addEventListener("mouseover", (event) => { HOVER_LINKED_EVENT = evidenceAt(event.target); applyLinkedMarks(); });
    host?.addEventListener("mouseleave", () => { HOVER_LINKED_EVENT = null; applyLinkedMarks(); });
    host?.addEventListener("click", (event) => { const hit = evidenceAt(event.target); if (hit) { LINKED_EVENT = hit; applyLinkedMarks(); highlightSideTimeline(hit); } });
  }
  // 原项目左栏时间线悬停（sansi:event-highlight）或点选（sansi:event-focus）某条记载：图上对应的事件图标高亮
  window.addEventListener("message", (event) => {
    if (!EMBED || event.source !== window.parent || event.origin !== window.location.origin) return;
    const type = event.data?.type;
    if (type !== "sansi:event-highlight" && type !== "sansi:event-focus") return;
    const evidence = { timepointIds: event.data.timepointIds || [], relationIds: event.data.relationIds || [], year: event.data.year ?? null };
    const empty = !evidence.timepointIds.length && !evidence.relationIds.length;
    if (type === "sansi:event-focus") LINKED_EVENT = empty ? null : evidence;
    else HOVER_LINKED_EVENT = empty ? null : evidence;
    applyLinkedMarks();
  });
  // 点图上空白处或按 Esc 取消选中（点机构、收展按钮、表头注记不算空白）
  svg.node().addEventListener("click", (event) => {
    // 事件路径在派发时确定，重绘删除旧 DOM 后仍能识别原点击所属的控件。
    const controls = ".band, .direct-toggles, .top-event-notes, .history-host, .history-brush, .phase-name, .phase-sub, .staff-row, [role=button]";
    if (event.defaultPrevented || performance.now() < ignoreBlankClickUntil || event.composedPath().some((node) => node.matches?.(controls))) return;
    if (sideState.selected != null) clearSelection();
  });
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && sideState.selected != null && !event.target.closest?.("input, textarea, select")) clearSelection();
  });
  const results = document.getElementById("side-results");
  document.getElementById("side-search").addEventListener("input", (event) => {
    const query = event.target.value.trim();
    sideState.query = query;
    sideState.matches = new Set();
    if (!query || !lastData) { results.innerHTML = ""; applySideFocus(); return; }
    const titleOf = new Map(lastData.orgs.map((org) => [org.id, org.title]));
    const hits = new Map();
    for (const org of lastData.orgs) if (org.title.includes(query)) hits.set(org.id, "");
    for (const post of lastData.staff) if (post.title.includes(query) && titleOf.has(post.org) && !hits.has(post.org)) hits.set(post.org, `设${post.title}`);
    sideState.matches = new Set(hits.keys());
    const drawn = new Set([...svg.node().querySelectorAll(".band[data-entity-id]")].map((node) => Number(node.getAttribute("data-entity-id"))));
    for (const org of lastData.orgs) if (TRUNK_ROOT_TITLES.includes(org.title)) drawn.add(org.id);   // 根机构是整条主带，另一种画法
    results.innerHTML = [...hits].slice(0, 60).map(([id, why]) => `<button type="button" data-id="${id}">${escapeHtml(titleOf.get(id))}<small>${escapeHtml([why, drawn.has(id) ? "" : "已收起"].filter(Boolean).join(" · "))}</small></button>`).join("")
      || '<p class="muted">没有匹配的机构或官职</p>';
    applySideFocus();
  });
  results.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-id]");
    if (button) selectOrg(Number(button.dataset.id), { toggle: event.shiftKey });
  });
  const staffButton = document.getElementById("side-staff");
  staffButton?.addEventListener("click", toggleStaff);
  const expandButton = document.getElementById("side-expand");
  expandButton.addEventListener("click", () => {
    sideState.expandAll = !sideState.expandAll;
    expandButton.classList.toggle("is-on", sideState.expandAll);
    expandButton.textContent = sideState.expandAll ? "收起" : "展开";
    if (sideState.expandAll) for (const org of lastData?.orgs || []) revealDirectExpansion(directState, org.id);
    else {
      directState.expanded.clear();
      for (const id of directState.autoExpanded) directState.collapsed.add(id);
    }
    animateNext = true;
    draw(lastData);
    notifyDirectViewState();
  });
  const undatedButton = document.getElementById("side-undated");
  undatedButton.addEventListener("click", () => {
    directState.showUndated = !directState.showUndated;
    undatedButton.classList.toggle("is-on", directState.showUndated);
    animateNext = true;
    draw(lastData);
    notifyDirectViewState();
  });
  document.getElementById("side-reset").addEventListener("click", () => {
    resetZoom(false);
    viewRange = [START, END];
    sideState.query = "";
    sideState.matches.clear();
    document.getElementById("side-search").value = "";
    results.innerHTML = "";
    clearSelection({ all: true });
  });
  document.getElementById("side-legend").addEventListener("click", () => { const help = document.querySelector(".chart-help"); help.open = !help.open; });
}

// 直属版一屏放下：先按窗口宽排一次，量出图高；再把内部画布加宽到与可视区同宽高比，整体缩小到一屏，不上下滑动
const FIT_SCREEN = DIRECT_ONLY;
function draw(data) {
  lastData = data;
  clearTimeout(hoverAnimTimer);
  const animate = animateNext && renderInfo && zoom.k === 1 && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  animateNext = false;
  const viewBoxY = Number((svg.node().getAttribute?.("viewBox") || "0 0").trim().split(/[\s,]+/)[1]) || 0;
  const prev = animate ? { ...renderInfo, rows: new Map([...renderInfo.rows].map(([id, row]) => [id, { ...row }])), scale: currentScale(), viewBoxY } : null;
  if (prev) {
    // 从当前帧捕获纵向位置，包含悬停挪行和未结束的过渡；快速换焦点不退回旧基准。
    const inverse = renderInfo.root.getCTM()?.inverse();
    const previousBands = new Map();
    for (const node of renderInfo.root.querySelectorAll(".band[data-entity-id]")) {
      const id = Number(node.getAttribute("data-entity-id"));
      if (!previousBands.has(id)) previousBands.set(id, node);
    }
    for (const [id, row] of prev.rows) {
      const node = previousBands.get(id);
      if (!node || node.classList.contains("parent-ribbon-body") || !inverse) continue;
      const matrix = inverse.multiply(node.getCTM());
      row.y = new DOMPoint(0, row.y).matrixTransform(matrix).y;
    }
    const body = renderInfo.root.querySelector(".parent-ribbon-body");
    if (body) { const box = body.getBBox(); prev.rootBody = { y: box.y, height: box.height }; }
  }
  // Capture the on-screen CSS transition position before disabling hover
  // transitions; removing the class first snaps computed transforms to their end.
  svg.node().classList.remove("hover-anim");
  drawNow(data);
  if (prev) flipFrom(prev);
}
// 当前一屏缩放比例：样式宽 ÷ 画布宽
function currentScale() {
  const node = svg.node();
  const css = parseFloat(node.style.width);
  return css && +node.getAttribute("width") ? css / +node.getAttribute("width") : 1;
}
// FLIP 过渡：每个图形按所在行，从“旧行位置、旧缩放比例”变换回到新位置。
// 横向按时间等比，只随画布宽与缩放比例伸缩；竖向按行平移。新出现的行从其上级的旧位置滑出并渐显
function flipFrom(prev) {
  const info = renderInfo;
  if (!info || !prev) return;
  // drawNow restores selection highlighting and may re-enable hover CSS
  // transitions. Disable them again before D3 writes its FLIP start matrix:
  // otherwise CSS animates that matrix too and the two transitions compete.
  clearTimeout(hoverAnimTimer);
  svg.node().classList.remove("hover-anim");
  const c = prev.scale / currentScale();
  // CSS pixels are scale * (SVG y - viewBox.minY). Preserve that origin when
  // changing scale instead of treating the cropped viewBox as if it began at 0.
  const viewBoxY = Number((svg.node().getAttribute?.("viewBox") || "0 0").trim().split(/[\s,]+/)[1]) || 0;
  const originY = viewBoxY - c * (prev.viewBoxY ?? viewBoxY);
  const a = c * prev.available / info.available;
  const b = c * prev.plotLeft - a * info.plotLeft;
  const rows = [...info.rows].map(([id, row]) => ({ id, ...row })).sort((p, q) => p.y0 - q.y0);
  const rowAt = (y) => rows.find((row) => y >= row.y0 && y < row.y1) || null;
  const sourceY = (id) => {
    if (prev.rows.has(id)) return { y: prev.rows.get(id).y, fresh: false };
    const seen = new Set();
    for (let org = lastModel?.orgById.get(id); org && !seen.has(org.id); org = directParentOf?.(org)) {
      seen.add(org.id);
      if (prev.rows.has(org.id)) return { y: prev.rows.get(org.id).y, fresh: true };
    }
    return null;
  };
  const rootInverse = info.root.getCTM()?.inverse();
  const DURATION = 420;
  flipUntil = performance.now() + DURATION + 40;   // 收展动画进行中，悬停过渡先不开
  const animate = (element, d, fresh) => {
    const selection = d3.select(element);
    const original = element.getAttribute("transform") || "";
    selection.attr("transform", `matrix(${a},0,0,${c},${b},${d + originY}) ${original}`.trim())
      .transition().duration(DURATION).ease(d3.easeCubicInOut).attr("transform", original || "translate(0,0)")
      .on("end", () => { if (!original) element.removeAttribute("transform"); });
    if (fresh) selection.style("opacity", 0).transition("fade").delay(DURATION * 0.35).duration(DURATION * 0.65).style("opacity", null);
  };
  // Capture all geometry before the first animation write. Interleaving getBBox /
  // getCTM with transforms forces a new SVG layout for each following element.
  const animations = [];
  for (const layer of info.root.children) {
    const isBranch = layer.classList.contains("branch-layer");
    for (const element of [...layer.children]) {
      let center = null;
      if (isBranch) {
        // 三司根部：根块的位置与高度、各条出根连线的形状，都从旧几何连续变到新几何（不先变长再挪）
        const toNew = (selection) => selection.transition().duration(DURATION).ease(d3.easeCubicInOut);
        const oldSpace = `matrix(${a},0,0,${c},${b},${originY})`;
        if (element.classList.contains("parent-ribbon-body") && prev.rootBody) {
          const y = element.getAttribute("y"), height = element.getAttribute("height");
          animations.push(() => {
            toNew(d3.select(element).attr("transform", oldSpace).attr("y", prev.rootBody.y).attr("height", prev.rootBody.height))
              .attr("transform", "translate(0,0)").attr("y", y).attr("height", height)
              .on("end", () => element.removeAttribute("transform"));
          });
          continue;
        }
        if (element.tagName === "path" && element.classList.contains("hierarchy-join")) {
          let id = null;
          try { id = element.hasAttribute("data-entity-id") ? Number(element.getAttribute("data-entity-id")) : info.rowOf(element.getPointAtLength(element.getTotalLength() / 2).y); } catch { /* 空路径 */ }
          let from = id != null ? prev.fans.get(id) : null;
          let fresh = false;
          if (!from && id != null) {   // 新连出的：从其上级（或最近的已画出的祖先）原来的连线处长出
            const seen = new Set();
            for (let org = directParentOf?.(lastModel?.orgById.get(id)); org && !seen.has(org.id) && !from; org = directParentOf?.(org)) { seen.add(org.id); from = prev.fans.get(org.id); }
            fresh = true;
          }
          const d = element.getAttribute("d");
          animations.push(() => {
            if (from) {
              const selection = d3.select(element).attr("transform", oldSpace).attr("d", from);
              toNew(selection).attr("transform", "translate(0,0)").attrTween("d", () => d3.interpolateString(from, d))
                .on("end", () => element.removeAttribute("transform"));
              if (fresh) selection.style("opacity", 0).transition("fade").duration(DURATION).style("opacity", null);
            } else {
              d3.select(element).style("opacity", 0).transition("fade").delay(DURATION * 0.4).duration(DURATION * 0.6).style("opacity", null);
            }
          });
          continue;
        }
        animations.push(() => animate(element, 0, false));
        continue;
      }
      const owner = Number(element.getAttribute("data-entity-id"));
      const owned = element.hasAttribute("data-entity-id") ? info.rows.get(owner) : null;
      const isGrid = layer.classList.contains("grid-layer");
      // Tagged elements already have a row from the layout model. Only unowned
      // geometry needs a DOM measurement to identify the corresponding row.
      if (!owned && !isGrid) {
        try {
          const box = element.getBBox();
          const point = new DOMPoint(box.x + box.width / 2, box.y + box.height / 2).matrixTransform(rootInverse.multiply(element.getCTM()));
          center = point.y;
        } catch { /* 无几何的元素 */ }
      }
      const row = isGrid ? null : owned ? { id: owner, ...owned } : center == null ? null : rowAt(center);
      if (!row) { animations.push(() => animate(element, 0, false)); continue; }
      const source = sourceY(row.id);
      animations.push(() => animate(element, source ? c * (source.y - row.y) : 0, !source || source.fresh));
    }
  }
  // 底部时间轴在图层之外：整体随上框线位置平移
  const history = svg.node().querySelector(".history-host");
  if (history) animations.push(() => animate(history, c * prev.axisY - info.axisY * c, false));
  for (const startAnimation of animations) startAnimation();
}
const FOCUS_ZOOM_MAX = 2.5;   // 焦点区域至多放大 2.5 倍
const CTX_MAX = 12;            // 聚焦时上下文行至多 12 高：够写小字，不与焦点抢空间
function drawNow(data) {
  const scroll = document.getElementById("chart-scroll");
  const node = svg.node();
  FOCUS_ZOOM = 1;
  ALL_ROW_EXTRA = 0;
  CTX_ROW = 4;
  CTX_SUMMARY_LANE = 6;
  // Geometry trials share immutable indexes, but never cache across draws: data
  // corrections and phase updates must be reflected in the next interaction.
  const preparedContext = { model: prepareBase(data) };
  if (DIRECT_ONLY) preparedContext.parentOf = createDisplayParentResolver(preparedContext.model.orgs);
  // 容器还没有尺寸（隐藏的 iframe 等）时照常排，等 resize 再缩放
  if (!FIT_SCREEN || scroll.clientWidth < 50 || window.innerHeight < 50) { render(data, null, { preparedContext }); return; }
  node.style.width = "";
  node.style.height = "";
  const availW = scroll.clientWidth;
  const availH = Math.max(320, window.innerHeight - scroll.getBoundingClientRect().top - 4);
  // 嵌入且与原时间线对齐时：宽度就是 iframe 宽，不另放宽；放不下时整图缩小（见下）。
  // 缩小比沿用上一次的（点选、收展时图高变化不大），通常一次排版就定，不必从 1 起反复试算
  // 聚焦时由行高分配铺满一屏，缩小比从 1 起（压到最细仍放不下才缩小）；非聚焦沿用上次的
  if (!EMBED_AXIS || sideState.selected != null) EMBED_SCALE = 1;
  const baseW = EMBED_AXIS ? availW / EMBED_SCALE : Math.max(1100, availW);
  // 聚焦与全图共用原有尺寸规则，不把选中机构拉伸成另一套图。
  let finalWidth = baseW;
  const measure = (width) => { finalWidth = width; return render(data, width, { measureOnly: true, preparedContext }); };
  let metrics = measure(baseW);
  const h = metrics.height;
  if (h > availH && !EMBED_AXIS && !metrics.selected) metrics = measure(Math.max(1100, Math.round(h * availW / availH)));
  // 聚焦（焦点 + 上下文）：只调图中各行的高，表头与底部时间轴不放大。
  // 焦点行先加高，上下文行取放得下的最高一档（够高才写名），仍有余各行平均加高
  if (metrics.selected && (FOCUS_ROW_COUNT || CTX_ROWS.length)) {
    const limit = availH * baseW / availW;
    // 已按上下文行高 4 排过一遍（先前的 render），总高随各参数的变化可直接算出。
    // 分配次序：焦点区域整体放大（行高、字号同乘 k，至多 FOCUS_ZOOM_MAX，不拉成大而空的框）；
    // 未到上限时上下文行至多 CTX_MAX（细带写小字），到了上限才让上下文行恢复原高；仍有余各行平均加高
    const base = metrics.height;
    const grow = (c) => d3.sum(CTX_ROWS, (nat) => Math.min(c, nat) - Math.min(4, nat));
    const k = FOCUS_NAT ? Math.max(1, Math.min(FOCUS_ZOOM_MAX, 1 + (limit - base) / FOCUS_NAT)) : 1;
    const room = limit - base - FOCUS_NAT * (k - 1);
    let ctx = 4;
    for (let c = k < FOCUS_ZOOM_MAX && FOCUS_NAT ? CTX_MAX : ROW2; c >= 4; c -= 0.5) if (grow(c) <= room) { ctx = c; break; }
    const left = room - grow(ctx);
    const all = ctx >= ROW2 && left > 0 ? Math.min(12, Math.floor(left / (CTX_ROWS.length + FOCUS_ROW_COUNT) * 2) / 2) : 0;
    if (ctx > 4 || k > 1 || all > 0) { CTX_ROW = ctx; FOCUS_ZOOM = k; ALL_ROW_EXTRA = all; metrics = measure(baseW); }
    // 各行都放到上限后仍有余：给灰带内的细线加行距，铺满一屏，不在框底留一片空白
    const spare = limit - metrics.height;
    if (CTX_LANE_COUNT && spare > 2) {
      CTX_SUMMARY_LANE = Math.min(16, 6 + Math.floor((spare / CTX_LANE_COUNT) * 2) / 2);
      metrics = measure(baseW);
    }
  }
  // 嵌入：仍放不下的整图缩小。按比例放宽排版宽度、对齐坐标同除，缩小后宽度仍是 iframe 宽、刻度仍对齐
  if (EMBED_AXIS) {
    // 放宽后行内折字可能变少、图变矮，多算几轮，直到正好撑满（不放大超过 1）
    for (let i = 0; i < 4; i += 1) {
      const target = Math.min(1, availH / metrics.height);
      if (Math.abs(target - EMBED_SCALE) < 0.002) break;
      EMBED_SCALE = target;
      metrics = measure(availW / EMBED_SCALE);
    }
  }
  // Commit one DOM tree after all sizing trials; trial layout uses the exact
  // same width, focus growth and scale convergence rules as the painted pass.
  render(data, finalWidth, { preparedContext, viewportHeight: EMBED_AXIS ? availH / EMBED_SCALE : 0 });
  // 放大倍数等留到下次重排前：悬停时补写的名称按它取字号，与图上放大后的字一致
  // 嵌入：横向鱼眼的分段比例告诉原项目，底部时间线按同一比例重画（变了才发）
  if (EMBED && SHOWN_START != null && SHOWN_START !== lastSentStart && lastCaseMessage) {
    lastSentStart = SHOWN_START;
    lastWarpKey = "";   // 原项目换范围时清掉鱼眼，重发一次
    window.parent.postMessage({ ...lastCaseMessage, start: SHOWN_START }, window.location.origin);
  }
  if (EMBED) {
    const key = JSON.stringify(CURRENT_WARP);
    if (key !== lastWarpKey) { lastWarpKey = key; window.parent.postMessage({ type: "sansi:warp", warp: CURRENT_WARP }, "*"); }
  }
  const w = +node.getAttribute("width"), h2 = +node.getAttribute("height");
  const scale = EMBED_AXIS ? EMBED_SCALE : Math.min(availW / w, availH / h2, 1);
  node.style.width = `${Math.floor(w * scale)}px`;
  node.style.height = `${Math.floor(h2 * scale)}px`;
  node.style.maxWidth = "none";
  if (EMBED) window.parent.postMessage({ type: "sansi:undated-state",
    rootId: lastModel?.orgByTitle.get(CONFIG.root[0])?.id,
    available: Boolean(directState.undatedHidden.length || directState.undatedShown),
    shown: Boolean(directState.undatedShown),
  }, window.location.origin);
}

renderLegend();
loadTimelineBootstrap({ config: CONFIG, embedded: EMBED })
  .then(({ data, history }) => { HISTORY.svg = history.svg; HISTORY.meta = history.meta; return data; })
  .then((data) => {
    data = projectInstitutionScope(data);
    if (!data.orgs.some(org => CONFIG.root.includes(org.title))) throw new Error("当前时间范围没有研究机构的有效截面，请调整导出的时间范围");
    trimUnattestedStarts(data);
    // 原始关系完整保留供详情核对；只有证据日期和两端区间一致的关系进入绘制。
    // 连到统称的关系展开到实例；只记作“记载”的演变关系按两端存废判定分合（见 relation_inference.js）
    const adapted = adaptRelationData(inferLifecycleKinds(expandCollectiveLinks(data, CONFIG.aliases)));
    data = { ...adapted, externalEndpointGroups: buildExternalEndpointGroups(data), allLinks: data.allLinks || data.links, links: adapted.renderLinks };
    // 关系按完整区段校验之后再拆中途改隶的显示分身
    if (DIRECT_ONLY) data = splitReassignedSegments(data, data.orgs.filter((org) => CONFIG.root.includes(org.title)).map((org) => org.id));
    // ?select=机构名：打开时即点选该机构（核对与截图用）
    const askedSelect = new URLSearchParams(location.search).get("select");
    const selectedOrg = askedSelect && data.orgs.find((org) => org.title === askedSelect);
    if (DIRECT_ONLY && selectedOrg) sideState.selected = selectedOrg.id;
    // 嵌入时告诉原项目本图画的是哪个机构、时间范围（原项目据此对齐时间轴、定位根机构）
    const rootOrg = data.orgs.find((org) => org.title === CONFIG.root[0]);
    lastCaseMessage = { type: "sansi:case", rootId: rootOrg?.id ?? null, rootTitle: CONFIG.rootLabel,
      relationEntityIds: institutionRelationCandidates(data), hasConfiguredPhases: CONFIG.hasConfiguredPhases, start: CONFIG.range[0], end: CONFIG.range[1] };
    if (EMBED) window.parent.postMessage(lastCaseMessage, window.location.origin);
    if (sideState.selected != null) sideState.focusIds.add(sideState.selected);
    draw(data);
      notifyDirectViewState(true);
    if (!CONFIG.hasConfiguredPhases && rootOrg) {
      const controller = new AbortController();
      let requestSerial = 0;
      const applyResult = result => {
        const applied = applyPhaseResponse(CONFIG, result, rootOrg.id);
        const disclosure = [result.inputDisclosure, Array.isArray(result.limitations) ? result.limitations.join("；") : result.limitations].filter(Boolean).join("\n");
        phaseSummaryState = applied ? { status: "ready", error: "", disclosure } : {
          status: "insufficient", error: Array.isArray(result.limitations) ? result.limitations.join("；") : String(result.limitations || "证据不足，暂不划分阶段"), disclosure
        };
      };
      const onModelResult = event => {
        if (!EMBED || event.source !== window.parent || event.origin !== window.location.origin
          || event.data?.type !== 'sansi:phase-result' || Number(event.data.entityId) !== rootOrg.id) return;
        try {
          applyResult(event.data.result);
          requestSerial += 1; // A late automatic response must not replace a manual retry.
        } catch (error) {
          phaseSummaryState = { status: "error", error: error.message };
        }
        draw(data);
      };
      window.addEventListener('message', onModelResult);
      window.addEventListener("pagehide", () => {
        controller.abort(); window.removeEventListener('message', onModelResult);
      }, { once: true });
      const readOrGeneratePhases = async (allowGeneration = false) => {
        if (phaseSummaryState.status === "loading") return;
        const serial = ++requestSerial;
        const previousPhaseState = JSON.stringify(phaseSummaryState);
        phaseSummaryState = { status: allowGeneration ? "loading" : "idle", error: "" };
        // Reading an absent cached result must not rebuild an unchanged chart twice.
        if (allowGeneration || JSON.stringify(phaseSummaryState) !== previousPhaseState) draw(data);
        const pendingPhaseState = JSON.stringify(phaseSummaryState);
        let phaseGeometryChanged = false;
        try {
          const result = await loadPhaseSummary(rootOrg.id, {
            allowGeneration,
            signal: controller.signal,
            onProgress: progress => {
              if (controller.signal.aborted || serial !== requestSerial || phaseSummaryState.status !== "loading") return;
              const progressLabel = phaseProgressLabel(progress);
              if (phaseSummaryState.progressLabel !== progressLabel) {
                phaseSummaryState = { ...phaseSummaryState, progressLabel };
                draw(data);
              }
            },
          });
          if (controller.signal.aborted || serial !== requestSerial) return;
          if (result.status === "ready") { applyResult(result); phaseGeometryChanged = true; }
          else phaseSummaryState = { status: "idle", error: "" };
        } catch (error) {
          if (controller.signal.aborted || serial !== requestSerial) return;
          phaseSummaryState = { status: "error", error: error.message };
        }
        if (phaseGeometryChanged || JSON.stringify(phaseSummaryState) !== pendingPhaseState) draw(data);
      };
      retryPhaseSummary = () => readOrGeneratePhases(true);
      void readOrGeneratePhases();
    }
    let timer = null;
    const sizeOf = () => `${document.getElementById("chart-scroll").clientWidth}x${window.innerHeight}`;
    let lastSize = sizeOf();
    const onResize = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const now = sizeOf();
        if (now !== lastSize && (FIT_SCREEN || now.split("x")[0] !== lastSize.split("x")[0])) { lastSize = now; draw(data); }
      }, 150);
    };
    window.addEventListener("resize", onResize);
    // 嵌在原项目里时，iframe 随左栏收起、拖宽而变尺寸，不一定触发 resize：直接盯图的容器
    if (window.ResizeObserver) new ResizeObserver(onResize).observe(document.getElementById("chart-scroll"));
  })
  .catch((error) => {
    console.error(error);
    document.getElementById("chart-scroll").innerHTML = `<p style="padding:24px">数据加载失败：${escapeHtml(error.message)}</p>`;
  });
