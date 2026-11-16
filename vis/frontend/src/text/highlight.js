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
