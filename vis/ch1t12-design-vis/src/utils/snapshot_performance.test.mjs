import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMomentSnapshot } from './snapshot.js';

function fixture() {
  const point = (id, year, event, extra = {}) => ({ id, year_start: year, year_end: year, time_type: 'exact', event, ...extra });
  return {
    entities: [{ id: 1, title: '本司', type: '机构' }, { id: 2, title: '子库', type: '机构' }, { id: 3, title: '临时机构', type: '机构' }],
    timepoints: {
      1: [point(10, 980, '始置'), point(11, 990, '分为四库', { prev_id: 10 }), point(12, 1005, '废止', { prev_id: 11 })],
      2: [point(20, 990, '始置')],
      3: [point(30, 985, '始置', { attr_category: '临时', year_end: 988 })],
    },
    hierarchyEdges: [{ id: 1, parent: 1, child: 2, states: [{ id: 1, effective_year: 995, subject_timepoint_id: 11, object_timepoint_id: 20 }] }],
    staffEdges: [], evolutionEdges: [], collectiveInstanceEdges: [],
  };
}

test('局部状态跨时刻复用仍处理迟到父端证据、临时期限和逆向查询', () => {
  const data = fixture();
  for (const moment of [990, 995, 985, 1006, 988, 989, 994, 996, 980, 995]) {
    assert.deepEqual(buildMomentSnapshot(data, moment), buildMomentSnapshot(structuredClone(data), moment));
  }
  assert.equal(buildMomentSnapshot(data, 994).entityIds.has(1), false);
  assert.equal(buildMomentSnapshot(data, 995).entityIds.has(1), true);
  assert.equal(buildMomentSnapshot(data, 988).entityIds.has(3), true);
  assert.equal(buildMomentSnapshot(data, 989).entityIds.has(3), false);
});

test('同一实体的事件修订通过新数据对象隔离局部状态缓存', () => {
  const data = fixture();
  assert.equal(buildMomentSnapshot(data, 1006).entityIds.has(1), false);
  const edited = structuredClone(data);
  edited.timepoints[1][2].event = '复置';
  assert.equal(buildMomentSnapshot(edited, 1006).entityIds.has(1), true);
  assert.equal(buildMomentSnapshot(data, 1006).entityIds.has(1), false);
});

test('重复查询不会重新读取实体事件并分类', () => {
  const data = fixture();
  let reads = 0;
  Object.defineProperty(data.entities[0], 'title', { get() { reads += 1; return '本司'; }, enumerable: true });
  buildMomentSnapshot(data, 980);
  const afterColdQuery = reads;
  assert.ok(afterColdQuery > 0);
  for (const moment of [980.1, 981, 982, 980.5]) buildMomentSnapshot(data, moment);
  assert.equal(reads, afterColdQuery);
});
