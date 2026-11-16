import test from 'node:test';
import assert from 'node:assert/strict';
import { createHoverIntent } from '../../src/institution-evolution/hover_intent.js';

function fakeClock() {
  let now = 0, serial = 0;
  const pending = new Map(), history = new Map();
  return {
    setTimer(callback, delay) {
      const id = ++serial;
      const task = { callback, at: now + delay };
      pending.set(id, task);
      history.set(id, task);
      return id;
    },
    clearTimer(id) { pending.delete(id); },
    tick(milliseconds) {
      const end = now + milliseconds;
      let iterations = 0;
      while (true) {
        const next = [...pending].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        assert.ok(++iterations < 1000, 'timer loop must terminate');
        now = next[1].at;
        pending.delete(next[0]);
        next[1].callback();
      }
      now = end;
    },
    get lastCallback() { return history.get(serial)?.callback; },
    get pendingCount() { return pending.size; },
  };
}

function harness(options = {}) {
  const clock = fakeClock(), events = [];
  const controller = createHoverIntent({
    focus: (id, settings) => events.push({ kind: 'focus', id, reorder: settings.reorder }),
    restore: () => events.push({ kind: 'restore' }),
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    ...options,
  });
  const details = name => ({
    enter: event => events.push({ kind: 'enter', name, x: event.clientX }),
    leave: () => events.push({ kind: 'leave', name }),
    move: event => events.push({ kind: 'move', name, x: event.clientX }),
  });
  return {
    clock, events, controller, details,
    focus: () => events.filter(event => event.kind === 'focus'),
    restores: () => events.filter(event => event.kind === 'restore'),
  };
}

const pointer = (x, y = 20, extras = {}) => ({
  clientX: x, clientY: y, pointerType: 'mouse', buttons: 0, ...extras,
});

test('a stationary pointer cannot change owners when moving rows pass underneath', () => {
  const h = harness();
  h.controller.move(pointer(50), { id: 1 });
  // Browser boundary events may be trusted even when only SVG geometry changed.
  for (let index = 0; index < 8; index++) {
    h.controller.move(pointer(50, 20, { isTrusted: true }), { id: 2 });
    h.controller.move(pointer(50), null);
    h.controller.move(pointer(50), { id: 1 });
    h.clock.tick(100);
  }
  assert.deepEqual(h.focus(), [{ kind: 'focus', id: 1, reorder: true }]);
  assert.equal(h.restores().length, 0);
  assert.equal(h.clock.pendingCount, 0, 'geometry-only leave cannot queue a rollback');
});

test('same-owner movement keeps marks stable while actual movement to another owner switches once', () => {
  const h = harness();
  h.controller.move(pointer(10), { id: 1 });
  h.controller.move(pointer(11), { id: 1 });
  h.controller.move(pointer(12, 21), { id: 1 });
  h.controller.move(pointer(13, 22), { id: 2 });
  h.controller.move(pointer(13, 22), { id: 2 });
  assert.deepEqual(h.focus().map(event => event.id), [1, 2]);
  assert.equal(h.restores().length, 0);
});

test('band to same-owner staff cancels the pending exit instead of restoring after 100ms', () => {
  const h = harness(), staff = h.details('staff');
  h.controller.move(pointer(10), { id: 42 });
  h.controller.move(pointer(11), null);
  h.clock.tick(5);
  h.controller.move(pointer(12), { id: 42, reorder: false, detail: staff });
  h.clock.tick(200);
  assert.deepEqual(h.focus(), [{ kind: 'focus', id: 42, reorder: true }]);
  assert.equal(h.restores().length, 0);
  assert.equal(h.events.filter(event => event.kind === 'enter' && event.name === 'staff').length, 1);
  assert.equal(h.clock.pendingCount, 0);
});

test('entering a new staff owner requests highlight without row reordering', () => {
  const h = harness();
  h.controller.move(pointer(10), { id: 42, reorder: false, detail: h.details('staff') });
  assert.deepEqual(h.focus(), [{ kind: 'focus', id: 42, reorder: false }]);
});

test('same-owner staff cells change their full-text details without repainting owner focus', () => {
  const h = harness(), first = h.details('first office'), second = h.details('second office');
  h.controller.move(pointer(10), { id: 42, reorder: false, detail: first });
  h.controller.move(pointer(11), { id: 42, reorder: false, detail: second });
  assert.equal(h.focus().length, 1);
  assert.deepEqual(h.events.filter(event => ['enter', 'leave'].includes(event.kind)).map(({ kind, name }) => [kind, name]), [
    ['enter', 'first office'], ['leave', 'first office'], ['enter', 'second office'],
  ]);
});

test('detail moves follow real pointer motion; geometry events cannot close or replace the detail', () => {
  const h = harness(), detail = h.details('office'), other = h.details('moved office');
  h.controller.move(pointer(10), { id: 42, detail });
  const before = h.events.length;
  h.controller.move(pointer(10), { id: 42, detail: other });
  h.controller.move(pointer(10), null);
  assert.equal(h.events.length, before);
  h.controller.move(pointer(11), { id: 42, detail });
  assert.equal(h.events.at(-1).kind, 'move');
  assert.equal(h.events.at(-1).name, 'office');
  assert.equal(h.events.at(-1).x, 11);
  assert.equal(h.events.filter(event => event.kind === 'enter').length, 1);
});

