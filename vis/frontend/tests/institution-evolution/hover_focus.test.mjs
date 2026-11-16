import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../src/institution-evolution/ribbon_overlays.js', import.meta.url), 'utf8');
const start = source.indexOf('  const focusWithLinks =');
const end = source.indexOf('\n  // 存在状态与层级图一致', start);

function harness(selected = null, ids = []) {
  const calls = [];
  const layer = { remove() {}, selectAll() { return this; } };
  const context = vm.createContext({
    clearTimeout: id => calls.push(['cancel', id]), reorderTimer: 7, pendingReorder: true,
    externalLayer: layer, root: { select: () => layer }, clearHoverLinks() {},
    sideState: { selected, focusIds: new Set(ids) },
    hovering: true, focusKeep: new Set(ids), farLinks: [],
    reorderRows: id => { calls.push(['reorder', id]); return true; },
    focusOrg: id => calls.push(['focus', id]),
    drawFocusMarks: id => calls.push(['marks', id]),
  });
  vm.runInContext(source.slice(start, end), context);
  return { context, calls, run: code => vm.runInContext(code, context) };
}

test('moving from an institution to staff cancels the previous delayed reorder and draws the current owner', () => {
  const h = harness();
  h.run('focusWithLinks(9, {reorder: false})');
  assert.deepEqual(h.calls, [['cancel', 7], ['focus', 9], ['marks', 9]]);
  assert.equal(h.context.pendingReorder, false);
});

test('temporary hover and restoration preserve multi-selection and its fixed layout', () => {
  const h = harness(2, [2, 4]);
  h.run('focusWithLinks(9); restSelection()');
  assert.deepEqual(h.calls.filter(call => call[0] === 'focus'), [['focus', 9], ['focus', 2]]);
  assert.equal(h.calls.some(call => call[0] === 'reorder'), false);
  assert.deepEqual([...h.context.sideState.focusIds], [2, 4]);
  assert.equal(h.context.hovering, false);
});

test('restore reads the current selection and cancels old queued work', () => {
  const h = harness(2, [2]);
  h.context.sideState.selected = 4;
  h.context.sideState.focusIds = new Set([4]);
  h.run('restSelection()');
  assert.deepEqual(h.calls, [['cancel', 7], ['reorder', 4], ['focus', 4]]);
});
