/** Keep browser text measurement behind a single fallback boundary. */
export function svgTextRight(text, fallback) {
  try {
    const right = Number(text.getAttribute('x')) + text.getComputedTextLength();
    return Number.isFinite(right) ? right : fallback;
  } catch { return fallback; }
}

/** Native SVG text metrics are restricted to horizontal labels after fonts settle.
 * They do not determine tree topology or canvas geometry. Keeping the native
 * advance preserves the existing mixed CJK/Latin line-break and endpoint spacing.
 */
export const svgTextLength = element => element.getComputedTextLength();
/**
 * 调用原生 `SVGTextContentElement.getSubStringLength` 测量子串渲染宽度。
 * @param {SVGTextContentElement} element SVG 文本元素
 * @param {number} start 起始字符索引
 * @param {number} length 字符长度
 * @returns {number} 子串几何长度
 */
export const svgSubstringLength = (element, start, length) => element.getSubStringLength(start, length);
