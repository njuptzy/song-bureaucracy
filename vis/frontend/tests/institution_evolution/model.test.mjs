import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source = fs.readFileSync(new URL('../../src/institution_evolution/time_warp.js', import.meta.url), 'utf8');
function harness() {
  let now = 0, serial = 0;
  const timers = new Map(), messages = [];
  const runtime = {
    viewStateNotifyTimer: 0,
    EMBED: true,
    lastModel: { orgByTitle: new Map([['root', { id: 60 }]]) },
    config: { root: ['root'] },
    flipUntil: 460,
    lastViewStateSignature: null,
  };
  const context = vm.createContext({
    runtime,
    state: { focusIds: [1] }, performance: { now: () => now },
    window: { location: { origin: 'http://localhost' }, parent: { postMessage: msg => messages.push(msg) } },
    setTimeout: (fn, ms) => { const id = ++serial; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: id => timers.delete(id),
  });
  vm.runInContext('function currentDirectViewState() { return state; }\n' + source.slice(source.indexOf('function notifyDirectViewState'), source.indexOf('/**\n * 接收并应用宿主父窗口')), context);
  return { context, messages, timers, advance(t) { now = t; for (const [id, timer] of [...timers]) if (timer.at <= t) { timers.delete(id); timer.fn(); } } };
}
test('host detail hydration does not start during FLIP; complete multifocus set delivered afterwards', () => {
  const h = harness(); h.context.notifyDirectViewState();
  assert.equal(h.messages.length, 0); h.advance(200); assert.equal(h.messages.length, 0);
  h.context.state = { focusIds: [1, 2], focusedId: 2 }; h.context.notifyDirectViewState();
  assert.equal(h.timers.size, 1); h.advance(460);
  assert.deepEqual(h.messages[0].state.focusIds, [1, 2]); assert.equal(h.messages.length, 1);
});
test('clearing selection replaces pending focus, unchanged state does not duplicate navigation', () => {
  const h = harness(); h.context.notifyDirectViewState();
  h.context.state = { focusIds: [], focusedId: null }; h.context.notifyDirectViewState(); h.advance(500);
  assert.equal(h.messages[0].state.focusIds.length, 0);
  h.context.notifyDirectViewState(); assert.equal(h.messages.length, 1);
});
test('initial state is immediately available for host restoration', () => {
  const h = harness(); h.context.notifyDirectViewState(true); assert.equal(h.messages.length, 1); assert.equal(h.timers.size, 0);
});
test('embedded drawer dispatches selection without reading evidence or writing hidden DOM', () => {
  const common = fs.readFileSync(new URL('../../src/institution_evolution/model.js', import.meta.url), 'utf8');
  const start = common.indexOf('export function openDrawer');
  const end = common.indexOf('\nexport ', start + 1);
  const events = [];
  const context = vm.createContext({ hideTooltip() {}, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } },
    document: { body: { classList: { contains: name => name === 'is-embedded' } }, dispatchEvent: e => events.push(e), getElementById() { throw Error('Hidden DOM accessed'); } },
  });
  vm.runInContext(common.slice(start, end === -1 ? undefined : end).replace('export function', 'function'), context);
  context.openDrawer(new Proxy({}, { get() { throw Error('Evidence read'); } }), { id: 2 });
  assert.equal(events.length, 1); assert.equal(events[0].detail.id, 2);
});
