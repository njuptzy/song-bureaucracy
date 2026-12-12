import test, { test as test_3 } from "node:test";
import assert from "node:assert/strict";
import { eventDate, pairEventIntervals, buildEventTimeline, timelineIndex, recordBoundaryRole, timelineFieldValue, renameSuccessionChain, MAJOR_EVENTS, STATIC_MAJOR_EVENT_TITLES, layoutMajorEventLabels, majorEventTooltip, normalizeMajorEvents, buildTimelineYearTicks, formatChineseRegnalYear, formatTimelineEmperor, formatTimelineHeader, formatTimelineRegnalYear, formatTimelineSelectionHeader, layoutTimelineEraLabels, layoutTimelineEmperorLabels, normalizeTimelineEras, normalizeTimelineEmperorReigns, timelineEraForYear, timelineEmperorForYear, compareTimelineEvents, timelineChainPositions, yearExtent, zoomWindow, panWindow, isFullWindow, yearTicks, assignLanes } from "../../src/domain/timeline.js";
import { applyRevisionPreview } from "../../src/domain/revision_patch.js";

// ── event_timeline ──
await (async () => {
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
   const {normalizeEventTimeInput}=await import('../../src/domain/timeline.js');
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
   const {backingTimepointId}=await import('../../src/domain/timeline.js');
   assert.deepEqual(backingTimepointId([{table:'Timepoints',id:796}]),{id:796,count:1});
   assert.deepEqual(backingTimepointId([{table:'Timepoints',id:796},{table:'Relationships',id:12374}]),{id:796,count:1});
   assert.deepEqual(backingTimepointId([{table:'Timepoints',id:1},{table:'Timepoints',id:2}]),{id:null,count:2});
   assert.deepEqual(backingTimepointId([{table:'Relationships',id:619}]),{id:null,count:0});
   assert.deepEqual(backingTimepointId(null),{id:null,count:0});
  });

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
})();

// ── major_events ──
await (async () => {
  test("重大事件按真实起始年份排序并区分点与区间", () => {
    const events = normalizeMajorEvents(MAJOR_EVENTS, { yearMin: 960, yearMax: 1279 });
    assert.equal(events[0].title, "陈桥兵变");
    assert.equal(events.at(-1).title, "崖山海战");
    assert.deepEqual(
      events.find((event) => event.title === "庆历新政"),
      {
        ...MAJOR_EVENTS.find((event) => event.title === "庆历新政"),
        startYear: 1043,
        endYear: 1045,
        anchorYear: 1044.5,
      },
    );
  });

  test("澶渊之盟、平夏城之战和崖山海战使用校正后的名称与年份", () => {
    const events = normalizeMajorEvents(MAJOR_EVENTS);
    assert.equal(events.find((event) => event.title === "澶渊之盟")?.startYear, 1004);
    assert.equal(events.find((event) => event.title === "平夏城之战")?.startYear, 1096);
    assert.equal(events.find((event) => event.title === "崖山海战")?.startYear, 1279);
    assert.equal(events.some((event) => event.title === "渲渊之盟"), false);
    assert.equal(events.some((event) => event.title === "压山海战"), false);
  });

  test("元丰改制标示元丰五年新官制正式施行，不与熙宁变法重复画区间", () => {
    const event = normalizeMajorEvents(MAJOR_EVENTS)
      .find((item) => item.title === "元丰改制");
    assert.equal(event.kind, "point");
    assert.equal(event.startYear, 1082);
    assert.equal(event.endYear, 1082);
    assert.equal(event.anchorYear, 1082);
    assert.equal(event.originalTime, "元丰五年");
  });

  test("相邻重大事件保持真实横坐标并自动错层，文字不再相互覆盖", () => {
    const events = normalizeMajorEvents(MAJOR_EVENTS);
    const layouts = layoutMajorEventLabels(events, (year) => year * 4.14);
    const byTitle = new Map(layouts.map((layout) => [layout.event.title, layout]));

    assert.equal(byTitle.get("熙宁变法").row, 0);
    assert.equal(byTitle.get("元丰改制").row, 1);
    assert.equal(byTitle.get("平夏城之战").row, 0);
    for (const [index, left] of layouts.entries()) {
      for (const right of layouts.slice(index + 1)) {
        if (left.row !== right.row) continue;
        assert.equal(left.right + 4 <= right.left || right.right + 4 <= left.left, true);
      }
    }
  });

  test("来源或时间未核实的横山之战不进入真实事件数据", () => {
    assert.equal(MAJOR_EVENTS.some((event) => event.title === "横山之战"), false);
    assert.equal(STATIC_MAJOR_EVENT_TITLES.includes("横山之战"), true);
  });

  test("端平更化只绑定可靠起点，不伪造结束年份", () => {
    const event = normalizeMajorEvents(MAJOR_EVENTS)
      .find((item) => item.title === "端平更化");
    assert.equal(event.kind, "point");
    assert.equal(event.startYear, 1234);
    assert.equal(event.endYear, 1234);
    assert.equal(event.certainty, "start-only");
  });

  test("重大事件按时间轴范围过滤，工具提示保留纪年与史料来源", () => {
    const events = normalizeMajorEvents(MAJOR_EVENTS, { yearMin: 1100, yearMax: 1200 });
    assert.equal(events.some((event) => event.title === "陈桥兵变"), false);
    const treaty = events.find((event) => event.title === "绍兴和议");
    assert.match(majorEventTooltip(treaty), /绍兴十一年/);
    assert.match(majorEventTooltip(treaty), /《宋史》卷二十九/);
  });
})();

