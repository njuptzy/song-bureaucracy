import test from 'node:test';
import assert from 'node:assert/strict';
import { updateFocusSelection } from '../../src/institution-evolution/focus_selection.js';

test('plain selection replaces the set and repeated plain selection stays selected', () => {
  assert.deepEqual(updateFocusSelection({ ids: [1, 2], activeId: 2 }, 1), { ids: [1], activeId: 1 });
  assert.deepEqual(updateFocusSelection({ ids: [1], activeId: 1 }, 1), { ids: [1], activeId: 1 });
});
test('toggle adds, removes, and falls back only when removing the active member', () => {
  let state = updateFocusSelection({ ids: [1], activeId: 1 }, 2, { toggle: true });
  assert.deepEqual(state, { ids: [1, 2], activeId: 2 });
  assert.deepEqual(updateFocusSelection(state, 1, { toggle: true }), { ids: [2], activeId: 2 });
  state = updateFocusSelection(state, 2, { toggle: true });
  assert.deepEqual(state, { ids: [1], activeId: 1 });
  assert.deepEqual(updateFocusSelection(state, 1, { toggle: true }), { ids: [], activeId: null });
});
test('chip detail selection preserves membership and can reveal a new member', () => {
  const state = { ids: [1, 2], activeId: 2 };
  assert.deepEqual(updateFocusSelection(state, 1, { preserve: true }), { ids: [1, 2], activeId: 1 });
  assert.deepEqual(updateFocusSelection(state, 3, { preserve: true }), { ids: [1, 2, 3], activeId: 3 });
  assert.deepEqual(state, { ids: [1, 2], activeId: 2 });
});
test('null clears focus, malformed IDs are ignored, and membership stays unique', () => {
  assert.deepEqual(updateFocusSelection({ ids: [2, 1, 2, null, '3', -1], activeId: 99 }, 3, { preserve: true }),
    { ids: [2, 1, 3], activeId: 3 });
  assert.deepEqual(updateFocusSelection({ ids: new Set([1, 2]), activeId: 2 }, NaN), { ids: [1, 2], activeId: 2 });
  assert.deepEqual(updateFocusSelection({ ids: [1, 2], activeId: 2 }, null, { preserve: true }), { ids: [], activeId: null });
});
