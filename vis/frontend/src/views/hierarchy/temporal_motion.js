import { t } from "../../text/dict.js";
import * as d3 from "d3";
import { relativeAffineMatrix } from "../../layout/hierarchy_layout.js";
import { svgLocalBounds as elementBounds } from "../../stage/geometry.js";
import { svgElement } from "../../design/tokens.js";
import { momentText, buildSnapshotTransition, resolveTransitionSelection } from "../../domain/transition_model.js";
import { hierarchyAnimationShouldRun } from "../../layout/hierarchy_motion.js";

/**
 * 层级视图跨年/展开几何过渡动画引擎：捕获前后两帧节点与连线的 CTM 矩阵，合成平滑进出场与位移插值。
 */

/**
 * 将 2D 仿射矩阵对象格式化为 SVG `matrix(a b c d e f)` 属性字符串。
 * @param {{ a: number, b: number, c: number, d: number, e: number, f: number }} matrix 仿射矩阵
 * @returns {string} SVG `transform` 字符串
 */
function matrixTransformValue(matrix) {
  return `matrix(${matrix.a} ${matrix.b} ${matrix.c} ${matrix.d} ${matrix.e} ${matrix.f})`;
}

/**
 * 计算层级节点主体图形在给定变换矩阵下的中心坐标。
 * @param {Element} node 机构节点元素
 * @param {object} matrix 相对根画板的仿射矩阵
 * @returns {{ x: number, y: number }} 变换后的中心点坐标
 */
function transformedCenter(node, matrix) {
  const shape = node.querySelector("polygon, rect:not(.dynamic-tree-node-hit-area)");
  const bounds = elementBounds(shape || node);
  if (!bounds) return { x: matrix.e, y: matrix.f };
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  return {
    x: matrix.a * x + matrix.c * y + matrix.e,
    y: matrix.b * x + matrix.d * y + matrix.f,
  };
}

/**
 * 在重绘前捕获主 SVG 内所有可见实体节点及连线的矩阵快照与可选克隆节点。
 * @param {SVGSVGElement} svg 主设计 SVG 根元素
 * @param {{ cloneNodes?: boolean }} [options={}] 是否深克隆旧帧 DOM 以供退场淡出
 * @returns {{ nodes: Map<number, object>, links: Map<string, object> }} 帧几何快照
 */
export function captureHierarchyFrame(svg, { cloneNodes = false } = {}) {
  const nodes = new Map();
  const rootMatrix = svg.getCTM?.();
  svg.querySelectorAll(".dynamic-tree-node[data-entity-id]").forEach((node) => {
    const entityId = Number(node.dataset.entityId);
    const matrix = relativeAffineMatrix(rootMatrix, node.getCTM?.());
    if (!Number.isFinite(entityId) || !matrix) return;
    nodes.set(entityId, {
      entityId,
      node,
      matrix,
      center: transformedCenter(node, matrix),
      cloneSource: cloneNodes ? node : null,
    });
  });
  const links = cloneNodes
    ? [...svg.querySelectorAll(".dynamic-tree-link[data-source-entity-id]")].map((link) => {
      const matrix = relativeAffineMatrix(rootMatrix, link.getCTM?.());
      return matrix ? {
        cloneSource: link,
        matrix,
        sourceId: Number(link.dataset.sourceEntityId),
        targetId: Number(link.dataset.targetEntityId),
      } : null;
    }).filter(Boolean)
    : [];
  return { nodes, links };
}

/**
 * 克隆退场机构节点并内联拷贝其关联的 HTML 职掌锚点内容与样式。
 * @param {object} item 旧帧节点快照项
 * @returns {Element|null} 可独立渲染退场动画的克隆节点
 */
function cloneHierarchyTransitionNode(item) {
  const clone = item?.cloneSource?.cloneNode(true);
  if (!clone) return null;
  // DOM cloning copies the geometry, but not the HTML payload attached to its anchor.
  const anchorSources = [...item.cloneSource.querySelectorAll("[data-inline-duty-anchor]")];
  clone.querySelectorAll("[data-inline-duty-anchor]").forEach((anchor, index) => {
    anchor.__htmlText = anchorSources[index]?.__htmlText;
  });
  clone.querySelectorAll(
    ".node-change-indicator, .composition-detail-button, .dynamic-tree-node-hit-area, title",
  ).forEach((element) => element.remove());
  clone.removeAttribute("role");
  clone.removeAttribute("tabindex");
  clone.removeAttribute("aria-label");
  clone.style.pointerEvents = "none";
  clone.style.visibility = "visible";
  return clone;
}

