/**
 * 机构沿革色带内部展开编制细带（Staff Sub-band）横向起止裁剪与最小可见宽度几何计算工具。
 */
// Clip to the institution's visible lifetime. Visibility depends on available
// pixels, not on a minimum historical duration: short dated records may zoom wide.
// 同一行前后相接的两段（员额增减）在接缝处不内缩，条带连着画，变化标记正落在接缝上；
// 内缩只留给机构存续段的边缘和真正的空档
/**
 * 计算单段官职编制区间裁剪在母机构存续区间内的像素起点与宽度（支持跨相邻分段无缝拼接）。
 * @param {{ start: number, end: number }} segment 编制细带时间段
 * @param {{ start: number, end: number }} span 宿主机构存续区间
 * @param {(moment: number) => number} yearToX 时间比例尺函数
 * @param {number} inset 两端默认内缩像素值
 * @param {number} [minWidth=2] 最小可见像素宽度
 * @param {{ joinStart?: boolean, joinEnd?: boolean }} [options={}] 左右端是否与相邻分段无缝衔接
 * @returns {{ x: number, width: number }|null} 细带像素几何或无交集时的 `null`
 */
export function staffSegmentGeometry(segment, span, yearToX, inset, minWidth = 2, { joinStart = false, joinEnd = false } = {}) {
  const start = Math.max(segment.start, span.start);
  const end = Math.min(segment.end, span.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  const x0 = yearToX(start) + (joinStart && segment.start > span.start ? 0 : inset);
  const x1 = yearToX(end) - (joinEnd && segment.end < span.end ? 0 : inset);
  if (!Number.isFinite(x0) || !Number.isFinite(x1) || x1 - x0 < minWidth) return null;
  return { start, end, x0, x1 };
}
