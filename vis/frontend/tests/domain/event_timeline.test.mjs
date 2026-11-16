import test from 'node:test';
import assert from 'node:assert/strict';
import {eventDate,pairEventIntervals,buildEventTimeline,timelineIndex,recordBoundaryRole,timelineFieldValue,renameSuccessionChain} from '../../src/domain/event_timeline.js';
import {applyRevisionPreview} from '../../src/domain/revision_patch.js';
const event=(id,type,time,extra={})=>({id,entity_id:1,source_entity_id:1,target_entity_id:2,relation_type:'上下级机构',lane:'affiliation',event_type:type,time_type:'exact',event_time:time,source_record_ids:[],event_evidence_ids:[],review_status:'pending',...extra});
const record=e=>({id:e.id,key:`V${e.id}`,contract:e,date:eventDate(e),evidenceKeys:[],review:e.review_status,raw:{lifecycle_effect:e.lifecycle_effect}});
const pair=events=>pairEventIntervals(events.map(record));
test('event time types cannot turn unknown or ranges into exact starts',()=>{
 assert.equal(eventDate({time_type:'unknown',event_time:1000}).start,null);
 assert.deepEqual([eventDate({time_type:'range',event_time:'1000—1005'}).start,eventDate({time_type:'range',event_time:'1000—1005'}).end],[1000,1005]);
 assert.equal(eventDate({time_type:'range',event_time:'1005—1000'}).start,null);
});
test('independent relationship endpoints pair and retain event IDs',()=>{
 const [s]=pair([event(1,'affiliation_start',1000),event(2,'observed',1020),event(3,'affiliation_end',1050)]);
 assert.deepEqual([s.start,s.end,s.start_event_id,s.end_event_id],[1000,1050,1,3]);
});
test('no pairing across parents, relation types, uncertain or conflicting boundaries',()=>{
 const opening=event(1,'affiliation_start',1000);
 for(const end of [event(2,'affiliation_end',1050,{source_entity_id:3}),event(2,'affiliation_end',1050,{relation_type:'编制隶属'}),event(2,'affiliation_end',null,{time_type:'unknown'}),event(2,'affiliation_end','1040—1050',{time_type:'range'}),event(2,'affiliation_end',1000)]) assert.equal(pair([opening,end]).length,0);
 assert.deepEqual(pair([opening,event(2,'affiliation_start',1010),event(3,'affiliation_end',1050)]).map(s=>[s.start,s.end]),[[1010,1050]]);
 assert.equal(pair([event(1,'observed',1000),event(3,'affiliation_end',1050)]).length,0);
 assert.equal(pair([event(1,'affiliation_change',1000),event(3,'affiliation_end',1050)]).length,0);
});
test('存续起止只由机构状态决定，事件类型不再自行起止',()=>{
 const own=(id,type,y,effect)=>event(id,type,y,{relation_type:null,source_entity_id:null,target_entity_id:null,lane:'evolution',lifecycle_effect:effect});
 // 恢复另起一段
 assert.deepEqual(pair([own(1,'establish',1000,'activate'),own(2,'rename',1010,'preserve'),own(3,'abolish',1020,'deactivate'),own(4,'restore',1030,'activate'),own(5,'abolish',1050,'deactivate')]).map(s=>[s.start,s.end]),[[1000,1020],[1030,1050]]);
 // 始置但机构状态=普通记载：不是开始
 assert.deepEqual(pair([own(6,'establish',1000,'preserve')]),[]);
 // 一般记载但机构状态=罢废：照样是结束
 assert.deepEqual(pair([own(7,'record',1000,'activate'),own(8,'record',1020,'deactivate')]).map(s=>[s.start,s.end]),[[1000,1020]]);
 // 改名+延续不截断；改名+罢废＝旧名对象结束（主体在后继对象名下继续）
 assert.deepEqual(pair([own(9,'record',990,'activate'),own(10,'rename',1000,'preserve'),own(11,'record',1010,'deactivate')]).map(s=>[s.start,s.end]),[[990,1010]]);
 assert.deepEqual(pair([own(12,'record',990,'activate'),own(13,'rename',1000,'deactivate')]).map(s=>[s.start,s.end]),[[990,1000]]);
});
test('同一来源时间点的事件与机构状态记录只算一个起止',()=>{
 // 契约会给「分拆+罢废」这类时间点额外派生 E:T1:deactivate 状态记录，两者同源同角色。
 const data={entities:[{id:1,title:'甲司',type:'机构'}],timepoints:{1:[{id:1,entity_id:1,time:'1000年',event:'罢甲司',event_type:'split',lifecycle_effect:'deactivate'},{id:2,entity_id:1,time:'990年',event:'置甲司',event_type:'establish',lifecycle_effect:'activate'}]},timelineEvents:[
  {id:1,entity_id:1,source_entity_id:null,target_entity_id:null,relation_type:null,lane:'evolution',event_type:'establish',time_type:'exact',event_time:'990',source_key:'T2',source_record_ids:[{table:'Timepoints',id:2}],event_evidence_ids:[],review_status:'pending'},
  {id:2,entity_id:1,source_entity_id:null,target_entity_id:null,relation_type:null,lane:'evolution',event_type:'split',time_type:'exact',event_time:'1000',source_key:'T1',source_record_ids:[{table:'Timepoints',id:1}],event_evidence_ids:[],review_status:'pending'},
  {id:3,entity_id:1,source_entity_id:null,target_entity_id:null,relation_type:null,lane:'evolution',event_type:'abolish',time_type:'exact',event_time:'1000',source_key:'E:T1:deactivate',source_record_ids:[{table:'Timepoints',id:1}],event_evidence_ids:[],review_status:'pending'},
 ]};
 const model=buildEventTimeline(data,1,timelineIndex(data));
 assert.equal(model.lanes[0].rows[0].intervals.length,1);
 assert.deepEqual([model.lanes[0].rows[0].intervals[0].start,model.lanes[0].rows[0].intervals[0].end],[990,1000]);
 assert.equal(model.records.find(r=>r.key==='V2').raw.lifecycle_effect,'deactivate');
 assert.equal(model.records.find(r=>r.key==='V3').raw.lifecycle_effect,'deactivate');
});
test('草稿修改来源时间点状态后，旧派生状态记录立即改用新端点图标',()=>{
 const point={id:1,entity_id:1,time:'1000年',raw_time:'1000年',time_type:'exact',year_start:1000,year_end:1000,event:'原为结束',event_type:'record',lifecycle_effect:'activate'};
 const data={entities:[{id:1,title:'甲司',type:'机构'}],timepoints:{1:[point]},timelineEvents:[
  {id:9,entity_id:1,source_entity_id:null,target_entity_id:null,relation_type:null,lane:'evolution',event_type:'abolish',time_type:'exact',event_time:'1000',source_key:'E:T1:deactivate',source_record_ids:[{table:'Timepoints',id:1}],event_evidence_ids:[],review_status:'pending'},
 ]};
 const model=buildEventTimeline(data,1,timelineIndex(data));
 const status=model.records.find(row=>row.key==='V9');
 assert.equal(status.statusRecord,true);
 assert.equal(status.raw.lifecycle_effect,'activate');
 assert.equal(recordBoundaryRole(status),'start');
});

