import { label as translateLabel, locale, t } from "../../text/dict.js";
import * as d3 from "d3";
import { select } from "d3";
import { panScrollbarGeometry, panFromScrollbarOffset, focusPanToCenter, isHorizontalWheelGesture, rowRunStackLayerCount, virtualBusY } from "../../layout/hierarchy_layout.js";
import { svgElement } from "../../design/tokens.js";
import { fitDynamicNodeLabel } from "../../text/labels.js";
import { toggleInstitutionGroupIds, removeExpandedSubtree, mergeExpansionPaths } from "../../domain/hierarchy_model.js";

/** SVG-only viewport and clipping. All dimensions arrive from the layout layer. */
export function createHierarchyViewport(svg, area, templatePolygonBounds) {
  const clipId = "dynamic-tree-viewport-clip";
  const clipPath = document.createElementNS("http://www.w3.org/2000/svg", "clipPath");
  clipPath.id = clipId;
  const clipRect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  clipRect.setAttribute("x", String(area.left));
  clipRect.setAttribute("y", String(area.top));
  clipRect.setAttribute("width", String(area.right - area.left));
  clipRect.setAttribute("height", String(area.bottom - area.top));
  clipPath.appendChild(clipRect);
  const defs = svg.querySelector("defs");
  defs?.appendChild(clipPath);

  const nodeLabelClipId = "dynamic-tree-node-label-clip";
  const nodeLabelClipPath = document.createElementNS("http://www.w3.org/2000/svg", "clipPath");
  nodeLabelClipPath.id = nodeLabelClipId;
  nodeLabelClipPath.setAttribute("clipPathUnits", "userSpaceOnUse");
  const nodeLabelClipRect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  nodeLabelClipRect.setAttribute("x", String(templatePolygonBounds.x + 3));
  nodeLabelClipRect.setAttribute("y", String(templatePolygonBounds.y + 2));
  nodeLabelClipRect.setAttribute("width", String(templatePolygonBounds.width - 6));
  nodeLabelClipRect.setAttribute("height", String(templatePolygonBounds.height - 4));
  nodeLabelClipPath.appendChild(nodeLabelClipRect);
  defs?.appendChild(nodeLabelClipPath);

  const viewport = document.createElementNS("http://www.w3.org/2000/svg", "g");
  viewport.classList.add("dynamic-tree-viewport");
  viewport.setAttribute("clip-path", `url(#${clipId})`);
  const dragSurface = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  dragSurface.setAttribute("x", String(area.left));
  dragSurface.setAttribute("y", String(area.top));
  dragSurface.setAttribute("width", String(area.right - area.left));
  dragSurface.setAttribute("height", String(area.bottom - area.top));
  dragSurface.setAttribute("fill", "transparent");
  dragSurface.style.cursor = "grab";
  viewport.appendChild(dragSurface);

  // Keep the fade in viewport coordinates while the tree pans beneath it.
  // Alpha masking reveals the existing paper texture on both sidebar edges.
  const fadeWidth = Math.min(8, (area.right - area.left) / 4);
  const gradient = document.createElementNS("http://www.w3.org/2000/svg", "linearGradient");
  gradient.id = "dynamic-tree-edge-gradient";
  gradient.setAttribute("data-tree-fade-def", "");
  gradient.setAttribute("gradientUnits", "userSpaceOnUse");
  gradient.setAttribute("x1", String(area.left));
  gradient.setAttribute("x2", String(area.right));
  const edgeRatio = fadeWidth / (area.right - area.left);
  for (const [offset, opacity] of [[0, 0], [edgeRatio, 1], [1 - edgeRatio, 1], [1, 0]]) {
    const stop = document.createElementNS("http://www.w3.org/2000/svg", "stop");
    stop.setAttribute("offset", String(offset));
    stop.setAttribute("stop-color", "white");
    stop.setAttribute("stop-opacity", String(opacity));
    gradient.appendChild(stop);
  }
  const edgeMask = document.createElementNS("http://www.w3.org/2000/svg", "mask");
  edgeMask.id = "dynamic-tree-edge-mask";
  edgeMask.setAttribute("data-tree-fade-def", "");
  edgeMask.setAttribute("maskUnits", "userSpaceOnUse");
  edgeMask.setAttribute("maskContentUnits", "userSpaceOnUse");
  edgeMask.style.maskType = "alpha";
  const fadeRect = clipRect.cloneNode();
  for (const attribute of ["x", "y", "width", "height"]) {
    edgeMask.setAttribute(attribute, clipRect.getAttribute(attribute));
  }
  fadeRect.setAttribute("fill", "url(#dynamic-tree-edge-gradient)");
  edgeMask.appendChild(fadeRect);
  defs?.append(gradient, edgeMask);
  const fadedContent = document.createElementNS("http://www.w3.org/2000/svg", "g");
  fadedContent.setAttribute("mask", "url(#dynamic-tree-edge-mask)");
  viewport.appendChild(fadedContent);
  const layer = document.createElementNS("http://www.w3.org/2000/svg", "g");
  layer.classList.add("dynamic-tree-layer");
  fadedContent.appendChild(layer);

  return { viewport, layer, dragSurface, nodeLabelClipId,
    updateEdgeFade(leftOverflow, rightOverflow) {
      gradient.firstElementChild.setAttribute('stop-opacity', String(1 - Math.min(1, leftOverflow / fadeWidth)));
      gradient.lastElementChild.setAttribute('stop-opacity', String(1 - Math.min(1, rightOverflow / fadeWidth)));
    },
  };
}

