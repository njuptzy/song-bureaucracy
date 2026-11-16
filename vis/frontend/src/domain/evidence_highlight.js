/**
 * 折叠连续空白并去除首尾空格。
 * @param {string} value 输入文本
 * @returns {string} 规整后的单行文本
 */
/**
 * 引文证据多关键词字符级掩码高亮工具：支持长词优先匹配与不改写原文的连续高亮片段切分。
 */
function normalizeInlineText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

/**
 * 去重、清洗并按长度降序排列待高亮关键词列表。
 * @param {string[]} [values=[]] 原始关键词数组
 * @returns {string[]} 排序后的有效关键词数组
 */
export function evidenceHighlightTerms(values = []) {
  const seen = new Set();
  return (values || [])
    .map(normalizeInlineText)
    .filter((value) => {
      if (!value || seen.has(value)) return false;
      seen.add(value);
      return true;
    })
    .sort((first, second) => second.length - first.length);
}

/**
 * 生成与原文等长的布尔高亮掩码数组。
 * @param {string} text 原始引文文本
 * @param {string[]} [terms=[]] 待高亮词列表
 * @returns {boolean[]} 逐字符高亮布尔掩码
 */
export function evidenceHighlightMask(text, terms = []) {
  const content = String(text || "");
  const mask = Array.from({ length: content.length }, () => false);
  for (const term of evidenceHighlightTerms(terms)) {
    let offset = 0;
    while (offset < content.length) {
      const index = content.indexOf(term, offset);
      if (index < 0) break;
      for (let cursor = index; cursor < index + term.length; cursor += 1) mask[cursor] = true;
      offset = index + Math.max(1, term.length);
    }
  }
  return mask;
}

/**
 * 根据布尔掩码将原文切分为连续的高亮/非高亮纯文本片段序列。
 * @param {string} text 原始引文文本
 * @param {string[]} [terms=[]] 待高亮词列表
 * @returns {Array<{ text: string, highlight: boolean }>} 分段数组
 */
export function evidenceLineSegments(text, terms = []) {
  const content = String(text || "");
  const mask = evidenceHighlightMask(content, terms);
  const segments = [];
  for (let index = 0; index < content.length; index += 1) {
    const highlighted = mask[index];
    const previous = segments.at(-1);
    if (previous?.highlighted === highlighted) previous.text += content[index];
    else segments.push({ text: content[index], highlighted });
  }
  return segments;
}
