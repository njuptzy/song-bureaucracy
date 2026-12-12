import { label as translateLabel, t } from "../../text/dict.js";
import { svgElement } from "../../design/tokens.js";
import { hierarchyTimeSegments, compositionDetailButtonVisible } from "../../domain/hierarchy_model.js";
import * as d3 from "d3";
import { hierarchy } from "d3";
import { layoutHierarchy } from "../../layout/hierarchy_layout.js";
import { createHierarchyViewport, bindHierarchyPan, ROW_RUN_BRACKET_GAP } from "./viewport.js";
import { fitDynamicNodeLabel } from "../../text/labels.js";
import { svgLocalBounds } from "../../stage/geometry.js";

/**
 * 层级视图父子连线与制度分组括号线绘制模块：支持时间确定性虚实线编码、选中高亮及透明宽点击热区。
 */

/**
 * 在连线图层绘制单条上下级折线或虚拟分组括号，并为真实历史关系挂载交互命中热区。
 * @param {SVGGElement} layer 连线图层 `<g>`
 * @param {object} link 连线折点、关系端点、编码样式与选中状态
 * @param {{ bracketColor: string, onHitArea?: Function }} options 括号颜色与热区回调
 */
export function appendHierarchyLink(layer, { points, endpoints = null, rawPoints = null, relation = endpoints, style = null, edge, encoding, selected }, { bracketColor, onHitArea }) {
    if (style === "group-bracket") {
      const bracket = svgElement("polyline", {
        class: "dynamic-tree-link virtual-group-bracket", points, fill: "none",
        stroke: bracketColor, "stroke-width": 1, "pointer-events": "none",
      });
      layer.appendChild(bracket);
      return;
    }
    const segments = rawPoints?.length ? hierarchyTimeSegments(rawPoints, encoding?.uncertain) : [{ points: null, dashed: false }];
    const polylines = segments.map(segment => {
      const polyline = layer.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "polyline");
      polyline.setAttribute("class", "cls-26 dynamic-tree-link");
      polyline.setAttribute("points", segment.points ? segment.points.map(point => point.join(",")).join(" ") : points);
      if (endpoints) {
        polyline.dataset.sourceEntityId = String(endpoints.sourceId);
        polyline.dataset.targetEntityId = String(endpoints.targetId);
      }
      if (segment.dashed) {
        polyline.dataset.timePrecision = encoding.effectivePrecision;
        polyline.style.strokeDasharray = encoding.dash;
        if (encoding.strokeOpacity != null) polyline.style.strokeOpacity = String(encoding.strokeOpacity);
      }
      polyline.style.pointerEvents = "none";
      if (selected) {
        polyline.classList.add("is-selected-relation");
        polyline.style.stroke = "#563905";
        polyline.style.strokeWidth = "2.4px";
      }
      layer.appendChild(polyline);
      return polyline;
    });
    if (edge && rawPoints?.length >= 2) onHitArea(polylines, rawPoints.slice(-2), edge, encoding);
}

/**
 * 机构层级视图主渲染管线：串联领域树生成、D3 几何排布、连接线绘制、节点层挂载、视口裁剪平移与跨年过渡动画。
 */

/** Remove retired-node positions, while retaining every other navigation ghost and its evidence. */
export function removeWithdrawnGhostPositions(plan) {
  for (const [parentId, ghosts] of plan.childGhosts) {
    const visible = ghosts.filter(({ tag }) => tag !== '撤' && tag !== '已撤');
    if (visible.length) plan.childGhosts.set(parentId, visible); else plan.childGhosts.delete(parentId);
  }
  for (const [id, tag] of plan.rootGhosts) if (tag === '撤' || tag === '已撤') plan.rootGhosts.delete(id);
  return plan;
}

export function collectDisplayedHierarchy(nodes, routes, hierarchyEdges = []) {
  const entityIds = new Set();
  for (const { data } of nodes) {
    if (Number.isSafeInteger(data.id) && data.id > 0
      && !data.isVirtual && !data.isLayoutRoot && !data.isRun && !data.isGhost) {
      entityIds.add(data.id);
    }
  }
  const displayedPairs = new Set();
  for (const route of routes) {
    const link = route.relation ?? route.endpoints;
    if (route.style !== "group-bracket" && entityIds.has(link?.sourceId) && entityIds.has(link?.targetId)) {
      displayedPairs.add(`${link.sourceId}:${link.targetId}`);
    }
  }
  const edges = hierarchyEdges.filter((edge) => displayedPairs.has(`${edge.parent}:${edge.child}`));
  return { entityIds, edges };
}

