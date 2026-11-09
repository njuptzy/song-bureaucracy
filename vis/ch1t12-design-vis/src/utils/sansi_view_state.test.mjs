import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { sanitizeSansiViewState } from './sansi_view_state.js';
import { sanitizeCanvasState } from './canvas_state.js';

const empty = () => sanitizeSansiViewState(null);
test('view state normalizes IDs and explicit collapse wins', () => {
  assert.deepEqual(sanitizeSansiViewState({ expanded: [96, 68, 68, '1', -2, NaN], collapsed: [96], showUndated: true, expandAll: 1 }),
    { expanded: [68], collapsed: [96], showUndated: true, expandAll: false });
  assert.deepEqual(empty(), { expanded: [], collapsed: [], showUndated: false, expandAll: false });
});
test('iframe navigation state is not written into persistent canvas storage', () => {
  assert.deepEqual(sanitizeCanvasState({ viewMode: 'hierarchy', sansiViewState: { expanded: [68] } }), { viewMode: 'hierarchy' });
});
const source = fs.readFileSync(new URL('../components/DesignTemplateCanvas.vue', import.meta.url), 'utf8');
function harness(initial = {}) {
  const frame = {};
  const context = {
    sansiFrameRef: { value: { contentWindow: frame } },
    window: { location: { origin: 'http://localhost:8150' } },
    sansiActive: { value: true }, sansiCase: { value: { rootId: 60 } },
    sansiViewStates: { value: initial }, replaceSansiInitialState: false,
    sanitizeSansiViewState, sent: 0, redraws: 0,
    svgMountRef: { value: { querySelector: () => ({}) } },
  };
  context.updateDetails = () => { context.redraws++; };
  context.postSansiViewState = () => { context.sent++; };
  vm.createContext(context);
  const handler = source.slice(source.indexOf('function onSansiMessage(event) {'), source.indexOf('  if (event.data?.type === "sansi:case") {')) + '}';
  vm.runInContext(handler, context);
  return { context, send: (state, extra = {}) => context.onSansiMessage({ source: frame, origin: context.window.location.origin,
    data: { type: 'sansi:view-state', rootId: 60, state, ...extra } }) };
}
test('initial iframe state replaces baseline while user expansion creates a navigation change', () => {
  const { context, send } = harness();
  send({ expanded: [68] }, { initial: true });
  assert.equal(context.replaceSansiInitialState, true);
  context.replaceSansiInitialState = false;
  send({ expanded: [68, 96] });
  assert.equal(context.replaceSansiInitialState, false);
  assert.deepEqual(context.sansiViewStates.value[60].expanded, [68, 96]);
});
test('late initial state cannot overwrite restored expansion or a different institution', () => {
  const restored = sanitizeSansiViewState({ expanded: [68], collapsed: [87] });
  const { context, send } = harness({ 60: restored });
  send(empty(), { initial: true });
  assert.equal(context.sansiViewStates.value[60], restored);
  assert.equal(context.sent, 1);
  send({ expanded: [100] }, { rootId: 798 });
  assert.equal(context.sansiViewStates.value[60], restored);
  assert.equal(context.sansiViewStates.value[798], undefined);
});

