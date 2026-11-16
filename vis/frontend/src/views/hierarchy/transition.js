/**
 * 层级视图跨年/展开几何过渡动画引擎：捕获前后两帧节点与连线的 CTM 矩阵，合成平滑进出场与位移插值。
 */
import * as d3 from 'd3';
import { relativeAffineMatrix } from '../../layout/hierarchy_layout.js';
import { svgLocalBounds as elementBounds } from '../../stage/svg_geometry.js';
import { svgElement } from '../../design/svg.js';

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
