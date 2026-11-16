/** Canonical events drive all four lanes. No source-text or lifecycle guessing. */
export const CONTRACT_EVENT_LABELS = {establish:'设置',restore:'复置',abolish:'结束',rename:'改名',reorganize:'改制',merge:'合入',incorporate:'并入',split:'分出',affiliation_start:'隶属开始',affiliation_end:'隶属结束',affiliation_change:'隶属变化',staffing_change:'员额变化',duty_change:'职责变化',duty_transfer:'职责转移',observed:'见存',unclassified:'待归类'};
export const CONTRACT_LANES = [{id:'evolution',title:'机构演变'},{id:'affiliation',title:'隶属关系'},{id:'staff',title:'官吏编制'},{id:'duty',title:'职责变化'}];
/**
 * 将可能为 JSON 字符串或数组的字段安全解析为数组。
 * @param {string|Array|null|undefined} v 原始字段值
 * @returns {Array} 解析后的数组
 */
const array = v => typeof v === 'string' ? JSON.parse(v) : v || [];
/**
 * 解析 `TimelineEvents` 事件记录的时间类型、起止公元年份与依据说明。
 * @param {object} event 事件表记录
 * @returns {object} 标准化事件日期描述
 */
export function eventDate(event) {
  const value=String(event.event_time ?? '');
  if(event.time_type==='exact' && /^-?\d{1,4}$/.test(value))return {start:Number(value),end:Number(value),raw:event.raw_time || value,timeType:'exact',basis:'事件时间字段'};
  const match=value.match(/^(-?\d{1,4})—(-?\d{1,4})$/);
  if(event.time_type==='range' && match && Number(match[1])<Number(match[2]))return {start:Number(match[1]),end:Number(match[2]),raw:event.raw_time || value,timeType:'range',basis:'事件发生时间范围'};
  return {start:null,end:null,raw:event.raw_time || '时间未定',timeType:'unknown',basis:'事件时间未定或字段不匹配'};
}
/** 人工修订（草稿）覆盖过的字段名；没有修订时返回空数组。 */
export function timelineEditedFields(event) {
  let overrides = event?.field_overrides;
  if (typeof overrides === "string") {
    try { overrides = JSON.parse(overrides); } catch { overrides = {}; }
  }
  return overrides && typeof overrides === "object" && !Array.isArray(overrides) ? Object.keys(overrides) : [];
}

/** 事件背后的来源时间点：只有一个时可以直接把机构状态写回它。 */
export function backingTimepointId(sourceRecordIds) {
  const ids = (sourceRecordIds || [])
    .filter((item) => item?.table === "Timepoints" && item.id != null)
    .map((item) => item.id);
  return { id: ids.length === 1 ? ids[0] : null, count: ids.length };
}

/**
 * 存续起止只由机构状态字段决定，事件类型只说明发生了什么：
 * activate（启用）= 开始，deactivate（罢废）= 结束，preserve/ignore 不产生边界。
 * 因此「始置但机构状态=普通记载」不再是开始，「一般记载但机构状态=罢废」也是结束。
 */
export function statusRole(effect) {
  return effect==='activate'?'start':effect==='deactivate'?'end':null;
}
/** 关系事件自身的起止属于关系语义（隶属开始/结束），不写成机构状态。 */
export function relationBoundaryRole(event) {
  if(!event?.relation_type)return null;
  return event.event_type==='affiliation_start'?'start':event.event_type==='affiliation_end'?'end':null;
}
/**
 * 判定事件在存续区间配对中充当起点（`start`）、终点（`end`）还是普通观察记录。
 * @param {object} event 事件记录
 * @returns {string|null} 区间边界角色标识
 */
