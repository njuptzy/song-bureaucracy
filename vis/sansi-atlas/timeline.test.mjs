import assert from 'node:assert/strict';
import test from 'node:test';
import { makeTimelineModel, staffQuotaWithoutDate } from './timeline.js';

const point = (id, entity_id, year, lifecycle_effect = 'preserve') => ({
  id, entity_id, time: `${year}年`, event: '结构化记载', lifecycle_effect,
  date: { raw: `${year}年`, start: year, end: year, type: 'exact' },
});
const relation = (id, source_entity_id, target_entity_id, subject_id, object_id, relation_type) => ({
  id, source_entity_id, target_entity_id, subject_id, object_id, relation_type,
});

test('annual bands follow existence and the latest known parent, including a transfer outside 三司', () => {
  const atlas = {
    entities: [{ id: 1, type: '机构' }, { id: 2, type: '机构' }, { id: 3, type: '官职' }],
    timepoints: [point(10, 1, 960, 'activate'), point(20, 2, 980, 'activate'), point(21, 2, 1010), point(30, 3, 990, 'activate')],
    hierarchy: [relation(40, 1, 2, 10, 20, '上下级机构')],
    staffing: [relation(50, 1, 3, 10, 30, '编制隶属')],
    snapshot_context: {
      entities: [{ id: 4, type: '机构' }],
      timepoints: [point(41, 4, 1010, 'activate')],
      hierarchy: [relation(42, 4, 2, 41, 21, '上下级机构')],
      staffing: [], transitions: [],
    },
  };
  const model = makeTimelineModel(atlas);
  assert.equal(Boolean(model.edgeFor('hierarchy', 1, 2, 979)), false);
  assert.equal(Boolean(model.edgeFor('hierarchy', 1, 2, 980)), true);
  assert.equal(Boolean(model.edgeFor('hierarchy', 1, 2, 1010)), false);
  assert.equal(Boolean(model.edgeFor('staffing', 1, 3, 990)), true);
  assert.deepEqual(model.segments('hierarchy', 1, 2, 975, 1020), [{ start: 980, end: 1009 }]);
});

test('an inactive parent does not erase an independently attested child institution', () => {
  const atlas = {
    entities: [{ id: 1, type: '机构' }, { id: 2, type: '机构' }],
    timepoints: [point(10, 1, 960, 'activate'), point(11, 1, 983, 'deactivate'), point(20, 2, 960, 'activate')],
    hierarchy: [relation(40, 1, 2, 10, 20, '上下级机构')],
    staffing: [], snapshot_context: { entities: [], timepoints: [], hierarchy: [], staffing: [], transitions: [] },
  };
  const model = makeTimelineModel(atlas);
  assert.equal(model.snapshot(984).entityIds.has(2), false);
  assert.equal(model.ownSnapshot(984).entityIds.has(2), true);
  assert.equal(model.edgeFor('hierarchy', 1, 2, 984), undefined);
  assert.deepEqual(model.presenceSegments(2, 960, 990), [{ start: 960, end: 990 }]);
  assert.deepEqual(model.segments('hierarchy', 1, 2, 960, 990), [{ start: 960, end: 982 }]);
});

test('an undated staff quota clause does not inherit an unrelated endpoint year', () => {
  const undated = {
    ...relation(50, 1, 3, 10, 30, '编制隶属'), staff_type: '监官', staff_quota: 2,
    quotation: '熙宁十年三月罢旧锁钥。布库设监官二人，文臣充。',
  };
  const dated = { ...undated, quotation: '熙宁十年三月置监官二人。' };
  assert.equal(staffQuotaWithoutDate(undated), true);
  assert.equal(staffQuotaWithoutDate(dated), false);
  const atlas = {
    entities: [{ id: 1, type: '机构' }, { id: 3, type: '官职' }],
    timepoints: [point(10, 1, 1077, 'activate'), point(30, 3, 1077, 'activate')],
    hierarchy: [], staffing: [undated],
    snapshot_context: { entities: [], timepoints: [], hierarchy: [], staffing: [], transitions: [] },
  };
  assert.deepEqual(makeTimelineModel(atlas).segments('staffing', 1, 3, 1077, 1090), []);
  assert.deepEqual(makeTimelineModel({ ...atlas, staffing: [dated] }).segments('staffing', 1, 3, 1077, 1090), [{ start: 1077, end: 1090 }]);
});
