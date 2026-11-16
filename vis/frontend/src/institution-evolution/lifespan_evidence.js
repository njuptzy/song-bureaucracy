/**
 * 机构沿革存续起止证据完备度分类工具：区分始设/罢废均有确证、起止待考与全无纪年定位记载的机构。
 */
// 记载出现的年份不等于机构始设年；计算锚点不提供存废证据。
/**
 * 分析机构可靠时间点（排除现代推测与 CBDB 间接借证）中的始设与终止记载完备度。
 * @param {Array<object>} [points=[]] 机构时间点列表
 * @returns {{ hasStart: boolean, hasEnd: boolean, uncertain: boolean, label: string }} 存废证据完备度描述
 */
export function lifespanEvidence(points = []) {
  const reliable = points.filter(p => !/推定|推测|据\s*CBDB/.test(p.event || ''));
  const starts = reliable.filter(p => p.lifecycle_effect === 'activate');
  const ends = reliable.filter(p => p.lifecycle_effect === 'deactivate');
  const uncertain = starts.length === 0 && ends.length === 0;
  const times = [...new Set(points.map(p => p.raw_time || p.time).filter(Boolean))];
  return { startKnown: starts.length > 0, endKnown: ends.length > 0, uncertain,
    startEvidenceIds: starts.map(p => p.id), endEvidenceIds: ends.map(p => p.id),
    label: uncertain ? `${times.length === 1 ? times[0] + '有记载；' : ''}起止未载` : !starts.length ? '始设未载' : !ends.length ? '终止未载' : '' };
}
/**
 * 为起止时间带不确定性的机构标题追加括号说明（如“起止待考”），确证机构保持原名。
 * @param {object} org 机构对象
 * @returns {string} 带存废确定性提示的标题
 */
export function lifespanTitle(org) {
  return org.lifespan?.uncertain ? `${org.title}（${org.lifespan.label}）` : org.title;
}

// 默认折叠只看本实体记载能否定位，不看存废起止是否明确。
// 父机构的年代、继承的显示区间和未定年占位值不能作为本实体定年证据。
/**
 * 判断机构自身事件或区间边界是否至少拥有一条可落位到宋代时间轴上的有效纪年记录。
 * @param {object} org 机构对象
 * @returns {boolean} 是否具备可定位纪年
 */
export function hasLocatedRecord(org) {
  const located = (moment, time, basis) => Number.isFinite(moment)
    && !['undated', 'unresolved', 'display_only'].includes(basis?.status)
    && !['undated', 'unresolved'].includes(time?.time_type);
  if ([...(org.events || []), ...(org.undatedEvents || [])]
    .some(event => located(event.moment, event.sourceTime || event, event.timeBasis))) return true;
  return (org.affiliationRecords || []).some(record =>
    located(record.targetMoment, record.targetTime, null));
}
