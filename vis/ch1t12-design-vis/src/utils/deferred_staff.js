// 编制时间“晚挂”提示：机构在某年截面中已存续，却没有任何编制关系，
// 而它最早的一批编制关系锚定在更晚的年份。辞典常以概述句记载员额
// （如“设监官二人”），抽取时会借用词条中较晚的时间点作锚，截面上便
// 表现为机构长期“空无一官”。这里只找出这批后见编制，供视图以占位
// 方式提示，不改变截面本身的关系选择。

function periodEffectiveYear(period) {
  if (!Number.isFinite(period?.start)) return null;
  // 与截面规则一致：bounded 纪年到区间上界才确定已发生。
  if (period.time_type === "bounded" && Number.isFinite(period.end)) return period.end;
  return period.start;
}

// 关系生效年取两端时间点中较晚者（与 snapshot.relationEffectiveYear 一致）。
export function staffEdgeEffectiveYear(edge) {
  const years = (edge?.periods || []).map(periodEffectiveYear).filter(Number.isFinite);
  return years.length ? Math.max(...years) : null;
}

/**
 * @param {object} options
 * @param {number} options.orgId 机构实体 id
 * @param {number} options.year 当前截面年份
 * @param {Array} options.currentStaffEdges 截面中该年已选出的编制关系（全部机构）
 * @param {Array} options.allStaffEdges 全量编制关系
 * @returns {Array} 该机构最早一批后见编制，附 deferredYear；机构当年已有编制时为空
 */
export function deferredStaffFor({ orgId, year, currentStaffEdges, allStaffEdges }) {
  if (!Number.isFinite(year)) return [];
  if ((currentStaffEdges || []).some((edge) => edge.org === orgId)) return [];
  let firstYear = null;
  const future = [];
  for (const edge of allStaffEdges || []) {
    if (edge.org !== orgId) continue;
    const effectiveYear = staffEdgeEffectiveYear(edge);
    if (effectiveYear == null || effectiveYear <= year) continue;
    future.push({ edge, effectiveYear });
    if (firstYear == null || effectiveYear < firstYear) firstYear = effectiveYear;
  }
  const byOfficial = new Map();
  for (const { edge, effectiveYear } of future) {
    if (effectiveYear !== firstYear) continue;
    const current = byOfficial.get(edge.official);
    if (!current || (!current.staff_quota && edge.staff_quota)) {
      byOfficial.set(edge.official, { ...edge, deferredYear: effectiveYear });
    }
  }
  return [...byOfficial.values()];
}
