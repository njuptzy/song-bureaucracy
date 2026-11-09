// 搜索可跨年份定位；普通正文点选不使用此规则。只选快照确认可见的记载年份。
export function searchNavigationYear({ timepoints = [], isVisible, minYear, maxYear }) {
  const years = [...new Set(timepoints.flatMap(point => [point.year_start, point.year_end])
    .filter(value => value != null && value !== '' && Number.isFinite(Number(value)))
    .map(Number).map(Math.round)
    .filter(year => year >= minYear && year <= maxYear))]
    .sort((a, b) => a - b);
  return years.find(isVisible) ?? null;
}
