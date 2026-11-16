import assert from 'node:assert/strict';
import test from 'node:test';
import { createDisplayParentResolver } from '../../src/institution-evolution/relation_graph.js';

const span = (start, end, parents = []) => ({ start, end, parents });
const org = (id, intervals) => ({ id, intervals });
const ownerIds = orgs => {
  const parentOf = createDisplayParentResolver(orgs);
  return Object.fromEntries(orgs.map(entry => [entry.id, parentOf(entry)?.id ?? null]));
};
test('simultaneous ancestor and descendant parents choose the more specific display owner', () => {
  const root = org(1, [span(0, 100)]), parent = org(2, [span(0, 100, [1])]);
  const child = org(3, [span(0, 90, [1, 2])]);
  const data = [root, parent, child], original = structuredClone(data);
  assert.deepEqual(ownerIds(data), { 1: null, 2: 1, 3: 2 });
  assert.deepEqual(data, original, 'raw parents are not removed or rewritten');
});
test('input order and duplicate simultaneous evidence cannot change owner selection', () => {
  const a = org(1, [span(0, 100)]), b = org(2, [span(0, 100)]);
  const c = org(3, [span(0, 100, [2, 1]), span(0, 100, [2])]);
  assert.equal(ownerIds([a, b, c])[3], 1);
  c.intervals.reverse(); c.intervals.forEach(s => s.parents.reverse());
  assert.equal(ownerIds([c, b, a])[3], 1);
});
test('ancestor paths from different periods are never concatenated', () => {
  const a = org(1, [span(0, 100)]);
  const b = org(2, [span(0, 50, [1]), span(50, 100)]);
  const c = org(3, [span(0, 50), span(50, 100, [2])]);
  const d = org(4, [span(50, 100, [1, 3])]);
  // At 50+, c -> b no longer reaches a. a and c are incomparable.
  assert.equal(ownerIds([a, b, c, d])[4], 1);
});
test('a former ancestor does not supersede a candidate after its relationship expires', () => {
  const a = org(1, [span(0, 100)]), b = org(2, [span(0, 40, [1]), span(40, 100)]);
  const c = org(3, [span(40, 100, [1, 2])]);
  assert.equal(ownerIds([a, b, c])[3], 1);
});
test('true incomparable parents use effective duration and retain stable ties', () => {
  const a = org(1, [span(0, 100)]), b = org(2, [span(0, 100)]);
  const c = org(3, [span(0, 20, [1]), span(20, 100, [2])]);
  assert.equal(ownerIds([a, b, c])[3], 2);
});
test('inactive, missing and self parents do not become display owners', () => {
  const a = org(1, [span(0, 10)]), b = org(2, [span(10, 30, [1, 2, 99])]);
  assert.equal(ownerIds([a, b])[2], null);
});
test('simultaneous cycles use an external evidenced parent when available', () => {
  const r = org(1, [span(0, 100)]);
  const a = org(2, [span(0, 100, [1, 3])]), b = org(3, [span(0, 100, [1, 2])]);
  assert.deepEqual(ownerIds([b, a, r]), { 1: null, 2: 1, 3: 2 });
});
test('cross-period owner cycles terminate deterministically without modifying evidence', () => {
  const a = org(2, [span(0, 50, [3]), span(50, 100)]);
  const b = org(3, [span(0, 50), span(50, 100, [2])]);
  assert.deepEqual(ownerIds([a, b]), { 2: null, 3: 2 });
  assert.deepEqual(ownerIds([b, a]), { 2: null, 3: 2 });
});
test('empty and invalid spans have no artificial parent', () => {
  const a = org(1, [span(0, 100)]), b = org(2, [span(10, 10, [1]), span(20, 10, [1]), span(0, Infinity, [1])]);
  assert.equal(ownerIds([a, b])[2], null);
});
