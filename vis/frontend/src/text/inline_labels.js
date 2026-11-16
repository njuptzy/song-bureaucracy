/**
 * 层级内嵌编制卡片柱状条标签排版工具：负责竖排官职名称截断/字号缩放及员额人数与图标自适应定位。
 */
import { splitVerticalColumns } from './vertical_label.js';

/**
 * 根据柱状条可用宽高自适应排布单列或双列竖排官职名称 `<tspan>`。
 * @param {SVGTextElement|null} label 目标 SVG 文本节点
 * @param {string} fullTitle 完整官职名称
 * @param {SVGRectElement|null} rect 编制柱体矩形元素
 * @param {object} style 内嵌编制排版参数常量
 */
export function fitVerticalBarLabel(label, fullTitle, rect, style) {
  if (!label || !rect) return;
  const x = Number(rect.getAttribute("x"));
  const y = Number(rect.getAttribute("y"));
  const width = Number(rect.getAttribute("width"));
  const height = Number(rect.getAttribute("height"));
  if (![x, y, width, height].every(Number.isFinite)) return;
  const glyphs = [...String(fullTitle || "")];
  label.replaceChildren();
  label.removeAttribute("transform");
  label.removeAttribute("text-anchor");
  label.removeAttribute("dominant-baseline");
  label.style.writingMode = "horizontal-tb";
  label.style.textOrientation = "mixed";
  label.setAttribute("text-anchor", "middle");
  // 官职名完整显示：六字以内单列；更长的按传统顺序分成右起若干列，列数取字号最大
  // 的方案（受书脊正文高度与宽度共同约束），不截断。
  const bodyHeight = height - 34;
  const usableWidth = width * 0.9;
  const sizeFor = (count) => {
    const longest = Math.max(...splitVerticalColumns(glyphs, count).map((column) => column.length), 1);
    return Math.min(style.titleFontSize, bodyHeight / longest, usableWidth / (count * 1.08));
  };
  let columnCount = 1;
  if (glyphs.length > 6) {
    columnCount = 2;
    for (let count = 3; count <= 4; count += 1) if (sizeFor(count) > sizeFor(columnCount)) columnCount = count;
  }
  const columns = splitVerticalColumns(glyphs, columnCount).map((column) => column.join(""));
  const fontSize = sizeFor(columnCount);
  label.style.fontSize = `${fontSize}px`;
  const centerX = x + width / 2;
  const top = y + 7;
  const columnGap = Math.min(width * 0.34, fontSize * 1.08);
  columns.forEach((column, columnIndex) => {
    const columnX = centerX + ((columns.length - 1) / 2 - columnIndex) * columnGap;
    [...column].forEach((character, index) => {
      const tspan = label.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "tspan");
      tspan.setAttribute("x", String(columnX));
      tspan.setAttribute("y", String(top + fontSize * (index + 0.82)));
      tspan.textContent = character;
      label.appendChild(tspan);
    });
  });
}

/**
 * 根据柱状条顶部空间排布员额数字文本与人形图标的显隐及坐标。
 * @param {SVGTextElement|null} quota 员额数字文本节点
 * @param {SVGElement|null} person 人形图标节点
 * @param {object} edge 编制归属边数据
 * @param {SVGRectElement|null} rect 编制柱体矩形元素
 * @param {object} style 内嵌编制排版参数常量
 */
export function fitQuotaLabel(quota, person, edge, rect, style) {
  if (!quota || !rect) return;
  const x = Number(rect.getAttribute("x"));
  const y = Number(rect.getAttribute("y"));
  const width = Number(rect.getAttribute("width"));
  const height = Number(rect.getAttribute("height"));
  if (![x, y, width, height].every(Number.isFinite)) return;
  const text = edge.staff_quota ? `（${edge.staff_quota}）` : "未载";
  quota.textContent = text;
  quota.removeAttribute("transform");
  quota.style.writingMode = "horizontal-tb";
  quota.setAttribute("text-anchor", "middle");
  quota.removeAttribute("dominant-baseline");
  quota.style.fontSize = `${Math.min(
    style.quotaFontSize,
    24 / Math.max(2, text.length)
  )}px`;
  quota.setAttribute("x", String(x + width / 2));
  quota.setAttribute("y", String(y + height - 7));
  if (person) {
    person.style.display = edge.staff_quota ? "" : "none";
    person.removeAttribute("transform");
    person.style.writingMode = "horizontal-tb";
    person.setAttribute("text-anchor", "middle");
    person.style.fontSize = `${style.personFontSize}px`;
    person.setAttribute("x", String(x + width / 2));
    person.setAttribute("y", String(y + height - 2));
  }
}