// ── timeline_data ──
await (async () => {
  test("时间轴直接使用服务端年号范围，不从文字猜测", () => {
    const eras = normalizeTimelineEras([
      { name: "元丰", start: 1078, end: 1085 },
      { name: "建隆", start: 960, end: 963 },
    ]);
    assert.deepEqual(eras.map(({ name, start, end }) => ({ name, start, end })), [
      { name: "建隆", start: 960, end: 963 },
      { name: "元丰", start: 1078, end: 1085 },
    ]);
    assert.equal(timelineEraForYear(1080, eras)?.name, "元丰");
  });

  test("交界年沿用服务端表的年末截面顺序", () => {
    const eras = [
      { name: "政和", start: 1111, end: 1118 },
      { name: "重和", start: 1118, end: 1118 },
    ];
    assert.equal(timelineEraForYear(1118, eras)?.name, "重和");
  });

  test("选中年份按年末截面显示在位皇帝", () => {
    const reigns = [
      { name: "英宗", personal_name: "赵曙", start: 1063, end: 1067 },
      { name: "神宗", personal_name: "赵顼", start: 1067, end: 1085 },
      { name: "钦宗", personal_name: "赵桓", start: 1126, end: 1127 },
      { name: "高宗", personal_name: "赵构", start: 1127, end: 1162 },
    ];
    assert.equal(timelineEmperorForYear(1069, reigns)?.name, "神宗");
    assert.equal(formatTimelineEmperor(1067, reigns), "神宗");
    assert.equal(formatTimelineEmperor(1127, reigns), "高宗");
    assert.equal(formatTimelineEmperor(1200, reigns), "帝王未明");
  });

  test("年号年次使用元年和规范中文数字", () => {
    assert.equal(formatChineseRegnalYear(1), "元年");
    assert.equal(formatChineseRegnalYear(2), "二年");
    assert.equal(formatChineseRegnalYear(10), "十年");
    assert.equal(formatChineseRegnalYear(11), "十一年");
    assert.equal(formatChineseRegnalYear(20), "二十年");
    assert.equal(formatChineseRegnalYear(32), "三十二年");
  });

  test("选中年份按完整年号数据生成古代纪年", () => {
    const eras = [
      { name: "熙宁", start: 1068, end: 1077 },
      { name: "元丰", start: 1078, end: 1085 },
      { name: "绍兴", start: 1131, end: 1162 },
    ];
    assert.equal(formatTimelineRegnalYear(1068, eras), "熙宁元年");
    assert.equal(formatTimelineRegnalYear(1069, eras), "熙宁二年");
    assert.equal(formatTimelineRegnalYear(1080, eras), "元丰三年");
    assert.equal(formatTimelineRegnalYear(1162, eras), "绍兴三十二年");
  });

  test("交界年选择后生效的年号，缺失记录时不猜测", () => {
    const eras = [
      { name: "靖康", start: 1126, end: 1127 },
      { name: "建炎", start: 1127, end: 1130 },
    ];
    assert.equal(formatTimelineRegnalYear(1127, eras), "建炎元年");
    assert.equal(formatTimelineRegnalYear(1200, eras), "年号未明");
  });

  test("顶部年份标题包含帝号、年号年次和公元年", () => {
    const eras = [
      { name: "熙宁", start: 1068, end: 1077 },
      { name: "靖康", start: 1126, end: 1127 },
      { name: "建炎", start: 1127, end: 1130 },
      { name: "景炎", start: 1276, end: 1278 },
      { name: "祥兴", start: 1278, end: 1279 },
    ];
    const reigns = [
      { name: "神宗", start: 1067, end: 1085 },
      { name: "钦宗", start: 1126, end: 1127 },
      { name: "高宗", start: 1127, end: 1162 },
      { name: "端宗", start: 1276, end: 1278 },
      { name: "帝昺", start: 1278, end: 1279 },
    ];
    assert.equal(formatTimelineHeader(1069, eras, reigns), "神宗 熙宁二年（1069年）");
    assert.equal(formatTimelineHeader(1127, eras, reigns), "高宗 建炎元年（1127年）");
    assert.equal(formatTimelineHeader(1278, eras, reigns), "帝昺 祥兴元年（1278年）");
  });

  test("顶部年份标题区分单年选择、范围选择与历史全貌", () => {
    const eras = [{ name: "建隆", start: 960, end: 963 }];
    const reigns = [{ name: "太祖", start: 960, end: 976 }];
    const base = { eras, reigns };

    assert.equal(formatTimelineSelectionHeader({
      ...base,
      selectionActive: true,
      range: [960, 960],
      rangeLabel: "公元960年制度截面",
    }), "太祖 建隆元年（960年）");
    assert.equal(formatTimelineSelectionHeader({
      ...base,
      selectionActive: true,
      range: [960, 976],
      rangeLabel: "公元960—976年制度范围",
    }), "公元960—976年制度范围");
    assert.equal(formatTimelineSelectionHeader({
      ...base,
      selectionActive: false,
      range: [960, 1279],
      rangeLabel: "宋代历史全貌（960—1279年）",
    }), "宋代历史全貌（960—1279年）");
  });

  test("年份刻度以服务端实际范围为边界", () => {
    assert.deepEqual(buildTimelineYearTicks(960, 1279, 10).slice(-3), [1260, 1270, 1279]);
  });

  test("格宽不足时隐藏年号文字但保留真实时间段", () => {
    const eras = [
      { name: "建隆", start: 960, end: 963 },
      { name: "开宝", start: 968, end: 976 },
    ];
    const layout = layoutTimelineEraLabels(eras, (year) => year * 4, {
      fontSize: 10,
      padding: 2,
    });
    assert.equal(layout[0].labelVisible, false);
    assert.equal(layout[0].labelHiddenReason, "no-room");
    assert.equal(layout[0].spanYears, 3);
    assert.equal(layout[0].startX, 3840);
    assert.equal(layout[0].endX, 3856);
    assert.equal(layout[1].labelVisible, true);
    assert.equal(layout[1].labelX, (3872 + 3908) / 2);
    assert.equal(layout[1].labelText, "开宝");
  });

  test("长年号放不下完整名称时隐藏，不以省略号挤入时间格", () => {
    const layout = layoutTimelineEraLabels([
      { name: "甲乙丙丁", start: 1, end: 6 },
    ], (year) => year * 4, {
      minYears: 4,
      fontSize: 10,
      padding: 2,
    });
    assert.equal(layout[0].spanYears, 5);
    assert.equal(layout[0].labelVisible, false);
    assert.equal(layout[0].labelText, "");
  });

  test("乾德起止年份跨度五年时完整显示，不被错误当作短年号", () => {
    const layout = layoutTimelineEraLabels([
      { name: "乾德", start: 963, end: 968 },
      { name: "开宝", start: 968, end: 976 },
    ], (year) => year * 4.14, {
      minYears: 4,
      fontSize: 10,
      padding: 0,
    });
    assert.equal(layout[0].spanYears, 5);
    assert.equal(layout[0].labelVisible, true);
    assert.equal(layout[0].labelText, "乾德");
  });

  test("景祐起止年份跨度四年时显示文字", () => {
    const layout = layoutTimelineEraLabels([
      { name: "景祐", start: 1034, end: 1038 },
    ], (year) => year * 4.14, { minYears: 4, padding: 0 });
    assert.equal(layout[0].spanYears, 4);
    assert.equal(layout[0].labelVisible, true);
  });

  test("局部拉宽后雍熙与端拱显示完整名称，压窄后隐藏且日期不变", () => {
    const eras = [
      { name: "雍熙", start: 984, end: 987 },
      { name: "端拱", start: 988, end: 989 },
    ];
    const options = { fontSize: 10, padding: 2 };
    const narrow = layoutTimelineEraLabels(eras, (year) => (year - 984) * 3, options);
    assert.ok(narrow.every((era) => !era.labelVisible));
    const positions = new Map([[984, 0], [986, 30], [988, 140], [990, 220]]);
    const wide = layoutTimelineEraLabels(eras, (year) => positions.get(year), options);
    assert.deepEqual(wide.map((era) => era.labelText), ["雍熙", "端拱"]);
    assert.ok(wide.every((era) => era.labelVisible));
    assert.deepEqual(wide.map(({ start, end }) => ({ start, end })), eras.map(({ start, end }) => ({ start, end })));
    assert.equal(wide[0].labelX, 70); // 使用映射后两端中点，不能用x(986)=30。
    assert.equal(wide[1].startX, 140);
  });

  test("仅有一年的年号在放大后也能显示", () => {
    const [era] = layoutTimelineEraLabels([{ name: "乾兴", start: 1022, end: 1022 }], (year) => (year - 1022) * 40);
    assert.equal(era.spanYears, 0);
    assert.equal(era.labelVisible, true);
    assert.equal(era.labelText, "乾兴");
  });

  test("共享交界年按下一年号起点裁剪可用宽度，不借用相邻格", () => {
    const positions = new Map([[1, 0], [5, 18], [6, 100], [9, 150]]);
    const [first, next] = layoutTimelineEraLabels([
      { name: "甲乙", start: 1, end: 5 }, { name: "丙丁", start: 5, end: 8 },
    ], (year) => positions.get(year), { padding: 2 });
    assert.equal(first.slotWidth, 100);
    assert.equal(first.labelSlotWidth, 14);
    assert.equal(first.labelVisible, false);
    assert.equal(next.startX, 18);
    assert.equal(next.labelVisible, true);
  });

  test("独立沿革页和主项目复用同一套年号显示规则", () => {
    const eras = [{ name: "端拱", start: 988, end: 989 }, { name: "淳化", start: 990, end: 994 }];
    for (const scale of [3, 20]) {
      const x = (year) => (year - 988) * scale;
      const layout = layoutTimelineEraLabels(eras, x);
      assert.equal(layout.length, 2);
    }
  });

  test("可见年号在自己的时间格内，不与相邻文字相撞", () => {
    const eras = [
      { name: "甲", start: 1, end: 10 },
      { name: "乙", start: 11, end: 20 },
    ];
    const layout = layoutTimelineEraLabels(eras, (year) => year * 10, {
      fontSize: 10,
      padding: 2,
    });
    for (const item of layout) {
      assert.equal(item.labelVisible, true);
      assert.ok(item.labelX - item.labelWidth / 2 >= item.labelSlotStartX);
      assert.ok(item.labelX + item.labelWidth / 2 <= item.labelSlotEndX);
    }
    assert.ok(
      layout[1].labelX - layout[1].labelWidth / 2
        > layout[0].labelX + layout[0].labelWidth / 2,
    );
  });

  test("年号文字不越过自己的起始竖线", () => {
    const layout = layoutTimelineEraLabels([
      { name: "建隆", start: 960, end: 968 },
    ], (year) => year * 4, {
      minYears: 1,
      fontSize: 10,
      padding: 0,
    });
    assert.ok(layout[0].labelX - layout[0].labelWidth / 2 >= layout[0].startX);
  });

  test("帝王在位数据按真实起始年排序并保留姓名", () => {
    const reigns = normalizeTimelineEmperorReigns([
      { name: "神宗", personal_name: "赵顼", start: 1067, end: 1085, phase: "北宋" },
      { name: "英宗", personal_name: "赵曙", start: 1063, end: 1067, phase: "北宋" },
    ]);
    assert.deepEqual(reigns.map((reign) => [reign.name, reign.personalName, reign.start]), [
      ["英宗", "赵曙", 1063],
      ["神宗", "赵顼", 1067],
    ]);
  });

  test("帝王分隔线绑定下一位即位年且短区间不与相邻名称重叠", () => {
    const layout = layoutTimelineEmperorLabels([
      { name: "仁宗", start: 1022, end: 1063 },
      { name: "英宗", start: 1063, end: 1067 },
      { name: "神宗", start: 1067, end: 1085 },
    ], (year) => year * 4, { fontSize: 14.26, padding: 0 });
    assert.equal(layout[0].boundaryYear, 1063);
    assert.equal(layout[0].endX, 1063 * 4);
    assert.equal(layout[1].labelText, "…");
    assert.equal(layout[1].labelX, (1063 * 4 + 1067 * 4) / 2);
    assert.equal(layout[2].boundaryYear, 1086);
    assert.equal(layout[2].labelText, "神宗");
  });

  test("独立页实际绑定：单年年号随格宽显示，保留样式也不能绕过边界留白", async () => {
    const { bindHierarchyHistory } = await import("../../src/utils/hierarchy_history.js");
    // 只模拟绑定器使用的 SVG 接口，调用统一生产绑定函数。
    class SvgNode {
      constructor(tag) {
        this.tagName = tag; this.children = []; this.attributes = new Map(); this.textContent = "";
        this.style = { setProperty() {} };
        this.classList = { add: name => this.setAttribute("class", name) };
      }
      setAttribute(name, value) { this.attributes.set(name, String(value)); }
      getAttribute(name) { return this.attributes.get(name) ?? null; }
      appendChild(child) { this.children.push(child); child.parentElement = this; return child; }
      querySelectorAll(tag) { return this.children.flatMap(child => [ ...(child.tagName === tag ? [child] : []), ...child.querySelectorAll(tag) ]); }
      querySelector(tag) { return this.querySelectorAll(tag)[0] ?? null; }
    }
    const oldDocument = globalThis.document;
    globalThis.document = { createElementNS: (_ns, tag) => new SvgNode(tag) };
    try {
      for (const scale of [12, 22, 40]) for (const preserveDesignAxis of [false, true]) {
        const svg = new SvgNode("svg");
        const triangle = svg.appendChild(new SvgNode("path"));
        triangle.setAttribute("d", "M837.34,1027.81");
        const marker = svg.appendChild(new SvgNode("text"));
        marker.setAttribute("transform", "translate(0 1035.22)"); marker.textContent = "1109年";
        bindHierarchyHistory(svg, {
          meta: { eras: [{ name: "乾兴", start: 1022, end: 1022 }, { name: "天圣", start: 1023, end: 1027 }] },
          yearScale: year => (year - 1022) * scale, YEAR_MIN: 1022, YEAR_MAX: 1027, preserveDesignAxis,
        });
        const labels = svg.querySelectorAll("text").filter(n => n.getAttribute("y") === "982.24")
          .map(n => ({ text: n.textContent, x: n.getAttribute("x") }));
        const boundaries = svg.querySelectorAll("line").filter(n => n.getAttribute("y1") === "973.55")
          .map(n => Number(n.getAttribute("x1")));
        assert.equal(labels.some(n => n.text === "乾兴"), scale >= 24);
        assert.ok(labels.every(n => !n.text.includes("…")));
        assert.deepEqual(boundaries, [0, scale]);
      }
    } finally {
      if (oldDocument === undefined) delete globalThis.document;
      else globalThis.document = oldDocument;
    }
  });
})();

