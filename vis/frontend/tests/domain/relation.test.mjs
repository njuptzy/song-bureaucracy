import assert from "node:assert/strict";
import test_1, { test } from "node:test";
import { basisParagraphs, relationMentionNames, relationBasisHighlightTerms, timepointBasisHighlightTerms, relationCreateSelection, buildRelationCreate, buildRelationEdit, relationEndpointOptions, relationEditable, endpointDefaults, relationshipSourceOriginal, mergedRelationshipEntries, selectionRelationIds, buildTimepointEdit, buildTimepointDelete } from "../../src/domain/relation.js";

// ── relation_basis ──
await (async () => {
  test('依据段：取点到另一端名称的整段（按换行分段）', () => {
    const text = '【三司】官署名。\n编制：下设盐铁、度支、户部三部。景德元年裁定897人：都磨勘司三十四人。\n别名：计司。';
    assert.deepEqual(basisParagraphs(text, ['都磨勘司']), ['编制：下设盐铁、度支、户部三部。景德元年裁定897人：都磨勘司三十四人。']);
  });

  test('关系引文和时间点长引文只突出相关句，不连带其他机构与编制', () => {
    const relation = '监当局名。先后隶三司、司农寺。';
    const origin = '开宝三年置东西水磨务。淳化元年又设大通门水磨务。淳化元年另设别务。郑州设三水磨务。';
    const text = relation+'\n职源与沿革：'+origin+'\n编制：大通门水磨务置监官一人。';
    assert.deepEqual(relationBasisHighlightTerms(text, ['三司','大通门水磨务'], [relation]), ['先后隶三司、司农寺。']);
    assert.deepEqual(timepointBasisHighlightTerms(text, {time:'北宋淳化元年'}, [origin], {entityTitle:'大通门水磨务',sourceTitle:'水碾磨务'}), ['淳化元年又设大通门水磨务。']);
    assert.deepEqual(relationBasisHighlightTerms(text, ['大通门水磨务'], []), []);
  });

  test('不高亮原文不存在的引文，不修改原文字样', () => {
    assert.deepEqual(relationBasisHighlightTerms('淳化元年又设大通门水磨务。', [], ['淳化二年设置大通门水磨务。']), []);
  });

  test('关系详情把当前端点引文送入来源摘要和借用原文的高亮，不混入其他时间点', async () => {
    const { relationBasisPayload } = await import('../../src/domain/relation.js');
    const { evidenceHighlightMask } = await import('../../src/domain/dictionary.js');
    const parent = { id:406, title:'三司' }, child = { id:3116, title:'大通门水磨务' };
    const quote = '淳化元年又设大通门水磨务。';
    const origin='开宝三年置东西水磨务。'+quote+'郑州设三水磨务。';
    const text = '监当局名。先后隶三司、司农寺。\n职源与沿革：'+origin+'\n编制：大通门水磨务置监官一人。\n其他记载：次年另设一务。';
    const data = {
      timelineRelations:[{id:5439,subject_id:788,object_id:6242}],
      citations:{R5439:[{quotation:'监当局名。先后隶三司、司农寺。'}],T6242:[{quotation:origin}],T9999:[{quotation:'次年另设一务。'}]},
      relationshipSources:{5439:[{entries:[{id:2901,title:'水碾磨务',page:361,originalText:text}]}]},
    };
    const context = {data,
      timepointRowById:new Map([[6242,{time:'北宋淳化元年'}]]), timepointOwner:id=>id===6242?3116:406,
      entityMap:new Map([[406,parent],[3116,child]]),
      year:1044, entityDictionary:entity=>({entry:{title:entity.title, text:entity.id===3116?text:'三司原文'}})};
    const payload=relationBasisPayload({source:parent,target:child,relationIds:[5439],relationLabel:'上下级机构'},context);
    for(const label of ['依据原文：','大通门水磨务原文：']) {
      const section=payload.sections.find(row=>row.label===label);
      const start=section.value.indexOf(quote);
      assert.ok(start>=0);
      const mask=evidenceHighlightMask(section.value,section.highlightTerms);
      assert.ok(mask.slice(start,start+quote.length).every(Boolean));
      assert.deepEqual([...section.highlightTerms].sort(), ['先后隶三司、司农寺。', quote].sort());
      for (const unrelated of ['开宝三年置东西水磨务', '郑州设三水磨务', '大通门水磨务置监官一人']) {
        const offset = section.value.indexOf(unrelated);
        assert.ok(offset >= 0);
        assert.ok(mask.slice(offset, offset + unrelated.length).every(value => !value));
      }
    }
  });
})();

