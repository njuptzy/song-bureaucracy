import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { updateFocusSelection } from '../../src/institution-evolution/focus_selection.js';
const source = [readFileSync(new URL('../../src/institution-evolution/ribbon_warp.js', import.meta.url), 'utf8'), readFileSync(new URL('../../src/institution-evolution/ribbon_bridge.js', import.meta.url), 'utf8')].join('\n');
const extract = name => {
 const start = source.indexOf(`function ${name}(`);
 return source.slice(start, source.indexOf('\n}', start) + 2);
};
function setup() {
 const calls = [];
 const state = { selected: null, focusIds: new Set() };
 const context = vm.createContext({ sideState: state, updateFocusSelection,
 lastModel: { orgById: new Map([1,2,3].map(id => [id, { id }])) }, lastData: {},
 revealOrg: org => calls.push(['reveal', org.id]), resetZoom: () => {}, animateNext: false,
 draw: () => calls.push(['draw']), openDrawer: (_, org) => calls.push(['detail', org.id]),
 tellParent: id => calls.push(['parent', id]), notifyDirectViewState: () => calls.push(['state']),
 renderFocusControls: () => {}, restSelection: () => {}, directState: { ctxExpanded: false } });
 vm.runInContext(extract('selectOrg')+'\n'+extract('clearSelection'), context);
 return { context, state, calls };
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

test('actual iframe restoration retains multiple members and an explicitly empty focus', () => {
 const { context: c, state: s } = setup();
 c.clearTimeout = () => {}; c.viewStateNotifyTimer = 0;
 c.EMBED = true; c.CONFIG = {root:['根']};
 c.lastModel.orgByTitle = new Map([['根',{id:99}]]);
 c.directState = {expanded:new Set(),collapsed:new Set(),showUndated:false};
 c.window = {parent:{},location:{origin:'http://local'}};
 c.document = {getElementById:()=>null}; c.lastViewStateSignature=null;
 vm.runInContext(extract('currentDirectViewState')+'\n'+extract('restoreDirectViewState'),c);
 const restore = state => c.restoreDirectViewState({source:c.window.parent,origin:'http://local',
  data:{type:'evolution:restore-view-state',rootId:99,state}});
 restore({expanded:[],collapsed:[],focusIds:[1,2],focusedId:1});
 assert.deepEqual([...s.focusIds],[1,2]); assert.equal(s.selected,1);
 restore({expanded:[],collapsed:[],focusIds:[],focusedId:null});
 assert.equal(s.focusIds.size,0); assert.equal(s.selected,null);
});
