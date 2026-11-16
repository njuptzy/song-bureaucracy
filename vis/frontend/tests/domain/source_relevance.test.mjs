import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relevanceSummary } from '../../src/domain/source_relevance.js';
test('flatten overlapping windows by source position and rank globally', async () => {
  const { rankedParagraphs } = await import('../../src/domain/source_relevance.js');
  const a = { document_id: 'doc', passage_start: 100, paragraph_scores: [{start:0,end:2,text:'甲乙',score:.1},{start:2,end:4,text:'丙丁',score:.7}] };
  const b = { document_id: 'doc', passage_start: 102, paragraph_scores: [{start:0,end:2,text:'丙丁',score:.7},{start:2,end:4,text:'甲乙',score:.2}] };
  const item = { candidates: [a,b] };
  assert.deepEqual(rankedParagraphs(item).map(p => p.score), [.7,.2,.1]);
  assert.equal(relevanceSummary(item, 0).total, 3);
  assert.equal(relevanceSummary(item, 50).visible, 1);
});
