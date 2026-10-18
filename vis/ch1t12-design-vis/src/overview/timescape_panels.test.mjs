import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contextRows, emptyFilters, facetCounts, filtersActive, histogramBins, overlapYears, passesFilters } from './timescape_panels.js';

const objects = [
  { key: 'i:1', entityId: 1, type: 'institution', title: '三司', category: '中央机构', priority: 0.9, segments: [{ start: 960, end: 1083 }] },
  { key: 's:1:2', entityId: 2, orgId: 1, type: 'office', title: '三司使', category: '中央机构', priority: 0.6, segments: [{ start: 960, end: 1083 }] },
  { key: 's:1:3', entityId: 3, orgId: 1, type: 'clerk', title: '孔目官', category: '中央机构', priority: 0.2, segments: [{ start: 1000, end: 1050 }] },
  { key: 'i:4', entityId: 4, type: 'institution', title: '户部', category: '中央机构', priority: 0.7, segments: [{ start: 1082, end: 1280 }] },
  { key: 'i:5', entityId: 5, type: 'institution', title: '转运司', category: '路级机构', priority: 0.5, segments: [{ start: 970, end: 1280 }] },
];

test('cross-filter counts ignore their own facet but respect the others', () => {
  const filters = emptyFilters();
  filters.categories.add('中央机构');
  filters.kinds.add('institution');
  const counts = facetCounts(objects, filters);
  assert.equal(counts.total, 2);
  // 类型计数只受制度领域筛选影响：中央机构里有机构 2、官 1、吏 1。
  assert.deepEqual([...counts.kinds], [['institution', 2], ['office', 1], ['clerk', 1]]);
  // 制度领域计数只受类型筛选影响：机构里中央 2、路级 1。
  assert.deepEqual([...counts.categories], [['中央机构', 2], ['路级机构', 1]]);
  assert.ok(filtersActive(filters));
  assert.ok(!filtersActive(emptyFilters()));
});

test('organization facet keeps the institution itself and its staff', () => {
  const filters = emptyFilters();
  filters.orgs.add(1);
  assert.deepEqual(objects.filter((o) => passesFilters(o, filters)).map((o) => o.key), ['i:1', 's:1:2', 's:1:3']);
});

test('keyword and priority range filters', () => {
  const filters = emptyFilters();
  filters.keyword = '三司';
  assert.equal(objects.filter((o) => passesFilters(o, filters)).length, 2);
  filters.keyword = '';
  filters.priority = [0.55, 1];
  assert.deepEqual(objects.filter((o) => passesFilters(o, filters)).map((o) => o.key), ['i:1', 's:1:2', 'i:4']);
});

test('histogram bins cover the extremes', () => {
  const { counts } = histogramBins([0, 0.5, 1], { bins: 4, min: 0, max: 1 });
  assert.deepEqual(counts, [1, 0, 1, 1]);
});

test('overview context ranks objects alive in range; focus context lists affiliated and related objects', () => {
  assert.equal(overlapYears([{ start: 960, end: 1000 }], [{ start: 990, end: 1010 }]), 10);
  const overview = contextRows({ objects, range: [1100, 1200] });
  assert.equal(overview.mode, 'overview');
  assert.deepEqual(overview.rows.map((row) => row.object.key).sort(), ['i:4', 'i:5']);
  const eventsByKey = new Map([['i:1', [{ id: 'e1', year: 1082, objectKeys: ['i:1', 'i:4'] }]]]);
  const relations = [{ sourceKeys: ['i:1'], targetKeys: ['i:4'] }];
  const focus = contextRows({ objects, focus: objects[0], range: [960, 1280], eventsByKey, relations });
  assert.equal(focus.mode, 'focus');
  const keys = focus.rows.map((row) => row.object.key);
  assert.deepEqual(keys.slice().sort(), ['i:4', 's:1:2', 's:1:3']);
  const hubu = focus.rows.find((row) => row.object.key === 'i:4');
  assert.equal(hubu.parts.evolution, 1);
  assert.equal(hubu.parts.shared, 1);
  assert.equal(hubu.parts.affiliation, 0);
  // 权重为 0 的分量不参与排序。
  const noAffiliation = contextRows({ objects, focus: objects[0], range: [960, 1280], eventsByKey, relations, weights: { affiliation: 0, priority: 0, time: 0 } });
  assert.equal(noAffiliation.rows[0].object.key, 'i:4');
});
