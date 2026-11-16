/**
 * 关系增删改校订草稿载荷构建器：封装关系子类型默认端点存废效果、候选实体预填与证据校验规则。
 */
// The editor sends ordinary revision operations, never writes the live database.
// 前后演变的变化类型（存于 Relationships.relation_subtype，与 revision_store.RELATION_SUBTYPES 一致），
// 以及新建端点时间点时按类型带出的默认事件类型与机构状态（来源、目标各一）
export const RELATION_SUBTYPES = [
  { value: '演变·改称', label: '改称', eventType: 'rename', source: 'deactivate', target: 'activate' },
  { value: '演变·改置', label: '改置', eventType: 'reorganize', source: 'deactivate', target: 'activate' },
  { value: '演变·分拆', label: '分拆', eventType: 'split', source: 'preserve', target: 'activate' },
  { value: '演变·合并', label: '合并', eventType: 'merge', source: 'deactivate', target: 'activate' },
  { value: '演变·并入', label: '并入', eventType: 'incorporate', source: 'deactivate', target: 'preserve' },
  { value: '职掌·移交', label: '职掌移交', eventType: 'duty_transfer', source: 'preserve', target: 'preserve' },
];
export const EVENT_TYPE_OPTIONS = [
  { value: 'establish', label: '建置' }, { value: 'restore', label: '复置' }, { value: 'abolish', label: '罢废' },
  { value: 'rename', label: '改称' }, { value: 'reorganize', label: '改置' }, { value: 'merge', label: '合并' },
  { value: 'split', label: '分拆' }, { value: 'incorporate', label: '并入' }, { value: 'duty_transfer', label: '职掌移交' },
  { value: 'affiliation_change', label: '隶属变化' }, { value: 'staffing_change', label: '编制变化' }, { value: 'record', label: '一般记载' },
];
// 机构状态独立于事件类型：只有启用/罢废决定存续线的起止。
export const LIFECYCLE_EFFECT_OPTIONS = [
  { value: 'activate', label: '启用（存续开始）' }, { value: 'preserve', label: '普通记载（延续）' },
  { value: 'deactivate', label: '罢废（存续结束）' }, { value: 'ignore', label: '拟议未行（不计入）' },
];
// 新建端点时间点的默认事件类型与机构状态；side 为 subject_id（来源）或 object_id（目标）
/**
 * 根据关系子类型与主体/客体端位置返回新建时间点的默认 `event_type` 与 `lifecycle_effect`。
 * @param {string} subtype 关系子类型值
 * @param {'subject_id'|'object_id'} side 端点键名
 * @returns {{ event_type: string, lifecycle_effect: string|null }} 默认时间点属性
 */
export function endpointDefaults(subtype, side) {
  const item = RELATION_SUBTYPES.find(entry => entry.value === subtype);
  return item ? { event_type: item.eventType, lifecycle_effect: side === 'subject_id' ? item.source : item.target } : { event_type: 'record', lifecycle_effect: 'preserve' };
}
// 变化类型选填：留空记为未分类
/**
 * 校验并规整关系子类型枚举字符串，非法值抛出错误。
 * @param {any} value 原始子类型输入
 * @returns {string|null} 合法子类型或 `null`
 */
function checkedSubtype(value) {
  const subtype = String(value ?? '').trim();
  if (!subtype) return null;
  if (!RELATION_SUBTYPES.some(item => item.value === subtype)) throw new Error('变化类型无效');
  return subtype;
}
/**
 * 判断给定关系大类是否支持前端内联编辑（上下级机构、编制隶属、前后演变）。
 * @param {string} type 关系类型名称
 * @returns {boolean} 是否支持编辑
 */
export function relationEditable(type) {
  return ['上下级机构', '编制隶属', '前后演变'].includes(type);
}
/**
 * 提取数据集中全部有效实体时间点选项列表供关系端点下拉选择。
 * @param {object} data 核心数据集
 * @returns {Array<object>} 端点时间点候选数组
 */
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
/**
 * 校验并构建修改或删除既有关系（含可选联动新建端点时间点与独立引用证据）的草稿操作载荷。
 * @param {object} params 原关系对象、数据集、动作类型、表单值、校订理由与证据
 * @returns {object} 修订接口可直接消费的操作组载荷
 */
