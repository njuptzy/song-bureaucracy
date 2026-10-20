import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relevanceSummary, filterParagraphs } from './source_relevance.js';
test('relative threshold uses all candidates of current citation', () => {
  const a = { paragraph_scores: [{ score: .199 }, { score: .058 }, { score: .053 }] };
  const b = { paragraph_scores: [{ score: .12 }] };
  const s = relevanceSummary({ candidates: [a, b] }, 50);
  assert.equal(s.threshold, .0995);
  assert.equal(s.visible, 2);
  assert.equal(filterParagraphs(a, s.threshold).length, 1);
  assert.equal(relevanceSummary({ candidates: [a,b] }, 0).visible, 4);
  assert.equal(relevanceSummary({ candidates: [a,b] }, 100).visible, 1);
  assert.equal(relevanceSummary({ candidates: [{ paragraph_scores: [{ score: .08 }] }] }).threshold, .04);
});
test('zero, missing and invalid scores remain well defined', () => {
  assert.equal(relevanceSummary({}).total, 0);
  const c = { paragraph_scores: [{ score: 0 }, { score: NaN }, {}] };
  assert.equal(relevanceSummary({ candidates: [c] }).visible, 1);
  assert.deepEqual(filterParagraphs(c, 0), [{ score: 0 }]);
});

test('flatten overlapping windows by source position and rank globally', async () => {
  const { rankedParagraphs } = await import('./source_relevance.js');
  const a = { document_id: 'doc', passage_start: 100, paragraph_scores: [{start:0,end:2,text:'甲乙',score:.1},{start:2,end:4,text:'丙丁',score:.7}] };
  const b = { document_id: 'doc', passage_start: 102, paragraph_scores: [{start:0,end:2,text:'丙丁',score:.7},{start:2,end:4,text:'甲乙',score:.2}] };
  const item = { candidates: [a,b] };
  assert.deepEqual(rankedParagraphs(item).map(p => p.score), [.7,.2,.1]);
  assert.equal(relevanceSummary(item, 0).total, 3);
  assert.equal(relevanceSummary(item, 50).visible, 1);
});
