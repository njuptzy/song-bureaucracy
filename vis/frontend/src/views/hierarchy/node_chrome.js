/**
 * 层级节点外框装饰与微交互工具：提供悬停微放大、选中实线框、观察追踪双线框及内嵌编制展开小按钮。
 */
import * as d3 from 'd3';
import { svgElement } from '../../design/svg.js';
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