export function buildRelationEdit({ relation, data, action = 'update', form = {}, reason, evidence }) {
  if (!relation || !relationEditable(relation.relation_type)) throw new Error('此关系类型暂不支持编辑');
  if (!['update', 'delete'].includes(action)) throw new Error('不支持的修改操作');
  // 理由、依据都选填：不写理由时按操作自动生成，不选依据就不附证据
  const why = String(reason || '').trim() || `${action === 'delete' ? '删除' : '修改'}${relation.relation_type}关系`;
  let proof = null;
  if (evidence?.mode === 'existing' && evidence.citation_id != null && evidence.citation_id !== '') {
    const match = (data?.citations?.[`R${relation.id}`] || []).find(item => String(item.id) === String(evidence.citation_id));
    if (!match) throw new Error('请选择本条关系的原文依据');
    proof = { mode: 'existing', citation_id: match.id };
  } else if (evidence?.mode === 'new' && (String(evidence.citation || '').trim() || String(evidence.quotation || '').trim())) {
    proof = { mode: 'new', citation: String(evidence.citation || '').trim(), quotation: String(evidence.quotation || '').trim(), note: String(evidence.note || '').trim() };
  }
  const operation = { action, target_table: 'Relationships', target_id: relation.id, evidence: proof ? [proof] : [] };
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
    if (type === '前后演变') values.relation_subtype = checkedSubtype(form.relation_subtype);
    if (type === '编制隶属') {
      // Historical quotas can be prose or ranges; never coerce them into NaN.
      values.staff_quota = String(form.staff_quota ?? '').trim() || null;
      values.staff_type = String(form.staff_type ?? '').trim() || null;
    }
    operation.after = Object.fromEntries(Object.entries(values).filter(([key, value]) => String(value ?? '') !== String(relation[key] ?? '')));
    if (!Object.keys(operation.after).length && proof?.mode !== 'new') throw new Error('关系字段尚未修改');
  }
  return { label: `${action === 'delete' ? '删除' : '修改'}${relation.relation_type}关系 #${relation.id}`, reason: why, operations: [operation] };
}

/**
 * 校验并构建新增关系（强制使用自身新建或录入的独立证据，不混借旧关系引用）的草稿操作载荷。
 * @param {object} params 数据集、关系表单、校订理由、证据与两端新建时间点
 * @returns {object} 新增关系草稿操作组载荷
 */
export function buildRelationCreate({ data, form = {}, reason, evidence, newTimepoints = {} }) {
  const type = form.relation_type;
  if (!relationEditable(type)) throw new Error('请选择支持的关系类型');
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
      const eventType = input.event_type || 'record', effect = input.lifecycle_effect || 'preserve';
      if (!EVENT_TYPE_OPTIONS.some(item => item.value === eventType) || !LIFECYCLE_EFFECT_OPTIONS.some(item => item.value === effect)) throw new Error('新增时间点的事件类型或机构状态无效');
      const after = {entity_id: entity.id, time, event, event_type: eventType, lifecycle_effect: effect, quotation: proof.quotation};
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
  if (type === '前后演变' && checkedSubtype(form.relation_subtype)) after.relation_subtype = checkedSubtype(form.relation_subtype);
  if (type === '编制隶属') {
    after.staff_quota = String(form.staff_quota ?? '').trim() || null;
    after.staff_type = String(form.staff_type ?? '').trim() || null;
  }
  const existing = [...(data?.timelineRelations || []), ...(data?.changeRelations || [])];
  if (existing.some(row => row._revision_status !== 'deleted' && row.relation_type === type && String(row.subject_id ?? row.source_timepoint_id) === String(after.subject_id) && String(row.object_id ?? row.target_timepoint_id) === String(after.object_id) && String(row.quotation || '').trim() === after.quotation && String(row.staff_quota ?? '').trim() === String(after.staff_quota ?? '') && String(row.staff_type ?? '').trim() === String(after.staff_type ?? ''))) throw new Error('相同关系记录已存在，请编辑原关系');
  return { label: `新增${type}关系`, reason: String(reason ?? '').trim(), operations: [...operations, { action: 'insert', target_table: 'Relationships', after, evidence: proofs }] };
}

// Only preselect entities; historical timepoints remain an explicit user choice.
/**
 * 根据当前画布选中实体集合智能预填新增关系的默认类别及主客体实体 ID。
 * @param {object} data 核心数据集
 * @param {Array<number|string>} [ids=[]] 当前关联实体 ID 列表
 * @param {string|null} [type=null] 指定关系大类
 * @returns {{ relation_type: string, subject_id: string, object_id: string }} 预填选择结果
 */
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
