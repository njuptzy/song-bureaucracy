import assert from 'node:assert/strict';
import test from 'node:test';
import { createHierarchyQueries } from '../../src/domain/hierarchy_queries.js';
import { createHierarchyForest } from '../../src/domain/hierarchy_forest.js';

function fixture() {
  const entities = [1, 2, 3].map(id => ({id, type: '机构', title: `机构${id}`, category: '中央机构'}));
  const index = {entityMap: new Map(entities.map(e => [e.id, e])), collectiveEntityIds: new Set(), seatEntityIds: new Set(), institutionGroupNames: {}};
  let edges = [{parent: 1, child: 2}, {parent: 2, child: 3}];
  const queries = createHierarchyQueries({getData: () => ({entities}), getIndex: () => index,
    getSnapshot: () => ({entityIds: new Set([1,2,3])}), getEdges: () => edges});
  return {queries, index, setEdges(value) {edges = value;}};
}
test('查询缓存随关系和过滤集合更新，统称不成为真实根机构', () => {
  const f = fixture();
  assert.deepEqual(f.queries.hierarchyRootEntities('中央机构').map(e => e.id), [1]);
  f.setEdges([{parent: 1, child: 3}]);
  assert.deepEqual(f.queries.childrenFor(1).map(e => e.child), [3]);
  assert.deepEqual(f.queries.hierarchyRootEntities('中央机构').map(e => e.id), [1,2]);
  f.index.collectiveEntityIds = new Set([2]);
  assert.deepEqual(f.queries.hierarchyRootEntities('中央机构').map(e => e.id), [1]);
});
test('树构建阻止环路，且不改写展开输入', () => {
  const f = fixture(); f.setEdges([{parent: 1, child: 2}, {parent: 2, child: 1}]);
  const expansion = {expandedHierarchyPath: [1,2], expandedInstitutionGroupIds: [], collapsedHierarchyIds: new Set()};
  const forest = createHierarchyForest({queries:f.queries, expansion, getIndex: () => f.index,
    getSelection: () => ({showVirtualNodes: true}), getGhostPlan: () => null,
    ghostTreeNode: () => null, collapseRowChildren: (_, nodes) => nodes});
  assert.deepEqual(forest.hierarchyTreeData(1).children[0].children, []);
  const result = forest.categoryForestData('中央机构');
  assert.notEqual(result.expansion, expansion);
  assert.deepEqual(expansion.expandedInstitutionGroupIds, []);
});