// ── timeline_order ──
await (async () => {
  const test = test_3;
  test('同年内按时间链先后：“开宝八年后不久”排在“开宝八年十一月十日”之后', () => {
    const points = [
      { id: 1200, sort_order: 97502210, prev_id: null, succ_id: 1201 },
      { id: 1201, sort_order: 97500000, prev_id: 1200, succ_id: null },
    ];
    const positions = timelineChainPositions(points);
    const events = points.map((item) => ({ id: item.id, year: 975, item })).reverse();
    assert.deepEqual(events.sort((a, b) => compareTimelineEvents(a, b, positions)).map((event) => event.id), [1200, 1201]);
  });

  test('跨年仍按年份，链序不改变跨年先后', () => {
    const points = [
      { id: 1, sort_order: 104500000, prev_id: null, succ_id: 2 },
      { id: 2, sort_order: 96000000, prev_id: 1, succ_id: null },
    ];
    const positions = timelineChainPositions(points);
    const events = [{ id: 1, year: 1045, item: points[0] }, { id: 2, year: 960, item: points[1] }];
    assert.deepEqual(events.sort((a, b) => compareTimelineEvents(a, b, positions)).map((event) => event.id), [2, 1]);
  });

  test('两条都精确到不同月日时以日期为准，不按链序', () => {
    const points = [
      { id: 1, sort_order: 99302000, prev_id: null, succ_id: 2 }, // 淳化四年十月
      { id: 2, sort_order: 99301021, prev_id: 1, succ_id: null }, // 淳化四年五月二十一日
    ];
    const positions = timelineChainPositions(points);
    const events = points.map((item) => ({ id: item.id, year: 993, item }));
    assert.deepEqual(events.sort((a, b) => compareTimelineEvents(a, b, positions)).map((event) => event.id), [2, 1]);
  });
})();

