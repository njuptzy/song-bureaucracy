// The editor sends ordinary revision operations, never writes the live database.
export function relationEditable(type) {
  return ['上下级机构', '编制隶属', '前后演变'].includes(type);
}
export function relationEndpointOptions(data) {
  const entities = new Map((data?.entities || []).map(item => [String(item.id), item]));
  return Object.entries(data?.timepoints || {}).flatMap(([entityId, points]) => points.map(point => ({
    ...point, entityId: Number(entityId), entityType: entities.get(entityId)?.type,
    entityTitle: entities.get(entityId)?.title || `实体 ${entityId}`,
    label: `${entities.get(entityId)?.title || entityId} · ${point.raw_time || point.time || '时间未载'} · ${point.event || '记载'} [${point.id}]`,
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
