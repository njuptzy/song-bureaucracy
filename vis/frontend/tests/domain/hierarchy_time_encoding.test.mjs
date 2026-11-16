import test from 'node:test';
import assert from 'node:assert/strict';
import { hierarchyTimeEncoding, hierarchyTimeSegments } from '../../src/domain/hierarchy_time_encoding.js';
import { buildYearSnapshot } from '../../src/domain/snapshot.js';
const point = (id,type,start,end=start) => ({id,entity_id:id,time:`原文${id}`,time_type:type,year_start:start,year_end:end,event_type:'establish',lifecycle_effect:'activate'});
const points = new Map([[1,point(1,'exact',1000)],[2,point(2,'bounded',1000,1005)],[3,point(3,'range',1001,1003)],[4,point(4,'undated',null)]]);
const edge = (a,b) => ({subject_timepoint_id:a,object_timepoint_id:b,effective_year:1005});
test('保留两端原始纪年说明，生效来源为bounded时用短虚线',()=>{
  // 模糊端点从区间起点生效：关系生效年取 1000，到 1005 年才确定。
  const bounded=hierarchyTimeEncoding({...edge(1,2),effective_year:1000},points);
  assert.equal(bounded.dash,'2 1.5');
  assert.match(bounded.description,/原文2/);
  assert.match(bounded.description,/1000—1005年解析，自1000年起可能、1005年起确定/);
  assert.equal(hierarchyTimeEncoding({...edge(1,2),effective_year:1000},points,new Map(),new Map(),1003).uncertain,true);
  assert.equal(hierarchyTimeEncoding({...edge(1,2),effective_year:1000},points,new Map(),new Map(),1005).uncertain,false);
  assert.equal(hierarchyTimeEncoding(edge(1,1),points).label,'纪年明确');
  assert.equal(hierarchyTimeEncoding(edge(1,3),points).label,'含区间纪年');
  assert.equal(hierarchyTimeEncoding(edge(1,4),points).label,'纪年依据不完整');
  assert.equal(hierarchyTimeEncoding({},points).incomplete,true);
});
test('只拆分下级独占线段；共享父端与横线不被编码，也没有实线盖住虚线',()=>{
  const path=[[0,0],[0,50],[100,50],[100,100]];
  assert.deepEqual(hierarchyTimeSegments(path,true),[
    {points:[[0,0],[0,50],[100,50]],dashed:false},
    {points:[[100,50],[100,100]],dashed:true},
  ]);
  assert.deepEqual(hierarchyTimeSegments(path,false),[{points:path,dashed:false}]);
  const terminal=path.slice(-2);
  assert.deepEqual(hierarchyTimeSegments(terminal,true),[{points:terminal,dashed:true}]);
});
test('统称展开检查中间来源，来源未加载时不误称明确纪年',()=>{
  const derived={...edge(1,1),viaCollective:9,sourceRelationIds:[20],periods:[{time_type:'exact'}]};
  assert.equal(hierarchyTimeEncoding(derived,points,new Map([['20',{subject_id:1,object_id:2}]])).bounded,true);
  const missing=hierarchyTimeEncoding(derived,points);
  assert.equal(missing.label,'纪年依据不完整');
  assert.equal(missing.incomplete,true);
});
test('同一聚合边的当前状态决定线型，后续明确记载不受早期bounded污染',()=>{
  const data={entities:[{id:1,type:'机构'},{id:2,type:'机构'}],timepoints:{1:[point(1,'exact',1000)],2:[point(2,'bounded',1000,1005),{...point(3,'exact',1010),entity_id:2,event_type:'record',lifecycle_effect:'preserve'}]},hierarchyEdges:[{id:10,parent:1,child:2,periods:[{start:1005,time_type:'bounded'},{start:1010,time_type:'exact'}],states:[{id:10,subject_timepoint_id:1,object_timepoint_id:2},{id:11,subject_timepoint_id:1,object_timepoint_id:3}]}]};
  const lookup=new Map(Object.values(data.timepoints).flat().map(p=>[p.id,p]));
  // 模糊端点（1000—1005）的隶属从区间起点生效：1000—1004 年画虚线，1005 年起确定画实线。
  assert.equal(buildYearSnapshot(data,999).hierarchyEdges.length,0);
  const early=buildYearSnapshot(data,1002);
  assert.equal(early.hierarchyEdges.length,1);
  assert.equal(hierarchyTimeEncoding(early.hierarchyEdges[0],lookup,new Map(),new Map(),early.moment).uncertain,true);
  const settled=buildYearSnapshot(data,1005);
  assert.equal(hierarchyTimeEncoding(settled.hierarchyEdges[0],lookup,new Map(),new Map(),settled.moment).bounded,true);
  assert.equal(hierarchyTimeEncoding(settled.hierarchyEdges[0],lookup,new Map(),new Map(),settled.moment).uncertain,false);
  assert.equal(hierarchyTimeEncoding(buildYearSnapshot(data,1010).hierarchyEdges[0],lookup).bounded,false);
});

