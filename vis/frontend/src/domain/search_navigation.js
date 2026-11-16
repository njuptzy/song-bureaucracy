/**
 * 搜索结果跨年份自动定位工具：当目标实体在当前所选年份不可见时，从其有效时间点中选择最佳可展示年份。
 */
// 搜索可跨年份定位；普通正文点选不使用此规则。只选快照确认可见的记载年份。
/**
 * 按可见性检测回调从实体时间点年份候选中挑选首个能使该实体在图中显现的公元年份。
 * @param {{ timepoints?: Array<object>, isVisible?: (year: number) => boolean, minYear: number, maxYear: number }} options 时间点列表、可见性探测函数与宋代年份上下界
 * @returns {number|null} 命中的目标定位年份或 `null`
 */
export function searchNavigationYear({ timepoints = [], isVisible, minYear, maxYear }) {
  const years = [...new Set(timepoints.flatMap(point => [point.year_start, point.year_end])
    .filter(value => value != null && value !== '' && Number.isFinite(Number(value)))
    .map(Number).map(Math.round)
    .filter(year => year >= minYear && year <= maxYear))]
    .sort((a, b) => a - b);
  return years.find(isVisible) ?? null;
}
