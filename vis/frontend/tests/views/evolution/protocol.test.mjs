import test from 'node:test';
import assert from 'node:assert/strict';
import { nextTick } from 'vue';
import { createEvolutionChannel } from '../../../src/views/evolution/protocol.js';
import { createEvolutionSelectionScheduler, createEvolutionPrewarmScheduler } from '../../../src/views/evolution/scheduling.js';
import { createEvolutionNavigation } from '../../../src/views/evolution/navigation.js';
import { hostFixture } from '../../../src/views/evolution/host_fixture.mjs';
function timers() {
  const callbacks = [], cancelled = [];
  return { callbacks, cancelled, setTimer(fn) { callbacks.push(fn); return callbacks.length; }, clearTimer(id) { cancelled.push(id); } };
}
test('only current same-origin iframe can dispatch messages; disposal unregisters once', () => {
  const sent = [], received = [], events = [];
  let frame = { postMessage: (...args) => sent.push(args) };
  const channel = createEvolutionChannel({ getWindow: () => frame, origin: 'http://localhost:8150', onMessage: data => received.push(data),
    eventTarget: { addEventListener: (...args) => events.push(['add', ...args]), removeEventListener: (...args) => events.push(['remove', ...args]) } });
  channel.start(); channel.start();
  const message = { type: 'evolution:selected', id: 24 };
  assert.equal(channel.receive({ source: frame, origin: 'https://other', data: message }), false);
  assert.equal(channel.receive({ source: {}, origin: 'http://localhost:8150', data: message }), false);
  assert.equal(channel.receive({ source: frame, origin: 'http://localhost:8150', data: message }), true);
  assert.deepEqual(received, [message]);
  const old = frame; frame = { postMessage: (...args) => sent.push(args) };
  assert.equal(channel.receive({ source: old, origin: 'http://localhost:8150', data: message }), false);
  channel.post({ type: 'evolution:select', id: 24, preserveFocus: true });
  assert.equal(sent[0][1], 'http://localhost:8150');
  channel.dispose(); channel.dispose();
  assert.deepEqual(events.map(x => x[0]), ['add', 'remove']);
  assert.equal(channel.post({ type: 'evolution:select', id: 25 }), false);
});
test('late selection never overrides newer action, another case, or unmounted host', () => {
  const clock = timers(), applied = []; let root = 1, active = true, selected = 1;
  const scheduler = createEvolutionSelectionScheduler({ getRootId: () => root, isActive: () => active, getSelectedId: () => selected, apply: (...args) => applied.push(args), ...clock });
  scheduler.schedule(2); scheduler.schedule(3);
  clock.callbacks[0](); assert.deepEqual(applied, []);
  clock.callbacks[1](); assert.deepEqual(applied, [[3, 1]]);
  scheduler.schedule(4); root = 2; clock.callbacks[2](); assert.equal(applied.length, 1);
  scheduler.schedule(5); scheduler.schedule(null); clock.callbacks[3](); assert.equal(applied.length, 1);
  scheduler.schedule(6); scheduler.dispose(); clock.callbacks[4](); assert.equal(applied.length, 1);
});
test('prewarm ignores superseded selection and pauses on entering evolution', () => {
  const clock = timers(), applied = []; let active = false;
  const scheduler = createEvolutionPrewarmScheduler({ isActive: () => active, resolveDescriptor: id => ({ key: `entity-${id}` }), getCurrentKey: () => 'entity-1', apply: d => applied.push(d), ...clock });
  scheduler.schedule(2); scheduler.schedule(3); clock.callbacks[0](); clock.callbacks[1]();
  assert.deepEqual(applied, [{ key: 'entity-3' }]);
  scheduler.schedule(4); active = true; clock.callbacks[2](); assert.equal(applied.length, 1);
  active = false; scheduler.schedule(1); clock.callbacks[3](); assert.equal(applied.length, 1);
  scheduler.schedule(5); scheduler.dispose(); clock.callbacks[4](); assert.equal(applied.length, 1);
});
test('case arrival refreshes axis without duplicate full SVG rebuild and connected entry renders once', async () => {
  const fixture = hostFixture();
  fixture.host.connect();
  fixture.send({ type: 'evolution:case', rootId: 60, start: 980, end: 1082, relationEntityIds: [60, 68] });
  assert.equal(fixture.warps, 1);
  assert.equal(fixture.renders, 0);
  assert.ok(fixture.messages.some(item => item.type === 'evolution:axis'));
  fixture.host.state.on = false;
  await nextTick();
  const rendersBefore = fixture.renders;
  const navigation = createEvolutionNavigation({
    host: fixture.host,
    data: { entities: () => new Map([[96, { id: 96, type: '机构', title: '机构96' }]]) },
    selection: { entity: fixture.selectedId, mode: fixture.viewMode, compositionFocus: { value: null }, locked: { value: false }, notice: { value: '' } },
    actions: { setEntry() {}, render: () => fixture.host.applyCase({ rootId: -1 }) || null },
  });
  navigation.enterInstitutionEvolutionView(96);
  await nextTick();
  assert.equal(fixture.renders - rendersBefore, 1);
  fixture.host.dispose();
});