export function boundaryRole(event) {
  if(event?.relation_type)return relationBoundaryRole(event);
  return statusRole(event?.lifecycle_effect);
}
/** 记录级存续角色：记录携带的机构状态优先，关系记录退回关系自身的起止语义。 */
export function recordBoundaryRole(record) {
  if(!record)return null;
  const status=record.raw?.lifecycle_effect;
  if(status!=null)return statusRole(status) ?? relationBoundaryRole(record.contract);
  return boundaryRole(record.contract);
}
/**
 * 生成用于配对同一关系线或同一实体生命周期起止事件的归属作用域键。
 * @param {object|null} event 事件记录
 * @returns {string} 作用域唯一键
 */
export function eventScope(event) {
  // 由机构状态字段直接生成的标记没有合同事件，scope 取它所属的实体线。
  if(!event) return 'unknown';
  return event.relation_type ? `${event.lane}:${event.relation_type}:${event.source_entity_id}:${event.target_entity_id}` : `${event.lane}:entity:${event.entity_id}`;
}
/**
 * 按作用域扫描有序事件记录并将起止边界配对为可视化存续区间段。
 * @param {Array<object>} records 有序时间线记录列表
 * @returns {Array<object>} 配对生成的存续区间数组
 */
export function pairEventIntervals(records) {
  const scopes=new Map(), intervals=[];
  for(const r of records) {
    if(!recordBoundaryRole(r))continue;
    // 改名继承来的记录算在当前对象的这条线上，起止才对得起来（scopeKey 由模型给出）。
    const key=r.scopeKey || eventScope(r.contract);
    if(!scopes.has(key))scopes.set(key,[]);
    scopes.get(key).push(r);
  }
  for(const rows of scopes.values()) {
    // 未定位的起止不参与配对，不能因此删除同一对象其他明确的存续段。
    const uncertain=rows.filter(r=>(r.contract?.time_type ?? r.date.timeType)!=='exact'||r.date.start==null);
    for(const r of uncertain)r.intervalReason='起止时间未明确，本条暂不参与存续配对';
    const unique=[];
    for(const r of rows.filter(r=>!uncertain.includes(r))){
      // 同一来源时间点的「事件」与「机构状态」记录是同一个起止，合并成一条。
      const same=unique.find(other=>other.date.start===r.date.start && recordBoundaryRole(other)===recordBoundaryRole(r) && other.evidenceKeys.some(key=>key.startsWith('T') && r.evidenceKeys.includes(key)));
      if(same){same.evidenceKeys=[...new Set([...same.evidenceKeys,...r.evidenceKeys])];continue;}
      unique.push({...r,evidenceKeys:[...r.evidenceKeys]});
    }
    const ordered=[...unique].sort((a,b)=>a.date.start-b.date.start
      // 同日一结束一开始（改名交接、复置）按先结束后开始处理，段与段首尾相接。
      || (recordBoundaryRole(a)==='end'?0:1)-(recordBoundaryRole(b)==='end'?0:1)
      || a.id-b.id);
    let opening=null;
    for(let i=0;i<ordered.length;i++) {
      const r=ordered[i], role=recordBoundaryRole(r);
      // 同日同类边界（重复记载、多条子司事件）取最后一条为准；同日「结束→开始」
      // 由排序保证先结束后开始，等于交接点，两段首尾相接。
      if(role==='start') {
        if(opening) opening.intervalReason='后续再次开始，先前存续终点不足；不跨越该边界';
        opening=r;
      } else {
        if(opening && r.date.start>opening.date.start && !uncertain.some(boundary=>boundary.date.start!=null && boundary.date.start<=r.date.start && (boundary.date.end??boundary.date.start)>=opening.date.start))intervals.push({key:`${opening.key}:${r.key}`,start:opening.date.start,end:r.date.start,recordKey:opening.key,endRecordKey:r.key,start_event_id:opening.id,end_event_id:r.id,startKind:'start',endKind:'end',evidenceKeys:[...new Set([...opening.evidenceKeys,...r.evidenceKeys])],basis:'同一对象或关系的独立开始、结束事件配对',review:opening.review==='confirmed'&&r.review==='confirmed'?'confirmed':'pending'});
        opening=null;
      }
    }
  }
  return intervals;
}
/** 待归类清单按时间从小到大排列；年代未定的记录排在最后，同年再按键稳定排序。 */
export function sortRecordsByTime(records) {
  const start=row=>row?.date?.start,end=row=>row?.date?.end;
  return [...(records || [])].sort((a,b)=>{
    const aStart=start(a),bStart=start(b);
    if(aStart==null||bStart==null){ if(aStart==null&&bStart!=null)return 1; if(bStart==null&&aStart!=null)return -1; }
    else if(aStart!==bStart)return aStart-bStart;
    const aEnd=end(a),bEnd=end(b);
    if(aEnd==null||bEnd==null){ if(aEnd==null&&bEnd!=null)return 1; if(bEnd==null&&aEnd!=null)return -1; }
    else if(aEnd!==bEnd)return aEnd-bEnd;
    return String(a?.key ?? '').localeCompare(String(b?.key ?? ''),'zh-CN',{numeric:true});
  });
}
/** 时间点自身的机构状态 → 存续起止标记（不依赖合同是否派生出 E: 状态记录）。 */
function statusMarkerRecord(point, focus, inherited) {
  const start=point.year_start??point.year_end??null;
  const end=point.year_end??start;
  return {
    key:`T${point.id}`, id:point.id, kind:'timepoint', contract:null, statusRecord:true, entityId:focus.id,
    sourceId:point.id, evidenceKeys:[`T${point.id}`],
    raw:{...point,relation_type:null}, lane:'evolution', auxiliary:false, editedFields:[], edited:false,
    scopeKey:`evolution:entity:${focus.id}`,
    reason:'机构状态字段直接生成的存续起止标记（不依赖合同派生记录），点击可校订该时间点',
    date:{start,end,raw:point.time||'',timeType:point.time_type||'unknown',basis:`机构状态字段（时间点 T${point.id}）`},
    review:'pending', rowKey:`entity:${point.entity_id}`, rowLabel:focus.title, hideLabel:true,
    label:CONTRACT_EVENT_LABELS[point.event_type]||'状态', description:point.event||'',
    quota:null, quotaText:'员额未载', personnel:null, personnelText:'', disputed:false,
    ...(inherited?{inheritedFrom:inherited,ownerEntityId:inherited.id}:{}),
  };
}

