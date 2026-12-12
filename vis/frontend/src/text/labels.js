import { t } from "./dict.js";
import { DESIGN_TOKENS } from "../design/tokens.js";

/**
 * 古籍引文与词条检索词高亮切分工具：归并重叠命中区间并输出纯文本分段数组，保持逐字原文不被改写。
 */
// Literal ranges use JavaScript string offsets. Never normalize the source or
// the requested phrases: whitespace and punctuation are part of the evidence.
/**
 * 在原文字符串中查找全部非空白检索词的出现位置并合并相邻或重叠区间。
 * @param {string} value 原始文本
 * @param {string[]} [terms=[]] 待高亮检索词数组
 * @returns {Array<{ start: number, end: number }>} 升序不重叠命中区间列表
 */
export function highlightRanges(value, terms = []) {
  const text = String(value ?? '');
  const phrases = [...new Set((Array.isArray(terms) ? terms : [])
    .filter(term => typeof term === 'string' && /\S/u.test(term)))];
  const ranges = [];
  for (const phrase of phrases) {
    let from = 0;
    while (from < text.length) {
      const start = text.indexOf(phrase, from);
      if (start < 0) break;
      ranges.push({ start, end: start + phrase.length });
      // Overlapping occurrences count too, e.g. two occurrences of "哈哈" in "哈哈哈".
      from = start + 1;
    }
  }
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged = [];
  for (const range of ranges) {
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}

/**
 * 将原始文本按命中区间切分为带 `highlighted` 布尔标记的连续片段序列。
 * @param {string} value 原始文本
 * @param {string[]} [terms=[]] 待高亮检索词数组
 * @returns {Array<{ text: string, highlighted: boolean }>} 高亮分段列表
 */
export function highlightSegments(value, terms = []) {
  const text = String(value ?? '');
  const parts = [];
  let cursor = 0;
  for (const { start, end } of highlightRanges(text, terms)) {
    if (start > cursor) parts.push({ text: text.slice(cursor, start), highlighted: false });
    parts.push({ text: text.slice(start, end), highlighted: true });
    cursor = end;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), highlighted: false });
  return parts;
}

const BREAK_AFTER = new Set(['、', '，', '；']);

/** Preserve punctuation at the previous column's end; columns read right-to-left. */
export function splitVerticalColumns(glyphs, count) {
  const length = glyphs.length;
  if (count <= 1 || length <= 1) return [glyphs];
  count = Math.min(length, Math.floor(count));
  const window = Math.max(1, Math.floor(length / (3 * count)));
  const breaks = [];
  let previous = 0;
  for (let index = 1; index < count; index += 1) {
    const target = Math.round(length * index / count);
    let split = target, best = Infinity;
    for (let candidate = target - window; candidate <= target + window; candidate += 1) {
      if (candidate <= previous || candidate >= length) continue;
      if (BREAK_AFTER.has(glyphs[candidate - 1]) && Math.abs(candidate - target) < best) {
        best = Math.abs(candidate - target); split = candidate;
      }
    }
    while (split < length && BREAK_AFTER.has(glyphs[split])) split += 1;
    split = Math.max(previous + 1, Math.min(split, length - (count - index)));
    breaks.push(split); previous = split;
  }
  return [0, ...breaks].map((from, index) => glyphs.slice(from, breaks[index] ?? length));
}

/** Pure label layout; no DOM or font measurements. CJK glyph advance is one em. */
export function verticalNodeLabel(fullTitle, bounds) {
  const glyphs = [...String(fullTitle || '')], token = DESIGN_TOKENS.node;
  const availableLength = bounds.height - token.verticalPadding;
  const availableWidth = bounds.width - token.horizontalPadding;
  const singleSize = Math.min(token.fontSize, availableLength / Math.max(1, glyphs.length));
  const columns = singleSize >= token.minSingleColumnSize ? [glyphs] : splitVerticalColumns(glyphs, 2);
  const perColumn = Math.max(1, ...columns.map(column => column.length));
  const fontSize = columns.length === 1 ? singleSize : Math.min(availableLength / perColumn, availableWidth / 2);
  const top = -(perColumn * fontSize) / 2;
  return {
    fontSize,
    center: { x: bounds.x + bounds.width / 2, y: bounds.y + token.centerOffset + bounds.height / 2 },
    glyphs: columns.flatMap((column, columnIndex) => column.map((text, row) => ({ text,
      x: columns.length === 1 ? 0 : (columnIndex === 0 ? 1 : -1) * fontSize / 2,
      y: top + fontSize * (row + token.baselineFactor),
    }))),
  };
}

/** Render adapter shared by SVG views; data layout stays independently testable. */
export function fitDynamicNodeLabel(label, fullTitle, polygonBounds) {
  if (!label || !polygonBounds) return;
  const layout = verticalNodeLabel(fullTitle, polygonBounds);
  label.replaceChildren(); label.removeAttribute('dominant-baseline');
  label.style.writingMode = 'horizontal-tb'; label.style.textOrientation = 'mixed';
  if (layout.fontSize < DESIGN_TOKENS.node.fontSize) label.style.fontSize = `${layout.fontSize}px`;
  else label.style.removeProperty('font-size');
  appendGlyphs(label, layout.glyphs);
  label.setAttribute('text-anchor', 'middle');
  label.setAttribute('transform', `translate(${layout.center.x} ${layout.center.y})`);
}

/**
 * 将左栏机构分类导航标签拆分为等距逐字竖排 `<tspan>`（幂等执行）。
 * @param {SVGTextElement|null} label 分类文本节点
 */
export function stackCategoryLabel(label) {
  if (!label || label.dataset.stackedLabel === '1') return;
  const chars = [...(label.textContent || '').replace(/\s+/g, '').trim()];
  if (!chars.length) return;
  const { fontSize, baselineFactor } = DESIGN_TOKENS.category;
  label.replaceChildren(); label.style.writingMode = 'horizontal-tb'; label.style.textOrientation = 'mixed';
  label.setAttribute('text-anchor', 'middle');
  appendGlyphs(label, chars.map((text, index) => ({ text, x: 0, y: fontSize * (index + baselineFactor) })));
  label.dataset.stackedLabel = '1';
}

/**
 * 向目标 SVG `<text>` 节点批量挂载定位好的单字 `<tspan>` 元素。
 * @param {SVGTextElement} label 目标文本容器
 * @param {Array<{ text: string, x: number, y: number }>} glyphs 单字坐标数组
 */
function appendGlyphs(label, glyphs) {
  for (const { text, x, y } of glyphs) {
    const span = label.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'tspan');
    span.setAttribute('x', String(x)); span.setAttribute('y', String(y)); span.textContent = text;
    label.appendChild(span);
  }
}

/**
 * 层级内嵌编制卡片柱状条标签排版工具：负责竖排官职名称截断/字号缩放及员额人数与图标自适应定位。
 */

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
  const text = edge.staff_quota ? `（${edge.staff_quota}）` : t('host.labels.unrecorded');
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
