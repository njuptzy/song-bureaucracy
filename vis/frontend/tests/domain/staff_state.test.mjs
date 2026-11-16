import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMomentSnapshot } from '../../src/domain/snapshot.js';
import { staffEdgeStateOf, weakerState } from '../../src/domain/staff_state.js';

const point = (id, entityId, year, extra = {}) => ({ id, entity_id: entityId, time: `${year}年`, raw_time: `${year}年`,
  year_start: year, year_end: year, time_type: 'exact', event: '存续记载', event_type: 'record', lifecycle_effect: 'preserve', ...extra });
const staff = (id, org, official, source, target) => ({ id, org, official, staff_quota: 2, staff_type: '官', periods: [],
  states: [{ id, subject_timepoint_id: source, object_timepoint_id: target }] });

function fixture() {
  return {
    entities: [{ id: 1, title: '甲司', type: '机构' }, { id: 2, title: '判官', type: '官职' },
      { id: 3, title: '乙司', type: '机构' }, { id: 4, title: '甲司使', type: '官职' }, { id: 5, title: '甲司主簿', type: '官职' }],
    timepoints: {
      1: [point(11, 1, 1000, { event_type: 'establish', lifecycle_effect: 'activate' }), point(12, 1, 1120)],
      2: [point(21, 2, 1000), point(22, 2, 1090)],
      3: [point(31, 3, 1000, { event_type: 'establish', lifecycle_effect: 'activate' }), point(32, 3, 1090)],
      4: [point(41, 4, 1000), point(42, 4, 1080)],
      5: [point(51, 5, 1000, { time: '前期', year_end: 1010, time_type: 'bounded' }), point(52, 5, 1080)],
    },
    hierarchyEdges: [], evolutionEdges: [], collectiveEntityIds: [], collectiveInstanceEdges: [], changeRelations: [],
    staffEdges: [staff(101, 1, 2, 11, 21), staff(102, 3, 2, 32, 22), staff(103, 1, 4, 11, 41), staff(104, 1, 5, 11, 51)],
  };
}
const stateAt = (data, year, org, official) => {
  const snapshot = buildMomentSnapshot(data, year);
  const edge = snapshot.staffEdges.find((item) => item.org === org && item.official === official);
  return edge ? staffEdgeStateOf(data, snapshot, edge) : null;
};

test('四级状态取较弱者', () => {
  assert.equal(weakerState('certain', 'presumed'), 'presumed');
  assert.equal(weakerState('presumed', 'possible'), 'possible');
  assert.equal(weakerState('possible', 'weak'), 'weak');
  assert.equal(weakerState(null, 'possible'), 'possible');
});

test('通用官职看本机构这条编制自己的记载：此后推定，超过 30 年弱推定', () => {
  const data = fixture();
  assert.equal(stateAt(data, 1000, 1, 2), 'certain');
  // 判官本身到 1090 年仍有记载，但甲司判官只在 1000 年记过一次。
  assert.equal(stateAt(data, 1020, 1, 2), 'presumed');
  assert.equal(stateAt(data, 1040, 1, 2), 'weak');
});

test('专属官职以官职本身的存续为准', () => {
  const data = fixture();
  assert.equal(stateAt(data, 1040, 1, 4), 'certain');
  assert.equal(stateAt(data, 1081, 1, 4), 'presumed');
  // 跨过元丰改制即弱推定。
  assert.equal(stateAt(data, 1100, 1, 4), 'weak');
});

test('编制关系时间为模糊时期时，到区间终点前为可能', () => {
  const data = fixture();
  assert.equal(stateAt(data, 1005, 1, 5), 'possible');
  assert.equal(stateAt(data, 1040, 1, 5), 'certain');
});