/**
 * 改名型「前后演变」是同一条制度线的换名（如三司→总计司），后继实体继承前驱的记录。
 * 只沿改名边前进：分拆、合并型的演变是一个对象变成多个，不算延续，交给关系视图和跳转。
 * 改名可以先后多条（A→B→C），也可能绕回复归（A→B→A），按年代顺序走并防环。
 */
export function renameSuccessionChain(events, focusId) {
  const edges=new Map();
  for(const event of events || []) {
    if(event?.active===0 || event?.relation_type!=='前后演变' || event.event_type!=='rename')continue;
    if(event.source_entity_id==null || event.target_entity_id==null)continue;
    const from=String(event.source_entity_id);
    if(!edges.has(from))edges.set(from,[]);
    edges.get(from).push({id:Number(event.target_entity_id),key:`V${event.id}`,year:eventDate(event).start,description:event.description||''});
  }
  const chain=[],visited=new Set([String(focusId)]);
  let current=String(focusId);
  while(true) {
    const next=(edges.get(current)||[])
      .filter(step=>!visited.has(String(step.id)))
      .sort((a,b)=>(a.year??Number.POSITIVE_INFINITY)-(b.year??Number.POSITIVE_INFINITY)||a.key.localeCompare(b.key))[0];
    if(!next)break;
    visited.add(String(next.id));
    chain.push(next);
    current=String(next.id);
  }
  return chain;
}

/**
 * 构建实体、有效时间点与事件关系的快速查找索引。
 * @param {object} data 核心数据集
 * @returns {object} 时间线基础索引
 */
