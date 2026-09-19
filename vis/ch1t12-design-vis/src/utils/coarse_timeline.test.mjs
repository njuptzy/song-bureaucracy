import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCoarseTimeline, classifyPoint, classifyRelation, findRecordByQuery, findTimelineEventByQuery, relationDate, personnelKind, personnelDisplay, quotaNumber, searchRecords, selectionForRecord } from './coarse_timeline.js';
const org = { id: 1, title: '机构甲', type: '机构' };
const officer = { id: 2, title: '官职乙', type: '官职' };
test('record 不用设置改名隶属等文字猜测，所有候选保留待核', () => {
  assert.equal(classifyPoint({event_type:'record',event:'设置官职，罢废机构，归属户部'},org).lane,null);
  assert.equal(classifyPoint({event_type:'restore'},org).lane,'evolution');
  assert.equal(classifyPoint({event_type:'restore'},officer).lane,'staff');
  assert.equal(classifyPoint({event_type:'duty_transfer'},org).lane,'duty');
});
test('关系按类型及两端对象分泳道；统称不是事件', () => {
  assert.equal(classifyRelation({relation_type:'上下级机构'},org,org).lane,'affiliation');
  assert.equal(classifyRelation({relation_type:'编制隶属'},org,officer).lane,'staff');
  assert.equal(classifyRelation({relation_type:'前后演变'},org,officer).lane,null);
  assert.equal(classifyRelation({relation_type:'统称与实例'},org,org).auxiliary,true);
});
test('两端不同年份不能拼成长隶属段；未知不强行定年', () => {
  const a={year_start:1000,year_end:1000},b={year_start:1050,year_end:1050};
  assert.equal(relationDate(a,b).start,null);
  assert.equal(relationDate(a,a).start,1000);
  assert.equal(relationDate({},{}).start,null);
  assert.match(relationDate(a,{}).basis,/待核/);
});
test('员额缺失不等于零；官不能自动等同差遣；兼官没有官职种类图标', () => {
  assert.equal(quotaNumber(null),null); assert.equal(quotaNumber('各一人'),null);
  assert.equal(quotaNumber(0),0); assert.equal(quotaNumber('3'),3);
  assert.equal(personnelKind('官',''),null); assert.equal(personnelKind('兼官',''),null);
  assert.equal(personnelKind('吏',''), 'clerk'); assert.equal(personnelKind('官','职事官'),'functional');
});
test('逐条关系保留原ID，不从聚合边造数据；所有原记录有去处', () => {
  const data={entities:[org,officer],timepoints:{1:[{id:10,event_type:'record'},{id:11,event_type:'establish'}],2:[{id:20,event_type:'record'}]},
    timelineRelations:[{id:30,subject_id:10,object_id:20,relation_type:'编制隶属',staff_quota:2},{id:31,subject_id:11,object_id:20,relation_type:'编制隶属',staff_quota:3}]};
  const m=buildCoarseTimeline(data,1);
  assert.deepEqual(m.totals,{source:4,mapped:3,pending:1,auxiliary:0});
  assert.equal(m.records.every(r=>r.review==='pending'),true);
  assert.deepEqual(m.lanes[2].rows[0].records.map(r=>r.id),[30,31]);
  const selection=selectionForRecord(m.records.find(r=>r.id===30));
  assert.equal(selection.item.editableTarget.values.staff_quota,2);
  assert.equal(selection.item.editableTarget.editorType,'staff_relation');
});

test('宋前 record 保留待归类；草稿旧位置虚影不计入真实记录', () => {
  const m=buildCoarseTimeline({entities:[org],preSongTimepoints:{1:[{id:9,time_type:'pre_song',event_type:'record'}]},timepoints:{1:[{id:10,event_type:'establish'},{id:'before:10',event_type:'establish',_revision_status:'before'},{id:'deleted:11',_revision_status:'deleted'}]}},1);
  assert.equal(m.totals.source,2);assert.deepEqual(m.pending.map(r=>r.id),[9]);
});

test('缺失官职性质时只绑定本词条明确的定义，并保留原文依据', () => {
  const data={dictionary:{官职乙:{summary:'职事官名。',page:'126'}}};
  const result=personnelDisplay(data,officer,'官','');
  assert.equal(result.personnel,'functional');
  assert.equal(result.personnelEvidence.quotation,'职事官名。');
  assert.equal(result.personnelEvidence.page,'126');
  assert.equal(result.personnelEvidence.review,'pending');
  assert.equal(personnelDisplay({dictionaryDefinitions:data.dictionary},officer,'官','').personnel,'functional');
  assert.equal(personnelDisplay(data,officer,'吏','').personnel,'clerk');
  assert.equal(personnelDisplay(data,{...officer,type:'机构'},'官','').personnel,null);
  assert.equal(personnelDisplay(data,{...officer,title:'官职丙'},'官','').personnel,null);
  for(const summary of ['兼官名。','原隶某差遣官名下。','官名。后改为差遣官。']) {
    data.dictionary.官职乙.summary=summary;
    assert.equal(personnelDisplay(data,officer,'官','').personnel,null);
  }
});
test('关系图标使用官职端定义，切换焦点不丢失图标或改变分类', () => {
  const data={entities:[org,officer],dictionary:{官职乙:{summary:'差遣官名。',page:'127'}},
    timepoints:{1:[{id:10,event_type:'record'}],2:[{id:20,event_type:'record'}]},
    timelineRelations:[{id:30,subject_id:10,object_id:20,relation_type:'编制隶属',staff_type:'官',staff_quota:1}]};
  for(const focus of [1,2]) {
    const model=buildCoarseTimeline(data,focus);
    const relation=model.records.find(r=>r.key==='R30');
    assert.equal(relation.personnel,'assignment');
    assert.equal(relation.lane,'staff');
    assert.equal(relation.raw.staff_type,'官');
    assert.equal(model.pending[0].raw.event_type,'record');
  }
});

