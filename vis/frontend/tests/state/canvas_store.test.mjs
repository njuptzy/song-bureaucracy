import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvasStore } from '../../src/state/canvas_store.js';

test('restoring canvas intent preserves explicit false/zero and copies mutable input', () => {
 const saved = { selectedRange: [960, 970], selectedId: 0, rowCollapseEnabled: false,
  showVirtualNodes: false, timelineSelectionActive: false, observedId: 9,
  intraYearMoment: 960.5 };
 const state = createCanvasStore(saved);
 assert.equal(state.selectedId.value, 0);
 assert.equal(state.rowCollapseEnabled.value, false);
 assert.equal(state.showVirtualNodes.value, false);
 assert.equal(state.timelineSelectionActive.value, false);
 assert.equal(state.intraYearAnchorId.value, 9);
 assert.equal(state.intraYearMoment.value, 960.5);
 state.selectedRange.value[0] = 980;
 assert.deepEqual(saved.selectedRange, [960, 970]);
 assert.deepEqual(state.pendingRange.value, [960, 970]);
});
test('multiple canvases share no selection state', () => {
 const a = createCanvasStore(), b = createCanvasStore();
 a.selectedId.value = 7;
 a.stepReveal.value = { prefix: 'test' };
 assert.equal(b.selectedId.value, null);
 assert.equal(b.stepReveal.value, null);
});