export function timelineIndex(data) {
  const entities = new Map((data.entities || []).map((e) => [String(e.id), e]));
  const points = new Map();
  for (const bucket of [data.preSongTimepoints, data.timepoints]) {
    for (const [entityId, rows] of Object.entries(bucket || {})) {
      for (const p of rows.filter((row) => !['before', 'deleted'].includes(row?._revision_status))) {
        points.set(String(p.id), { ...p, entity_id: Number(entityId) });
      }
    }
  }
  const eventsByEntity = new Map();
  for (const event of data.timelineEvents || []) {
    for (const id of new Set([event.entity_id, event.source_entity_id, event.target_entity_id].filter((v) => v != null))) {
      if (!eventsByEntity.has(String(id))) eventsByEntity.set(String(id), []);
      eventsByEntity.get(String(id)).push(event);
    }
  }
  const relations = data.timelineRelations || [];
  return { entities, points, relations, relationsById: new Map(relations.map((r) => [String(r.id), r])), eventsByEntity };
}

/**
 * 基于 `TimelineEvents` 表为目标实体构建多轨道事件与关系区间时间线模型。
 * @param {object} data 核心数据集
 * @param {number|string} focusId 焦点实体 ID
 * @param {object} [index] 时间线实体与关系索引
 * @returns {object} 结构化事件时间线模型
 */
