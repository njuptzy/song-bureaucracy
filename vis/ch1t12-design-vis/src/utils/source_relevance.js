export function relevanceSummary(item, strictness = 50) {
  return summarizeParagraphs(rankedParagraphs(item), strictness);
}
export function summarizeParagraphs(paragraphs, strictness = 50) {
  const maximum = paragraphs.reduce((max, p) => Math.max(max, p.score), 0);
  const threshold = maximum * Math.min(100, Math.max(0, Number(strictness) || 0)) / 100;
  const visible = paragraphs.filter(p => p.score >= threshold).length;
  return { maximum, threshold, total: paragraphs.length, visible };
}
export function filterParagraphs(candidate, threshold) {
  return (candidate.paragraph_scores || []).filter(p => Number.isFinite(p.score) && p.score >= threshold);
}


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
