import test from 'node:test';
import assert from 'node:assert/strict';
import { canReuseFamilyRow, canPlaceFamilyBlock } from '../../src/institution-evolution/family_row_reuse.js';

const org = (id, start, end, parents = []) => ({ id, intervals: [{ start, end, parents }] });
const row = (...members) => ({ chains: members.map(member => [member]) });

test('formerly nested row can be reused after its child ends, even while parent survives', () => {
  const rows = [row(org(1, 994, 1082)), row(org(2, 1008, 1013, [1]))];
  assert.equal(canReuseFamilyRow(rows, 1, [org(3, 1032, 1075)]), true);
  assert.equal(canReuseFamilyRow(rows, 1, [org(3, 1013, 1032)]), true);
});

test('foreign institution cannot occupy a row enclosed by a contemporaneous family', () => {
  const rows = [row(org(1, 960, 1082)), row(org(2, 960, 1000, [1])), row(org(3, 960, 1082, [1]))];
  assert.equal(canReuseFamilyRow(rows, 1, [org(4, 1000, 1082)]), false);
  assert.equal(canReuseFamilyRow(rows, 1, [org(4, 1000, 1082, [1])]), true);
});

test('active grandchild extends the ancestor frame across intervening row', () => {
  const rows = [row(org(1, 0, 10)), row(org(2, 0, 10, [1])), row(), row(org(3, 0, 10, [2]))];
  assert.equal(canReuseFamilyRow(rows, 2, [org(4, 2, 3)]), false);
});

test('transfer only reserves former family rows while relationship is active', () => {
  const child = { id: 2, intervals: [{ start: 0, end: 5, parents: [1] }, { start: 5, end: 10, parents: [9] }] };
  const rows = [row(org(1, 0, 10)), row(), row(child)];
  assert.equal(canReuseFamilyRow(rows, 1, [org(3, 4, 5)]), false);
  assert.equal(canReuseFamilyRow(rows, 1, [org(3, 5, 10)]), true);
});

test('unshown or inactive parents do not create enclosing frames', () => {
  const rows = [row(org(1, 0, 3)), row(), row(org(2, 3, 10, [1, 9]))];
  assert.equal(canReuseFamilyRow(rows, 1, [org(3, 3, 10)]), true);
});

test('cycles terminate and still reject unrelated occupants inside active frame', () => {
  const rows = [row(org(1, 0, 10, [2])), row(), row(org(2, 0, 10, [1]))];
  assert.equal(canReuseFamilyRow(rows, 1, [org(3, 0, 10)]), false);
  assert.equal(canReuseFamilyRow(rows, 3, [org(3, 0, 10)]), true);
});

test('full block insertion checks that moved existing rows do not enter another family frame', () => {
  const rows = [row(org(1, 0, 10)), row(org(2, 0, 5, [1])), row(org(3, 0, 10, [1]))];
  const block = [[org(4, 5, 10, [1])], [org(5, 5, 10, [4])]];
  assert.equal(canPlaceFamilyBlock(rows, 1, block), true);
  // Foreign block inserted between the family root and a surviving lower child.
  assert.equal(canPlaceFamilyBlock(rows, 1, [[org(4, 5, 10)], [org(5, 5, 10, [4])]]), false);
});

test('same-level sequential reuse and empty intervals remain legal', () => {
  const rows = [row(org(1, 0, 5, [99]))];
  assert.equal(canReuseFamilyRow(rows, 0, [org(2, 5, 10, [99])]), true);
  assert.equal(canReuseFamilyRow(rows, 1, [org(2, 5, 5)]), true);
  assert.equal(canReuseFamilyRow(rows, -1, [org(2, 5, 10)]), false);
});
