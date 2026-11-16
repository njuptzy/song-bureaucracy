import { attachStepModules } from '../../src/utils/fixtures/step_harness.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {focusFacts, diffFocusFacts} from '../../src/domain/intra_year_stages.js';

const snapshot = (children) => ({
  entityIds: new Set([1, ...children]),
  hierarchyEdges: children.map(child => ({parent: 1, child})), staffEdges: [],
});

function harness(initial) {
  const state = {
    moveArrows: { clearFocus() {} },
    ghostDetailSelection: {value: null},
    currentSnapshot: {value: initial}, navigationStep: {value: {old: true}},
    stepReveal: {value: null}, stepRevealBase: null, focus: 1, reveals: [],
    stepDetailsOpen: {value: false},
    stepRelationInstitutions: () => [],
    expandedHierarchyPath: [99], expandedInstitutionGroupIds: ['old'],
    expandedDetailId: {value: 99}, inlineDetailOfficialId: {value: 100},
    stepVisibleEntityIds: null,
    lastExpandedHierarchyId: 99, lastExpandedInstitutionGroupId: 'old',
    observedEntityId() { return state.focus; },
    observedFactsAt: focusFacts, diffFocusFacts,
    captureHierarchyExpansion: () => ({}), restoreExpansionKeepingPan() {},
    currentStepChangeInfo() { throw new Error('不得复用目标年份的旧变化'); },
    hasFocusChanges: changes => Object.values(changes).some(list => list.length),
    revealStepChanges(changes) {
      assert.equal(state.expandedHierarchyPath.length, 0);
      assert.equal(state.expandedInstitutionGroupIds.length, 0);
      state.expandedHierarchyPath = [1];
      state.reveals.push(changes);
    }, revealObservedGhost() {},
  };
  state.hierarchyExpansion = {};
  for (const key of ['expandedHierarchyPath', 'expandedInstitutionGroupIds', 'lastExpandedHierarchyId', 'lastExpandedInstitutionGroupId']) {
    Object.defineProperty(state.hierarchyExpansion, key, {enumerable: true, get: () => state[key], set: value => {state[key] = value;}});
  }
  attachStepModules(state, ['prepareStepReveal', 'applyStepReveal']);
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