test('moving into a same-owner destination badge preserves the badge and its tooltip', () => {
  const h = harness(), destination = h.details('destination');
  h.controller.move(pointer(10), { id: 42 });
  h.controller.move(pointer(11), null);
  h.clock.tick(50);
  h.controller.move(pointer(12), { id: 42, reorder: false, detail: destination });
  h.clock.tick(200);
  assert.equal(h.focus().length, 1, 'a second owner focus could remove the hovered destination DOM');
  assert.equal(h.restores().length, 0);
  assert.equal(h.events.filter(event => event.kind === 'enter' && event.name === 'destination').length, 1);
  assert.equal(h.events.filter(event => event.kind === 'leave' && event.name === 'destination').length, 0);
});

test('relation cards keep the current owner alive but close the previous local detail', () => {
  const h = harness(), detail = h.details('office');
  h.controller.move(pointer(10), { id: 42, detail });
  h.controller.move(pointer(11), { keepCurrent: true });
  h.clock.tick(200);
  assert.equal(h.focus().length, 1);
  assert.equal(h.restores().length, 0);
  assert.equal(h.events.filter(event => event.kind === 'leave' && event.name === 'office').length, 1);
  h.controller.move(pointer(12), { id: 42 });
  assert.equal(h.focus().length, 1);
});

test('a relation card reached across a short blank gap cancels the exit timer', () => {
  const h = harness();
  h.controller.move(pointer(10), { id: 42 });
  h.controller.move(pointer(11), null);
  h.clock.tick(60);
  h.controller.move(pointer(12), { keepCurrent: true });
  h.clock.tick(200);
  assert.equal(h.restores().length, 0);
  assert.equal(h.focus().length, 1);
});

test('real movement to blank space restores only after the configured exit delay', () => {
  const h = harness({ delay: 75 });
  h.controller.move(pointer(10), { id: 42 });
  h.controller.move(pointer(11), null);
  h.clock.tick(74);
  assert.equal(h.restores().length, 0);
  h.clock.tick(1);
  assert.equal(h.restores().length, 1);
  h.clock.tick(1000);
  assert.equal(h.restores().length, 1);
  h.controller.move(pointer(12), { id: 42 });
  assert.equal(h.focus().length, 2, 'after exit, the same owner can be entered normally again');
});

test('actual entry into a new owner cancels the old exit, including an already queued callback', () => {
  const h = harness();
  h.controller.move(pointer(10), { id: 1 });
  h.controller.move(pointer(11), null);
  const oldExit = h.clock.lastCallback;
  h.controller.move(pointer(12), { id: 2 });
  oldExit();
  h.clock.tick(200);
  assert.deepEqual(h.focus().map(event => event.id), [1, 2]);
  assert.equal(h.restores().length, 0, 'a stale callback cannot clear the new hover');
});

test('leaving the SVG or window restores immediately and cancels deferred exits', () => {
  const h = harness(), detail = h.details('office');
  h.controller.move(pointer(10), { id: 42, detail });
  h.controller.move(pointer(11), null);
  const oldExit = h.clock.lastCallback;
  h.controller.exit();
  assert.equal(h.restores().length, 1);
  oldExit();
  h.clock.tick(200);
  assert.equal(h.restores().length, 1);
  assert.equal(h.events.filter(event => event.kind === 'leave' && event.name === 'office').length, 1);
});

test('destroy is silent and stale callbacks cannot restore or focus a redrawn chart', () => {
  const h = harness();
  h.controller.move(pointer(10), { id: 42 });
  h.controller.move(pointer(11), null);
  const oldExit = h.clock.lastCallback;
  h.controller.destroy();
  oldExit();
  h.clock.tick(1000);
  h.controller.move(pointer(20), { id: 99 });
  h.controller.exit();
  assert.deepEqual(h.focus().map(event => event.id), [42]);
  assert.equal(h.restores().length, 0);
  assert.equal(h.clock.pendingCount, 0);
});

test('drag movement records position without changing hover, even after release at the same coordinates', () => {
  const h = harness();
  h.controller.move(pointer(10), { id: 1 });
  h.controller.move(pointer(30, 20, { buttons: 1 }), { id: 2 });
  h.controller.move(pointer(30), { id: 2 });
  assert.deepEqual(h.focus().map(event => event.id), [1]);
  h.controller.move(pointer(31), { id: 2 });
  assert.deepEqual(h.focus().map(event => event.id), [1, 2]);
});

test('touch movement cannot create hover but records position for later mouse events', () => {
  const h = harness();
  h.controller.move(pointer(30, 20, { pointerType: 'touch' }), { id: 1 });
  h.controller.move(pointer(30), { id: 1 });
  assert.equal(h.focus().length, 0);
  h.controller.move(pointer(31), { id: 1 });
  assert.deepEqual(h.focus().map(event => event.id), [1]);
});

test('initial owner avoids redundant focus while its detail can still be entered', () => {
  const h = harness({ initialId: 42 });
  h.controller.move(pointer(10), { id: 42, detail: h.details('office') });
  assert.equal(h.focus().length, 0);
  assert.equal(h.events.filter(event => event.kind === 'enter').length, 1);
  h.controller.move(pointer(11), { id: 43 });
  assert.deepEqual(h.focus().map(event => event.id), [43]);
});
