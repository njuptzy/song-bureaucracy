import test from 'node:test';
import assert from 'node:assert/strict';
import { rootFamilyOutlets, familyDescendants, familyDescendantsAt, familyTemporalSections } from './root_family_outlets.js';

const item = (id, parents, y, start = 960, end = 1082) => ({
  org: { id, intervals: [{ start, end, parents }] }, y, h: 10, stripe: 10,
});
const outlets = (items, options = {}) => rootFamilyOutlets({ items, rootIds: [1],
  moment: 960, isAttested: () => true, bottomOf: entry => entry.y + entry.h, ...options });

test('one outer family outlet covers its nested frame, without losing siblings', () => {
  const parent = item(2, [1], 20), child = item(3, [1, 2], 40), sibling = item(4, [1], 70);
  const result = outlets([parent, child, sibling], { bottomOf: entry => entry === parent ? 53 : 80 });
  assert.deepEqual(result.map(o => [o.org.id, o.y, o.h]), [[2, 20, 33], [4, 70, 10]]);
});
test('future and expired parent links do not suppress current root outlets', () => {
  const parent = item(2, [1], 20);
  const child = item(3, [1], 40);
  child.org.intervals.push({start: 980, end: 1082, parents: [2]}, {start: 940, end: 960, parents: [2]});
  assert.deepEqual(outlets([parent, child]).map(o => o.org.id), [2, 3]);
});
test('hidden or inactive parents do not leave a root child disconnected', () => {
  const child = item(3, [1, 2], 40);
  assert.deepEqual(outlets([child]).map(o => o.org.id), [3]);
  assert.deepEqual(outlets([item(2, [1], 20, 980), child]).map(o => o.org.id), [3]);
});
test('multi-level nesting reaches a root outlet through intermediate members', () => {
  assert.deepEqual(outlets([item(2, [1], 20), item(3, [2], 40), item(4, [1, 3], 60)])
    .map(o => o.org.id), [2]);
});
test('cycles cannot erase every root outlet and unattested parents cannot absorb one', () => {
  const a = item(2, [1, 3], 20), b = item(3, [1, 2], 40);
  assert.equal(outlets([a, b]).length, 2);
  b.org.intervals[0].parents = [1];
  assert.deepEqual(outlets([a, b], {isAttested: org => org.id !== 3}).map(o => o.org.id), [2]);
});

test('family-frame eligibility excludes isolated merge targets and out-of-period children', () => {
  const parent = item(2, [1], 20), child = item(3, [2], 40, 980, 990);
  assert.deepEqual([...familyDescendants([parent], 2, {start: 960, end: 1082})], [2]);
  assert.deepEqual([...familyDescendants([parent, child], 2, {start: 960, end: 980})], [2]);
  assert.deepEqual([...familyDescendants([parent, child], 2, {start: 960, end: 1082})], [2, 3]);
});


test('temporal descendants never join parent paths from different periods', () => {
  const a = item(2, [1], 20);
  const b = item(3, [2], 40, 960, 1000);
  b.org.intervals.push({ start: 1000, end: 1082, parents: [1] });
  const c = item(4, [3], 60, 1000, 1082);
  const items = [a, b, c];
  assert.deepEqual([...familyDescendants(items, 2, { start: 960, end: 1082 })], [2, 3]);
  assert.deepEqual(familyTemporalSections(items, 2, { start: 960, end: 1082 })
    .map(section => [section.start, section.end, [...section.descendants]]),
  [[960, 1000, [2, 3]], [1000, 1082, [2]]]);
  assert.deepEqual([...familyDescendantsAt(items, 2, 1000)], [2]);
  assert.deepEqual([...familyDescendantsAt(items, 3, 1000)], [3, 4]);
  assert.deepEqual([...familyDescendantsAt(items, 3, 1082)], [3]);
});

test('simultaneous multilevel descendants are independent of item order and tolerate cycles', () => {
  const items = [item(4, [3], 60), item(3, [2, 4], 40), item(2, [1, 4], 20)];
  assert.deepEqual([...familyDescendantsAt(items, 2, 980)].sort(), [2, 3, 4]);
  assert.deepEqual([...familyDescendants(items, 2, { start: 970, end: 990 })].sort(), [2, 3, 4]);
  assert.deepEqual(familyTemporalSections(items, 2, { start: 970, end: 990 })
    .map(section => [section.start, section.end]), [[970, 990]]);
});

test('empty and reversed intervals have no temporal sections or descendant observations', () => {
  const items = [item(2, [1], 20), item(3, [2], 40)];
  for (const interval of [{ start: 980, end: 980 }, { start: 990, end: 980 }]) {
    assert.deepEqual(familyTemporalSections(items, 2, interval), []);
    assert.deepEqual([...familyDescendants(items, 2, interval)], [2]);
  }
  assert.deepEqual([...familyDescendantsAt([], 2, 980)], [2]);
  assert.deepEqual(familyTemporalSections([], 2, { start: 970, end: 990 }),
    [{ start: 970, end: 990, descendants: new Set([2]) }]);
});
