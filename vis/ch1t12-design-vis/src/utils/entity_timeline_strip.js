// 左栏“机构时间线”的数据整理：存续段取自逐年截面的出现/消失（与层级图同一口径），
// 记载点取自该实体的时间点（按起始年份归并，同年多条合为一个点）。

// initiallyPresent：起始年份是否在截面中；changes：逐年变化表中该实体的变化（含 appear / disappear）。
// 返回 [{ start, end }]，end 为不再存续的第一年（不含）。
export function presenceSegments({ initiallyPresent, changes = [], yearMin, yearMax }) {
  const segments = [];
  let open = initiallyPresent ? yearMin : null;
  const toggles = changes
    .filter((change) => change.kinds?.includes("appear") || change.kinds?.includes("disappear"))
    .sort((a, b) => a.year - b.year);
  for (const change of toggles) {
    if (change.kinds.includes("appear") && open == null) open = change.year;
    else if (change.kinds.includes("disappear") && open != null) {
      if (change.year > open) segments.push({ start: open, end: change.year });
      open = null;
    }
  }
  if (open != null && open <= yearMax) segments.push({ start: open, end: yearMax + 1 });
  return segments;
}