/** Renderer orchestration. Layout receives the same algorithm inputs as the original canvas. */
export function createHierarchyRenderer({ getTemplates, isHidden, readFrame, prepareForest, orderForest,
  compositionGeometry, indicatorGeometry, renderNodes, pan, decorations, beforeRender, onMoveGhostIds }) {
  const displayedHierarchy = new WeakMap();
  function getDisplayedHierarchy(svg) {
    return displayedHierarchy.get(svg?.querySelector(".dynamic-tree-viewport")) || null;
  }
  function render(svg) {
    beforeRender();
    const templates = getTemplates(svg);
    if (isHidden()) { svg.querySelector('.dynamic-tree-viewport')?.remove(); return; }
    if (!templates) return;
    const forest = prepareForest(); if (!forest) return;
    const started = performance.now(), ordered = orderForest(forest);
    svg.__diffOrderStats = ordered.stats && { ...ordered.stats, ms: performance.now() - started };
    onMoveGhostIds(new Set(ordered.edges.map(({ ghost }) => ghost.id)));
    const frame = readFrame();
    const root = hierarchy(ordered.root), compositionGeometries = new Map();
    for (const node of root.descendants()) {
      if (node.data.isVirtual || node.data.isLayoutRoot || node.data.isRun || node.data.isGhost) continue;
      const geometry = compositionGeometry(node.data.id);
      if (geometry) compositionGeometries.set(node.data.id, geometry);
    }
    const indicatorGeometryByNode = new Map(root.descendants().map(node => [node, indicatorGeometry(node)]));
    const { templatePolygonBounds, emperorRect, inlineDetailTemplate } = templates;
    const layout = layoutHierarchy(root, {
      ...frame.layout, compositionGeometries, templatePolygonBounds,
      virtualSize: { width: Number(emperorRect.getAttribute('width')), height: Number(emperorRect.getAttribute('height')) },
      indicatorLayouts: new Map([...indicatorGeometryByNode].map(([node, geometry]) => [node.data.id, geometry?.layout])),
    });
    const { hierarchyNodes, nodeLayout, linksFromNode, compositionFor } = layout;
    const { area } = frame.layout;
    const viewportParts = createHierarchyViewport(svg, area, templatePolygonBounds);
    const { viewport, layer, nodeLabelClipId } = viewportParts;
    bindHierarchyPan({ svg, ...viewportParts, area, pan, ...layout, expandedDetailId: frame.expandedDetailId });
    const routes = hierarchyNodes.flatMap(linksFromNode);
    for (const route of routes) {
      const relation = route.relation ?? route.endpoints ?? null;
      appendHierarchyLink(layer, { ...route, relation, ...frame.readLink(relation),
        rawPoints: route.points, points: route.points.map(point => point.join(',')).join(' ') }, {
        bracketColor: frame.bracketColor,
        onHitArea: (polylines, points, row, time) => decorations.linkHit(layer, polylines, points, row, time),
      });
    }
    const expanded = renderNodes(layer, { templates, hierarchyNodes, nodeLayout, compositionFor, indicatorGeometryByNode, nodeLabelClipId });
    decorations.runRails(layer, hierarchyNodes, nodeLayout);
    decorations.arrowhead(svg); decorations.moveArrows(layer, hierarchyNodes, nodeLayout);
    for (const node of expanded) decorations.inlineCard(svg, layer, inlineDetailTemplate, nodeLayout.get(node), node.data);
    for (const mark of layer.querySelectorAll('.dynamic-tree-node > .rename-mark')) {
      const transform = mark.parentNode.getAttribute('transform'); if (transform) mark.setAttribute('transform', transform);
      layer.appendChild(mark);
    }
    displayedHierarchy.set(viewport, {
      ...collectDisplayedHierarchy(hierarchyNodes, routes, frame.hierarchyEdges),
      snapshot: frame.snapshot,
    });
    svg.appendChild(viewport);
  }
  return { render, getDisplayedHierarchy };
}

/**
 * 安全设置 SVG 节点的纯文本内容。
 * @param {Node|null} node 目标节点
 * @param {string|number|null|undefined} text 文本值
 */
const setText = (node, text) => { if (node) node.textContent = String(text ?? ''); };

