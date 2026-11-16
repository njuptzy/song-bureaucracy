import * as d3 from 'd3';
import { svgElement } from '../../design/svg.js';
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
      "aria-label": `${node.data.title}：移出至${ghostDestinationText(node.data.ghostOf, Infinity)}`,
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
    title.textContent = `${node.data.title}：移出至${ghostDestinationText(node.data.ghostOf, Infinity)}（点击突出显示，再次点击取消）`;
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
