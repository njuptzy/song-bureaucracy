/**
 * 编制关系边生效年份推算工具：遵循 `bounded` 模糊纪年到区间上界才确定已发生的截面规则。
 */
// 编制时间“晚挂”提示：机构在某年截面中已存续，却没有任何编制关系，
// 而它最早的一批编制关系锚定在更晚的年份。辞典常以概述句记载员额
// （如“设监官二人”），抽取时会借用词条中较晚的时间点作锚，截面上便
// 表现为机构长期“空无一官”。这里只找出这批后见编制，供视图以占位
// 方式提示，不改变截面本身的关系选择。

/**
 * 计算单段关系时期记录的确定生效公元年份。
 * @param {{ start?: number, end?: number, time_type?: string }} period 时期记录
 * @returns {number|null} 确定生效年份或 `null`
 */
function periodEffectiveYear(period) {
  if (!Number.isFinite(period?.start)) return null;
  // 与截面规则一致：bounded 纪年到区间上界才确定已发生。
  if (period.time_type === "bounded" && Number.isFinite(period.end)) return period.end;
  return period.start;
}

// 关系生效年取两端时间点中较晚者（与 snapshot.relationEffectiveYear 一致）。
/**
 * 取编制边各时期记录中最晚的确定生效年份。
 * @param {{ periods?: Array<object> }} edge 编制关系边
 * @returns {number|null} 生效年份或 `null`
 */
export function staffEdgeEffectiveYear(edge) {
  const years = (edge?.periods || []).map(periodEffectiveYear).filter(Number.isFinite);
  return years.length ? Math.max(...years) : null;
}

/**
 * @param {object} options
 * @param {number} options.orgId 机构实体 id
 * @param {number} options.year 当前截面年份
 * @param {number} [options.moment] 当前截面时刻（年 + 年内位置）；给出时按时刻比较，
 *   同一年内晚于当前时刻才设的编制也算“后见”（如十月十六日看闰十月二十五日始置的官）
 * @param {(edge) => number|null} [options.edgeMoment] 编制关系的生效时刻，与 moment 配合使用
 * @param {Array} options.currentStaffEdges 截面中该年已选出的编制关系（全部机构）
 * @param {Array} options.allStaffEdges 全量编制关系
 * @returns {Array} 该机构最早一批后见编制，附 deferredYear（及 deferredMoment）；机构当时已有编制时为空
 */
export function deferredStaffFor({
  orgId, year, moment = null, edgeMoment = null, currentStaffEdges, allStaffEdges,
}) {
  if (!Number.isFinite(year)) return [];
  if ((currentStaffEdges || []).some((edge) => edge.org === orgId)) return [];
  const byMoment = Number.isFinite(moment) && typeof edgeMoment === "function";
  const now = byMoment ? moment : year;
  let first = null;
  const future = [];
  for (const edge of allStaffEdges || []) {
    if (edge.org !== orgId) continue;
    const effective = byMoment ? edgeMoment(edge) : staffEdgeEffectiveYear(edge);
    if (effective == null || effective <= now) continue;
    future.push({ edge, effective });
    if (first == null || effective < first) first = effective;
  }
  const byOfficial = new Map();
  for (const { edge, effective } of future) {
    if (effective !== first) continue;
    const current = byOfficial.get(edge.official);
    if (!current || (!current.staff_quota && edge.staff_quota)) {
      byOfficial.set(edge.official, {
        ...edge,
        deferredYear: Math.floor(effective),
        ...(byMoment ? { deferredMoment: effective } : {}),
      });
    }
  }
  return [...byOfficial.values()];
}
