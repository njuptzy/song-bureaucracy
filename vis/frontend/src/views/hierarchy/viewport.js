import * as d3 from "d3";
import { select } from "d3";
import { panScrollbarGeometry, panFromScrollbarOffset, focusPanToCenter, isHorizontalWheelGesture } from "../../layout/hierarchy_layout.js";
import { svgElement } from "../../design/tokens.js";
import { fitDynamicNodeLabel } from "../../text/labels.js";
import { toggleInstitutionGroupIds, hierarchyPathAfterInstitutionGroupToggle, removeExpandedSubtree, mergeExpansionPaths } from "../../domain/hierarchy_model.js";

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
  const applyHierarchyPan = (nextPanX, nextPanY = pan.y) => {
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
    layer.setAttribute("transform", `translate(${pan.x} ${pan.y})`);
    // Fade only once actual content crosses this side of the clipping boundary.
    // Ramp with overflow so a fully visible node never fades just for being near it.
    const leftOverflow = Math.max(0, area.left - (contentLeft + pan.x));
    const rightOverflow = Math.max(0, contentRight + pan.x - area.right);
    updateEdgeFade(leftOverflow, rightOverflow);
    updatePanControls();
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
    const focusNode = hierarchyNodes.find((node) => (
      node.data.id === pan.focusId
    ));
    if (focusNode) {
      const focusLayout = nodeLayout.get(focusNode);
      if (focusLayout) {
        nextPanX = focusPanToCenter(
          focusLayout.x,
          (area.left + area.right) / 2,
          minPan,
          maxPan,
        );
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
      ))
      .on("start", () => {
        dragSurface.style.cursor = "grabbing";
      })
      .on("drag", (event) => {
        applyHierarchyPan(pan.x + event.dx, pan.y + event.dy);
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
        applyHierarchyPan(pan.x, pan.y - event.deltaY);
      } else {
        const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
        applyHierarchyPan(pan.x - delta, pan.y);
      }
    }, { passive: false });

}

/**
 * 层级视图同级当年无变化机构自动折叠汇总格（`row-run-node`）建模与绘制模块。
 */
