/**
 * 清洗左栏 `category`、`filter`、`detail` 三个区段的自定义高度偏移值。
 * @param {any} value 原始区段尺寸配置
 * @returns {{ category: number, filter: number, detail: number|null }} 规范化后的区段偏移对象
 */
/**
 * 左栏内部折叠区段分隔线拖拽边界裁剪与偏好值消毒纯函数。
 */
export function normalizeSectionSizes(value) {
  const clean = (n, fallback) => typeof n === 'number' && Number.isFinite(n) ? Math.max(-900, Math.min(900, n)) : fallback;
  return { category: clean(value?.category, 0), filter: clean(value?.filter, 0), detail: clean(value?.detail, null) };
}
/**
 * 将分隔线拖拽目标 Y 坐标限制在相邻两区段最小高度决定的上下界之间。
 * @param {number} y 指针目标 Y 坐标
 * @param {number} min 允许上界 Y
 * @param {number} max 允许下界 Y
 * @returns {number|null} 合法边界坐标或区间退化时的 `null`
 */
export function clampSectionBoundary(y, min, max) {
  return max < min || !Number.isFinite(y) ? null : Math.max(min, Math.min(max, y));
}