/** Draw only the node shell; historical state and interactions stay in the host. */
export function createHierarchyNodeShell(layer, node, layout, {
  templateGroup, emperorRect, emperorText, templatePolygonBounds,
}, { selectedId, previewId, titleColor }) {
  const nodeGroup = node.data.isVirtual
    ? layer.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "g")
    : templateGroup.cloneNode(true);
  nodeGroup.classList.add("dynamic-tree-node");
  nodeGroup.dataset.layoutId = String(node.data.id);
  if (previewId === node.data.id) nodeGroup.classList.add("hierarchy-drop-preview");
  nodeGroup.setAttribute("role", "button");
  nodeGroup.setAttribute("tabindex", "0");
  if (!node.data.isVirtual && !node.data.isGhost && !node.data.isRun) nodeGroup.dataset.entityId = String(node.data.id);
  if (node.data.isVirtual) {
    nodeGroup.dataset.virtualRole = node.data.isInstitutionGroup ? "institution-group" : "category-root";
    nodeGroup.setAttribute("aria-label", t('host.hierarchy.group_size', {title:translateLabel(node.data.title),count:node.data.childCount}));
    const rootRect = emperorRect.cloneNode(true);
    rootRect.style.removeProperty("display");
    rootRect.setAttribute("x", String(-layout.width / 2));
    rootRect.setAttribute("y", String(-layout.height / 2));
    rootRect.setAttribute("width", String(layout.width));
    rootRect.setAttribute("height", String(layout.height));
    rootRect.removeAttribute("opacity");
    rootRect.style.removeProperty("opacity");
    const rootLabel = emperorText.cloneNode(true);
    rootLabel.style.removeProperty("display");
    rootLabel.removeAttribute("opacity");
    rootLabel.style.removeProperty("opacity");
    rootLabel.removeAttribute("transform");
    rootLabel.setAttribute("x", "0");
    rootLabel.setAttribute("y", "0");
    rootLabel.setAttribute("text-anchor", "middle");
    rootLabel.setAttribute("dominant-baseline", "central");
    setText(rootLabel, node.data.title);
    if (node.data.isInstitutionGroup || node.data.isCategoryTitle) {
      // 分组标题：墨色，与机构名同一字体、常规字重。方正清刻只有一个字重，设 700 会由浏览器
      // 人工加粗，Safari 与新开的 Chrome 加得很重，与原稿不符，故固定为 400。
      nodeGroup.classList.add("virtual-title-node");
      rootLabel.style.fill = titleColor;
      rootLabel.style.fontWeight = "400";
      nodeGroup.append(rootLabel);
    } else {
      nodeGroup.append(rootRect, rootLabel);
    }
    nodeGroup.setAttribute("transform", `translate(${layout.x} ${layout.y})`);
  } else {
    nodeGroup.setAttribute("transform", `translate(${layout.x - 763.56} ${layout.y - 196.11})`);
  }
  const label = nodeGroup.querySelector("text");
  if (!node.data.isVirtual) setText(label, node.data.title);
  if (label && !node.data.isVirtual && !node.data.isGhost && !node.data.isRun) label.dataset.entityId = String(node.data.id);
  // 深色填充只留给选中的机构；展开与否由下面挂着的一行表明，不再另行加深。
  if (!node.data.isVirtual && node.data.id !== selectedId) {
    nodeGroup.querySelector("g.cls-81")?.remove();
  }
  layer.appendChild(nodeGroup);

  const polygonBounds = node.data.isVirtual ? null : templatePolygonBounds;
  const hitBounds = node.data.isRunClose ? null : node.data.isVirtual
    ? { x: -layout.width / 2, y: -layout.height / 2, width: layout.width, height: layout.height }
    : polygonBounds;
  if (hitBounds) {
    const hitArea = layer.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "rect");
    hitArea.classList.add("dynamic-tree-node-hit-area");
    hitArea.setAttribute("x", String(hitBounds.x));
    hitArea.setAttribute("y", String(hitBounds.y));
    hitArea.setAttribute("width", String(hitBounds.width));
    hitArea.setAttribute("height", String(hitBounds.height));
    hitArea.setAttribute("fill", "transparent");
    hitArea.setAttribute("pointer-events", "all");
    hitArea.setAttribute("aria-hidden", "true");
    nodeGroup.insertBefore(hitArea, nodeGroup.firstChild);

  }

  return { nodeGroup, label, polygonBounds, hitBounds };
}

/**
 * 使用指定 `clipPath` 包裹机构竖排标题节点以防溢出书脊边框。
 * @param {SVGElement|null} label 标题文本节点
 * @param {string} clipId `clipPath` 元素 ID
 */
export function clipHierarchyNodeLabel(label, clipId) {
  if (!label?.parentNode) return;
  const group = svgElement('g', { 'clip-path': `url(#${clipId})` }, label.ownerDocument);
  label.parentNode.insertBefore(group, label); group.appendChild(label);
}

/**
 * 在收起下属分支的机构节点底部绘制对数刻度堆叠横条，提示隐藏子机构数量级。
 * @param {SVGGElement} group 机构节点 `<g>`
 * @param {{ x: number, y: number, width: number, height: number }} bounds 节点包围盒
 * @param {number} hiddenCount 隐藏的下属机构数量
 */
export function appendHiddenChildBars(group, bounds, hiddenCount) {
  const count = Math.min(5, Math.max(1, Math.ceil(Math.log2(hiddenCount + 1))));
  for (let i = 0; i < count; i += 1) group.appendChild(svgElement('rect', {
    x: bounds.x + 1, y: bounds.y + bounds.height - 4 - i * 3,
    width: bounds.width - 2, height: 1.8, fill: '#563905', opacity: '.55',
  }, group.ownerDocument));
}

/**
 * 为搜索定位或变化跳转命中的机构节点绘制双层脉冲高亮光环。
 * @param {SVGGElement} group 机构节点 `<g>`
 * @param {{ x: number, y: number, width: number, height: number }} bounds 节点包围盒
 * @param {boolean} pulsing 是否启用脉冲动画类名
 */
export function appendJumpHighlight(group, bounds, pulsing) {
  for (const [className,inset] of [['jump-highlight-halo',7],['jump-highlight-ring',3.5]]) {
    group.appendChild(svgElement('rect', {
      class: className + (pulsing ? ' pulsing' : ''),
      x: bounds.x-inset, y: bounds.y-inset, width: bounds.width+inset*2,
      height: bounds.height+inset*2, rx: inset, 'aria-hidden': 'true',
    }, group.ownerDocument));
  }
}

/**
 * 层级节点外框装饰与微交互工具：提供悬停微放大、选中实线框、观察追踪双线框及内嵌编制展开小按钮。
 */
const SVG_NS = 'http://www.w3.org/2000/svg';
const NODE_HOVER_SCALE = 1.08;
const NODE_HOVER_MS = 140;
const OBSERVED_FRAME_GAP = 5;
const OBSERVED_FRAME_STROKE = 2.2;
export const NODE_VIEWPORT_OUTSET = OBSERVED_FRAME_GAP + OBSERVED_FRAME_STROKE / 2 + 3;

/**
 * 为层级机构节点绑定以几何中心为锚点的指针悬停平滑放大效果。
 * @param {SVGGElement} nodeGroup 机构节点 `<g>` 元素
 * @param {{ x: number, y: number, width: number, height: number }} bounds 节点局部包围盒
 */
