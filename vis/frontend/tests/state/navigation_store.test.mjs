import assert from 'node:assert/strict';
import test from 'node:test';
import { createNavigationStore } from '../../src/state/navigation_store.js';
import { readCanvasRoute, canvasRouteURL, initialCanvasRouteState, replaceCanvasRoute } from '../../src/state/route.js';
test('first emitted snapshot establishes baseline; changes are cloned and bounded', () => {
  const persisted = [];
  const store = createNavigationStore(null, { persist: value => persisted.push(value), limit: 2 });
  store.accept({ selectedId: 1 });
  assert.equal(store.canUndo.value, false);
  store.accept({ selectedId: 2 });
  store.accept({ selectedId: 3 });
  store.accept({ selectedId: 4 });
  assert.deepEqual(store.history.value, [{ selectedId: 2 }, { selectedId: 3 }]);
  store.accept({ selectedId: 4 });
  assert.equal(store.history.value.length, 2);
  assert.equal(persisted.length, 5);
});
test('undo restores once and view synchronization does not add a duplicate', () => {
  const store = createNavigationStore(null, { persist() {} });
  store.accept({ selectedId: 1 }); store.accept({ selectedId: 2 });
  assert.equal(store.undo(value => store.accept(value)), true);
  assert.equal(store.state.value.selectedId, 1);
  assert.equal(store.canUndo.value, false);
  store.accept({ selectedId: 3 });
  assert.deepEqual(store.history.value, [{ selectedId: 1 }]);
});
test('asynchronous restoration and replace do not create extra history entries', () => {
  const store = createNavigationStore(null, { persist() {} });
  store.accept({ selectedId: 1 }); store.accept({ selectedId: 2 });
  let restored;
  store.undo(value => { restored = value; });
  store.accept({ ...restored, normalized: true });
  store.accept({ selectedId: 3 }, { replace: true });
  assert.equal(store.history.value.length, 0);
  assert.equal(store.undo(() => {}), false);
});
test('route preserves unrelated query/hash and removes obsolete navigation aliases', () => {
  assert.deepEqual(readCanvasRoute('?view=institution-evolution&entity=847'), { view: 'institution-evolution', entityId: 847 });
  assert.deepEqual(readCanvasRoute('?view=sansi&entity=847'), { view: 'sansi', entityId: 847 });
  assert.equal(readCanvasRoute('?entity=nope').entityId, null);
  const url = canvasRouteURL('https://example.org/?debug=1&case=old&org=x#anchor', { view: 'hierarchy', entityId: null });
  assert.equal(url.href, 'https://example.org/?debug=1&view=hierarchy#anchor');
  const state = { selectedId: 1, selectedRange: [1080, 1080] };
  assert.deepEqual(initialCanvasRouteState(state, readCanvasRoute('?view=institution-evolution&entity=2')), {
    ...state, viewMode: 'hierarchy', selectedId: 2,
  });
  assert.deepEqual(initialCanvasRouteState(state, readCanvasRoute('?view=evolution&entity=2')), {
    ...state, viewMode: 'hierarchy', selectedId: 2,
  });
  assert.equal(replaceCanvasRoute({ view: 'hierarchy', entityId: 1 }, null), false);
});
