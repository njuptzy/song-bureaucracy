/** Evidence-to-display adapter. Never mutates the source graph or moves an edge to a nearby strip. */
const EPS = 1e-7;
const finite = value => typeof value === 'number' && Number.isFinite(value);
const near = (a, b) => finite(a) && finite(b) && Math.abs(a - b) <= EPS;
const supportedKinds = new Set(['rename', 'merge', 'split', 'incorporate', 'reorganize', 'duty_transfer', 'affiliation_change']);
const uncertain = new Set(['bounded', 'range', 'undated', 'unresolved', 'anchored', 'unknown']);
function pointMoment(point, fallback) {
  if (finite(point?.moment)) return point.moment;
  if (finite(fallback)) return fallback;
  if (!finite(point?.year_start)) return null;
  // Do not invent a second calendar-normalization formula. Dated subyear points need the exported moment.
  if (point.month || point.day || (finite(point.year_end) && point.year_end !== point.year_start)) return null;
  return point.year_start;
}
function endpoint(link, evidence, side) {
  const point = evidence?.[`${side}Point`];
  const time = evidence?.[`${side}Time`];
  return {
    side, point, calendar: typeof time === 'object' ? { ...time, ...point } : point,
    moment: pointMoment(point, link[`${side}Moment`]),
    type: point?.event_type ?? point?.type,
    status: point?.time_type ?? (typeof time === 'object' ? time?.time_type : null) ?? link.temporalStatus,
    time: point?.raw_time ?? point?.time ?? link[`${side}Time`],
  };
}
// Compare recorded calendar precision, not fractional-coordinate distance. A year-only
// record can agree with a dated record in that year; two different known days cannot.
function calendarParts(end) {
  const point = end.calendar;
  if (!finite(point?.year_start) || (finite(point.year_end) && point.year_end !== point.year_start)) return null;
  const month = Number(point.month) || null;
  const day = month ? Number(point.day) || null : null;
  return { year: point.year_start, month, day, leap: month ? Boolean(point.is_leap_month) : null,
    precision: day ? 3 : month ? 2 : 1 };
}
function compatibleDates(a, b) {
  if (near(a.moment, b.moment)) return true;
  const x = calendarParts(a), y = calendarParts(b);
  if (!x || !y || x.year !== y.year) return false;
  if (x.month && y.month && (x.month !== y.month || x.leap !== y.leap)) return false;
  if (x.day && y.day && x.day !== y.day) return false;
  // Equal precision with different coordinates signals inconsistent input, not
  // permission to silently choose one coordinate.
  return x.precision !== y.precision;
}
function mostPrecise(ends) {
  return [...ends].sort((a, b) => (calendarParts(b)?.precision || 0) - (calendarParts(a)?.precision || 0))[0];
}
export function resolveRelationMoment(link, evidence, orgs = []) {
  const kind = link.semanticKind ?? link.classification?.kind ?? link.kind;
  if (!supportedKinds.has(kind)) return { status: 'unsupported_kind', reason: '关系尚无已支持的具体变化类型' };
  if (link.classification && !['evidence_supported', 'structured'].includes(link.classification.status)) {
    return { status: 'unsupported_evidence', reason: '关系变化类型尚未得到证据支持' };
  }
  const ends = ['source', 'target'].map(side => endpoint(link, evidence, side));
  const exact = ends.filter(end => finite(end.moment) && end.status === 'exact');
  const boundIds = new Set((link.classification?.evidenceIds || []).filter(id => /^T\d+$/.test(String(id))).map(String));
  const bound = ends.filter(end => boundIds.has(`T${end.point?.id}`));
  if (boundIds.size && !bound.length) return { status: 'unresolved_date', reason: '关系分类引用的端点不在当前证据中，不能改用其他日期' };
  // The classifier identifies the event passages and their actual endpoint IDs.
  // Do not compare an earlier rename of the source with this relation's rename.
  // If bound evidence is uncertain, never substitute an unrelated exact endpoint.
  const candidates = bound.length ? exact.filter(end => bound.includes(end)) : exact;
  const matching = candidates.filter(end => end.type === kind);
  const dated = bound.length ? candidates : matching;
  if (dated.length > 1 && !compatibleDates(dated[0], dated[1])) {
    return { status: 'conflicting_dates', reason: '同一关系的证据端点记载了不兼容的变化日期' };
  }
  let selected = mostPrecise(dated);
  if (!selected && !bound.length && exact.length === 2 && compatibleDates(exact[0], exact[1])) selected = mostPrecise(exact);
  // Legacy exports: corroborate the relation date with an actual endpoint event carrying its own citation.
  if (!selected && !evidence && !link.classification && finite(link.moment)) {
    for (const side of ['source', 'target']) {
      const org = orgs.find(org => String(org.id) === String(link[side]));
      // 按两端存废标记判定类型的（inferredKind）：端点事件只须在此刻有相应的设、撤
      const lifecycle = link.inferredKind ? event => event.effect === (side === 'target' ? 'activate' : 'deactivate') : null;
      const event = org?.events?.find(event => near(event.moment, link.moment)
        && ((event.type ?? event.event_type) === kind || (lifecycle && lifecycle(event)))
        && (event.quotes?.length || event.citations?.length)
        && !uncertain.has(event.time_type ?? event.temporalStatus));
      if (event) { selected = { side, point: event, moment: event.moment, time: event.time }; break; }
    }
  }
  if (!selected) return { status: 'unresolved_date', reason: '没有可明确定位该变化的端点日期，保留证据但不绘线' };
  return { status: 'resolved', moment: selected.moment, time: selected.time ?? link.time,
    basis: selected.side, pointId: selected.point?.id ?? null,
    reason: bound.length ? '采用关系分类证据明确绑定的当次端点日期' : matching.length ? '采用明确记载该变化的端点日期' : '采用一致端点日期或有引用的对应事件日期' };
}
// 同一次变化两端的记载精度可能不同（如“十月”与“十月十六日”），起止相差半月以内的算作同一时刻
const SAME_EVENT = 0.05;
function hasInterval(org, moment) {
  return org?.intervals?.some(interval => interval.displayOnly !== true
    && finite(interval.start) && finite(interval.end)
    && interval.start - SAME_EVENT <= moment && moment <= interval.end + SAME_EVENT);
}
export function adaptRelationData(data) {
  const orgs = data.orgs ?? [];
  const byId = new Map(orgs.map(org => [String(org.id), org]));
  const renderLinks = [];
  const relationDisplayDiagnostics = [];
  for (const link of data.links ?? []) {
    const key = link.evidenceKey ?? `R${link.id}`;
    const evidence = data.relationEvidence?.[key];
    const resolution = resolveRelationMoment(link, evidence, orgs);
    const diagnostic = { id: link.id, evidenceKey: key, originalMoment: link.moment, ...resolution };
    if (resolution.status !== 'resolved') { relationDisplayDiagnostics.push(diagnostic); continue; }
    const missing = ['source', 'target'].filter(side => !byId.has(String(link[side])));
    const outside = ['source', 'target'].filter(side => !hasInterval(byId.get(String(link[side])), resolution.moment));
    if (outside.length) {
      relationDisplayDiagnostics.push({ ...diagnostic, status: missing.length ? 'missing_endpoint' : 'outside_display_intervals',
        endpoints: outside, reason: missing.length ? '端点对象不在本图中' : '事件日期不在端点的实际显示区间内，不能移动关系或延长存续期' });
      continue;
    }
    renderLinks.push({ ...link, moment: resolution.moment, time: resolution.time, displayMoment: resolution.moment,
      displayResolution: resolution });
    relationDisplayDiagnostics.push({ ...diagnostic, status: 'renderable' });
  }
  return { ...data, renderLinks, relationDisplayDiagnostics };
}