test('宋初与淳化元年只解释990的计算来源，不添加分类和通用说明',()=>{
  const lookup=new Map([[1,{id:1,time:'宋初',time_type:'bounded',year_start:960,year_end:960}],
    [2,{id:2,time:'北宋淳化元年',time_type:'exact',year_start:990,year_end:990}]]);
  const result=hierarchyTimeEncoding({...edge(1,2),parent:406,child:3116,effective_year:990},lookup,new Map(),new Map([[406,{title:'三司'}],[3116,{title:'大通门水磨务'}]]));
  assert.equal(result.description,'“三司”的“宋初”按规则取960年；“大通门水磨务”的“北宋淳化元年”对应990年；取两端较晚年份，为990年。');
});

test('改名沿用关系标注纪年记录的原机构，不误写成后继机构',()=>{
  const result=hierarchyTimeEncoding({...edge(1,2),parent:9,child:2,carriedFrom:1},points,new Map(),new Map([[1,{title:'原机构'}],[2,{title:'下属机构'}],[9,{title:'后继机构'}]]));
  assert.match(result.description,/“原机构”的“原文1”/);
  assert.match(result.description,/“下属机构”的“原文2”/);
  assert.doesNotMatch(result.description,/后继机构/);
});

test('早期模糊端点不影响较晚明确生效时刻，反向亦同',()=>{
  const lookup=new Map([[1,point(1,'bounded',960)],[2,point(2,'exact',990)]]);
  for (const [a,b] of [[1,2],[2,1]]) {
    const encoding=hierarchyTimeEncoding({...edge(a,b),effective_year:990},lookup);
    assert.equal(encoding.uncertain,false);
    assert.equal(encoding.dash,'');
  }
  assert.equal(hierarchyTimeEncoding({...edge(1,2),effective_year:1000},new Map([[1,point(1,'bounded',1000)],[2,point(2,'exact',990)]])).dash,'2 1.5');
});

test('按年内生效时刻判断，不把同年较早的bounded当作决定端点',()=>{
  const lookup=new Map([[1,point(1,'bounded',990)],[2,{...point(2,'exact',990),month:8,day:1}]]);
  const data={entities:[{id:1,type:'机构'},{id:2,type:'机构'}],timepoints:{1:[lookup.get(1)],2:[lookup.get(2)]},hierarchyEdges:[{id:1,parent:1,child:2,states:[{id:1,subject_timepoint_id:1,object_timepoint_id:2}]}]};
  const current=buildYearSnapshot(data,991).hierarchyEdges[0];
  assert.ok(current.effective_moment>990);
  assert.equal(hierarchyTimeEncoding(current,lookup).dash,'');
});

test('起止区间与确切年一样画实线，与机构框判定一致',()=>{
  const ranged=hierarchyTimeEncoding({...edge(1,3),effective_year:1001},points);
  assert.equal(ranged.effectivePrecision,'range');
  assert.equal(ranged.uncertain,false);
  assert.equal(ranged.dash,'');
  const lookup=new Map([[1,point(1,'range',1000,1003)],[2,point(2,'exact',1010)]]);
  assert.equal(hierarchyTimeEncoding({...edge(1,2),effective_year:1010},lookup).uncertain,false);
  lookup.set(2,point(2,'range',1010,1010));
  assert.equal(hierarchyTimeEncoding({...edge(1,2),effective_year:1010},lookup).uncertain,false);
});

test('无法追溯生效依据时不冒充明确；同一时刻有模糊依据则保留虚线',()=>{
  assert.equal(hierarchyTimeEncoding({},points).uncertain,true);
  const lookup=new Map([[1,point(1,'bounded',990)],[2,point(2,'exact',990)]]);
  assert.equal(hierarchyTimeEncoding({...edge(1,2),effective_year:990},lookup).uncertain,true);
});

test('统称展开只看参与生效计算的来源，忽略成员关系统称端及较早模糊来源',()=>{
  const lookup=new Map([[1,point(1,'bounded',960)],[2,point(2,'exact',980)],[3,point(3,'exact',990)],[4,point(4,'bounded',1000)]]);
  const derived={subject_timepoint_id:1,object_timepoint_id:3,viaCollective:9,sourceRelationIds:[20,21],effective_year:990};
  const relations=new Map([['20',{subject_id:1,object_id:2}],['21',{subject_id:4,object_id:3}]]);
  assert.equal(hierarchyTimeEncoding(derived,lookup,relations).dash,'');
  lookup.set(2,point(2,'bounded',990));
  assert.equal(hierarchyTimeEncoding(derived,lookup,relations).dash,'2 1.5');
});

test('一端无年份、年份借自另一端的关系画虚线',()=>{
  const encoding=hierarchyTimeEncoding({...edge(1,4),effective_year:1000},points);
  assert.equal(encoding.effectivePrecision,'borrowed');
  assert.equal(encoding.uncertain,true);
  assert.equal(encoding.dash,'2 1.5');
});
