import assert from 'node:assert/strict';
import test from 'node:test';
import { createCompositionModel } from '../../src/domain/composition.js';

function fixture() {
  const state = {
    data: { staffEdges: [] }, snapshot: null, reveal: null, observed: 1,
    index: { entityMap: new Map([[10, { title: '官甲', type: '官职' }], [11, { title: '官乙', type: '官职' }],
      [12, { title: '空额', type: '机构' }], [13, { title: '  ', type: '官职' }]]), timepointRowById: new Map() },
  };
  return { state, model: createCompositionModel({ getData: () => state.data, getIndex: () => state.index,
    getSnapshot: () => state.snapshot, getStepReveal: () => state.reveal, getObservedEntityId: () => state.observed }) };
}
test('one valid officer makes one spine; quota-bearing duplicate wins without changing source', () => {
  const { state, model } = fixture();
  state.data.staffEdges = [{ org: 1, official: 10 }, { org: 1, official: 10, staff_quota: 2 },
    { org: 1, official: 12 }, { org: 1, official: 13 }, { org: 2, official: 11 }];
  const before = JSON.stringify(state.data);
  assert.deepEqual(model.displayStaffFor(1), [state.data.staffEdges[1]]);
  assert.equal(JSON.stringify(state.data), before);
  state.data = { staffEdges: [{ org: 1, official: 11, staff_quota: 3 }] };
  assert.equal(model.displayStaffFor(1)[0].official, 11, 'replaced datasets cannot leave stale indexes in a closure');
});
test('relation endpoints unfold only their owning institution and closed cards stay closed', () => {
  const { state, model } = fixture();
  state.snapshot = { staffEdges: [{ org: 1, official: 10 }, { org: 2, official: 11 }] };
  state.reveal = { changes: { staffAdded: [], staffRemoved: [], staffChanged: [],
    descendantStaffChanges: [], relationChanges: [{ source: 10, target: 999 }] } };
  assert.deepEqual([...model.stepCompositionOfficials(1)], [10]);
  assert.deepEqual([...model.stepCompositionOfficials(2)], []);
  state.reveal.closedCompositionIds = [1];
  assert.deepEqual([...model.stepCompositionOfficials(1)], []);
});
test('future staffing preserves the controlling endpoint date and never invents a current quota', () => {
  const { state, model } = fixture();
  state.index.timepointRowById = new Map([[1, { year_start: 1000, year_end: 1000, time_type: 'exact' }],
    [2, { year_start: 1100, year_end: 1100, time_type: 'exact' }]]);
  const edge = { org: 1, official: 10, staff_quota: 2,
    states: [{ subject_timepoint_id: 1, object_timepoint_id: 2 }] };
  state.data.staffEdges = [edge];
  state.snapshot = { year: 1050, moment: 1050.99, staffEdges: [] };
  assert.equal(model.staffEdgeMomentInfo(edge).timepoint, state.index.timepointRowById.get(2));
  const result = model.displayStaffFor(1);
  assert.equal(result.length, 1);
  assert.equal(result[0].deferredYear, 1100);
  assert.equal(result[0].deferredSuffix, '年始见');
  assert.equal(state.snapshot.staffEdges.length, 0);
});