// ── relation_edit ──
await (async () => {
  const test = test_1;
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
   assert.deepEqual(result.operations[0], {action:'insert',target_table:'Relationships',after:{relation_type:'上下级机构',subject_id:10,object_id:20},evidence:[{mode:'new',citation:'辞典',quotation:'甲领乙',note:''}]});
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

  test('create rejects identical existing relation records but permits distinct endpoints', () => {
   const existing={...data,timelineRelations:[{...relation}]};
   assert.throws(()=>buildRelationCreate({...createArgs,data:existing}),/已存在/);
   assert.equal(buildRelationCreate({...createArgs,data:existing,form:{...createArgs.form,subject_id:11}}).operations[0].after.subject_id,11);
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
   assert.deepEqual(point.after,{entity_id:1,time:'宋初',event:'见于记载',event_type:'record',lifecycle_effect:'preserve'});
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
     assert.equal('quotation' in operation.after,false);
   }
  });

  test('new relation preserves either source-only or quotation-only evidence', () => {
   for(const [evidence,expected] of [[{mode:'new',citation:' 辞典 '},{mode:'new',citation:'辞典',quotation:'',note:''}],[{mode:'new',quotation:' 甲领乙 '},{mode:'new',citation:'',quotation:'甲领乙',note:''}]]) {
    const operation=buildRelationCreate({...createArgs,evidence}).operations[0];
    assert.deepEqual(operation.evidence,[expected]);
    assert.equal('quotation' in operation.after,false);
   }
   assert.throws(()=>buildRelationCreate({...createArgs,evidence:{mode:'existing',citation_id:7}}),/不支持/);
  });

  test('new timepoints share optional or partial evidence without synthesized text', () => {
   const newTimepoints={subject_id:{entity_id:1,time:'宋初',event:'记载'}};
   for(const evidence of [undefined,{mode:'new',citation:'辞典'},{mode:'new',quotation:'甲领乙'}]) {
    const [point,relation]=buildRelationCreate({...createArgs,newTimepoints,evidence}).operations;
    assert.deepEqual(point.evidence,relation.evidence);
    assert.equal('quotation' in point.after,false);
    assert.equal('quotation' in relation.after,false);
    if(!evidence)assert.deepEqual(point.evidence,[]);
   }
  });
})();

