import test from 'node:test';
import assert from 'node:assert/strict';
import {buildHierarchyReparentProposal, HierarchyReparentError} from '../../src/domain/hierarchy_reparent.js';

function fixture() {
  const entities = ['三司', '户部', '新上级', '孙级机构'].map((title, index) => ({id: index + 1, title, type: '机构'}));
  const points = entities.map(entity => ({id: entity.id * 10, entity_id: entity.id, time: '咸平六年', time_type: 'exact', year_start: 1003, year_end: 1003, event: '设置', lifecycle_effect: 'activate'}));
  const hierarchyEdges = [
    {id: 101, parent: 1, child: 2, states: [{id: 101, subject_timepoint_id: 10, object_timepoint_id: 20}]},
    {id: 102, parent: 2, child: 4, states: [{id: 102, subject_timepoint_id: 20, object_timepoint_id: 40}]},
  ];
  return {data: {entities, hierarchyEdges, timepoints: Object.fromEntries(points.map(point => [point.entity_id, [point]]))},
    snapshot: {year: 1003, moment: 1003.25, entityIds: new Set([1, 2, 3, 4]), hierarchyEdges,
      currentTimepointByEntity: new Map(points.map(point => [point.entity_id, point]))}};
}
const throwsCode = (fn, code) => assert.throws(fn, error => error instanceof HierarchyReparentError && error.code === code);

test('三司子机构重挂只更换原关系父端，保留子端时间点和截面', () => {
  const {data, snapshot} = fixture();
  const before = JSON.stringify(data);
  const result = buildHierarchyReparentProposal(data, snapshot, 2, 3);
  assert.deepEqual(result, {childId: 2, parentId: 3, oldParentId: 1, relationId: 101,
    subjectTimepointId: 30, objectTimepointId: 20, originalSubjectTimepointId: 10,
    year: 1003, moment: 1003.25, childTitle: '户部', parentTitle: '新上级', oldParentTitle: '三司', originalTime: '咸平六年', newParentTime: '咸平六年'});
  assert.equal(JSON.stringify(data), before);
});

test('自身和隔代后裔不可成为新上级，已有循环遍历也能终止', () => {
  const {data, snapshot} = fixture();
  throwsCode(() => buildHierarchyReparentProposal(data, snapshot, 2, 2), 'CYCLE');
  throwsCode(() => buildHierarchyReparentProposal(data, snapshot, 1, 4), 'CYCLE');
  snapshot.hierarchyEdges.push({id: 103, parent: 4, child: 2, states: [{id: 103, subject_timepoint_id: 40, object_timepoint_id: 20}]});
  assert.equal(buildHierarchyReparentProposal(data, snapshot, 2, 3, {relationId: 101}).parentId, 3);
});

test('缺席、官职、虚拟、虚影及临时ID明确拒绝', () => {
  for (const invalid of [-1, 'ghost:2', 'group:2', '2', 0]) {
    const {data, snapshot} = fixture();
    throwsCode(() => buildHierarchyReparentProposal(data, snapshot, invalid, 3), 'INVALID_ID');
  }
  for (const flag of [{type: '官职'}, {isGhost: true}, {isVirtual: true}]) {
    const {data, snapshot} = fixture();
    Object.assign(data.entities[1], flag);
    throwsCode(() => buildHierarchyReparentProposal(data, snapshot, 2, 3), 'INVALID_ENTITY');
  }
  const {data, snapshot} = fixture();
  snapshot.entityIds.delete(3);
  throwsCode(() => buildHierarchyReparentProposal(data, snapshot, 2, 3), 'INACTIVE_ENTITY');
});

test('没有原关系不创建新关系，选相同上级不产生空修改', () => {
  const {data, snapshot} = fixture();
  throwsCode(() => buildHierarchyReparentProposal(data, snapshot, 3, 1), 'NO_RELATION');
  throwsCode(() => buildHierarchyReparentProposal(data, snapshot, 2, 1), 'UNCHANGED_PARENT');
});

test('多条当前上级关系要求选定，返回原端点供选择', () => {
  const {data, snapshot} = fixture();
  data.hierarchyEdges.push({id: 103, parent: 4, child: 2, states: [{id: 103, subject_timepoint_id: 40, object_timepoint_id: 20}]});
  assert.throws(() => buildHierarchyReparentProposal(data, snapshot, 2, 3), error => {
    assert.equal(error.code, 'AMBIGUOUS_RELATION');
    assert.deepEqual(error.candidates.map(item => item.relationId), [101, 103]);
    return true;
  });
  assert.equal(buildHierarchyReparentProposal(data, snapshot, 2, 3, {relationId: 103}).originalSubjectTimepointId, 40);
  throwsCode(() => buildHierarchyReparentProposal(data, snapshot, 2, 3, {relationId: 999}), 'RELATION_NOT_ACTIVE');
});

test('缺少真实时间点、端点错绑或临时时间点拒绝', () => {
  for (const mutate of [
    ({data}) => {data.timepoints[3][0].id = -30;},
    ({data}) => {data.hierarchyEdges[0].states[0].object_timepoint_id = 40;},
  ]) {
    const input = fixture(); mutate(input);
    throwsCode(() => buildHierarchyReparentProposal(input.data, input.snapshot, 2, 3), 'INVALID_TIMEPOINT');
  }
});

test('原关系960年而当前1080年时使用新父960年的时间点，不套用最新时间点', () => {
  const {data, snapshot} = fixture();
  for (const points of Object.values(data.timepoints)) Object.assign(points[0], {year_start: 960, year_end: 960, time: '建隆元年'});
  const later = {id: 31, entity_id: 3, year_start: 1080, year_end: 1080, time_type: 'exact', time: '元丰三年', event: '一般记载', lifecycle_effect: 'preserve'};
  data.timepoints[3].push(later);
  Object.assign(snapshot, {year: 1080, moment: 1080.9999});
  snapshot.currentTimepointByEntity.set(3, later);
  assert.equal(buildHierarchyReparentProposal(data, snapshot, 2, 3).subjectTimepointId, 30);
  const laterOnly = {...data, timepoints: {...data.timepoints, 3: [later]}};
  throwsCode(() => buildHierarchyReparentProposal(laterOnly, snapshot, 2, 3), 'PARENT_NOT_HISTORICAL');
});

test('父端替换导致纪年区间末年变化时拒绝静默修改', () => {
  const {data, snapshot} = fixture();
  Object.assign(data.timepoints[1][0], {time_type: 'range', year_start: 1003, year_end: 1005});
  throwsCode(() => buildHierarchyReparentProposal(data, snapshot, 2, 3), 'RELATION_TIME_CHANGED');
});

test('core按实体分组的时间点可省略entity_id，但显式冲突必须拒绝', () => {
  const {data, snapshot} = fixture();
  for (const points of Object.values(data.timepoints)) for (const point of points) delete point.entity_id;
  assert.equal(buildHierarchyReparentProposal(data, snapshot, 2, 3).objectTimepointId, 20);
  data.timepoints[2][0].entity_id = 4;
  throwsCode(() => buildHierarchyReparentProposal(data, snapshot, 2, 3), 'INVALID_TIMEPOINT');
});
