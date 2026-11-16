/** Pure evidence selection for iframe events; preserves existing source-date matching.
 * Callers validate the selected entity against their current index before applying. */
export function entityTimepointIds(dataset, entityId) {
  return new Set((dataset.timepoints?.[String(entityId)] || []).map((point) => Number(point.id)));
}
// 时间点属于哪个实体（草稿里新建的时间点编号是“tmp:…”字符串，按字符串比对）
/**
 * 在核心数据集 `timepoints` 映射中反查指定时间点所属的实体 ID 字符串。
 * @param {object} dataset 官制核心数据集
 * @param {number|string} timepointId 时间点 ID
 * @returns {string|undefined} 归属实体 ID 字符串
 */
export function timepointOwner(dataset, timepointId) {
  return Object.entries(dataset.timepoints || {})
    .find(([, list]) => list.some((item) => String(item.id) === String(timepointId)))?.[0];
}
/**
 * 筛选指定关系列表中归属于目标实体一侧的全部时间点 ID。
 * @param {object} dataset 官制核心数据集
 * @param {number|string} entityId 目标实体 ID
 * @param {Array<number|string>} [relationIds=[]] 关系 ID 数组
 * @returns {Array<number|string>} 匹配的本实体时间点 ID 列表
 */
export function timepointsOfRelations(dataset, entityId, relationIds = []) {
  const own = entityTimepointIds(dataset, entityId);
  const wanted = new Set(relationIds.map(Number));
  return (dataset.timelineRelations || []).filter((row) => wanted.has(Number(row.id)))
    .flatMap((row) => [row.subject_id ?? row.source_timepoint_id, row.object_id ?? row.target_timepoint_id])
    .map(Number).filter((id) => own.has(id));
}
/**
 * 查询以指定时间点为主体端或客体端的全部关系记录 ID。
 * @param {object} dataset 官制核心数据集
 * @param {number|string} timepointId 时间点 ID
 * @returns {number[]} 关联的关系 ID 列表
 */
export function relationIdsAtTimepoint(dataset, timepointId) {
  return (dataset.timelineRelations || []).filter((row) => Number(row.subject_id ?? row.source_timepoint_id) === Number(timepointId)
    || Number(row.object_id ?? row.target_timepoint_id) === Number(timepointId)).map((row) => Number(row.id));
}
// 详情要列各方原文：职官一方与关系另一端的引文按实体补载（补载后详情自动重画）
/**
 * 收集沿革事件焦点本身及其关联关系两端涉及的全部去重实体 ID。
 * @param {object} dataset 官制核心数据集
 * @param {object} focus 沿革事件焦点描述
 * @returns {number[]} 相关实体 ID 列表
 */
export function evolutionEventEntityIds(dataset, focus) {
  const pointIds = [...(focus.ids || []), ...(focus.others || []).map((item) => item.id)].map(String);
  const relationEnds = (dataset.timelineRelations || [])
    .filter((row) => pointIds.includes(String(row.subject_id)) || pointIds.includes(String(row.object_id)))
    .flatMap((row) => [row.subject_id, row.object_id]).map(id => timepointOwner(dataset, id));
  return [...new Set([focus.entityId, ...(focus.others || []).map((item) => item.owner), ...relationEnds]
    .map(Number).filter(Number.isFinite))];
}
/**
 * 解析沿革图上报的事件点击载荷，对齐本机构当年记载与职官端关联时间点。
 * @param {object} dataset 官制核心数据集
 * @param {object} data iframe 上报的原始事件消息
 * @returns {object} 归一化后的事件焦点对象
 */
export function resolveEvolutionEventFocus(dataset, data) {
  const entityId = Number(data.entityId);
  const own = entityTimepointIds(dataset, entityId);
  // 编制 ◆ 只带关系编号：关系在本机构一端的记载常被几条编制共用，取与图标同年的那条；
  // 都不同年时，取本机构当年的记载；当年没有记载才退回关系端点
  const yearOf = (id) => Number((dataset.timepoints?.[String(entityId)] || []).find((point) => Number(point.id) === id)?.year_start);
  const viaRelations = timepointsOfRelations(dataset, entityId, data.relationIds || []);
  const sameYear = data.year == null ? viaRelations : viaRelations.filter((id) => yearOf(id) === Number(data.year));
  // 图标自带职官一方的记载时（如编制 ■ 罢某使），本机构只取与它同一天的记载；同年别的月份是另一件事，不一并列出
  const dateOf = (point) => point?.raw_time || point?.time;
  const iconDates = new Set((data.timepointIds || []).filter((id) => !own.has(Number(id)))
    .map((id) => dateOf(dataset.timepoints?.[timepointOwner(dataset, id)]?.find((point) => String(point.id) === String(id)))).filter(Boolean));
  const sameDate = (id) => !iconDates.size
    || iconDates.has(dateOf((dataset.timepoints?.[String(entityId)] || []).find((point) => Number(point.id) === id)));
  const yearPoints = data.year == null ? [] : [...own].filter((id) => yearOf(id) === Number(data.year) && sameDate(id));
  // 当年本机构没有记载的（编制变化只记在职官一方），时间线不硬选别年的条目，详情改列职官一方那条记载
  // 图标自己记着本机构的哪条记载时就只取那条，不再按年份补别的记载
  const iconOwn = (data.timepointIds || []).some((id) => own.has(Number(id)));
  const related = iconOwn ? [] : sameYear.length ? sameYear : yearPoints;
  const ids = [...new Set([...(data.timepointIds || []).map(Number).filter((id) => own.has(id)), ...related])];
  // 职官一方的记载：图标自带的（编制 ◆ 记下职位自己的置、复置、罢），加上关系另一端与图标同年（相差一年内）的；
  // 详情把机构与职官两侧的记载一并列出
  const yearOfPoint = (item) => Number(dataset.timepoints?.[String(item.owner)]?.find((point) => String(point.id) === String(item.id))?.year_start);
  const near = (item) => data.year == null || Math.abs(yearOfPoint(item) - Number(data.year)) <= 1;
  const others = [...new Map([
    ...(data.timepointIds || []).filter((id) => !own.has(Number(id))).map((id) => ({ id, owner: Number(timepointOwner(dataset, id)) })),
    ...(dataset.timelineRelations || [])
      .filter((row) => (data.relationIds || []).map(Number).includes(Number(row.id)))
      .flatMap((row) => [row.subject_id, row.object_id]).filter((id) => !own.has(Number(id)))
      .map((id) => ({ id, owner: Number(timepointOwner(dataset, id)) })).filter(near),
  ].filter((item) => item.owner).map((item) => [String(item.id), item])).values()];
  if (!ids.length && !others.length) return null;
  // 详情只列图标本身所记的那条（左栏时间线仍可定位到本机构同日的记载）；
  // 编制图标只带关系时，所记的是职官一方的那条
  const primary = (data.timepointIds?.length ? data.timepointIds : others.map((item) => item.id)).map(String);
  return { entityId, ids, others, primary, relationIds: (data.relationIds || []).map(Number) };
}