// ── year_window ──
await (async () => {
  test("默认范围取数据首末年并留边，不拉到 1279", () => {
    const [lo, hi] = yearExtent([980, 1071, 1003]);
    assert.ok(lo < 980 && lo > 975);
    assert.ok(hi > 1072 && hi < 1077);
    assert.equal(yearExtent([]), null);
  });

  test("单年数据至少留 8 年跨度", () => {
    const [lo, hi] = yearExtent([1014]);
    assert.equal(hi - lo, 8);
    assert.ok(lo < 1014 && hi > 1015);
  });

  test("缩放以光标年份为锚，且不越出默认范围", () => {
    const extent = [1000, 1100];
    const zoomed = zoomWindow(extent, extent, 0.5, 1025);
    assert.deepEqual(zoomed, [1012.5, 1062.5]);
    assert.deepEqual(zoomWindow(zoomed, extent, 4, 1025), [1000, 1100]);
    assert.ok(isFullWindow(zoomWindow(zoomed, extent, 4, 1025), extent));
    const tiny = zoomWindow(extent, extent, 0.001, 1050);
    assert.equal(tiny[1] - tiny[0], 3);
  });

  test("平移夹在默认范围内", () => {
    const extent = [1000, 1100];
    assert.deepEqual(panWindow([1010, 1030], extent, -50), [1000, 1020]);
    assert.deepEqual(panWindow([1010, 1030], extent, 500), [1080, 1100]);
  });

  test("刻度不多于给定个数", () => {
    assert.deepEqual(yearTicks([976, 1076]), [1000, 1025, 1050, 1075]);
    assert.deepEqual(yearTicks([1010, 1022]), [1010, 1015, 1020]);
  });

  test("重叠任职分行，超出行数叠在末行", () => {
    const spans = [{ start: 1000, end: 1005 }, { start: 1003, end: 1004 }, { start: 1006, end: 1008 }, { start: 1001, end: 1002 }];
    assert.deepEqual(assignLanes(spans), [0, 1, 0, 2]);
    assert.deepEqual(assignLanes(spans, 2), [0, 1, 0, 1]);
  });
})();