test('待归类清单按时间从小到大，未定年排在最后', () => {
  const data = { entities: [org], timepoints: { 1: [
    { id: 11, event_type: 'record', year_start: 1050, year_end: 1050, time_type: 'exact' },
    { id: 12, event_type: 'record', time_type: 'unknown' },
    { id: 13, event_type: 'record', year_start: 1000, year_end: 1000, time_type: 'exact' },
  ] } };
  const model = buildCoarseTimeline(data, 1);
  assert.deepEqual(model.pending.map(r => r.id), [13, 11, 12]);
});

test('记录检索覆盖事件文字、关系类型、时间与编号', () => {
  const records = [
    { key: 'T6548', id: 6548, kind: 'timepoint', lane: null, description: '领布库', label: '待归类', reason: '类型不足', rowLabel: '三司', date: { raw: '北宋建隆元年', start: 960, end: 960 }, raw: { event_type: 'record' } },
    { key: 'R5583', id: 5583, kind: 'relation', lane: 'affiliation', description: '三司 → 布库 · 上下级机构', label: '隶属', reason: 'relation_type=上下级机构', rowLabel: '布库', date: { raw: '北宋建隆元年', start: 960, end: 960 }, raw: { relation_type: '上下级机构' } },
  ];
  assert.deepEqual(searchRecords(records, '布库').map(r => r.key), ['T6548', 'R5583']);
  assert.deepEqual(searchRecords(records, '上下级').map(r => r.key), ['R5583']);
  assert.deepEqual(searchRecords(records, '960').map(r => r.key), ['T6548', 'R5583']);
  assert.deepEqual(searchRecords(records, '6548').map(r => r.key), ['T6548']);
  assert.deepEqual(searchRecords(records, '   '), []);
});
test('搜索可同时命中当前对象的待归类记录与泳道关系记录', () => {
  const data = { entities: [org, officer], timepoints: {
    1: [{ id: 10, event_type: 'record', event: '领布库', year_start: 960, year_end: 960, time_type: 'exact' }],
    2: [{ id: 20, event_type: 'record', year_start: 960, year_end: 960, time_type: 'exact' }],
  }, timelineRelations: [{ id: 30, subject_id: 10, object_id: 20, relation_type: '编制隶属', staff_quota: 2 }] };
  const model = buildCoarseTimeline(data, 1);
  assert.deepEqual(searchRecords(model.records, '领布库').map(r => r.key), ['T10']);
  assert.deepEqual(searchRecords(model.records, '编制隶属').map(r => r.key), ['R30']);
  assert.deepEqual(searchRecords(model.records, '没有这个词').map(r => r.key), []);
});

test('按编号或关键词定位记录', () => {
  const records = [
    { key: 'V787', description: '由总计司再分置', label: '分出', rowLabel: '盐铁' },
    { key: 'V797', description: '由三司改名', label: '改名', rowLabel: '总计司' },
    { key: 'R628', description: '三司 → 总计司 · 前后演变', label: '演变', rowLabel: '总计司' },
  ];
  assert.equal(findRecordByQuery(records, 'v797').key, 'V797');
  assert.equal(findRecordByQuery(records, ' V797 ').key, 'V797');
  assert.equal(findRecordByQuery(records, 'T806'), null);
  assert.equal(findRecordByQuery(records, 'R628').key, 'R628');
  assert.equal(findRecordByQuery(records, '改名').key, 'V797');
  assert.equal(findRecordByQuery(records, '由三司改名').key, 'V797');
  assert.equal(findRecordByQuery(records, '总计司').key, 'V787');
  assert.equal(findRecordByQuery(records, '不存在'), null);
  assert.equal(findRecordByQuery(records, '  '), null);
});

test('跨对象按编号/来源键/关键词定位契约事件', () => {
  const events = [
    { id: 797, entity_id: 410, source_key: 'T806', description: '由三司改名', source_record_ids: [{ table: 'Timepoints', id: 806 }] },
    { id: 629, entity_id: 410, source_key: 'R629', description: '总计司 → 盐铁 · 前后演变', source_record_ids: [{ table: 'Relationships', id: 629 }] },
  ];
  assert.deepEqual(findTimelineEventByQuery(events, 'v797'), { entityId: 410, key: 'V797', event: events[0] });
  assert.equal(findTimelineEventByQuery(events, 'T806').key, 'V797');
  assert.equal(findTimelineEventByQuery(events, 'R629').key, 'V629');
  assert.equal(findTimelineEventByQuery(events, '由三司改名').key, 'V797');
  assert.equal(findTimelineEventByQuery(events, '不存在'), null);
  assert.equal(findTimelineEventByQuery(events, '  '), null);
});

// 用来源记录编号（T791 / R628）也要能定位到画布上的记录，否则“前往 T…”按钮点了没反应。
test('按来源时间点编号定位记录',()=>{
  const own={key:'V782',description:'改为总计司',label:'待归类',contract:{source_key:'T791'},evidenceKeys:['T791']};
  const relation={key:'V16397',description:'十月，三司改为总计度司。',label:'改名',contract:{source_key:'R628'},evidenceKeys:['R628','T791','T806']};
  const records=[relation,own];
  assert.equal(findRecordByQuery(records,'T791').key,'V782','优先命中 source_key 完全一致的事件');
  assert.equal(findRecordByQuery(records,'R628').key,'V16397');
  assert.equal(findRecordByQuery(records,'t806').key,'V16397','来源里含该编号也能命中');
  assert.equal(findRecordByQuery(records,'不存在'),null);
});
