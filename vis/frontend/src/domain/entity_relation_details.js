/**
 * 右栏实体关系明细索引构建工具：整理实体参与的全部上下级、编制与演变关系及其自身引文和端点时间标签。
 */
// Read the stored directed relationships, without choosing one display parent
// or filtering by the currently selected year. Endpoints are timepoint IDs.
// Build once per data snapshot; all focused entities share these rows/indexes.
/**
 * 格式化关系端点时间点的原始纪年与已确证公元年份括号标注（不为未知纪年伪造年份）。
 * @param {object|null} point 关系端点时间点
 * @returns {string} 格式化后的纪年标签
 */
export function relationTimeLabel(point) {
  const raw = point?.raw_time || point?.time || '时间未载';
  const start = point?.year_start, end = point?.year_end;
  // 只使用已有纪年解析，不把未知日期的占位年份显示成事实。
  if (!['exact', 'range', 'bounded'].includes(point?.time_type) || !Number.isFinite(start)) return raw;
  const year = value => value < 0 ? `公元前${Math.abs(value)}` : String(value);
  const range = Number.isFinite(end) && end > start ? `${year(start)}—${year(end)}年` : `${year(start)}年`;
  const label = point.time_type === 'bounded'
    ? (Number.isFinite(end) && end > start ? `约${range}` : `推定锚点${range}`)
    : range;
  return `${raw}（${label}）`;
}

/**
 * 为整个核心数据集构建按实体分组的关系明细视图索引与原始关系查找表。
 * @param {object} data 核心数据集
 * @returns {{ rowsByEntity: Map<string, Array<object>>, rawRelations: Map<string, object>, pointLabels: Map<string, string> }} 实体关系索引对象
 */
export function createEntityRelationIndex(data) {
  const entities = new Map((data?.entities || []).map(entity => [String(entity.id), entity]));
  const points = new Map(), owners = new Map();
  for (const [ownerId, list] of [...Object.entries(data?.preSongTimepoints || {}), ...Object.entries(data?.timepoints || {})]) {
    for (const point of list || []) {
      const id = String(point.id);
      points.set(id, point);
      owners.set(id, Number(ownerId));
    }
  }
  const changes = new Map((data?.changeRelations || []).map(relation => [String(relation.id), relation]));
  const rowsByEntity = new Map(), rawRelations = new Map(), seenByEntity = new Map();
  const rawTime = point => point?.raw_time || point?.time || '时间未载';
  for (const relation of data?.timelineRelations || []) {
    const key = String(relation.id);
    if (!rawRelations.has(key)) rawRelations.set(key, relation);
    const sourceKey = String(relation.subject_id), targetKey = String(relation.object_id);
    const source = points.get(sourceKey), target = points.get(targetKey);
    const sourceId = owners.get(sourceKey), targetId = owners.get(targetKey);
    // Self-relations occur only once. Deduplicate per entity, as the previous
    // query did, even if malformed repeated relation IDs have other endpoints.
    const entityKeys = [...new Set([String(sourceId), String(targetId)])]
      .filter(id => !seenByEntity.get(id)?.has(key));
    if (!entityKeys.length) continue;
    const citations = data?.citations?.[`R${key}`] || [];
    const quotation = relation.quotation || data?.relationQuotations?.[key]
      || [...new Set(citations.map(citation => citation.quotation).filter(Boolean))].join('\n');
    const row = {
      id: relation.id,
      type: changes.get(key)?.display_relation_type || relation.relation_type || '关系类型未载',
      sourceId: sourceId ?? null,
      targetId: targetId ?? null,
      sourceTitle: entities.get(String(sourceId))?.title || '来源实体未载',
      targetTitle: entities.get(String(targetId))?.title || '目标实体未载',
      sourceTime: rawTime(source), targetTime: rawTime(target),
      sourceTimeLabel: relationTimeLabel(source), targetTimeLabel: relationTimeLabel(target),
      quotation, citations,
      staffQuota: relation.staff_quota ?? null,
      staffType: relation.staff_type || '',
      staffRole: relation.staff_role || '',
      quotaText: relation.quota_text || '',
    };
    for (const id of entityKeys) {
      if (!rowsByEntity.has(id)) { rowsByEntity.set(id, []); seenByEntity.set(id, new Set()); }
      rowsByEntity.get(id).push(row);
      seenByEntity.get(id).add(key);
    }
  }
  return { entities, rowsByEntity, rawRelations };
}

/**
 * 查询单个实体关联的全部格式化关系明细行。
 * @param {object} data 核心数据集
 * @param {number|string} entityId 目标实体 ID
 * @returns {Array<object>} 关系明细行列表
 */
export function entityRelationDetails(data, entityId) {
  return createEntityRelationIndex(data).rowsByEntity.get(String(entityId)) || [];
}
