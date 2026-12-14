/**
 * 机构沿革基础时间比例尺、数据模型索引、显式运行时上下文与通用浮层模块（model.js）
 * 合并原 common.js、ribbon_data.js 及纯焦点/悬停状态机函数，彻底移除 globalThis 隐式状态注入
 */
import * as d3Module from "d3";
import { t, label } from "../text/dict.js";
import { installHoverTips } from "../utils/hover_tip.js";
import { hasLocatedRecord } from "./relation_graph.js";

// 原生 title 提示统一换成与纸纹对齐的悬停卡（与主项目同一模块）
if (typeof document !== "undefined") {
  installHoverTips({ paperUrl: new URL("../assets/timeline/paper.png", import.meta.url).href });
}

export const d3 = globalThis.d3 || d3Module;

export const WIDTH = 2600;
export const LEFT = 285;
export const RIGHT = 230;
export const EPS = 1e-6;
export const GAP = 1.4;          // 子带之间的细缝
export const EASE = 10;          // 转折过渡的半宽（像素）
export const NEST_PAD = 8;       // 方案 B 共起点左侧缩进宽度（8px）

// 由外到内逐层变浅
export const DEPTH_FILL = ["#351704", "#563905", "#756156", "#918069", "#a89a85"];
export const STRIP_FILL = { 长官: "#a5a68d", 副贰: "#c3c3ad" };
export const GOLD = "#918069";

export const PALETTE = new URLSearchParams(globalThis.location?.search || "").get("palette") || "spine";
export const PALETTES = {
  spine: { trunk: "#918069", institution: "rgba(145, 128, 105, 0.1)", text: "#351704", periods: ["#918069", "#998770", "#8f7d7a"] },
  olive: { trunk: "#756156", institution: "#a5a68d", text: "#351704", periods: ["#756156", "#7e6a57", "#776565"] },
  taupe: { trunk: "#756156", institution: "#cdbda8", text: "#351704", periods: ["#756156", "#7e6a57", "#776565"] },
};
export const ON_BAND = PALETTES[PALETTE]
  ? { text: PALETTES[PALETTE].text, date: "#a0432e", dest: "#866d6d" }
  : { text: "#f5f3ec", date: "#d9d7a9", dest: "#eceade" };

