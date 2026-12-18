/**
 * 机构沿革焦点谱系追踪、交互状态机与横向鱼眼时间轴扭曲调度模块（time_warp.js）
 * 合并原 focus_state.js 与 ribbon_warp.js，使用显式 ES 模块导入与 runtime 上下文
 */
import { t, label as localizeLabel } from "../text/dict.js";
import { createDisplayParentResolver } from "./relation_graph.js";
import {
  EPS, FONT, GOLD, LEVEL_FONT_FAMILY, NEST_PAD, ROOT_FRAME_PAD,
  bindHoverIntent, buildDirectFocus, buildTimeScale, createHoverIntent,
  d3, focusFont, hideTooltip, isDirectExpanded, isUndatedMember,
  labelConstraints, prepareBase, revealDirectExpansion, runtime,
  songStartAttested, svg, textWidth, toggleDirectExpansion,
  traceLineage, updateFocusSelection,
} from "./model.js";
import { buildDirectGroups, layout, staffHeightOf, staffRowsOf } from "./layout.js";
import { packRootStripRuns, renderBandsAndStaff, renderOverlaysAndHover } from "./renderer.js";
import {
  buildClusterActiveWarp, buildLayeredClusters, buildLayeredTimeMapping, extractRootGovernancePhases,
} from "./layered_clusters.js";
import {
  measureLayeredView, renderBreadcrumbBar, renderLayeredView,
} from "./layered_renderer.js";
import { buildInCanvasFocusRaw, prepareTrackView } from "./track_view/pipeline.js";
import { renderTrackView } from "./track_view/view.js";

export {
  NEST_PAD, bindHoverIntent, buildDirectFocus, createHoverIntent,
  isDirectExpanded, revealDirectExpansion, toggleDirectExpansion,
  traceLineage, updateFocusSelection,
};

export const LAYERED_MACRO_ENABLED = false;
const MIN_VIEW_SPAN = 3;
const WARP_FLOOR = 0.25;
const WARP_FLOOR_MIN = 0.1;
const PHASE_MIN = 48;
const WARP_MAX = 60;

/** 路径由进入各主体时保存的来路组成，当前展开的抽屉不属于其祖先。 */
function focusBreadcrumbs(history, subject, model, rootTitle, actions) {
  const trail = [];
  const add = (text, target, collapseDrawer = false) => trail.push({
    text,
    title: `返回「${text}」`,
    onClick: () => actions.exitSubFocus?.(target, collapseDrawer),
  });
  if (!history?.length || history[0].state.focusedSubEntityId != null) add(rootTitle, "root_overview");
  for (const [index, { state }] of (history || []).entries()) {
    const parent = model.orgById.get(state.focusedSubEntityId);
    add(parent?.title || rootTitle, index, state.expandedDrawerIds.size > 0);
    const drawer = model.orgById.get(state.expandedDrawerIds.values().next().value);
    if (drawer && drawer.id !== (history[index + 1]?.state.focusedSubEntityId ?? subject.id)) add(drawer.title, index);
  }
  return { targetTitle: subject.title, parentLabel: trail.at(-1).text, trail, onExitPrev: () => actions.exitSubFocus?.("prev") };
}

/**
 * 快照提取当前沿革子页面的展开/收起集合、多选聚焦、时间范围与编制开关状态。
 * @returns {object} 可持久化的沿革视图状态对象
 */
function currentDirectViewState() {
  const { directState, sideState, layeredState } = runtime;
  const state = {
    expanded: [...directState.expanded].sort((a, b) => a - b),
    collapsed: [...directState.collapsed].sort((a, b) => a - b),
    showUndated: directState.showUndated,
    showSubordinates: Boolean(sideState.showSubordinates),
    focusedSubEntityId: sideState.focusedSubEntityId ?? null,
    focusedSubShowSubs: Boolean(sideState.focusedSubShowSubs),
    focusMode: sideState.focusMode || "overview",
    expandedDrawerIds: [...(sideState.expandedDrawerIds || [])].sort((a, b) => a - b),
    drawerSubSeedId: sideState.drawerSubSeedId ?? null,
    detailChannel: sideState.detailChannel === "staff" || sideState.detailChannel === "both" ? sideState.detailChannel : "duty",
    staffOpen: Boolean(sideState.staffOpen),
    expandAll: sideState.expandAll,
    focusIds: [...sideState.focusIds],
    focusedId: sideState.selected,
  };
  if (sideState.expandedOverviewClusterKey) state.expandedOverviewClusterKey = sideState.expandedOverviewClusterKey;
  if (layeredState?.expandedClusterKey) state.expandedClusterKey = layeredState.expandedClusterKey;
  return state;
}

/**
 * 向宿主父窗口上报当前沿革视图交互状态（聚焦/展开变更立即同步，其余轻量防抖）。
 * @param {boolean} [initial=false] 是否为首屏初始化上报
 */
function notifyDirectViewState(initial = false) {
  clearTimeout(runtime.viewStateNotifyTimer);
  runtime.viewStateNotifyTimer = 0;
  if (!runtime.EMBED || !runtime.lastModel) return;
  const rootId = runtime.lastModel.orgByTitle.get(runtime.config.root[0])?.id;
  if (!Number.isSafeInteger(rootId)) return;
  // Updating the host focus set rebuilds details and starts detail hydration.
  // Let the chart transition finish first; rapid clicks publish only the latest
  // full focus set. Read state at delivery time, never replay a stale selection.
  const wait = initial ? 0 : runtime.flipUntil - performance.now();
  if (wait > 0) {
    runtime.viewStateNotifyTimer = setTimeout(() => notifyDirectViewState(initial), wait);
    return;
  }
  const state = currentDirectViewState();
  const signature = JSON.stringify(state);
  if (!initial && signature === runtime.lastViewStateSignature) return;
  runtime.lastViewStateSignature = signature;
  window.parent.postMessage({ type: "evolution:view-state", rootId, state, initial }, window.location.origin);
}

/**
 * 接收并应用宿主父窗口通过 `postMessage` 下发的沿革视图恢复状态与外部聚焦指令。
 * @param {MessageEvent} event 窗口消息事件
 */
