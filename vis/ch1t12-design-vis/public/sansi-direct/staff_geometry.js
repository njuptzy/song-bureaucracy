// Clip to the institution's visible lifetime. Visibility depends on available
// pixels, not on a minimum historical duration: short dated records may zoom wide.
// 同一行前后相接的两段（员额增减）在接缝处不内缩，条带连着画，变化标记正落在接缝上；
// 内缩只留给机构存续段的边缘和真正的空档
export function staffSegmentGeometry(segment, span, yearToX, inset, minWidth = 2, { joinStart = false, joinEnd = false } = {}) {
  const start = Math.max(segment.start, span.start);
  const end = Math.min(segment.end, span.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  const x0 = yearToX(start) + (joinStart && segment.start > span.start ? 0 : inset);
  const x1 = yearToX(end) - (joinEnd && segment.end < span.end ? 0 : inset);
  if (!Number.isFinite(x0) || !Number.isFinite(x1) || x1 - x0 < minWidth) return null;
  return { start, end, x0, x1 };
}