const data={entities:[{id:1,title:'甲',type:'机构'},{id:2,title:'乙',type:'机构'},{id:3,title:'丙',type:'官职'}],timelineEvents:[event(1,'affiliation_start',1000),event(2,'affiliation_end',1050),event(3,'unclassified',null,{lane:null,time_type:'unknown'})]};
test('canonical fields are authoritative over source metadata, with editable targets',()=>{
 const model=buildEventTimeline(data,1);
 assert.equal(model.pending.length,1);assert.equal(model.lanes[1].rows[0].intervals.length,1);
 assert.equal(recordBoundaryRole(model.records[0]),'start');assert.equal(recordBoundaryRole(model.records[1]),'end');
 assert.equal(timelineFieldValue('staff_type','assignment'),'差遣官');
 assert.equal(timelineFieldValue('event_type','observed'),'见存');
 assert.equal(buildEventTimeline(data,2,timelineIndex(data)).lanes[1].rows[0].intervals.length,1);
});
test('revision preview changes lane, date, glyph and intervals immediately',()=>{
 const updated=applyRevisionPreview(data,{patch:{timeline_events:{upsert:[{...data.timelineEvents[1],event_time:1060}],delete:[]}}});
 assert.equal(buildEventTimeline(updated,1).lanes[1].rows[0].intervals[0].end,1060);
 const changed=applyRevisionPreview(data,{patch:{timeline_events:{upsert:[{...data.timelineEvents[1],event_type:'observed',lane:'staff',staff_quota:2,staff_type:'clerk'}],delete:[]}}});
 const model=buildEventTimeline(changed,1);
 assert.equal(model.lanes[1].rows[0].intervals.length,0);
 assert.equal(model.lanes[2].records[0].personnel,'clerk');assert.equal(model.lanes[2].records[0].quota,2);
});
test('duplicate relationship openings with shared timepoint evidence pair once',()=>{
 const a=record(event(1,'affiliation_start',1051)),b=record(event(2,'affiliation_start',1051)),end=record(event(3,'affiliation_end',1058));
 a.evidenceKeys=['R1','T10'];b.evidenceKeys=['R2','T10'];
 const result=pairEventIntervals([a,b,end]);
 assert.equal(result.length,1);assert.deepEqual(result[0].evidenceKeys,['R1','T10','R2']);
});