export function buildEventTimeline(data, focusId, index = timelineIndex(data)) {
  const focus=index.entities.get(String(focusId));
  if(!focus)return {focus:null,records:[],pending:[],auxiliary:[],lanes:CONTRACT_LANES.map(l=>({...l,rows:[],records:[]})),totals:{source:0,mapped:0,pending:0,auxiliary:0,inherited:0}};
  const records=[],seen=new Set();
  const allEvents=data.timelineEvents || [];
  const relations=index.relationsById || new Map(index.relations.map(r=>[String(r.id),r]));
  const collect=(event,memberId,inherited)=>{
    if(!event || event.active===0)return;
    if(![event.entity_id,event.source_entity_id,event.target_entity_id].includes(memberId))return;
    const key=`V${event.id}`;
    if(seen.has(key))return;
    seen.add(key);
    const sources=array(event.source_record_ids), relationRef=sources.find(s=>s.table==='Relationships'),pointRef=sources.find(s=>s.table==='Timepoints');
    const editedFields=timelineEditedFields(event);
    const isRelation=!!event.relation_type;
    const source=index.entities.get(String(event.source_entity_id)),target=index.entities.get(String(event.target_entity_id));
    const counterpart=isRelation?(source?.id===memberId?target:source):index.entities.get(String(event.entity_id));
    const sourceRaw=relationRef?relations.get(String(relationRef.id)):index.points.get(String(pointRef?.id));
    const date=eventDate(event), evidenceKeys=sources.map(s=>`${s.table==='Timepoints'?'T':'R'}${s.id}`);
    const auxiliary=event.relation_type==='统称与实例'||(date.end!=null&&date.end<960);
    const entity=index.entities.get(String(event.entity_id));
    const rowKey=isRelation?`relation:${event.relation_type}:${event.source_entity_id}:${event.target_entity_id}`:`entity:${event.entity_id}`;
    // 机构状态独立于事件类型：优先取状态派生记录本身，其次取来源时间点的 lifecycle_effect。
    const statusEvent=/^E:T\d+:(activate|deactivate)$/.test(String(event.source_key||''));
    const pointStatus=['activate','preserve','deactivate','ignore'].includes(sourceRaw?.lifecycle_effect)?sourceRaw.lifecycle_effect:null;
    // 机构状态以来源时间点的当前值为准：草稿里改了状态时，早先派生的状态记录
    //（event_type=abolish/establish）不能再用旧值把端点压回去。
    const status=isRelation
      ? (relationBoundaryRole(event)==='start'?'activate':relationBoundaryRole(event)==='end'?'deactivate':'preserve')
      : pointStatus ?? (statusEvent
        ? (event.event_type==='abolish'?'deactivate':'activate')
        : 'preserve');
    records.push({key:`V${event.id}`,id:event.id,kind:isRelation?'relation':'timepoint',contract:event,statusRecord:statusEvent,entityId:focus.id,
      counterpartId:counterpart?.id,source,target,sourcePoint:index.points.get(String(sourceRaw?.subject_id)),targetPoint:index.points.get(String(sourceRaw?.object_id)),
      sourceId:relationRef?.id || pointRef?.id,evidenceKeys,raw:{...sourceRaw,event_type:event.event_type,lifecycle_effect:status,relation_type:event.relation_type},
      lane:auxiliary?null:event.lane,auxiliary,editedFields,edited:editedFields.length>0,reason:Object.keys(typeof event.field_overrides==='string'?JSON.parse(event.field_overrides || '{}'):event.field_overrides || {}).length ? `使用人工修订后的事件字段；当前类型：${CONTRACT_EVENT_LABELS[event.event_type] || '待归类'}` : event.mapping_reason || '使用已保存事件字段',date,review:event.review_status,rowKey,rowLabel:counterpart?.title || entity?.title || '对象未载',
      label:CONTRACT_EVENT_LABELS[event.event_type] || '待归类',description:event.description || '',
      quota:event.staff_quota,quotaText:event.staff_quota==null?'员额未载':`${event.staff_quota}人`,
      personnel:event.staff_type==='unknown'?null:event.staff_type,personnelText:{assignment:'差遣官',functional:'职事官',rank:'阶官',clerk:'吏',unknown:'性质未明'}[event.staff_type] || '',
      disputed:evidenceKeys.some(key=>(data.citations?.[key]||[]).some(c=>!!c.conflict_flag)),
      // 继承来的演变记录属于当前对象这条线，起止要跨改名点配对；其余泳道仍按真实对象归属。
      ...(inherited&&!isRelation&&event.lane==='evolution'?{scopeKey:`evolution:entity:${focus.id}`}:{}),
      ...(inherited?{inheritedFrom:inherited,ownerEntityId:inherited.id}:{}),
    });
  };
  for(const event of index.eventsByEntity?.get(String(focusId)) || allEvents)collect(event,focus.id,null);
  const chain=renameSuccessionChain(allEvents,focusId);
  for(const step of chain) {
    const owner=index.entities.get(String(step.id));
    if(!owner)continue;
    for(const event of index.eventsByEntity?.get(String(step.id)) || allEvents) {
      // 换名本身那几条记录不重复继承：它就是把这条件线接过来的那一步，前驱线上已由演变关系事件显示。
      if(event.event_type==='rename' && (step.year==null || eventDate(event).start==null || eventDate(event).start<=step.year))continue;
      collect(event,owner.id,{id:owner.id,title:owner.title,key:step.key,year:step.year,description:step.description});
    }
  }
  // 机构状态=启用/罢废的时间点必须在演变主线上有端点（实心圆点/实心竖线）。
  // 合同已派生状态记录的跳过；其余用时间点自身的状态补标记，改完状态立刻能看到。
  const statusOwners=[{id:focus.id,inherited:null},...chain.map(step=>({id:step.id,inherited:{
    id:step.id,title:index.entities.get(String(step.id))?.title||`#${step.id}`,key:step.key,year:step.year,description:step.description}}))];
  for(const owner of statusOwners){
    for(const point of index.points.values()){
      if(Number(point.entity_id)!==Number(owner.id))continue;
      if(point.lifecycle_effect!=='activate'&&point.lifecycle_effect!=='deactivate')continue;
      const key=`T${point.id}`;
      if(records.some(row=>row.evidenceKeys.includes(key)&&(row.statusRecord||/^E:T\d+:/.test(String(row.contract?.source_key||'')))))continue;
      if(records.some(row=>row.key===key))continue;
      // 状态标记负责绘图，编辑仍进入该时间点对应的新版事件表单。
      const editContract=allEvents.find(event=>event.active!==0&&event.source_key===key&&!event.relation_type);
      const marker=statusMarkerRecord(point,focus,owner.inherited);
      // 状态与事件分开编码，但必须使用同一份当前事件时间（包含人工修订）。
      // 不能用旧原文解析值覆盖新版 exact/range/unknown 判断。
      const date=editContract?eventDate(editContract):marker.date;
      records.push({...marker,date,editContract:editContract||null});
    }
  }
  const pending=sortRecordsByTime(records.filter(r=>!r.lane&&!r.auxiliary)),auxiliary=records.filter(r=>r.auxiliary);
  const lanes=CONTRACT_LANES.map(l=>{
    const assigned=records.filter(r=>r.lane===l.id),rows=new Map();
    for(const r of assigned){const key=l.id==='evolution'?`entity:${focus.id}`:r.rowKey;if(!rows.has(key))rows.set(key,{key,label:l.id==='evolution'?focus.title:r.rowLabel,entityId:r.counterpartId||focus.id,records:[]});rows.get(key).records.push(r);}
    return {...l,records:assigned,rows:[...rows.values()].map(row=>({...row,intervals:pairEventIntervals(row.records)}))};
  });
  return {focus,records,pending,auxiliary,lanes,totals:{source:records.length,mapped:records.filter(r=>r.lane).length,pending:pending.length,auxiliary:auxiliary.length,inherited:records.filter(r=>r.inheritedFrom).length}};
}