export function bindNodeHoverZoom(nodeGroup, bounds) {
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  let hovered = false;
  let settleTimer = null;
  let observer = null;
  const transformAt = (scale) => {
    const base = (nodeGroup.getAttribute("transform") || "")
      .replace(/translate\(\s*([-\d.e]+)[\s,]+([-\d.e]+)\s*\)/g, "translate($1px, $2px)");
    return `${base} translate(${cx}px, ${cy}px) scale(${scale}) translate(${-cx}px, ${-cy}px)`;
  };
  const animateTo = (scale, done) => {
    window.clearTimeout(settleTimer);
    if (!nodeGroup.style.transform) {
      // 起点先落成同结构的 scale(1)，再开过渡，保证只插值缩放
      nodeGroup.style.transition = "";
      nodeGroup.style.transform = transformAt(1);
      nodeGroup.getBoundingClientRect();
    }
    nodeGroup.style.transition = `transform ${NODE_HOVER_MS}ms ease-out`;
    nodeGroup.style.transform = transformAt(scale);
    settleTimer = window.setTimeout(() => {
      nodeGroup.style.transition = "";
      done?.();
    }, NODE_HOVER_MS + 20);
  };
  nodeGroup.addEventListener("mouseenter", () => {
    hovered = true;
    animateTo(NODE_HOVER_SCALE);
    observer ??= new MutationObserver(() => {
      if (!nodeGroup.style.transform) return;
      window.clearTimeout(settleTimer);
      nodeGroup.style.transition = "";
      nodeGroup.style.transform = hovered ? transformAt(NODE_HOVER_SCALE) : "";
    });
    observer.observe(nodeGroup, { attributes: true, attributeFilter: ["transform"] });
  });
  nodeGroup.addEventListener("mouseleave", () => {
    hovered = false;
    animateTo(1, () => {
      if (hovered) return;
      nodeGroup.style.transform = "";
      observer?.disconnect();
    });
  });
}

/**
 * 为当前选中的机构节点标记选中 ARIA 属性并叠加高亮外框。
 * @param {SVGGElement} nodeGroup 机构节点 `<g>` 元素
 * @param {{ x: number, y: number, width: number, height: number }} bounds 节点局部包围盒
 * @param {Element|null} [label] 节点标题元素
 */
export function appendSelectedNodeFrame(nodeGroup, bounds, label) {
  nodeGroup.classList.add("is-selected-entity");
  nodeGroup.setAttribute("aria-pressed", "true");
  const spine = label?.parentElement?.querySelector("polygon") || nodeGroup.querySelector("polygon");
  if (spine) {
    spine.style.fill = "#d8c5a0";
    spine.style.fillOpacity = "1";
    spine.style.stroke = "#563905";
    spine.style.strokeWidth = "1.8px";
    spine.style.strokeOpacity = "1";
  }
  if (label) {
    // 原稿文字排在透明 polygon 之前；加底色后必须把文字提升到同组最上层。
    label.parentNode.appendChild(label);
  }
}

/**
 * 为当前处于跨年观察追踪状态的机构节点绘制外围指示框。
 * @param {SVGGElement} nodeGroup 机构节点 `<g>` 元素
 * @param {{ x: number, y: number, width: number, height: number }} bounds 节点局部包围盒
 */
export function appendObservedNodeFrame(nodeGroup, bounds) {
  const gap = OBSERVED_FRAME_GAP;
  const box = {
    x: bounds.x - gap,
    y: bounds.y - gap,
    width: bounds.width + gap * 2,
    height: bounds.height + gap * 2,
    rx: 4,
    "pointer-events": "none",
  };
  // 淡朱红底衬在节点之下，外框压在节点之上。
  const glow = svgElement("rect", { ...box, class: "observed-node-glow", fill: "#a23a26", "fill-opacity": 0.1 });
  // 展开编制时基础节点隐藏，观察标记仍要显示在卡片书脊外围。
  glow.style.visibility = "visible";
  nodeGroup.insertBefore(glow, nodeGroup.firstChild);
  const frame = svgElement("rect", {
    ...box,
    style: "visibility: visible",
    class: "observed-node-frame",
    fill: "none",
    stroke: "#a23a26",
    "stroke-width": OBSERVED_FRAME_STROKE,
  });
  nodeGroup.appendChild(frame);
}

/**
 * 在机构节点角落挂载展开或收起内嵌编制卡片的可访问 SVG 按钮。
 * @param {SVGGElement} nodeGroup 机构节点 `<g>` 元素
 * @param {{ className: string, x: number, y: number, ariaLabel: string, titleText: string, onActivate: (event: Event) => void }} options 按钮位置、无障碍标签与激活回调
 * @returns {SVGGElement} 创建的按钮 `<g>` 元素
 */