/**
 * 浅克隆退场上下级连线并固化其旧帧矩阵变换。
 * @param {object} item 旧帧连线快照项
 * @returns {Element|null} 退场连线克隆元素
 */
function cloneHierarchyTransitionLink(item) {
  const clone = item?.cloneSource?.cloneNode(false);
  if (!clone) return null;
  clone.classList.add("hierarchy-transition-old-link");
  clone.setAttribute("transform", matrixTransformValue(item.matrix));
  clone.style.pointerEvents = "none";
  return clone;
}

/**
 * 判断同一节点在前后两帧间的仿射矩阵是否发生超过阈值的可感知位移或缩放。
 * @param {object} previous 旧帧矩阵
 * @param {object} next 新帧矩阵
 * @param {number} [threshold=0.35] 分量绝对差阈值
 * @returns {boolean} 是否发生显著几何变化
 */
function hierarchyMatrixChanged(previous, next, threshold = 0.35) {
  return ["a", "b", "c", "d", "e", "f"]
    .some((key) => Math.abs(previous[key] - next[key]) > threshold);
}

/**
 * 生成父子中心点之间的直角折线过渡 `points` 字符串。
 * @param {{ x: number, y: number }} parent 父节点中心坐标
 * @param {{ x: number, y: number }} child 子节点中心坐标
 * @returns {string} SVG `polyline` 顶点序列字符串
 */
function transitionLinePoints(parent, child) {
  const middleY = (parent.y + child.y) / 2;
  return `${parent.x},${parent.y} ${parent.x},${middleY} ${child.x},${middleY} ${child.x},${child.y}`;
}