test('range form accepts common keyboard separators without accepting reversed bounds',async()=>{
 const {normalizeEventTimeInput}=await import('../../src/domain/event_timeline.js');
 for(const input of ['1068-1077','1068 – 1077','1068～1077','1068至1077','1068—1077'])assert.equal(normalizeEventTimeInput(input,'range'),'1068—1077');
 // 宋前年份为负数，起止两端的前导负号不能被当成普通连字符吃掉。
 for(const input of ['-100--50','-100~-50','-100～-50','-100至-50','-100—-50'])assert.equal(normalizeEventTimeInput(input,'range'),'-100—-50');
 assert.equal(normalizeEventTimeInput('1077-1068','range'),'1077—1068'); // backend still rejects reversed years
 assert.equal(normalizeEventTimeInput('1068','exact'),'1068');
 assert.equal(normalizeEventTimeInput('1068','unknown'),null);
});

test('manual event corrections do not retain a contradictory auto-mapping explanation',()=>{
 const data={entities:[{id:1,title:'太常寺',type:'机构'},{id:2,title:'教坊',type:'机构'}],timelineEvents:[event(1,'affiliation_start',1082,{field_overrides:{event_type:'affiliation_start'},mapping_reason:'隶属变化未明确开始或结束，不自动配对'})]};
 const r=buildEventTimeline(data,1,timelineIndex(data)).records[0];
 assert.match(r.reason,/人工修订/);
 assert.match(r.reason,/隶属开始/);
 assert.doesNotMatch(r.reason,/不自动配对/);
});

test('待归类清单按时间从小到大，年代未定的排在最后',()=>{
 const own=(id,y,extra={})=>event(id,'unclassified',y,{lane:null,relation_type:null,source_entity_id:null,target_entity_id:null,...extra});
 const data={entities:[{id:1,title:'甲',type:'机构'}],timelineEvents:[own(1,1050),own(2,null,{time_type:'unknown'}),own(3,1000),own(4,1050)]};
 const model=buildEventTimeline(data,1);
 assert.deepEqual(model.pending.map(r=>r.id),[3,1,4,2]);
});

test('人工修订过的字段在记录上标为 edited',()=>{
 const own=(id,extra={})=>event(id,'observed',1000,{lane:'affiliation',...extra});
 const data={entities:[{id:1,title:'甲',type:'机构'},{id:2,title:'乙',type:'机构'}],timelineEvents:[
  own(1,{field_overrides:{lane:'staff',staff_quota:2}}),
  own(2,{field_overrides:'{"event_type":"abolish"}'}),
  own(3),
 ]};
 const model=buildEventTimeline(data,1,timelineIndex(data));
 assert.deepEqual(model.records[0].editedFields,['lane','staff_quota']);
 assert.equal(model.records[0].edited,true);
 assert.deepEqual(model.records[1].editedFields,['event_type']);
 assert.equal(model.records[2].edited,false);
});

test('事件背后的来源时间点：唯一时才允许写回存废影响',async()=>{
 const {backingTimepointId}=await import('../../src/domain/event_timeline.js');
 assert.deepEqual(backingTimepointId([{table:'Timepoints',id:796}]),{id:796,count:1});
 assert.deepEqual(backingTimepointId([{table:'Timepoints',id:796},{table:'Relationships',id:12374}]),{id:796,count:1});
 assert.deepEqual(backingTimepointId([{table:'Timepoints',id:1},{table:'Timepoints',id:2}]),{id:null,count:2});
 assert.deepEqual(backingTimepointId([{table:'Relationships',id:619}]),{id:null,count:0});
 assert.deepEqual(backingTimepointId(null),{id:null,count:0});
});

