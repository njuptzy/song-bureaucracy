/**
 * 家族外框时间切片与同时期后代集合计算工具：支撑分支存续期内动态收放的家族外框包络与遮罩绘制。
 */

// Descendants must be connected by relationships active at the same instant.
/**
 * 闭包求取指定时刻隶属于某个一级分支根以下的全部活跃后代机构 ID 集合。
 * @param {Array<object>} items 布局行项列表
 * @param {number} rootId 分支根机构 ID
 * @param {number} moment 目标浮点时刻
 * @returns {Set<number>} 包含自身与各级后代的机构 ID 集合
 */
export function familyDescendantsAt(items, rootId, moment) {
  const ids = new Set([rootId]);
  for (let changed = true; changed;) {
    changed = false;
    for (const item of items) {
      if (!ids.has(item.org.id) && item.org.intervals.some(span => span.start <= moment
        && moment < span.end && span.parents.some(id => ids.has(id)))) {
        ids.add(item.org.id); changed = true;
      }
    }
  }
  return ids;
}

// Preserve every event boundary so masks and frames can share temporal membership.
/**
 * 按区间起止切点将分支存续期划分为后代集合恒定的连续时间切片序列。
 * @param {Array<object>} items 布局行项列表
 * @param {number} rootId 分支根机构 ID
 * @param {{ start: number, end: number }} interval 分支主区间
 * @returns {Array<{ start: number, end: number, descendants: Set<number> }>} 时间切片列表
 */
export function familyTemporalSections(items, rootId, interval) {
  if (!(interval.end > interval.start)) return [];
  const cuts = [...new Set([interval.start, interval.end, ...items.flatMap(item =>
    item.org.intervals.flatMap(span => [span.start, span.end]))])]
    .filter(moment => moment >= interval.start && moment <= interval.end)
    .sort((a, b) => a - b);
  return cuts.slice(0, -1).map((start, index) => ({
    start, end: cuts[index + 1], descendants: familyDescendantsAt(items, rootId, start),
  }));
}

// Union actual simultaneous descendants, never concatenate paths across periods.
/**
 * 汇总分支在整个存续区间各时间切片内曾经隶属过的全部后代机构 ID 并集。
 * @param {Array<object>} items 布局行项列表
 * @param {number} rootId 分支根机构 ID
 * @param {{ start: number, end: number }} interval 分支主区间
 * @returns {Set<number>} 全部历史后代机构 ID 并集
 */
export function familyDescendants(items, rootId, interval) {
  const ids = new Set([rootId]);
  for (const section of familyTemporalSections(items, rootId, interval)) {
    for (const id of section.descendants) ids.add(id);
  }
  return ids;
}