/** One animation lifetime per canvas; callbacks read current accessibility preference. */
export function createHierarchyTransition({ isReducedMotion = () => false } = {}) {
  let activeTransitionAnimation = 0;
  let activeTransitionCleanupFrame = null;
  function dispose() {
    activeTransitionAnimation += 1;
    if (activeTransitionCleanupFrame != null) window.cancelAnimationFrame(activeTransitionCleanupFrame);
    activeTransitionCleanupFrame = null;
  }
function cancelHierarchyTransition(svg) {
  activeTransitionAnimation += 1;
  if (activeTransitionCleanupFrame != null) {
    window.cancelAnimationFrame(activeTransitionCleanupFrame);
    activeTransitionCleanupFrame = null;
  }
  d3.select(svg)
    .selectAll(".dynamic-tree-node, .dynamic-tree-link")
    .interrupt("hierarchy-time");
  const previousOverlay = svg.querySelector(".hierarchy-transition-layer");
  if (previousOverlay) {
    d3.select(previousOverlay).selectAll("*").interrupt("hierarchy-time");
    previousOverlay.remove();
  }
}

function playHierarchyTransition(svg, oldFrame, changes) {
  cancelHierarchyTransition(svg);
  const revision = ++activeTransitionAnimation;
  const newFrame = captureHierarchyFrame(svg);
  // 使用捕获几何时的同一个 DOM；编制卡与隐藏基础节点可能共享实体编号。
  if (!oldFrame?.nodes?.size || isReducedMotion()) {
    return;
  }

  // 三阶段过渡：退出 → 直接平移 → 新内容出现。
  // hierarchyPanTransitionOverride 保证平移不会叠加一次额外的整体上移。
  const exitDuration = 1400;
  const moveDelay = exitDuration + 260;
  const moveDuration = 1600;
  const moveEnd = moveDelay + moveDuration;
  const enterDelay = moveDelay + moveDuration + 260;
  const enterDuration = 1400;
  const easing = d3.easeCubicOut;
  const transitionPromises = [];
  const trackTransition = (transition) => {
    transitionPromises.push(transition.end());
    return transition;
  };
  const overlay = svgElement("g", {
    class: "hierarchy-transition-layer",
    "pointer-events": "none",
  });
  svg.appendChild(overlay);

  const commonIds = [...oldFrame.nodes.keys()].filter((id) => newFrame.nodes.has(id));
  const movedCommonIds = commonIds.filter((entityId) => hierarchyMatrixChanged(
    oldFrame.nodes.get(entityId).matrix,
    newFrame.nodes.get(entityId).matrix,
  ));
  const removedIds = [...oldFrame.nodes.keys()].filter((id) => !newFrame.nodes.has(id));
  const createdIds = [...newFrame.nodes.keys()].filter((id) => !oldFrame.nodes.has(id));
  const removedIdSet = new Set(removedIds);
  const createdIdSet = new Set(createdIds);
  const phaseTwoIdSet = new Set(movedCommonIds);
  for (const change of changes || []) {
    if (change.type !== "reparent") continue;
    const entityId = change.targetIds[0] ?? change.sourceIds[0];
    if (entityId != null) phaseTwoIdSet.add(entityId);
  }
  const linkTouches = (link, ids) => ids.has(link.sourceId) || ids.has(link.targetId);
  const newLinks = [...svg.querySelectorAll(".dynamic-tree-link[data-source-entity-id]")]
    .map((link) => ({
      node: link,
      sourceId: Number(link.dataset.sourceEntityId),
      targetId: Number(link.dataset.targetEntityId),
    }))
    .filter((link) => linkTouches(link, createdIdSet) || linkTouches(link, phaseTwoIdSet));
  for (const link of newLinks) link.node.style.opacity = "0";
  for (const entityId of [...movedCommonIds, ...createdIds]) {
    const node = newFrame.nodes.get(entityId)?.node;
    if (node) node.style.opacity = "0";
  }

  for (const oldLink of oldFrame.links || []) {
    const exits = linkTouches(oldLink, removedIdSet);
    const moves = linkTouches(oldLink, phaseTwoIdSet);
    if (!exits && !moves) continue;
    const clone = cloneHierarchyTransitionLink(oldLink);
    if (!clone) continue;
    overlay.appendChild(clone);
    const transition = d3.select(clone).transition("hierarchy-time");
    trackTransition(transition
      .duration(exitDuration)
      .ease(easing)
      .style("opacity", 0));
  }

  for (const entityId of movedCommonIds) {
    const oldItem = oldFrame.nodes.get(entityId);
    const newItem = newFrame.nodes.get(entityId);
    const clone = cloneHierarchyTransitionNode(oldItem);
    if (!clone) continue;
    clone.setAttribute("transform", matrixTransformValue(oldItem.matrix));
    clone.style.opacity = "1";
    overlay.appendChild(clone);
    // 直接从旧坐标插值到新坐标；不再先做一个额外的向上位移。
    trackTransition(d3.select(clone)
      .transition("hierarchy-time")
      .delay(moveDelay)
      .duration(moveDuration)
      .ease(easing)
      .attr("transform", matrixTransformValue(newItem.matrix))
      .on("end.handoff", function () {
        this.style.opacity = "0";
      }));
  }

  // 平移副本到位后与正式节点做同帧交接；第三阶段只负责真正的新设节点。
  for (const entityId of movedCommonIds) {
    const node = newFrame.nodes.get(entityId)?.node;
    if (!node) continue;
    trackTransition(d3.select(node)
      .transition("hierarchy-time")
      .delay(moveEnd)
      .duration(0)
      .style("opacity", 1));
  }

  for (const entityId of removedIds) {
    const oldItem = oldFrame.nodes.get(entityId);
    const clone = cloneHierarchyTransitionNode(oldItem);
    if (!clone) continue;
    clone.setAttribute("transform", matrixTransformValue(oldItem.matrix));
    clone.style.opacity = "1";
    overlay.appendChild(clone);
    trackTransition(d3.select(clone)
      .transition("hierarchy-time")
      .duration(exitDuration)
      .ease(easing)
      .style("opacity", 0));
  }

  for (const entityId of createdIds) {
    const node = newFrame.nodes.get(entityId)?.node;
    if (!node) continue;
    trackTransition(d3.select(node)
      .transition("hierarchy-time")
      .delay(enterDelay)
      .duration(enterDuration)
      .ease(easing)
      .style("opacity", 1));
  }

  for (const link of newLinks) {
    trackTransition(d3.select(link.node)
      .transition("hierarchy-time")
      .delay(enterDelay)
      .duration(enterDuration)
      .ease(easing)
      .style("opacity", 1));
  }

  for (const change of changes || []) {
    if (change.type === "reparent") {
      const entityId = change.targetIds[0] ?? change.sourceIds[0];
      const oldChild = oldFrame.nodes.get(entityId)?.center;
      const newChild = newFrame.nodes.get(entityId)?.center;
      const oldParent = oldFrame.nodes.get(change.previousParentId)?.center;
      const newParent = newFrame.nodes.get(change.nextParentId)?.center;
      if (!oldChild || !newChild || !oldParent || !newParent) continue;
      const line = svgElement("polyline", {
        class: "hierarchy-transition-link",
        points: transitionLinePoints(oldParent, oldChild),
      });
      overlay.insertBefore(line, overlay.firstChild);
      trackTransition(d3.select(line)
        .transition("hierarchy-time")
        .delay(moveDelay)
        .duration(moveDuration)
        .ease(easing)
        .attr("points", transitionLinePoints(newParent, newChild))
        .on("end.handoff", function () {
          this.style.opacity = "0";
        }));
    }
    if (["evolve", "unclassified"].includes(change.type)
      && change.sourceIds.length === 1
      && change.targetIds.length === 1) {
      const source = oldFrame.nodes.get(change.sourceIds[0])?.center;
      const target = newFrame.nodes.get(change.targetIds[0])?.center;
      if (!source || !target) continue;
      const line = svgElement("line", {
        class: "hierarchy-transition-evolution-link",
        x1: source.x,
        y1: source.y,
        x2: source.x,
        y2: source.y,
      });
      overlay.insertBefore(line, overlay.firstChild);
      trackTransition(d3.select(line)
        .transition("hierarchy-time")
        .delay(moveDelay)
        .duration(moveDuration)
        .ease(easing)
        .attr("x2", target.x)
        .attr("y2", target.y)
        .on("end.handoff", function () {
          this.style.opacity = "0";
        }));
    }
  }

  Promise.allSettled(transitionPromises).then(() => {
    if (revision !== activeTransitionAnimation) return;
    activeTransitionCleanupFrame = window.requestAnimationFrame(() => {
      if (revision !== activeTransitionAnimation) return;
      activeTransitionCleanupFrame = null;
      newFrame.nodes.forEach(({ node }) => {
        if (node) node.style.opacity = "1";
      });
      newLinks.forEach((link) => link.node.style.removeProperty("opacity"));
      overlay.remove();
    });
  });
}

  return { cancelHierarchyTransition, playHierarchyTransition, dispose };
}