/** Bind panning to a completed geometry. This controller never lays out nodes. */
export function bindHierarchyPan({ svg, viewport, layer, dragSurface, updateEdgeFade, area, pan,
  contentLeft, contentRight, contentWidth, viewportWidth, contentHeight, viewportHeight,
  minPan, maxPan, minPanY, maxPanY, hierarchyNodes, nodeLayout, expandedDetailId }) {
  const panControls = document.createElementNS("http://www.w3.org/2000/svg", "g");
  panControls.classList.add("dynamic-tree-pan-controls");
  viewport.appendChild(panControls);
  const makePanRect = (className, attributes) => {
    const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    rect.classList.add(className, "dynamic-tree-scroll-control");
    Object.entries(attributes).forEach(([name, value]) => rect.setAttribute(name, String(value)));
    panControls.appendChild(rect);
    return rect;
  };
  let horizontalTrack = null;
  let horizontalThumb = null;
  let horizontalHitArea = null;
  if (contentWidth > viewportWidth) {
    horizontalHitArea = makePanRect("dynamic-tree-scroll-hit-horizontal", {
      x: area.left,
      y: area.bottom - 13,
      width: viewportWidth,
      height: 13,
      fill: "transparent",
    });
    horizontalTrack = makePanRect("dynamic-tree-scroll-track-horizontal", {
      x: area.left,
      y: area.bottom - 6,
      width: viewportWidth,
      height: 1.5,
      rx: 0.75,
      fill: "#563905",
      opacity: 0.2,
    });
    horizontalTrack.style.pointerEvents = "none";
    horizontalThumb = makePanRect("dynamic-tree-scroll-thumb-horizontal", {
      x: area.left,
      y: area.bottom - 7.4,
      width: 42,
      height: 4.2,
      rx: 2.1,
      fill: "#563905",
      opacity: 0.7,
    });
    horizontalHitArea.style.cursor = "ew-resize";
    horizontalThumb.style.cursor = "grab";
  }
  let verticalTrack = null;
  let verticalThumb = null;
  let verticalHitArea = null;
  if (contentHeight > viewportHeight) {
    verticalHitArea = makePanRect("dynamic-tree-scroll-hit-vertical", {
      x: area.right - 13,
      y: area.top,
      width: 13,
      height: viewportHeight,
      fill: "transparent",
    });
    verticalTrack = makePanRect("dynamic-tree-scroll-track-vertical", {
      x: area.right - 6,
      y: area.top,
      width: 1.5,
      height: viewportHeight,
      rx: 0.75,
      fill: "#563905",
      opacity: 0.2,
    });
    verticalTrack.style.pointerEvents = "none";
    verticalThumb = makePanRect("dynamic-tree-scroll-thumb-vertical", {
      x: area.right - 7.4,
      y: area.top,
      width: 4.2,
      height: 42,
      rx: 2.1,
      fill: "#563905",
      opacity: 0.7,
    });
    verticalHitArea.style.cursor = "ns-resize";
    verticalThumb.style.cursor = "grab";
  }
  const updatePanControls = () => {
    if (horizontalThumb) {
      const geometry = panScrollbarGeometry({
        viewportSize: viewportWidth,
        contentSize: contentWidth,
        minPan,
        maxPan,
        currentPan: pan.x,
      });
      horizontalThumb.setAttribute("x", String(area.left + geometry.thumbOffset));
      horizontalThumb.setAttribute("width", String(geometry.thumbSize));
    }
    if (verticalThumb) {
      const geometry = panScrollbarGeometry({
        viewportSize: viewportHeight,
        contentSize: contentHeight,
        minPan: minPanY,
        maxPan: maxPanY,
        currentPan: pan.y,
      });
      verticalThumb.setAttribute("y", String(area.top + geometry.thumbOffset));
      verticalThumb.setAttribute("height", String(geometry.thumbSize));
    }
  };
  let panFrame = null;
  const paintPan = () => {
    panFrame = null;
    layer.setAttribute("transform", `translate(${pan.x} ${pan.y})`);
    updateEdgeFade(Math.max(0, area.left - (contentLeft + pan.x)), Math.max(0, contentRight + pan.x - area.right));
    updatePanControls();
  };
  const applyHierarchyPan = (nextPanX, nextPanY = pan.y, batch = false) => {
    const prevX = pan.x, prevY = pan.y;
    // 切年过渡必须沿用切换前的画布偏移。新年份的内容范围不同，
    // 如果此处立即按新范围 clamp，会在正式节点生成的瞬间把整棵树
    // 向上/向下推一段距离，过渡层随后只能表现为“最后一帧跳动”。
    // 过渡结束后 pan.transitionOverride 已清空，用户拖拽和
    // 滚轮仍然走正常边界裁剪。
    if (pan.transitionOverride) {
      pan.x = nextPanX;
      pan.y = nextPanY;
    } else {
      pan.x = Math.max(minPan, Math.min(maxPan, nextPanX));
      pan.y = Math.max(minPanY, Math.min(maxPanY, nextPanY));
    }
    if (batch) {
      if (prevX === pan.x && prevY === pan.y) return;
      if (panFrame == null) panFrame = requestAnimationFrame(paintPan);
    } else {
      if (panFrame != null) cancelAnimationFrame(panFrame);
      paintPan();
    }
  };
  // 供键盘左右键平移使用；每次重绘都会以最新的边界重新挂载。
  svg.__panHierarchyBy = (dx) => applyHierarchyPan(pan.x + dx, pan.y);
  if (horizontalHitArea && horizontalThumb) {
    d3.select(horizontalHitArea).on("click.tree-scroll", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const geometry = panScrollbarGeometry({
        viewportSize: viewportWidth,
        contentSize: contentWidth,
        minPan,
        maxPan,
        currentPan: pan.x,
      });
      const [pointerX] = d3.pointer(event, viewport);
      const offset = pointerX - area.left - geometry.thumbSize / 2;
      applyHierarchyPan(
        panFromScrollbarOffset(offset, geometry.thumbTravel, minPan, maxPan),
        pan.y
      );
    });
    d3.select(horizontalThumb).call(
      d3.drag()
        .on("start", (event) => {
          event.sourceEvent?.stopPropagation();
          horizontalThumb.style.cursor = "grabbing";
        })
        .on("drag", (event) => {
          const geometry = panScrollbarGeometry({
            viewportSize: viewportWidth,
            contentSize: contentWidth,
            minPan,
            maxPan,
            currentPan: pan.x,
          });
          applyHierarchyPan(
            panFromScrollbarOffset(
              geometry.thumbOffset + event.dx,
              geometry.thumbTravel,
              minPan,
              maxPan
            ),
            pan.y
          );
        })
        .on("end", () => {
          horizontalThumb.style.cursor = "grab";
        })
    );
  }
  if (verticalHitArea && verticalThumb) {
    d3.select(verticalHitArea).on("click.tree-scroll", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const geometry = panScrollbarGeometry({
        viewportSize: viewportHeight,
        contentSize: contentHeight,
        minPan: minPanY,
        maxPan: maxPanY,
        currentPan: pan.y,
      });
      const [, pointerY] = d3.pointer(event, viewport);
      const offset = pointerY - area.top - geometry.thumbSize / 2;
      applyHierarchyPan(
        pan.x,
        panFromScrollbarOffset(offset, geometry.thumbTravel, minPanY, maxPanY)
      );
    });
    d3.select(verticalThumb).call(
      d3.drag()
        .on("start", (event) => {
          event.sourceEvent?.stopPropagation();
          verticalThumb.style.cursor = "grabbing";
        })
        .on("drag", (event) => {
          const geometry = panScrollbarGeometry({
            viewportSize: viewportHeight,
            contentSize: contentHeight,
            minPan: minPanY,
            maxPan: maxPanY,
            currentPan: pan.y,
          });
          applyHierarchyPan(
            pan.x,
            panFromScrollbarOffset(
              geometry.thumbOffset + event.dy,
              geometry.thumbTravel,
              minPanY,
              maxPanY
            )
          );
        })
        .on("end", () => {
          verticalThumb.style.cursor = "grab";
        })
    );
  }
  const panOverride = pan.transitionOverride;
  let nextPanX = panOverride?.x ?? pan.x;
  let nextPanY = panOverride?.y ?? pan.y;
  if (!panOverride && pan.focusId != null) {
    const focusNode = hierarchyNodes.find((node) => !node.data.isGhost && node.data.id === pan.focusId)
      || hierarchyNodes.find((node) => node.data.isGhost && node.data.ghostOf === pan.focusId);
    if (focusNode) {
      const focusLayout = nodeLayout.get(focusNode);
      if (focusLayout) {
        nextPanX = focusPanToCenter(
          focusLayout.x,
          (area.left + area.right) / 2,
          minPan,
          maxPan,
        );
        if (focusLayout.top != null && focusLayout.bottom != null) {
          const focusCenterY = (focusLayout.top + focusLayout.bottom) / 2;
          if (focusLayout.top + nextPanY < area.top + 12 || focusLayout.bottom + nextPanY > area.bottom - 12) {
            nextPanY = focusPanToCenter(
              focusCenterY,
              (area.top + area.bottom) / 2,
              minPanY,
              maxPanY,
            );
          }
        }
      }
    }
    pan.focusId = null;
  }
  const expandedLayout = nodeLayout.get(
    hierarchyNodes.find((node) => (
      !node.data.isVirtual && node.data.id === expandedDetailId
    ))
  );
  if (expandedLayout && !panOverride) {
    const detailLeft = expandedLayout.left + nextPanX;
    const detailRight = expandedLayout.right + nextPanX;
    const detailTop = expandedLayout.top + nextPanY;
    const detailBottom = expandedLayout.bottom + nextPanY;
    if (detailLeft < area.left) nextPanX += area.left - detailLeft;
    if (detailRight > area.right) nextPanX -= detailRight - area.right;
    if (detailTop < area.top) nextPanY += area.top - detailTop;
    if (detailBottom > area.bottom) nextPanY -= detailBottom - area.bottom;
  }
  applyHierarchyPan(nextPanX, nextPanY);

  d3.select(viewport)
    .call(d3.drag()
      .filter((event) => (
        !event.target.closest?.(".dynamic-tree-node")
        && !event.target.closest?.(".dynamic-tree-scroll-control")
        && !event.target.closest?.(".step-ghost-move")
        && !event.target.closest?.(".row-run-close")
      ))
      .on("start", () => {
        dragSurface.style.cursor = "grabbing";
      })
      .on("drag", (event) => {
        applyHierarchyPan(pan.x + event.dx, pan.y + event.dy, true);
      })
      .on("end", () => {
        dragSurface.style.cursor = "grab";
      }))
    .on("wheel.tree-pan", (event) => {
      const horizontalGesture = isHorizontalWheelGesture(event);
      if (horizontalGesture) {
        event.preventDefault();
        event.stopPropagation();
      }
      if (event.ctrlKey) return;
      if (contentWidth <= viewportWidth && contentHeight <= viewportHeight) return;
      event.preventDefault();
      event.stopPropagation();
      if (contentHeight > viewportHeight && !event.shiftKey && Math.abs(event.deltaY) >= Math.abs(event.deltaX)) {
        applyHierarchyPan(pan.x, pan.y - event.deltaY, true);
      } else {
        const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
        applyHierarchyPan(pan.x - delta, pan.y, true);
      }
    }, { passive: false });

}

