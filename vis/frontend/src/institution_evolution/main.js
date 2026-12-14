/**
 * 机构沿革视图主入口、缩放平移交互、FLIP 过渡动画与外层宿主桥接模块（main.js）
 * 使用显式 ES 模块具名导入导出与 runtime 共享上下文，彻底移除裸副作用导入与 globalThis 注入
 */
import { t, onLocaleChange } from "../text/dict.js";
import { CONFIG } from "./config.js";
import { recognizeInstitutionChanges, showInstitutionChanges } from "./relation_judgments.js";
import {
  applyPhaseResponse, loadPhaseSummary, loadTimelineBootstrap,
  phaseProgressLabel,
} from "./data_loader.js";
import {
  adaptRelationData, buildExternalEndpointGroups, createDisplayParentResolver,
  expandCollectiveLinks, inferLifecycleKinds, institutionRelationCandidates,
  projectInstitutionScope, splitReassignedSegments,
} from "./relation_graph.js";
import {
  COLOR, EVENT_ICONS, LINK_INK, NOTE_INK, NOTE_ROW, ROW2,
  applyLinkedMarks, applyRuntimeConfig, bindPageControls, d3, drawEventIcon,
  escapeHtml, highlightSideTimeline, isUndatedMember, openDrawer, prepareBase,
  revealDirectExpansion, runtime, svg, tellParent, textWidth, refreshPageLanguage,
  trimUnattestedStarts, updateFocusSelection,
} from "./model.js";
import { buildDynamicEncodingLegendItems } from "./evolution_encoding.js";
import { checkEvolutionData } from "./data_checker.js";
import { staffRowsOf } from "./layout.js";
import {
  MIN_VIEW_SPAN, notifyDirectViewState, render, restoreDirectViewState,
} from "./time_warp.js";
import { capturePendingTrackSnapshot, flushPendingTrackFlip } from "./track_view/view.js";

applyRuntimeConfig(CONFIG);
Object.assign(runtime.actions, {
  selectOrg,
  selectRootForDetail,
  toggleSubordinates,
  exitSubFocus,
  enterSelfFocus,
  focusSubCluster,
  selectOverviewMember,
  toggleOverviewCluster,
  toggleDrawer,
  inspectDrawerSubItem,
  clearDrawerSubSeed,
  focusDrawerSubItem,
  clickInFocusCluster,
  clearSelection,
  draw,
  applyZoom,
  resetZoom,
  setViewRange,
  toggleStaff,
  setDetailChannel,
  toggleModelXray,
  drawStaffToggle,
  applySideFocus,
  focusOrg,
  tagByOrg,
  notifyDirectViewState,
  expandCluster,
  collapseCluster,
  drillToDetail,
  returnToCrumb,
});

// ── 悬停聚焦：悬停某机构时，它的各段色带、出根连线、名称与注记照常，其余虚化。
// 名称、注记、出根连线画在别的图层，按所在行与横向位置认归属，记在 data-entity-id 上
/**
 * 为全图色带、标签与连接图元补齐 `data-entity-id` 及关联关系元数据以加速悬停与多选DOM查询。
 * @param {any} root D3 根图层选择集
 * @param {Map<number, object>} itemByOrg 机构布局项映射
 * @param {(moment: number) => number} x 时间比例尺
 */