/** Arrow interaction owns its focus; it never changes institution selection. */
export function createMoveArrows({ parentStatusMark, ghostDestinationText, clearance = 13 }) {
let focusedMoveLayoutId = null;
const PARENT_STATUS_MARK_CLEARANCE = clearance;
function appendGhostMoveArrows(layer, hierarchyNodes, nodeLayout) {
  const liveById = new Map();
  for (const node of hierarchyNodes) {
    if (!node.data.isGhost && !node.data.isVirtual) liveById.set(node.data.id, node);
  }
  const arrows = [];
  for (const node of hierarchyNodes) {
    if (!node.data.isGhost || node.data.ghostTag !== "移出") continue;
    const live = liveById.get(node.data.ghostOf);
    const from = nodeLayout.get(node);
    const to = live && nodeLayout.get(live);
    if (from && to) arrows.push({ node, live, from, to });
  }
  // 同一目标有多条入边时，终点沿目标边按起点左右次序错开，避免箭头叠成一点。
  const inbound = new Map();
  for (const arrow of arrows) inbound.set(arrow.live, [...(inbound.get(arrow.live) || []), arrow]);
  for (const items of inbound.values()) {
    items.sort((a, b) => a.from.x - b.from.x);
    const spread = Math.min(4, 24 / Math.max(1, items.length - 1));
    items.forEach((item, index) => { item.endX = item.to.x + (index - (items.length - 1) / 2) * spread; });
  }
  for (const { node, live, from, to, endX } of arrows) {
    // 一律从虚影底部出发：目标在上层时连到其底部，同层或下层连到其顶部。
    // 曲线纵向跨过整行节点而呈斜向，不会贴在层间总线上与层级连线混在一起。
    const startY = from.bottom;
    // 目标在上层时连到其底部；底部若有“独立/上级未载”小字，终点落到小字之下，不压字。
    const endY = to.y < from.y
      ? to.bottom + (parentStatusMark(live.data.id) ? PARENT_STATUS_MARK_CLEARANCE : 3)
      : to.top - 3;
    const midY = (startY + endY) / 2;
    const d = `M${from.x},${startY} C${from.x},${midY} ${endX},${midY} ${endX},${endY}`;
    const group = svgElement("g", {
      class: "step-ghost-move",
      role: "button",
      tabindex: 0,
      "data-ghost-layout-id": String(node.data.id),
      "data-live-layout-id": String(live.data.id),
      "aria-label": t('host.hierarchy.moved', {title:node.data.title,destination:ghostDestinationText(node.data.ghostOf, Infinity)}),
    });
    group.appendChild(svgElement("path", {
      class: "step-ghost-move-arrow",
      d,
      fill: "none",
      stroke: "#a23a26",
      "stroke-width": 1.2,
      "stroke-dasharray": "4 3",
      "stroke-opacity": 0.75,
      "marker-end": "url(#step-ghost-move-arrowhead)",
    }));
    // 虚线很细，另加一条透明宽线作为悬停与点击的命中区域。
    group.appendChild(svgElement("path", {
      class: "step-ghost-move-hit",
      d,
      fill: "none",
      stroke: "transparent",
      "stroke-width": 10,
      "pointer-events": "stroke",
    }));
    const title = svgElement("title");
    title.textContent = t('host.hierarchy.moved_tip', {title:node.data.title,destination:ghostDestinationText(node.data.ghostOf, Infinity)});
    group.appendChild(title);
    const toggle = (event) => {
      event.preventDefault();
      event.stopPropagation();
      focusedMoveLayoutId = focusedMoveLayoutId === String(node.data.id) ? null : String(node.data.id);
      applyMoveArrowFocus(layer);
    };
    d3.select(group)
      .on("pointerdown.move-arrow", (event) => event.stopPropagation())
      .on("mousedown.move-arrow", (event) => event.preventDefault())
      .on("click.move-arrow", toggle)
      .on("dblclick.move-arrow", (event) => {
        event.preventDefault();
        event.stopPropagation();
      })
      .on("keydown.move-arrow", (event) => {
        if (event.key === "Enter" || event.key === " ") toggle(event);
      });
    layer.appendChild(group);
  }
  applyMoveArrowFocus(layer);
}

function applyMoveArrowFocus(layer) {
  for (const element of layer.querySelectorAll(".is-move-focus")) element.classList.remove("is-move-focus");
  const group = focusedMoveLayoutId == null
    ? null
    : [...layer.querySelectorAll(".step-ghost-move")].find((item) => item.dataset.ghostLayoutId === focusedMoveLayoutId);
  if (!group) {
    focusedMoveLayoutId = null;
    layer.classList.remove("has-focused-move");
    return;
  }
  const keep = new Set([group.dataset.ghostLayoutId, group.dataset.liveLayoutId]);
  group.classList.add("is-move-focus");
  for (const element of layer.children) {
    if (keep.has(element.dataset?.layoutId)) element.classList.add("is-move-focus");
  }
  layer.classList.add("has-focused-move");
}

function ensureGhostMoveArrowhead(svg) {
  if (svg.querySelector("#step-ghost-move-arrowhead")) return;
  let defs = svg.querySelector("defs");
  if (!defs) {
    defs = svgElement("defs");
    svg.insertBefore(defs, svg.firstChild);
  }
  const marker = svgElement("marker", {
    id: "step-ghost-move-arrowhead",
    viewBox: "0 0 8 8",
    refX: 6,
    refY: 4,
    markerWidth: 6,
    markerHeight: 6,
    orient: "auto-start-reverse",
  });
  marker.appendChild(svgElement("path", { d: "M0,0 L8,4 L0,8 Z", fill: "#a23a26" }));
  defs.appendChild(marker);
}
return { appendGhostMoveArrows, ensureGhostMoveArrowhead, clearFocus() { focusedMoveLayoutId = null; } };
}

