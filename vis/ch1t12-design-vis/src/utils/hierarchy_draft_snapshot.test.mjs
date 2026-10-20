import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { computed, shallowReactive, toRaw } from 'vue';
import { buildYearSnapshot } from './snapshot.js';
import { applyRevisionPreview } from './revision_patch.js';
import { navigationDataIdentity, inheritNavigationDataIdentity } from './navigation_data_identity.js';

test('保存、撤销草稿即刻切换快照；不依赖post watcher且保留纯证据缓存', () => {
  const data = {
    entities: [1, 2, 3].map(id => ({id, title: `机构${id}`, type: '机构'})),
    timepoints: Object.fromEntries([1, 2, 3].map(id => [id, [{id: id * 10, time: '960年',
      year_start: 960, year_end: 960, time_type: 'exact', event: '设置', lifecycle_effect: 'activate'}]])),
    hierarchyEdges: [{id: 1, parent: 1, child: 2, periods: [{start: 960, end: 960, time_type: 'exact'}],
      states: [{id: 1, subject_timepoint_id: 10, object_timepoint_id: 20}]}],
  };
  const props = shallowReactive({data});
  const source = readFileSync(new URL('../components/DesignTemplateCanvas.vue', import.meta.url), 'utf8');
  let builds = 0;
  const context = vm.createContext({props, toRaw, navigationDataIdentity,
    yearSnapshotDataIdentity: null, yearSnapshotCache: new Map(),
    buildYearSnapshot: (...args) => { builds++; return buildYearSnapshot(...args); },
  });
  vm.runInContext(source.match(/function yearSnapshot\(year\) \{[^]*?\n\}/)[0], context);
  const snapshot = computed(() => context.yearSnapshot(960));
  assert.equal(snapshot.value.hierarchyEdges[0].parent, 1);
  assert.equal(snapshot.value.hierarchyEdges[0].parent, 1);
  const patch = {patch: {relationships: {upsert: [{id: 1, subject_id: 30, object_id: 20, relation_type: '上下级机构'}], delete: []}}};
  props.data = applyRevisionPreview(data, patch);
  assert.equal(snapshot.value.hierarchyEdges[0].parent, 3, '清拖动预览前必须已读到草稿上级');
  assert.equal(builds, 2);
  props.data = inheritNavigationDataIdentity(props.data, {...props.data, detailUpdateEntityId: 2});
  assert.equal(snapshot.value.hierarchyEdges[0].parent, 3);
  assert.equal(builds, 2, '只加载证据无需重新构建结构快照');
  props.data = data;
  assert.equal(snapshot.value.hierarchyEdges[0].parent, 1, '撤销草稿也必须立即还原');
  assert.equal(builds, 3);
});