function tagByOrg(root, itemByOrg, x) {
  const rootNode = root.node();
  for (const node of rootNode.querySelectorAll(".band:not([data-entity-id])")) {
    const datum = d3.select(node).datum();
    if (datum?.org) node.setAttribute("data-entity-id", datum.org.id);
  }
  const segments = [];
  for (const node of rootNode.querySelectorAll(".band[data-entity-id]")) {
    let box;
    try { box = node.getBBox(); } catch { continue; }
    if (!box.width && !box.height) continue;
    segments.push({ id: node.getAttribute("data-entity-id"), x0: box.x, x1: box.x + box.width, y0: box.y, y1: box.y + box.height });
  }
  const ownerAt = (cx0, cx1, cy) => {
    const candidates = [];
    for (const seg of segments) {
      if (cy < seg.y0 - 2 || cy > seg.y1 + NOTE_ROW + 2) continue;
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
      let end = null;
      try {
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

/**
 * 在 FLIP 布局动画结束后安全启停色带悬停淡化 CSS 过渡类名。
 * @param {boolean} on 是否开启悬停动画过渡
 */
function hoverAnim(on) {
  clearTimeout(runtime.hoverAnimTimer);
  const wait = runtime.flipUntil - performance.now();
  if (on && wait > 0) runtime.hoverAnimTimer = setTimeout(() => svg.node().classList.add("hover-anim"), wait);
  else if (on) svg.node().classList.add("hover-anim");
  else runtime.hoverAnimTimer = setTimeout(() => svg.node().classList.remove("hover-anim"), 800);
}

/**
 * 执行单机构及其关联上下游连接边的悬停高亮与无关背景淡化。
 * @param {number|null} id 悬停聚焦机构 ID（`null` 表示清除悬停）
 * @param {Iterable<number>} [related=[]] 一并保持高亮的关联机构 ID
 */
function focusOrg(id, related = []) {
  const chart = svg.node();
  if (id != null && runtime.ROOT_BAND_IDS.has(id)) {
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
  for (const other of related) for (const node of chart.querySelectorAll(`[data-entity-id="${other}"]`)) node.classList.add("hover-related");
  for (const selected of runtime.sideState.focusIds) for (const node of chart.querySelectorAll(`[data-entity-id="${selected}"]`)) { node.classList.remove("hover-related"); node.classList.add("hover-on"); }
}

/**
 * 在页面图例容器内绘制单行统一动态编码图例（不含已停用的事件微标行与草稿代号，随职事版/编制版切换）。
 */
function renderLegend() {
  const mode = runtime.sideState.detailChannel === "staff" || runtime.sideState.detailChannel === "both"
    ? runtime.sideState.detailChannel
    : "duty";
  const keys = mode === "staff"
    ? ["start", "abolish", "rename", "possible", "staffOfficial", "staffClerk", "staffQuota", "staffConcurrent"]
    : mode === "both"
      ? ["start", "abolish", "rename", "possible", "dutyVein", "staffOfficial", "staffClerk", "staffQuota"]
      : ["start", "abolish", "rename", "disjoint", "possible", "nominal", "dualParent", "dutyVein"];
  const { title, items } = buildDynamicEncodingLegendItems(keys, { mode });
  const legendHost = document.getElementById("legend");
  if (!legendHost) return;
  legendHost.innerHTML = `<span class="legend-row-title">${escapeHtml(title)}：</span>`
    + items.map((item) => `<span><svg width="30" height="14" viewBox="0 0 30 14">${item.svg}</svg>${escapeHtml(item.label)}</span>`).join("");
}

bindPageControls();

const MAX_ZOOM = 16;

/**
 * 将画布平移缩放变换限制在视口边界与最大允许倍率之内。
 */
function clampZoom() {
  const c = runtime.zoomCtx;
  const zoom = runtime.zoom;
  if (!c) return;
  zoom.k = Math.max(1, Math.min(MAX_ZOOM, zoom.k));
  zoom.tx = Math.min(0, Math.max(c.width - c.width * zoom.k, zoom.tx));
  zoom.ty = Math.min(0, Math.max(c.axisY - c.axisY * zoom.k, zoom.ty));
}

/**
 * 将当前缩放平移矩阵应用至主图根容器并同步通知外层变形时间轴视窗。
 * @param {boolean} [immediate=false] 是否跳过平滑过渡立即应用
 */
function applyZoom(immediate = false) {
  const c = runtime.zoomCtx;
  const zoom = runtime.zoom;
  if (!c) return;
  clampZoom();
  c.root.attr("transform", zoom.k === 1 && !zoom.tx && !zoom.ty ? null : `translate(${zoom.tx},${zoom.ty}) scale(${zoom.k})`);
  const y0 = c.invert((c.plotLeft - zoom.tx) / zoom.k);
  const y1 = c.invert((c.plotRight - zoom.tx) / zoom.k);
  c.hint.text([t("evolution.chart.range", { from: Math.floor(y0), to: Math.max(Math.floor(y0), Math.ceil(y1) - 1) }), zoom.k > 1.01 ? t("evolution.chart.zoomFactor", { factor: zoom.k.toFixed(1) }) : "", runtime.TIME_ZOOM ? t("evolution.legend.zoomTime") : t("evolution.legend.zoom")].filter(Boolean).join(" · "));
  const paint = () => { runtime.historyTimer = 0; c.paintHistory((year) => zoom.tx + zoom.k * c.x(year), y0, y1); };
  clearTimeout(runtime.historyTimer);
  if (immediate) paint(); else runtime.historyTimer = setTimeout(paint, 60);
}

/**
 * 以指定屏幕像素点为中心按倍率缩放沿革画布。
 * @param {number} factor 缩放倍率因子
 * @param {number} px 缩放中心 X 像素坐标
 * @param {number} py 缩放中心 Y 像素坐标
 */
function zoomAt(factor, px, py) {
  const zoom = runtime.zoom;
  const k = Math.max(1, Math.min(MAX_ZOOM, zoom.k * factor));
  zoom.tx = px - (px - zoom.tx) * k / zoom.k;
  zoom.ty = py - (py - zoom.ty) * k / zoom.k;
  zoom.k = k;
  applyZoom();
}

/**
 * 重置画布缩放倍率为 `1` 并归零平移偏移。
 * @param {boolean} [apply=true] 是否立即触发视图矩阵更新
 */
function resetZoom(apply = true) {
  Object.assign(runtime.zoom, { k: 1, tx: 0, ty: 0 });
  if (apply) applyZoom(true);
}

/**
 * 在启用时间域缩放时更新可见起止年份区间并触发重绘。
 * @param {[number, number]} range 新起止年份区间
 */
function setViewRange(range) {
  if (!runtime.TIME_ZOOM) return;
  let [a, b] = range.map(Number);
  if (!Number.isFinite(a + b)) return;
  const span = Math.min(runtime.END - runtime.START, Math.max(MIN_VIEW_SPAN, b - a));
  a = Math.min(runtime.END - span, Math.max(runtime.START, a));
  runtime.viewRange = [a, a + span];
  if (runtime.viewFrame || !runtime.lastData) return;
  const redraw = () => { if (!runtime.viewFrame) return; runtime.viewFrame = 0; draw(runtime.lastData); };
  runtime.viewFrame = 1;
  requestAnimationFrame(redraw);
  setTimeout(redraw, 50);
}

/**
 * 围绕指定公元年份锚点缩放可见时间域跨度。
 * @param {number} factor 跨度缩放因子
 * @param {number} year 锚点公元年份
 */
function zoomViewAt(factor, year) {
  const [a, b] = runtime.viewRange;
  const ratio = Math.max(0, Math.min(1, (year - a) / (b - a)));
  const span = (b - a) * factor;
  setViewRange([year - span * ratio, year - span * ratio + span]);
}

{
  const node = svg.node();
  const pointOf = (event) => d3.pointer(event, node);
  node.addEventListener("wheel", (event) => {
    if (!runtime.zoomCtx) return;
    if (!runtime.TIME_ZOOM && !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    const [px, py] = pointOf(event);
    const c = runtime.zoomCtx;
    const zoom = runtime.zoom;
    if (event.ctrlKey || event.metaKey) {
      zoomAt(Math.exp(-event.deltaY * 0.01), px, Math.min(py, c.axisY));
      return;
    }
    const yearAt = c.invert((px - zoom.tx) / zoom.k);
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
      const span = runtime.viewRange[1] - runtime.viewRange[0];
      setViewRange(runtime.viewRange.map((year) => year + event.deltaX / ((c.plotRight - c.plotLeft) * zoom.k) * span));
      return;
    }
    zoomViewAt(Math.exp(event.deltaY * 0.002), yearAt);
  }, { passive: false });
  let pan = null;
  let suppressClick = false;
  node.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !runtime.zoomCtx || runtime.zoom.k <= 1.001) return;
    const [px, py] = pointOf(event);
    if (py >= runtime.zoomCtx.axisY) return;
    pan = { px, py, tx: runtime.zoom.tx, ty: runtime.zoom.ty, moved: false, id: event.pointerId };
  });
  window.addEventListener("pointermove", (event) => {
    if (!pan) return;
    const [px, py] = pointOf(event);
    if (!pan.moved && Math.hypot(px - pan.px, py - pan.py) < 4) return;
    pan.moved = true;
    node.style.cursor = "grabbing";
    runtime.zoom.tx = pan.tx + px - pan.px;
    runtime.zoom.ty = pan.ty + py - pan.py;
    applyZoom();
  });
  window.addEventListener("pointerup", () => {
    if (pan?.moved) suppressClick = true;
    pan = null;
    node.style.cursor = "";
  });
  node.addEventListener("click", (event) => { if (suppressClick) { suppressClick = false; event.stopPropagation(); event.preventDefault(); } }, true);
  window.addEventListener("keydown", (event) => {
    if (!runtime.zoomCtx || event.target.closest?.("input, textarea, select")) return;
    const step = 80;
    const span = runtime.viewRange[1] - runtime.viewRange[0];
    if (event.key === "Home" || event.key === "0") { resetZoom(false); setViewRange([runtime.START, runtime.END]); if (!runtime.viewFrame) applyZoom(true); }
    else if (!runtime.TIME_ZOOM && ["+", "=", "-", "_", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
    else if (["+", "="].includes(event.key)) zoomViewAt(0.7, (runtime.viewRange[0] + runtime.viewRange[1]) / 2);
    else if (["-", "_"].includes(event.key)) zoomViewAt(1 / 0.7, (runtime.viewRange[0] + runtime.viewRange[1]) / 2);
    else if (event.key === "ArrowLeft") setViewRange(runtime.viewRange.map((year) => year - Math.max(1, Math.round(span / 10))));
    else if (event.key === "ArrowRight") setViewRange(runtime.viewRange.map((year) => year + Math.max(1, Math.round(span / 10))));
    else if (event.key === "ArrowUp") { runtime.zoom.ty += step; applyZoom(); }
    else if (event.key === "ArrowDown") { runtime.zoom.ty -= step; applyZoom(); }
    else return;
    event.preventDefault();
  });
}

/**
 * 切换单体详图三态视角（`duty` 职事版 ⇄ `staff` 编制版 ⇄ `both` 职事+编制合显版）。
 */
function setDetailChannel(channel) {
  const next = channel === "staff" || channel === "both" ? channel : "duty";
  if (runtime.sideState.detailChannel === next) return;
  runtime.sideState.detailChannel = next;
  runtime.sideState.autoSelfFromChannel = false;
  document.getElementById("side-staff")?.classList.toggle("is-on", next === "staff" || next === "both" || runtime.sideState.staffOpen);
  renderLegend();
  if (runtime.lastData) draw(runtime.lastData);
}

/**
 * 显隐单体详图的「稳态时间片 S_k + 膨胀交界缝 Δ_k」数学模型透视层。
 */
function toggleModelXray(next) {
  runtime.sideState.modelXray = typeof next === "boolean" ? next : !runtime.sideState.modelXray;
  if (runtime.lastData) draw(runtime.lastData);
}

/**
 * 切换编制细带全局展开/收起状态（无选中机构时同步切入编制版视角）并触发重绘。
 */
function toggleStaff() {
  if (runtime.sideState.selected == null) {
    setDetailChannel(runtime.sideState.detailChannel === "staff" ? "duty" : "staff");
    return;
  }
  runtime.sideState.staffOpen = !runtime.sideState.staffOpen;
  document.getElementById("side-staff")?.classList.toggle("is-on", runtime.sideState.staffOpen || runtime.sideState.detailChannel === "staff");
  runtime.animateNext = true;
  if (runtime.lastData) draw(runtime.lastData);
}

/**
 * 在当前选中且拥有编制记录的机构色带旁绘制快捷展开/收起编制按钮。
 * @param {any} root D3 根图层选择集
 */
function drawStaffToggle(root) {
  root.selectAll(".staff-toggle").remove();
  const id = runtime.sideState.selected;
  if (id == null || !runtime.lastModel) return;
  const org = runtime.lastModel.orgById.get(id);
  if (!org || !staffRowsOf(runtime.lastModel, org).length) return;
  const segments = [...root.node().querySelectorAll(`.band[data-entity-id="${id}"]`)]
    .map((node) => { try { return { node, box: node.getBBox() }; } catch { return null; } })
    .filter((item) => item && item.box.width > 40 && item.box.height > 10);
  if (!segments.length) return;
  const size = 11, h = size + 6;
  const label = t("evolution.control.staffFlag", { arrow: runtime.sideState.staffOpen ? "▴" : "▾" });
  const w = textWidth(label, size) + 10;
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
    .attr("fill", runtime.sideState.staffOpen ? "#563905" : "#fbf8f1").attr("stroke", "#563905").attr("stroke-width", 0.8);
  g.append("text").attr("x", x0 + w / 2).attr("y", y0 + h / 2 + size * 0.36).attr("text-anchor", "middle")
    .attr("font-size", size).attr("fill", runtime.sideState.staffOpen ? "#fbf8f1" : "#563905").style("pointer-events", "none").text(label);
  g.append("title").text(runtime.sideState.staffOpen ? t("evolution.control.staffCollapse") : t("evolution.control.staffExpand"));
  const stop = (event) => event.stopPropagation();
  g.on("pointerdown", stop).on("mousedown", stop).on("pointerup", stop).on("mouseup", stop)
    .on("click", (event) => { event.stopPropagation(); event.preventDefault(); toggleStaff(); })
    .on("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggleStaff(); } });
}

/**
 * 同步搜索匹配集与用户多选聚焦集在 SVG 色带及无纪年按钮上的 `.is-selected` / `.is-match` 状态。
 */
function applySideFocus() {
  const { sideState, directState } = runtime;
  const chart = svg.node();
  const focus = new Set([...sideState.matches, ...sideState.focusIds]);
  chart.classList.toggle("has-focus", sideState.matches.size > 0);
  document.getElementById("side-undated")?.classList.toggle("is-on", directState.showUndated);
  for (const node of chart.querySelectorAll(".band[data-entity-id]")) {
    const id = Number(node.getAttribute("data-entity-id"));
    const memberAttr = node.getAttribute("data-member-ids");
    const memberIds = memberAttr ? memberAttr.split(",").map(Number).filter(Boolean) : [id];
    node.classList.toggle("is-match", memberIds.some((mid) => focus.has(mid)));
    node.classList.toggle("is-selected", memberIds.some((mid) => sideState.focusIds.has(mid)));
  }
  for (const node of chart.querySelectorAll(".external-sleeve[data-external-id], .root-terminal-sleeve[data-external-id]")) {
    const extId = Number(node.getAttribute("data-external-id"));
    node.classList.toggle("is-selected", sideState.selectedExternalId != null && extId === sideState.selectedExternalId);
  }
}

/**
 * 选中画布中任意外部上级机构（如尚书省户部、太府寺、司农寺、尚书省工部、军器监、少府监、提举库务司、将作监）：
 * 同步高亮对应外框并立即通知宿主刷新左侧详情与时间线；双击或点「沿革 ↗」则钻取进入该外部上级的沿革视图。
 * @param {number} entityId 外部上级实体 ID
 */
function selectExternalEntity(entityId) {
  const id = Number(entityId);
  if (!Number.isSafeInteger(id) || id <= 0) return;
  const { sideState } = runtime;
  if (sideState.focusedSubEntityId != null && runtime.lastModel?.orgById.has(id) && runtime.lastRenderedEntityIds?.has(id)) {
    selectRootForDetail(id);
    return;
  }
  if (runtime.lastModel?.orgById.has(id)) {
    sideState.selectedExternalId = null;
    selectOrg(id);
    return;
  }
  sideState.focusIds.clear();
  sideState.selected = null;
  sideState.selectedExternalId = id;
  applySideFocus();
  if (runtime.EMBED) {
    tellParent(id);
  } else {
    drillToDetail(id, null, null);
  }
}

/**
 * 沿目标机构的显示父链逐级自动展开所有被收起的上级分组以使其在图中可见。
 * @param {object} org 目标机构对象
 */
function revealOrg(org) {
  if (!runtime.directParentOf) return;
  const seen = new Set();
  for (let parent = runtime.directParentOf(org); parent && !seen.has(parent.id) && !runtime.TRUNK_ROOT_TITLES.includes(parent.title); parent = runtime.directParentOf(parent)) {
    seen.add(parent.id);
    revealDirectExpansion(runtime.directState, parent.id);
  }
  if (isUndatedMember(org) && !runtime.renderInfo?.isTrackView) runtime.directState.showUndated = true;
}

/**
 * 清空当前全部聚焦选中机构、收起临时灰带展开态并通知宿主取消选中。
 */
function clearSelection() {
  const { directState, sideState } = runtime;
  if (sideState.focusedSubEntityId != null) {
    exitSubFocus("prev");
    return;
  }
  directState.ctxExpanded = false;
  sideState.focusIds.clear();
  sideState.selected = null;
  sideState.selectedExternalId = null;
  sideState.focusMode = "overview";
  sideState.focusClusterSeedId = null;
  sideState.expandedOverviewClusterKey = null;
  sideState.expandedDrawerIds = new Set();
  sideState.drawerSubSeedId = null;
  sideState.renderedClusterEntityIds = new Set();
  sideState.autoSelfFromChannel = false;
  resetZoom(false);
  tellParent(null);
  if (runtime.lastData) { runtime.animateNext = true; draw(runtime.lastData); } else runtime.restSelection();
  notifyDirectViewState();
}

/**
 * 从同画布原位单体聚焦态（如「户部勾院」完整聚焦视图）平滑 420ms FLIP 退回上层抽屉或辖属全览。
 * @param {"prev"|"root_overview"} [target="prev"] 返回层级
 */
function exitSubFocus(target = "prev") {
  const { sideState } = runtime;
  sideState.focusedSubEntityId = null;
  sideState.focusedSubShowSubs = false;
  sideState.selectedExternalId = null;
  sideState.autoSelfFromChannel = false;
  if (target === "root_overview") {
    sideState.expandedOverviewClusterKey = null;
    sideState.expandedDrawerIds = new Set();
    sideState.drawerSubSeedId = null;
    sideState.focusMode = "overview";
    sideState.focusClusterSeedId = null;
    sideState.selected = null;
    sideState.focusIds.clear();
    tellParent(null);
  } else if (sideState.expandedDrawerIds?.size > 0) {
    const drawerId = [...sideState.expandedDrawerIds][0];
    sideState.drawerSubSeedId = null;
    sideState.focusMode = "drawer";
    sideState.focusClusterSeedId = drawerId;
    sideState.selected = drawerId;
    sideState.focusIds = new Set([drawerId]);
    const dOrg = runtime.lastModel?.orgById.get(drawerId);
    if (dOrg) openDrawer(runtime.lastModel, dOrg);
    tellParent(drawerId);
  } else {
    sideState.focusMode = "overview";
    sideState.focusClusterSeedId = null;
    sideState.selected = null;
    sideState.focusIds.clear();
    tellParent(null);
  }
  resetZoom(false);
  runtime.animateNext = true;
  if (runtime.lastData) draw(runtime.lastData);
  notifyDirectViewState();
}

/**
 * B1 · 显隐辖属机构开关：默认纯本体沿革（false）；点击「展开辖属 · N 司 ▾」平滑切入直属一层全览，点「收起辖属 ▴」丝滑回到纯本体。
 * @param {boolean} [next] 可选目标开关态，省略则取反
 */
function toggleSubordinates(next) {
  const { sideState } = runtime;
  if (sideState.focusedSubEntityId != null) {
    sideState.focusedSubShowSubs = typeof next === "boolean" ? next : !sideState.focusedSubShowSubs;
    resetZoom(false);
    runtime.animateNext = true;
    if (runtime.lastData) draw(runtime.lastData);
    notifyDirectViewState();
    return;
  }
  const target = typeof next === "boolean" ? next : !sideState.showSubordinates;
  sideState.showSubordinates = target;
  sideState.focusedSubEntityId = null;
  sideState.focusedSubShowSubs = false;
  sideState.expandAll = false;
  sideState.focusMode = "overview";
  sideState.focusClusterSeedId = null;
  sideState.expandedOverviewClusterKey = null;
  sideState.expandedDrawerIds = new Set();
  sideState.drawerSubSeedId = null;
  sideState.renderedClusterEntityIds = new Set();
  sideState.selectedExternalId = null;
  sideState.autoSelfFromChannel = false;
  if (!target && sideState.selected != null && !runtime.ROOT_BAND_IDS?.has(sideState.selected)) {
    sideState.selected = null;
    sideState.focusIds.clear();
    tellParent(null);
  }
  const expandButton = document.getElementById("side-expand");
  if (expandButton) {
    expandButton.classList.remove("is-on");
    expandButton.textContent = t("evolution.control.expand");
  }
  resetZoom(false);
  runtime.animateNext = true;
  if (runtime.lastData) draw(runtime.lastData);
  notifyDirectViewState();
}

/**
 * 静默选中当前画布中已可见的本体或 1 跳参演机构查看详情（不触发布局跳变或强行展开/收起辖属）。
 * @param {number} id 实体 ID
 */
function selectRootForDetail(id) {
  const { sideState } = runtime;
  id = runtime.lastModel?.orgById.get(id)?.displayOf ?? id;
  const org = runtime.lastModel?.orgById.get(id);
  sideState.selectedExternalId = null;
  sideState.selected = id;
  sideState.focusIds = new Set(id != null ? [id] : []);
  applySideFocus();
  if (org) openDrawer(runtime.lastModel, org);
  tellParent(id);
  notifyDirectViewState();
}

/**
 * S1 · 本体精读态：单击大型枢纽母机构顶带时，原位压扁直属下属为背景脉络，完整展开母机构自身职事与编制。
 * @param {number} id 母机构实体 ID
 */
function enterSelfFocus(id) {
  const { sideState } = runtime;
  id = runtime.lastModel?.orgById.get(id)?.displayOf ?? id;
  const org = runtime.lastModel?.orgById.get(id);
  sideState.selectedExternalId = null;
  sideState.focusMode = "self";
  sideState.focusClusterSeedId = null;
  sideState.expandedDrawerIds = new Set();
  sideState.drawerSubSeedId = null;
  sideState.renderedClusterEntityIds = new Set();
  sideState.autoSelfFromChannel = false;
  sideState.selected = id;
  sideState.focusIds = new Set(id != null ? [id] : []);
  resetZoom(false);
  runtime.animateNext = true;
  if (runtime.lastData) draw(runtime.lastData);
  if (org) openDrawer(runtime.lastModel, org);
  tellParent(id);
  notifyDirectViewState();
}

/**
 * 同画布原位单体聚焦：单击任意下属条带时，不留无意义的同级灰线、不重载页面，
 * 直接通过 420ms 二维 FLIP 平滑变形为该下属的纯正单体聚焦视图（青绿上级外框 + 暖宣纸米褐主带与流带）。
 * @param {number} id 点击的直属下属实体 ID
 */
function focusSubCluster(id) {
  const { sideState } = runtime;
  id = runtime.lastModel?.orgById.get(id)?.displayOf ?? id;
  const org = runtime.lastModel?.orgById.get(id);
  if (!org) return;
  sideState.selectedExternalId = null;
  sideState.focusedSubEntityId = id;
  sideState.focusedSubShowSubs = false;
  sideState.expandedDrawerIds = new Set();
  sideState.drawerSubSeedId = null;
  sideState.autoSelfFromChannel = false;
  sideState.selected = id;
  sideState.focusIds = new Set([id]);
  resetZoom(false);
  runtime.animateNext = true;
  if (runtime.lastData) draw(runtime.lastData);
  openDrawer(runtime.lastModel, org);
  tellParent(id);
  notifyDirectViewState();
}

/**
 * 12 方案 §5.2「一个动作只改一种状态」：总览态单击具体机构条带时，停留在当前总览画布内（不跳走、不重置缩放），
 * 仅选中该机构、同步左栏详情与右栏原文并锁定其关联竖向连线高亮；双击或点「详图 ↗」才进入单体聚焦。
 * @param {number} id 点击的机构实体 ID
 */
function selectOverviewMember(id) {
  const { sideState } = runtime;
  id = runtime.lastModel?.orgById.get(id)?.displayOf ?? id;
  const org = runtime.lastModel?.orgById.get(id);
  if (!org) return;
  const alreadyOverview = sideState.focusMode === "overview" && sideState.focusedSubEntityId == null;
  sideState.selectedExternalId = null;
  sideState.selected = id;
  sideState.focusIds = new Set([id]);
  sideState.focusMode = "overview";
  sideState.focusedSubEntityId = null;
  sideState.focusedSubShowSubs = false;
  if (alreadyOverview) {
    applySideFocus();
  } else {
    runtime.animateNext = false;
    if (runtime.lastData) draw(runtime.lastData);
  }
  openDrawer(runtime.lastModel, org);
  tellParent(id);
  notifyDirectViewState();
}

/**
 * 叠卡分流总览：单击某叠卡簇（×N ▸）在原位一次展开该簇，其余簇保持折叠作上下文；再点 [收起 ×N ▴] 合拢。
 * 展开/收起叠卡严格锁定横轴缩放映射，绝不重置用户当前时间参照（12 方案 §5.2）。
 * @param {string} clusterKey 簇唯一键
 */
function toggleOverviewCluster(clusterKey) {
  const { sideState } = runtime;
  if (!clusterKey) return;
  const isClosing = sideState.expandedOverviewClusterKey === clusterKey;
  sideState.expandedOverviewClusterKey = isClosing ? null : clusterKey;
  sideState.focusedSubEntityId = null;
  sideState.focusedSubShowSubs = false;
  sideState.expandedDrawerIds = new Set();
  sideState.drawerSubSeedId = null;
  sideState.selectedExternalId = null;
  sideState.focusMode = "overview";
  runtime.animateNext = true;
  if (runtime.lastData) draw(runtime.lastData);
  notifyDirectViewState();
}

/**
 * S3 · 原位抽屉式套盒展开/收起：不跳出当前母机构画布，在原点击位置平滑撑开或合上该部门的内部下辖抽屉。
 * @param {number} id 含下辖的部门实体 ID
 */
function toggleDrawer(id) {
  const { sideState } = runtime;
  id = runtime.lastModel?.orgById.get(id)?.displayOf ?? id;
  const org = runtime.lastModel?.orgById.get(id);
  if (!org) return;
  sideState.selectedExternalId = null;
  sideState.focusedSubEntityId = null;
  sideState.focusedSubShowSubs = false;
  sideState.autoSelfFromChannel = false;
  const nextDrawers = new Set(sideState.expandedDrawerIds || []);
  if (nextDrawers.has(id)) {
    nextDrawers.delete(id);
    sideState.expandedDrawerIds = nextDrawers;
    sideState.drawerSubSeedId = null;
    if (!nextDrawers.size) {
      sideState.focusMode = "overview";
      sideState.focusClusterSeedId = null;
      sideState.selected = null;
      sideState.focusIds.clear();
      runtime.animateNext = true;
      if (runtime.lastData) draw(runtime.lastData);
      tellParent(null);
      notifyDirectViewState();
      return;
    }
  } else {
    sideState.expandedDrawerIds = new Set([id]);
    sideState.drawerSubSeedId = null;
    sideState.focusMode = "drawer";
    sideState.focusClusterSeedId = id;
    sideState.selected = id;
    sideState.focusIds = new Set([id]);
  }
  runtime.animateNext = true;
  if (runtime.lastData) draw(runtime.lastData);
  openDrawer(runtime.lastModel, org);
  tellParent(sideState.selected);
  notifyDirectViewState();
}

/**
 * 效果 A · 抽屉内单击原位展开：在户部(三司分部)等部门抽屉内单击二级子机构（如「户部勾院」「户部凭由司」）时，
 * 绝不直接跳去蓝色外部上级框独立聚焦视图，而是留在母机构画布内原位仅亮出「本司完整并分流带 + 真实薄父壳」，
 * 下方兄弟叠卡照常守候；若该子机构无并分演变则仅选中查详情；双击才进入蓝色独立聚焦视图。
 * @param {number} id 抽屉内部的二级子机构实体 ID
 */
function inspectDrawerSubItem(id) {
  const { sideState } = runtime;
  id = runtime.lastModel?.orgById.get(id)?.displayOf ?? id;
  const org = runtime.lastModel?.orgById.get(id);
  if (!org) return;
  sideState.selectedExternalId = null;
  sideState.focusedSubEntityId = null;
  sideState.focusedSubShowSubs = false;
  sideState.autoSelfFromChannel = false;
  sideState.focusMode = "drawer";
  if (sideState.drawerSubSeedId === id) {
    sideState.drawerSubSeedId = null;
    const hostId = [...(sideState.expandedDrawerIds || [])][0] ?? null;
    sideState.selected = hostId;
    sideState.focusIds = new Set(hostId != null ? [hostId] : []);
  } else {
    sideState.drawerSubSeedId = id;
    sideState.selected = id;
    sideState.focusIds = new Set([id]);
  }
  runtime.animateNext = true;
  if (runtime.lastData) draw(runtime.lastData);
  const activeOrg = sideState.selected != null ? runtime.lastModel?.orgById.get(sideState.selected) : null;
  if (activeOrg) openDrawer(runtime.lastModel, activeOrg);
  tellParent(sideState.selected);
  notifyDirectViewState();
}

/**
 * 收起抽屉内二级子机构的原位跨部流带，平滑退回当前打开部门的完整抽屉列表（如回到户部 8 司）。
 */
function clearDrawerSubSeed() {
  const { sideState } = runtime;
  sideState.drawerSubSeedId = null;
  sideState.focusedSubEntityId = null;
  sideState.focusedSubShowSubs = false;
  const hostId = [...(sideState.expandedDrawerIds || [])][0] ?? null;
  sideState.focusMode = hostId != null ? "drawer" : "overview";
  sideState.selected = hostId;
  sideState.focusIds = new Set(hostId != null ? [hostId] : []);
  runtime.animateNext = true;
  if (runtime.lastData) draw(runtime.lastData);
  const hostOrg = hostId != null ? runtime.lastModel?.orgById.get(hostId) : null;
  if (hostOrg) openDrawer(runtime.lastModel, hostOrg);
  tellParent(hostId);
  notifyDirectViewState();
}

/**
 * 抽屉内双击进入独立聚焦详图：保留抽屉返回锚点，500ms 二维 FLIP 平滑切入该子机构自身的完整蓝色外框独立聚焦视图。
 * @param {number} id 抽屉内部的二级子机构实体 ID
 */
function focusDrawerSubItem(id) {
  const { sideState } = runtime;
  id = runtime.lastModel?.orgById.get(id)?.displayOf ?? id;
  const org = runtime.lastModel?.orgById.get(id);
  if (!org) return;
  sideState.selectedExternalId = null;
  sideState.focusedSubEntityId = id;
  sideState.focusedSubShowSubs = false;
  sideState.drawerSubSeedId = id;
  sideState.selected = id;
  sideState.focusIds = new Set([id]);
  resetZoom(false);
  runtime.animateNext = true;
  if (runtime.lastData) draw(runtime.lastData);
  openDrawer(runtime.lastModel, org);
  tellParent(id);
  notifyDirectViewState();
}

/**
 * S2/S3 · 簇内锁屏看详情：单击当前已展开焦点舱或抽屉内的成员框时：
 * - 若大型抽屉内正聚焦某二级子项且用户点了抽屉外框本身：先退回抽屉内全览；
 * - 若点的是当前唯一高亮框：丝滑收起回 S0 辖属全览态；
 * - 若点的是同舱内另一关联框：锁住几何不重排、不跳画布，仅切换高亮框与左栏史料详情。
 * @param {number} id 点击的焦点舱内实体 ID
 */
function clickInFocusCluster(id) {
  const { sideState } = runtime;
  id = runtime.lastModel?.orgById.get(id)?.displayOf ?? id;
  if (sideState.expandedDrawerIds?.has(id) && sideState.drawerSubSeedId != null) {
    const org = runtime.lastModel?.orgById.get(id);
    sideState.drawerSubSeedId = null;
    sideState.selected = id;
    sideState.focusIds = new Set([id]);
    runtime.animateNext = true;
    if (runtime.lastData) draw(runtime.lastData);
    if (org) openDrawer(runtime.lastModel, org);
    tellParent(id);
    notifyDirectViewState();
    return;
  }
  if (sideState.selected === id) {
    if (sideState.focusMode === "overview" || sideState.expandedOverviewClusterKey != null || sideState.drawerSubSeedId != null) {
      sideState.selected = null;
      sideState.focusIds.clear();
      applySideFocus();
      tellParent(null);
      notifyDirectViewState();
      return;
    }
    clearSelection();
    return;
  }
  const org = runtime.lastModel?.orgById.get(id);
  sideState.selectedExternalId = null;
  sideState.selected = id;
  sideState.focusIds = new Set([id]);
  applySideFocus();
  if (org) openDrawer(runtime.lastModel, org);
  tellParent(id);
  notifyDirectViewState();
}

/**
 * 选中指定机构（兼容左栏搜索、检核单定位及宿主消息联动）：
 * - 若目标为根机构本体：进入 S1 本体精读态；
 * - 若目标已处于当前展开的 S2 焦点舱内：执行簇内锁屏切换详情，不触发画布重排；
 * - 否则：以该目标为种子进入 S2 同层原位聚焦态。
 */
function selectOrg(id, { restoring = false, toggle = false, preserve = false } = {}) {
  const { directState, sideState } = runtime;
  sideState.selectedExternalId = null;
  if (!preserve) directState.ctxExpanded = false;
  id = runtime.lastModel?.orgById.get(id)?.displayOf ?? id;
  const org = runtime.lastModel?.orgById.get(id);
  if (!org) return;
  if (runtime.layeredState?.activeLayer === "macro" && runtime.layeredState.clusterModel) {
    const clusterKey = runtime.layeredState.clusterModel.clusterKeyOfOrg.get(id);
    const track = clusterKey ? runtime.layeredState.clusterModel.trackByKey.get(clusterKey) : null;
    if (track?.kind === "stacked_cluster") runtime.layeredState.expandedClusterKey = clusterKey;
  }
  if (runtime.renderInfo?.isTrackView) {
    if (sideState.focusedSubEntityId != null) {
      if (runtime.lastRenderedEntityIds?.has(Number(id))) {
        selectRootForDetail(id);
        return;
      }
      sideState.focusedSubEntityId = id;
      sideState.focusedSubShowSubs = false;
      sideState.selected = id;
      sideState.focusIds = new Set([id]);
      resetZoom(false);
      runtime.animateNext = true;
      draw(runtime.lastData);
      openDrawer(runtime.lastModel, org);
      if (!restoring) { tellParent(id); notifyDirectViewState(); }
      return;
    }
    const isRootHit = runtime.ROOT_BAND_IDS?.has(id) || CONFIG.root.includes(org.title);
    if (isRootHit) {
      selectRootForDetail(id);
      return;
    }
    if (!sideState.showSubordinates && runtime.lastRenderedEntityIds?.has(Number(id))) {
      selectRootForDetail(id);
      return;
    }
    sideState.showSubordinates = true;
    focusSubCluster(id);
    return;
  }
  const next = updateFocusSelection({ ids: [...sideState.focusIds], activeId: sideState.selected }, id, { toggle, preserve });
  sideState.focusIds = new Set(next.ids);
  sideState.selected = next.activeId;
  if (sideState.selected != null) revealOrg(runtime.lastModel.orgById.get(sideState.selected));
  resetZoom(false);
  runtime.animateNext = true;
  draw(runtime.lastData);
  if (sideState.selected != null) openDrawer(runtime.lastModel, runtime.lastModel.orgById.get(sideState.selected));
  if (!restoring) { tellParent(sideState.selected); notifyDirectViewState(); }
}

/**
 * 第 1 层 -> 第 2 层：原地一次展开指定外部去向簇（零二次折叠）。
 * @param {string} clusterKey 簇唯一键
 */
function expandCluster(clusterKey) {
  if (!runtime.layeredState || !clusterKey) return;
  runtime.layeredState.expandedClusterKey = clusterKey;
  resetZoom(false);
  runtime.animateNext = false;
  if (runtime.lastData) draw(runtime.lastData);
  notifyDirectViewState();
}

/**
 * 第 2 层 -> 第 1 层：收起当前展开簇，回到根机构宏观聚合视图。
 */
function collapseCluster() {
  if (!runtime.layeredState || runtime.layeredState.expandedClusterKey == null) return;
  runtime.layeredState.expandedClusterKey = null;
  resetZoom(false);
  runtime.animateNext = false;
  if (runtime.lastData) draw(runtime.lastData);
  notifyDirectViewState();
}

/**
 * 第 2 层（或单条带） -> 第 3 层：钻取进入指定下级机构的单机构详图。
 * 嵌入模式通过 `evolution:navigate-root` 通知宿主切换根机构并压入面包屑栈；独立页直接跳转 URL。
 * @param {number} entityId 目标机构 ID
 * @param {string|null} [fromClusterKey=null] 来源展开簇键
 * @param {string|null} [fromClusterLabel=null] 来源展开簇展示名
 */
function drillToDetail(entityId, fromClusterKey = null, fromClusterLabel = null) {
  const id = Number(entityId);
  if (!Number.isSafeInteger(id) || id <= 0) return;
  const directCount = runtime.layeredState?.clusterModel?.directCount ?? null;
  if (runtime.EMBED) {
    window.parent.postMessage({
      type: "evolution:navigate-root",
      action: "drill",
      entityId: id,
      fromClusterKey: fromClusterKey || null,
      fromClusterLabel: fromClusterLabel || null,
      fromDirectCount: directCount,
    }, window.location.origin);
    return;
  }
  const dest = new URL(window.location.href);
  dest.searchParams.set("entity", String(id));
  window.location.href = dest.href;
}

/**
 * 从顶部面包屑栏返回指定上游祖先机构（可选同时恢复其第 2 层簇展开态）。
 * @param {number} crumbIndex 面包屑路径下标
 * @param {string|null} [expandedClusterKey=null] 返回后是否自动展开对应簇
 */
function returnToCrumb(crumbIndex, expandedClusterKey = null) {
  const trail = runtime.layeredState?.breadcrumbTrail || [];
  const step = trail[crumbIndex];
  if (!step || !Number.isSafeInteger(Number(step.entityId))) return;
  if (runtime.EMBED) {
    window.parent.postMessage({
      type: "evolution:navigate-root",
      action: "return",
      entityId: Number(step.entityId),
      crumbIndex,
      expandedClusterKey: expandedClusterKey || null,
    }, window.location.origin);
    return;
  }
  const dest = new URL(window.location.href);
  dest.searchParams.set("entity", String(step.entityId));
  window.location.href = dest.href;
}

if (document.getElementById("side-panel")) {
  const { sideState, directState } = runtime;
  for (const button of document.querySelectorAll("#side-panel [data-fold]")) {
    button.addEventListener("click", () => button.closest(".side-section").classList.toggle("is-folded"));
  }
  document.addEventListener("evolution:select", (event) => {
    if (event.detail.id !== sideState.selected) selectOrg(event.detail.id);
  });
  window.addEventListener("message", (event) => {
    if (!runtime.EMBED || event.source !== window.parent || event.data?.type !== "evolution:axis") return;
    const { left, right } = event.data;
    if (!(right > left)) return;
    if (runtime.EMBED_AXIS && Math.abs(runtime.EMBED_AXIS.left - left) < 0.5 && Math.abs(runtime.EMBED_AXIS.right - right) < 0.5) return;
    runtime.EMBED_AXIS = { left, right };
    if (runtime.lastData) draw(runtime.lastData);
  });
  window.addEventListener("message", (event) => {
    if (!runtime.EMBED || event.source !== window.parent || event.origin !== window.location.origin || event.data?.type !== "evolution:select") return;
    const id = event.data.id ?? null;
    if (id === sideState.selected && (event.data.preserveFocus || event.data.restoring || sideState.focusIds.size === 1)) return;
    if (id != null && id === sideState.selectedExternalId) return;
    if (id == null || !runtime.lastModel?.orgById.has(id)) {
      const isKnownExternal = id != null && (
        (runtime.lastModel?.externalParents || []).some((ep) => ep.id === id)
        || (runtime.lastData?.externalOrgs || []).some((o) => o.id === id)
        || (runtime.lastData?.allOrgs || []).some((o) => o.id === id)
        || Boolean(svg.node()?.querySelector(`.external-sleeve[data-external-id="${id}"], .root-terminal-sleeve[data-external-id="${id}"]`))
      );
      if (isKnownExternal) {
        sideState.focusIds.clear();
        sideState.selected = null;
        sideState.selectedExternalId = id;
        applySideFocus();
        return;
      }
      if (sideState.selected != null || sideState.selectedExternalId != null || sideState.focusMode !== "overview") clearSelection();
      return;
    }
    selectOrg(id, { restoring: event.data.restoring === true, preserve: event.data.preserveFocus === true });
  });
  window.addEventListener("message", event => {
    if (!runtime.EMBED || event.source !== window.parent || event.origin !== window.location.origin || event.data?.type !== "evolution:toggle-undated") return;
    directState.showUndated = !directState.showUndated;
    runtime.animateNext = true; draw(runtime.lastData); notifyDirectViewState();
  });
  window.addEventListener("message", restoreDirectViewState);
  window.addEventListener("message", (event) => {
    if (!runtime.EMBED || event.source !== window.parent || event.origin !== window.location.origin || event.data?.type !== "evolution:breadcrumb") return;
    if (!runtime.layeredState) return;
    runtime.layeredState.breadcrumbTrail = Array.isArray(event.data.trail) ? event.data.trail : [];
    if (Object.prototype.hasOwnProperty.call(event.data, "initialExpandedClusterKey")) {
      runtime.layeredState.expandedClusterKey = typeof event.data.initialExpandedClusterKey === "string" && event.data.initialExpandedClusterKey
        ? event.data.initialExpandedClusterKey
        : null;
    }
    if (runtime.lastData) draw(runtime.lastData);
  });
  for (const id of ["side-timeline", "side-detail"]) {
    const host = document.getElementById(id);
    const evidenceAt = (target) => {
      const row = target.closest?.("[data-timepoint-id], [data-relation-id]");
      const tp = Number(row?.dataset.timepointId), rel = Number(row?.dataset.relationId);
      return row ? { timepointIds: Number.isSafeInteger(tp) && tp ? [tp] : [], relationIds: Number.isSafeInteger(rel) && rel ? [rel] : [] } : null;
    };
    host?.addEventListener("mouseover", (event) => { runtime.HOVER_LINKED_EVENT = evidenceAt(event.target); applyLinkedMarks(); });
    host?.addEventListener("mouseleave", () => { runtime.HOVER_LINKED_EVENT = null; applyLinkedMarks(); });
    host?.addEventListener("click", (event) => { const hit = evidenceAt(event.target); if (hit) { runtime.LINKED_EVENT = hit; applyLinkedMarks(); highlightSideTimeline(hit); } });
  }
  window.addEventListener("message", (event) => {
    if (!runtime.EMBED || event.source !== window.parent || event.origin !== window.location.origin) return;
    const type = event.data?.type;
    if (type !== "evolution:event-highlight" && type !== "evolution:event-focus") return;
    const evidence = { timepointIds: event.data.timepointIds || [], relationIds: event.data.relationIds || [], year: event.data.year ?? null };
    const empty = !evidence.timepointIds.length && !evidence.relationIds.length;
    if (type === "evolution:event-focus") runtime.LINKED_EVENT = empty ? null : evidence;
    else runtime.HOVER_LINKED_EVENT = empty ? null : evidence;
    applyLinkedMarks();
  });
  svg.node().addEventListener("click", (event) => {
    const controls = ".band, .tv-drill-pill, .direct-toggles, .top-event-notes, .history-host, .history-brush, .phase-name, .phase-sub, .staff-row, .layered-cluster-card, .layered-drill-btn, .expanded-bay-collapse, .external-sleeve, .root-terminal-sleeve, .external-sleeve-drill, [role=button]";
    if (event.defaultPrevented || performance.now() < runtime.ignoreBlankClickUntil || event.composedPath().some((node) => node.matches?.(controls))) return;
    if (sideState.selected != null || sideState.selectedExternalId != null || sideState.focusedSubEntityId != null || sideState.focusMode !== "overview") clearSelection();
  });
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && (sideState.selected != null || sideState.selectedExternalId != null || sideState.focusedSubEntityId != null || sideState.focusMode !== "overview") && !event.target.closest?.("input, textarea, select")) clearSelection();
  });
  const results = document.getElementById("side-results");
  document.getElementById("side-search").addEventListener("input", (event) => {
    const query = event.target.value.trim();
    sideState.query = query;
    sideState.matches = new Set();
    if (!query || !runtime.lastData) { results.innerHTML = ""; applySideFocus(); return; }
    const titleOf = new Map(runtime.lastData.orgs.map((org) => [org.id, org.title]));
    const hits = new Map();
    for (const org of runtime.lastData.orgs) if (org.title.includes(query)) hits.set(org.id, "");
    for (const post of runtime.lastData.staff) if (post.title.includes(query) && titleOf.has(post.org) && !hits.has(post.org)) hits.set(post.org, t("evolution.search.staff", { post: post.title }));
    sideState.matches = new Set(hits.keys());
    const drawn = new Set([...svg.node().querySelectorAll(".band[data-entity-id]")].map((node) => Number(node.getAttribute("data-entity-id"))));
    for (const org of runtime.lastData.orgs) if (runtime.TRUNK_ROOT_TITLES.includes(org.title)) drawn.add(org.id);
    results.innerHTML = [...hits].slice(0, 60).map(([id, why]) => `<button type="button" data-id="${id}">${escapeHtml(titleOf.get(id))}<small>${escapeHtml([why, drawn.has(id) ? "" : t("evolution.search.collapsed")].filter(Boolean).join(" · "))}</small></button>`).join("")
      || `<p class="muted">${t("evolution.search.empty")}</p>`;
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
    if (sideState.expandAll) sideState.showSubordinates = true;
    expandButton.classList.toggle("is-on", sideState.expandAll);
    expandButton.textContent = sideState.expandAll ? t("evolution.control.collapse") : t("evolution.control.expand");
    if (sideState.expandAll) for (const org of runtime.lastData?.orgs || []) revealDirectExpansion(directState, org.id);
    else {
      directState.expanded.clear();
      for (const id of directState.autoExpanded) directState.collapsed.add(id);
    }
    runtime.animateNext = true;
    draw(runtime.lastData);
    notifyDirectViewState();
  });
  const undatedButton = document.getElementById("side-undated");
  undatedButton.addEventListener("click", () => {
    directState.showUndated = !directState.showUndated;
    undatedButton.classList.toggle("is-on", directState.showUndated);
    runtime.animateNext = true;
    draw(runtime.lastData);
    notifyDirectViewState();
  });
  document.getElementById("side-reset").addEventListener("click", () => {
    resetZoom(false);
    runtime.viewRange = [runtime.START, runtime.END];
    if (runtime.layeredState) runtime.layeredState.expandedClusterKey = null;
    sideState.query = "";
    sideState.matches.clear();
    sideState.showSubordinates = false;
    sideState.focusedSubEntityId = null;
    sideState.focusedSubShowSubs = false;
    sideState.expandAll = false;
    document.getElementById("side-search").value = "";
    results.innerHTML = "";
    clearSelection();
  });
  document.getElementById("side-legend").addEventListener("click", () => { const help = document.querySelector(".chart-help"); help.open = !help.open; });
}

/**
 * 执行带可选 FLIP 平滑几何过渡动画的完整沿革图重绘入口。
 * @param {object} data 沿革数据对象
 */
function draw(data) {
  runtime.lastData = data;
  clearTimeout(runtime.hoverAnimTimer);
  const info = runtime.renderInfo;
  const animate = runtime.animateNext && info && !info.isTrackView && runtime.zoom.k === 1 && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  runtime.animateNext = false;
  const viewBoxY = Number((svg.node().getAttribute?.("viewBox") || "0 0").trim().split(/[\s,]+/)[1]) || 0;
  const prev = animate ? { ...info, rows: new Map([...info.rows].map(([id, row]) => [id, { ...row }])), scale: currentScale(), viewBoxY } : null;
  if (prev) {
    // 从当前帧捕获纵向位置，包含悬停挪行和未结束的过渡；快速换焦点不退回旧基准。
    const inverse = info.root.getCTM()?.inverse();
    const previousBands = new Map();
    for (const node of info.root.querySelectorAll(".band[data-entity-id]")) {
      const id = Number(node.getAttribute("data-entity-id"));
      if (!previousBands.has(id)) previousBands.set(id, node);
    }
    for (const [id, row] of prev.rows) {
      const node = previousBands.get(id);
      if (!node || node.classList.contains("parent-ribbon-body") || !inverse) continue;
      const matrix = inverse.multiply(node.getCTM());
      row.y = new DOMPoint(0, row.y).matrixTransform(matrix).y;
    }
    const body = info.root.querySelector(".parent-ribbon-body");
    if (body) { try { const box = body.getBBox(); prev.rootBody = { y: box.y, height: box.height }; } catch { /* 隐藏容器无几何 */ } }
  }
  // Capture the on-screen CSS transition position before disabling hover
  // transitions; removing the class first snaps computed transforms to their end.
  svg.node().classList.remove("hover-anim");
  drawNow(data);
  if (prev) flipFrom(prev);
}
// 当前一屏缩放比例：样式宽 ÷ 画布宽
/**
 * 计算 SVG 元素当前 CSS 渲染像素宽度相对于逻辑属性宽度的缩放比例。
 * @returns {number} 当前屏幕缩放比
 */
function currentScale() {
  const node = svg.node();
  const css = parseFloat(node.style.width);
  return css && +node.getAttribute("width") ? css / +node.getAttribute("width") : 1;
}

/**
 * 对比重绘前后两帧色带、分组框与标签几何快照，执行读写分离的 D3 FLIP 平滑位移动画。
 * @param {object|null} prev 重绘前捕获的几何快照
 */
function flipFrom(prev) {
  const info = runtime.renderInfo;
  if (!info || !prev) return;
  // drawNow restores selection highlighting and may re-enable hover CSS
  // transitions. Disable them again before D3 writes its FLIP start matrix:
  // otherwise CSS animates that matrix too and the two transitions compete.
  clearTimeout(runtime.hoverAnimTimer);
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
    for (let org = runtime.lastModel?.orgById.get(id); org && !seen.has(org.id); org = runtime.directParentOf?.(org)) {
      seen.add(org.id);
      if (prev.rows.has(org.id)) return { y: prev.rows.get(org.id).y, fresh: true };
    }
    return null;
  };
  const rootInverse = info.root.getCTM()?.inverse();
  const DURATION = 420;
  runtime.flipUntil = performance.now() + DURATION + 40;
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
          if (!from && id != null) {
            const seen = new Set();
            for (let org = runtime.directParentOf?.(runtime.lastModel?.orgById.get(id)); org && !seen.has(org.id) && !from; org = runtime.directParentOf?.(org)) { seen.add(org.id); from = prev.fans.get(org.id); }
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
  const history = svg.node().querySelector(".history-host");
  if (history) animations.push(() => animate(history, c * prev.axisY - info.axisY * c, false));
  for (const startAnimation of animations) startAnimation();
}
const FOCUS_ZOOM_MAX = 2.5;   // 焦点区域至多放大 2.5 倍
const CTX_MAX = 12;            // 聚焦时上下文行至多 12 高：够写小字，不与焦点抢空间
/**
 * 计算自适应聚焦字号倍率与局部时间拉伸参数，完成正式帧 SVG 绘制与状态上报。
 * @param {object} data 沿革数据对象
 */
function drawNow(data) {
  const scroll = document.getElementById("chart-scroll");
  const canvas = document.getElementById("chart-canvas-wrap") || scroll;
  const node = svg.node();
  runtime.FOCUS_ZOOM = 1;
  runtime.ALL_ROW_EXTRA = 0;
  runtime.CTX_ROW = 4;
  runtime.CTX_SUMMARY_LANE = 6;
  const preparedContext = { model: prepareBase(data) };
  preparedContext.parentOf = createDisplayParentResolver(preparedContext.model.orgs);
  if (!runtime.FIT_SCREEN || canvas.clientWidth < 50 || window.innerHeight < 50) { render(data, null, { preparedContext }); return; }
  // 在清空旧 SVG 尺寸前采集真实屏幕坐标快照，保证跨缩放倍率（如 0.72 -> 1.0）三阶段 FLIP 零跳变
  if (typeof capturePendingTrackSnapshot === "function") capturePendingTrackSnapshot(node);
  node.style.width = "";
  node.style.height = "";
  // 内层绘图区的 clientWidth 已扣除纵向滚动条，面包屑所在的外层没有。
  const availW = canvas.clientWidth;
  const crumb = document.getElementById("evolution-breadcrumb");
  let crumbH = crumb && crumb !== scroll && !crumb.hidden ? (crumb.getBoundingClientRect?.().height || 0) : 0;
  const checker = document.getElementById("evolution-data-checker");
  const rawCheckerH = checker && checker !== scroll && !checker.hidden ? (checker.getBoundingClientRect?.().height || 0) : 0;
  const checkerH = rawCheckerH > 0 ? Math.ceil(rawCheckerH + 10) : 0;
  let availH = Math.max(260, window.innerHeight - scroll.getBoundingClientRect().top - crumbH - checkerH - 4);
  if (!runtime.EMBED_AXIS || runtime.sideState.selected != null) runtime.EMBED_SCALE = 1;
  const baseW = runtime.EMBED_AXIS ? availW / runtime.EMBED_SCALE : runtime.layeredState ? availW : Math.max(1100, availW);
  let finalWidth = baseW;
  const measure = (width) => { finalWidth = width; return render(data, width, { measureOnly: true, preparedContext }); };
  let metrics = measure(baseW);
  if (metrics.usesBreadcrumb && crumbH === 0) {
    crumbH = 36;
    availH = Math.max(260, window.innerHeight - scroll.getBoundingClientRect().top - crumbH - checkerH - 4);
  }
  const h = metrics.height;
  if (h > availH && !runtime.EMBED_AXIS && !metrics.selected && !runtime.layeredState) metrics = measure(Math.max(1100, Math.round(h * availW / availH)));
  if (metrics.selected && (runtime.FOCUS_ROW_COUNT || runtime.CTX_ROWS.length)) {
    const limit = availH * baseW / availW;
    const base = metrics.height;
    const grow = (c) => d3.sum(runtime.CTX_ROWS, (nat) => Math.min(c, nat) - Math.min(4, nat));
    const k = runtime.FOCUS_NAT ? Math.max(1, Math.min(FOCUS_ZOOM_MAX, 1 + (limit - base) / runtime.FOCUS_NAT)) : 1;
    const room = limit - base - runtime.FOCUS_NAT * (k - 1);
    let ctx = 4;
    for (let c = k < FOCUS_ZOOM_MAX && runtime.FOCUS_NAT ? CTX_MAX : ROW2; c >= 4; c -= 0.5) if (grow(c) <= room) { ctx = c; break; }
    const left = room - grow(ctx);
    const all = ctx >= ROW2 && left > 0 ? Math.min(12, Math.floor(left / (runtime.CTX_ROWS.length + runtime.FOCUS_ROW_COUNT) * 2) / 2) : 0;
    if (ctx > 4 || k > 1 || all > 0) { runtime.CTX_ROW = ctx; runtime.FOCUS_ZOOM = k; runtime.ALL_ROW_EXTRA = all; metrics = measure(baseW); }
    const spare = limit - metrics.height;
    if (runtime.CTX_LANE_COUNT && spare > 2) {
      runtime.CTX_SUMMARY_LANE = Math.min(16, 6 + Math.floor((spare / runtime.CTX_LANE_COUNT) * 2) / 2);
      metrics = measure(baseW);
    }
  }
  if (runtime.EMBED_AXIS) {
    // 优先一屏完整装下（包括第 2 层展开态）；仅在超大簇需缩到 0.72 以下时保底可读字号并允许纵向滚动
    const minScale = runtime.layeredScrollOverflow || runtime.layeredState?.activeLayer === "detail" ? 0.72 : 0.25;
    for (let i = 0; i < 4; i += 1) {
      const target = Math.max(minScale, Math.min(1, availH / metrics.height));
      if (Math.abs(target - runtime.EMBED_SCALE) < 0.002) break;
      runtime.EMBED_SCALE = target;
      metrics = measure(availW / runtime.EMBED_SCALE);
    }
    finalWidth = availW / runtime.EMBED_SCALE;
  }
  render(data, finalWidth, { preparedContext, viewportHeight: runtime.EMBED_AXIS ? availH / runtime.EMBED_SCALE : 0, deferFlip: true });
  if (runtime.EMBED && runtime.lastCaseMessage
    && ((runtime.SHOWN_START != null && runtime.SHOWN_START !== runtime.lastSentStart)
      || (runtime.SHOWN_END != null && runtime.SHOWN_END !== runtime.lastSentEnd))) {
    runtime.lastSentStart = runtime.SHOWN_START;
    runtime.lastSentEnd = runtime.SHOWN_END;
    runtime.lastWarpKey = "";
    window.parent.postMessage({
      ...runtime.lastCaseMessage,
      ...(runtime.SHOWN_START != null ? { start: runtime.SHOWN_START } : {}),
      ...(runtime.SHOWN_END != null ? { end: runtime.SHOWN_END } : {}),
    }, window.location.origin);
  }
  const w = +node.getAttribute("width"), h2 = +node.getAttribute("height");
  const scale = runtime.layeredState ? availW / w
    : runtime.EMBED_AXIS ? Math.min(runtime.EMBED_SCALE, availW / w) : Math.min(availW / w, availH / h2, 1);
  node.style.width = `${Math.floor(w * scale)}px`;
  node.style.height = `${Math.floor(h2 * scale)}px`;
  node.style.maxWidth = "100%";
  // 在最终 CSS 宽高与视口缩放落盘后立刻触发屏幕空间 FLIP 与连续 warp 插值
  if (typeof flushPendingTrackFlip === "function") flushPendingTrackFlip();
  if (runtime.EMBED && !runtime.trackWarpTweenActive) {
    const key = JSON.stringify(runtime.CURRENT_WARP);
    if (key !== runtime.lastWarpKey) { runtime.lastWarpKey = key; window.parent.postMessage({ type: "evolution:warp", warp: runtime.CURRENT_WARP }, "*"); }
  }
  if (runtime.EMBED) window.parent.postMessage({ type: "evolution:undated-state",
    rootId: runtime.lastCaseMessage?.rootId ?? runtime.lastModel?.orgByTitle.get(runtime.config.root[0])?.id,
    available: Boolean(runtime.directState.undatedHidden.length || runtime.directState.undatedShown),
    shown: Boolean(runtime.directState.undatedShown),
  }, window.location.origin);
}

let standaloneChangeRecords;
let standaloneChangeData;

/**
 * 在正式绘制画布前挂载「绘前数据一致性检核」顶部栏与一键人工校订抽屉。
 * 存在 error 级冲突时默认展开检核单，便于人工在读图前介入核查并一键直达右栏关系/辞典校订器。
 */
function renderPreDrawDataChecker(report, data) {
  const host = document.getElementById("evolution-data-checker");
  if (!host) return;
  const rawTotal = report?.summary?.total || 0;
  if (!rawTotal) {
    host.hidden = true;
    host.innerHTML = "";
    return;
  }
  host.hidden = false;
  const orgTitleOf = (id) => data.orgs?.find((o) => Number(o.id) === Number(id))?.title
    || data.externalParents?.find((o) => Number(o.id) === Number(id))?.title
    || data.entityTitles?.[id]
    || `#${id}`;

  const adjudicationsById = new Map();
  const computeCounts = () => {
    let errors = 0;
    let warnings = 0;
    let adjudicated = 0;
    for (const it of report.items || []) {
      if (adjudicationsById.has(it.adjudicationKey)) {
        adjudicated += 1;
      } else if (it.severity === "error") {
        errors += 1;
      } else if (it.severity === "warning") {
        warnings += 1;
      }
    }
    return { errors, warnings, total: errors + warnings, adjudicated };
  };

  const initialCounts = computeCounts();
  const state = {
    open: initialCounts.errors > 0,
    filter: "all", // 'all' | 'error' | 'warning' | 'adjudicated'
    activeIdx: -1,
  };

  const highlightMomentOnChart = (item) => {
    const rootSel = runtime.zoomCtx?.root;
    const xScale = runtime.zoomCtx?.x;
    if (!rootSel || typeof xScale !== "function") return;
    rootSel.selectAll("g.evo-checker-guide").remove();
    if (!item || !Number.isFinite(item.moment)) return;
    const px = xScale(item.moment);
    if (!Number.isFinite(px)) return;
    const axisY = runtime.zoomCtx.axisY || 460;
    const color = item.severity === "error" ? "#b53a2d" : "#b87c24";
    const gGuide = rootSel.append("g").attr("class", "evo-checker-guide").style("pointer-events", "none");
    gGuide.append("rect")
      .attr("x", px - 7).attr("y", 22).attr("width", 14).attr("height", Math.max(40, axisY - 22))
      .attr("fill", color).attr("fill-opacity", 0.1);
    gGuide.append("line")
      .attr("x1", px).attr("y1", 22).attr("x2", px).attr("y2", axisY)
      .attr("stroke", color).attr("stroke-width", 1.5).attr("stroke-dasharray", "4 3");
    gGuide.append("text")
      .attr("x", px + 5).attr("y", 34).attr("font-size", 10.5).attr("font-weight", 600)
      .attr("fill", color).text(`定位：${item.timeLabel}`);
  };

  const inspectIssue = (item, relationId = null, mode = "revise") => {
    const year = Number.isFinite(item.moment) ? Math.floor(item.moment + 1e-6) : null;
    highlightMomentOnChart(item);
    if (item.entityId != null && data.orgs?.some((o) => Number(o.id) === Number(item.entityId))) {
      selectOrg(Number(item.entityId));
    }
    if (runtime.EMBED && window.parent && window.parent !== window) {
      window.parent.postMessage({
        type: "evolution:inspect-issue",
        mode,
        issueId: item.id || "",
        entityId: item.entityId,
        entityTitle: item.entityId != null ? orgTitleOf(item.entityId) : "",
        relatedEntityIds: item.relatedEntityIds || [],
        relationId: relationId != null ? Number(relationId) : null,
        relationIds: item.relationIds || [],
        timepointIds: item.timepointIds || [],
        year,
        severity: item.severity || "",
        rule: item.rule || "",
        ruleCode: item.ruleCode || "",
        ruleLabel: item.ruleLabel || "",
        timeLabel: item.timeLabel || "",
        title: item.title || "",
        detail: item.detail || "",
      }, window.location.origin);
    } else if (item.entityId != null && runtime.lastModel) {
      const targetOrg = runtime.lastModel.orgById.get(Number(item.entityId));
      if (targetOrg) openDrawer(runtime.lastModel, targetOrg, { notify: false });
    }
  };

  const paint = () => {
    const { errors, warnings, total, adjudicated } = computeCounts();
    const visibleItems = (report.items || []).filter((it) => {
      const isAdj = adjudicationsById.has(it.adjudicationKey);
      if (state.filter === "adjudicated") return isAdj;
      if (isAdj) return false;
      return state.filter === "all" || it.severity === state.filter;
    });
    const barCls = `evo-checker-bar${errors > 0 ? " has-error" : ""}${state.open ? "" : " is-collapsed"}`;
    let html = `<div class="${barCls}">`
      + `<span class="evo-checker-title">${errors > 0 ? "⚠" : "△"} 绘前数据检核</span>`
      + `<button type="button" class="evo-checker-pill${state.filter === "all" ? " is-active" : ""}" data-filter="all">待处理 ${total}</button>`
      + (errors > 0 ? `<button type="button" class="evo-checker-pill is-error${state.filter === "error" ? " is-active" : ""}" data-filter="error">冲突 ${errors}</button>` : "")
      + (warnings > 0 ? `<button type="button" class="evo-checker-pill is-warning${state.filter === "warning" ? " is-active" : ""}" data-filter="warning">待核 ${warnings}</button>` : "")
      + (adjudicated > 0 ? `<button type="button" class="evo-checker-pill is-adjudicated${state.filter === "adjudicated" ? " is-active" : ""}" data-filter="adjudicated">已核·史料未载 ${adjudicated}</button>` : "")
      + `<span class="evo-checker-hint">悬停条目可在上方演变图高亮对应时刻，点按钮可交右侧代理核查或标记史料未载</span>`
      + `<span class="evo-checker-spacer"></span>`
      + `<button type="button" class="evo-checker-toggle" data-toggle-open>${state.open ? "收起检核单 ▾" : `展开检核单 (${total}${adjudicated > 0 ? `+${adjudicated}已核` : ""}) ▴`}</button>`
      + `</div>`;

    if (state.open) {
      html += `<div class="evo-checker-drawer">`;
      visibleItems.forEach((it) => {
        const idx = report.items.indexOf(it);
        const adj = adjudicationsById.get(it.adjudicationKey);
        if (adj) {
          const srcs = (adj.checked_sources || []).map((s) => `<li>${escapeHtml(s)}</li>`).join("");
          html += `<article class="evo-checker-item sev-adjudicated${state.activeIdx === idx ? " is-active-inspect" : ""}" data-card-idx="${idx}">`
            + `<div class="evo-checker-item-head">`
            + `<span class="evo-checker-sev sev-adjudicated">已核 · ${escapeHtml(adj.status_label || "史料未载")}</span>`
            + `<span class="evo-checker-time">${escapeHtml(it.timeLabel)}</span>`
            + `<span class="evo-checker-rule">${escapeHtml(it.ruleCode ? `${it.ruleCode} · ${it.ruleLabel}` : it.ruleLabel)}</span>`
            + `<span class="evo-checker-headline">${escapeHtml(adj.title || it.title)}</span>`
            + `</div>`
            + `<p class="evo-checker-detail">${escapeHtml(adj.reason)}</p>`
            + (srcs ? `<ul class="evo-checker-adj-sources">${srcs}</ul>` : "")
            + `<div class="evo-checker-actions">`
            + (it.entityId != null ? `<button type="button" class="evo-checker-act" data-idx="${idx}" data-ent="1">聚焦「${escapeHtml(orgTitleOf(it.entityId))}」</button>` : "")
            + `<button type="button" class="evo-checker-act" data-reopen-id="${escapeHtml(adj.issue_id)}">撤销「史料未载」标记</button>`
            + `</div>`
            + `</article>`;
          return;
        }
        const hasRels = (it.relationIds || []).length > 0;
        const relBtns = (it.relationIds || []).slice(0, 4).map((rid) => (
          `<button type="button" class="evo-checker-act is-primary" data-idx="${idx}" data-rel="${rid}">✎ 校订关系 R${rid}</button>`
        )).join("");
        const tpLabel = (it.timepointIds || []).slice(0, 3).map((id) => `T${id}`).join("、") + ((it.timepointIds || []).length > 3 ? "…" : "");
        const tpBtn = (it.timepointIds || []).length
          ? `<button type="button" class="evo-checker-act${hasRels ? "" : " is-primary"}" data-idx="${idx}" data-tp="1">${hasRels ? `定位记载 (${tpLabel})` : `✎ 交代理核查 (${tpLabel})`}</button>`
          : "";
        const entBtn = it.entityId != null
          ? `<button type="button" class="evo-checker-act" data-idx="${idx}" data-ent="1">聚焦「${escapeHtml(orgTitleOf(it.entityId))}」</button>`
          : "";
        html += `<article class="evo-checker-item sev-${it.severity}${state.activeIdx === idx ? " is-active-inspect" : ""}" data-card-idx="${idx}">`
          + `<div class="evo-checker-item-head">`
          + `<span class="evo-checker-sev sev-${it.severity}">${it.severity === "error" ? "冲突" : "待核"}</span>`
          + `<span class="evo-checker-time">${escapeHtml(it.timeLabel)}</span>`
          + `<span class="evo-checker-rule">${escapeHtml(it.ruleCode ? `${it.ruleCode} · ${it.ruleLabel}` : it.ruleLabel)}</span>`
          + `<span class="evo-checker-headline">${escapeHtml(it.title)}</span>`
          + `</div>`
          + `<p class="evo-checker-detail">${escapeHtml(it.detail)}</p>`
          + `<div class="evo-checker-actions">${relBtns}${tpBtn}${entBtn}</div>`
          + `</article>`;
      });
      if (!visibleItems.length) {
        html += `<p class="evo-checker-empty">当前筛选下暂无未处理条目${adjudicated > 0 && state.filter === "all" ? `；另有 ${adjudicated} 条已核定为史料未载` : ""}。</p>`;
      }
      html += `</div>`;
    }
    host.innerHTML = html;

    host.querySelector("[data-toggle-open]")?.addEventListener("click", () => {
      state.open = !state.open;
      if (!state.open) highlightMomentOnChart(null);
      paint();
      if (runtime.lastData) draw(runtime.lastData);
    });
    for (const btn of host.querySelectorAll("[data-filter]")) {
      btn.addEventListener("click", () => {
        const nextFilter = btn.getAttribute("data-filter") || "all";
        const wasOpen = state.open;
        state.filter = nextFilter;
        state.open = true;
        paint();
        if (!wasOpen && runtime.lastData) draw(runtime.lastData);
      });
    }
    for (const btn of host.querySelectorAll("[data-reopen-id]")) {
      btn.addEventListener("click", async () => {
        const iid = btn.getAttribute("data-reopen-id") || "";
        if (!iid) return;
        try {
          const resp = await fetch("/api/agent/revision/adjudications/delete", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ issue_id: iid }),
          });
          if (!resp.ok) return;
          adjudicationsById.delete(iid);
          const nextCounts = computeCounts();
          if (state.filter === "adjudicated" && nextCounts.adjudicated === 0) state.filter = "all";
          paint();
          if (runtime.lastData) draw(runtime.lastData);
        } catch {
          /* ignore */
        }
      });
    }
    for (const card of host.querySelectorAll("[data-card-idx]")) {
      const idx = Number(card.getAttribute("data-card-idx"));
      card.addEventListener("mouseenter", () => highlightMomentOnChart(report.items[idx]));
      card.addEventListener("mouseleave", () => highlightMomentOnChart(state.activeIdx >= 0 ? report.items[state.activeIdx] : null));
    }
    for (const act of host.querySelectorAll("[data-idx]")) {
      act.addEventListener("click", () => {
        const idx = Number(act.getAttribute("data-idx"));
        const item = report.items[idx];
        if (!item) return;
        state.activeIdx = idx;
        paint();
        const relAttr = act.getAttribute("data-rel");
        if (relAttr) {
          inspectIssue(item, Number(relAttr), "revise");
        } else if (act.hasAttribute("data-tp")) {
          inspectIssue(item, null, "revise");
        } else if (item.entityId != null) {
          inspectIssue({ ...item, timepointIds: [] }, null, "focus");
        }
      });
    }
  };

  paint();
  fetch("/api/agent/revision/adjudications", { cache: "no-store" })
    .then((resp) => (resp.ok ? resp.json() : null))
    .then((payload) => {
      const list = Array.isArray(payload?.adjudications) ? payload.adjudications : [];
      if (!list.length) return;
      for (const a of list) {
        if (a?.issue_id) adjudicationsById.set(String(a.issue_id), a);
      }
      const nextCounts = computeCounts();
      const prevOpen = state.open;
      state.open = nextCounts.errors > 0;
      paint();
      if (prevOpen !== state.open && runtime.lastData) draw(runtime.lastData);
    })
    .catch(() => {
      /* 离线静态环境忽略 */
    });
}

