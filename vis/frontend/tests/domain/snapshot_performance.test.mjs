import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMomentSnapshot } from '../../src/domain/snapshot.js';

function fixture() {
  const point = (id, year, event, extra = {}) => ({ id, year_start: year, year_end: year, time_type: 'exact', event, ...extra });
  return {
    entities: [{ id: 1, title: '本司', type: '机构' }, { id: 2, title: '子库', type: '机构' }, { id: 3, title: '临时机构', type: '机构' }],
    timepoints: {
      1: [
        point(10, 980, '始置', { lifecycle_effect: 'activate' }),
        point(11, 990, '分为四库', { prev_id: 10, event_type: 'split', lifecycle_effect: 'deactivate' }),
        point(12, 1005, '废止', { prev_id: 11, lifecycle_effect: 'deactivate' }),
      ],
      2: [point(20, 990, '始置', { lifecycle_effect: 'activate' })],
      3: [point(30, 985, '始置', { attr_category: '临时', year_end: 988, lifecycle_effect: 'activate' })],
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
  Object.assign(edited.timepoints[1][2], { event: '复置', lifecycle_effect: 'activate' });
  assert.equal(buildMomentSnapshot(edited, 1006).entityIds.has(1), true);
  assert.equal(buildMomentSnapshot(data, 1006).entityIds.has(1), false);
});

test('重复查询不会重新读取实体事件并分类', () => {
  const data = fixture();
  let reads = 0;
  Object.defineProperty(data.timepoints[1][0], 'lifecycle_effect', { get() { reads += 1; return 'activate'; }, enumerable: true });
  buildMomentSnapshot(data, 980);
  const afterColdQuery = reads;
  assert.ok(afterColdQuery > 0);
  for (const moment of [980.1, 981, 982, 980.5]) buildMomentSnapshot(data, moment);
  assert.equal(reads, afterColdQuery);
});

test('关系有效时刻只索引一次，跨年查询不重新遍历原始关系状态', () => {
  const data = fixture();
  let reads = 0;
  Object.defineProperty(data.hierarchyEdges[0].states[0], 'effective_year', {
    get() { reads += 1; return 995; }, enumerable: true,
  });
  buildMomentSnapshot(data, 980);
  const initialReads = reads;
  assert.ok(initialReads > 0);
  for (const moment of [995, 981, 1006, 996, 980]) buildMomentSnapshot(data, moment);
  assert.equal(reads, initialReads);
});

test('关系索引保留乱序状态的首次可见顺序及同刻去重，逆向查询不污染结果', () => {
  const data = {
    entities: [1, 2, 3, 4].map(id => ({ id, title: `机构${id}`, type: '机构' })),
    timepoints: Object.fromEntries([1, 2, 3, 4].map(id => [id, [{
      id, year_start: 960, year_end: 960, time_type: 'exact', event: '始置',
    }]])),
    hierarchyEdges: [
      { id: 1, parent: 1, child: 2, states: [{ id: 11, effective_year: 990 }] },
      { id: 2, parent: 1, child: 3, periods: [{ start: 970, end: 971 }] },
      { id: 3, parent: 4, child: 2, states: [{ id: 30, effective_year: 975 }, { id: 31, effective_year: 995 }, { id: 32, effective_year: 995 }] },
    ],
    staffEdges: [], evolutionEdges: [], collectiveInstanceEdges: [],
  };
  const edgesAt = moment => buildMomentSnapshot(data, moment).hierarchyEdges.map(edge => [edge.id, edge.parent, edge.child]);
  assert.deepEqual(edgesAt(980), [[2, 1, 3], [30, 4, 2]]);
  assert.deepEqual(edgesAt(990), [[11, 1, 2], [2, 1, 3]]);
  assert.deepEqual(edgesAt(995), [[32, 4, 2], [2, 1, 3]]);
  const snapshot = buildMomentSnapshot(data, 995);
  snapshot.hierarchyEdges[0].parent = 999;
  assert.deepEqual(edgesAt(995), [[32, 4, 2], [2, 1, 3]]);
  assert.deepEqual(edgesAt(980), [[2, 1, 3], [30, 4, 2]]);
});
