import test from 'node:test';
import assert from 'node:assert/strict';
import { evolutionDeactivationYears } from './entity_lifecycle.js';

const edge = (sourceEntityId, targetEntityId, effectiveYear = null) =>
  ({ sourceEntityId, targetEntityId, effectiveYear });
const years = (edges, year) => Object.fromEntries(evolutionDeactivationYears(edges, year));

test('undated return cannot terminate 都厅 before its 1120 rename', () => {
  const edges = [edge(892, 893, 1112), edge(893, 894, 1120), edge(894, 892)];
  assert.deepEqual(years(edges, 1111), {});
  assert.deepEqual(years(edges, 1112), { 892: 1112 });
  assert.deepEqual(years(edges, 1121), { 892: 1112, 893: 1120 });
  // No date is invented for the undated Southern Song return to 都堂.
  assert.deepEqual(years(edges, 1200), { 892: 1112, 893: 1120 });
});

test('two-name undated return does not terminate the dated successor', () => {
  assert.deepEqual(years([edge('旧名', '新名', 1000), edge('新名', '旧名')], 1000), { 旧名: 1000 });
});

test('acyclic undated ancestors still retire at their dated successor', () => {
  const edges = [edge('病坊', '安乐坊'), edge('安乐坊', '安济坊', 1104)];
  assert.deepEqual(years(edges, 1103), {});
  assert.deepEqual(years(edges, 1104), { 安乐坊: 1104, 病坊: 1104 });
});

test('dated returns preserve each source retirement year for explicit restoration', () => {
  const edges = [edge('三司', '分部', 983), edge('分部', '三司', 993)];
  assert.deepEqual(years(edges, 992), { 三司: 983 });
  // Restoration at 993 can override the source's 983 retirement, rather than
  // receiving a spurious new retirement at 993 through the return cycle.
  assert.deepEqual(years(edges, 993), { 三司: 983, 分部: 993 });
});

test('noncyclic undated incoming branch remains usable beside a cycle', () => {
  const edges = [edge('前身', '甲'), edge('甲', '乙', 1000), edge('乙', '甲')];
  assert.deepEqual(years(edges, 1000), { 甲: 1000, 前身: 1000 });
});

test('entire undated cycle supplies no ancestor dates to an outgoing transition', () => {
  const edges = [edge('甲', '乙'), edge('乙', '甲'), edge('乙', '丙', 1000)];
  assert.deepEqual(years(edges, 1000), { 乙: 1000 });
});

test('cycle handling is invariant to transition order', () => {
  const edges = [edge(892, 893, 1112), edge(893, 894, 1120), edge(894, 892)];
  for (const a of [0, 1, 2]) {
    for (const b of [0, 1, 2].filter(i => i !== a)) {
      const c = [0, 1, 2].find(i => i !== a && i !== b);
      assert.deepEqual(years([edges[a], edges[b], edges[c]], 1121), { 892: 1112, 893: 1120 });
    }
  }
});

test('invalid endpoints cannot create an undefined entity retirement', () => {
  assert.deepEqual(years([null, edge(null, 1, 1000), edge(1, undefined, 1000)], 1001), {});
});

test('attest (见存) is a recognised lifecycle effect, unknown values fall back to preserve', async () => {
  const { classifyExistenceEffect, LIFECYCLE_EFFECT_VALUES } = await import('./entity_lifecycle.js');
  assert.ok(LIFECYCLE_EFFECT_VALUES.includes('attest'));
  assert.equal(classifyExistenceEffect({ lifecycle_effect: 'attest' }), 'attest');
  assert.equal(classifyExistenceEffect({ lifecycleEffect: 'attest' }), 'attest');
  assert.equal(classifyExistenceEffect({ lifecycle_effect: 'bogus' }), 'preserve');
});
