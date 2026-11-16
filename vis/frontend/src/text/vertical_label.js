import { DESIGN_TOKENS } from '../design/tokens.js';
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