// 配色取自主项目（vis/frontend 设计稿）：深褐、暗褐、灰褐、灰紫褐，纸色底；朱褐只作少量强调
export const COLOR = {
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
if (PALETTES[PALETTE]) {
  const p = PALETTES[PALETTE];
  Object.assign(COLOR, { trunk: p.trunk, institution: p.institution, group: p.institution, branch: p.institution, successor: p.institution });
  if (typeof document !== "undefined") {
    document.documentElement.style.setProperty("--band-text", p.text);
    document.documentElement.dataset.palette = PALETTE;
  }
}

export const ROW = 12;          // 带内一行（各支带间留出纸色细缝）
export const STRIPE = 10.5;     // 带内细带厚（一条细带即一个下级机构）
export const SEAM = 4;
export const NOTE_H = 14;
export const NOTE_ROW = 12;
export const KEY_TYPES = new Set(["establish", "abolish", "rename", "restore", "merge", "split", "reorganize"]);

/**
 * 注记前的年份文字：原文只给出年代区间（如“宋初”960–997、“庆历初”1041–1043）时写出整个区间，
 * 不把区间终点这个计算锚点当成确切年份；确切纪年仍写单一年份。
 * @param {{ moment: number, event?: { sourceTime?: object } }} note 注记
 * @returns {string} 年份文字
 */
export function noteYearText(note) {
  const time = note?.event?.sourceTime;
  const start = Number(time?.year_start), end = Number(time?.year_end);
  if (time?.time_type === "bounded" && Number.isFinite(start) && Number.isFinite(end) && end > start) return `${start}–${end}`;
  return String(Math.floor(note.moment + EPS));
}
export const NOTE_INK = { self: "#563905", selfDate: "#a0432e", staff: "#756156", staffDate: GOLD };
export const STAFF_ROW = 9;     // 各机构带内编制细带的一行
export const STAFF_STRIPE = 7.6;
export const STAFF_FILL = { ...STRIP_FILL, 属官: "#cdbda8" };
export const FONT = { level1: 22, level2: 14, level3: 10 };
export const TYPE = { note: 11, small: 10 };
export const LINK_INK = "#3b5b78";
export const LINK_HALO = "#f4f1ea";
export const LEVEL_FONT_FAMILY = "FZQingKeBenYueSongS, Songti SC, serif";
export const ROOT_BAR = 22;
export const ROOT_FAN = 56;
export const ROOT_FRAME_PAD = 5;
export const ROOT_NAME_SIZE = FONT.level1;
export const ROW2 = 19;
export const CTX_FONT_SCALE = 0.72;
export const LABEL_MIN = 9;
export const FOCUS_FONT_MAX = 16;
export const CTX_GAP = 1;
export const CTX_LABEL_MIN = 11;
export const CTX_SUMMARY_HEAD = 20;

export const EVENT_ICONS = [
  ["establish", "设立、始置"], ["restore", "复置"], ["abolish", "罢废"], ["rename", "改名"], ["reorganize", "改置"],
  ["merge", "合并、并入"], ["split", "分出"], ["reparent", "改隶"], ["firstSeen", "始见（无设立记载）"], ["staff", "编制变化"],
  ["staffEnd", "编制罢"],
];
export const EVENT_TYPE_ICON = {
  establish: "establish", restore: "restore", abolish: "abolish", rename: "rename", reorganize: "reorganize",
  duty_transfer: "duty_transfer", duty_change: "duty_transfer", merge: "merge", incorporate: "merge", split: "split", affiliation_change: "reparent", staffing_change: "staff",
};
export const ENDING_TYPES = new Set(["abolish", "incorporate", "merge"]);

export const svg = typeof document !== "undefined" ? d3.select("#chart") : null;
export const SHOW_STAFF = typeof document !== "undefined" ? document.body?.dataset.staff !== "off" : false;
export const EMBED = Boolean(
  globalThis.location && typeof window !== "undefined"
  && new URLSearchParams(globalThis.location.search).has("embed")
  && window.parent !== window
);
if (EMBED && typeof document !== "undefined") document.body.classList.add("is-embedded");

const DEFAULT_CONFIG = {
  id: "default",
  root: [],
  rootLabel: "",
  hasConfiguredPhases: false,
  range: [960, 1279],
  endMoment: 1279,
  endNear: 1278.5,
  endNote: { text: "展示范围止", detail: "" },
  startLabel: "960年",
  startPattern: /^960/,
  staffPrefix: "",
  phases: [],
  periods: {},
  periodOf: {},
  milestones: [],
  cards: [],
  staffStrips: [{ label: "编制", groups: [] }],
  aliases: {},
  bands: [],
  page: { title: "", heading: "", range: "960—1278", chartLabel: "", intro: "", summary: "", category: "" },
};

/**
 * 显式沿革视图共享运行时状态与跨层动作回调上下文对象（替代原 globalThis getter/setter 注入）。
 */
export const runtime = {
  config: DEFAULT_CONFIG,
  START: DEFAULT_CONFIG.range[0],
  END: DEFAULT_CONFIG.range[1],
  PHASES: DEFAULT_CONFIG.phases,
  MILESTONES: DEFAULT_CONFIG.milestones,
  CARDS: DEFAULT_CONFIG.cards,
  STRIPS: DEFAULT_CONFIG.staffStrips,
  COLLECTIVE_ALIASES: DEFAULT_CONFIG.aliases,
  PERIOD_COLORS: {},
  PERIOD_OF_PHASE: DEFAULT_CONFIG.periodOf,
  TRUNK_ONLY: new Set(),
  BANDS: [],
  ORIGINAL_BANDS: null,
  TRUNK_TITLES: new Set(),
  LANE_TITLES: new Set(),
  TRUNK_ROOT_TITLES: DEFAULT_CONFIG.root,
  CHIEF_TITLES: new Set(),
  STAFF_PREFIX: /$^/g,

  HISTORY: { svg: null, meta: null },
  phaseSummaryState: { status: "idle", error: "" },
  retryPhaseSummary: null,
  EMBED,
  EMBED_AXIS: null,
  EMBED_SCALE: 1,
  SHOW_STAFF,
  TIME_ZOOM: false,
  FIT_SCREEN: true,

  CTX_ROW: 4,
  FOCUS_IDS: null,
  ROOT_BAND_IDS: new Set(),
  FOCUS_ROW_COUNT: 0,
  FOCUS_ZOOM: 1,
  FOCUS_NAT: 0,
  CTX_ROWS: [],
  CTX_COLLAPSED: new Set(),
  CTX_SUMMARY_AT: null,
  CTX_SUMMARY_LANE: 6,
  CTX_LANE_COUNT: 0,
  ALL_ROW_EXTRA: 0,
  LINKED_EVENT: null,
  HOVER_LINKED_EVENT: null,

  directState: {
    expanded: new Set(),
    collapsed: new Set(),
    autoExpanded: new Set(),
    showUndated: false,
    hidden: new Map(),
    undatedHidden: [],
    undatedShown: false,
    ctxExpanded: false,
    urlExpandDone: false,
  },
  layeredState: {
    expandedClusterKey: null,
    forceDetail: false,
    breadcrumbTrail: [],
    clusterModel: null,
    activeLayer: "detail",
  },
  layeredScrollOverflow: false,
  sideState: {
    query: "",
    matches: new Set(),
    selected: null,
    expandAll: false,
    staffOpen: false,
    detailChannel: "duty",
    focusIds: new Set(),
    focusMode: "overview",
    showSubordinates: false,
    focusHistory: [],
    focusedSubEntityId: null,
    focusedSubShowSubs: false,
    focusClusterSeedId: null,
    expandedOverviewClusterKey: null,
    expandedDrawerIds: new Set(),
    drawerSubSeedId: null,
    renderedClusterEntityIds: new Set(),
    autoSelfFromChannel: false,
  },
  viewRange: [DEFAULT_CONFIG.range[0], DEFAULT_CONFIG.range[1]],
  zoom: { k: 1, tx: 0, ty: 0 },
  zoomCtx: null,
  historyDrag: null,
  lastData: null,
  lastModel: null,
  renderInfo: null,
  animateNext: false,
  ignoreBlankClickUntil: 0,
  directParentOf: null,
  reorderTimer: 0,
  disposeHoverIntent: () => {},
  restSelection: () => {},
  rowShift: () => 0,
  pauseHoverReorder: () => {},
  lastViewStateSignature: null,
  viewStateNotifyTimer: 0,
  CURRENT_WARP: null,
  lastWarpKey: "null",
  SHOWN_START: null,
  SHOWN_END: null,
  lastCaseMessage: null,
  lastSentStart: null,
  lastSentEnd: null,
  hoverAnimTimer: 0,
  flipUntil: 0,
  historyTimer: 0,
  viewFrame: 0,

  actions: {
    selectOrg: () => {},
    selectRootForDetail: () => {},
    toggleSubordinates: () => {},
    exitSubFocus: () => {},
    clearSelection: () => {},
    draw: () => {},
    applyZoom: () => {},
    resetZoom: () => {},
    setViewRange: () => {},
    toggleStaff: () => {},
    setDetailChannel: () => {},
    drawStaffToggle: () => {},
    applySideFocus: () => {},
    focusOrg: () => {},
    tagByOrg: () => {},
    notifyDirectViewState: () => {},
    expandCluster: () => {},
    collapseCluster: () => {},
    drillToDetail: () => {},
    returnToCrumb: () => {},
  },
};

/**
 * 将加载完毕的机构沿革配置写入显式 `runtime` 上下文并同步初始化页面静态标题文案与主题配色。
 * @param {object} config 归一化后的沿革图配置对象
 */
export function applyRuntimeConfig(config) {
  runtime.config = config;
  runtime.START = config.range[0];
  runtime.END = config.range[1];
  runtime.viewRange = [config.range[0], config.range[1]];
  runtime.PHASES = config.phases;
  runtime.MILESTONES = config.milestones;
  runtime.CARDS = config.cards;
  runtime.STRIPS = config.staffStrips;
  runtime.COLLECTIVE_ALIASES = config.aliases;
  runtime.PERIOD_OF_PHASE = config.periodOf;
  runtime.PERIOD_COLORS = Object.fromEntries(
    Object.entries(config.periods || {}).map(([name, colors]) => [name, { ...colors }])
  );
  const paletteKey = new URLSearchParams(globalThis.location?.search || "").get("palette") || "spine";
  if (PALETTES[paletteKey]) {
    const p = PALETTES[paletteKey];
    Object.assign(ON_BAND, { text: p.text, date: "#a0432e", dest: "#866d6d" });
    Object.assign(COLOR, { trunk: p.trunk, institution: p.institution, group: p.institution, branch: p.institution, successor: p.institution });
    Object.keys(runtime.PERIOD_COLORS).forEach((name, index) => {
      Object.assign(runtime.PERIOD_COLORS[name], { inst: p.institution, trunk: p.periods[index % p.periods.length] });
    });
    if (typeof document !== "undefined") {
      document.documentElement.style.setProperty("--band-text", p.text);
      document.documentElement.dataset.palette = paletteKey;
    }
  } else {
    Object.assign(ON_BAND, { text: "#f5f3ec", date: "#d9d7a9", dest: "#eceade" });
  }
  runtime.TRUNK_ONLY = new Set(config.root);
  runtime.BANDS = config.bands.map((spec) => ({ ...spec }));
  runtime.ORIGINAL_BANDS = null;
  runtime.TRUNK_TITLES = new Set(config.root);
  runtime.LANE_TITLES = new Set(runtime.BANDS.filter((spec) => !spec.trunk).flatMap((spec) => spec.lanes || []));
  runtime.TRUNK_ROOT_TITLES = config.root;
  runtime.CHIEF_TITLES = new Set((config.staffStrips?.[0]?.groups || []).flatMap((group) => group.members.map(([, title]) => title)));
  runtime.STAFF_PREFIX = config.staffPrefix ? new RegExp(config.staffPrefix, "g") : /$^/g;

  refreshPageLanguage(config);
}

export function refreshPageLanguage(config) {
  if (typeof document !== "undefined" && config.page) {
    const page = config.page;
    const set = (selector, apply) => { const node = document.querySelector(selector); if (node) apply(node); };
    for (const node of document.querySelectorAll("[data-i18n]")) node.textContent = t(node.dataset.i18n);
    for (const [attribute, dataKey] of [["title", "i18nTitle"], ["aria-label", "i18nAriaLabel"], ["placeholder", "i18nPlaceholder"]]) {
      for (const node of document.querySelectorAll("[data-i18n-" + attribute + "]")) node.setAttribute(attribute, t(node.dataset[dataKey]));
    }
    const heading = t("evolution.page.rootHeading", { root: config.rootLabel });
    document.title = heading;
    svg?.attr("aria-label", t("evolution.page.rootChart", { root: config.rootLabel }));
    set(".help-content h1", (node) => { node.textContent = heading; });
    set(".help-content .range", (node) => { node.textContent = `${page.range} · ${t("evolution.page.direct")}`; });
    set(".help-content .intro", (node) => { node.textContent = t("evolution.page.rootIntro", { root: config.rootLabel }); });
    set("#side-detail", (node) => { node.innerHTML = `<h3>${escapeHtml(config.rootLabel)}</h3><p class="muted">${escapeHtml(t("evolution.page.detailHint"))}</p>`; });
    for (const spine of document.querySelectorAll(".spines .spine")) {
      const category = spine.dataset.category;
      const label = spine.textContent.trim();
      const on = Boolean(page.category) && category === page.category;
      spine.classList.toggle("is-active", on);
      if (page.category) spine.title = on
        ? t("evolution.category.member", { root: config.rootLabel, category: label })
        : t("evolution.category.nonMember", { root: config.rootLabel, category: label });
      else spine.removeAttribute("title");
    }
  }
}

// ---------------------------------------------------------------------------
// 1. 纯焦点谱系、收展状态与悬停防抖状态机（无重层依赖，供 layout / renderer / time_warp 共享）
// ---------------------------------------------------------------------------

const SAME_MOMENT = 0.05;

export function traceLineage(links, seeds) {
  const ids = new Set(seeds);
  const onChain = new Set();
  const usable = links.filter((link) => link.source !== link.target && Number.isFinite(link.moment));
  for (const forward of [true, false]) {
    const arrived = new Map(seeds.map((id) => [id, forward ? -Infinity : Infinity]));
    const queue = [...seeds];
    while (queue.length) {
      const id = queue.shift();
      const at = arrived.get(id);
      for (const link of usable) {
        if ((forward ? link.source : link.target) !== id) continue;
        if (forward ? link.moment < at - SAME_MOMENT : link.moment > at + SAME_MOMENT) continue;
        const next = forward ? link.target : link.source;
        onChain.add(link);
        ids.add(next);
        for (const peer of usable) {
          if (Math.abs(peer.moment - link.moment) >= SAME_MOMENT) continue;
          if (forward ? peer.target === link.target : peer.source === link.source) {
            onChain.add(peer);
            ids.add(forward ? peer.source : peer.target);
          }
        }
        const previous = arrived.get(next);
        if (previous === undefined || (forward ? link.moment < previous : link.moment > previous)) {
          arrived.set(next, link.moment);
          queue.push(next);
        }
      }
    }
  }
  return { ids, links: onChain };
}

export function buildDirectFocus({ orgs, links, selectedId, selectedIds, parentOf, visibleIds = [] }) {
  const orgById = new Map(orgs.map((org) => [org.id, org]));
  const candidates = selectedIds == null ? [selectedId]
    : Array.isArray(selectedIds) || selectedIds instanceof Set ? [...selectedIds] : [];
  const seeds = [...new Set(candidates.filter(id => orgById.has(id)))];
  if (!seeds.length) return null;

  const parentById = new Map();
  for (const org of orgById.values()) {
    const parent = parentOf(org);
    if (parent && orgById.has(parent.id)) parentById.set(org.id, parent.id);
  }

  const adjacency = new Map();
  for (const { source, target } of links) {
    if (!orgById.has(source) || !orgById.has(target)) continue;
    if (!adjacency.has(source)) adjacency.set(source, new Set());
    if (!adjacency.has(target)) adjacency.set(target, new Set());
    adjacency.get(source).add(target);
    adjacency.get(target).add(source);
  }
  const relationIds = new Set(seeds);
  let frontier = [...seeds];
  for (let depth = 0; depth < 3 && frontier.length; depth += 1) {
    const next = [];
    for (const id of frontier) {
      for (const neighbor of adjacency.get(id) || []) {
        if (relationIds.has(neighbor)) continue;
        relationIds.add(neighbor);
        next.push(neighbor);
      }
    }
    frontier = next;
  }
  for (const id of traceLineage(links.filter((link) => orgById.has(link.source) && orgById.has(link.target)), seeds).ids) relationIds.add(id);
  const ids = new Set(relationIds);
  for (const id of visibleIds) {
    if (!orgById.has(id)) continue;
    const seen = new Set([id]);
    for (let parent = parentById.get(id); parent != null && !seen.has(parent); parent = parentById.get(parent)) {
      if (relationIds.has(parent)) {
        ids.add(id);
        break;
      }
      seen.add(parent);
    }
  }

  const expandableIds = new Set(ids);
  for (const id of [...ids]) {
    const seen = new Set([id]);
    for (let parent = parentById.get(id); parent != null && !seen.has(parent); parent = parentById.get(parent)) {
      ids.add(parent);
      seen.add(parent);
    }
  }
  return { ids, relationIds, expandableIds };
}

export function isDirectExpanded(state, id) {
  if (state.collapsed.has(id)) return false;
  return state.expanded.has(id) || state.autoExpanded.has(id);
}

export function toggleDirectExpansion(state, id) {
  if (isDirectExpanded(state, id)) {
    state.expanded.delete(id);
    state.collapsed.add(id);
  } else {
    revealDirectExpansion(state, id);
  }
}

export function revealDirectExpansion(state, id) {
  state.collapsed.delete(id);
  state.expanded.add(id);
}

export function updateFocusSelection(state, id, { toggle = false, preserve = false } = {}) {
  const valid = value => Number.isSafeInteger(value) && value > 0;
  const input = Array.isArray(state?.ids) || state?.ids instanceof Set ? [...state.ids] : [];
  const ids = [...new Set(input.filter(valid))];
  const activeId = ids.includes(state?.activeId) ? state.activeId : ids.at(-1) ?? null;
  if (id == null) return { ids: [], activeId: null };
  if (!valid(id)) return { ids, activeId };
  if (toggle) {
    if (!ids.includes(id)) return { ids: [...ids, id], activeId: id };
    const remaining = ids.filter(value => value !== id);
    return { ids: remaining, activeId: activeId === id ? remaining.at(-1) ?? null : activeId };
  }
  if (preserve) return { ids: ids.includes(id) ? ids : [...ids, id], activeId: id };
  return { ids: [id], activeId: id };
}

export function createHoverIntent({
  focus, restore, delay = 100, setTimer = setTimeout, clearTimer = clearTimeout,
  initialId = null,
}) {
  let owner = initialId, detail = null, point = null, timer = null;
  let version = 0, destroyed = false;
  const cancelExit = () => {
    version += 1;
    if (timer != null) clearTimer(timer);
    timer = null;
  };
  const closeDetail = () => {
    const previous = detail;
    detail = null;
    previous?.leave?.();
  };
  const restoreOwner = () => {
    const hadOwner = owner != null;
    owner = null;
    closeDetail();
    if (hadOwner) restore();
  };
  return {
    move(event, target) {
      if (destroyed || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
      const moved = !point || point.x !== event.clientX || point.y !== event.clientY;
      point = { x: event.clientX, y: event.clientY };
      if (!moved || event.buttons || event.pointerType === "touch") return;
      if (target?.keepCurrent) {
        cancelExit();
        closeDetail();
        return;
      }
      if (target?.id == null) {
        closeDetail();
        if (owner != null && timer == null) {
          const token = ++version;
          timer = setTimer(() => {
            if (destroyed || token !== version) return;
            timer = null;
            restoreOwner();
          }, delay);
        }
        return;
      }
      cancelExit();
      const nextDetail = target.detail || null;
      const changedOwner = owner !== target.id;
      if (changedOwner || detail !== nextDetail) closeDetail();
      if (changedOwner) {
        owner = target.id;
        focus(owner, { reorder: target.reorder !== false });
      }
      if (detail !== nextDetail) {
        detail = nextDetail;
        detail?.enter?.(event);
      } else detail?.move?.(event);
    },
    exit() {
      if (destroyed) return;
      cancelExit();
      point = null;
      restoreOwner();
    },
    destroy() {
      destroyed = true;
      cancelExit();
      closeDetail();
      owner = null;
      point = null;
    },
  };
}

export function bindHoverIntent(surface, { resolveTarget, ...options }) {
  const hover = createHoverIntent(options);
  const move = event => hover.move(event, resolveTarget(event.target));
  const exit = () => hover.exit();
  const viewport = surface.ownerDocument.defaultView;
  surface.addEventListener("pointermove", move);
  surface.addEventListener("pointerleave", exit);
  surface.addEventListener("pointercancel", exit);
  viewport.addEventListener("blur", exit);
  return () => {
    surface.removeEventListener("pointermove", move);
    surface.removeEventListener("pointerleave", exit);
    surface.removeEventListener("pointercancel", exit);
    viewport.removeEventListener("blur", exit);
    hover.destroy();
  };
}

// ---------------------------------------------------------------------------
// 2. 比例尺、模型预处理、浮层抽屉与标签/事件编码工具
// ---------------------------------------------------------------------------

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
  const count = quota === "" || quota == null ? t("evolution.detail.noQuota") : t("evolution.detail.quotaCount", { count: quota });
  return type ? t("evolution.detail.quotaCategory", { count, type: label(type) }) : count;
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

/**
 * 构建支持线性等距或按事件/标签密度自适应局部拉伸的双向时间比例尺（`x` 与 `invert`）。
 * @param {object} data 沿革数据集
 * @param {number} [width] 画布总宽
 * @param {number} [right] 右侧留白
 * @param {Array<object>} [constraints=[]] 最小标签像素宽度约束列表
 * @param {{ linear?: boolean, range?: [number, number], left?: number }} [options={}] 线性开关与范围参数
 * @returns {object} 包含 `x`、`invert`、`width` 的比例尺对象
 */
export function buildTimeScale(data, width = WIDTH, right = RIGHT, constraints = [], { linear = false, range = [runtime.START, runtime.END], left = LEFT } = {}) {
  const START = runtime.START;
  const END = runtime.END;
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
  const positionIn = (year, fraction) => {
    const knots = knotsByYear.get(year) || [[0, 0], [1, 1]];
    for (let index = 1; index < knots.length; index += 1) {
      const [f0, p0] = knots[index - 1];
      const [f1, p1] = knots[index];
      if (fraction <= f1 + EPS) return p0 + (p1 - p0) * ((fraction - f0) / Math.max(f1 - f0, EPS));
    }
    return 1;
  };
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

/**
 * 将原始沿革 JSON 预处理为带机构查找表、编制分组、关系适配诊断与过滤后连接边的基础视图模型。
 * @param {object} data 原始或校订后的机构沿革数据
 * @returns {object} 预处理后的沿革基础模型
 */
export function prepareBase(data) {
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

export const orgAt = (orgs, moment) => {
  for (const org of orgs) {
    const interval = org.intervals.find((span) => span.start <= moment + EPS && moment < span.end - EPS);
    if (interval) return { org, interval };
  }
  return null;
};

export function exitText(exit) {
  if (!exit || exit.kind === "撤" || exit.kind === "改名") return "";
  return exit.to.length ? `改隶${exit.to.map((item) => item.title).join("、")}` : "去向未载";
}

const tooltip = () => document.getElementById("tooltip");
const drawer = () => document.getElementById("drawer");

export function parentsText(model, ids) {
  return ids.length ? ids.map((id) => model.orgById.get(id)?.title || t("evolution.detail.externalInstitution")).join("、") : t("evolution.detail.noParent");
}

export function bandHtml(model, { org, interval }, moment) {
  const inside = Math.min(Math.max(moment, interval.start), interval.end - EPS);
  const staff = (model.staffByOrg.get(org.id) || [])
    .map((item) => ({ item, span: item.intervals.find((span) => span.start <= inside + EPS && inside < span.end - EPS) }))
    .filter(({ span }) => span);
  const exit = interval.exit
    ? interval.exit.kind === "撤" ? "撤销" : interval.exit.kind === "改名" ? `改名为${interval.exit.to.map((to) => to.title).join("、")}` : `移出${runtime.config.rootLabel}系统，${exitText(interval.exit)}`
    : "";
  const children = model.orgs.filter((other) => other.intervals.some((span) => span.parents.includes(org.id) && span.start <= inside + EPS && inside < span.end - EPS));
  const events = org.events.filter((event) => event.moment >= interval.start - EPS && event.moment <= interval.end + EPS).slice(0, 5);
  return `<h3>${escapeHtml(org.title)}</h3>
    <div class="muted">${escapeHtml(interval.startLabel)}（${Math.floor(interval.start)}）— ${escapeHtml(interval.endLabel || "")}${interval.end < runtime.END ? `（${Math.floor(interval.end)}）` : ""}</div>
    <div>${t("evolution.detail.parent")}${escapeHtml(parentsText(model, interval.parents))}${interval.parents.length > 1 ? t("evolution.detail.multipleParents") : ""}${interval.note ? `<span class="muted">（${escapeHtml(interval.note)}）</span>` : ""}</div>
    ${children.length ? `<div>${t("evolution.detail.childrenAt", { year: Math.floor(inside) })}${escapeHtml(children.map((child) => child.title).join("、"))}</div>` : ""}
    ${exit ? `<div>${t("evolution.detail.end")}${escapeHtml(exit)}</div>` : ""}
    <div>${t("evolution.detail.staffAt", { year: Math.floor(inside) })}${staff.length ? "" : t("evolution.detail.unrecorded")}</div>
    ${staff.length ? `<ul>${staff.slice(0, 8).map(({ item, span }) => `<li>${escapeHtml(item.title)} · ${escapeHtml(quotaText(span.quota, span.type))}</li>`).join("")}${staff.length > 8 ? `<li>${t("evolution.detail.total", { count: staff.length })}</li>` : ""}</ul>` : ""}
    ${events.length ? `<div style="margin-top:4px">${t("evolution.detail.evidence")}</div><ul>${events.map((event) => `<li>${escapeHtml(event.time)}：${escapeHtml(event.event)}</li>`).join("")}</ul>` : ""}
    <div class="hint">${t("evolution.detail.open")}</div>`;
}

export function stripHtml(segment) {
  const parts = segment.parts.map((part) => `<li>${escapeHtml(part.officialTitle)}（${escapeHtml(part.orgTitle)}）：${escapeHtml(part.startLabel)}—${escapeHtml(part.endLabel || "")} · ${escapeHtml(quotaText(part.quota, part.type))}</li>`);
  return `<h3>${escapeHtml(segment.name)}</h3><div class="muted">${escapeHtml(segment.strip)}</div><ul>${parts.join("")}</ul>`;
}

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

export function hideTooltip() { tooltip().hidden = true; }

export function openDrawer(model, org, { notify = true } = {}) {
  hideTooltip();
  // Embedded charts use the host detail panels. Keep the selection event, but
  // do not construct and parse a second, invisible copy during the animation.
  if (document.body.classList.contains("is-embedded")) {
    if (notify) document.dispatchEvent(new CustomEvent("evolution:select", { detail: { id: org.id } }));
    return;
  }
  const intervals = (org.affiliationSegments || org.intervals).map((interval) => `<li>${escapeHtml(interval.startLabel)}—${escapeHtml(interval.endLabel || "")}：隶${escapeHtml(parentsText(model, interval.parents))}${interval.note ? `（${escapeHtml(interval.note)}）` : ""}${interval.exit ? `；${interval.exit.kind === "撤" ? "撤" : interval.exit.kind === "改名" ? `改名为${escapeHtml(interval.exit.to.map((to) => to.title).join("、"))}` : escapeHtml(exitText(interval.exit))}` : ""}</li>`).join("");
  const posts = (model.staffByOrg.get(org.id) || []).slice().sort((a, b) => a.intervals[0].start - b.intervals[0].start);
  const staff = posts.map((item) => item.intervals.map((interval, index) => `<tr data-relation-id="${(interval.evidenceRelationIds || [])[0] ?? ""}">${index === 0 ? `<td rowspan="${item.intervals.length}">${escapeHtml(item.title)}</td>` : ""}<td>${escapeHtml(interval.startLabel)}—${escapeHtml(interval.endLabel || "")}</td><td class="${interval.quota === "" || interval.quota == null ? "muted" : ""}">${interval.quota === "" || interval.quota == null ? "未载" : `${interval.quota}员`}${interval.type ? `（${escapeHtml(interval.type)}）` : ""}</td></tr>`).join("")).join("");
  const eventHtml = (event) => `<div class="event" data-timepoint-id="${event.id ?? ""}"><b>${escapeHtml(event.time)}</b>：${escapeHtml(event.event)}${event.quotes.map((quote) => `<blockquote>“${escapeHtml(quote.quotation.length > 160 ? `${quote.quotation.slice(0, 160)}……` : quote.quotation)}”${quote.citation ? `<br>——${escapeHtml(quote.citation)}` : ""}</blockquote>`).join("")}</div>`;
  const events = org.events.map(eventHtml).join("");
  const undatedEvents = (org.undatedEvents || []).map(eventHtml).join("");
  const relationHtml = (model.allLinks || model.links || []).filter(link => String(link.source) === String(org.id) || String(link.target) === String(org.id)).map(link => {
    const key = link.evidenceKey || `R${link.id}`;
    const evidence = model.relationEvidence?.[key] || link;
    const diagnostic = model.relationDisplayDiagnostics?.find(item => item.evidenceKey === key);
    const quotes = evidence.citations || link.quotes || [];
    const text = evidence.quotation || link.quotation || "";
    return `<details class="entry" data-relation-id="${link.id ?? ""}"><summary>${escapeHtml(link.sourceTitle || "")} → ${escapeHtml(link.targetTitle || "")}</summary>
      <p>${escapeHtml(diagnostic?.time || link.time || t("evolution.detail.unclearDate"))}</p>
      ${diagnostic && diagnostic.status !== "renderable" ? `<p class="muted">${t("evolution.detail.unplotted")}${escapeHtml(diagnostic.reason)}</p>` : ""}
      ${text ? `<blockquote>${escapeHtml(text)}</blockquote>` : ""}
      ${quotes.map(quote => `<blockquote>${escapeHtml(quote.quotation || "")}${quote.citation ? `<br>——${escapeHtml(quote.citation)}` : ""}</blockquote>`).join("")}</details>`;
  }).join("");
  const FIELD_ORDER = ["职源", "职源与沿革", "职掌", "职能", "编制", "品位", "官品", "品阶", "序位", "位遇", "简称", "简称与别名", "别名", "别称", "省称", "省称与别名"];
  const entryHtml = (entry) => {
    const keys = [...FIELD_ORDER.filter((key) => entry.fields[key]), ...Object.keys(entry.fields).filter((key) => !FIELD_ORDER.includes(key))];
    const fields = keys.map((key) => `<dt>${escapeHtml(label(key))}</dt><dd>${escapeHtml(entry.fields[key])}</dd>`).join("");
    return `${entry.text ? `<p>${escapeHtml(entry.text)}</p>` : ""}${fields ? `<dl>${fields}</dl>` : ""}`;
  };
  const cite = (entry) => `《宋代官制辞典》第${escapeHtml(entry.page)}页“${escapeHtml(entry.title)}”条`;
  const entries = model.entries?.[org.title] || [];
  const dictionary = [
    ...entries.filter((entry) => entry.own).map((entry) => `<div class="entry"><div class="entry-head">${cite(entry)}</div>${entryHtml(entry)}</div>`),
    ...entries.filter((entry) => !entry.own).map((entry) => `<details class="entry"><summary>${t("evolution.detail.relatedEntry")}${cite(entry)}</summary>${entryHtml(entry)}</details>`),
  ].join("");
  const side = document.getElementById("side-detail");
  if (side) {
    side.innerHTML = `<h3>${escapeHtml(org.title)}</h3>
      <h4>${t("evolution.detail.dict")}</h4>${dictionary || `<div class="muted">${t("evolution.detail.noDictionary")}</div>`}
      <h4>${t("evolution.detail.lifespan")}</h4>${org.undated ? `<div class="muted">${t("evolution.detail.affiliationUncertain")}</div>` : ""}<ul>${intervals}</ul>
      <h4>${t("evolution.detail.staff")}</h4>${staff ? `<table class="staff-table"><thead><tr><th>${t("evolution.detail.position")}</th><th>${t("evolution.detail.interval")}</th><th>${t("evolution.detail.quota")}</th></tr></thead><tbody>${staff}</tbody></table>` : `<div class="muted">${t("evolution.detail.unrecorded")}</div>`}`;
    document.getElementById("side-timeline").innerHTML = `${events || `<div class="muted">${t("evolution.detail.noDate")}</div>`}${relationHtml ? `<h4>${t("evolution.detail.relationEvidence")}</h4>${relationHtml}` : ""}${undatedEvents ? `<h4>${t("evolution.detail.undatedRecord")}</h4>${undatedEvents}` : ""}`;
    for (const id of ["side-detail", "side-timeline"]) document.getElementById(id).scrollTop = 0;
    if (notify) document.dispatchEvent(new CustomEvent("evolution:select", { detail: { id: org.id } }));
    return;
  }
  document.getElementById("drawer-body").innerHTML = `<h3>${escapeHtml(org.title)}</h3>
    <h4>${t("evolution.detail.dict")}</h4>${dictionary || `<div class="muted">${t("evolution.detail.noDictionary")}</div>`}
    <h4>${t("evolution.detail.lifespan")}</h4>${org.undated ? `<div class="muted">${t("evolution.detail.affiliationUncertain")}</div>` : ""}<ul>${intervals}</ul>
    <h4>${t("evolution.detail.staff")}</h4>${staff ? `<table class="staff-table"><thead><tr><th>${t("evolution.detail.position")}</th><th>${t("evolution.detail.interval")}</th><th>${t("evolution.detail.quota")}</th></tr></thead><tbody>${staff}</tbody></table>` : `<div class="muted">${t("evolution.detail.unrecorded")}</div>`}
    ${relationHtml ? `<h4>${t("evolution.detail.relationEvidence")}</h4>${relationHtml}` : ""}<h4>${t("evolution.detail.recordsEvidence")}</h4>${events || `<div class="muted">${t("evolution.detail.empty")}</div>`}${undatedEvents ? `<h4>${t("evolution.detail.undatedRecord")}</h4>${undatedEvents}` : ""}`;
  drawer().hidden = false;
}

export function bindPageControls() {
  document.getElementById("drawer-close").addEventListener("click", () => { drawer().hidden = true; });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") drawer().hidden = true; });
  document.getElementById("fit-width").addEventListener("change", (event) => {
    document.getElementById("chart-scroll").classList.toggle("fit-width", event.target.checked);
  });
}

export const tellParent = (id) => {
  if (runtime.EMBED) window.parent.postMessage({ type: "evolution:selected", id: id ?? null }, "*");
};

export const periodColor = (phase) => runtime.PERIOD_COLORS[runtime.PERIOD_OF_PHASE[phase.name]]
  || { inst: COLOR.institution, trunk: COLOR.trunk };

export function levelOf(model, org, memo = new Map(), seen = new Set()) {
  if (memo.has(org.id)) return memo.get(org.id);
  let level;
  if (runtime.TRUNK_TITLES.has(org.title)) level = 1;
  else if (runtime.LANE_TITLES.has(org.title)) level = 2;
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

export const fontOfLevel = (level) => (level <= 1 ? FONT.level1 : level === 2 ? FONT.level2 : FONT.level3);

export const fontOfItem = (item) => {
  const base = fontOfLevel(item.level);
  if (!runtime.FOCUS_IDS) return base;
  if (runtime.FOCUS_IDS.has(item.org.id)) return base * runtime.FOCUS_ZOOM;
  return runtime.CTX_ROW + runtime.ALL_ROW_EXTRA < 14 ? base * CTX_FONT_SCALE : base;
};

export const labelCap = () => (!runtime.FOCUS_IDS ? 14 : 10);
export const focusFont = () => Math.max(LABEL_MIN, Math.min(FOCUS_FONT_MAX, Math.floor(ROW * runtime.FOCUS_ZOOM * 0.85)));
export const isFocusOrg = (id) => Boolean(runtime.FOCUS_IDS?.has(id));

export function splitTwo(title) {
  const chars = [...title];
  const mark = chars.indexOf("、");
  if (mark > 0 && mark < chars.length - 1) return [chars.slice(0, mark + 1).join(""), chars.slice(mark + 1).join("")];
  const half = Math.ceil(chars.length / 2);
  return [chars.slice(0, half).join(""), chars.slice(half).join("")];
}

export function fitLabel(title, room, height, cap) {
  if (!(room > 0) || !(height > 0)) return null;
  const one = Math.min(cap, room / textWidth(title, 1), height * 1.05);
  const parts = splitTwo(title);
  const two = [...title].length > 2 ? Math.min(cap, room / Math.max(...parts.map((part) => textWidth(part, 1))), height / 2.15) : 0;
  if (one >= LABEL_MIN && one >= two * 0.8) return { size: one, lines: [title] };
  if (two >= LABEL_MIN) return { size: two, lines: parts };
  return null;
}

export function fixedLabel(title, room, height, size) {
  if (!(room > 0) || !(height > 0)) return null;
  if (textWidth(title, size) <= room && height >= size * 0.9) return { size, lines: [title] };
  const parts = splitTwo(title);
  if ([...title].length > 2 && Math.max(...parts.map((part) => textWidth(part, size))) <= room && height >= size * 2.1) return { size, lines: parts };
  return null;
}

export const fitItemLabel = (item, title, room, height) => (isFocusOrg(item.org.id)
  ? fixedLabel(title, room, height, focusFont()) : fitLabel(title, room, height, labelCap(item)));

export function appendLabel(layer, { x, cy, fit, cls = "band-label", anchor = null, family = LEVEL_FONT_FAMILY, fill = null }) {
  const text = layer.append("text").attr("class", cls).attr("x", x).attr("font-size", fit.size)
    .attr("text-anchor", anchor).style("font-family", family).style("fill", fill);
  const lh = fit.size * 1.1;
  fit.lines.forEach((line, index) => text.append("tspan").attr("x", x)
    .attr("y", cy + (index - (fit.lines.length - 1) / 2) * lh + fit.size * 0.36).text(line));
  return text;
}

export function labelConstraints(model) {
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
  for (const spec of runtime.BANDS) {
    for (const title of spec.lanes || []) {
      const org = model.orgByTitle.get(title);
      if (!org) continue;
      const size = spec.trunk ? FONT.level1 : FONT.level2;
      const spacing = (spec.trunk ? 6 : 2) * title.length;
      for (const { a, b } of chains(org)) constraints.push({ a, b, w: textWidth(title, size) + spacing + 18 });
    }
    for (const [title, , member] of spec.items || []) {
      const org = member || model.orgByTitle.get(title);
      if (!org) continue;
      const size = fontOfLevel(levelOf(model, org, memo));
      const text = isUndatedMember(org) ? `${title}${undatedSuffix(org)}` : title;
      for (const { a, b } of chains(org)) {
        const pad = b < runtime.config.endNear ? 36 : 10;
        constraints.push({ a, b, w: textWidth(text, size) + pad });
      }
    }
  }
  return constraints;
}

export const isUndatedMember = (org) => !hasLocatedRecord(org);
export const undatedSuffix = () => "";

export function ctxSummaryBox(band, summary) {
  const top = band.rowsTop + band.rowOff[summary.row0] + summary.after + 3;
  const nextRow = band.rowH.findIndex((h, row) => row > summary.row0 && h > 0);
  const limit = nextRow >= 0 ? band.rowsTop + band.rowOff[nextRow] - 2 : band.y + band.h - 1;
  const h = Math.max(summary.height - 6, limit - top);
  const lanes = Math.max(1, ...summary.labels.map((entry) => entry.lane + 1));
  return { top, h, laneH: (h - CTX_SUMMARY_HEAD - 2) / lanes };
}

export function foundingNote(org, interval) {
  if (interval.start <= runtime.START + EPS) return null;
  const events = org.events.filter((event) => Math.abs(event.moment - interval.start) < 0.05);
  const event = events.find((e) => ["establish", "split", "restore", "reorganize", "rename"].includes(e.type)) || events[0]
    || org.events.find((e) => (e.type === "establish" || /置/.test(e.event)) && Math.floor(e.moment) === Math.floor(interval.start + EPS));
  if (!event) return null;
  const clauses = event.event.split(/[，；]/).filter(Boolean);
  let clause = clauses.find((c) => /[置设分改]/.test(c)) || clauses[0] || "";
  if (clause.length > 10 && /置/.test(clause)) clause = /创置/.test(clause) ? "创置" : "始置";
  return { moment: interval.start, text: clause.length > 10 ? `${clause.slice(0, 9)}…` : clause, full: clause, event };
}

export function noteKind(note) {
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

export const noteEvidence = (note) => ({
  timepointIds: [note.event?.id, ...(note.timepointIds || [])].filter((id) => Number.isSafeInteger(id)),
  relationIds: [note.linkId, ...(note.relationIds || [])].filter((id) => Number.isSafeInteger(id)),
});

export const evidenceOf = (node) => ({
  timepointIds: (node.getAttribute("data-timepoint-ids") || "").split(",").filter(Boolean).map(Number),
  relationIds: (node.getAttribute("data-relation-ids") || "").split(",").filter(Boolean).map(Number),
});

export const matchesEvidence = (node, target) => {
  if (!target) return false;
  const own = evidenceOf(node);
  if (own.timepointIds.some((id) => target.timepointIds?.includes(id))) return true;
  const year = node.getAttribute("data-year");
  return own.relationIds.some((id) => target.relationIds?.includes(id)) && (target.year == null || year == null || Number(year) === Number(target.year));
};

export function applyLinkedMarks() {
  for (const node of document.querySelectorAll("#chart .event-note-mark, #chart .staff-mark, #chart .staff-change")) {
    node.classList.toggle("is-linked", matchesEvidence(node, runtime.LINKED_EVENT));
    node.classList.toggle("is-hover-linked", matchesEvidence(node, runtime.HOVER_LINKED_EVENT));
  }
}

export const postEventLink = (type, orgId, evidence, moment) => {
  if (runtime.EMBED) {
    window.parent.postMessage({
      type, entityId: orgId ?? null, ...evidence,
      year: Number.isFinite(moment) ? Math.floor(moment + EPS) : null,
    }, window.location.origin);
  }
};

export function bindEventLink(selection, orgId, evidence, moment) {
  if (!evidence.timepointIds.length && !evidence.relationIds.length) return selection;
  selection.attr("data-year", Number.isFinite(moment) ? Math.floor(moment + EPS) : null)
    .attr("data-timepoint-ids", evidence.timepointIds.join(",") || null)
    .attr("data-relation-ids", evidence.relationIds.join(",") || null)
    .classed("event-link", true).style("cursor", "pointer").style("pointer-events", "all")
    .on("click.event-link", (event) => {
      event.stopPropagation();
      runtime.LINKED_EVENT = { ...evidence, year: Number.isFinite(moment) ? Math.floor(moment + EPS) : null };
      if (orgId != null && runtime.sideState.selected !== orgId) runtime.actions.selectOrg(orgId, { preserve: true });
      applyLinkedMarks();
      postEventLink("evolution:event", orgId, evidence, moment);
      if (!runtime.EMBED) highlightSideTimeline(evidence);
    })
    .on("mouseenter.event-link", () => postEventLink("evolution:event-hover", orgId, evidence, moment))
    .on("mouseleave.event-link", () => postEventLink("evolution:event-hover", orgId, { timepointIds: [], relationIds: [] }, moment));
  if (matchesEvidence(selection.node(), runtime.LINKED_EVENT)) selection.classed("is-linked", true);
  return selection;
}

export function highlightSideTimeline(evidence) {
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

export function drawEventIcon(g, kind, cx, cy, r = 3.4) {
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

export function permanentlyAbolished(model, org) {
  const last = org.intervals.reduce((a, b) => (b.end > a.end ? b : a), org.intervals[0]);
  if (!last || last.end >= runtime.config.endNear || last.exit?.kind !== "撤") return false;
  if (!org.events.some((e) => e.type === "abolish" && Math.abs(e.moment - last.end) < 1.2)) return false;
  return !model.links.some((link) => link.source === org.id && link.target !== org.id && Math.abs(link.moment - last.end) < 1.2);
}

export function abolishNote(org, interval) {
  const event = org.events.find((e) => ENDING_TYPES.has(e.type) && Math.abs(e.moment - interval.end) < 0.05)
    || org.events.find((e) => ENDING_TYPES.has(e.type) && Math.abs(e.moment - interval.end) < 1.2);
  if (!event) return null;
  const clauses = event.event.split(/[，；（(]/).filter(Boolean);
  let clause = clauses.find((c) => /[罢废撤省并合]/.test(c)) || (event.type === "abolish" ? "罢" : "并入");
  if (clause.length > 10) clause = /并|合/.test(clause) ? "并入" : "罢";
  return { moment: interval.end, text: clause, end: true, event };
}

export const shortPost = (title) => (runtime.config.staffPrefix
  ? title.replace(new RegExp(`^${runtime.config.staffPrefix}(?=.{2,})`), "")
  : title);

export function staffNotes(model, org) {
  const active = (moment) => org.intervals.some((span) => span.start < moment && moment < span.end);
  const notes = [];
  for (const post of model.staffByOrg.get(org.id) || []) {
    if (runtime.CHIEF_TITLES.has(post.title) || /^权/.test(post.title)) continue;
    const name = shortPost(post.title);
    const count = (quota) => (quota === "" || quota == null ? "" : `${quota}员`);
    post.intervals.forEach((span, index) => {
      const prev = post.intervals[index - 1];
      const next = post.intervals[index + 1];
      if (prev && prev.quota !== "" && span.quota !== "" && prev.quota != null && span.quota != null && prev.quota !== span.quota) {
        notes.push({ moment: span.start, text: `${name}${span.quota > prev.quota ? "增" : "减"}为${span.quota}员`, staff: true, relationIds: span.evidenceRelationIds });
      } else if (span.start > runtime.START + EPS && active(span.start - 0.02) && !(prev && Math.abs(prev.end - span.start) < EPS)) {
        notes.push({ moment: span.start, text: `${prev ? "复置" : "置"}${name}${count(span.quota)}`, staff: true, relationIds: span.evidenceRelationIds });
      }
      if (span.end < runtime.config.endNear && active(span.end + 0.02) && !(next && Math.abs(next.start - span.end) < EPS)) {
        notes.push({ moment: span.end, text: `罢${name}`, staff: true, end: true, relationIds: span.evidenceRelationIds });
      }
    });
  }
  return notes;
}

export const songStartAttested = (org) => org.events.some((event) => event.moment <= runtime.START + EPS
  && runtime.config.startPattern.test(event.time || "") && !/未载/.test(event.time || ""));

export const lifespanTier = (org) => isUndatedMember(org) ? 2 : 0;

export const placementRank = (org) => lifespanTier(org) ? lifespanTier(org) + 1
  : songStartAttested(org) && org.intervals.some((span) => span.start <= runtime.START + EPS) ? 0 : 1;

export function trimUnattestedStarts(data) {
  for (const org of data.orgs) {
    if (org.existence?.length) continue;
    if (!org.intervals.length || org.intervals[0].start > runtime.START + EPS || songStartAttested(org)) continue;
    const founding = org.events.find((event) => event.moment > runtime.START + EPS && ["establish", "split"].includes(event.type));
    if (!founding) { if (org.events.length) org.unattestedStart = true; continue; }
    org.intervals = org.intervals.filter((span) => span.end > founding.moment + EPS);
    if (org.intervals[0] && org.intervals[0].start < founding.moment) Object.assign(org.intervals[0], { start: founding.moment, startLabel: founding.time });
  }
}
