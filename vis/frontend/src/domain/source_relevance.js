/**
 * 计算检索项在指定严格度滑块百分比下的可见段落数与最高分摘要。
 * @param {object} item 原文检索结果项
 * @param {number} [strictness=50] `0–100` 严格度百分比
 * @returns {object} 过滤后的可见段落与统计摘要
 */
/**
 * 古籍原文候选段落相关性重排、校勘异文对齐与严格度阈值统计工具。
 */
export function relevanceSummary(item, strictness = 50) {
  return summarizeParagraphs(rankedParagraphs(item), strictness);
}
/**
 * 按相对于最高得分的百分比阈值过滤已排序段落列表并输出统计指标。
 * @param {Array<object>} paragraphs 已排序候选段落数组
 * @param {number} [strictness=50] `0–100` 严格度阈值
 * @returns {{ paragraphs: Array<object>, total: number, shown: number, threshold: number }} 过滤结果与统计摘要
 */
export function summarizeParagraphs(paragraphs, strictness = 50) {
  const maximum = paragraphs.reduce((max, p) => Math.max(max, p.score), 0);
  const threshold = maximum * Math.min(100, Math.max(0, Number(strictness) || 0)) / 100;
  const visible = paragraphs.filter(p => p.score >= threshold).length;
  return { maximum, threshold, total: paragraphs.length, visible };
}


/**
 * 对同一检索项下的候选古籍段落去重、校正异文偏移并按匹配分降序排列。
 * @param {object|null} item 原文检索项
 * @returns {Array<object>} 去重排序后的候选段落列表
 */
export function rankedParagraphs(item) {
  const unique = new Map();
  for (const [index, candidate] of (item?.candidates || []).entries()) {
    let editEnd = Infinity, editDelta = 0;
    if (candidate.original_raw && candidate.raw !== candidate.original_raw) {
      let suffix = 0;
      while (suffix < Math.min(candidate.raw.length, candidate.original_raw.length)
        && candidate.raw[candidate.raw.length - 1 - suffix] === candidate.original_raw[candidate.original_raw.length - 1 - suffix]) suffix++;
      editEnd = candidate.raw.length - suffix;
      editDelta = candidate.original_raw.length - candidate.raw.length;
    }
    for (const [paragraphIndex, paragraph] of (candidate.paragraph_scores || []).entries()) {
      if (!Number.isFinite(paragraph.score)) continue;
      let offset = paragraph.start;
      if (offset >= editEnd) offset += editDelta;
      const located = candidate.document_id && Number.isFinite(candidate.passage_start) && Number.isFinite(offset);
      const key = located ? `${candidate.document_id}:${candidate.passage_start + offset}` : `${index}:${paragraphIndex}`;
      const record = { ...paragraph, key, candidate };
      const previous = unique.get(key);
      if (!previous || (paragraph.text || '').length > (previous.text || '').length) unique.set(key, record);
    }
  }
  return [...unique.values()].sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
}
