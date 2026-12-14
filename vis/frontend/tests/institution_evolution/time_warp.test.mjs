import test from "node:test";
import assert from "node:assert/strict";
import { isDirectExpanded, toggleDirectExpansion, revealDirectExpansion, buildDirectFocus, updateFocusSelection, bindHoverIntent, createHoverIntent } from "../../src/institution_evolution/time_warp.js";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// ── evolution_expansion ──
await (async () => {
  const state = () => ({ expanded: new Set(), collapsed: new Set(), autoExpanded: new Set() });

  test('selected automatic expansion can be explicitly collapsed and reopened', () => {
    const s = state();
    s.autoExpanded.add(68);
    assert.equal(isDirectExpanded(s, 68), true);
    toggleDirectExpansion(s, 68);
    assert.equal(isDirectExpanded(s, 68), false);
    assert.equal(s.collapsed.has(68), true);
    assert.equal(s.autoExpanded.has(68), true);
    toggleDirectExpansion(s, 68);
    assert.equal(isDirectExpanded(s, 68), true);
    assert.equal(s.expanded.has(68), true);
    assert.equal(s.collapsed.has(68), false);
  });

  test('ordinary nodes toggle independently without changing automatic selection', () => {
    const s = state();
    s.autoExpanded.add(87);
    assert.equal(isDirectExpanded(s, 68), false);
    toggleDirectExpansion(s, 68);
    assert.equal(isDirectExpanded(s, 68), true);
    toggleDirectExpansion(s, 68);
    assert.equal(isDirectExpanded(s, 68), false);
    assert.equal(s.expanded.has(68), false);
    assert.equal(isDirectExpanded(s, 87), true);
  });

  test('explicit collapse wins even when both expansion sources are present', () => {
    const s = state();
    s.expanded.add(68);
    s.autoExpanded.add(68);
    s.collapsed.add(68);
    assert.equal(isDirectExpanded(s, 68), false);
  });

  test('navigation reveal clears collapse and remains expanded after selection changes', () => {
    const s = state();
    s.collapsed.add(68);
    s.autoExpanded.add(68);
    revealDirectExpansion(s, 68);
    assert.equal(s.collapsed.has(68), false);
    assert.equal(isDirectExpanded(s, 68), true);
    s.autoExpanded.clear();
    assert.equal(isDirectExpanded(s, 68), true);
    revealDirectExpansion(s, 68);
    assert.deepEqual([...s.expanded], [68]);
  });
})();

