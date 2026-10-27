// The editor sends ordinary revision operations, never writes the live database.
export function relationEditable(type) {
  return ['上下级机构', '编制隶属', '前后演变'].includes(type);
}
export function relationEndpointOptions(data) {
  const entities = new Map((data?.entities || []).map(item => [String(item.id), item]));
  const seen = new Set();
  return ['timepoints', 'preSongTimepoints'].flatMap(bucket => Object.entries(data?.[bucket] || {}).flatMap(([entityId, points]) => (points || []).flatMap(point => {
    if (point.id == null || seen.has(String(point.id)) || ['deleted', 'before'].includes(point._revision_status)) return [];
    seen.add(String(point.id));
    return [{
      ...point, entityId: /^\d+$/.test(entityId) ? Number(entityId) : entityId, entityType: entities.get(entityId)?.type,
      entityTitle: entities.get(entityId)?.title || `实体 ${entityId}`,
      label: `${entities.get(entityId)?.title || entityId} · ${point.raw_time || point.time || '时间未载'} · ${point.event || '记载'} [${point.id}]`,
    }];
  })));
}
export function buildRelationEdit({ relation, data, action = 'update', form = {}, reason, evidence }) {
  if (!relation || !relationEditable(relation.relation_type)) throw new Error('此关系类型暂不支持编辑');
  if (!['update', 'delete'].includes(action)) throw new Error('不支持的修改操作');
  if (!String(reason || '').trim()) throw new Error('请填写修改理由');
  let proof;
  if (evidence?.mode === 'existing') {
    const match = (data?.citations?.[`R${relation.id}`] || []).find(item => String(item.id) === String(evidence.citation_id));
    if (!match) throw new Error('请选择本条关系的原文依据');
    proof = { mode: 'existing', citation_id: match.id };
  } else if (evidence?.mode === 'new') {
    if (!String(evidence.citation || '').trim() || !String(evidence.quotation || '').trim()) throw new Error('请填写出处和逐字引文');
    proof = { mode: 'new', citation: String(evidence.citation).trim(), quotation: String(evidence.quotation).trim(), note: String(evidence.note || '').trim() };
  } else throw new Error('请选择修订依据');
  const operation = { action, target_table: 'Relationships', target_id: relation.id, evidence: [proof] };
  if (action === 'update') {
    const points = relationEndpointOptions(data);
    const values = {};
    for (const key of ['subject_id', 'object_id']) {
      const id = Number(form[key]);
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error('请选择有效的来源和目标时间点');
      values[key] = id;
    }
    const source = points.find(p => String(p.id) === String(values.subject_id));
    const target = points.find(p => String(p.id) === String(values.object_id));
    if (!source || !target) throw new Error('关系端点尚未加载或不存在');
    const type = relation.relation_type;
    if (type === '上下级机构' && (source.entityType !== '机构' || target.entityType !== '机构')) throw new Error('上下级关系两端必须都是机构');
    if (type === '上下级机构' && source.entityId === target.entityId) throw new Error('机构不能作为自己的上级');
    if (type === '编制隶属' && (source.entityType !== '机构' || target.entityType !== '官职')) throw new Error('编制隶属必须由机构指向官职');
    if (type === '前后演变' && source.entityType !== target.entityType) throw new Error('前后演变两端须为相同实体类型');
    if (type === '编制隶属') {
      // Historical quotas can be prose or ranges; never coerce them into NaN.
      values.staff_quota = String(form.staff_quota ?? '').trim() || null;
      values.staff_type = String(form.staff_type ?? '').trim() || null;
    }
    operation.after = Object.fromEntries(Object.entries(values).filter(([key, value]) => String(value ?? '') !== String(relation[key] ?? '')));
    if (!Object.keys(operation.after).length && proof.mode !== 'new') throw new Error('关系字段尚未修改');
  }
  return { label: `${action === 'delete' ? '删除' : '修改'}${relation.relation_type}关系 #${relation.id}`, reason: String(reason).trim(), operations: [operation] };
}

