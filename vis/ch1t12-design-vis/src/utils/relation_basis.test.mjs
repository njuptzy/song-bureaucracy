import assert from 'node:assert/strict';
import { test } from 'node:test';
import { basisParagraphs, relationMentionNames, relationBasisHighlightTerms, timepointBasisHighlightTerms } from './relation_basis.js';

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
  const { readFileSync } = await import('node:fs');
  const { runInNewContext } = await import('node:vm');
  const { evidenceHighlightMask } = await import('./evidence_highlight.js');
  const source = readFileSync(new URL('../components/DesignTemplateCanvas.vue', import.meta.url), 'utf8');
  const fn = source.slice(source.indexOf('function relationBasisPayload('), source.indexOf('function updateEvolutionDetails('));
  const parent = { id:406, title:'三司' }, child = { id:3116, title:'大通门水磨务' };
  const quote = '淳化元年又设大通门水磨务。';
  const origin='开宝三年置东西水磨务。'+quote+'郑州设三水磨务。';
  const text = '监当局名。先后隶三司、司农寺。\n职源与沿革：'+origin+'\n编制：大通门水磨务置监官一人。\n其他记载：次年另设一务。';
  const data = {
    timelineRelations:[{id:5439,subject_id:788,object_id:6242}],
    citations:{R5439:[{quotation:'监当局名。先后隶三司、司农寺。'}],T6242:[{quotation:origin}],T9999:[{quotation:'次年另设一务。'}]},
    relationshipSources:{5439:[{entries:[{id:2901,title:'水碾磨务',page:361,originalText:text}]}]},
  };
  const context = {props:{data}, basisParagraphs, relationMentionNames, relationBasisHighlightTerms, timepointBasisHighlightTerms,
    timepointRowById:new Map([[6242,{time:'北宋淳化元年'}]]), timepointOwner:id=>id===6242?3116:406,
    entityMap:new Map([[406,parent],[3116,child]]),
    currentCanvasYear:()=>1044, entityDictionary:entity=>entity.id===3116?text:'三司原文',
    entityDictionaryOriginal:value=>value, parent, child};
  const payload=runInNewContext(fn+'\nrelationBasisPayload({source:parent,target:child,relationIds:[5439],relationLabel:"上下级机构"});',context);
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