// 改名型「前后演变」是同一条制度线的换名：后继对象的记录并入本条线，标出来源。
const renameEvent=(id,from,to,year)=>({id,entity_id:from,source_entity_id:from,target_entity_id:to,relation_type:'前后演变',lane:'evolution',event_type:'rename',time_type:'exact',event_time:String(year),description:`${from}改名为${to}`,source_record_ids:[],event_evidence_ids:[],review_status:'pending'});
const ownEvent=(id,entity,type,year,extra={})=>({id,entity_id:entity,source_entity_id:null,target_entity_id:null,relation_type:null,lane:'evolution',event_type:type,time_type:'exact',event_time:String(year),description:`${type}事件`,source_record_ids:[],event_evidence_ids:[],review_status:'pending',...extra});
test('改名后继对象的记录并入本条线，换名本身不重复继承',()=>{
 const data={entities:[{id:1,title:'三司',type:'机构'},{id:2,title:'总计司',type:'机构'}],timelineEvents:[
  ownEvent(11,1,'merge',990),
  renameEvent(10,1,2,993),
  ownEvent(12,2,'rename',993),
  ownEvent(13,2,'split',994),
  ownEvent(14,2,'observed',995,{relation_type:'上下级机构',lane:'affiliation',source_entity_id:2,target_entity_id:null}),
 ]};
 const model=buildEventTimeline(data,1,timelineIndex(data));
 assert.deepEqual(model.records.map(r=>r.key).sort(),['V10','V11','V13','V14']);
 const end=model.records.find(r=>r.key==='V13');
 assert.deepEqual([end.inheritedFrom.title,end.inheritedFrom.key,end.inheritedFrom.year,end.ownerEntityId],['总计司','V10',993,2]);
 assert.equal(model.totals.inherited,2);
 assert.equal(model.lanes[0].records.length,3);
 assert.equal(model.lanes[1].rows[0].label,'总计司');
 assert.equal(model.records.some(r=>r.key==='V12'),false);
});
test('分拆型前后演变不算同一条线，不继承其后继记录',()=>{
 const data={entities:[{id:1,title:'三司',type:'机构'},{id:2,title:'总计司',type:'机构'},{id:3,title:'盐铁',type:'机构'}],timelineEvents:[
  renameEvent(10,1,2,993),
  ownEvent(13,2,'split',994),
  {id:20,entity_id:2,source_entity_id:2,target_entity_id:3,relation_type:'前后演变',lane:'evolution',event_type:'split',time_type:'exact',event_time:'994',description:'分为三部',source_record_ids:[],event_evidence_ids:[],review_status:'pending'},
  ownEvent(21,3,'establish',994),
 ]};
 assert.deepEqual(renameSuccessionChain(data.timelineEvents,1).map(step=>step.id),[2]);
 assert.deepEqual(renameSuccessionChain(data.timelineEvents,2),[]);
 assert.equal(buildEventTimeline(data,1,timelineIndex(data)).records.some(r=>r.key==='V21'),false);
});
test('改名链防环：A→B→A 只走一遍',()=>{
 const events=[renameEvent(1,1,2,993),renameEvent(2,2,1,1003)];
 assert.deepEqual(renameSuccessionChain(events,1).map(step=>step.id),[2]);
 assert.deepEqual(renameSuccessionChain(events,2).map(step=>step.id),[1]);
});

 test('未定起止不清空其他明确存续段，有界不确定起止仍阻断跨越',()=>{
 const start=event(20,'affiliation_start',1003),end=event(21,'affiliation_end',1082);
 assert.deepEqual(pair([event(19,'affiliation_start',null,{time_type:'unknown'}),start,end]).map(s=>[s.start,s.end]),[[1003,1082]]);
 assert.equal(pair([start,event(22,'affiliation_end','1040—1050',{time_type:'range'}),end]).length,0);
 });

test('状态端点跟随修订后的事件时间，不沿用宋初旧解析',()=>{
 const data={entities:[{id:1,title:'机构',type:'机构'}],timepoints:{1:[
 {id:1,entity_id:1,time:'宋初',year_start:960,year_end:960,time_type:'bounded',lifecycle_effect:'activate'},
 {id:2,entity_id:1,time:'983',year_start:983,year_end:983,time_type:'exact',lifecycle_effect:'deactivate'}]},timelineRelations:[],timelineEvents:[
 {...ownEvent(1,1,'observed',960),source_key:'T1',source_record_ids:[{table:'Timepoints',id:1}]},
 {...ownEvent(2,1,'abolish',983),source_key:'T2',source_record_ids:[{table:'Timepoints',id:2}]}]};
 let m=buildEventTimeline(data,1);
 assert.equal(m.records.find(r=>r.key==='T1').date.timeType,'exact');
 assert.deepEqual(m.lanes[0].rows[0].intervals.map(s=>[s.start,s.end]),[[960,983]]);
 data.timelineEvents[0].time_type='unknown';data.timelineEvents[0].event_time=null;
 m=buildEventTimeline(data,1);
 assert.equal(m.records.find(r=>r.key==='T1').date.start,null);
 assert.equal(m.lanes[0].rows[0].intervals.length,0);
});
