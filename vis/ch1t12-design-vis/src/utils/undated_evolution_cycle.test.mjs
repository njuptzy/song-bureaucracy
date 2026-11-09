import assert from 'node:assert/strict';
import test from 'node:test';
import { buildYearSnapshot } from './snapshot.js';
import { buildYearSnapshot as buildLegacySnapshot } from '../../../song-bureaucracy-visualization-v2/src/utils/snapshot.js';
import { buildInstitutionSkeleton } from '../../scripts/build_institution_direct.mjs';

function fixture() {
  const point = (id, entity_id, year, event_type, lifecycle_effect) => ({
    id, entity_id, year_start: year, year_end: year,
    time_type: year == null ? 'undated' : 'exact', time: year == null ? '南宋' : `${year}年`,
    event: event_type === 'rename' ? '改名' : '始置', event_type, lifecycle_effect,
    prev_id: null, quotation: '测试证据',
  });
  const timepoints = {
    1: [point(10, 1, 1082, 'establish', 'activate'), point(11, 1, 1112, 'rename', 'deactivate'), point(12, 1, null, 'rename', 'preserve')],
    2: [point(20, 2, 1112, 'rename', 'preserve'), point(21, 2, 1120, 'rename', 'deactivate')],
    3: [point(30, 3, 1120, 'rename', 'preserve'), point(31, 3, null, 'rename', 'deactivate')],
  };
  const edge = (id, source, target, a, b) => ({ id, source, target, periods: [], states: [{ id, subject_timepoint_id: a, object_timepoint_id: b }] });
  return { entities: [1, 2, 3].map(id => ({ id, title: `名称${id}`, type: '机构' })), timepoints,
    evolutionEdges: [edge(1, 1, 2, 11, 20), edge(2, 2, 3, 21, 30), edge(3, 3, 1, 31, 12)],
    hierarchyEdges: [], staffEdges: [], collectiveInstanceEdges: [], collectiveEntityIds: [], changeRelations: [] };
}

function legacy(core) {
  return { entities: core.entities, events: Object.values(core.timepoints).flat().map(p => ({ ...p,
    entityId: p.entity_id, yearStart: p.year_start, yearEnd: p.year_end, timeType: p.time_type,
    eventType: p.event_type, lifecycleEffect: p.lifecycle_effect,
  })), relations: core.evolutionEdges.map(e => ({ id: e.id, type: '前后演变',
    subjectEntityId: e.source, objectEntityId: e.target,
    subjectId: e.states[0].subject_timepoint_id, objectId: e.states[0].object_timepoint_id,
  })) };
}

for (const [name, snapshot] of [
  ['主前端', (core, year) => buildYearSnapshot(core, year)],
  ['旧版前端', (core, year) => buildLegacySnapshot(legacy(core), year)],
]) test(`${name}：未定年复名不能提前删除未来后继或提前复活原名`, () => {
  const core = fixture();
  for (const [year, ids] of [[1111, [1]], [1112, [2]], [1119, [2]], [1120, [3]], [1121, [3]]]) {
    assert.deepEqual([...snapshot(core, year).entityIds], ids, `${year}`);
  }
});

test('通用机构沿革保留末次有纪年改名后的根机构区间', () => {
  const out = buildInstitutionSkeleton(fixture(), 1);
  assert.deepEqual(out.meta.case.rootIdentityIds, [1, 2, 3]);
  const last = out.orgs.find(org => org.id === 3);
  assert.equal(last.displayOmission, null);
  assert.ok(last.intervals.some(span => span.start === 1120 && span.end > 1120));
});
