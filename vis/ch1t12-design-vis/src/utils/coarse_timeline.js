import { buildEventTimeline, sortRecordsByTime } from './event_timeline.js';
import { intervalIndex, buildRowIntervals, relationshipStartEvidence } from './timeline_intervals.js';
/** 四泳道的候选映射。只读结构化字段；不解释 event 自由文本，不改变数据库事实。 */
export const LANES = [
  { id: 'evolution', title: '机构演变' },
  { id: 'affiliation', title: '隶属关系' },
  { id: 'staff', title: '官吏编制' },
  { id: 'duty', title: '职责变化' },
];
const lifecycle = new Set(['establish', 'restore', 'abolish', 'rename', 'reorganize', 'merge', 'split', 'incorporate']);
export const EVENT_LABELS = {
  establish: '设置', restore: '复置', abolish: '结束', rename: '改名', reorganize: '改制',
  merge: '合入', incorporate: '并入', split: '分出', affiliation_change: '隶属变化',
  staffing_change: '编制变化', duty_transfer: '职责转移', record: '待归类',
};
export function classifyPoint(point, entity) {
  const type = point.event_type;
  if (lifecycle.has(type) && ['机构', '官职'].includes(entity?.type)) {
    return { lane: entity.type === '机构' ? 'evolution' : 'staff', reason: `event_type=${type}，对象为${entity.type}` };
  }
  const lane = { affiliation_change: 'affiliation', staffing_change: 'staff', duty_transfer: 'duty' }[type];
  return lane ? { lane, reason: `event_type=${type}` } : {
    lane: null, reason: !type || type === 'record' ? '类型不足；未使用事件文字推断' : `尚无映射的 event_type=${type}`,
  };
}
export function classifyRelation(relation, source, target) {
  const type = relation.relation_type;
  if (type === '统称与实例') return { lane: null, auxiliary: true, reason: '统称分组，不作为变化事件' };
  const lane = { 上下级机构: 'affiliation', 编制隶属: 'staff' }[type];
  if (lane) return { lane, reason: `relation_type=${type}` };
  if (type === '前后演变' && source?.type === target?.type && ['机构', '官职'].includes(source?.type)) {
    return { lane: source.type === '机构' ? 'evolution' : 'staff', reason: `前后演变，两端均为${source.type}；子类型未定` };
  }
  return { lane: null, reason: type === '前后演变' ? '演变两端对象类型不同或缺失' : `尚无映射的 relation_type=${type || '空'}` };
}
function number(value) { return value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value); }
function isLivePoint(point) { return !['before', 'deleted'].includes(point._revision_status); }
export function pointDate(point) {
  const start = number(point?.year_start), end = number(point?.year_end) ?? start;
  if (start == null || end < start || ['undated', 'unresolved'].includes(point?.time_type)) {
    return { start: null, end: null, raw: point?.raw_time || point?.time || '时间未定', basis: '未解析出可定位年份' };
  }
  return { start, end, raw: point.raw_time || point.time || String(start), basis: '时间点原文纪年', timeType: point.time_type };
}
export function relationDate(sourcePoint, targetPoint) {
  const a = pointDate(sourcePoint), b = pointDate(targetPoint);
  if (a.start != null && b.start != null) {
    if (a.start === b.start && a.end === b.end) return { ...a, basis: '两端纪年一致；仅表示记载时间，不自动表示关系存续' };
    return { start: null, end: null, raw: `${a.raw} → ${b.raw}`, basis: '两端纪年不同，不能作为关系起止时间' };
  }
  if (a.start != null || b.start != null) return { ...(a.start != null ? a : b), basis: '仅一端可定位；候选日期待核，不自动表示关系存续' };
  return { start: null, end: null, raw: a.raw === b.raw ? a.raw : `${a.raw} → ${b.raw}`, basis: '两端均无可定位年份' };
}
export function personnelKind(staffType, officerType) {
  const names = { 差遣: 'assignment', 差遣官: 'assignment', 职事官: 'functional', 阶官: 'rank', 吏: 'clerk', 公吏: 'clerk' };
  return names[staffType] || names[officerType] || null;
}
export function personnelDisplay(data, entity, staffType, officerType) {
  const structured = personnelKind(staffType, officerType);
  if (structured) return { personnel: structured, personnelText: personnelKind(staffType,null) ? staffType : officerType,
    personnelEvidence: { source: 'structured', staff_type: staffType || '', attr_officer_type: officerType || '' } };
  const entry = entity?.type === '官职' ? data.dictionary?.[entity.title] || data.dictionaryDefinitions?.[entity.title] : null;
  // Only an explicit dictionary definition at the beginning of this exact entry.
  // Never infer a type from a title, event, duty, or a mention of another office.
  const definition = String(entry?.summary || entry?.text || '').trim();
  const match = definition.match(/^(差遣官|差遣|职事官|阶官|人吏|公吏|吏)名[。；;，,]/);
  if (match) {
    const name = match[1] === '人吏' ? '吏' : match[1];
    return { personnel: personnelKind(name,null), personnelText: name,
      personnelEvidence: { source: 'dictionary_definition', title: entity.title, page: entry.page || '', quotation: match[0], review: 'pending' } };
  }
  return { personnel: null, personnelText: staffType || officerType || '', personnelEvidence: null };
}
export function quotaNumber(value) {
  // 不把“二至三人”“各一人”等自由文本误当作精确人数。
  if (!/^\d+(?:\.\d+)?$/.test(String(value ?? '').trim())) return null;
  const n = Number(value); return Number.isSafeInteger(n) && n >= 0 ? n : null;
}
export function recordGlyph(record) {
  if (record.statusRecord) {
    if (record.raw?.lifecycle_effect === 'activate') return 'start';
    if (record.raw?.lifecycle_effect === 'deactivate') return 'end';
    return 'record';
  }
  if (record.contract) return ({establish:'start',restore:'start',abolish:'end',rename:'change',reorganize:'change',merge:'merge',incorporate:'merge',split:'split',affiliation_start:'start',affiliation_end:'end',affiliation_change:'change',duty_change:'duty',duty_transfer:'transfer',observed:'record'})[record.contract.event_type] || 'change';
  if (record.kind === 'relation') return record.lane === 'evolution' ? 'change' : 'record';
  return ({ establish: 'start', restore: 'start', abolish: 'end', rename: 'change', reorganize: 'change',
    merge: 'merge', incorporate: 'merge', split: 'split', duty_transfer: 'transfer' })[record.raw.event_type] || 'record';
}
/** 单条记录的可检索文本：事件文字、关系类型、时间、编号与对象名，不含任何推断。 */
export function recordSearchText(record) {
  const date = record?.date || {}, contract = record?.contract || {}, raw = record?.raw || {};
  return [
    record?.key, record?.description, record?.label, record?.reason, record?.rowLabel,
    date.raw, date.start, date.end,
    raw.event_type, raw.relation_type, contract.event_type, contract.relation_type,
    record?.quotaText, record?.personnelText,
    record?.source?.title, record?.target?.title,
    record?.inheritedFrom?.title, record?.inheritedFrom?.description,
  ].filter(value => value != null && value !== '').join(' ').toLowerCase();
}
/** 在当前对象的记录里做关键字检索；空关键字返回空数组，由调用方决定回落到待归类清单。 */
export function searchRecords(records, query) {
  const keyword = String(query ?? '').trim().toLowerCase();
  if (!keyword) return [];
  return (records || []).filter(record => recordSearchText(record).includes(keyword));
}
/** 按键（V797 / T806 / R628）或文字关键词定位当前对象的记录。 */
export function findRecordByQuery(records, query) {
  const raw = String(query ?? '').trim();
  if (!raw) return null;
  const list = records || [];
  const key = raw.toUpperCase();
  const exact = list.find(record => String(record.key || '').toUpperCase() === key);
  if (exact) return exact;
  // 来源记录编号（T791 / R628）：优先 source_key 完全一致的事件，其次来源里含该编号的记录。
  const bySourceKey = list.find(record => String(record.contract?.source_key || '').toUpperCase() === key);
  if (bySourceKey) return bySourceKey;
  const bySource = list.find(record => (record.evidenceKeys || []).some(item => String(item).toUpperCase() === key));
  if (bySource) return bySource;
  const byKey = list.find(record => String(record.key || '').toUpperCase().includes(key));
  if (byKey) return byKey;
  const lower = raw.toLowerCase();
  return list.find(record => `${record.description || ''} ${record.label || ''} ${record.rowLabel || ''}`.toLowerCase().includes(lower)) || null;
}

