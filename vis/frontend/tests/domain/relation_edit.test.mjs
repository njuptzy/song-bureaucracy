import test from 'node:test';
import assert from 'node:assert/strict';
import { relationCreateSelection, buildRelationCreate, buildRelationEdit, relationEndpointOptions, relationEditable, endpointDefaults } from '../../src/domain/relation_edit.js';
const data = {
  entities: [{ id: 1, title: '甲', type: '机构' }, { id: 2, title: '乙', type: '机构' }, { id: 3, title: '丙', type: '官职' }],
  timepoints: { 1: [{ id: 10, time: '宋初' }, { id: 11, raw_time: '元丰三年', event: '改隶' }], 2: [{ id: 20, time: '宋前期' }], 3: [{ id: 30, time: '宋前期' }] },
  citations: { R100: [{ id: 7, citation: '辞典', quotation: '在某院内' }], R101: [{ id: 8 }] },
};
const relation = { id: 100, subject_id: 10, object_id: 20, relation_type: '上下级机构' };
const args = { relation, data, form: { subject_id: 11, object_id: 20 }, reason: '核对原文', evidence: { mode: 'existing', citation_id: 7 } };
test('changes timepoint endpoint, retaining relation identity and own evidence', () => {
  const result = buildRelationEdit(args);
  assert.equal(result.reason, '核对原文');
  assert.deepEqual(result.operations, [{ action: 'update', target_table: 'Relationships', target_id: 100, after: { subject_id: 11 }, evidence: [{ mode: 'existing', citation_id: 7 }] }]);
});
test('deleting mistaken containment edge requires no replacement endpoint and preserves audit evidence', () => {
  const result = buildRelationEdit({ ...args, action: 'delete', form: {}, reason: '地点关系误当隶属' });
  assert.equal(result.operations[0].action, 'delete');
  assert.equal('after' in result.operations[0], false);
  assert.deepEqual(result.operations[0].evidence, [{ mode: 'existing', citation_id: 7 }]);
});
test('blocks unsupported kinds, invalid IDs, wrong entity types and self hierarchy', () => {
  assert.equal(relationEditable('统称与实例'), false);
  assert.equal(relationEditable('演变·合并'), false);
  assert.throws(() => buildRelationEdit({ ...args, form: { subject_id: 'NaN', object_id: 20 } }), /有效/);
  assert.throws(() => buildRelationEdit({ ...args, form: { subject_id: 30, object_id: 20 } }), /机构/);
  assert.throws(() => buildRelationEdit({ ...args, form: { subject_id: 10, object_id: 11 } }), /自己的上级/);
});
test('reason and evidence are optional; never leaks evidence from another relation', () => {
  assert.throws(() => buildRelationEdit({ ...args, evidence: { mode: 'existing', citation_id: 8 } }), /本条关系/);
  assert.throws(() => buildRelationEdit({ ...args, form: relation }), /尚未修改/);
  const bare = buildRelationEdit({ ...args, reason: ' ', evidence: null });
  assert.equal(bare.reason, '修改上下级机构关系');
  assert.deepEqual(bare.operations[0].evidence, []);
  assert.deepEqual(buildRelationEdit({ ...args, evidence: { mode: 'new', citation: '书名' } }).operations[0].evidence[0].citation, '书名');
});
test('new evidence can amend support without silently changing relation type', () => {
  const result = buildRelationEdit({ ...args, form: { ...relation, relation_type: '编制隶属' }, evidence: { mode: 'new', citation: ' 史料 ', quotation: ' 原文 ' } });
  assert.deepEqual(result.operations[0].after, {});
  assert.deepEqual(result.operations[0].evidence, [{ mode: 'new', citation: '史料', quotation: '原文', note: '' }]);
});
test('staff quota preserves ranges, zero and text while blank becomes null', () => {
  const staff = { ...relation, relation_type: '编制隶属', object_id: 30, staff_quota: 1, staff_type: '官' };
  for (const [input, expected] of [['1-2', '1-2'], [0, '0'], ['与乙合计六员', '与乙合计六员'], ['', null]]) {
    const result = buildRelationEdit({ ...args, relation: staff, form: { ...staff, staff_quota: input } });
    assert.equal(result.operations[0].after.staff_quota, expected);
  }
  assert.throws(() => buildRelationEdit({ ...args, relation: staff, form: { ...staff, object_id: 20 } }), /机构指向官职/);
});
test('endpoint options use raw source dates and names without inferred times', () => {
  const options = relationEndpointOptions(data);
  assert.equal(options.find(item => item.id === 11).label, '甲 · 元丰三年 · 改隶 [11]');
  assert.equal(options.find(item => item.id === 30).entityType, '官职');
});

