import { createEvolutionNavigation } from '../../src/views/evolution/navigation.js';
import { hostFixture } from '../../src/views/evolution/host_fixture.mjs';
import { toRaw } from 'vue';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { sanitizeEvolutionViewState } from '../../src/state/evolution_view_state.js';
import { sanitizeCanvasState } from '../../src/state/canvas_state.js';

const empty = () => sanitizeEvolutionViewState(null);
test('view state normalizes IDs and explicit collapse wins', () => {
  assert.deepEqual(sanitizeEvolutionViewState({ expanded: [96, 68, 68, '1', -2, NaN], collapsed: [96], showUndated: true, expandAll: 1 }),
    { expanded: [68], collapsed: [96], showUndated: true, expandAll: false });
  assert.deepEqual(empty(), { expanded: [], collapsed: [], showUndated: false, expandAll: false });
});
test('iframe navigation state is not written into persistent canvas storage', () => {
  assert.deepEqual(sanitizeCanvasState({ viewMode: 'hierarchy', evolutionViewState: { expanded: [68] } }), { viewMode: 'hierarchy' });
});
const source = fs.readFileSync(new URL('../../src/components/BureaucracyCanvas.vue', import.meta.url), 'utf8');
function harness(initial = {}) {
  const fixture=hostFixture();
  fixture.host.state.viewStates=initial;
  const context={evolutionViewStates:fixture.host.refs.viewStates};
  Object.defineProperties(context,{
    replaceEvolutionInitialState:{get:()=>fixture.host.state.replaceInitialState,set:value=>{fixture.host.state.replaceInitialState=value;}},
    sent:{get:()=>fixture.messages.filter(item=>item.type==='evolution:restore-view-state').length},
    redraws:{get:()=>fixture.details.length},
  });
  return { context, send:(state,extra={})=>fixture.send({type:'evolution:view-state',rootId:60,state,...extra}) };
}
test('initial iframe state replaces baseline while user expansion creates a navigation change', () => {
  const { context, send } = harness();
  send({ expanded: [68] }, { initial: true });
  assert.equal(context.replaceEvolutionInitialState, true);
  context.replaceEvolutionInitialState = false;
  send({ expanded: [68, 96] });
  assert.equal(context.replaceEvolutionInitialState, false);
  assert.deepEqual(context.evolutionViewStates.value[60].expanded, [68, 96]);
});
test('late initial state cannot overwrite restored expansion or a different institution', () => {
  const restored = sanitizeEvolutionViewState({ expanded: [68], collapsed: [87] });
  const { context, send } = harness({ 60: restored });
  send(empty(), { initial: true });
  assert.equal(toRaw(context.evolutionViewStates.value[60]), restored);
  assert.equal(context.sent, 1);
  send({ expanded: [100] }, { rootId: 798 });
  assert.equal(toRaw(context.evolutionViewStates.value[60]), restored);
  assert.equal(context.evolutionViewStates.value[798], undefined);
});

