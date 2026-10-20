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
