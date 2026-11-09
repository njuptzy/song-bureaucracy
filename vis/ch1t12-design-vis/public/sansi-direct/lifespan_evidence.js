// 记载出现的年份不等于机构始设年；计算锚点不提供存废证据。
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
export function lifespanTitle(org) {
  return org.lifespan?.uncertain ? `${org.title}（${org.lifespan.label}）` : org.title;
}

// 默认折叠只看本实体记载能否定位，不看存废起止是否明确。
// 父机构的年代、继承的显示区间和未定年占位值不能作为本实体定年证据。
export function hasLocatedRecord(org) {
  const located = (moment, time, basis) => Number.isFinite(moment)
    && !['undated', 'unresolved', 'display_only'].includes(basis?.status)
    && !['undated', 'unresolved'].includes(time?.time_type);
  if ([...(org.events || []), ...(org.undatedEvents || [])]
    .some(event => located(event.moment, event.sourceTime || event, event.timeBasis))) return true;
  return (org.affiliationRecords || []).some(record =>
    located(record.targetMoment, record.targetTime, null));
}