function restoreDirectViewState(event) {
  const { directState, sideState } = runtime;
  if (!runtime.EMBED || event.source !== window.parent || event.origin !== window.location.origin
    || event.data?.type !== "evolution:restore-view-state"
    || Number(event.data.rootId) !== runtime.lastModel?.orgByTitle.get(runtime.config.root[0])?.id) return;
  const state = event.data.state;
  if (!state || typeof state !== "object") return;
  clearTimeout(runtime.viewStateNotifyTimer);
  runtime.viewStateNotifyTimer = 0;
  const ids = values => new Set((Array.isArray(values) ? values : [])
    .filter(id => Number.isSafeInteger(id) && runtime.lastModel.orgById.has(id)));
  directState.collapsed = ids(state.collapsed);
  directState.expanded = ids(state.expanded);
  for (const id of directState.collapsed) directState.expanded.delete(id);
  directState.showUndated = state.showUndated === true;
  if (Object.prototype.hasOwnProperty.call(state, "showSubordinates")) {
    sideState.showSubordinates = state.showSubordinates === true;
  }
  const previousSubject = sideState.focusedSubEntityId;
  sideState.focusedSubEntityId = Number.isSafeInteger(state.focusedSubEntityId) && runtime.lastModel.orgById.has(state.focusedSubEntityId)
    ? state.focusedSubEntityId
    : null;
  if (previousSubject !== sideState.focusedSubEntityId) sideState.focusHistory = [];
  sideState.focusedSubShowSubs = sideState.focusedSubEntityId != null && state.focusedSubShowSubs === true;
  sideState.expandedDrawerIds = ids(state.expandedDrawerIds);
  sideState.focusMode = ["overview", "drawer", "peer", "self"].includes(state.focusMode)
    ? state.focusMode : "overview";
  if (sideState.focusMode === "drawer" && !sideState.expandedDrawerIds.size) sideState.focusMode = "overview";
  sideState.drawerSubSeedId = sideState.focusMode === "drawer"
    && Number.isSafeInteger(state.drawerSubSeedId) && runtime.lastModel.orgById.has(state.drawerSubSeedId)
    ? state.drawerSubSeedId : null;
  sideState.focusClusterSeedId = null;
  sideState.expandedOverviewClusterKey = typeof state.expandedOverviewClusterKey === "string" && state.expandedOverviewClusterKey
    ? state.expandedOverviewClusterKey
    : null;
  if (["duty", "staff", "both"].includes(state.detailChannel)) {
    sideState.detailChannel = state.detailChannel;
    sideState.autoSelfFromChannel = false;
  }
  if (Object.prototype.hasOwnProperty.call(state, "staffOpen")) {
    sideState.staffOpen = state.staffOpen === true;
  }
  document.getElementById("side-staff")?.classList.toggle(
    "is-on",
    sideState.detailChannel === "staff" || sideState.detailChannel === "both" || sideState.staffOpen,
  );
  runtime.actions.renderLegend?.();
  sideState.expandAll = state.expandAll === true;
  if (Array.isArray(state.focusIds)) {
    sideState.focusIds = ids(state.focusIds);
    sideState.selected = sideState.focusIds.has(state.focusedId) ? state.focusedId : [...sideState.focusIds].at(-1) ?? null;
  }
  if (runtime.layeredState) {
    runtime.layeredState.expandedClusterKey = typeof state.expandedClusterKey === "string" && state.expandedClusterKey
      ? state.expandedClusterKey
      : null;
  }
  runtime.lastViewStateSignature = JSON.stringify(currentDirectViewState());
  const button = document.getElementById("side-expand");
  if (button) {
    button.classList.toggle("is-on", sideState.expandAll);
    button.textContent = sideState.expandAll ? t("evolution.control.collapse") : t("evolution.control.expand");
  }
  runtime.animateNext = true;
  if (runtime.lastData) runtime.actions.draw(runtime.lastData);
}

/**
 * 为当前聚焦机构集合构建保证各段存续色带均能清晰排下完整标题的局部非线性时间拉伸映射。
 * @param {object} model 沿革基础模型
 * @param {Iterable<number>} ids 聚焦机构 ID 集合
 * @param {[number, number]} range 起止年份范围
 * @param {number} available 可用总像素宽度
 * @returns {object|null} 非线性时间变形表
 */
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
  // 每一格（分格画的各段）至少能用最小字号写下名字
  for (const id of ids) {
    const org = model.orgById.get(id);
    if (!org) continue;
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
  // 各分期（如总计司、复置三司使，都只一年上下）至少留出 PHASE_MIN 宽（表头竖写一列加些余地），不被挤成一条缝
  const phaseNeeds = runtime.PHASES.flatMap((phase) => {
    const a = Math.max(r0, phase.from), b = Math.min(r1, phase.to);
    return b - a > 1e-6 ? [{ a, b, density: Math.min(d0 * WARP_MAX * 4, PHASE_MIN / (b - a)) }] : [];
  });
  return distribute([...needs, ...phaseNeeds], range, available, d0).warp;
}

/**
 * 将最小像素密度需求分配至各时间切片并归一化为单调递增的 `[0, 1]` 累积比例数组。
 * @param {Array<{ a: number, b: number, density: number }>} needs 区间最小像素密度需求列表
 * @param {[number, number]} range 总起止年份
 * @param {number} available 可用总像素宽度
 * @param {number} d0 均匀线性基准密度
 * @returns {{ warp: { years: number[], fr: number[] }|null, fits: boolean }} 分段线性变形描述
 */