/**
 * 层级视图同级当年无变化机构自动折叠汇总格（`row-run-node`）建模与绘制模块。
 */
export const ROW_RUN_INK = "#563905";
export const ROW_RUN_OUTLINE = "#b8a98c";
export const ROW_RUN_STATE_TEXT = { certain: "确定", presumed: "推定", possible: "可能", weak: "弱推定" };
export const ROW_RUN_CARD_PAPER = "#fbfaf7";
export const ROW_RUN_CARD_INK = "#563905";
export const ROW_RUN_CLOSE_WIDTH = 18;
export const ROW_RUN_BRACKET_OPACITY = 0.78;
export const ROW_RUN_BRACKET_WIDTH = 1.4;
export const ROW_RUN_BRACKET_GAP = 12;
export const ROW_RUN_LABEL_FONT = "FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif";
const ROW_RUN_STACK_DX = 3.2;
const ROW_RUN_STACK_DY = 2.8;
const ROW_RUN_SHOULDER_DROP = 3.76;

/** Aggregated rows render already classified model members; expansion is an action. */
export function createCollapsedRows({ onExpand, onCollapse }) {
let rowRunCardSerial = 0;
function renderRowRunNode(nodeGroup, data, bounds, label) {
  nodeGroup.classList.add("row-run-node");
  nodeGroup.querySelector("g.cls-81")?.remove();
  const count = data.memberTitles?.length || 0;
  nodeGroup.setAttribute("aria-label", t('host.hierarchy.expand_row', {title:translateLabel(data.title),count}));
  // 框线沿用普通机构的确定性画法：主牌与叠层均保持透明（fill: none）以完整透出画布宣纸纹理，绝不加异色色块。
  const state = data.memberStates?.[0] || "certain";
  nodeGroup.classList.toggle("is-undated-entity", state === "undated");
  nodeGroup.classList.toggle("is-possible-entity", state === "possible");
  nodeGroup.classList.toggle("is-presumed-entity", state === "presumed");
  nodeGroup.classList.toggle("is-weak-presumed-entity", state === "weak");

  const doc = nodeGroup.ownerDocument;
  for (const shape of nodeGroup.querySelectorAll("polygon")) {
    shape.style.fill = "none";
    shape.style.stroke = ROW_RUN_INK;
    shape.classList.toggle("possible-existence-outline", state === "possible");
    shape.classList.toggle("undated-existence-outline", state === "undated");
  }

  const stackLayers = rowRunStackLayerCount(count);
  if (bounds && stackLayers > 0) {
    const xLeft = bounds.x;
    const xRight = bounds.x + bounds.width;
    const yShoulder = bounds.y + ROW_RUN_SHOULDER_DROP;
    const yBottom = bounds.y + bounds.height;
    for (let layerIndex = 1; layerIndex <= stackLayers; layerIndex += 1) {
      const prevOx = (layerIndex - 1) * ROW_RUN_STACK_DX;
      const prevOy = (layerIndex - 1) * ROW_RUN_STACK_DY;
      const ox = layerIndex * ROW_RUN_STACK_DX;
      const oy = layerIndex * ROW_RUN_STACK_DY;
      const points = [
        `${(xRight + prevOx + 0.6).toFixed(2)},${(yShoulder + oy).toFixed(2)}`,
        `${(xRight + ox).toFixed(2)},${(yShoulder + oy).toFixed(2)}`,
        `${(xRight + ox).toFixed(2)},${(yBottom + oy).toFixed(2)}`,
        `${(xLeft + ox).toFixed(2)},${(yBottom + oy).toFixed(2)}`,
        `${(xLeft + ox).toFixed(2)},${(yBottom + prevOy + 0.6).toFixed(2)}`,
      ].join(" ");
      const edge = svgElement("polyline", {
        class: "row-run-stack-back",
        points,
        fill: "none",
        stroke: ROW_RUN_INK,
        "stroke-width": "1.45",
        "stroke-miterlimit": "10",
        "pointer-events": "none",
      }, doc);
      edge.classList.toggle("possible-existence-outline", state === "possible");
      edge.classList.toggle("undated-existence-outline", state === "undated");
      nodeGroup.appendChild(edge);
    }
  }

  const representativeTitle = data.representativeTitle || data.memberTitles?.[0] || data.title;
  if (label && bounds) {
    const labelBounds = count >= 2
      ? { ...bounds, height: Math.max(54, bounds.height - 16) }
      : bounds;
    fitDynamicNodeLabel(label, representativeTitle, labelBounds);
  }

  if (bounds && count >= 2) {
    const badgeText = locale.value === "zh-CN" ? `等${count}` : `×${count}`;
    const cx = bounds.x + bounds.width / 2;
    const cy = bounds.y + bounds.height - 1.5;
    const badgeW = Math.max(25, Math.min(bounds.width - 2, badgeText.length * 6.5 + 8));
    const badgeH = 13.5;
    const badgeGroup = svgElement("g", {
      class: "row-run-count-badge",
      "pointer-events": "none",
    }, doc);
    const pill = svgElement("rect", {
      class: "row-run-count-pill",
      x: cx - badgeW / 2,
      y: cy - badgeH / 2,
      width: badgeW,
      height: badgeH,
      rx: 2.5,
      fill: ROW_RUN_CARD_PAPER,
      stroke: ROW_RUN_INK,
      "stroke-width": 1.15,
    }, doc);
    pill.classList.toggle("possible-existence-outline", state === "possible");
    pill.classList.toggle("undated-existence-outline", state === "undated");
    badgeGroup.appendChild(pill);
    const badgeLabel = svgElement("text", {
      class: "row-run-count-label",
      x: cx,
      y: cy + 0.35,
      "text-anchor": "middle",
      "dominant-baseline": "central",
      fill: "#351704",
      "font-size": "9.2",
      "font-family": ROW_RUN_LABEL_FONT,
    }, doc);
    badgeLabel.textContent = badgeText;
    badgeGroup.appendChild(badgeLabel);
    nodeGroup.appendChild(badgeGroup);
  }

  const hitArea = nodeGroup.querySelector(".dynamic-tree-node-hit-area");
  if (hitArea && bounds && stackLayers > 0) {
    hitArea.setAttribute("width", String(bounds.width + stackLayers * ROW_RUN_STACK_DX));
    hitArea.setAttribute("height", String(bounds.height + Math.max(stackLayers * ROW_RUN_STACK_DY, 6)));
  }

  // 悬停：框线加深，正下方浮出名录卡片；机构名样式保持不变。
  const outlines = [
    ...nodeGroup.querySelectorAll("polygon"),
    ...nodeGroup.querySelectorAll(".row-run-stack-back"),
  ];
  let card = null;
  const showCard = () => {
    outlines.forEach((shape) => { shape.style.strokeOpacity = "1"; });
    if (!bounds || card) return;
    // 画布底纹是根 SVG 下的一张纸纹图片，卡片引用同一张作底。
    const paper = nodeGroup.ownerSVGElement?.querySelector(":scope > image");
    if (paper && !paper.id) paper.id = "design-paper-texture";
    card = rowRunCard(data, bounds, paper?.id || null);
    const transform = nodeGroup.getAttribute("transform") || "";
    const dropOffset = 11 + stackLayers * ROW_RUN_STACK_DY;
    card.setAttribute("transform", `${transform} translate(${bounds.x} ${bounds.y + bounds.height + dropOffset})`);
    nodeGroup.parentNode?.appendChild(card);
  };
  const hideCard = () => {
    outlines.forEach((shape) => { shape.style.strokeOpacity = ""; });
    card?.remove();
    card = null;
  };
  nodeGroup.addEventListener("mouseenter", showCard);
  nodeGroup.addEventListener("mouseleave", hideCard);
  nodeGroup.addEventListener("focus", showCard);
  nodeGroup.addEventListener("blur", hideCard);
  const open = (event) => {
    event.preventDefault();
    event.stopPropagation();
    hideCard();
    onExpand(data);
  };
  d3.select(nodeGroup)
    .on("click.row-run", open)
    .on("dblclick.row-run", (event) => { event.preventDefault(); event.stopPropagation(); })
    .on("keydown.row-run", (event) => { if (event.key === "Enter" || event.key === " ") open(event); });
}

function rowRunCard(data, bounds, textureId = null) {
  const names = data.memberTitles;
  const columns = Math.min(4, Math.max(1, Math.ceil(names.length / 5)));
  const perColumn = Math.ceil(names.length / columns);
  const fontSize = 11.5;
  const lineHeight = 15;
  const columnWidth = Math.max(...names.map((name) => name.length)) * fontSize + 16;
  const states = Object.keys(ROW_RUN_STATE_TEXT).filter((state) => data.memberStates.includes(state));
  const head = t('host.hierarchy.unchanged', {count:names.length,states:states.map(state => translateLabel(ROW_RUN_STATE_TEXT[state])).join(locale.value === "zh-CN" ? "、" : ", ")});
  const width = Math.max(head.length * 11 + 20, columns * columnWidth + 4);
  const height = 24 + perColumn * lineHeight + 6;
  const notch = 6;
  const tipX = bounds.width / 2;
  const doc = globalThis.document;
  const card = svgElement("g", { class: "row-run-card", "pointer-events": "none" }, doc);
  const outline = `M0 ${notch}H${tipX - notch}L${tipX} 0L${tipX + notch} ${notch}H${width}V${notch + height}H0Z`;
  card.appendChild(svgElement("path", { d: outline, fill: ROW_RUN_CARD_PAPER }, doc));
  if (textureId) {
    const clipId = `row-run-card-clip-${rowRunCardSerial += 1}`;
    const clip = svgElement("clipPath", { id: clipId }, doc);
    clip.appendChild(svgElement("path", { d: outline }, doc));
    card.appendChild(clip);
    card.appendChild(svgElement("use", { href: `#${textureId}`, "clip-path": `url(#${clipId})` }, doc));
  }
  card.appendChild(svgElement("path", {
    d: outline, fill: "none", stroke: ROW_RUN_CARD_INK, "stroke-width": 1, "stroke-linejoin": "miter",
  }, doc));
  const text = (x, y, value, size, color) => {
    const element = svgElement("text", { x, y }, doc);
    element.style.fontSize = `${size}px`;
    element.style.fill = color;
    element.textContent = value;
    card.appendChild(element);
  };
  text(10, notch + 16, head, 11, "#918069");
  names.forEach((name, index) => {
    const column = Math.floor(index / perColumn);
    text(10 + column * columnWidth, notch + 34 + (index % perColumn) * lineHeight, name, fontSize, "#351704");
  });
  return card;
}

function setRowRunBracketHover(paths, on) {
  paths.forEach((path) => {
    path.setAttribute("stroke-opacity", on ? "1" : String(ROW_RUN_BRACKET_OPACITY));
    path.setAttribute("stroke-width", on ? "2.1" : String(ROW_RUN_BRACKET_WIDTH));
  });
}

function rowRunBracketPath(d, className = "row-run-bracket", doc = globalThis.document) {
  return svgElement("path", {
    class: className, d, fill: "none", stroke: ROW_RUN_INK,
    "stroke-opacity": ROW_RUN_BRACKET_OPACITY, "stroke-width": ROW_RUN_BRACKET_WIDTH,
    "stroke-linecap": "round", "pointer-events": "none",
  }, doc);
}

function renderRowRunClose(nodeGroup, data) {
  nodeGroup.replaceChildren();
  nodeGroup.classList.add("row-run-close");
  nodeGroup.removeAttribute("data-entity-id");
  nodeGroup.setAttribute("aria-label", t('host.viewport.collapse_this_group_into_one_node'));
  nodeGroup.style.cursor = "pointer";
  const collapse = (event) => {
    event.preventDefault();
    event.stopPropagation();
    onCollapse(data);
  };
  d3.select(nodeGroup)
    .on("click.row-run", collapse)
    .on("dblclick.row-run", (event) => { event.preventDefault(); event.stopPropagation(); })
    .on("keydown.row-run", (event) => { if (event.key === "Enter" || event.key === " ") collapse(event); });
}

function resolveOpenRunBusY(parent, members, nodeLayout) {
  const memberTops = members.map((node) => nodeLayout.get(node)?.top).filter(Number.isFinite);
  const minMemberTop = memberTops.length ? Math.min(...memberTops) : 0;
  if (!parent || parent.data?.isLayoutRoot) return minMemberTop - 9.5;
  const parentLayout = nodeLayout.get(parent);
  if (!parentLayout) return minMemberTop - 9.5;
  const siblingTops = (parent.children || [])
    .filter((child) => !child.data?.isRunClose)
    .map((child) => nodeLayout.get(child)?.top)
    .filter(Number.isFinite);
  const targetTop = siblingTops.length ? Math.min(...siblingTops) : minMemberTop;
  if (parent.data?.isInstitutionGroup || parent.data?.isVirtual) {
    return virtualBusY(parentLayout.bottom, targetTop, parent.depth);
  }
  return (parentLayout.bottom + targetTop) / 2;
}

function appendOpenRunRails(layer, hierarchyNodes, nodeLayout) {
  const doc = layer.ownerDocument;
  const escapeId = (value) => (typeof CSS !== "undefined" && CSS.escape ? CSS.escape(String(value)) : String(value));
  const groupOf = (node) => layer.querySelector?.(`.dynamic-tree-node[data-layout-id="${escapeId(node.data.id)}"]`) || null;
  const groupedMembers = new Map();
  for (const node of hierarchyNodes) {
    const key = node.data?.openRunKey;
    if (!key || node.data?.isRun || node.data?.isRunClose) continue;
    if (!groupedMembers.has(key)) groupedMembers.set(key, []);
    groupedMembers.get(key).push(node);
  }
  for (const [runKey, rawMembers] of groupedMembers) {
    const members = [...rawMembers]
      .filter((node) => nodeLayout.has(node))
      .sort((a, b) => nodeLayout.get(a).x - nodeLayout.get(b).x);
    if (!members.length) continue;
    const parent = members[0].parent || null;
    const firstLayout = nodeLayout.get(members[0]);
    const lastLayout = nodeLayout.get(members.at(-1));
    const busY = resolveOpenRunBusY(parent, members, nodeLayout);
    const spanLeft = members.length > 1
      ? firstLayout.x
      : (firstLayout.left ?? firstLayout.x - 17) + 3;
    const spanRight = members.length > 1
      ? lastLayout.x
      : (lastLayout.right ?? lastLayout.x + 17) - 3;
    const rail = rowRunBracketPath(
      `M${spanLeft} ${busY + 4.5}V${busY}H${spanRight}V${busY + 4.5}`,
      "row-run-rail",
      doc,
    );
    layer.appendChild(rail);

    const count = members[0].data.openRunCount || members.length;
    const pillText = locale.value === "zh-CN"
      ? `收起 ${count}`
      : `${translateLabel("收起")} ${count}`;
    const pillX = (spanLeft + spanRight) / 2;
    const pillY = busY;
    const pillW = Math.max(40, pillText.length * 7.2 + 12);
    const pillH = 14.5;
    const pillGroup = svgElement("g", {
      class: "row-run-close row-run-bus-pill",
      "data-run-key": runKey,
      role: "button",
      tabindex: "0",
      "aria-label": t('host.viewport.collapse_this_group_into_one_node'),
    }, doc);
    pillGroup.style.cursor = "pointer";
    const hit = svgElement("rect", {
      x: pillX - pillW / 2 - 4,
      y: pillY - 11,
      width: pillW + 8,
      height: 22,
      fill: "transparent",
      "pointer-events": "all",
    }, doc);
    const surface = svgElement("rect", {
      class: "row-run-bus-pill-surface",
      x: pillX - pillW / 2,
      y: pillY - pillH / 2,
      width: pillW,
      height: pillH,
      rx: pillH / 2,
      fill: ROW_RUN_CARD_PAPER,
      stroke: ROW_RUN_INK,
      "stroke-width": 1.1,
      "pointer-events": "none",
    }, doc);
    const label = svgElement("text", {
      class: "row-run-bus-pill-label",
      x: pillX,
      y: pillY + 0.35,
      "text-anchor": "middle",
      "dominant-baseline": "central",
      fill: "#351704",
      "font-size": "9.5",
      "font-family": ROW_RUN_LABEL_FONT,
      "pointer-events": "none",
    }, doc);
    label.textContent = pillText;
    const tip = svgElement("title", {}, doc);
    tip.textContent = t('host.viewport.collapse_into_one_node');
    pillGroup.append(hit, surface, label, tip);
    layer.appendChild(pillGroup);

    const siblings = parent?.children || [];
    const memberGroups = members.map(groupOf).filter(Boolean);
    const otherGroups = siblings
      .filter((node) => !members.includes(node) && !node.data?.isRunClose)
      .map(groupOf)
      .filter(Boolean);
    const hover = (on) => {
      setRowRunBracketHover([rail], on);
      surface.setAttribute("fill", on ? "#efe6d5" : ROW_RUN_CARD_PAPER);
      surface.setAttribute("stroke-width", on ? "1.55" : "1.1");
      label.setAttribute("fill", "#351704");
      memberGroups.forEach((group) => {
        group.querySelectorAll("polygon, .row-run-stack-back").forEach((shape) => { shape.style.strokeOpacity = on ? "1" : ""; });
      });
      otherGroups.forEach((group) => { group.style.opacity = on ? "0.32" : ""; });
    };
    pillGroup.addEventListener("mouseenter", () => hover(true));
    pillGroup.addEventListener("mouseleave", () => hover(false));
    pillGroup.addEventListener("focus", () => hover(true));
    pillGroup.addEventListener("blur", () => hover(false));
    const collapse = (event) => {
      event.preventDefault();
      event.stopPropagation();
      onCollapse({ runKey });
    };
    d3.select(pillGroup)
      .on("click.row-run", collapse)
      .on("dblclick.row-run", (event) => { event.preventDefault(); event.stopPropagation(); })
      .on("keydown.row-run", (event) => { if (event.key === "Enter" || event.key === " ") collapse(event); });
  }
}
return { renderRowRunNode, renderRowRunClose, appendOpenRunRails };
}