export const ROW_RUN_INK = "#563905";
export const ROW_RUN_OUTLINE = "#b8a98c";
export const ROW_RUN_STATE_TEXT = { certain: "确定", presumed: "推定", possible: "可能", weak: "弱推定" };
export const ROW_RUN_CARD_PAPER = "#f5f3ec";
export const ROW_RUN_CARD_INK = "#563905";
export const ROW_RUN_CLOSE_WIDTH = 18;
export const ROW_RUN_BRACKET_OPACITY = 1;
export const ROW_RUN_BRACKET_WIDTH = 1.6;
export const ROW_RUN_BRACKET_GAP = 12;
export const ROW_RUN_LABEL_FONT = "FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS";
/** Aggregated rows render already classified model members; expansion is an action. */
export function createCollapsedRows({ onExpand, onCollapse }) {
let rowRunCardSerial = 0;
function renderRowRunNode(nodeGroup, data, bounds, label, maxCount = 1) {
  nodeGroup.classList.add("row-run-node");
  nodeGroup.querySelector("g.cls-81")?.remove();
  const count = data.memberTitles.length;
  nodeGroup.setAttribute("aria-label", `${data.title}：当年无变化的 ${count} 个机构，点击展开`);
  // 框线沿用普通机构的确定性画法：可能为虚线框，推定、弱推定框线淡化（合并格不跨确定性分段）。
  const state = data.memberStates[0] || "certain";
  nodeGroup.classList.toggle("is-presumed-entity", state === "presumed");
  nodeGroup.classList.toggle("is-weak-presumed-entity", state === "weak");
  for (const shape of nodeGroup.querySelectorAll("polygon")) {
    shape.style.stroke = ROW_RUN_INK;
    shape.classList.toggle("possible-existence-outline", state === "possible");
  }
  if (label && bounds) {
    fitDynamicNodeLabel(label, data.title, bounds);
  }
  if (bounds) {
    const y = bounds.y + bounds.height + 3;
    // 浅色底槽表示满格，深色段为本格的个数；一个机构也至少留出可见的一小段。
    nodeGroup.appendChild(svgElement("rect", {
      class: "row-run-count-track", x: bounds.x, y, width: bounds.width, height: 4,
      fill: ROW_RUN_INK, "fill-opacity": 0.08, "pointer-events": "none",
    }));
    nodeGroup.appendChild(svgElement("rect", {
      class: "row-run-count", x: bounds.x, y,
      width: Math.max(3, bounds.width * Math.min(1, count / Math.max(1, maxCount))), height: 4,
      fill: ROW_RUN_INK, "fill-opacity": 0.85, "pointer-events": "none",
    }));
  }
  // 悬停：框线加深，正下方浮出名录卡片；机构名样式保持不变。
  const outlines = [...nodeGroup.querySelectorAll("polygon")];
  let card = null;
  const showCard = () => {
    outlines.forEach((shape) => { shape.style.strokeOpacity = "1"; });
    if (!bounds || card) return;
    // 画布底纹是根 SVG 下的一张纸纹图片，卡片引用同一张作底。
    const paper = nodeGroup.ownerSVGElement?.querySelector(":scope > image");
    if (paper && !paper.id) paper.id = "design-paper-texture";
    card = rowRunCard(data, bounds, paper?.id || null);
    const transform = nodeGroup.getAttribute("transform") || "";
    card.setAttribute("transform", `${transform} translate(${bounds.x} ${bounds.y + bounds.height + 10})`);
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
  const head = `${names.length} 个当年无变化 · ${states.map((state) => ROW_RUN_STATE_TEXT[state]).join("、")}`;
  const width = Math.max(head.length * 11 + 20, columns * columnWidth + 4);
  const height = 24 + perColumn * lineHeight + 6;
  const notch = 6;
  const tipX = bounds.width / 2;
  const card = svgElement("g", { class: "row-run-card", "pointer-events": "none" });
  const outline = `M0 ${notch}H${tipX - notch}L${tipX} 0L${tipX + notch} ${notch}H${width}V${notch + height}H0Z`;
  card.appendChild(svgElement("path", { d: outline, fill: ROW_RUN_CARD_PAPER }));
  if (textureId) {
    const clipId = `row-run-card-clip-${rowRunCardSerial += 1}`;
    const clip = svgElement("clipPath", { id: clipId });
    clip.appendChild(svgElement("path", { d: outline }));
    card.appendChild(clip);
    card.appendChild(svgElement("use", { href: `#${textureId}`, "clip-path": `url(#${clipId})` }));
  }
  card.appendChild(svgElement("path", {
    d: outline, fill: "none", stroke: ROW_RUN_CARD_INK, "stroke-width": 1, "stroke-linejoin": "miter",
  }));
  const text = (x, y, value, size, color) => {
    const element = svgElement("text", { x, y });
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
    path.setAttribute("stroke-width", on ? "2.4" : String(ROW_RUN_BRACKET_WIDTH));
  });
}

function rowRunBracketPath(d, className = "row-run-bracket") {
  return svgElement("path", {
    class: className, d, fill: "none", stroke: ROW_RUN_INK,
    "stroke-opacity": ROW_RUN_BRACKET_OPACITY, "stroke-width": ROW_RUN_BRACKET_WIDTH,
    "stroke-linecap": "square", "pointer-events": "none",
  });
}

function renderRowRunClose(nodeGroup, data, bounds, offsetX = 0) {
  nodeGroup.replaceChildren();
  nodeGroup.classList.add("row-run-close");
  nodeGroup.removeAttribute("data-entity-id");
  nodeGroup.setAttribute("aria-label", "收起这一段，合回一格");
  nodeGroup.style.cursor = "pointer";
  const box = bounds || { x: 763.56 - 17, y: 196.11 - 55, width: 34, height: 110 };
  const x = box.x + box.width / 2 + offsetX;
  const top = box.y;
  const bottom = box.y + box.height + 3;
  const fontSize = 13;
  const lineHeight = 16;
  const textTop = box.y + box.height / 2 - lineHeight;
  const textBottom = textTop + lineHeight * 2;
  const paths = [
    rowRunBracketPath(`M${x + 6} ${top}H${x}V${textTop - 4}`),
    rowRunBracketPath(`M${x} ${textBottom + 2}V${bottom}`),
  ];
  const glyphs = ["收", "起"].map((char, index) => {
    const text = svgElement("text", {
      x, y: textTop + fontSize + index * lineHeight, "text-anchor": "middle", "pointer-events": "none",
    });
    text.style.fontSize = `${fontSize}px`;
    text.style.fontFamily = ROW_RUN_LABEL_FONT;
    text.style.fill = ROW_RUN_INK;
    text.style.fontWeight = "400";
    text.textContent = char;
    return text;
  });
  // 点击区域：整条竖笔连同文字。
  const hit = svgElement("rect", {
    x: x - ROW_RUN_CLOSE_WIDTH / 2, y: top - 2, width: ROW_RUN_CLOSE_WIDTH, height: bottom - top + 4,
    fill: "transparent", "pointer-events": "all",
  });
  const title = svgElement("title", {});
  title.textContent = "收起：合回一格";
  nodeGroup.append(hit, ...paths, ...glyphs, title);
  const hover = (on) => {
    setRowRunBracketHover(paths, on);
    glyphs.forEach((text) => { text.style.fill = on ? "#351704" : ROW_RUN_INK; });
    nodeGroup.__runHover?.(on);
  };
  nodeGroup.addEventListener("mouseenter", () => hover(true));
  nodeGroup.addEventListener("mouseleave", () => hover(false));
  nodeGroup.addEventListener("focus", () => hover(true));
  nodeGroup.addEventListener("blur", () => hover(false));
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

function appendOpenRunRails(layer, hierarchyNodes, nodeLayout) {
  const groupOf = (node) => layer.querySelector(`.dynamic-tree-node[data-layout-id="${CSS.escape(String(node.data.id))}"]`);
  for (const closeNode of hierarchyNodes.filter((node) => node.data.isRunClose)) {
    const key = closeNode.data.runKey;
    const siblings = closeNode.parent?.children || [];
    const members = siblings.filter((node) => node.data.openRunKey === key && !node.data.isRun);
    const rows = new Map();
    for (const node of [closeNode, ...members]) {
      const layout = nodeLayout.get(node);
      if (!layout) continue;
      const row = Math.round(layout.bottom);
      if (!rows.has(row)) rows.set(row, []);
      rows.get(row).push(layout);
    }
    const rails = [];
    const closeLayout = nodeLayout.get(closeNode);
    for (const [bottom, layouts] of rows) {
      const withClose = layouts.includes(closeLayout);
      const left = withClose ? (closeNode.data.bracketX ?? closeLayout.x) : Math.min(...layouts.map((item) => item.left ?? item.x - 17)) + 2;
      const right = Math.max(...layouts.map((item) => (item.right ?? item.x + 17) - 2));
      const y = bottom + 3;
      const rail = rowRunBracketPath(withClose
        ? `M${left} ${y}H${right}V${y - 4}`
        : `M${left} ${y - 4}V${y}H${right}V${y - 4}`, "row-run-rail");
      layer.appendChild(rail);
      rails.push(rail);
    }
    const closeGroup = groupOf(closeNode);
    if (!closeGroup) continue;
    const memberGroups = members.map(groupOf).filter(Boolean);
    const otherGroups = siblings.filter((node) => node !== closeNode && !members.includes(node)).map(groupOf).filter(Boolean);
    closeGroup.__runHover = (on) => {
      setRowRunBracketHover(rails, on);
      memberGroups.forEach((group) => {
        group.querySelectorAll("polygon").forEach((shape) => { shape.style.strokeOpacity = on ? "1" : ""; });
      });
      otherGroups.forEach((group) => { group.style.opacity = on ? "0.3" : ""; });
    };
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
          true
        );
        if (!wasExpanded) expansion.lastExpandedInstitutionGroupId = node.data.id;
        expansion.expandedHierarchyPath = hierarchyPathAfterInstitutionGroupToggle(
          expansion.expandedHierarchyPath,
          true,
        );
        if (wasExpanded) {
          const members = new Set(node.data.memberEntityIds || []);
          expansion.expandedHierarchyPath = expansion.expandedHierarchyPath.filter((id) => !members.has(id));
          if (members.has(expansion.lastExpandedHierarchyId)) expansion.lastExpandedHierarchyId = expansion.expandedHierarchyPath.at(-1) ?? null;
          const rowKeys = new Set([String(node.data.id), ...[...members].map(String)]);
          for (const key of getOpenRuns()) if (rowKeys.has(key.split("|")[0])) getOpenRuns().delete(key);
        }
        if (!wasExpanded) {
          actions.revealBranch(node.data);
          actions.renderGroupCandidate();
          return;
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
                true
              );
              expansion.lastExpandedHierarchyId = node.data.id;
              actions.renderExpansionCandidate();
              return;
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