// ── evolution_focus ──
await (async () => {
  const fixture = (ids, parents = {}) => {
    const orgs = ids.map(id => ({ id })), byId = new Map(orgs.map(org => [org.id, org]));
    return { orgs, parentOf: org => byId.get(parents[org.id]) || null };
  };

  const sorted = set => [...set].sort((a, b) => a - b);

  test('multiple seeds combine bounded relationship neighborhoods and all parent chains', () => {
    const f = fixture([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], { 2: 1, 8: 9, 9: 10 });
    const result = buildDirectFocus({ ...f, selectedIds: [2, 8], links: [
      { source: 2, target: 3 }, { source: 3, target: 4 }, { source: 4, target: 5 },
      { source: 5, target: 6 }, { source: 8, target: 7 },
    ] });
    assert.deepEqual(sorted(result.relationIds), [2, 3, 4, 5, 7, 8]);
    assert.deepEqual(sorted(result.ids), [1, 2, 3, 4, 5, 7, 8, 9, 10]);
    assert.ok(!result.expandableIds.has(1));
    assert.ok(!result.ids.has(6));
  });

  test('visible descendants of every selected family are retained without pulling ancestor siblings', () => {
    const f = fixture([1, 2, 3, 4, 5, 6, 7], { 2: 1, 3: 2, 4: 1, 5: 1, 6: 5, 7: 5 });
    const result = buildDirectFocus({ ...f, selectedIds: new Set([2, 5]), links: [], visibleIds: [3, 4, 6] });
    assert.deepEqual(sorted(result.ids), [1, 2, 3, 5, 6]);
    assert.deepEqual(sorted(result.expandableIds), [2, 3, 5, 6]);
  });

  test('explicit empty multiselection overrides legacy detail selection', () => {
    const f = fixture([1, 2]);
    assert.equal(buildDirectFocus({ ...f, links: [], selectedIds: [], selectedId: 1 }), null);
    assert.equal(buildDirectFocus({ ...f, links: [], selectedIds: [99] }), null);
    assert.deepEqual(sorted(buildDirectFocus({ ...f, links: [], selectedId: 1 }).ids), [1]);
  });

  test('multi-source result equals the union of independent legacy foci and does not iterate to closure', () => {
    const f = fixture([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const links = [1, 2, 3, 4, 5, 6, 7, 8].map(id => ({ source: id, target: id + 1 }));
    const args = { ...f, links };
    const a = buildDirectFocus({ ...args, selectedId: 1 }), b = buildDirectFocus({ ...args, selectedId: 2 });
    const multi = buildDirectFocus({ ...args, selectedIds: [1, 2, 1] });
    assert.deepEqual(sorted(multi.relationIds), sorted(new Set([...a.relationIds, ...b.relationIds])));
    assert.deepEqual(sorted(multi.relationIds), [1, 2, 3, 4, 5]);
  });

  test('cycles and missing link endpoints terminate without producing absent objects', () => {
    const f = fixture([1, 2, 3], { 1: 2, 2: 1 });
    const result = buildDirectFocus({ ...f, selectedIds: [1, 3], links: [
      { source: 1, target: 2 }, { source: 2, target: 1 }, { source: 3, target: 99 },
    ] });
    assert.deepEqual(sorted(result.ids), [1, 2, 3]);
  });

  test('演变链顺时间追到底：合并后去向此后的变化都在链上，合并的其他来源算作本次事件但不再追', async () => {
    const { traceLineage } = await import('../../src/institution_evolution/time_warp.js');
    const links = [
      { source: 1, target: 4, moment: 991 }, { source: 2, target: 4, moment: 991 },   // 甲、乙并为丁
      { source: 9, target: 2, moment: 980 },                                            // 乙此前由壬而来（不属甲的链）
      { source: 4, target: 5, moment: 996 }, { source: 5, target: 6, moment: 1022 },  // 丁再并为戊，戊改名己
      { source: 6, target: 1, moment: 900 },                                            // 时间倒流的不追
    ];
    const { ids, links: chain } = traceLineage(links, [1]);
    assert.deepEqual([...ids].sort((a, b) => a - b), [1, 2, 4, 5, 6]);
    assert.equal(chain.size, 5);
  });
})();

// ── focus_selection ──
await (async () => {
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
})();

// ── hover_binding ──
await (async () => {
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
})();

// ── hover_intent ──
await (async () => {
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
})();

// ── multi_focus_interaction ──
await (async () => {
  const source = [readFileSync(new URL('../../src/institution_evolution/time_warp.js', import.meta.url), 'utf8'), readFileSync(new URL('../../src/institution_evolution/main.js', import.meta.url), 'utf8')].join('\n');

  const extract = name => {
   const start = source.indexOf(`function ${name}(`);
   return source.slice(start, source.indexOf('\n}', start) + 2);
  };

  function setup() {
   const calls = [];
   const state = { selected: null, focusIds: new Set(), expandAll: false };
   const runtime = {
    sideState: state,
    directState: { ctxExpanded: false, expanded: new Set(), collapsed: new Set(), showUndated: false },
    lastModel: { orgById: new Map([1,2,3].map(id => [id, { id }])) },
    lastData: {},
    animateNext: false,
    restSelection: () => {},
    viewStateNotifyTimer: 0,
    lastViewStateSignature: null,
    EMBED: false,
    config: { root: ['根'] },
    actions: { draw: () => calls.push(['draw']) },
   };
   const context = vm.createContext({
    runtime,
    updateFocusSelection,
    revealOrg: org => calls.push(['reveal', org.id]),
    resetZoom: () => {},
    draw: () => calls.push(['draw']),
    openDrawer: (_, org) => calls.push(['detail', org.id]),
    tellParent: id => calls.push(['parent', id]),
    notifyDirectViewState: () => calls.push(['state']),
    renderFocusControls: () => {},
   });
   vm.runInContext(extract('selectOrg')+'\n'+extract('clearSelection'), context);
   return { context, state, runtime, calls };
  }

  test('actual renderer supports ordinary single selection, Shift additions and removal', () => {
   const { context: c, state: s } = setup();
   c.selectOrg(1); c.selectOrg(2,{toggle:true});
   assert.deepEqual([...s.focusIds],[1,2]); assert.equal(s.selected,2);
   c.selectOrg(1,{toggle:true}); assert.deepEqual([...s.focusIds],[2]);
   c.selectOrg(3); assert.deepEqual([...s.focusIds],[3]);
   c.selectOrg(3); assert.deepEqual([...s.focusIds],[3]);
   c.selectOrg(3,{toggle:true}); assert.equal(s.selected,null); assert.equal(s.focusIds.size,0);
  });

  test('switching details preserves membership and clear is not a hidden history back', () => {
   const { context: c, state: s, calls } = setup();
   c.selectOrg(1); c.selectOrg(2,{toggle:true}); c.selectOrg(1,{preserve:true});
   assert.deepEqual([...s.focusIds],[1,2]); assert.equal(s.selected,1);
   c.clearSelection(); assert.equal(s.focusIds.size,0); assert.equal(s.selected,null);
   assert.ok(calls.some(([kind,id])=>kind==='parent' && id===null));
  });

  test('restoring selection does not echo a new navigation state', () => {
   const { context: c, calls } = setup();
   c.selectOrg(2,{restoring:true});
   assert.ok(!calls.some(([kind])=>kind==='parent' || kind==='state'));
  });

  test('下钻后选择或打开抽屉保持主体，返回逐层恢复原先位置和展开项', () => {
    const { context: c, state: s, runtime: r } = setup();
    Object.assign(s, { focusHistory: [], focusMode: 'overview', showSubordinates: true,
      focusedSubEntityId: null, focusedSubShowSubs: false, expandedDrawerIds: new Set() });
    Object.assign(r, { viewRange: [1000, 1100], zoom: { k: 1, tx: 0, ty: 0 } });
    for (const id of [1, 2, 3, 4]) r.lastModel.orgById.set(id, { id, title: '机构' + id });
    c.document = { getElementById: () => null };
    c.applySideFocus = () => {};
    vm.runInContext(['rememberFocus', 'resetSubordinateLayout', 'syncExpandButton', 'exitSubFocus', 'focusSubCluster',
      'toggleSubordinates', 'toggleDrawer', 'inspectDrawerSubItem', 'clearDrawerSubSeed',
      'selectRootForDetail', 'focusBreadcrumbs'].map(extract).join('\n'), c);
    const crumbs = () => c.focusBreadcrumbs(s.focusHistory, r.lastModel.orgById.get(s.focusedSubEntityId),
      r.lastModel, '机构1', { exitSubFocus: c.exitSubFocus });
    c.focusSubCluster(2);
    c.toggleSubordinates(true);
    c.selectRootForDetail(3);
    c.toggleDrawer(3);
    c.inspectDrawerSubItem(4);
    assert.equal(s.focusedSubEntityId, 2);
    assert.equal(s.focusedSubShowSubs, true);
    assert.equal(s.drawerSubSeedId, 4);
    assert.equal(crumbs().parentLabel, '机构1');
    c.clearDrawerSubSeed();
    assert.equal(s.focusedSubEntityId, 2);
    c.inspectDrawerSubItem(4);
    r.viewRange = [1010, 1050];
    r.zoom.k = 2;
    c.focusSubCluster(4);
    assert.equal(s.focusedSubEntityId, 4);
    assert.equal(s.expandedDrawerIds.size, 0);
    assert.deepEqual(Array.from(crumbs().trail, item => item.text), ['机构1','机构2','机构3']);
    r.viewRange = [1020, 1030];
    r.zoom.k = 3;
    c.clearSelection();
    assert.equal(s.focusedSubEntityId, 2);
    assert.equal(s.focusedSubShowSubs, true);
    assert.equal(s.focusMode, 'drawer');
    assert.deepEqual([...s.expandedDrawerIds], [3]);
    assert.equal(s.drawerSubSeedId, 4);
    assert.equal(s.selected, 4);
    assert.equal(r.zoom.k, 2);
    assert.deepEqual([...r.viewRange], [1010, 1050]);
    c.focusSubCluster(4);
    crumbs().trail[1].onClick();
    assert.equal(s.focusedSubEntityId, 2);
    assert.equal(s.expandedDrawerIds.size, 0);
    assert.equal(s.focusMode, 'overview');
    crumbs().trail[0].onClick();
    assert.equal(s.focusedSubEntityId, null);
    assert.equal(s.showSubordinates, true);
    assert.equal(s.expandedDrawerIds.size, 0);
    assert.equal(s.focusHistory.length, 0);
    assert.deepEqual([...r.viewRange], [1000, 1100]);
  });

  test('actual iframe restoration retains multiple members and an explicitly empty focus', () => {
   const { context: c, state: s, runtime: r } = setup();
   c.clearTimeout = () => {};
   r.viewStateNotifyTimer = 0;
   r.EMBED = true;
   r.config = { root: ['根'] };
   r.lastModel.orgByTitle = new Map([['根', { id: 99 }]]);
   r.directState = { expanded: new Set(), collapsed: new Set(), showUndated: false };
   c.window = { parent: {}, location: { origin: 'http://local' } };
   c.document = { getElementById: () => null };
   r.lastViewStateSignature = null;
   vm.runInContext(extract('currentDirectViewState')+'\n'+extract('restoreDirectViewState'), c);
   const restore = state => c.restoreDirectViewState({ source: c.window.parent, origin: 'http://local',
    data: { type: 'evolution:restore-view-state', rootId: 99, state } });
   restore({ expanded: [], collapsed: [], focusIds: [1, 2], focusedId: 1 });
   assert.deepEqual([...s.focusIds], [1, 2]); assert.equal(s.selected, 1);
   restore({
     expanded: [], collapsed: [], focusIds: [2], focusedId: 2,
     showSubordinates: true, focusedSubEntityId: 2, focusedSubShowSubs: true,
     focusMode: 'drawer', expandedDrawerIds: [1], drawerSubSeedId: 2,
   });
   assert.equal(s.showSubordinates, true);
   assert.equal(s.focusedSubEntityId, 2);
   assert.equal(s.focusedSubShowSubs, true);
   assert.equal(s.focusMode, 'drawer');
   assert.deepEqual([...s.expandedDrawerIds], [1]);
   assert.equal(s.drawerSubSeedId, 2);
   restore({ expanded: [], collapsed: [], focusIds: [], focusedId: null });
   assert.equal(s.focusIds.size, 0); assert.equal(s.selected, null);
   assert.equal(s.focusedSubEntityId, null);
   assert.equal(s.focusMode, 'overview');
   assert.equal(s.expandedDrawerIds.size, 0);
   assert.equal(s.drawerSubSeedId, null);
  });
})();

// ── viewport_clip ──
await (async () => {
  const source = readFileSync(new URL('../../src/institution_evolution/time_warp.js', import.meta.url), 'utf8');

  const start = source.indexOf('  const TOP_TRIM = runtime.EMBED ? 18 : 0;');

  const end = source.indexOf('\n  if (measureOnly) return', start);

  function bounds(options = {}) {
    const { EMBED = true, EMBED_AXIS = {}, ...rest } = options;
    return vm.runInNewContext(`${source.slice(start, end)}; ({axisY,height:height-TOP_TRIM})`, {
      runtime: { EMBED, EMBED_AXIS }, measureOnly: false, viewportHeight: 1120,
      bottom: 510, footerGap: 47, HISTORY_H: 0, ...rest,
    });
  }

  test('embedded clipping reaches the visible viewport even when content is short', () => {
    assert.equal(bounds().height, 1120);
    assert.equal(bounds().axisY, 1138);
  });

  test('layout measurements retain natural content height instead of stretching rows', () => {
    assert.equal(bounds({ measureOnly: true }).height, 539);
  });

  test('shrunken embedded canvas uses viewport height in SVG units', () => {
    const scale = 0.5;
    assert.equal(bounds({viewportHeight:1120/scale}).height * scale, 1120);
  });

  test('standalone axis and tall content retain their original bounds', () => {
    assert.equal(bounds({EMBED_AXIS:null}).axisY,557);
    assert.equal(bounds({bottom:2000}).axisY,2047);
  });
})();