/** Explicit year/month navigation; preserves full-year and fine-step semantics. */
export function createTemporalNavigation({selection, monthPicker, compare, getYear, getCanvasYear,
  getStages, stagesFor, getMoment, stageContaining, getChangeTimeline, getRevealBase,
  yearMin, yearMax, actions}) {
  function stepHierarchyStage(step) {
    const year = getYear();
    if (year == null || selection.mode.value !== "hierarchy") return false;
    const stages = getStages();
    if (stages.length) {
      const index = stages.indexOf(stageContaining(stages, getMoment() ?? Infinity));
      const target = index + step;
      if (target >= 0 && target < stages.length) {
        selectIntraYearStage(stages[target].moment, target === stages.length - 1);
        return true;
      }
    }
    if (step > 0 && year < yearMax) {
      const reveal = actions.prepareReveal();
      const nextStages = stagesFor(year + 1);
      selection.moment.value = nextStages.length ? nextStages[0].moment : null;
      actions.commitRange([year + 1, year + 1], { beforeRender: reveal });
      actions.prefetch(year + 1);
      return true;
    }
    return false;
  }

  function selectHierarchyMonth(option) {
    if (monthPicker.value?.year !== getYear() || selection.mode.value !== "hierarchy") return;
    if (getRevealBase()) actions.restoreExpansion(getRevealBase());
    actions.settleReveal();
    selection.navigation.value = null;
    selection.moment.value = option.moment;
    monthPicker.value.month = option.month ?? null;
    monthPicker.value.leap = Boolean(option.leap);
    actions.refresh();
  }

  function compareToMoment(option) {
    const year = compare.year;
    if (year == null || selection.mode.value !== "hierarchy") return;
    const target = option.key === "year" ? t('host.year', {year}) : momentText(year, option.moment, option.label);
    const reveal = actions.prepareReveal(t('host.hierarchy.compare', {start:compare.currentText,end:target}));
    compare.close();
    if (getYear() === year) {
      selection.moment.value = option.moment;
      reveal();
      actions.refresh();
      return;
    }
    selection.moment.value = option.moment;
    actions.commitRange([year, year], { beforeRender: reveal });
    actions.prefetch(year);
  }

  function stepHierarchyYear(step) {
    if (stepWholeYear(step)) return true;
    if (stepHierarchyStage(step)) return true;
    const year = getCanvasYear();
    const [start, end] = selection.active.value ? selection.range.value : [year, year];
    if ((step < 0 && start <= yearMin) || (step > 0 && end >= yearMax)) return false;
    const reveal = actions.prepareReveal();
    actions.commitRange([start + step, end + step], { beforeRender: reveal });
    if (start === end) actions.prefetch(start + step);
    return true;
  }

  function stepWholeYear(step) {
    const year = getYear();
    if (year == null || selection.mode.value !== "hierarchy" || !getChangeTimeline()) return false;
    const nextYear = year + step;
    if (nextYear < yearMin || nextYear > yearMax) return false;
    if (getRevealBase()) actions.restoreExpansion(getRevealBase());
    actions.settleReveal();
    selection.navigation.value = null;
    selection.moment.value = null;
    actions.commitRange([nextYear, nextYear], { beforeRender: () => actions.expandYear(nextYear) });
    actions.prefetch(nextYear);
    return true;
  }

  function selectIntraYearStage(moment, isLast) {
    const reveal = actions.prepareReveal();
    // 最后一段与年末截面相同，统一记为年末，避免同一画面两种状态。
    selection.moment.value = isLast ? null : moment;
    reveal();
    actions.refresh();
  }
  return { stepHierarchyStage, selectHierarchyMonth, compareToMoment, stepHierarchyYear,
    stepWholeYear, selectIntraYearStage };
}