export function appendCompositionNodeButton(nodeGroup, {
  className,
  x,
  y,
  ariaLabel,
  titleText,
  onActivate,
}) {
  const buttonSize = 11;
  const button = document.createElementNS(SVG_NS, "g");
  button.classList.add("composition-detail-button", className);
  button.setAttribute("transform", `translate(${x} ${y})`);
  button.setAttribute("role", "button");
  button.setAttribute("tabindex", "0");
  button.setAttribute("aria-label", ariaLabel);
  button.style.cursor = "pointer";

  const hitArea = document.createElementNS(SVG_NS, "rect");
  hitArea.setAttribute("x", "-4");
  hitArea.setAttribute("y", "-4");
  hitArea.setAttribute("width", "19");
  hitArea.setAttribute("height", "19");
  hitArea.setAttribute("fill", "transparent");
  hitArea.setAttribute("pointer-events", "all");

  const surface = document.createElementNS(SVG_NS, "rect");
  surface.classList.add("composition-detail-button-surface");
  surface.setAttribute("width", String(buttonSize));
  surface.setAttribute("height", String(buttonSize));
  surface.setAttribute("rx", "1.5");
  surface.setAttribute("fill", "#563905");
  surface.setAttribute("fill-opacity", "0");
  surface.setAttribute("stroke", "none");

  const bookIcon = document.createElementNS(SVG_NS, "path");
  bookIcon.setAttribute(
    "d",
    "M4 5.5c2.15-.7 4.02-.28 5.5 1.05v8.05C8 13.32 6.15 12.9 4 13.55V5.5Zm11 0c-2.15-.7-4.02-.28-5.5 1.05v8.05c1.5-1.28 3.35-1.7 5.5-1.05V5.5Z"
  );
  bookIcon.setAttribute("fill", "none");
  bookIcon.setAttribute("stroke", "#563905");
  bookIcon.setAttribute("stroke-width", "1.15");
  bookIcon.setAttribute("stroke-linecap", "round");
  bookIcon.setAttribute("stroke-linejoin", "round");
  bookIcon.setAttribute("transform", "scale(0.62)");
  bookIcon.setAttribute("opacity", "0.9");

  button.append(hitArea, surface, bookIcon);
  d3.select(button)
    .on("pointerdown.composition-action", (event) => event.stopPropagation())
    .on("click.composition-action", onActivate)
    .on("keydown.composition-action", (event) => {
      if (event.key === "Enter" || event.key === " ") onActivate(event);
    })
    .on("mouseenter.composition-action", () => {
      surface.setAttribute("fill-opacity", "0.12");
    })
    .on("mouseleave.composition-action", () => {
      surface.setAttribute("fill-opacity", "0");
    });
  nodeGroup.appendChild(button);
}

/**
 * 层级视图全量节点图层渲染模块：区分虚拟分组节点、折叠汇总格、改隶虚影节点与真实机构（含内嵌编制展开卡）完成挂载与事件绑定。
 */