test('focus snapshots retain membership, explicit empty focus and legacy absence', () => {
  const state = sanitizeSansiViewState({ focusIds: [96, 68, 96, '60', -1], focusedId: 68 });
  assert.deepEqual(state.focusIds, [96, 68]);
  assert.equal(state.focusedId, 68);
  const emptyFocus = sanitizeSansiViewState({ focusIds: [], focusedId: 60 });
  assert.deepEqual(emptyFocus.focusIds, []);
  assert.equal(emptyFocus.focusedId, null);
  assert.equal('focusIds' in empty(), false);
  assert.equal(sanitizeSansiViewState({ focusIds: [68], focusedId: null }).focusedId, null);
  assert.equal(sanitizeSansiViewState({ focusIds: [68, 96] }).focusedId, 96);
});
test('focus state remains session-only and initial iframe state cannot erase restored multi-focus', () => {
  const restored = sanitizeSansiViewState({ focusIds: [68, 96], focusedId: 96 });
  assert.equal(sanitizeCanvasState({ viewMode: 'hierarchy', sansiViewState: restored }).sansiViewState, undefined);
  const { context, send } = harness({ 60: restored });
  send({ focusIds: [], focusedId: null }, { initial: true });
  assert.equal(context.sansiViewStates.value[60], restored);
  send({ focusIds: [], focusedId: null });
  assert.deepEqual(context.sansiViewStates.value[60].focusIds, []);
  assert.equal(context.sansiViewStates.value[60].focusedId, null);
});
function selectionHarness(state) {
  const messages = [];
  const context = {
    sansiFrameRef: { value: { contentWindow: { postMessage: value => messages.push(value) } } },
    window: { location: { origin: 'http://localhost:8150' } },
    sansiActive: { value: true }, sansiCaseReady: true, sansiCase: { value: { rootId: 60 } },
    sansiViewStates: { value: { 60: state } }, selectedId: { value: 60 },
    sansiLastSent: undefined, sansiLastReceived: undefined, cancelSansiSelectionTimer: () => {},
    sanitizeSansiViewState,
  };
  context.selectLinkedEntity = id => { context.selectedId.value = id; context.postSansiSelection(); };
  vm.createContext(context);
  vm.runInContext(source.slice(source.indexOf('function postSansiSelection('), source.indexOf('function onSansiMessage(event)')), context);
  return { context, messages };
}
test('late iframe load preserves restored focus, while ordinary external selection replaces it', () => {
  const { context, messages } = selectionHarness({ focusIds: [], focusedId: null });
  context.postSansiSelection(true);
  assert.equal(messages[0].type, 'sansi:restore-view-state');
  assert.deepEqual(messages[0].state.focusIds, []);
  assert.equal(messages[0].state.focusedId, null);
  assert.equal('id' in messages[0], false);
  context.selectedId.value = 68; context.postSansiSelection();
  assert.equal(messages[1].preserveFocus, false);
  context.postSansiSelection(true, true);
  assert.equal(messages[2].restoring, true);
  assert.equal(messages[2].preserveFocus, false);
});
test('sidebar member navigation updates details once without a replacing selection echo', () => {
  const { context, messages } = selectionHarness({ focusIds: [68, 96], focusedId: 96 });
  assert.equal(context.focusSansiEntity(68), true);
  assert.equal(context.selectedId.value, 68);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].preserveFocus, true);
  assert.equal(messages[0].id, 68);
  assert.equal(context.focusSansiEntity(-1), false);
});

test('late iframe load restores active focus from the snapshot, not stale detail selection', () => {
  const { context, messages } = selectionHarness({ focusIds: [68, 96], focusedId: 96 });
  context.selectedId.value = 60;
  context.postSansiSelection(true);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].type, 'sansi:restore-view-state');
  assert.deepEqual(messages[0].state.focusIds, [68, 96]);
  assert.equal(messages[0].state.focusedId, 96);
});

test('removing a non-active focus member refreshes details without selecting another entity', () => {
  const { context, send } = harness({ 60: sanitizeSansiViewState({ focusIds: [68, 96], focusedId: 96 }) });
  send({ focusIds: [96], focusedId: 96 });
  assert.equal(context.redraws, 1);
  assert.deepEqual(context.sansiViewStates.value[60].focusIds, [96]);
  send({ focusIds: [96], focusedId: 96 });
  assert.equal(context.redraws, 1);
});

test('entering evolution clears old focus but keeps expansion and the entry detail entity', () => {
  const context = { restoredSansiSelection: {}, viewModeLocked: { value: false }, viewMode: { value: 'hierarchy' },
    evolutionEntryEntity: () => ({ id: 60, type: '机构' }), evolutionEntryNotice: { value: '' },
    sansiDescriptorFor: () => ({ rootId: 60, key: 'test' }),
    sansiViewStates: { value: { 60: { expanded: [68], focusIds: [115], focusedId: 115 } } },
    sanitizeSansiViewState, selectedId: { value: 60 }, setEvolutionEntryContext() {},
    sansiEntity: {}, sansiCaseKey: {}, sansiOn: {}, syncSansiRoute() {}, renderTemplate() {},
  };
  vm.runInNewContext(source.slice(source.indexOf('function enterSansiView('), source.indexOf('function leaveSansiView(')) + '\nenterSansiView(60);', context);
  assert.deepEqual(context.sansiViewStates.value[60].focusIds, []);
  assert.deepEqual(context.sansiViewStates.value[60].expanded, [68]);
  assert.equal(context.selectedId.value, 60);
});