/** 在全部契约事件里按 V 主键、source_key、来源记录键或文字关键词定位（可跨对象）。 */
export function findTimelineEventByQuery(events, query) {
  const raw = String(query ?? '').trim();
  if (!raw) return null;
  const list = events || [];
  const key = raw.toUpperCase();
  const prefix = item => item?.table === 'Timepoints' ? 'T' : item?.table === 'Relationships' ? 'R' : 'V';
  const hit = list.find(event => `V${event.id}`.toUpperCase() === key)
    || list.find(event => String(event.source_key || '').toUpperCase() === key)
    || list.find(event => (event.source_record_ids || []).some(item => `${prefix(item)}${item.id}`.toUpperCase() === key))
    || list.find(event => `${event.description || ''} ${event.source_key || ''}`.toLowerCase().includes(raw.toLowerCase()));
  if (!hit) return null;
  return { entityId: hit.entity_id == null ? null : Number(hit.entity_id), key: `V${hit.id}`, event: hit };
}

export function timelineIndex(data) {
  const entities = new Map((data.entities || []).map(e => [String(e.id), e]));
  const points = new Map();
  for (const bucket of [data.preSongTimepoints, data.timepoints]) {
    for (const [entityId, rows] of Object.entries(bucket || {})) {
      for (const p of rows.filter(isLivePoint)) points.set(String(p.id), { ...p, entity_id: Number(entityId) });
    }
  }
  const eventsByEntity=new Map();
  for(const event of data.timelineEvents || [])for(const id of new Set([event.entity_id,event.source_entity_id,event.target_entity_id].filter(id=>id!=null))){if(!eventsByEntity.has(String(id)))eventsByEntity.set(String(id),[]);eventsByEntity.get(String(id)).push(event);}
  return { entities, points, relations: data.timelineRelations || [], relationsById:new Map((data.timelineRelations || []).map(r=>[String(r.id),r])), eventsByEntity };
}
export function buildCoarseTimeline(data, focusId, index = timelineIndex(data)) {
  if (Array.isArray(data.timelineEvents)) return buildEventTimeline(data,focusId,index);
  const { entities, points, relations } = index;
  const focus = entities.get(String(focusId));
  if (!focus) return { focus: null, records: [], pending: [], auxiliary: [], lanes: LANES.map(l => ({ ...l, rows: [], records: [] })), totals: { source: 0, mapped: 0, pending: 0, auxiliary: 0 } };
  // 宋前原记录也保留在审核清单中，不能因页面的宋代过滤而消失。
  const records = [...(data.preSongTimepoints?.[focus.id] || []), ...(data.timepoints?.[focus.id] || [])].filter(isLivePoint).map(raw => {
    const classification = classifyPoint(raw, focus);
    if (raw.time_type === 'pre_song' && classification.lane) {
      classification.lane = null;
      classification.auxiliary = true;
      classification.reason = '宋前记录，保留追溯但不进入宋代泳道';
    }
    const edited = ['added', 'modified'].includes(raw._revision_status);
    return { key: `T${raw.id}`, id: raw.id, kind: 'timepoint', entityId: focus.id, raw,
      editedFields: [], edited,
      ...classification, date: pointDate(raw), review: 'pending', rowKey: `entity:${focus.id}`,
      rowLabel: focus.title, label: EVENT_LABELS[raw.event_type] || '待归类', description: raw.event || '',
      ...(focus.type === '官职' ? personnelDisplay(data,focus,null,raw.attr_officer_type) : {personnel:null}),
    };
  });
  for (const raw of relations) {
    const a = points.get(String(raw.subject_id)), b = points.get(String(raw.object_id));
    if (a?.entity_id !== focus.id && b?.entity_id !== focus.id) continue;
    // 仅宋前的关系不进入宋代视图，但保留单端年代未明的关系。
    if (a?.time_type === 'pre_song' && b?.time_type === 'pre_song') continue;
    const source = entities.get(String(a?.entity_id)), target = entities.get(String(b?.entity_id));
    const classification = classifyRelation(raw, source, target);
    const outward = a?.entity_id === focus.id;
    const counterpart = outward ? target : source;
    const title = counterpart?.title || `对象未载（${outward ? raw.object_id : raw.subject_id}）`;
    const label = raw.relation_type === '上下级机构' ? (outward ? '隶属' : '上级')
      : raw.relation_type === '编制隶属' ? '编制' : raw.relation_type === '前后演变' ? '演变' : '统称';
    records.push({ key: `R${raw.id}`, id: raw.id, kind: 'relation', raw,
      editedFields: [], edited: ['added', 'modified'].includes(raw._revision_status), ...classification,
      entityId: focus.id, counterpartId: counterpart?.id, source, target, sourcePoint: a, targetPoint: b,
      date: relationDate(a, b), review: 'pending',
      rowKey: `entity:${counterpart?.id ?? raw.id}:${outward ? 'out' : 'in'}`,
      rowLabel: title, label, description: `${source?.title || '?'} → ${target?.title || '?'} · ${raw.relation_type}`,
      quota: quotaNumber(raw.staff_quota), quotaText: raw.staff_quota == null || raw.staff_quota === '' ? '员额未载' : `${raw.staff_quota}人`,
      ...(raw.relation_type === '编制隶属' ? personnelDisplay(data,target,raw.staff_type,b?.attr_officer_type) : {personnel:null,personnelText:''}),
    });
  }
  const pending = sortRecordsByTime(records.filter(r => !r.lane && !r.auxiliary));
  for (const record of records) {
    record.disputed = (data.citations?.[record.key] || []).some(c => c.conflict_flag === 1 || c.conflict_flag === true);
  }
  const auxiliary = records.filter(r => r.auxiliary);
  const intervalPoints = intervalIndex(points);
  const relationStates = new Map();
  for (const relation of relations) {
    if (!['上下级机构','编制隶属'].includes(relation.relation_type)) continue;
    const a=points.get(String(relation.subject_id)), b=points.get(String(relation.object_id));
    const date=relationDate(a,b);
    if (!a || !b || date.start==null || date.start!==date.end) continue;
    const key=`${relation.relation_type}:${b.entity_id}`;
    if (!relationStates.has(key)) relationStates.set(key,[]);
    relationStates.get(key).push({start:date.start,parent:a.entity_id,key:`R${relation.id}`,explicitChange:b.event_type==='affiliation_change',evidenceKey:`T${b.id}`});
  }
  for (const r of records.filter(r=>r.kind==='relation' && ['affiliation','staff'].includes(r.lane))) {
    const opening=relationshipStartEvidence(r,intervalPoints);
    r.intervalStartEvidence=opening;
    r.intervalReason=opening?opening.basis:'下级机构或官职的属性未能确认本条关系起点；保留见存，不生成存续段';
  }
  const lanes = LANES.map(lane => {
    const assigned = records.filter(r => r.lane === lane.id);
    const rows = new Map();
    for (const r of assigned) {
      const key = lane.id === 'evolution' ? `entity:${focus.id}` : r.rowKey;
      if (!rows.has(key)) rows.set(key, { key, label: lane.id === 'evolution' ? focus.title : r.rowLabel, entityId: r.counterpartId || focus.id, records: [] });
      rows.get(key).records.push(r);
    }
    return { ...lane, records: assigned, rows: [...rows.values()].map(row => ({ ...row, intervals: buildRowIntervals(row,lane.id,intervalPoints,relationStates) })) };
  });
  return { focus, records, pending, auxiliary, lanes,
    totals: { source: records.length, mapped: records.filter(r => r.lane).length, pending: pending.length, auxiliary: auxiliary.length } };
}
export function selectionForRecord(record) {
  const contract=record.editContract||record.contract;
  if(contract)return {kind:record.kind,id:record.sourceId,entityId:record.editContract?record.raw.entity_id:record.entityId,item:{...record.raw,timeline_event_id:contract.id,displayTitle:record.description,evidenceKeys:record.evidenceKeys,editableTarget:{table:'TimelineEvents',id:contract.id,editorType:'timeline_event',values:{...contract}}}};
  return { kind: record.kind, id: record.id, entityId: record.entityId,
    item: { ...record.raw, displayTitle: record.description, source_timepoint_id: record.raw.subject_id,
      target_timepoint_id: record.raw.object_id, relationType: record.raw.relation_type,
      editableTarget: { table: record.kind === 'timepoint' ? 'Timepoints' : 'Relationships', id: record.id,
        editorType: record.kind === 'timepoint' ? (record.lane === 'staff' ? 'staff_timepoint' : record.lane === 'duty' ? 'duty_timepoint' : 'institution_timepoint')
          : record.raw.relation_type === '编制隶属' ? 'staff_relation' : record.raw.relation_type === '上下级机构' ? 'affiliation_relation' : 'institution_relation',
        values: { ...record.raw } }, evidenceKeys: [record.key] } };
}
