import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
import {focusFacts, diffFocusFacts} from './intra_year_stages.js';

const canvas = readFileSync(new URL('../components/DesignTemplateCanvas.vue', import.meta.url), 'utf8');
const source = canvas.slice(canvas.indexOf('function prepareStepReveal()'), canvas.indexOf('// 观察机构此时不存在：'));
const snapshot = (children) => ({
  entityIds: new Set([1, ...children]),
  hierarchyEdges: children.map(child => ({parent: 1, child})), staffEdges: [],
});

function harness(initial) {
  const state = {
    ghostDetailSelection: {value: null},
    currentSnapshot: {value: initial}, navigationStep: {value: {old: true}},
    stepReveal: {value: null}, stepRevealBase: null, focus: 1, reveals: [],
    stepDetailsOpen: {value: false},
    stepRelationInstitutions: () => [],
    expandedHierarchyPath: [99], expandedInstitutionGroupIds: ['old'], expandedSubordinateGroupIds: ['old-child'],
    expandedDetailId: {value: 99}, inlineDetailOfficialId: {value: 100},
    stepVisibleEntityIds: null,
    lastExpandedHierarchyId: 99, lastExpandedInstitutionGroupId: 'old', lastExpandedSubordinateGroupId: 'old-child',
    observedEntityId() { return state.focus; },
    observedFactsAt: focusFacts, diffFocusFacts,
    captureHierarchyExpansion: () => ({}), restoreExpansionKeepingPan() {},
    currentStepChangeInfo() { throw new Error('不得复用目标年份的旧变化'); },
    hasFocusChanges: changes => Object.values(changes).some(list => list.length),
    revealStepChanges(changes) {
      assert.equal(state.expandedHierarchyPath.length, 0);
      assert.equal(state.expandedInstitutionGroupIds.length, 0);
      assert.equal(state.expandedSubordinateGroupIds.length, 0);
      state.expandedHierarchyPath = [1];
      state.reveals.push(changes);
    }, revealObservedGhost() {},
  };
  runInNewContext(source, state);
  return state;
}

test('后退仅比较刚离开的快照，并固定操作前焦点', () => {
  const state = harness(snapshot([2, 3]));
  const reveal = state.prepareStepReveal();
  state.currentSnapshot.value = snapshot([2]);
  state.focus = 9;
  reveal();
  assert.deepEqual(state.stepReveal.value.changes.childrenRemoved, [3]);
  assert.deepEqual(state.stepReveal.value.changes.childrenAdded, []);
  assert.equal(state.navigationStep.value, null);
});

test('跨到无变化年份保留空差异，不再展示目标年份的历史变化', () => {
  const state = harness(snapshot([2]));
  const reveal = state.prepareStepReveal();
  state.currentSnapshot.value = snapshot([2]);
  reveal();
  assert.ok(state.stepReveal.value);
  assert.equal(state.hasFocusChanges(state.stepReveal.value.changes), false);
  assert.equal(state.reveals.length, 1);
  assert.deepEqual([...state.stepVisibleEntityIds], [1]);
  assert.equal(state.expandedDetailId.value, null);
});
