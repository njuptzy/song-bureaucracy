/**
 * 底部时间轴机构历年变化图例、悬浮摘要卡片与分类几何图元（改隶/设废/编制/改名）绘制工具。
 */
import { select } from 'd3';
import { svgElement } from '../design/svg.js';
import { svgTextRight as textRight } from '../stage/svg_text_metrics.js';

export const NODE_CHANGE_AXIS_Y = 1024;
export const NODE_CHANGE_CARD_BOTTOM = 903;
export const NODE_CHANGE_CARD_MAX_X = 1722; // 右侧留给 ◀ ▶ ＋ − 控件
export const NODE_CHANGE_PAPER = "#fbf8f1";
export const NODE_CHANGE_STYLE = {
  appear: { fill: NODE_CHANGE_PAPER, stroke: "#563905" },
  disappear: { fill: "#a23a26", stroke: "#a23a26" },
  reparent: { fill: "#563905", stroke: "#563905" },
  childAdded: { fill: "#8c6d3f", stroke: "#8c6d3f" },
  childRemoved: { fill: "#8c6d3f", stroke: "#8c6d3f" },
};


/**
 * 按变化类别（`reparent` / `lifecycle` / `staff` / `rename`）创建对应的彩色几何标记 SVG 图元。
 * @param {string} kind 变化类别标识
 * @param {number} x 中心 X 坐标
 * @param {number} y 中心 Y 坐标
 * @param {number} [scale=1] 尺寸缩放倍数
 * @returns {SVGElement} 变化标记图元节点
 */
export function nodeChangeGlyph(kind, x, y, scale = 1) {
  const style = NODE_CHANGE_STYLE[kind] || NODE_CHANGE_STYLE.reparent;
  const common = { fill: style.fill, stroke: style.stroke, "stroke-width": 1.1, "pointer-events": "none" };
  const r = 3.4 * scale;
  if (kind === "appear") return svgElement("circle", { ...common, cx: x, cy: y, r });
  if (kind === "disappear") {
    return svgElement("rect", { ...common, x: x - r * 0.9, y: y - r * 0.9, width: r * 1.8, height: r * 1.8 });
  }
  if (kind === "reparent") {
    return svgElement("polygon", {
      ...common,
      points: `${x},${y - r * 1.25} ${x + r},${y} ${x},${y + r * 1.25} ${x - r},${y}`,
    });
  }
  const h = r * 1.15;
  return svgElement("polygon", {
    ...common,
    points: kind === "childAdded"
      ? `${x},${y - h} ${x + r},${y + h * 0.75} ${x - r},${y + h * 0.75}`
      : `${x},${y + h} ${x + r},${y - h * 0.75} ${x - r},${y - h * 0.75}`,
  });
}

/**
 * 向目标图层追加统一样式的单行辅助说明 `<text>` 节点。
 * @param {Element} parent 父级 SVG 元素
 * @param {{ x: number, y: number, text: string, size?: number, fill?: string, anchor?: string }} options 坐标、字号、颜色与对齐参数
 * @returns {SVGTextElement} 创建的文本元素
 */
export function appendNodeChangeText(parent, {
  x, y, text, size = 10, fill = "#563905", anchor = "start",
}) {
  const label = svgElement("text", {
    class: "cls-39",
    x,
    y,
    "text-anchor": anchor,
    "dominant-baseline": "central",
    "pointer-events": "none",
  });
  label.style.fontSize = `${size}px`;
  label.style.fill = fill;
  label.textContent = text;
  parent.appendChild(label);
  return label;
}

/**
 * 在时间轴上方绘制选中或悬停变化年的变更明细卡片与指向引导线。
 * @param {SVGGElement} layer 时间轴变化图层
 * @param {object|null} model 卡片标题、变更行、引文依据与锚点坐标
 * @param {{ pinned: boolean, minX: number, onDismiss?: () => void }} options 固定态、左边界约束与关闭回调
 */