// ── relationship_source ──
await (async () => {
  const test = test_1;
  test("关系来源显示 BuildRecords 匹配到的完整词条原文", () => {
    const result = relationshipSourceOriginal({
      relationshipSources: {
        11: [{
          sourceEntry: "同中书门下平章事",
          sourcePage: "85",
          entries: [{
            id: 7,
            title: "同中书门下平章事",
            page: 85,
            text: "宋前期宰相名。",
            originalText: "宋前期宰相名。\n职源与沿革：这是未截断的完整词条原文。",
          }],
        }],
      },
    }, ["R11", "T9"]);
    assert.equal(result.status, "matched");
    assert.equal(result.count, 1);
    assert.match(result.text, /同中书门下平章事/);
    assert.match(result.text, /这是未截断的完整词条原文/);
    assert.match(result.text, /【来源词条1】/);
  });

  test("关系来源未加载时不用 quotation 冒充", () => {
    const result = relationshipSourceOriginal({}, ["R11"]);
    assert.equal(result.status, "loading");
    assert.match(result.text, /正在读取/);
  });

  test("汇总来源无法匹配词条时明确说明", () => {
    const result = relationshipSourceOriginal({
      relationshipSources: {
        12: [{ sourceEntry: "第二编关系汇总", sourcePage: "88-92", entries: [] }],
      },
    }, ["R12"]);
    assert.equal(result.status, "unmatched");
    assert.match(result.text, /第二编关系汇总/);
    assert.match(result.text, /未匹配/);
  });

  test("多份关系来源以独立词条段落展示", () => {
    const result = relationshipSourceOriginal({
      relationshipSources: {
        5845: [
          { entries: [{ id: 1, title: "诸司专勾司", page: 376, originalText: "第一份完整原文。" }] },
          { entries: [{ id: 2, title: "都大提举在京诸司库务司", page: 110, originalText: "第二份完整原文。" }] },
        ],
      },
    }, ["R5845"]);
    assert.equal(result.count, 2);
    assert.match(result.text, /来源词条1/);
    assert.match(result.text, /来源词条2/);
    assert.match(result.text, /下一条来源词条/);
  });

  test("来源与端点的同篇词条只显示一次并保留角色",()=>{
   const result=mergedRelationshipEntries({relationshipSources:{11:[{entries:[{id:1,title:'三司',page:125,originalText:'完整原文'}]},{entries:[{id:1,title:'三司',page:125,originalText:'完整原文'}]}]}},['R11'],[{id:406,title:'三司',page:125,text:'另一种格式'},{id:410,title:'总计司',text:'另一词条'}]);
   assert.equal(result.length,2);
   assert.deepEqual(result[0].roles,['关系来源','端点']);
   assert.equal(result[0].text,'完整原文');
  });

  test("同名但明确不同页的词条不混并",()=>{
   assert.equal(mergedRelationshipEntries({},[],[{title:'同名',page:1,text:'甲'},{title:'同名',page:2,text:'乙'}]).length,2);
  });

  test('plain 模式不加来源词条标题行，正文末尾注出自哪一条', () => {
    const data = { relationshipSources: { 7: [{ entries: [{ id: 1, title: '甲案', page: '135', text: '隶三司度支部。' }] }],
      8: [{ entries: [{ id: 2, title: '乙案', page: '134', text: '诸案统罢。' }] }] } };
    const result = relationshipSourceOriginal(data, ['R7', 'R8'], { plain: true });
    assert.equal(result.count, 2);
    assert.equal(result.text, '隶三司度支部。\n——《宋代官制辞典》第135页“甲案”条\n\n诸案统罢。\n——《宋代官制辞典》第134页“乙案”条');
  });

  test('plain 模式下词条有分项时正文标“正文：”', () => {
    const data = { relationshipSources: { 9: [{ entries: [{ id: 3, title: '两税案', page: '135',
      text: '隶三司户部。', originalText: '隶三司户部。\n别称：户税案。' }] }] } };
    assert.equal(relationshipSourceOriginal(data, ['R9'], { plain: true }).text,
      '正文：隶三司户部。\n别称：户税案。\n——《宋代官制辞典》第135页“两税案”条');
  });

  test('选中关系 ID：合并选中 ID 与证据键 R<ID>，非关系选中为空', () => {
    assert.deepEqual(selectionRelationIds({ kind: 'relation', id: 12, item: { evidenceKeys: ['R12', 'R30', 'T5'] } }), ['12', '30']);
    assert.deepEqual(selectionRelationIds({ kind: 'relation', id: undefined, item: { evidenceKeys: ['R7'] } }), ['7']);
    assert.deepEqual(selectionRelationIds({ kind: 'timepoint', id: 3 }), []);
    assert.deepEqual(selectionRelationIds(null), []);
  });

  test('记载编辑：只提交改动字段，纪年以 time 为准', () => {
    const point = { id: 385, time: '北宋熙宁间', raw_time: '北宋熙宁间', event: '与诸司敕式所并存', event_type: 'record', lifecycle_effect: 'preserve', attr_category: '编修法令机构名' };
    const payload = buildTimepointEdit({ point, entityType: '机构', entityTitle: '详定一司敕令所',
      form: { time: '北宋熙宁间', event: '与诸司敕式所并存 ', event_type: 'merge', lifecycle_effect: 'preserve', quotation: '忽略', attr_category: '编修法令机构名', attr_grade: '忽略' } });
    assert.equal(payload.label, '修改记载 T385（详定一司敕令所）');
    assert.equal(payload.reason, payload.label);
    assert.deepEqual(payload.operations, [{ action: 'update', target_table: 'Timepoints', target_id: 385, after: { event_type: 'merge' }, evidence: [] }]);
  });

  test('记载编辑：未改动、纪年为空、非法类型都拒绝', () => {
    const point = { id: 1, time: '宋初', event: 'a', event_type: 'record', lifecycle_effect: 'preserve' };
    assert.throws(() => buildTimepointEdit({ point, form: { time: '宋初', event: 'a' } }), /尚未修改/);
    assert.throws(() => buildTimepointEdit({ point, form: { time: ' ' } }), /纪年不能为空/);
    assert.throws(() => buildTimepointEdit({ point, form: { event_type: 'xx' } }), /事件类型/);
    assert.throws(() => buildTimepointEdit({ point, entityType: '机构', form: { duty_state: 'bad' } }), /职事状态/);
    assert.deepEqual(buildTimepointEdit({ point, entityType: '机构', form: { duty_state: 'residual' } }).operations[0].after, { duty_state: 'residual' });
    assert.deepEqual(buildTimepointEdit({ point: { ...point, duty_state: 'none' }, entityType: '机构', form: { duty_state: '' } }).operations[0].after, { duty_state: null });
    assert.deepEqual(buildTimepointEdit({ point, entityType: '官职', form: { attr_grade: '从三品' } }).operations[0].after, { attr_grade: '从三品' });
  });

  test('记载删除：单条 Timepoints delete 操作，关系联动交给修订服务', () => {
    assert.deepEqual(buildTimepointDelete({ point: { id: 414 }, entityTitle: '详定一司敕令所' }),
      { label: '删除记载 T414（详定一司敕令所）', reason: '删除记载 T414（详定一司敕令所）',
        operations: [{ action: 'delete', target_table: 'Timepoints', target_id: 414, evidence: [] }] });
    assert.throws(() => buildTimepointDelete({ point: null }), /记载不存在/);
  });

  test('机构时间点编辑新变化细类：自动派算大类、静默同步旧 event_type 且支持多选与清空', async () => {
    const { timepointFormValues } = await import('../../src/panels/timepoint_editor.js');
    const point = {
      id: 359,
      time: '北宋熙宁三年',
      event: '礼院归太常寺置局',
      event_type: 'affiliation_change',
      change_group: '改名与改置、分拆',
      change_type: '改置、分设下属机构',
      change_review_status: '已归类',
      lifecycle_effect: 'attest',
      duty_state: '',
      attr_category: '',
    };
    const orgForm = timepointFormValues(point, '机构');
    assert.equal('event_type' in orgForm, false, '机构编辑表单不再接入旧 event_type');
    assert.equal('change_type' in orgForm, true);
    const officialForm = timepointFormValues(point, '官职');
    assert.equal('event_type' in officialForm, true, '官职编辑表单保留 event_type');

    const fixed = buildTimepointEdit({
      point,
      entityType: '机构',
      entityTitle: '太常礼院',
      form: { ...orgForm, change_type: '划为下属、改为兼领', change_review_status: '已归类' },
    });
    assert.deepEqual(fixed.operations[0].after, {
      change_type: '划为下属、改为兼领',
      change_group: '隶属变化、编制变化',
    });

    const toStaff = buildTimepointEdit({
      point,
      entityType: '机构',
      entityTitle: '太常礼院',
      form: { ...orgForm, change_type: '官职改称', change_review_status: '已归类' },
    });
    assert.deepEqual(toStaff.operations[0].after, {
      change_type: '官职改称',
      change_group: '编制变化',
      event_type: 'staffing_change',
    });

    const cleared = buildTimepointEdit({
      point,
      entityType: '机构',
      entityTitle: '太常礼院',
      form: { ...orgForm, change_type: '', change_review_status: '' },
    });
    assert.deepEqual(cleared.operations[0].after, {
      change_type: null,
      change_group: null,
      change_review_status: null,
      event_type: 'record',
    });
    assert.throws(() => buildTimepointEdit({ point, entityType: '机构', form: { change_type: '不存在细类' } }), /无效的变化细类/);
  });

  test('前后演变与兼管关系编辑新变化细类：自动派算大类并同步 relation_subtype', () => {
    const relData = {
      entities: [{ id: 1, title: '甲', type: '机构' }, { id: 2, title: '乙', type: '机构' }],
      timepoints: { 1: [{ id: 10, time: '宋初' }], 2: [{ id: 20, time: '熙宁三年' }] },
      citations: {},
    };
    assert.equal(relationEditable('兼管'), true);
    const evo = {
      id: 14477,
      subject_id: 10,
      object_id: 20,
      relation_type: '前后演变',
      relation_subtype: '演变·改置',
      change_group: '改名与改置',
      change_type: '改置',
      change_review_status: '已归类',
    };
    const edited = buildRelationEdit({
      relation: evo,
      data: relData,
      form: { subject_id: 10, object_id: 20, change_type: '分出独立机构', change_review_status: '已归类' },
      reason: '核对辞典原文',
    });
    assert.deepEqual(edited.operations[0].after, {
      change_type: '分出独立机构',
      change_group: '分拆',
      relation_subtype: '演变·分拆',
    });

    const createdConcurrent = buildRelationCreate({
      data: relData,
      form: { relation_type: '兼管', subject_id: 10, object_id: 20, change_type: '多头统属／兼管', change_review_status: '已归类' },
      reason: '补录兼管关系',
    });
    assert.deepEqual(createdConcurrent.operations[0].after, {
      relation_type: '兼管',
      subject_id: 10,
      object_id: 20,
      change_type: '多头统属／兼管',
      change_group: '隶属变化',
      change_review_status: '已归类',
    });
  });

  test('原生 V2 字段回退与官职兼管机构支持', async () => {
    const { timepointFormValues } = await import('../../src/panels/timepoint_editor.js');
    const v2Data = {
      entities: [
        { id: 551, title: '翰林学士', type: '官职' },
        { id: 547, title: '差遣院', type: '机构' },
      ],
      timepoints: {
        551: [{ id: 2302, raw_time: '淳化四年', summary: '置院', office_role: '职事官', grade: '正三品' }],
        547: [{ id: 2303, raw_time: '淳化四年', summary: '以学士兼领' }],
      },
      citations: {},
    };
    assert.deepEqual(relationCreateSelection(v2Data, [547, 551], '兼管'), {
      relation_type: '兼管',
      subjectEntityId: 551,
      objectEntityId: 547,
    });
    const opts = relationEndpointOptions(v2Data);
    assert.equal(opts.find(o => o.id === 2302).label, '翰林学士 · 淳化四年 · 置院 [2302]');
    const created = buildRelationCreate({
      data: v2Data,
      form: { relation_type: '兼管', subject_id: 2302, object_id: 2303, change_type: '机构兼管' },
      reason: '补录官职兼管机构',
    });
    assert.equal(created.operations[0].after.subject_id, 2302);
    assert.equal(created.operations[0].after.object_id, 2303);

    const v2Point = v2Data.timepoints[551][0];
    const tpForm = timepointFormValues(v2Point, '官职');
    assert.equal(tpForm.time, '淳化四年');
    assert.equal(tpForm.event, '置院');
    assert.equal(tpForm.attr_officer_type, '职事官');
    assert.equal(tpForm.attr_grade, '正三品');
  });
})();