/** Node rendering consumes presentation facts and bounded drawing/interaction ports. */
export function createHierarchyNodeLayerRenderer({ readState, readNode, runs, marks, selection, onOpenComposition }) {
function render(layer, { templates, hierarchyNodes, nodeLayout, compositionFor,
  indicatorGeometryByNode, nodeLabelClipId }) {
  const expandedDetailNodes = [];
  const state = readState();
  const maxRunCount = Math.max(1, ...hierarchyNodes.filter((node) => node.data.isRun)
    .map((node) => node.data.memberTitles.length));
  for (const node of hierarchyNodes) {
    if (node.data.isLayoutRoot) continue;
    // 大类根（如“中央机构”）不再画出：左侧机构分类已标明当前大类，画面直接从各制度组开始。
    const facts = readNode(node, state);
    if (facts.skip) continue;
    const layout = nodeLayout.get(node);
    const { nodeGroup, label, polygonBounds, hitBounds } = createHierarchyNodeShell(layer, node, layout,
      templates, { selectedId: state.selectedId, previewId: state.previewId, titleColor: state.titleColor });
    const hiddenCount = node.data.hiddenCount || 0;
    if (hitBounds && !node.data.isGhost) bindNodeHoverZoom(nodeGroup, hitBounds);
    if (node.data.isRunClose) {
      // 同级最小间距是一整格，括号若画在窄位正中会离这一段太远：改贴在第一个机构框左侧。
      const siblings = node.parent?.children || [];
      const nextLayout = nodeLayout.get(siblings[siblings.indexOf(node) + 1]);
      const bracketX = nextLayout ? (nextLayout.left ?? nextLayout.x - 17) - ROW_RUN_BRACKET_GAP : layout.x;
      node.data.bracketX = bracketX;
      runs.close(nodeGroup, node.data, polygonBounds, bracketX - layout.x);
      if (facts.queryDimmed) nodeGroup.classList.add("is-query-dimmed");
      continue;
    }
    if (node.data.isRun) {
      runs.node(nodeGroup, node.data, polygonBounds, label, maxRunCount);
      if (label && polygonBounds) clipHierarchyNodeLabel(label, nodeLabelClipId);
      if (facts.queryDimmed) nodeGroup.classList.add("is-query-dimmed");
      continue;
    }
    if (hitBounds && facts.observed) {
      appendObservedNodeFrame(nodeGroup, hitBounds);
    }
    else if (hitBounds && facts.stepMark != null) marks.step(nodeGroup, hitBounds, facts.stepMark);
    if (!node.data.isVirtual && !node.data.isGhost && hitBounds) {
      nodeGroup.setAttribute("aria-pressed", String(facts.selected));
      // 选着一条上下级连线时不再突出某个机构，免得把关系详情误读成该机构的详情
      if (facts.selected && !state.relationSelected) appendSelectedNodeFrame(nodeGroup, hitBounds, label);
      marks.possible(nodeGroup, node.data.id, label);
      if (facts.queryMatched) {
        nodeGroup.classList.add("is-query-matched");
        const diffKind = facts.queryDiffKind;
        const palette = diffKind === "added"
          ? { fill: "#496b5d", opacity: 0.09, stroke: "#496b5d", badge: "+新", badgeBg: "#496b5d" }
          : diffKind === "reparented"
            ? { fill: "#9a6318", opacity: 0.1, stroke: "#9a6318", badge: "⇄改", badgeBg: "#9a6318" }
            : { fill: "#c9a46b", opacity: 0.13, stroke: "#896137", badge: "", badgeBg: "" };
        if (diffKind) nodeGroup.classList.add(`is-query-diff-${diffKind}`);
        const gap = 2;
        nodeGroup.appendChild(svgElement("rect", {
          class: "query-match-frame",
          x: hitBounds.x - gap,
          y: hitBounds.y - gap,
          width: hitBounds.width + gap * 2,
          height: hitBounds.height + gap * 2,
          rx: 2.5,
          fill: palette.fill,
          "fill-opacity": palette.opacity,
          stroke: palette.stroke,
          "stroke-width": 1.5,
          "pointer-events": "none",
        }, nodeGroup.ownerDocument));
        if (palette.badge) {
          // 徽章骑跨于机构框顶边（top - 3.5 .. top + 5.8）：既不侵入层间 23px 连线走廊/上行「裁撤」标签，也不压正文首字（top + 6.5 起）
          const badgeGroup = svgElement("g", { class: "query-diff-badge", "pointer-events": "none" }, nodeGroup.ownerDocument);
          const bx = hitBounds.x + hitBounds.width / 2;
          const badgeW = 22;
          const badgeH = 9.5;
          const badgeTop = hitBounds.y - 3.5;
          badgeGroup.appendChild(svgElement("rect", {
            x: bx - badgeW / 2,
            y: badgeTop,
            width: badgeW,
            height: badgeH,
            rx: 2,
            fill: palette.badgeBg,
            stroke: "#f5f3ec",
            "stroke-width": 0.9,
          }, nodeGroup.ownerDocument));
          const bText = svgElement("text", {
            x: bx,
            y: badgeTop + badgeH / 2 + 0.3,
            "text-anchor": "middle",
            "dominant-baseline": "central",
            fill: "#fbf8f1",
            "font-size": "7.5",
            "font-family": "FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif",
          }, nodeGroup.ownerDocument);
          bText.textContent = palette.badge;
          badgeGroup.appendChild(bText);
          nodeGroup.appendChild(badgeGroup);
        }
        if (diffKind === "reparented" && facts.queryDiffDetail) {
          const [by, ty] = facts.queryCompareYears || ["", ""];
          const fromText = facts.queryDiffDetail.fromTitles?.length ? facts.queryDiffDetail.fromTitles.join("、") : "无上级";
          const toText = facts.queryDiffDetail.toTitles?.length ? facts.queryDiffDetail.toTitles.join("、") : "独立/无上级";
          const tip = svgElement("title", {}, nodeGroup.ownerDocument);
          tip.textContent = `${node.data.title}（改隶：${by}年 ${fromText} → ${ty}年 ${toText}）`;
          nodeGroup.appendChild(tip);
        }
      } else if (facts.queryExcluded) {
        nodeGroup.classList.add("is-query-epistemic-excluded");
      } else if (facts.queryAncestor) {
        nodeGroup.classList.add("is-query-ancestor");
      } else if (facts.queryDimmed) {
        nodeGroup.classList.add("is-query-dimmed");
      }
    }
    if (!node.data.isVirtual) fitDynamicNodeLabel(label, node.data.title, polygonBounds);
    if (compositionFor(node)) {
      expandedDetailNodes.push(node);
      // 详情 SVG 自带同一根书脊，隐藏基础节点以免两层描边和文字叠在一起。
      nodeGroup.style.visibility = "hidden";
    }
    if (label && polygonBounds) clipHierarchyNodeLabel(label, nodeLabelClipId);
    if (!node.data.isVirtual && polygonBounds && hiddenCount > 0) {
      appendHiddenChildBars(nodeGroup, polygonBounds, hiddenCount);
    }

    const parentStatus = facts.parentStatus;
    if (hitBounds && parentStatus) marks.parent(nodeGroup, hitBounds, node.data, parentStatus);
    const renamedFromId = facts.renamedFromId;
    if (hitBounds && renamedFromId != null) marks.rename(nodeGroup, hitBounds, node.data, renamedFromId, parentStatus ? 1 : 0);
    if (hitBounds && !node.data.isGhost && !node.data.isVirtual) marks.rowChanges(nodeGroup, hitBounds, node.data);
    if (node.data.isGhost) {
      // 撤去的对象仍可核对详情，不因此清除本步变化或伪造当前编制。
      marks.ghost(nodeGroup, hitBounds, node.data);
      nodeGroup.style.pointerEvents = "auto";
      nodeGroup.style.cursor = "pointer";
      nodeGroup.setAttribute("role", "button");
      nodeGroup.setAttribute("tabindex", "0");
      if (hitBounds && node.data.ghostTag === "裁撤") marks.rowChanges(nodeGroup, hitBounds, node.data);
      selection.bindGhost(nodeGroup, node);
      if (facts.ghostObserved) {
        appendObservedNodeFrame(nodeGroup, hitBounds);
        marks.indicator(nodeGroup, node, hitBounds, indicatorGeometryByNode.get(node));
      }
      continue;
    }
    marks.indicator(nodeGroup, node, hitBounds, indicatorGeometryByNode.get(node));
    // 点击其他节点时会同步重绘，早于 selectedId 的 watch 清除标记，所以这里同时校验当前选中。
    if (polygonBounds && facts.jumpPulsing != null) appendJumpHighlight(nodeGroup, polygonBounds, facts.jumpPulsing);

    nodeGroup.setAttribute("aria-label", node.data.title);

    nodeGroup.style.cursor = "pointer";

    if (facts.compositionAvailable && compositionDetailButtonVisible({ isVirtual: node.data.isVirtual, isExpanded: facts.isExpanded, isSelected: facts.selected, isDetailOpen: Boolean(compositionFor(node)) }) && polygonBounds) {
      const buttonSize = 11;
      const buttonX = polygonBounds.x + polygonBounds.width - buttonSize - 3;
      appendCompositionNodeButton(nodeGroup, {
        className: "inline-composition-button",
        x: buttonX,
        y: polygonBounds.y + 3,
        ariaLabel: t('host.hierarchy.expand_staffing', {title:node.data.title}),
        titleText: t('host.renderer.expand_staffing_here'),
        onActivate: (event) => {
          event.preventDefault();
          event.stopPropagation();
          onOpenComposition(node.data.id);
        },
      });
    }

    // “进入编制视图”不再放在机构上，改由顶栏“编制视图”标签进入（见 compositionEntryEntity）。

    selection.bindNode(nodeGroup, node);
  }

  return expandedDetailNodes;
}
return { render };
}