export function drawNodeChangeCard(layer, model, { pinned, minX, onDismiss }) {
  layer.querySelector(".node-change-card")?.remove();
  layer.querySelector(".node-change-guide")?.remove();
  if (!model) return;
  const { kind, markerX, heading, lines, evidence } = model;
  layer.insertBefore(svgElement("line", {
    class: "node-change-guide",
    x1: markerX,
    x2: markerX,
    y1: NODE_CHANGE_AXIS_Y - 8,
    y2: NODE_CHANGE_CARD_BOTTOM,
    stroke: NODE_CHANGE_STYLE[kind].stroke,
    "stroke-width": 0.8,
    "stroke-dasharray": "2 2",
    "stroke-opacity": 0.75,
    "pointer-events": "none",
  }), layer.firstChild);

  const card = svgElement("g", { class: "node-change-card" });
  const shadow = svgElement("rect", { rx: 3, fill: "#351704", "fill-opacity": 0.07, "pointer-events": "none" });
  const panel = svgElement("rect", {
    rx: 3,
    fill: NODE_CHANGE_PAPER,
    stroke: "#563905",
    "stroke-opacity": 0.55,
    "stroke-width": 0.8,
  });
  const content = svgElement("g", { class: "node-change-card-content" });
  card.append(shadow, panel, content);
  layer.appendChild(card);

  const padX = 10;
  const lineGap = 15;
  const texts = [];
  let y = 0;
  texts.push(appendNodeChangeText(content, {
    x: padX, y, text: heading, size: 11.5, fill: "#351704",
  }));
  y += lineGap + 1;
  for (const line of lines) {
    content.appendChild(nodeChangeGlyph(line.kind, padX + 3.5, y, 0.85));
    texts.push(appendNodeChangeText(content, { x: padX + 12, y, text: line.text }));
    y += lineGap;
  }
  if (evidence) {
    texts.push(appendNodeChangeText(content, { x: padX, y, text: evidence, size: 9, fill: "#7a6a55" }));
    y += lineGap - 1;
  }
  if (!pinned) {
    texts.push(appendNodeChangeText(content, { x: padX, y, text: "点击跳转到该年", size: 9, fill: "#918069" }));
    y += lineGap - 1;
  }
  const width = Math.max(150, Math.max(...texts.map((text) => textRight(text, 200))) + padX + (pinned ? 14 : 0));
  // 文字以首行中线为 0：面板上沿留 9，下沿在末行中线下 7。
  const top = -9;
  const height = y - lineGap + 7 - top;
  const left = Math.max(minX, Math.min(NODE_CHANGE_CARD_MAX_X - width, markerX - width / 2));
  card.setAttribute("transform", `translate(${left} ${NODE_CHANGE_CARD_BOTTOM - height - top})`);
  for (const rect of [panel, shadow]) {
    rect.setAttribute("x", "0");
    rect.setAttribute("y", String(top));
    rect.setAttribute("width", String(width));
    rect.setAttribute("height", String(height));
  }
  shadow.setAttribute("transform", "translate(1.6 1.6)");

  if (pinned) {
    const close = svgElement("g", {
      class: "node-change-close", role: "button", tabindex: 0, "aria-label": "关闭变化说明",
    });
    close.append(svgElement("rect", { x: width - 17, y: -8, width: 14, height: 14, fill: "transparent" }));
    appendNodeChangeText(close, { x: width - 10, y: -1, text: "×", size: 12, fill: "#7a6a55", anchor: "middle" });
    close.style.cursor = "pointer";
    const dismiss = (event) => {
      event.preventDefault();
      event.stopPropagation();
      onDismiss();
    };
    select(close)
      .on("mousedown", (event) => event.preventDefault())
      .on("click", dismiss)
      .on("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") dismiss(event);
      });
    card.appendChild(close);
  }
}

/**
 * 在时间轴底部绘制后台核查进度文案或四类变化图例说明。
 * @param {SVGGElement} layer 时间轴变化图层
 * @param {{ pending: boolean, progressText?: string, text?: string, legend?: Array<object> }} state 进度或图例状态
 */
export function drawNodeChangeCaption(layer, { pending, progressText, text, legend = [] }) {
  const x = 94;
  const y = 1064;
  if (pending) {
    if (progressText) appendNodeChangeText(layer, { x, y, text: progressText, size: 9.5, fill: "#918069" });
    return;
  }
  layer.appendChild(nodeChangeGlyph("reparent", x + 3, y, 0.8));
  const caption = appendNodeChangeText(layer, {
    x: x + 10,
    y,
    text,
  });
  if (!legend.length) return;
  let legendX = textRight(caption, x + 130) + 14;
  for (const [kind, label] of legend) {
    layer.appendChild(nodeChangeGlyph(kind, legendX + 3, y, 0.75));
    const legendText = appendNodeChangeText(layer, { x: legendX + 9, y, text: label, size: 9, fill: "#7a6a55" });
    legendX = textRight(legendText, legendX + 40) + 10;
  }
}