/** Owns node input dispatch and expansion transitions; application selections use named actions. */
export function createNodeSelectionController({ expansion, getOpenRuns, subtreeIds, actions }) {
function bindNode(nodeGroup, node) {
    const toggleVirtualNode = (event) => {
      event.preventDefault();
      event.stopPropagation();
      expansion.pendingYearExpansion = null;
      actions.prepareVirtual(node.data);
      if (node.data.isInstitutionGroup) {
        const wasExpanded = expansion.expandedInstitutionGroupIds.includes(node.data.id);
        expansion.expandedInstitutionGroupIds = toggleInstitutionGroupIds(
          expansion.expandedInstitutionGroupIds,
          node.data.id,
        );
        if (!wasExpanded) expansion.lastExpandedInstitutionGroupId = node.data.id;
        if (wasExpanded) {
          const members = new Set(node.data.memberEntityIds || []);
          expansion.expandedHierarchyPath = expansion.expandedHierarchyPath.filter((id) => !members.has(id));
          if (members.has(expansion.lastExpandedHierarchyId)) expansion.lastExpandedHierarchyId = expansion.expandedHierarchyPath.at(-1) ?? null;
          const rowKeys = new Set([String(node.data.id), ...[...members].map(String)]);
          for (const key of getOpenRuns()) if (rowKeys.has(key.split("|")[0])) getOpenRuns().delete(key);
        }
        if (!wasExpanded) {
          actions.revealBranch(node.data);
        }
      } else if (expansion.collapsedHierarchyIds.has(node.data.id)) {
        actions.revealBranch(node.data);
        expansion.collapsedHierarchyIds.delete(node.data.id);
      } else {
        expansion.collapsedHierarchyIds.add(node.data.id);
        expansion.expandedHierarchyPath = [];
        expansion.lastExpandedHierarchyId = null;
      }
      actions.refresh();
    };
    const nodeSelection = select(nodeGroup)
      .on("dblclick.dynamic-tree", (event) => {
        // 双击由下方 click 自行识别；这里只阻止浏览器选中页面文字。
        event.preventDefault();
        event.stopPropagation();
      })
      .on("click.dynamic-tree", (event) => {
        event.preventDefault();
        event.stopPropagation();
        // 双击设观察对象暂时停用：单击立即执行，不再等 NODE_DOUBLE_CLICK_MS 的双击判定。
        actions.flushPending();
        const run = () => {
          // 阅读详情或手动展开不结束本步变化；只解除旧展开态的自动恢复。
          actions.prepareClick();
          if (node.data.isVirtual) {
            toggleVirtualNode(event);
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          actions.selectEntity(node.data);
          expansion.pendingYearExpansion = null;
          if (node.data.childCount) {
            const expandedIndex = expansion.expandedHierarchyPath.indexOf(node.data.id);
            if (expandedIndex >= 0) {
              expansion.expandedHierarchyPath = removeExpandedSubtree(
                expansion.expandedHierarchyPath,
                subtreeIds(node.data.id)
              );
              expansion.lastExpandedHierarchyId = expansion.expandedHierarchyPath.at(-1) ?? null;
            } else {
              actions.revealBranch(node.data);
              const fallbackPath = node.ancestors().reverse().filter(ancestor => !ancestor.data.isVirtual).map(ancestor => ancestor.data.id);
              expansion.expandedHierarchyPath = mergeExpansionPaths(
                expansion.expandedHierarchyPath,
                fallbackPath,
              );
              expansion.lastExpandedHierarchyId = node.data.id;
            }
          }
          actions.refresh();
        };
        run();
      });
    nodeSelection.on("keydown.dynamic-tree", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (node.data.isVirtual) {
        toggleVirtualNode(event);
      } else {
        event.preventDefault();
        event.stopPropagation();
        nodeGroup.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      }
    });
}

function bindGhost(nodeGroup, node) {
      const inspectGhost = (event) => {
        event.preventDefault();
        event.stopPropagation();
        actions.inspectGhost(node.data);
      };
      select(nodeGroup).on("click.ghost-detail", (event) => {
        event.preventDefault();
        event.stopPropagation();
        actions.queueGhost(node.data, () => inspectGhost(event));
      }).on("dblclick.ghost-detail", (event) => {
        event.preventDefault();
        event.stopPropagation();
      })
        .on("keydown.ghost-detail", (event) => {
          if (event.key === "Enter" || event.key === " ") inspectGhost(event);
        });
}
return { bindNode, bindGhost };
}

