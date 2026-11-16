import test from 'node:test';
import assert from 'node:assert/strict';
import { createEvolutionSelectionScheduler, isEvolutionDetailHistoryReplacement } from '../../src/views/evolution/scheduling.js';

function harness() {
  const tasks = new Map(), cancelled = new Set(), selections = [];
  let count = 0, selectionWatcher;
  const context = {
    evolutionCase: { value: { rootId: 60 } }, institutionEvolutionActive: { value: true },
    selectedId: { value: 60 }, EVOLUTION_ANIMATION_MS: 750,
    evolutionViewStates: { value: {} }, replaceEvolutionDetailState: false,
    setTimeout: fn => { tasks.set(++count, fn); return count; },
    clearTimeout: id => cancelled.add(id), postEvolutionSelection: () => {},
    watch: (_ref, fn) => { selectionWatcher = fn; },
    selectLinkedEntity: id => { selections.push(id); context.selectedId.value = id; selectionWatcher(); },
  };
  const scheduler = createEvolutionSelectionScheduler({
    getRootId: () => context.evolutionCase.value.rootId,
    isActive: () => context.institutionEvolutionActive.value,
    getSelectedId: () => context.selectedId.value,
    setTimer: context.setTimeout,
    clearTimer: context.clearTimeout,
    apply: (id, rootId) => {
      context.replaceEvolutionDetailState = isEvolutionDetailHistoryReplacement(context.evolutionViewStates.value[rootId], id);
      context.selectLinkedEntity(id);
    },
  });
  context.scheduleEvolutionSelection = scheduler.schedule;
  selectionWatcher = () => { scheduler.cancel(); context.postEvolutionSelection(); };
  return { context, tasks, cancelled, selections, choose: id => { context.selectedId.value = id; selectionWatcher(); } };
}

test('new parent selection cancels delayed iframe selection, including already queued callback', () => {
  const { context, tasks, cancelled, selections, choose } = harness();
  context.scheduleEvolutionSelection(68);
  choose(96);
  assert.equal(cancelled.has(1), true);
  tasks.get(1)(); // Simulate a callback already queued before clearTimeout.
  assert.equal(context.selectedId.value, 96);
  assert.deepEqual(selections, []);
});
test('only the latest click commits and its own watcher does not reschedule', () => {
  const { context, tasks, selections } = harness();
  context.scheduleEvolutionSelection(68);
  context.scheduleEvolutionSelection(96);
  tasks.get(1)(); tasks.get(2)();
  assert.deepEqual(selections, [96]);
  assert.equal(tasks.size, 2);
});
test('cancel, changed root and inactive view reject stale selections', () => {
  for (const change of [c => c.scheduleEvolutionSelection(null), c => { c.evolutionCase.value.rootId = 798; }, c => { c.institutionEvolutionActive.value = false; }]) {
    const { context, tasks, selections } = harness();
    context.scheduleEvolutionSelection(68);
    change(context);
    tasks.get(1)();
    assert.deepEqual(selections, []);
  }
});

test('delayed detail sync replaces the focus action history only for a matching collection', () => {
  const { context, tasks } = harness();
  context.evolutionViewStates.value[60] = { focusIds: [68, 96], focusedId: 96 };
  context.scheduleEvolutionSelection(96); tasks.get(1)();
  assert.equal(context.replaceEvolutionDetailState, true);
  context.evolutionViewStates.value[60].focusedId = 96;
  context.scheduleEvolutionSelection(68); tasks.get(2)();
  assert.equal(context.replaceEvolutionDetailState, false);
});
