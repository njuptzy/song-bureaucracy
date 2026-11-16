import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDataIndexes } from '../../src/domain/data_indexes.js';
import { CENTRAL_GROUP_NAMES } from '../../src/domain/central_groups.js';

test('indexes retain identity, duplicate-title precedence and all valid timepoint ids', () => {
  const data = { entities: [{ id: 1, title: '同名' }, { id: 2, title: '同名' }, { id: 3, title: '治所' }],
    timepoints: { 1: [{ id: 0, year_start: 1000 }], 3: [{ id: 5, attr_category: '治所名' }, {}] },
    collectiveEntityIds: [2], hierarchyEdges: [], staffEdges: [], changeRelations: [] };
  const before = JSON.stringify(data);
  const index = buildDataIndexes(data);
  assert.equal(index.titleMap.get('同名'), data.entities[0]);
  assert.equal(index.entityMap.get(2), data.entities[1]);
  assert.equal(index.timepointRowById.get(0), data.timepoints[1][0]);
  assert.equal(index.timepointRowById.has(undefined), false);
  assert.deepEqual([...index.collectiveEntityIds], [2]);
  assert.deepEqual([...index.seatEntityIds], [3]);
  assert.equal(index.institutionGroupNames.中央机构, CENTRAL_GROUP_NAMES);
  assert.equal(JSON.stringify(data), before, 'index construction must not repair or mutate source facts');
});
test('empty data and explicit institution group metadata are supported', () => {
  assert.equal(buildDataIndexes(null).entityMap.size, 0);
  const names = { 地方机构: ['测试组'] };
  assert.equal(buildDataIndexes({ meta: { institutionGroupNames: names } }).institutionGroupNames, names);
});