function distribute(needs, [r0, r1], available, d0) {
  if (!needs.some((n) => n.density > d0 + 1e-9)) return { warp: null, fits: true };
  const cuts = [...new Set([r0, r1, ...needs.flatMap((n) => [n.a, n.b])].map((t) => +t.toFixed(6)))].sort((p, q) => p - q);
  const pieces = cuts.slice(0, -1).map((t, i) => ({ a: t, b: cuts[i + 1], need: 0 }));
  for (const piece of pieces) {
    for (const n of needs) if (n.a <= piece.a + 1e-5 && n.b >= piece.b - 1e-5) piece.need = Math.max(piece.need, n.density);
  }
  const len = (piece) => piece.b - piece.a;
  const widthAt = (level) => d3.sum(pieces, (p) => Math.max(p.need, level) * len(p));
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

/**
 * 按分段线性变形表将浮点年份映射至 `[0, 1]` 归一化横向比例。
 * @param {{ years: number[], fr: number[] }} warp 变形映射表
 * @param {number} m 浮点时刻
 * @returns {number} 归一化横向位置比例
 */
const warpAt = (warp, m) => {
  const { years, fr } = warp;
  if (m <= years[0]) return fr[0] + (m - years[0]) * (fr[1] - fr[0]) / (years[1] - years[0]);
  for (let i = 1; i < years.length; i += 1) if (m <= years[i]) return fr[i - 1] + (m - years[i - 1]) * (fr[i] - fr[i - 1]) / (years[i] - years[i - 1]);
  const n = years.length - 1;
  return fr[n] + (m - years[n]) * (fr[n] - fr[n - 1]) / (years[n] - years[n - 1]);
};

/**
 * 按分段线性变形表将 `[0, 1]` 横向比例反解回对应的浮点年份。
 * @param {{ years: number[], fr: number[] }} warp 变形映射表
 * @param {number} f 归一化横向比例
 * @returns {number} 反解出的浮点时刻
 */
const warpInvert = (warp, f) => {
  const { years, fr } = warp;
  for (let i = 1; i < fr.length; i += 1) if (f <= fr[i]) return years[i - 1] + (f - fr[i - 1]) * (years[i] - years[i - 1]) / ((fr[i] - fr[i - 1]) || 1);
  return years.at(-1);
};

/**
 * 核心单遍沿革图测量或完整 SVG 绘制函数（支持 `measureOnly` 纯几何试算模式以复用预构建模型索引）。
 * @param {object} raw 沿革数据集
 * @param {number|null} [widthOverride=null] 覆盖画布宽度
 * @param {{ measureOnly?: boolean, preparedContext?: object|null, viewportHeight?: number }} [options={}] 纯测量标志、共享上下文与视口高度
 * @returns {object} 渲染几何摘要与交互查找上下文
 */
function render(raw, widthOverride = null, { measureOnly = false, preparedContext = null, viewportHeight = 0, deferFlip = false } = {}) {
  const { START, END, config: CONFIG, PHASES, BANDS, TRUNK_TITLES, directState, sideState } = runtime;
  const model = preparedContext?.model || prepareBase(raw);
  let focusKeep = null;
  let shownStart = START;
  const undatedList = [];
  // 根机构及其有证据的后继（改名等）：不和下级一样排成行，统一画在图顶的根机构主带里
  let rootHistoryOrgs = [];
  // 所有成员保留在所属虚拟节点内，后设与时间未载者也不另拆分组。
  // 是否从根部连出仍由各机构的宋初存续证据决定。
  // 按层级视图的真实虚拟节点重新排布，构建直属与展开下级机构的存续条带。
  {
    if (!runtime.ORIGINAL_BANDS) runtime.ORIGINAL_BANDS = BANDS.map((spec) => ({ ...spec }));
    else BANDS.splice(0, BANDS.length, ...runtime.ORIGINAL_BANDS.map((spec) => ({ ...spec })));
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
    runtime.lastModel = model;
    runtime.directParentOf = parentOf;
    const deptOf = (org) => {
      const seen = new Set();
      for (let node = parentOf(org); node && !seen.has(node.id); node = parentOf(node)) {
        seen.add(node.id);
        if (TRUNK_TITLES.has(node.title)) return null;
        if (primaryTitles.has(node.title)) return node.title;
      }
      return null;
    };
    const fixedTitles = new Set(primarySpecs.flatMap((spec) => (spec.items || []).map(([title]) => title)));
    const allOthers = raw.orgs.map((org) => model.orgById.get(org.id)).filter((org) => org && !primaryTitles.has(org.title) && !rootBandIds.has(String(org.id)));
    // 收展：三部下属看该部是否展开；其余下级看直接上级是否展开（且上级本身画出）；
    // 网址 ?expand=户部,盐铁 打开时先展开这些机构（便于截图核对），只在首次绘制时用
    if (!directState.urlExpandDone) {
      directState.urlExpandDone = true;
      for (const title of (new URLSearchParams(globalThis.location?.search || "").get("expand") || "").split(/[,，]/).filter(Boolean)) {
        const org = model.orgByTitle.get(title.trim());
        if (org) directState.expanded.add(org.id);
      }
    }
    const reachMemo = new Map();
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
    const foldable = isUndatedMember;
    const isVisible = (org, seen = new Set()) => reachable(org, seen) && (!foldable(org) || directState.showUndated);
    const visibleAll = allOthers.filter((org) => isVisible(org));
    const visibleIds = new Set([...visibleAll.map((org) => org.id),
      ...primarySpecs.flatMap((spec) => spec.lanes || []).map((title) => model.orgByTitle.get(title)?.id).filter((id) => id != null)]);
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
    if (!focusKeep && rootIds.has(sideState.selected)) focusKeep = new Set([sideState.selected]);
    const internal = (org) => { const parent = parentOf(org); return Boolean(parent && !TRUNK_TITLES.has(parent.title)); };
    const shownNow = (org) => (focusKeep ? focusKeep.has(org.id) || (isVisible(org) && !internal(org)) : isVisible(org));
    const others = focusKeep ? allOthers.filter(shownNow) : visibleAll;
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
        ...(spec.trunk ? [] : (spec.items || []).filter(([title]) => { const org = model.orgByTitle.get(title); return org && deptOf(org) === spec.key && shownNow(org); })),
        ...(spec.trunk ? [] : others.filter((org) => !fixedTitles.has(org.title) && deptOf(org) === spec.key).map((org) => [org.title])),
      ],
    }));
    const inPrimary = new Set(primary.flatMap((spec) => spec.items.map(([title]) => title)));
    const orgs = others.filter((org) => !inPrimary.has(org.title));
    const primaryRootOrg = CONFIG.root.map((title) => model.orgByTitle.get(title)).find(Boolean)
      || model.orgs.find((org) => org.scopeRole === "root")
      || null;
    const virtualGroups = buildDirectGroups(orgs, primaryRootOrg?.id ?? null, {
      isInitial: (org) => songStartAttested(org) && org.intervals.some((span) => span.start <= START + EPS),
      isUndated: isUndatedMember,
      parentOf,
      single: "直属机构",
    });
    BANDS.splice(0, BANDS.length, ...primary, ...virtualGroups);
    const collectedUndated = new Set();
    for (const spec of BANDS) {
      spec.items = (spec.items || []).filter(entry => {
        const org = entry[2] || model.orgByTitle.get(entry[0]);
        if (!org || !isUndatedMember(org)) return true;
        if (!collectedUndated.has(org.id)) { undatedList.push(org); collectedUndated.add(org.id); }
        return false;
      });
    }

    const drawnOrgs = [...rootHistoryOrgs, ...primarySpecs.flatMap((spec) => spec.lanes || []).map((title) => model.orgByTitle.get(title)), ...others];
    const drawnStarts = drawnOrgs.filter(Boolean).flatMap((org) => org.intervals).filter((span) => span.end > span.start + EPS).map((span) => span.start);
    shownStart = drawnStarts.length ? Math.max(START, Math.floor(Math.min(...drawnStarts))) : START;
  }
  runtime.SHOWN_START = shownStart;
  const viewRange = runtime.viewRange;
  const shownRange = [Math.max(viewRange[0], shownStart), viewRange[1]];
  const viewWidth = widthOverride ?? (document.getElementById("chart-canvas-wrap")?.clientWidth
    || document.getElementById("chart-scroll").clientWidth || 1100);
  const zoomedStart = shownRange[0] > START + 1e-6;
  const plotLeft = runtime.EMBED_AXIS ? Math.min(viewWidth - 1, Math.max(0, runtime.EMBED_AXIS.left / runtime.EMBED_SCALE)) : zoomedStart ? 36 : 36 + ROOT_FRAME_PAD;
  const right = runtime.EMBED_AXIS ? Math.max(0, Math.min(viewWidth - plotLeft - 1, viewWidth - runtime.EMBED_AXIS.right / runtime.EMBED_SCALE)) : 24;
  const ROOT_X = runtime.EMBED_AXIS ? 2 : 36;
  const linearScale = buildTimeScale(model, viewWidth, right, labelConstraints(model), { linear: true, range: shownRange, left: plotLeft });
  const { width } = linearScale;
  let { x, invert } = linearScale;
  const available = width - plotLeft - right;
  const warp = focusKeep && viewRange[0] <= START + 1e-6 && viewRange[1] >= END - 1e-6
    ? buildFocusWarp(model, focusKeep, shownRange, available) : null;
  runtime.CURRENT_WARP = warp;
  if (warp) {
    x = (moment) => plotLeft + warpAt(warp, moment) * available;
    invert = (px) => Math.max(shownRange[0], Math.min(END, warpInvert(warp, (px - plotLeft) / available)));
  }
  const zoomed = shownRange[0] > START + 1e-6 || viewRange[1] < END - 1e-6;
  const viewLeft = zoomedStart ? plotLeft : -Infinity;
  const summaryRows = Number(directState.undatedHidden.length > 0 || directState.undatedShown) + Number(focusKeep != null);
  const footerGap = runtime.EMBED_AXIS ? (14 / Math.max(0.1, runtime.EMBED_SCALE)) : Math.max(38, 22 * summaryRows + 16);
  const HISTORY_H = runtime.EMBED_AXIS ? 0 : 156;
  // ── 三层聚合与分层展开判定（第 1 层宏观 / 第 2 层原地展开 / 第 3 层单机构详图）
  if (runtime.layeredState) {
    // 旧宏观布局按需构建。单体画布从自身的 focusContext 读取直属数。
    const useMacro = LAYERED_MACRO_ENABLED && !runtime.layeredState.forceDetail && !sideState.expandAll;
    const rootIdentityList = model.meta?.case?.rootIdentityIds?.length
      ? model.meta.case.rootIdentityIds
      : CONFIG.root.map((title) => model.orgByTitle.get(title)?.id).filter((id) => id != null);
    const clusterModel = useMacro ? (preparedContext?.clusterModel || buildLayeredClusters(model, {
      rootIds: rootIdentityList,
      parentOf: preparedContext?.parentOf || runtime.directParentOf,
      range: [START, END],
      rootTitle: CONFIG.rootLabel,
    })) : null;
    if (preparedContext) preparedContext.clusterModel = clusterModel;
    runtime.layeredState.clusterModel = clusterModel;
    if (clusterModel?.defaultLayer === "macro") {
      const rootOrgsForHeader = rootIdentityList.map((id) => model.orgById.get(id)).filter(Boolean);
      let expandedKey = runtime.layeredState.expandedClusterKey;
      if (expandedKey && clusterModel.trackByKey.get(expandedKey)?.kind !== "stacked_cluster") {
        expandedKey = null;
        runtime.layeredState.expandedClusterKey = null;
      }
      const activeLayer = expandedKey ? "expanded" : "macro";
      runtime.layeredState.activeLayer = activeLayer;
      runtime.layeredScrollOverflow = activeLayer === "expanded";
      const expandedCluster = expandedKey ? clusterModel.trackByKey.get(expandedKey) : null;
      const rootPhases = preparedContext?.rootPhases || extractRootGovernancePhases(model, rootOrgsForHeader, [START, END]);
      if (preparedContext) preparedContext.rootPhases = rootPhases;

      // 统一计算第 1/2 层时间跨度与非线性拉伸（为右侧独立外部去向套框和短改名阶段留出清晰空间）
      const mapping = buildLayeredTimeMapping({
        clusterModel,
        rootPhases,
        expandedCluster,
        baseRange: shownRange,
        available,
        distributeFn: distribute,
      });
      const layeredRange = mapping.displayRange;
      runtime.SHOWN_END = layeredRange[1];
      let layeredWarp = mapping.warp;
      if (!layeredWarp && expandedCluster && viewRange[0] <= START + 1e-6 && viewRange[1] >= END - 1e-6) {
        layeredWarp = buildClusterActiveWarp(expandedCluster, model, layeredRange, available, distribute);
      }
      runtime.CURRENT_WARP = layeredWarp;
      const [lr0, lr1] = layeredRange;
      const layeredX = layeredWarp
        ? (moment) => plotLeft + warpAt(layeredWarp, moment) * available
        : (moment) => plotLeft + ((moment - lr0) / Math.max(1e-6, lr1 - lr0)) * available;
      const layeredInvert = layeredWarp
        ? (px) => Math.max(lr0, Math.min(lr1, warpInvert(layeredWarp, (px - plotLeft) / available)))
        : (px) => Math.max(lr0, Math.min(lr1, lr0 + ((px - plotLeft) / Math.max(1e-6, available)) * (lr1 - lr0)));
      const layeredPlotRight = layeredX(lr1);

      // 同步未定年状态给宿主页脚按钮
      const allUndatedDirect = clusterModel.undatedDirect || [];
      directState.undatedHidden = directState.showUndated ? [] : allUndatedDirect;
      directState.undatedShown = Boolean(directState.showUndated && allUndatedDirect.length > 0);
      runtime.ROOT_BAND_IDS = new Set(rootOrgsForHeader.map((org) => org.id));
      runtime.FOCUS_IDS = null;
      runtime.FOCUS_ROW_COUNT = 0;
      runtime.FOCUS_NAT = 0;
      runtime.CTX_ROWS = [];

      const topTrim = runtime.EMBED ? 4 : 0;
      if (measureOnly) {
        const geo = measureLayeredView({
          model,
          clusterModel,
          expandedClusterKey: expandedKey,
          rootPhases,
          rootEnd: mapping.rootEnd,
          transitionEnd: mapping.transitionEnd,
          earlyTransitionWindows: mapping.earlyTransitionWindows,
          hasRightDestZone: mapping.hasRightDestZone,
          x: layeredX,
          plotLeft,
          plotRight: layeredPlotRight,
          width,
          footerGap,
          HISTORY_H,
          TOP_TRIM: topTrim,
          EMBED_AXIS: runtime.EMBED_AXIS,
          viewportHeight: 0,
          showUndated: directState.showUndated,
        });
        return { width, height: geo.height - topTrim, selected: false, usesBreadcrumb: true };
      }

      renderBreadcrumbBar({
        layer: activeLayer,
        rootId: rootIdentityList[0] ?? null,
        rootTitle: CONFIG.rootLabel,
        directCount: clusterModel.directCount,
        expandedCluster,
        breadcrumbTrail: runtime.layeredState.breadcrumbTrail,
        onSelectRootMacro: () => runtime.actions.collapseCluster(),
        onCollapseCluster: () => runtime.actions.collapseCluster(),
        onReturnCrumb: (index, clusterKey) => runtime.actions.returnToCrumb(index, clusterKey),
      });
      return renderLayeredView({
        svg,
        model,
        clusterModel,
        expandedClusterKey: expandedKey,
        rootPhases,
        rootEnd: mapping.rootEnd,
        transitionEnd: mapping.transitionEnd,
        earlyTransitionWindows: mapping.earlyTransitionWindows,
        hasRightDestZone: mapping.hasRightDestZone,
        x: layeredX,
        invert: layeredInvert,
        shownRange: layeredRange,
        plotLeft,
        plotRight: layeredPlotRight,
        width,
        footerGap,
        HISTORY_H,
        TOP_TRIM: topTrim,
        EMBED_AXIS: runtime.EMBED_AXIS,
        viewportHeight,
        showUndated: directState.showUndated,
        warp: layeredWarp,
        selectedIds: sideState.focusIds,
        activeSelectedId: sideState.selected,
        selectedExternalId: sideState.selectedExternalId ?? null,
        actions: runtime.actions,
      });
    }
    runtime.SHOWN_END = END;
    runtime.layeredState.activeLayer = "detail";
    runtime.layeredScrollOverflow = false;

    // ── 机构沿革单体详图：谱系轨道 → 统一布局 → 图元（track_view），全部机构统一由此渲染
    const singleRootOrgs = rootHistoryOrgs.length ? rootHistoryOrgs
      : CONFIG.root.map((title) => model.orgByTitle.get(title)).filter(Boolean);
    const singleRootIdSet = new Set(singleRootOrgs.map((org) => org.id));
    const singleUndated = model.orgs.filter((org) => !singleRootIdSet.has(org.id) && isUndatedMember(org));
    const fullView = viewRange[0] <= START + 1e-6 && viewRange[1] >= END - 1e-6;
    const caseStart = Number.isFinite(model.meta?.case?.start) ? Math.max(START, model.meta.case.start) : shownRange[0];
    const detailChannel = sideState.detailChannel === "staff" || sideState.detailChannel === "both" ? sideState.detailChannel : "duty";
    const modelXray = Boolean(sideState.modelXray);
    const topTrim = runtime.EMBED ? 4 : 0;
    const activeFocusMode = sideState.focusMode || "overview";
    const seedSet = activeFocusMode === "peer" && sideState.focusClusterSeedId != null
      ? new Set([sideState.focusClusterSeedId])
      : activeFocusMode === "self" && sideState.selected != null
        ? new Set([sideState.selected])
        : sideState.focusIds;
    const drawerSet = sideState.expandedDrawerIds instanceof Set ? sideState.expandedDrawerIds : new Set();
    const drawerSubSeeds = sideState.drawerSubSeedId != null ? new Set([sideState.drawerSubSeedId]) : new Set();
    const subFocusOrg = sideState.focusedSubEntityId != null ? model.orgById.get(sideState.focusedSubEntityId) : null;
    const isInCanvasSubFocus = Boolean(subFocusOrg && !singleRootIdSet.has(subFocusOrg.id));
    const effectiveRaw = isInCanvasSubFocus
      ? buildInCanvasFocusRaw(raw, subFocusOrg.id, subFocusOrg.title)
      : raw;
    const effectiveUndated = isInCanvasSubFocus
      ? singleUndated.filter(o => Number(o.id) !== Number(subFocusOrg.id))
      : singleUndated;
    const showSubsNow = isInCanvasSubFocus ? Boolean(sideState.focusedSubShowSubs) : Boolean(sideState.showSubordinates);
    const view = prepareTrackView(effectiveRaw, {
      width,
      plotLeft,
      plotRightOverride: plotLeft + available,
      channel: showSubsNow ? "none" : detailChannel,
      undatedList: effectiveUndated,
      textWidth,
      range: fullView ? [Math.min(shownRange[0], caseStart), shownRange[1]] : shownRange,
      useWarp: fullView,
      footerGap,
      HISTORY_H,
      TOP_TRIM: topTrim,
      EMBED_AXIS: runtime.EMBED_AXIS,
      viewportHeight: measureOnly ? 0 : viewportHeight,
      selectedIds: seedSet,
      expandedDrawerIds: drawerSet,
      drawerSubSeedIds: drawerSubSeeds,
      expandedClusterKey: sideState.expandedOverviewClusterKey || null,
      focusMode: activeFocusMode,
      showSubordinates: showSubsNow,
      subordinateMode: "lens",
      expandAll: Boolean(sideState.expandAll),
      xray: modelXray,
      showFooterNotes: false,
    });
    if (!measureOnly) {
      const visibleEnts = new Set();
      for (const lin of view.tm.lineages.values()) {
        for (const mid of lin.members) visibleEnts.add(Number(mid));
      }
      runtime.lastRenderedEntityIds = visibleEnts;
      if (view.tm.focusContext?.hasSubFocus) {
        const clusterEnts = new Set();
        for (const lin of view.tm.lineages.values()) {
          if (lin.role === "frame" || view.tm.selfTrunkIds?.has(lin.id)) continue;
          for (const mid of lin.members) clusterEnts.add(Number(mid));
        }
        sideState.renderedClusterEntityIds = clusterEnts;
      } else {
        sideState.renderedClusterEntityIds = new Set();
      }
    }
    runtime.CURRENT_WARP = view.warp;
    runtime.SHOWN_START = view.range[0];
    runtime.SHOWN_END = view.range[1];
    directState.undatedHidden = [];
    directState.undatedShown = false;
    runtime.ROOT_BAND_IDS = isInCanvasSubFocus ? new Set(effectiveRaw.meta.case.rootIds) : singleRootIdSet;
    runtime.FOCUS_IDS = null;
    runtime.FOCUS_ROW_COUNT = 0;
    runtime.FOCUS_NAT = 0;
    runtime.CTX_ROWS = [];
    const renderWidth = view.width ?? width;
    runtime.layeredScrollOverflow = !measureOnly && ((viewportHeight > 0 && (view.height - topTrim) > viewportHeight + 24) || renderWidth > width + 4);
    const hasStaffChannel = view.tm.staff.length > 0 || view.tm.monthDetails.some(d => d.channel === "staff");
    if (measureOnly) {
      return { width: renderWidth, height: view.height - topTrim, selected: false, usesBreadcrumb: true };
    }
    const fc = view.tm.focusContext;
    if (!isInCanvasSubFocus) runtime.layeredState.rootDirectCount = fc?.directSubCount ?? null;
    const inCanvasFocus = isInCanvasSubFocus
      ? focusBreadcrumbs(sideState.focusHistory, subFocusOrg, model, CONFIG.rootLabel, runtime.actions)
      : null;
    renderBreadcrumbBar({
      layer: "detail",
      rootId: singleRootOrgs[0]?.id ?? null,
      rootTitle: isInCanvasSubFocus ? subFocusOrg.title : CONFIG.rootLabel,
      directCount: 0,
      expandedCluster: null,
      breadcrumbTrail: runtime.layeredState.breadcrumbTrail,
      inCanvasFocus,
      detailChannel,
      hasStaffChannel: hasStaffChannel && !showSubsNow,
      modelXray,
      focusContextInfo: (fc?.active || fc?.hasSubordinates)
        ? {
          active: Boolean(fc.active),
          hasSubordinates: Boolean(fc.hasSubordinates),
          subordinatesHidden: Boolean(fc.subordinatesHidden),
          focusMode: fc.focusMode,
          isSelfFocus: Boolean(fc.isSelfFocus),
          hasSubFocus: Boolean(fc.hasSubFocus),
          isCompressed: Boolean(fc.isCompressed),
          totalSubCount: fc.totalSubCount,
          directSubCount: fc.directSubCount ?? fc.totalSubCount,
          undatedSubCount: fc.undatedSubCount || 0,
          focusedSubCount: fc.focusSubIds?.size || 0,
          hasOpenDrawer: Boolean(fc.openDrawerLinIds?.size),
          hasClusterOverview: Boolean(fc.overviewClusters?.tracks?.length),
          expandedClusterKey: fc.expandedClusterKey || null,
          overviewTrackCount: fc.overviewClusters?.tracks?.length || 0,
        }
        : null,
      onReturnCrumb: (index, clusterKey) => runtime.actions.returnToCrumb(index, clusterKey),
      onSwitchDetailChannel: (ch) => runtime.actions.setDetailChannel?.(ch),
      onToggleModelXray: (next) => runtime.actions.toggleModelXray?.(next),
      onToggleSubordinates: () => runtime.actions.toggleSubordinates?.(),
      onClearSubFocus: () => runtime.actions.clearSelection?.(),
    });
    return renderTrackView({
      svg,
      view,
      width: renderWidth,
      TOP_TRIM: topTrim,
      EMBED_AXIS: runtime.EMBED_AXIS,
      HISTORY_H,
      flipScopeKey: singleRootOrgs[0]?.id ?? view.tm.primaryRootId,
      deferFlip,
      actions: runtime.actions,
    });
  }
  runtime.FOCUS_IDS = focusKeep;
  runtime.FOCUS_ROW_COUNT = 0;
  runtime.FOCUS_NAT = 0;
  runtime.CTX_ROWS = [];
  runtime.CTX_COLLAPSED = new Set();
  runtime.CTX_LANE_COUNT = 0;
  const phaseTop = 20;
  const headerPhases = CONFIG.hasConfiguredPhases ? PHASES : PHASES.filter(phase => phase.modelSuggested);
  const rootStripOrgs = rootHistoryOrgs.length ? rootHistoryOrgs
    : CONFIG.root.map((title) => model.orgByTitle.get(title)).filter(Boolean);
  const phasesInStrip = rootStripOrgs.length > 0 && headerPhases.length > 0;
  const phaseH = headerPhases.length && !phasesInStrip ? 58 : 0;
  const isStaffChannel = sideState.detailChannel === "staff";
  const rootSelected = rootStripOrgs.find((org) => org.id === sideState.selected) || null;
  const rootStaffTarget = isStaffChannel ? (rootSelected || rootStripOrgs[0] || null) : (rootSelected && sideState.staffOpen ? rootSelected : null);
  const rawRootStaffRows = rootStaffTarget ? staffRowsOf(model, rootStaffTarget) : [];
  const rootStaffRows = isStaffChannel
    ? rawRootStaffRows.filter((r) => !r.header && r.segments?.length)
    : rawRootStaffRows;
  const rootStaffH = isStaffChannel
    ? (rootStaffRows.length ? rootStaffRows.length * 18 + 8 : 0)
    : staffHeightOf(rootStaffRows);
  const ROOT_STRIP_BASE = 32;
  const packedRootStrip = typeof packRootStripRuns === "function"
    ? packRootStripRuns(rootStripOrgs)
    : { laneCount: 1, totalHeight: ROOT_STRIP_BASE };
  const stripH = packedRootStrip.laneCount > 1
    ? packedRootStrip.totalHeight
    : (rootSelected ? Math.round(ROOT_STRIP_BASE * runtime.FOCUS_ZOOM) : ROOT_STRIP_BASE);
  const ROOT_STRIP_H = rootStripOrgs.length ? stripH + 10 + rootStaffH : 0;
  // 有主带时 ▲ 变化注记一律排在主带下方（主带顶格），不再浮在主带上方
  const notesBelow = rootStripOrgs.length > 0;
  const NOTES_BELOW = notesBelow ? 14 : 0;
  const ROOT_STRIP_GEOMETRY = { STRIP_TOP: notesBelow ? phaseTop + 2 : phaseTop + phaseH + 18, STRIP_H: stripH };
  runtime.ROOT_BAND_IDS = new Set(rootStripOrgs.map((org) => org.id));
  const { bands, itemByOrg, laneBand, bottom: layoutBottom } = layout(model, x, notesBelow
    ? ROOT_STRIP_GEOMETRY.STRIP_TOP + stripH + rootStaffH + NOTES_BELOW + 2
    : ROOT_STRIP_GEOMETRY.STRIP_TOP + 8 + ROOT_STRIP_H);
  if (rootSelected) { runtime.FOCUS_NAT += ROOT_STRIP_BASE; runtime.FOCUS_ROW_COUNT += 1; }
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
  const bottom = layoutBottom + listHeight + ROOT_FRAME_PAD;
  // 嵌入时不写顶部操作提示：分期表头（y=20 起）以上的留白裁掉，只留 2
  const TOP_TRIM = runtime.EMBED ? 18 : 0;
  // 排版试算只测内容；最终画布覆盖整个可视区。否则捏合放大后仍在
  // 未放大内容的底边裁切，时间轴上方虽有空间，下级与编制却被截掉。
  const axisY = Math.max(bottom + footerGap,
    !measureOnly && runtime.EMBED_AXIS ? viewportHeight + TOP_TRIM - HISTORY_H - (runtime.EMBED_AXIS ? 0 : 6) : 0);
  const height = axisY + HISTORY_H + (runtime.EMBED_AXIS ? 0 : 6);
  if (measureOnly) return { width, height: height - TOP_TRIM, selected: focusKeep != null };
  hideTooltip();
  clearTimeout(runtime.reorderTimer);
  runtime.disposeHoverIntent();
  svg.classed("is-reordered", false);
  svg.attr("width", width).attr("height", height - TOP_TRIM).attr("viewBox", `0 ${TOP_TRIM} ${width} ${height - TOP_TRIM}`);
  svg.classed("is-selected-view", focusKeep != null && !rootSelected);
  svg.selectAll("*").remove();

  const defs = svg.append("defs");
  const phaseGradient = defs.append("linearGradient").attr("id", "phase-fill-r").attr("x1", 0).attr("x2", 0).attr("y1", 0).attr("y2", 1);
  phaseGradient.append("stop").attr("offset", 0).attr("stop-color", "#eceade");
  phaseGradient.append("stop").attr("offset", 1).attr("stop-color", "#e4e1d3");
  const hatch = defs.append("pattern").attr("id", "dual-parent-r").attr("width", 6).attr("height", 6)
    .attr("patternUnits", "userSpaceOnUse").attr("patternTransform", "rotate(45)");
  hatch.append("rect").attr("width", 2).attr("height", 6).attr("fill", GOLD).attr("opacity", 0.9);

  const chartFrame = svg.append("g").attr("class", "chart-frame");
  defs.append("clipPath").attr("id", "chart-frame-clip").append("rect").attr("x", 0).attr("y", 0).attr("width", width).attr("height", axisY - 1);
  chartFrame.attr("clip-path", "url(#chart-frame-clip)");
  const root = chartFrame.append("g").attr("class", "chart-zoom");
  const hoverDetails = new WeakMap();
  if (zoomed) {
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
    const panel = root.append("g").attr("class", "undated-institution-list");
    for (const cell of listCells) {
      const activate = event => { event.stopPropagation(); event.preventDefault(); runtime.actions.selectOrg(cell.org.id, { toggle: event.shiftKey }); };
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

  const phaseSummaryState = runtime.phaseSummaryState;
  const phaseTooltipOf = (phase) => (phase.modelSuggested ? [
    t("evolution.phase.suggestedName", { name: phase.name }), phase.summary, t("evolution.phase.evidence", { evidence: phase.evidenceIds.join("、") }),
    phase.uncertainties?.length ? t("evolution.phase.uncertainty", { uncertainty: phase.uncertainties.join("；") }) : "",
    phaseSummaryState.disclosure || "",
  ].filter(Boolean).join("\n") : phase.name);
  (phasesInStrip ? [] : headerPhases).forEach((phase, index) => {
    const phaseTooltip = phaseTooltipOf(phase);
    const x0 = index === 0 ? ROOT_X : x(phase.from);
    const x1 = x(phase.to);
    const width = x1 - x0;
    const headingWidth = textWidth(phase.name, 20) + Math.max(0, Array.from(phase.name).length - 1) * 4;
    const verticalChars = Math.max(2, Math.floor((phaseH - 8) / 10));
    const nameChars = Array.from(phase.name);
    const verticalName = nameChars.length > verticalChars ? nameChars.slice(0, verticalChars - 1).join("") + "…" : phase.name;
    if (width > headingWidth + 20) {
      gridLayer.append("text").attr("class", "phase-name").attr("x", (x0 + x1) / 2).attr("y", phaseTop + 30)
        .attr("text-anchor", "middle").attr("font-size", 20).attr("letter-spacing", 4).text(phase.name).append("title").text(phaseTooltip);
      if (phase.sub && !(index === 0 && !CONFIG.hasConfiguredPhases && phaseSummaryState.status !== "idle")
        && width > textWidth(localizeLabel(phase.sub), 11) + 16) {
        gridLayer.append("text").attr("class", "phase-sub").attr("x", (x0 + x1) / 2).attr("y", phaseTop + 48)
          .attr("text-anchor", "middle").attr("font-size", 11).text(localizeLabel(phase.sub));
      }
    } else {
      gridLayer.append("text").attr("class", "phase-name").attr("x", (x0 + x1) / 2).attr("y", phaseTop + 8)
        .attr("font-size", 10).attr("writing-mode", "vertical-rl").text(verticalName).append("title").text(phaseTooltip);
    }
    if (index === 0 && !CONFIG.hasConfiguredPhases && phaseSummaryState.status !== "idle") {
      const label = phaseSummaryState.status === "loading" ? (phaseSummaryState.progressLabel || t("evolution.phase.waiting")) : phaseSummaryState.status === "error" ? t("evolution.phase.retry") : phaseSummaryState.status === "insufficient" ? t("evolution.phase.insufficient") : t("evolution.phase.suggested");
      if (width > textWidth(label, 11) + 16 && width > headingWidth + 20) {
        const status = gridLayer.append("text").attr("class", "phase-sub").attr("x", (x0 + x1) / 2)
          .attr("y", phaseTop + 48).attr("text-anchor", "middle").attr("font-size", 11).text(label);
        status.append("title").text([phaseSummaryState.error || t("evolution.phase.disclosure"), phaseSummaryState.disclosure || ""].filter(Boolean).join("\n"));
        if (phaseSummaryState.status === "error") status.attr("role", "button").attr("tabindex", 0).style("cursor", "pointer")
          .on("click", event => { event.stopPropagation(); runtime.retryPhaseSummary?.(); })
          .on("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); runtime.retryPhaseSummary?.(); } });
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

  const renderCtx = { measureOnly, model, focusKeep, shownStart, undatedList, rootHistoryOrgs, shownRange, viewWidth, zoomedStart, plotLeft, right, ROOT_X, linearScale, width, x, invert, available, warp, zoomed, viewLeft, summaryRows, footerGap, HISTORY_H, phaseTop, headerPhases, rootStripOrgs, phasesInStrip, phaseH, rootSelected, rootStaffRows, ROOT_STRIP_BASE, stripH, ROOT_STRIP_H, NOTES_BELOW, ROOT_STRIP_GEOMETRY, bands, itemByOrg, laneBand, layoutBottom, listCells, font, rowH, left, rightEdge, listHeight, bottom, TOP_TRIM, axisY, height, defs, phaseGradient, hatch, chartFrame, root, hoverDetails, gridLayer, branchLayer, bandLayer, itemLayer, linkLayer, textLayer, overlay, phaseTooltipOf };
  Object.assign(renderCtx, renderBandsAndStaff(renderCtx));
  const detailChannel = sideState.detailChannel === "staff" || sideState.detailChannel === "both" ? sideState.detailChannel : "duty";
  const hasStaffChannel = (model.staff || []).length > 0;
  svg.classed("is-layered-view", false)
    .classed("is-staff-channel", detailChannel === "staff");
  if (typeof renderBreadcrumbBar === "function" && runtime.layeredState) {
    renderBreadcrumbBar({
      layer: "detail",
      rootId: CONFIG.root.map((title) => model.orgByTitle.get(title)?.id).find((id) => id != null)
        ?? model.orgs.find((org) => org.scopeRole === "root")?.id
        ?? null,
      rootTitle: CONFIG.rootLabel,
      directCount: runtime.layeredState.clusterModel?.directCount || 0,
      expandedCluster: null,
      breadcrumbTrail: runtime.layeredState.breadcrumbTrail,
      detailChannel,
      hasStaffChannel,
      onReturnCrumb: (index, clusterKey) => runtime.actions.returnToCrumb(index, clusterKey),
      onSwitchDetailChannel: (ch) => runtime.actions.setDetailChannel?.(ch),
    });
  }
  return renderOverlaysAndHover(renderCtx);
}

export {
  MIN_VIEW_SPAN, WARP_FLOOR, WARP_FLOOR_MIN, PHASE_MIN, WARP_MAX,
  currentDirectViewState, notifyDirectViewState, restoreDirectViewState,
  buildFocusWarp, distribute, warpAt, warpInvert, render,
};
