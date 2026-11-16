/**
 * 层级视图同级当年无变化机构自动折叠汇总格（`row-run-node`）建模与绘制模块。
 */
import * as d3 from 'd3';
import { svgElement } from '../../design/svg.js';
import { fitDynamicNodeLabel } from '../../text/vertical_label.js';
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