export function buildRelationCreate({ data, form = {}, reason, evidence, newTimepoints = {} }) {
  const type = form.relation_type;
  if (!relationEditable(type)) throw new Error('请选择支持的关系类型');
  if (!String(reason || '').trim()) throw new Error('请填写添加理由');
  if (evidence?.mode != null && evidence.mode !== 'new') throw new Error('新增关系不支持引用已有关系证据');
  const proof = { mode: 'new', citation: String(evidence?.citation ?? '').trim(), quotation: String(evidence?.quotation ?? '').trim(), note: String(evidence?.note ?? '').trim() };
  const proofs = proof.citation || proof.quotation || proof.note ? [proof] : [];
  const points = relationEndpointOptions(data);
  const endpointIds = { subject_id: form.subject_id, object_id: form.object_id };
  const operations = [], created = new Map();
  const entities = new Map((data?.entities || []).filter(entity => !['deleted', 'before'].includes(entity._revision_status)).map(entity => [String(entity.id), entity]));
  for (const key of ['subject_id', 'object_id']) {
    const input = newTimepoints?.[key];
    if (!input) continue;
    const entity = entities.get(String(input.entity_id));
    if (!entity || !['机构', '官职'].includes(entity.type)) throw new Error('新增时间点的实体不存在');
    const time = String(input.time || '').trim(), event = String(input.event || '').trim();
    if (!time || !event) throw new Error('请填写新增时间点的原始纪年和事件');
    const identity = JSON.stringify([String(entity.id), time]);
    let point = created.get(identity);
    if (!point) {
      const id = `tmp:${globalThis.crypto.randomUUID()}`;
      const after = {entity_id: entity.id, time, event, event_type: 'record', lifecycle_effect: 'preserve', quotation: proof.quotation};
      operations.push({action: 'insert', target_table: 'Timepoints', target_id: id, after, evidence: proofs});
      point = {id, ...after, entityId: entity.id, entityType: entity.type};
      created.set(identity, point);
      points.push(point);
    }
    endpointIds[key] = point.id;
  }
  const find = key => points.find(point => String(point.id) === String(endpointIds[key]) && (/^tmp:[\w-]+$/.test(String(point.id)) || (Number.isSafeInteger(Number(point.id)) && Number(point.id) > 0)));
  const source = find('subject_id'), target = find('object_id');
  if (!source || !target) throw new Error('请选择有效的来源和目标时间点');
  if (String(source.id) === String(target.id)) throw new Error('来源和目标不能是同一时间点');
  if (type === '上下级机构' && (source.entityType !== '机构' || target.entityType !== '机构')) throw new Error('上下级关系两端必须都是机构');
  if (type === '上下级机构' && source.entityId === target.entityId) throw new Error('机构不能作为自己的上级');
  if (type === '编制隶属' && (source.entityType !== '机构' || target.entityType !== '官职')) throw new Error('编制隶属必须由机构指向官职');
  if (type === '前后演变' && source.entityType !== target.entityType) throw new Error('前后演变两端须为相同实体类型');
  const after = { relation_type: type, subject_id: source.id, object_id: target.id, quotation: proof.quotation };
  if (type === '编制隶属') {
    after.staff_quota = String(form.staff_quota ?? '').trim() || null;
    after.staff_type = String(form.staff_type ?? '').trim() || null;
  }
  const existing = [...(data?.timelineRelations || []), ...(data?.changeRelations || [])];
  if (existing.some(row => row._revision_status !== 'deleted' && row.relation_type === type && String(row.subject_id ?? row.source_timepoint_id) === String(after.subject_id) && String(row.object_id ?? row.target_timepoint_id) === String(after.object_id) && String(row.quotation || '').trim() === after.quotation && String(row.staff_quota ?? '').trim() === String(after.staff_quota ?? '') && String(row.staff_type ?? '').trim() === String(after.staff_type ?? ''))) throw new Error('相同关系记录已存在，请编辑原关系');
  return { label: `新增${type}关系`, reason: String(reason).trim(), operations: [...operations, { action: 'insert', target_table: 'Relationships', after, evidence: proofs }] };
}

// Only preselect entities; historical timepoints remain an explicit user choice.
export function relationCreateSelection(data, ids = [], type = null) {
  const entities = new Map((data?.entities || []).filter(entity => ['机构', '官职'].includes(entity.type)
    && !['deleted', 'before'].includes(entity._revision_status)).map(entity => [String(entity.id), entity]));
  const selected = [...new Set((Array.isArray(ids) ? ids : []).map(String))]
    .map(id => entities.get(id)).filter(Boolean);
  const automaticType = selected.length === 1 && selected[0].type === '官职' ? '编制隶属'
    : selected.length === 2 && selected[0].type !== selected[1].type ? '编制隶属'
    : selected.length === 2 && selected.every(entity => entity.type === '官职') ? '前后演变'
    : '上下级机构';
  const result = { relation_type: type ?? automaticType, subjectEntityId: '', objectEntityId: '' };
  if (!relationEditable(result.relation_type) || !selected.length || selected.length > 2) return result;
  if (selected.length === 1) {
    const entity = selected[0];
    if (result.relation_type === '编制隶属') result[entity.type === '机构' ? 'subjectEntityId' : 'objectEntityId'] = entity.id;
    else if (result.relation_type === '前后演变' || entity.type === '机构') result.subjectEntityId = entity.id;
    return result;
  }
  let [source, target] = selected;
  if (result.relation_type === '编制隶属') {
    if (source.type === target.type) return result;
    if (source.type === '官职') [source, target] = [target, source];
  } else if (result.relation_type === '上下级机构') {
    if (source.type !== '机构' || target.type !== '机构') return result;
  } else if (source.type !== target.type) return result;
  return { ...result, subjectEntityId: source.id, objectEntityId: target.id };
}