const createArgs = { data, form: { relation_type: '上下级机构', subject_id: 10, object_id: 20 }, reason: '补录原文', evidence: { mode: 'new', citation: '辞典', quotation: '甲领乙' } };
test('create builds a sourced insertion without an invented database ID', () => {
 const result=buildRelationCreate(createArgs);
 assert.deepEqual(result.operations[0], {action:'insert',target_table:'Relationships',after:{relation_type:'上下级机构',subject_id:10,object_id:20,quotation:'甲领乙'},evidence:[{mode:'new',citation:'辞典',quotation:'甲领乙',note:''}]});
});
test('create validates evidence, endpoints and relationship direction; reason is optional', () => {
 assert.equal(buildRelationCreate({...createArgs,reason:''}).reason,'');
 for(const patch of [{evidence:{mode:'existing',citation_id:7}},{form:{...createArgs.form,subject_id:''}},{form:{...createArgs.form,object_id:30}},{form:{...createArgs.form,object_id:11}},{form:{...createArgs.form,relation_type:'统称与实例'}}]) assert.throws(()=>buildRelationCreate({...createArgs,...patch}));
 assert.throws(()=>buildRelationCreate({...createArgs,form:{relation_type:'编制隶属',subject_id:30,object_id:10}}),/机构指向官职/);
 assert.throws(()=>buildRelationCreate({...createArgs,form:{relation_type:'前后演变',subject_id:10,object_id:30}}),/相同实体类型/);
});
test('create preserves draft endpoints and excludes deleted preview ghosts', () => {
 const draft={...data,timepoints:{...data.timepoints,2:[{id:'tmp:new-point',time:'宋初'},{id:'deleted:20',_revision_status:'deleted'}]}};
 assert.equal(buildRelationCreate({...createArgs,data:draft,form:{...createArgs.form,object_id:'tmp:new-point'}}).operations[0].after.object_id,'tmp:new-point');
 assert.throws(()=>buildRelationCreate({...createArgs,data:draft,form:{...createArgs.form,object_id:'deleted:20'}}),/有效/);
});
test('create rejects identical existing evidence records but permits distinct evidence', () => {
 const existing={...data,timelineRelations:[{...relation,quotation:'甲领乙'}]};
 assert.throws(()=>buildRelationCreate({...createArgs,data:existing}),/已存在/);
 assert.equal(buildRelationCreate({...createArgs,data:existing,evidence:{...createArgs.evidence,quotation:'乙属甲'}}).operations[0].after.quotation,'乙属甲');
});
test('create staff quota keeps original prose and records both endpoint types', () => {
 const result=buildRelationCreate({...createArgs,form:{relation_type:'编制隶属',subject_id:10,object_id:30,staff_quota:'一至二员',staff_type:'官'}});
 assert.equal(result.operations[0].after.staff_quota,'一至二员');
});

