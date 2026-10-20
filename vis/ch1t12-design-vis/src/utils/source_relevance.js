export function relevanceSummary(item, strictness = 50) {
  const paragraphs = (item?.candidates || []).flatMap(c => c.paragraph_scores || []).filter(p => Number.isFinite(p.score));
  const maximum = paragraphs.reduce((max, p) => Math.max(max, p.score), 0);
  const threshold = maximum * Math.min(100, Math.max(0, Number(strictness) || 0)) / 100;
  const visible = paragraphs.filter(p => p.score >= threshold).length;
  return { maximum, threshold, total: paragraphs.length, visible };
}
export function filterParagraphs(candidate, threshold) {
  return (candidate.paragraph_scores || []).filter(p => Number.isFinite(p.score) && p.score >= threshold);
}
