/**
 * 层级节点顶部历年变化类型彩色圆点角标绘制模块。
 */
import * as d3 from 'd3';
import { svgElement } from '../../design/svg.js';
import { nodeChangeIndicatorAriaLabel } from '../../layout/node_change_indicator.js';

/**
 * 在机构层级节点顶部绘制当年变化指示圆点及点击跳转热区（即使展开内嵌编制卡也保持独立可见）。
 * @param {SVGGElement} nodeGroup 机构节点根 `<g>`
 * @param {object} node D3 层级节点对象
 * @param {object} hitBounds 节点命中包围盒
 * @param {object} geometry 角标布局与变化摘要
 * @param {(event: Event) => void} [onActivate] 角标激活回调
 */
export function drawNodeChangeIndicator(
  nodeGroup, node, hitBounds, geometry, onActivate,
) {
  if (!geometry || !hitBounds) return;
  const { summary, layout } = geometry;
  if (summary.pending) return;
  const marker = svgElement("g", { class: "node-change-indicator" });
  // 展开编制时基础节点整体隐藏（由卡片书脊替代），圆圈须单独保持可见，才能继续点击跳转。
  marker.style.visibility = "visible";
  marker.style.pointerEvents = "auto"; // 虚影整体不接收点击，圆圈仍要可点
  const centerX = hitBounds.x + hitBounds.width / 2;
  marker.setAttribute(
    "transform",
    `translate(${centerX - layout.width / 2} ${hitBounds.y - layout.height - 2})`,
  );
  marker.setAttribute("aria-label", nodeChangeIndicatorAriaLabel(
    node.data.title,
    summary,
    node.data.isVirtual,
  ));
  marker.setAttribute("role", "button");
  marker.setAttribute("tabindex", "0");
  marker.appendChild(svgElement("rect", {
    class: "node-change-indicator-hit-area",
    x: -4,
    y: -4,
    width: layout.width + 8,
    height: layout.height + 8,
    fill: "transparent",
    "pointer-events": "all",
  }));
  layout.items.forEach((item) => {
    const itemGroup = svgElement("g", {
      class: `node-change-indicator-item is-${item.kind}`,
      transform: `translate(${item.centerX} ${item.centerY})`,
    });
    const surface = svgElement("circle", {
      class: "node-change-indicator-surface",
      cx: 0,
      cy: 0,
      r: item.radius,
    });
    const label = svgElement("text", {
      x: 0,
      y: 0,
      "text-anchor": "middle",
      "dominant-baseline": "central",
    });
    label.textContent = item.label;
    // 数字与几何箭头使用同样明确的粗笔画；按含正负号的位数适配圆内宽度。
    label.style.fontSize = `${item.label.length <= 2 ? 12 : item.label.length === 3 ? 10 : 8.5}px`;
    // 同年导航用明确尺寸的矢量箭头，避免宋体箭头字形过细、过小。
    const isArrow = item.label === "←" || item.label === "→";
    const glyph = isArrow ? svgElement("path", {
      class: "node-change-indicator-arrow",
      d: "M -5.5 0 H 5.5 M 1.5 -4 L 5.5 0 L 1.5 4",
      transform: item.kind === "past" ? "rotate(180)" : "rotate(0)",
      fill: "none",
      stroke: item.kind === "past" ? "#fffdf8" : "#351704",
      "stroke-width": 1.8,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "pointer-events": "none",
    }) : label;
    const title = svgElement("title");
    title.textContent = item.title;
    itemGroup.append(surface, glyph, title);
    marker.appendChild(itemGroup);
  });
  // 左圈跳到最近过去的变化年份，右圈跳到最近未来的。透明点击区比圆圈大一圈，
  // 点在圆圈外（边缘、两圈之间）时按离哪个圆心近判定，不能一律当作“过去”，
  // 否则点“+N”边缘会跳回过去的变化。
  const activate = (event) => {
    event.preventDefault();
    event.stopPropagation();
    const item = event.target?.closest?.(".node-change-indicator-item");
    let kind = item ? (item.classList.contains("is-future") ? "future" : "past") : null;
    if (!kind && Number.isFinite(event.clientX) && layout.items.length) {
      const [pointerX] = d3.pointer(event, marker);
      kind = layout.items.reduce((best, candidate) => (
        Math.abs(candidate.centerX - pointerX) < Math.abs(best.centerX - pointerX) ? candidate : best
      )).kind;
    }
    const target = (kind && summary[kind]) || summary.past || summary.future;
    if (target) onActivate(node.data, target);
  };
  marker.style.cursor = "pointer";
  d3.select(marker)
    .on("click.change-indicator", activate)
    .on("keydown.change-indicator", (event) => {
      if (event.key === "Enter" || event.key === " ") activate(event);
    });
  nodeGroup.appendChild(marker);
}