const selectionData = { ...data, entities: [...data.entities, {id:4,title:'丁',type:'官职'}] };
test('two selected entities set the automatic relationship type and preserve institution order', () => {
 assert.deepEqual(relationCreateSelection(selectionData,[2,1]), {relation_type:'上下级机构',subjectEntityId:2,objectEntityId:1});
 for(const ids of [[1,3],[3,1]]) assert.deepEqual(relationCreateSelection(selectionData,ids),{relation_type:'编制隶属',subjectEntityId:1,objectEntityId:3});
 assert.deepEqual(relationCreateSelection(selectionData,[4,3]),{relation_type:'前后演变',subjectEntityId:4,objectEntityId:3});
});
test('explicit relation type fills only compatible selected entity pairs', () => {
 assert.deepEqual(relationCreateSelection(selectionData,[2,1],'前后演变'),{relation_type:'前后演变',subjectEntityId:2,objectEntityId:1});
 assert.deepEqual(relationCreateSelection(selectionData,[3,1],'编制隶属'),{relation_type:'编制隶属',subjectEntityId:1,objectEntityId:3});
 for(const [ids,type] of [[[1,3],'上下级机构'],[[1,3],'前后演变'],[[1,2],'编制隶属'],[[3,4],'上下级机构'],[[1,2],'非法类型']]) assert.deepEqual(relationCreateSelection(selectionData,ids,type),{relation_type:type,subjectEntityId:'',objectEntityId:''});
});
test('selection deduplicates valid IDs and does not guess a pair from three entities', () => {
 assert.deepEqual(relationCreateSelection(selectionData,['1',1,2,999,null]),{relation_type:'上下级机构',subjectEntityId:1,objectEntityId:2});
 assert.deepEqual(relationCreateSelection(selectionData,[1,2,3]),{relation_type:'上下级机构',subjectEntityId:'',objectEntityId:''});
 assert.deepEqual(relationCreateSelection(selectionData,[1,2,3],'前后演变'),{relation_type:'前后演变',subjectEntityId:'',objectEntityId:''});
 assert.deepEqual(relationCreateSelection(selectionData,[999]),{relation_type:'上下级机构',subjectEntityId:'',objectEntityId:''});
});
test('one selected entity keeps existing institution or official defaults', () => {
 assert.deepEqual(relationCreateSelection(selectionData,[1]),{relation_type:'上下级机构',subjectEntityId:1,objectEntityId:''});
 assert.deepEqual(relationCreateSelection(selectionData,[3]),{relation_type:'编制隶属',subjectEntityId:'',objectEntityId:3});
 assert.deepEqual(relationCreateSelection(selectionData,[3],'前后演变'),{relation_type:'前后演变',subjectEntityId:3,objectEntityId:''});
 assert.deepEqual(relationCreateSelection(selectionData,[3],'上下级机构'),{relation_type:'上下级机构',subjectEntityId:'',objectEntityId:''});
});

