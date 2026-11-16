import test from 'node:test';
import assert from 'node:assert/strict';
import { ref, computed, effectScope, nextTick } from 'vue';
import { createCanvasStore } from '../../src/state/canvas_store.js';
import { createCanvasSession } from '../../src/state/canvas_session.js';
import { createHierarchyExpansionSession } from '../../src/state/hierarchy_expansion_session.js';

function setup() {
  const refs={...createCanvasStore({}), viewMode:ref('hierarchy'), viewModeLocked:ref(false),
    selectedCategory:ref('中央机构'), evolutionEntryNotice:ref(''), institutionEvolutionOn:ref(false),evolutionCaseKey:ref('root'),evolutionEntity:ref({rootId:1,key:'root'}),
    evolutionViewStates:ref({}),evolutionFrameKey:ref('1')};
  refs.evolutionCase=computed(()=>refs.evolutionEntity.value);
  const expansion={expandedHierarchyPath:[1],collapsedHierarchyIds:new Set([2]),expandedInstitutionGroupIds:['group'],lastExpandedHierarchyId:1,lastExpandedInstitutionGroupId:'group'};
  const pan={x:12,y:24,focusId:null};const composition={scrollOffset:30};
  const exp=createHierarchyExpansionSession({expansion,pan,composition,
    expandedDetailId:refs.expandedDetailId,inlineDetailOfficialId:refs.inlineDetailOfficialId,
    selectedId:refs.selectedId,persistedHierarchyExpansion:refs.persistedHierarchyExpansion});
  const calls=[];const state={ready:true,replaceInitialState:true,replaceDetailState:false};
  const pick=keys=>Object.fromEntries(keys.split(' ').map(key=>[key,refs[key]]));
  const scope=effectScope();
  const session=scope.run(()=>createCanvasSession({
    selection:pick('viewMode viewModeLocked selectedRange pendingRange timelineSelectionActive selectedId intraYearAnchorId intraYearMoment observationCleared selectedCategory'),
    hierarchy:{...pick('rowCollapseEnabled showVirtualNodes persistedHierarchyExpansion expandedDetailId inlineDetailOfficialId hierarchyReturnNotice hierarchySelectedLink stripSelectedRelation jumpHighlightId jumpHighlightOfficialId'),hierarchyExpansion:expansion,applyHierarchyExpansion:exp.applyHierarchyExpansion},
    evolution:pick('evolutionEntryNotice changeTrackEntityId changeTrackGroup focusedTransition'),
    composition:pick('compositionFocusId'),
    institutionEvolution:{...pick('institutionEvolutionOn evolutionCaseKey evolutionCase evolutionEntity evolutionViewStates evolutionFrameKey'),state,
      cancelEvolutionSelectionTimer:()=>calls.push('cancel'),evolutionDescriptorFor:id=>id?{rootId:id,key:`${id}`}:null,
      syncEvolutionRoute:active=>calls.push(['route',active]),postEvolutionSelection:()=>calls.push('selection'),postEvolutionViewState:()=>calls.push('viewstate')},
    viewModes:['hierarchy','composition'],yearMin:960,yearMax:1279,getFixedViewMode:()=> 'composition',initialHierarchyJump:true,
    renderTemplate:()=>calls.push('render'),flushTimelineRefresh:()=>calls.push('refresh'),
    onStateChange:(snapshot,options)=>calls.push(['state',snapshot,options]),onDetailEntityChange:id=>calls.push(['detail',id]),
  }));
  return {refs,exp,expansion,session,pan,composition,calls,state,scope};
}
test('展开状态恢复复制数组、保留集合身份并恢复焦点，不保存平移',()=>{
  const h=setup();const saved=h.exp.captureHierarchyExpansion();const collapsed=h.expansion.collapsedHierarchyIds;
  h.exp.applyHierarchyExpansion(saved);saved.expandedHierarchyPath.push(99);
  assert.deepEqual(h.expansion.expandedHierarchyPath,[1]);assert.equal(h.expansion.collapsedHierarchyIds,collapsed);
  assert.deepEqual(h.pan,{x:0,y:0,focusId:1});assert.equal(h.composition.scrollOffset,0);h.scope.stop();
});
test('会话恢复约束时间范围、拒绝跨年月份并保留锁定视图',()=>{
  const h=setup();h.refs.viewModeLocked.value=true;
  h.session.restoreCanvasState({viewMode:'hierarchy',institutionEvolutionView:true,selectedRange:[1300,900],intraYearMoment:1082.4});
  assert.equal(h.refs.viewMode.value,'composition');assert.equal(h.refs.institutionEvolutionOn.value,false);
  assert.deepEqual(h.refs.selectedRange.value,[960,1279]);assert.equal(h.refs.intraYearMoment.value,null);
  assert.ok(h.calls.includes('render'));h.scope.stop();
});
test('初次历史同步替换记录；恢复同一沿革frame后重发选中与视口',async()=>{
  const h=setup();assert.equal(h.calls[0][2].replace,true);assert.equal(h.state.replaceInitialState,false);
  h.refs.institutionEvolutionOn.value=true;h.session.restoreCanvasState({viewMode:'hierarchy',institutionEvolutionView:true,institutionEvolutionEntityId:1,selectedId:7,selectedRange:[1082,1082],intraYearMoment:1082.4});
  assert.equal(h.state.restoredSelection,null);assert.ok(h.calls.includes('selection'));assert.ok(h.calls.includes('viewstate'));
  h.session.history.replaceOnSync=false;await nextTick();
  const last=h.calls.filter(c=>Array.isArray(c)&&c[0]==='state').at(-1);assert.equal(last[2].replace,false);
  assert.equal(last[1].intraYearMoment,1082.4);h.scope.stop();
});