export const CONTRACT_VALUE_LABELS={
 event_type:CONTRACT_EVENT_LABELS,
 lane:Object.fromEntries(CONTRACT_LANES.map(l=>[l.id,l.title])),
 time_type:{exact:'明确年份',range:'时间段',unknown:'未定'},
 staff_type:{assignment:'差遣官',functional:'职事官',rank:'阶官',clerk:'吏',unknown:'性质未明'},
 review_status:{pending:'待核',confirmed:'已核'},
};
/**
 * 将事件契约字段的内部枚举值格式化为中文界面标签。
 * @param {string} field 字段名
 * @param {any} value 原始字段值
 * @returns {string} 可读中文值
 */
export function timelineFieldValue(field,value){
 if(value==null||value==='')return '未载';
 if(typeof value==='object')return value.title ? `${value.title}（${value.id}）`:JSON.stringify(value);
 return CONTRACT_VALUE_LABELS[field]?.[value] || String(value);
}
/**
 * 将核验说明文本中的英文契约枚举词替换为中文官制术语。
 * @param {string} text 原始核验文本
 * @returns {string} 本地化后的中文说明
 */
export function timelineReviewText(text){
 return String(text||'').replace(/\b(assignment|functional|rank|clerk|unknown|observed|affiliation_start|affiliation_end)\b/g,word=>({unknown:'未知',...CONTRACT_EVENT_LABELS,...CONTRACT_VALUE_LABELS.staff_type})[word]||word);
}

// Normalize common keyboard separators at the form boundary; storage uses one canonical form.
/**
 * 规范化用户输入的事件纪年字符串（兼容宋前负数年与多种连字符范围写法）。
 * @param {string|number|null} value 用户输入的年份文本
 * @param {string} type 时间类型（`exact` / `range` / `unknown` 等）
 * @returns {string|null} 规范化后的事件时间字符串
 */
export function normalizeEventTimeInput(value,type){
 if(type==='unknown')return null;
 const text=String(value??'').trim();
 if(type!=='range')return text;
 // 宋前年份可为负数（库内 time_type='range' 允许 -?\d{1,4}），起止两端都要接受前导负号，
 // 否则用普通连字符输入的宋前时间段会被后端以“时间段须为起年—止年”拒绝。
 const match=text.match(/^(-?\d{1,4})\s*(?:[-—–~～至到])\s*(-?\d{1,4})$/);
 return match?`${match[1]}—${match[2]}`:text;
}