/** Commits one timeline selection and coordinates its single render/transition. */
export function createTimelineCommit({selection, focus, display, pan, yearMin, yearMax,
  getSvg, reducedMotion, getData, getChangeIndex, getEntity, yearSnapshot,
  expandAllChangedBranches, focusHierarchyContext, refreshTemplate, updateDetails, playHierarchyTransition}) {
  const {selectedRange,pendingRange,monthPicker,intraYearMoment,timelineSelectionActive,selectedId} = selection;
  const {evolutionEntryContext,hierarchyReturnNotice,focusedTransition,changeTrackEntityId} = focus;
  const {viewMode,stepReveal,institutionEvolutionActive,hierarchyAnimationEnabled,isEvolutionCanvasMode} = display;
  function commitTimelineRange(nextRange, { focusedChange = null, beforeRender = null, skipRender = false, rebindControls = false } = {}) {
    const normalized = [
      Math.max(yearMin, Math.min(yearMax, Math.round(nextRange[0]))),
      Math.max(yearMin, Math.min(yearMax, Math.round(nextRange[1] ?? nextRange[0]))),
    ].sort((a, b) => a - b);
    const oldRange = [...selectedRange.value];
    const oldYear = oldRange[0];
    const nextYear = normalized[0];
    if (monthPicker.value && (normalized[0] !== normalized[1] || monthPicker.value.year !== nextYear)) monthPicker.value = null;
    if (intraYearMoment.value != null
      && (normalized[0] !== normalized[1] || Math.floor(intraYearMoment.value) !== nextYear)) {
      intraYearMoment.value = null;
    }
    pendingRange.value = [...normalized];
    timelineSelectionActive.value = true;
    if (isEvolutionCanvasMode() && evolutionEntryContext.value) {
      evolutionEntryContext.value = {
        ...evolutionEntryContext.value,
        currentYear: nextYear,
      };
    }
    hierarchyReturnNotice.value = null;
    const refreshOptions = rebindControls ? { rebindControls: true } : undefined;
    if (oldRange[0] === normalized[0] && oldRange[1] === normalized[1]) {
      focusedTransition.value = focusedChange;
      if (viewMode.value === "hierarchy" && !stepReveal.value && !institutionEvolutionActive.value) {
        expandAllChangedBranches(nextYear);
        beforeRender?.();
        if (!skipRender) refreshTemplate(refreshOptions);
        return;
      }
      if (!skipRender) {
        const svg = getSvg();
        if (svg) updateDetails(svg);
      }
      return;
    }

    const svg = getSvg();
    const animateHierarchy = !skipRender && hierarchyAnimationShouldRun({
      enabled: hierarchyAnimationEnabled.value,
      viewMode: viewMode.value,
      hasSvg: Boolean(svg),
      reduceMotion: reducedMotion(),
    });
    const oldFrame = animateHierarchy
      ? captureHierarchyFrame(svg, { cloneNodes: true })
      : null;
    const fromSnapshot = yearSnapshot(oldYear);
    const toSnapshot = yearSnapshot(nextYear);
    const currentEntityId = selectedId.value;
    const changes = buildSnapshotTransition({
      data: getData(),
      index: getChangeIndex(),
      fromSnapshot,
      toSnapshot,
      fromYear: oldYear,
      toYear: nextYear,
      focusEntityId: currentEntityId,
    });
    const selection = resolveTransitionSelection({
      changes,
      currentEntityId,
      targetSnapshot: toSnapshot,
      fromYear: oldYear,
      toYear: nextYear,
    });

    selectedRange.value = [...normalized];
    focusedTransition.value = focusedChange || selection.change;
    if (selection.entityId != null) selectedId.value = selection.entityId;
    // 步进揭示自有展开规则（beforeRender 里会清空重算），此处只管普通的年份切换：
    // 不论“展开”（错位分行）开关如何，切换年份都展开所有含当年变化的分支。
    const autoExpanded = viewMode.value === "hierarchy"
      && !stepReveal.value
      && !institutionEvolutionActive.value
      && expandAllChangedBranches(nextYear);
    if (selection.reason === "one-to-one-evolution") {
      if (changeTrackEntityId.value != null) changeTrackEntityId.value = selection.entityId;
      const target = getEntity(selection.entityId);
      // 自动展开已把选中机构计入关注度，不再用单路径覆盖它。
      if (target?.type === "机构" && !autoExpanded) focusHierarchyContext(target, true);
    } else if (selection.reason === "context-only" && currentEntityId != null) {
      changeTrackEntityId.value = currentEntityId;
    }
    // 调用方要在同一次重绘里做的调整（如步进揭示、时间线聚焦），放在重绘与层级动画之前，避免二次重绘打断动画。
    beforeRender?.();
    if (skipRender) return;
    // 若调用方显式请求聚焦某个节点（pan.focusId != null），直接按焦点居中并立即呈现，
    // 既不用 transitionOverride 锁死旧偏移，也不让新出现节点在跨年淡入动画里隐身 3.5 秒。
    const explicitFocusPan = pan.focusId != null;
    if (oldFrame && svg && !explicitFocusPan) {
      pan.transitionOverride = { x: pan.x, y: pan.y };
      try {
        refreshTemplate(refreshOptions);
      } finally {
        pan.transitionOverride = null;
      }
    } else {
      refreshTemplate(refreshOptions);
    }
    if (oldFrame && svg && !explicitFocusPan) playHierarchyTransition(svg, oldFrame, changes);
  }
  return {commitTimelineRange};
}
