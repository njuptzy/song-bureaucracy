/** Evidence-to-display adapter. Never mutates the source graph or moves an edge to a nearby strip. */
const EPS = 1e-7;
/**
 * 判断值是否为有限数值。
 * @param {any} value 待测值
 * @returns {boolean} 是否为有限数值
 */
const finite = value => typeof value === 'number' && Number.isFinite(value);
/**
 * 判断两数值之差是否在浮点极小容差 `EPS` 内。
 * @param {number} a 数值 A
 * @param {number} b 数值 B
 * @returns {boolean} 是否近似相等
 */
const near = (a, b) => finite(a) && finite(b) && Math.abs(a - b) <= EPS;
const supportedKinds = new Set(['rename', 'merge', 'split', 'incorporate', 'reorganize', 'duty_transfer', 'affiliation_change']);
const uncertain = new Set(['bounded', 'range', 'undated', 'unresolved', 'anchored', 'unknown']);
/**
 * 读取时间点已计算的标准化时刻或精确起始年（不另造日历换算公式）。
 * @param {object|null} point 时间点对象
 * @param {number|null} fallback 兜底时刻值
 * @returns {number|null} 浮点时刻或 `null`
 */
function pointMoment(point, fallback) {
  if (finite(point?.moment)) return point.moment;
  if (finite(fallback)) return fallback;
  if (!finite(point?.year_start)) return null;
  // Do not invent a second calendar-normalization formula. Dated subyear points need the exported moment.
  if (point.month || point.day || (finite(point.year_end) && point.year_end !== point.year_start)) return null;
  return point.year_start;
}
/**
 * 组装关系单侧端点的原始时间点、日历字段、时刻与展示标签。
 * @param {object} link 沿革连接边
 * @param {object|null} evidence 关系证据对象
 * @param {'source'|'target'} side 端点侧标识
 * @returns {object} 归一化端点时间描述
 */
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
/**
 * 提取单年精确时间点的年、月、闰月、日与精度等级。
 * @param {{ calendar?: object }} end 端点描述对象
 * @returns {object|null} 精确日历分量或区间/缺失时的 `null`
 */
function calendarParts(end) {
  const point = end.calendar;
  if (!finite(point?.year_start) || (finite(point.year_end) && point.year_end !== point.year_start)) return null;
  const month = Number(point.month) || null;
  const day = month ? Number(point.day) || null : null;
  return { year: point.year_start, month, day, leap: month ? Boolean(point.is_leap_month) : null,
    precision: day ? 3 : month ? 2 : 1 };
}
/**
 * 判断关系两端记载的时刻或年月日是否相容而无时间冲突（如一端记年、另一端记同年某月视为相容）。
 * @param {object} a 主体端时间描述
 * @param {object} b 客体端时间描述
 * @returns {boolean} 两端纪年是否相容
 */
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
/**
 * 在相容的两端时间描述中选取日历粒度更精确的一端作为绘制时刻。
 * @param {Array<object>} ends 端点时间描述数组
 * @returns {object} 精度最高的端点描述
 */
function mostPrecise(ends) {
  return [...ends].sort((a, b) => (calendarParts(b)?.precision || 0) - (calendarParts(a)?.precision || 0))[0];
}
/**
 * 核验关系语义分类、证据支撑状态、两端纪年相容性及两端存续区间覆盖，决议连接边的绘制时刻或诊断拒画原因。
 * @param {object} link 沿革连接边
 * @param {object|null} evidence 关系证据
 * @param {Array<object>} [orgs=[]] 图内机构数组
 * @returns {object} 含 `status`、`moment` 或拒画诊断原因的结果对象
 */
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
/**
 * 检查目标机构在给定事件时刻附近是否拥有非纯示意的实际存续区间。
 * @param {object|null} org 机构对象
 * @param {number} moment 事件时刻
 * @returns {boolean} 是否存在匹配存续区间
 */
function hasInterval(org, moment) {
  return org?.intervals?.some(interval => interval.displayOnly !== true
    && finite(interval.start) && finite(interval.end)
    && interval.start - SAME_EVENT <= moment && moment <= interval.end + SAME_EVENT);
}
/**
 * 遍历全量候选连接边，输出通过核验的可绘制丝带连接（`renderLinks`）与完整诊断日志。
 * @param {object} data 机构沿革数据对象
 * @returns {object} 附加 `renderLinks` 与 `relationDisplayDiagnostics` 的数据对象
 */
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
