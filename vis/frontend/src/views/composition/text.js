/**
 * 独立编制视图横向多行文本折行与省略号截断绘制工具。
 */
import { svgTextLength } from '../../stage/svg_text_metrics.js';
import { svgElement } from '../../design/svg.js';

// Width is measured only for line wrapping; it never feeds back into the area layout.
/**
 * 在给定矩形框内按字号自动折行绘制横向 SVG 文本，超出最大行数时末尾追加省略号。
 * @param {Element} parent 父级 SVG 容器
 * @param {{ rect: { x: number, y: number, width: number, height: number }, text: string, cls?: string, fontSize: number, entityId?: number|null }} options 矩形框、文本与字号参数
 * @returns {{ height: number, width: number }} 实际占用的文本宽高
 */
export function stampHorizontalText(parent, { rect, text, cls, fontSize, entityId = null }) {
  const lineHeight = fontSize * 1.25;
  const maxLines = Math.floor(rect.height / lineHeight);
  if (!text || rect.width <= 0 || maxLines < 1) return { height: 0, width: 0 };
  const element = svgElement("text", {
    class: cls, transform: `translate(${rect.x} ${rect.y + fontSize})`,
  });
  element.style.writingMode = "horizontal-tb";
  element.style.textOrientation = "mixed";
  element.style.fontSize = `${fontSize}px`;
  if (entityId != null) element.dataset.entityId = String(entityId);
  parent.appendChild(element);
  const measure = (value) => {
    element.textContent = value;
    return svgTextLength(element);
  };
  const chars = Array.from(String(text));
  const lines = [];
  let offset = 0;
  while (offset < chars.length && lines.length < maxLines) {
    let line = "";
    while (offset < chars.length && measure(line + chars[offset]) <= rect.width) {
      line += chars[offset++];
    }
    if (!line) break;
    if (lines.length === maxLines - 1 && offset < chars.length) {
      while (line && measure(line + "…") > rect.width) line = Array.from(line).slice(0, -1).join("");
      if (measure(line + "…") <= rect.width) line += "…";
    }
    lines.push(line);
  }
  if (!lines.length) { element.remove(); return { height: 0, width: 0, truncated: true }; }
  const truncated = offset < chars.length;
  const width = Math.max(...lines.map(measure));
  element.textContent = "";
  lines.forEach((line, index) => {
    const span = svgElement("tspan", { x: 0, y: index * lineHeight });
    span.textContent = line;
    element.appendChild(span);
  });
  return { height: lines.length * lineHeight, width, element, truncated };
}
