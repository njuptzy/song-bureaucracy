// Read the stored directed relationships, without choosing one display parent
// or filtering by the currently selected year. Endpoints are timepoint IDs.
// Build once per data snapshot; all focused entities share these rows/indexes.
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

export function entityRelationDetails(data, entityId) {
  return createEntityRelationIndex(data).rowsByEntity.get(String(entityId)) || [];
}