test('focus snapshots retain membership, explicit empty focus and legacy absence', () => {
  const state = sanitizeEvolutionViewState({ focusIds: [96, 68, 96, '60', -1], focusedId: 68 });
  assert.deepEqual(state.focusIds, [96, 68]);
  assert.equal(state.focusedId, 68);
  const emptyFocus = sanitizeEvolutionViewState({ focusIds: [], focusedId: 60 });
  assert.deepEqual(emptyFocus.focusIds, []);
  assert.equal(emptyFocus.focusedId, null);
  assert.equal('focusIds' in empty(), false);
  assert.equal(sanitizeEvolutionViewState({ focusIds: [68], focusedId: null }).focusedId, null);
  assert.equal(sanitizeEvolutionViewState({ focusIds: [68, 96] }).focusedId, 96);
});
test('focus state remains session-only and initial iframe state cannot erase restored multi-focus', () => {
  const restored = sanitizeEvolutionViewState({ focusIds: [68, 96], focusedId: 96 });
  assert.equal(sanitizeCanvasState({ viewMode: 'hierarchy', evolutionViewState: restored }).evolutionViewState, undefined);
  const { context, send } = harness({ 60: restored });
  send({ focusIds: [], focusedId: null }, { initial: true });
  assert.equal(toRaw(context.evolutionViewStates.value[60]), restored);
  send({ focusIds: [], focusedId: null });
  assert.deepEqual(context.evolutionViewStates.value[60].focusIds, []);
  assert.equal(context.evolutionViewStates.value[60].focusedId, null);
});
function selectionHarness(state) {
  const fixture=hostFixture();
  fixture.host.state.ready=true;fixture.host.state.viewStates={60:state};
  return {context:{selectedId:fixture.selectedId,postEvolutionSelection:fixture.host.postSelection,
    focusEvolutionEntity:fixture.host.focusEntity},messages:fixture.messages};
}
test('late iframe load preserves restored focus, while ordinary external selection replaces it', () => {
  const { context, messages } = selectionHarness({ focusIds: [], focusedId: null });
  context.postEvolutionSelection(true);
  assert.equal(messages[0].type, 'evolution:restore-view-state');
  assert.deepEqual(messages[0].state.focusIds, []);
  assert.equal(messages[0].state.focusedId, null);
  assert.equal('id' in messages[0], false);
  context.selectedId.value = 68; context.postEvolutionSelection();
  assert.equal(messages[1].preserveFocus, false);
  context.postEvolutionSelection(true, true);
  assert.equal(messages[2].restoring, true);
  assert.equal(messages[2].preserveFocus, false);
});
test('sidebar member navigation updates details once without a replacing selection echo', () => {
  const { context, messages } = selectionHarness({ focusIds: [68, 96], focusedId: 96 });
  assert.equal(context.focusEvolutionEntity(68), true);
  assert.equal(context.selectedId.value, 68);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].preserveFocus, true);
  assert.equal(messages[0].id, 68);
  assert.equal(context.focusEvolutionEntity(-1), false);
});

test('late iframe load restores active focus from the snapshot, not stale detail selection', () => {
  const { context, messages } = selectionHarness({ focusIds: [68, 96], focusedId: 96 });
  context.selectedId.value = 60;
  context.postEvolutionSelection(true);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].type, 'evolution:restore-view-state');
  assert.deepEqual(messages[0].state.focusIds, [68, 96]);
  assert.equal(messages[0].state.focusedId, 96);
});

test('removing a non-active focus member refreshes details without selecting another entity', () => {
  const { context, send } = harness({ 60: sanitizeEvolutionViewState({ focusIds: [68, 96], focusedId: 96 }) });
  send({ focusIds: [96], focusedId: 96 });
  assert.equal(context.redraws, 1);
  assert.deepEqual(context.evolutionViewStates.value[60].focusIds, [96]);
  send({ focusIds: [96], focusedId: 96 });
  assert.equal(context.redraws, 1);
});

test('entering evolution clears old focus but keeps expansion and the entry detail entity', () => {
  const fixture=hostFixture();
  fixture.host.state.viewStates[60]={expanded:[68],focusIds:[115],focusedId:115};
  const navigation=createEvolutionNavigation({host:fixture.host,
    data:{entities:()=>new Map([[60,{id:60,type:'机构'}]])},
    selection:{entity:fixture.selectedId,mode:fixture.viewMode,compositionFocus:{value:null},locked:{value:false},notice:{value:''}},
    actions:{setEntry(){},render(){}},
  });
  navigation.enterInstitutionEvolutionView(60);
  assert.deepEqual(fixture.host.state.viewStates[60].focusIds, []);
  assert.deepEqual(fixture.host.state.viewStates[60].expanded, [68]);
  assert.equal(fixture.selectedId.value, 60);
  fixture.host.dispose();
});