/**
 * 层级节点特殊状态徽章与文字标记绘制模块：渲染“独立”“上级未载”、存废不确定虚线编码及分步变更简字标识。
 */
const PARENT_STATUS_MARKS = {
  independent: {
    text: "独立",
    tip: (title) => t('host.hierarchy.independence_evidence', {title}),
  },
  unparented: {
    text: "上级未载",
    tip: (title) => t('host.hierarchy.parent_evidence', {title}),
  },
  undated: {
    text: "未载年",
    tip: (title) => `${title}：原文未载起止年份，随相关机构当期存续以细虚线示出`,
  },
};
// 小字基线距节点底边。节点底边线宽 2（外扩 1）；底边到下一层连线横段约 11.6，
// 8px 字配 2px 描边：字顶离开底边线，字底不碰连线。
const PARENT_STATUS_MARK_OFFSET = 9.5;
const PARENT_STATUS_MARK_CLEARANCE = 13; // 指向该节点的箭头终点须落在小字之下

/** Decoration only: the model supplies historical labels and destinations. */
export function createNodeMarks({ ghostDestinationText, hasMoveArrow, titleOf, paper }) {
const NODE_CHANGE_PAPER = paper;
function styleGhostNode(nodeGroup, bounds, nodeData) {
  for (const child of [...nodeGroup.children]) child.style.opacity = "0.35";
  nodeGroup.style.pointerEvents = "none";
  nodeGroup.removeAttribute("role");
  nodeGroup.removeAttribute("tabindex");
  nodeGroup.classList.add("step-ghost-node");
  nodeGroup.setAttribute("aria-label", `${nodeData.title}（${nodeData.ghostTag}）`);
  if (!bounds) return;
  const isCompareRemoved = nodeData.ghostTag === "裁撤";
  const gap = isCompareRemoved ? 2 : 4;
  nodeGroup.appendChild(svgElement("rect", {
    class: "step-ghost-frame",
    x: bounds.x - gap,
    y: bounds.y - gap,
    width: bounds.width + gap * 2,
    height: bounds.height + gap * 2,
    rx: 2.5,
    fill: isCompareRemoved ? "#a23a26" : "none",
    ...(isCompareRemoved ? { "fill-opacity": 0.045 } : {}),
    stroke: "#a23a26",
    "stroke-opacity": isCompareRemoved ? 0.68 : 0.55,
    "stroke-width": 1.2,
    "stroke-dasharray": "2 2.5",
  }));
  // 标注放在节点下方；「裁撤」紧贴底边（与「上级未载」同基线 +9.2px），绝不越过层间连线（+11.6px）或碰触下层节点。
  const tag = svgElement("text", {
    class: "cls-39",
    x: bounds.x + bounds.width / 2,
    y: isCompareRemoved ? (bounds.y + bounds.height + 9.2) : (bounds.y + bounds.height + gap + 10),
    "text-anchor": "middle",
  });
  tag.style.fontSize = isCompareRemoved ? "8px" : "9px";
  tag.style.fontWeight = isCompareRemoved ? "500" : "600";
  tag.style.fill = "#a23a26";
  if (isCompareRemoved) {
    tag.style.stroke = NODE_CHANGE_PAPER;
    tag.style.strokeWidth = "2.2px";
    tag.style.paintOrder = "stroke";
  }
  tag.textContent = translateLabel(nodeData.ghostTag);
  nodeGroup.appendChild(tag);
  if (nodeData.ghostTag !== "移出") return;
  // 移出：虚影本身淡化后不易察觉，标签改为朱红底白字。去向优先由移出箭头表达：
  // 有箭头时只写“移出”，避免并排标签相互重叠；画不出箭头（新位置不在画布）
  // 时才在下方补一行去向。完整去向见悬停提示。
  const tip = svgElement("title");
  tip.textContent = t('host.hierarchy.moved', {title:nodeData.title,destination:ghostDestinationText(nodeData.ghostOf, Infinity)});
  nodeGroup.appendChild(tip);
  if (!hasMoveArrow(nodeData.id)) {
    const line = svgElement("text", {
      class: "cls-39",
      x: bounds.x + bounds.width / 2,
      y: bounds.y + bounds.height + gap + 21,
      "text-anchor": "middle",
    });
    line.style.fontSize = "8px";
    line.style.fill = "#a23a26";
    line.textContent = `→${ghostDestinationText(nodeData.ghostOf, 3)}`;
    nodeGroup.appendChild(line);
  }
  tag.style.fill = NODE_CHANGE_PAPER;
  tag.style.opacity = "1";
  nodeGroup.appendChild(tag);
  const box = svgLocalBounds(tag);
  const width = box?.width ? box.width + 8 : tag.textContent.length * 9 + 8;
  const pill = svgElement("rect", {
    class: "step-ghost-move-tag",
    x: bounds.x + bounds.width / 2 - width / 2,
    y: bounds.y + bounds.height + gap + 2,
    width,
    height: 11,
    rx: 2,
    fill: "#a23a26",
  });
  nodeGroup.insertBefore(pill, tag);
  const frame = nodeGroup.querySelector(".step-ghost-frame");
  frame?.setAttribute("stroke-opacity", "0.9");
  frame?.setAttribute("stroke-width", "1.4");
}

function appendParentStatusMark(nodeGroup, bounds, nodeData, kind) {
  const spec = PARENT_STATUS_MARKS[kind];
  const mark = svgElement("text", {
    class: `cls-39 parent-status-mark ${kind === "unparented" ? "unparented-mark" : "independent-mark"}`,
    x: bounds.x + bounds.width / 2,
    // 紧贴节点底部，落在节点与下一层总线之间的空隙内。
    y: bounds.y + bounds.height + PARENT_STATUS_MARK_OFFSET,
    "text-anchor": "middle",
  });
  mark.style.fontSize = "8px";
  mark.style.fill = "#918069";
  mark.style.visibility = "visible";
  // 小字会压在变化虚线框（底边外 4）上；以纸色描边留白盖住字下的虚线，不挪动布局。
  mark.style.stroke = "#f5f3ec";
  mark.style.strokeWidth = "2px";
  mark.style.strokeLinejoin = "round";
  mark.style.paintOrder = "stroke";
  mark.textContent = translateLabel(spec.text);
  const tip = svgElement("title");
  tip.textContent = spec.tip(nodeData.title);
  mark.appendChild(tip);
  nodeGroup.appendChild(mark);
}

function appendRenameMark(nodeGroup, bounds, nodeData, fromId, line = 0) {
  const fromTitle = titleOf(fromId);
  const shown = fromTitle;
  const group = svgElement("g", { class: "rename-mark" });
  group.style.visibility = "visible";
  const centerX = bounds.x + bounds.width / 2;
  // 底衬中线对齐变化框底边（节点底边外 4）；与“上级未载”同时出现时顺延一行。
  const centerY = bounds.y + bounds.height + 4 + line * 11;
  const text = svgElement("text", {
    class: "cls-39",
    x: centerX,
    y: centerY,
    "text-anchor": "middle",
    "dominant-baseline": "central",
  });
  text.style.fontSize = "8px";
  const oldName = svgElement("tspan");
  oldName.style.fill = "#6f5a44";
  oldName.textContent = t('host.hierarchy.formerly', {title:shown});
  const tag = svgElement("tspan", { dx: "2" });
  tag.style.fill = "#a0432e";
  tag.textContent = t('host.renderer.renamed');
  text.append(oldName, tag);
  const backing = svgElement("rect", { rx: 2, ry: 2 });
  backing.style.fill = "#f5f3ec";
  backing.style.stroke = "#a0432e";
  backing.style.strokeWidth = "0.6px";
  const tip = svgElement("title");
  tip.textContent = t('host.hierarchy.rename_evidence', {title:nodeData.title,from:fromTitle});
  group.append(backing, text, tip);
  nodeGroup.appendChild(group);
  // 字宽随字体而定，挂进文档后按实际大小铺底衬；取不到尺寸时按每字 8 估算。
  let width = (shown.length + 3) * 8;
  try {
    const box = svgLocalBounds(text);
    if (box?.width) width = box.width;
  } catch { /* 未渲染时用估算值 */ }
  backing.setAttribute("x", String(centerX - width / 2 - 2.5));
  backing.setAttribute("y", String(centerY - 6));
  backing.setAttribute("width", String(width + 5));
  backing.setAttribute("height", "12");
}

function appendStepChangeFrame(nodeGroup, bounds, label) {
  const gap = 4;
  const frame = svgElement("rect", {
    style: "visibility: visible",
    class: "step-change-frame",
    x: bounds.x - gap,
    y: bounds.y - gap,
    width: bounds.width + gap * 2,
    height: bounds.height + gap * 2,
    rx: 3,
    fill: "none",
    stroke: "#a23a26",
    "stroke-width": 1.6,
    "stroke-dasharray": "4 2.5",
    "pointer-events": "none",
  });
  nodeGroup.appendChild(frame);
}
return { styleGhostNode, appendParentStatusMark, appendRenameMark, appendStepChangeFrame };
}