onLocaleChange(() => {
  refreshPageLanguage(CONFIG);
  renderLegend();
  if (standaloneChangeRecords) showInstitutionChanges(standaloneChangeRecords, standaloneChangeData);
  const expand = document.getElementById("side-expand");
  if (expand) expand.textContent = runtime.sideState.expandAll ? t("evolution.control.collapse") : t("evolution.control.expand");
  const search = document.getElementById("side-search");
  if (search?.value) search.dispatchEvent(new Event("input"));
  if (runtime.lastData) draw(runtime.lastData);
  const selected = runtime.lastModel?.orgById.get(runtime.sideState.selected);
  if (selected && !runtime.EMBED) openDrawer(runtime.lastModel, selected, { notify: false });
});

renderLegend();
loadTimelineBootstrap({ config: CONFIG, embedded: runtime.EMBED })
  .then(({ data, history }) => { runtime.HISTORY.svg = history.svg; runtime.HISTORY.meta = history.meta; return data; })
  .then((data) => {
    data = projectInstitutionScope(data);
    const changeRecords = recognizeInstitutionChanges(data);
    if (!runtime.EMBED) { standaloneChangeRecords = changeRecords; standaloneChangeData = data; }
    const recognizedChanges = showInstitutionChanges(
      changeRecords,
      data,
      { embedded: runtime.EMBED },
    );
    if (!data.orgs.some(org => CONFIG.root.includes(org.title))) throw new Error(t("evolution.error.missingRoot"));
    trimUnattestedStarts(data);
    const adapted = adaptRelationData(inferLifecycleKinds(expandCollectiveLinks(data, CONFIG.aliases)));
    data = { ...adapted, externalEndpointGroups: buildExternalEndpointGroups(data), allLinks: data.allLinks || data.links, links: adapted.renderLinks };
    data = splitReassignedSegments(data, data.orgs.filter((org) => CONFIG.root.includes(org.title)).map((org) => org.id));
    const askedSelect = new URLSearchParams(window.location.search).get("select");
    const selectedOrg = askedSelect && data.orgs.find((org) => org.title === askedSelect);
    if (selectedOrg) runtime.sideState.selected = selectedOrg.id;
    const rootOrg = CONFIG.root.map((title) => data.orgs.find((org) => org.title === title)).find(Boolean)
      || data.orgs.find((org) => org.scopeRole === "root")
      || null;
    const caseRootId = Number(data.meta?.case?.rootIds?.[0]) || rootOrg?.id || null;
    runtime.lastCaseMessage = { type: "evolution:case", rootId: caseRootId, rootTitle: CONFIG.rootLabel,
      relationEntityIds: institutionRelationCandidates(data), hasConfiguredPhases: CONFIG.hasConfiguredPhases, start: CONFIG.range[0], end: CONFIG.range[1] };
    if (runtime.EMBED) {
      window.parent.postMessage(runtime.lastCaseMessage, window.location.origin);
      if (caseRootId != null && recognizedChanges) {
        window.parent.postMessage({
          type: "evolution:changes",
          rootId: caseRootId,
          rootTitle: CONFIG.rootLabel,
          ...recognizedChanges,
        }, window.location.origin);
      }
    }
    if (runtime.sideState.selected != null) {
      runtime.sideState.focusIds.add(runtime.sideState.selected);
      const isRootInit = rootOrg && runtime.sideState.selected === rootOrg.id;
      if (!isRootInit) {
        runtime.sideState.showSubordinates = true;
        runtime.sideState.focusMode = "peer";
        runtime.sideState.focusClusterSeedId = runtime.sideState.selected;
      } else {
        runtime.sideState.focusMode = "overview";
        runtime.sideState.focusClusterSeedId = null;
      }
    }
    // 绘前数据一致性检核：在进入 draw(data) 绘图之前先运行规则检查并生成人工校订入口
    const preDrawReport = checkEvolutionData(data);
    renderPreDrawDataChecker(preDrawReport, data);
    draw(data);
    notifyDirectViewState(true);
    if (!CONFIG.hasConfiguredPhases && rootOrg) {
      const controller = new AbortController();
      let requestSerial = 0;
      const applyResult = result => {
        const applied = applyPhaseResponse(CONFIG, result, rootOrg.id);
        const disclosure = [result.inputDisclosure, Array.isArray(result.limitations) ? result.limitations.join("；") : result.limitations].filter(Boolean).join("\n");
        runtime.phaseSummaryState = applied ? { status: "ready", error: "", disclosure } : {
          status: "insufficient", error: Array.isArray(result.limitations) ? result.limitations.join("；") : String(result.limitations || t("evolution.phase.insufficientEvidence")), disclosure,
        };
      };
      const onModelResult = event => {
        if (!runtime.EMBED || event.source !== window.parent || event.origin !== window.location.origin
          || event.data?.type !== "evolution:phase-result" || Number(event.data.entityId) !== rootOrg.id) return;
        try {
          applyResult(event.data.result);
          requestSerial += 1;
        } catch (error) {
          runtime.phaseSummaryState = { status: "error", error: error.message };
        }
        draw(data);
      };
      window.addEventListener("message", onModelResult);
      window.addEventListener("pagehide", () => {
        controller.abort(); window.removeEventListener("message", onModelResult);
      }, { once: true });
      const readOrGeneratePhases = async (allowGeneration = false) => {
        if (runtime.phaseSummaryState.status === "loading") return;
        const serial = ++requestSerial;
        const previousPhaseState = JSON.stringify(runtime.phaseSummaryState);
        runtime.phaseSummaryState = { status: allowGeneration ? "loading" : "idle", error: "" };
        if (allowGeneration || JSON.stringify(runtime.phaseSummaryState) !== previousPhaseState) draw(data);
        const pendingPhaseState = JSON.stringify(runtime.phaseSummaryState);
        let phaseGeometryChanged = false;
        try {
          const result = await loadPhaseSummary(rootOrg.id, {
            allowGeneration,
            signal: controller.signal,
            onProgress: progress => {
              if (controller.signal.aborted || serial !== requestSerial || runtime.phaseSummaryState.status !== "loading") return;
              const progressLabel = phaseProgressLabel(progress);
              if (runtime.phaseSummaryState.progressLabel !== progressLabel) {
                runtime.phaseSummaryState = { ...runtime.phaseSummaryState, progressLabel };
                draw(data);
              }
            },
          });
          if (controller.signal.aborted || serial !== requestSerial) return;
          if (result.status === "ready") { applyResult(result); phaseGeometryChanged = true; }
          else runtime.phaseSummaryState = { status: "idle", error: "" };
        } catch (error) {
          if (controller.signal.aborted || serial !== requestSerial) return;
          runtime.phaseSummaryState = { status: "error", error: error.message };
        }
        if (phaseGeometryChanged || JSON.stringify(runtime.phaseSummaryState) !== pendingPhaseState) draw(data);
      };
      runtime.retryPhaseSummary = () => readOrGeneratePhases(true);
      void readOrGeneratePhases();
    }
    let timer = null;
    const viewport = document.getElementById("chart-canvas-wrap") || document.getElementById("chart-scroll");
    const sizeOf = () => `${viewport.clientWidth}x${window.innerHeight}`;
    let lastSize = sizeOf();
    const onResize = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const now = sizeOf();
        if (now !== lastSize && (runtime.FIT_SCREEN || now.split("x")[0] !== lastSize.split("x")[0])) { lastSize = now; draw(data); }
      }, 150);
    };
    window.addEventListener("resize", onResize);
    if (window.ResizeObserver) new ResizeObserver(onResize).observe(viewport);
  })
  .catch((error) => {
    console.error(error);
    document.getElementById("chart-scroll").innerHTML = `<p style="padding:24px">${escapeHtml(t("evolution.error.load", { message: error.message }))}</p>`;
  });

export {
  tagByOrg, hoverAnim, focusOrg, renderLegend, MAX_ZOOM, clampZoom,
  applyZoom, zoomAt, resetZoom, setViewRange, zoomViewAt, toggleStaff, setDetailChannel,
  drawStaffToggle, applySideFocus, revealOrg, clearSelection, selectOrg, selectExternalEntity,
  draw, currentScale, flipFrom, FOCUS_ZOOM_MAX, CTX_MAX, drawNow,
};
