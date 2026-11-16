import test from 'node:test';
import assert from 'node:assert/strict';
import { bindHoverIntent } from '../../src/institution-evolution/hover_intent.js';

// Exercise native event dispatch without a browser or a rendered chart.
function setup() {
  const viewport = new EventTarget();
  const surface = new EventTarget();
  surface.ownerDocument = { defaultView: viewport };
  const calls = [];
  const timers = new Map();
  let serial = 0;
  const dispose = bindHoverIntent(surface, {
    resolveTarget: target => target.owner,
    focus: (id, settings) => calls.push(['focus', id, settings.reorder]),
    restore: () => calls.push(['restore']),
    setTimer: callback => { const id = ++serial; timers.set(id, callback); return id; },
    clearTimer: id => timers.delete(id),
  });
  const dispatch = (type, { on = surface, target = surface, x = 10, y = 20, buttons = 0 } = {}) => {
    const event = new Event(type);
    Object.defineProperties(event, {
      target: { value: target },
      clientX: { value: x },
      clientY: { value: y },
      buttons: { value: buttons },
      pointerType: { value: 'mouse' },
    });
    on.dispatchEvent(event);
  };
  return { surface, viewport, calls, timers, dispose, dispatch };
}

test('binding ignores layout boundary events and accepts genuine pointer motion', () => {
  const h = setup(), band = { owner: { id: 8 } };
  h.dispatch('pointerenter', { target: band });
  h.dispatch('mouseenter', { target: band });
  assert.deepEqual(h.calls, []);
  h.dispatch('pointermove', { target: band });
  h.dispatch('pointermove', { target: { owner: { id: 9 } } });
  assert.deepEqual(h.calls, [['focus', 8, true]], 'stationary layout retargeting is ignored');
  h.dispatch('pointermove', { target: { owner: { id: 9 } }, x: 11 });
  assert.deepEqual(h.calls, [['focus', 8, true], ['focus', 9, true]]);
  h.dispose();
});

test('surface leave, cancellation, and window blur restore once and cancel pending exits', () => {
  for (const type of ['pointerleave', 'pointercancel', 'blur']) {
    const h = setup();
    h.dispatch('pointermove', { target: { owner: { id: 8 } } });
    h.dispatch('pointermove', { x: 11 });
    assert.equal(h.timers.size, 1);
    h.dispatch(type, { on: type === 'blur' ? h.viewport : h.surface });
    assert.equal(h.timers.size, 0);
    h.dispatch(type, { on: type === 'blur' ? h.viewport : h.surface });
    assert.deepEqual(h.calls, [['focus', 8, true], ['restore']], type);
    h.dispose();
  }
});

test('disposing a binding silences old callbacks and all surface/window listeners', () => {
  const h = setup();
  h.dispatch('pointermove', { target: { owner: { id: 8 } } });
  h.dispatch('pointermove', { x: 11 });
  const oldExit = [...h.timers.values()][0];
  h.dispose();
  assert.equal(h.timers.size, 0);
  oldExit();
  h.dispatch('pointermove', { target: { owner: { id: 9 } }, x: 12 });
  h.dispatch('pointerleave');
  h.dispatch('pointercancel');
  h.dispatch('blur', { on: h.viewport });
  h.dispose();
  assert.deepEqual(h.calls, [['focus', 8, true]], 'disposing must never restore a new chart');
});

test('a replacement binding runs once after the old chart is disposed', () => {
  const h = setup();
  h.dispose();
  const current = [];
  const disposeCurrent = bindHoverIntent(h.surface, {
    resolveTarget: target => target.owner,
    focus: id => current.push(id),
    restore: () => current.push(null),
  });
  h.dispatch('pointermove', { target: { owner: { id: 42 } } });
  h.dispatch('blur', { on: h.viewport });
  assert.deepEqual(h.calls, []);
  assert.deepEqual(current, [42, null]);
  disposeCurrent();
});
