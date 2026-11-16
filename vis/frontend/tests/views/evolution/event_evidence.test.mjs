import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveEvolutionEventFocus, evolutionEventEntityIds, timepointOwner, relationIdsAtTimepoint } from '../../../src/views/evolution/event_evidence.js';
const dataset = {
  timepoints: {
    1: [{ id: 10, year_start: 1082, raw_time: '元丰五年三月' }, { id: 11, year_start: 1082, raw_time: '元丰五年四月' }, { id: 12, year_start: 1083, raw_time: '元丰六年' }],
    2: [{ id: 20, year_start: 1082, raw_time: '元丰五年三月' }],
    3: [{ id: 30, year_start: 1090, raw_time: '元祐五年' }, { id: 'tmp:new', year_start: null }],
  },
  timelineRelations: [{ id: 100, subject_id: 10, object_id: 20 }, { id: 101, subject_id: 12, object_id: 30 }],
};
test('explicit institution record is not expanded to all records in the same year', () => {
  const focus = resolveEvolutionEventFocus(dataset, { entityId: 1, year: 1082, timepointIds: [11], relationIds: [] });
  assert.deepEqual(focus.ids, [11]);
  assert.deepEqual(focus.primary, ['11']);
});
test('staff event selects same-date institution evidence and retains staff as primary', () => {
  const focus = resolveEvolutionEventFocus(dataset, { entityId: 1, year: 1082, timepointIds: [20] });
  assert.deepEqual(focus.ids, [10]);
  assert.deepEqual(focus.others, [{ id: 20, owner: 2 }]);
  assert.deepEqual(focus.primary, ['20']);
  assert.deepEqual(evolutionEventEntityIds(dataset, focus), [1, 2]);
});
test('relation evidence retains nearby staff facts and excludes distant-year related facts', () => {
  const focus = resolveEvolutionEventFocus(dataset, { entityId: 1, year: 1082, relationIds: [100, 101] });
  assert.deepEqual(focus.ids, [10]);
  assert.deepEqual(focus.others, [{ id: 20, owner: 2 }]);
  assert.deepEqual(focus.primary, ['20']);
});
test('missing evidence remains missing; ownership lookup supports draft string IDs', () => {
  assert.equal(resolveEvolutionEventFocus(dataset, { entityId: 99, year: 1082 }), null);
  assert.equal(timepointOwner(dataset, 'tmp:new'), '3');
  assert.deepEqual(relationIdsAtTimepoint(dataset, 20), [100]);
});
