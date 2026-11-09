import assert from 'node:assert/strict';
import { test } from 'node:test';
import { basisParagraphs, relationMentionNames, relationBasisHighlightTerms } from './relation_basis.js';

test('依据段：取点到另一端名称的整段（按换行分段）', () => {
  const text = '【三司】官署名。\n编制：下设盐铁、度支、户部三部。景德元年裁定897人：都磨勘司三十四人。\n别名：计司。';
  assert.deepEqual(basisParagraphs(text, ['都磨勘司']), ['编制：下设盐铁、度支、户部三部。景德元年裁定897人：都磨勘司三十四人。']);
});

test('借用统称词条时，未提上级的端点建置引文也可高亮', () => {
  const quotation = '淳化元年又设大通门水磨务。';
  const text = '监当局名。先后隶三司、司农寺。\n职源与沿革：'+quotation+'郑州设三水磨务。';
  const terms = relationBasisHighlightTerms(text, ['三司'], [quotation]);
  assert.ok(terms.includes(quotation));
  assert.ok(terms.includes('监当局名。先后隶三司、司农寺。'));
  assert.ok(!terms.some(term => term.includes('郑州')));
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
  const text = '监当局名。先后隶三司、司农寺。\n职源与沿革：'+quote+'\n其他记载：次年另设一务。';
  const data = {
    timelineRelations:[{id:5439,subject_id:788,object_id:6242}],
    citations:{T6242:[{quotation:quote}],T9999:[{quotation:'次年另设一务。'}]},
    relationshipSources:{5439:[{entries:[{id:2901,title:'水碾磨务',page:361,originalText:text}]}]},
  };
  const context = {props:{data}, basisParagraphs, relationMentionNames, relationBasisHighlightTerms,
    currentCanvasYear:()=>1044, entityDictionary:entity=>entity.id===3116?text:'三司原文',
    entityDictionaryOriginal:value=>value, parent, child};
  const payload=runInNewContext(fn+'\nrelationBasisPayload({source:parent,target:child,relationIds:[5439],relationLabel:"上下级机构"});',context);
  for(const label of ['依据原文：','大通门水磨务原文：']) {
    const section=payload.sections.find(row=>row.label===label);
    const start=section.value.indexOf(quote);
    assert.ok(start>=0);
    const mask=evidenceHighlightMask(section.value,section.highlightTerms);
    assert.ok(mask.slice(start,start+quote.length).every(Boolean));
    assert.ok(!section.highlightTerms.some(term=>term.includes('次年另设')));
  }
});
