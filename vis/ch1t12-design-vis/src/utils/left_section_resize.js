export function normalizeSectionSizes(value) {
  const clean = (n, fallback) => typeof n === 'number' && Number.isFinite(n) ? Math.max(-900, Math.min(900, n)) : fallback;
  return { category: clean(value?.category, 0), filter: clean(value?.filter, 0), detail: clean(value?.detail, null) };
}
export function clampSectionBoundary(y, min, max) {
  return max < min || !Number.isFinite(y) ? null : Math.max(min, Math.min(max, y));
}
