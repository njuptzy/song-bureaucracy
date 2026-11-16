import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDirectFocus } from '../../src/institution-evolution/evolution_focus.js';
const fixture = (ids, parents = {}) => {
  const orgs = ids.map(id => ({ id })), byId = new Map(orgs.map(org => [org.id, org]));
  return { orgs, parentOf: org => byId.get(parents[org.id]) || null };
};
const sorted = set => [...set].sort((a, b) => a - b);

test('multiple seeds combine bounded relationship neighborhoods and all parent chains', () => {
  const f = fixture([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], { 2: 1, 8: 9, 9: 10 });
  const result = buildDirectFocus({ ...f, selectedIds: [2, 8], links: [
    { source: 2, target: 3 }, { source: 3, target: 4 }, { source: 4, target: 5 },
    { source: 5, target: 6 }, { source: 8, target: 7 },
  ] });
  assert.deepEqual(sorted(result.relationIds), [2, 3, 4, 5, 7, 8]);
  assert.deepEqual(sorted(result.ids), [1, 2, 3, 4, 5, 7, 8, 9, 10]);
  assert.ok(!result.expandableIds.has(1));
  assert.ok(!result.ids.has(6));
});
test('visible descendants of every selected family are retained without pulling ancestor siblings', () => {
  const f = fixture([1, 2, 3, 4, 5, 6, 7], { 2: 1, 3: 2, 4: 1, 5: 1, 6: 5, 7: 5 });
  const result = buildDirectFocus({ ...f, selectedIds: new Set([2, 5]), links: [], visibleIds: [3, 4, 6] });
  assert.deepEqual(sorted(result.ids), [1, 2, 3, 5, 6]);
  assert.deepEqual(sorted(result.expandableIds), [2, 3, 5, 6]);
});
test('explicit empty multiselection overrides legacy detail selection', () => {
  const f = fixture([1, 2]);
  assert.equal(buildDirectFocus({ ...f, links: [], selectedIds: [], selectedId: 1 }), null);
  assert.equal(buildDirectFocus({ ...f, links: [], selectedIds: [99] }), null);
  assert.deepEqual(sorted(buildDirectFocus({ ...f, links: [], selectedId: 1 }).ids), [1]);
});
test('multi-source result equals the union of independent legacy foci and does not iterate to closure', () => {
  const f = fixture([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const links = [1, 2, 3, 4, 5, 6, 7, 8].map(id => ({ source: id, target: id + 1 }));
  const args = { ...f, links };
  const a = buildDirectFocus({ ...args, selectedId: 1 }), b = buildDirectFocus({ ...args, selectedId: 2 });
  const multi = buildDirectFocus({ ...args, selectedIds: [1, 2, 1] });
  assert.deepEqual(sorted(multi.relationIds), sorted(new Set([...a.relationIds, ...b.relationIds])));
  assert.deepEqual(sorted(multi.relationIds), [1, 2, 3, 4, 5]);
});
test('cycles and missing link endpoints terminate without producing absent objects', () => {
  const f = fixture([1, 2, 3], { 1: 2, 2: 1 });
  const result = buildDirectFocus({ ...f, selectedIds: [1, 3], links: [
    { source: 1, target: 2 }, { source: 2, target: 1 }, { source: 3, target: 99 },
  ] });
  assert.deepEqual(sorted(result.ids), [1, 2, 3]);
});

test('演变链顺时间追到底：合并后去向此后的变化都在链上，合并的其他来源算作本次事件但不再追', async () => {
  const { traceLineage } = await import('../../src/institution-evolution/evolution_focus.js');
  const links = [
    { source: 1, target: 4, moment: 991 }, { source: 2, target: 4, moment: 991 },   // 甲、乙并为丁
    { source: 9, target: 2, moment: 980 },                                            // 乙此前由壬而来（不属甲的链）
    { source: 4, target: 5, moment: 996 }, { source: 5, target: 6, moment: 1022 },  // 丁再并为戊，戊改名己
    { source: 6, target: 1, moment: 900 },                                            // 时间倒流的不追
  ];
  const { ids, links: chain } = traceLineage(links, [1]);
  assert.deepEqual([...ids].sort((a, b) => a - b), [1, 2, 4, 5, 6]);
  assert.equal(chain.size, 5);
});