// ── 左栏时间线关系索引：草稿中已删除或改动前的旧关系不列 ──
test('时间线关系索引不列草稿中已删除或改动前的旧关系，也不列上下级关系', async () => {
  const { createEntityTimelineCache } = await import("../../src/domain/timeline.js");
  const data = {
    timepoints: { 1: [{ id: 10 }], 2: [{ id: 20 }], 3: [{ id: 30 }] },
    changeRelations: [
      { id: 5, relation_type: '前后演变', display_relation_type: '前后演变（并入）', source: 3, target: 1, source_timepoint_id: 30, target_timepoint_id: 10, evidence_key: 'R5' },
      { id: 6, relation_type: '前后演变', display_relation_type: '前后演变（未分类）', source: 2, target: 1, source_timepoint_id: 20, target_timepoint_id: 10, evidence_key: 'R6', _revision_status: 'deleted' },
      { id: 4, relation_type: '前后演变', display_relation_type: '演变·分拆', source: 1, target: 3, source_timepoint_id: 10, target_timepoint_id: 30, evidence_key: 'R4', _revision_status: 'before' },
    ],
    timelineRelations: [{ id: 7, relation_type: '上下级机构', subject_id: 10, object_id: 20 }],
  };
  const index = createEntityTimelineCache(() => data).relations();
  assert.deepEqual(index.get(10).map(item => [item.label, item.otherId, item.outgoing]), [['前后演变', 3, false]]);
  assert.equal(index.get(20), undefined);
});