/** Shared change/name tooltip. Content is supplied by the history model. */
export function createHoverCard({ getCardElement, onChange, afterRender = () => Promise.resolve(),
  browser = globalThis.window, hideDelay = 140 } = {}) {
  let timer = null, anchor = null, revision = 0, disposed = false, listening = false;
  function keep() { if (timer != null) browser.clearTimeout(timer); timer = null; }
  function hide() {
    revision++; keep(); anchor?.removeAttribute('aria-describedby'); anchor = null; onChange(null);
  }
  function scheduleHide() { keep(); if (!disposed) timer = browser.setTimeout(hide, hideDelay); }
  function dismiss(event) {
    if (event.type === 'keydown' && event.key !== 'Escape') return;
    if (event.type === 'scroll' && getCardElement()?.contains(event.target)) return;
    hide();
  }
  async function show(nextAnchor, payload) {
    hide();
    if (disposed || !payload) return;
    const generation = revision;
    anchor = nextAnchor; anchor.setAttribute('aria-describedby', 'hierarchy-change-hover');
    const hover = { when:'', lines:[], ...payload, style:{left:'0px',top:'0px',visibility:'hidden'} };
    onChange(hover);
    await afterRender();
    if (disposed || generation !== revision || anchor !== nextAnchor || !anchor.isConnected) return;
    const card = getCardElement()?.getBoundingClientRect();
    if (!card) return;
    const box = anchor.getBoundingClientRect();
    const left = box.right + 12 + card.width <= browser.innerWidth - 12
      ? box.right + 12 : box.left - card.width - 12;
    onChange({ ...hover, style: {
      left:`${Math.max(12,Math.min(left,browser.innerWidth-card.width-12))}px`,
      top:`${Math.max(12,Math.min(box.top,browser.innerHeight-card.height-12))}px`,
    } });
  }
  function listen() {
    if (listening || disposed) return;
    listening = true;
    browser.addEventListener('resize',dismiss);
    browser.addEventListener('scroll',dismiss,true);
    browser.addEventListener('keydown',dismiss);
  }
  function dispose() {
    disposed = true; hide();
    if (!listening) return;
    browser.removeEventListener('resize',dismiss);
    browser.removeEventListener('scroll',dismiss,true);
    browser.removeEventListener('keydown',dismiss);
    listening = false;
  }
  return { keep, hide, scheduleHide, dismiss, show, listen, dispose };
}

