import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../components/DesignTemplateCanvas.vue', import.meta.url), 'utf8');
function harness() {
  const tasks = new Map(), cancelled = new Set(), selections = [];
  let count = 0, selectionWatcher;
  const context = {
    sansiCase: { value: { rootId: 60 } }, sansiActive: { value: true },
    selectedId: { value: 60 }, SANSI_ANIMATION_MS: 750,
    sansiViewStates: { value: {} }, replaceSansiDetailState: false,
    setTimeout: fn => { tasks.set(++count, fn); return count; },
    clearTimeout: id => cancelled.add(id), postSansiSelection: () => {},
    watch: (_ref, fn) => { selectionWatcher = fn; },
    selectLinkedEntity: id => { selections.push(id); context.selectedId.value = id; selectionWatcher(); },
  };
  vm.createContext(context);
  vm.runInContext(source.slice(source.indexOf('let sansiSelectTimer = 0;'), source.indexOf('let sansiLastSent;')), context);
  const watchStart = source.indexOf('watch(selectedId, () => {\n  // 左栏搜索');
  vm.runInContext(source.slice(watchStart, source.indexOf('watch(() => props.modelResult', watchStart)), context);
  return { context, tasks, cancelled, selections, choose: id => { context.selectedId.value = id; selectionWatcher(); } };
}

test('new parent selection cancels delayed iframe selection, including already queued callback', () => {
  const { context, tasks, cancelled, selections, choose } = harness();
  context.scheduleSansiSelection(68);
  choose(96);
  assert.equal(cancelled.has(1), true);
  tasks.get(1)(); // Simulate a callback already queued before clearTimeout.
  assert.equal(context.selectedId.value, 96);
  assert.deepEqual(selections, []);
});
test('only the latest click commits and its own watcher does not reschedule', () => {
  const { context, tasks, selections } = harness();
  context.scheduleSansiSelection(68);
  context.scheduleSansiSelection(96);
  tasks.get(1)(); tasks.get(2)();
  assert.deepEqual(selections, [96]);
  assert.equal(tasks.size, 2);
});
test('cancel, changed root and inactive view reject stale selections', () => {
  for (const change of [c => c.scheduleSansiSelection(null), c => { c.sansiCase.value.rootId = 798; }, c => { c.sansiActive.value = false; }]) {
    const { context, tasks, selections } = harness();
    context.scheduleSansiSelection(68);
    change(context);
    tasks.get(1)();
    assert.deepEqual(selections, []);
  }
});

test('delayed detail sync replaces the focus action history only for a matching collection', () => {
  const { context, tasks } = harness();
  context.sansiViewStates.value[60] = { focusIds: [68, 96], focusedId: 96 };
  context.scheduleSansiSelection(96); tasks.get(1)();
  assert.equal(context.replaceSansiDetailState, true);
  context.sansiViewStates.value[60].focusedId = 96;
  context.scheduleSansiSelection(68); tasks.get(2)();
  assert.equal(context.replaceSansiDetailState, false);
});