test('endpoint options include pre-Song rows once and exclude deletion ghosts', () => {
 const expanded={...data,timepoints:{...data.timepoints,1:[...data.timepoints[1],{id:'deleted:90',_revision_status:'deleted'},{id:'before:91',_revision_status:'before'}]},preSongTimepoints:{1:[{id:10,time:'duplicate'},{id:9,raw_time:'唐武德中',event:'设置'}]}};
 const options=relationEndpointOptions(expanded);
 assert.equal(options.filter(point=>point.id===10).length,1);
 assert.equal(options.find(point=>point.id===9).label,'甲 · 唐武德中 · 设置 [9]');
 assert.equal(options.some(point=>String(point.id).includes(':')),false);
});
test('new source timepoint and relation share original evidence in one ordered group', () => {
 const result=buildRelationCreate({...createArgs,newTimepoints:{subject_id:{entity_id:1,time:' 宋初 ',event:' 见于记载 '}}});
 assert.equal(result.operations.length,2);
 const [point,relation]=result.operations;
 assert.equal(point.target_table,'Timepoints');
 assert.match(point.target_id,/^tmp:/);
 assert.deepEqual(point.after,{entity_id:1,time:'宋初',event:'见于记载',event_type:'record',lifecycle_effect:'preserve',quotation:'甲领乙'});
 assert.equal(relation.after.subject_id,point.target_id);
 assert.equal(relation.after.object_id,20);
 assert.deepEqual(relation.evidence,point.evidence);
});
test('both endpoints can be newly recorded for entities without existing timepoints', () => {
 const empty={...data,timepoints:{}};
 const result=buildRelationCreate({...createArgs,data:empty,newTimepoints:{subject_id:{entity_id:1,time:'唐代',event:'有记载'},object_id:{entity_id:2,time:'宋前期',event:'隶属甲'}}});
 assert.equal(result.operations.length,3);
 const [source,target,relation]=result.operations;
 assert.notEqual(source.target_id,target.target_id);
 assert.equal(relation.after.subject_id,source.target_id);
 assert.equal(relation.after.object_id,target.target_id);
 assert.equal(source.after.time,'唐代');
 assert.equal(target.after.time,'宋前期');
 assert.ok(result.operations.every(op=>op.evidence[0].quotation==='甲领乙'));
});
test('new point validation rejects missing entity, date or event', () => {
 for(const point of [{entity_id:999,time:'宋初',event:'记载'},{entity_id:1,time:'',event:'记载'},{entity_id:1,time:'宋初',event:' '}]) assert.throws(()=>buildRelationCreate({...createArgs,newTimepoints:{subject_id:point}}),/不存在|填写/);
});
test('same-entity same-date new endpoints reuse identity and cannot form self relation', () => {
 assert.throws(()=>buildRelationCreate({...createArgs,form:{relation_type:'前后演变'},newTimepoints:{subject_id:{entity_id:1,time:'宋初',event:'甲'},object_id:{entity_id:1,time:'宋初',event:'乙'}}}),/同一时间点/);
 const result=buildRelationCreate({...createArgs,form:{relation_type:'前后演变',relation_subtype:'演变·改称'},newTimepoints:{subject_id:{entity_id:1,time:'宋初',event:'甲'},object_id:{entity_id:1,time:'宋末',event:'乙'}}});
 assert.equal(result.operations.length,3);
});
test('前后演变的变化类型选填，填了须有效；新建端点带上所填的事件类型与机构状态', () => {
 const points={subject_id:{entity_id:1,time:'宋初',event:'甲'},object_id:{entity_id:1,time:'宋末',event:'乙'}};
 assert.equal('relation_subtype' in buildRelationCreate({...createArgs,form:{relation_type:'前后演变'},newTimepoints:points}).operations.at(-1).after,false);
 assert.throws(()=>buildRelationCreate({...createArgs,form:{relation_type:'前后演变',relation_subtype:'记载'},newTimepoints:points}),/变化类型/);
 const typed={subject_id:{...points.subject_id,...endpointDefaults('演变·合并','subject_id')},object_id:{...points.object_id,...endpointDefaults('演变·合并','object_id')}};
 const result=buildRelationCreate({...createArgs,form:{relation_type:'前后演变',relation_subtype:'演变·合并'},newTimepoints:typed});
 const [source,target,relation]=result.operations;
 assert.equal(relation.after.relation_subtype,'演变·合并');
 assert.deepEqual([source.after.event_type,source.after.lifecycle_effect],['merge','deactivate']);
 assert.deepEqual([target.after.event_type,target.after.lifecycle_effect],['merge','activate']);
 assert.throws(()=>buildRelationCreate({...createArgs,form:{relation_type:'前后演变',relation_subtype:'演变·合并'},newTimepoints:{...typed,object_id:{...typed.object_id,lifecycle_effect:'x'}}}),/无效/);
 assert.deepEqual(endpointDefaults('','object_id'),{event_type:'record',lifecycle_effect:'preserve'});
});


test('new relation evidence is optional and blank evidence does not invent a citation', () => {
 for (const evidence of [undefined, null, {}, {mode:'new'}, {mode:'new',citation:' ',quotation:' '}]) {
   const operation=buildRelationCreate({...createArgs,evidence}).operations[0];
   assert.deepEqual(operation.evidence,[]);
   assert.equal(operation.after.quotation,'');
 }
});
test('new relation preserves either source-only or quotation-only evidence', () => {
 for(const [evidence,expected] of [[{mode:'new',citation:' 辞典 '},{mode:'new',citation:'辞典',quotation:'',note:''}],[{mode:'new',quotation:' 甲领乙 '},{mode:'new',citation:'',quotation:'甲领乙',note:''}]]) {
  const operation=buildRelationCreate({...createArgs,evidence}).operations[0];
  assert.deepEqual(operation.evidence,[expected]);
  assert.equal(operation.after.quotation,expected.quotation);
 }
 assert.throws(()=>buildRelationCreate({...createArgs,evidence:{mode:'existing',citation_id:7}}),/不支持/);
});
test('new timepoints share optional or partial evidence without synthesized text', () => {
 const newTimepoints={subject_id:{entity_id:1,time:'宋初',event:'记载'}};
 for(const evidence of [undefined,{mode:'new',citation:'辞典'},{mode:'new',quotation:'甲领乙'}]) {
  const [point,relation]=buildRelationCreate({...createArgs,newTimepoints,evidence}).operations;
  assert.deepEqual(point.evidence,relation.evidence);
  assert.equal(point.after.quotation,evidence?.quotation || '');
  assert.equal(relation.after.quotation,evidence?.quotation || '');
  if(!evidence)assert.deepEqual(point.evidence,[]);
 }
});