/**
 * 判断事件目标是否位于文本输入框、下拉框或可编辑富文本容器内，避免抢占用户输入按键。
 * @param {EventTarget|null} target 事件目标对象
 * @returns {boolean} 是否处于文本输入焦点内
 */
/**
 * 层级视图键盘交互控制器：处理左右方向键水平平移画布及输入控件焦点避让。
 */
export function defaultTypingTarget(target) {
  return typeof Element !== 'undefined' && target instanceof Element
    && Boolean(target.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']"));
}

/** Keyboard navigation uses the same change targets as visible node controls. */
export function createHierarchyKeyboard({getSvg,getAnchorId,getSummary,titleOf,jumpTo,stepYear,
  panStep=160,isTypingTarget=defaultTypingTarget,pan:customPan}) {
  const pan=(...args)=>customPan ? customPan(...args) : panHierarchyHorizontally(...args);
  function panHierarchyHorizontally(direction, multiplier = 1) {
    const svg = getSvg();
    if (!svg?.__panHierarchyBy) return false;
    svg.__panHierarchyBy(-direction * panStep * multiplier);
    return true;
  }

  function jumpObservedChange(direction) {
    const id = getAnchorId();
    if (id == null) return false;
    const summary = getSummary({ data: { id } });
    const target = summary?.[direction < 0 ? "past" : "future"];
    // 未计算完或此方向没有变化时不跳转，尤其不能退回另一个方向。
    if (!target) return false;
    jumpTo({ id, title: titleOf(id) }, target);
    return true;
  }

  function onHierarchyKeydown(event) {
    if (!getSvg() || event.defaultPrevented || event.isComposing) return;
    if (event.ctrlKey || event.metaKey || event.altKey || isTypingTarget(event.target)) return;
    // 同时识别 key 与 code：中文输入法或非美式布局下 key 可能不是 +/-，物理键位仍可用。
    const yearStep = ["+", "="].includes(event.key) || ["Equal", "NumpadAdd"].includes(event.code)
      ? 1
      : ["-", "_"].includes(event.key) || ["Minus", "NumpadSubtract"].includes(event.code)
        ? -1
        : 0;
    if (yearStep) {
      event.preventDefault();
      stepYear(yearStep);
      return;
    }
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const direction = event.key === "ArrowLeft" ? -1 : 1;
      if (event.shiftKey) pan(direction, 3);
      else if (!event.repeat) jumpObservedChange(direction);
    }
  }
  return {panHierarchyHorizontally,jumpObservedChange,onHierarchyKeydown};
}
