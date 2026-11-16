import test from 'node:test';
import assert from 'node:assert/strict';
import { ref } from 'vue';
import { createCanvasStore } from '../../src/state/canvas_store.js';
import { createHierarchyNavigationFeature } from '../../src/app/hierarchy_navigation_feature.js';

test('导航feature在构建时不读取尚未装配的观察/数据服务，临时状态先于控制器建立',()=>{
  const store=createCanvasStore({});
  const selection={...store,viewMode:ref('hierarchy'),selectedCategory:ref('中央机构'),institutionEvolutionActive:ref(false)};
  const expansion={expandedHierarchyPath:[],expandedInstitutionGroupIds:[],collapsedHierarchyIds:new Set()};
  let reads=0;
  const deferred=()=>{reads++;throw Error('构造期间不应读取runtime服务');};
  const feature=createHierarchyNavigationFeature({selection,
    observation:{entityId:deferred,timeline:deferred,summary:deferred,focusGroup:deferred,
      cleared:store.observationCleared,pinned:store.pinnedNodeChange,group:store.nodeChangeGroupFocus,anchor:store.intraYearAnchorId},
    data:{get:deferred,titleOf:String,changeLines:()=>[],model:{currentSnapshot:ref(null),
      yearSnapshot:deferred,singleSelectedYear:deferred,activeIntraYearMoment:deferred,
      currentIntraYearStages:deferred,intraYearStagesFor:deferred,currentCanvasYear:deferred}},
    hierarchy:{expansion,session:{applyHierarchyExpansion:deferred,captureHierarchyExpansion:deferred},
      pan:{x:0,y:0},queries:{hierarchyEdgesForView:deferred,childrenFor:deferred},focus:deferred,expandYear:deferred},
    composition:{expandedId:ref(null),officialId:ref(null),field:ref('duty'),scroll:{offset:0},displayStaffFor:deferred,barPitch:16},
    rendering:{getSvg:deferred,getHost:deferred,reducedMotion:deferred,refresh:deferred,
      updateDetails:deferred,playTransition:deferred,clearMoveFocus:deferred},yearMin:960,yearMax:1279});
  assert.equal(reads,0);
  assert.deepEqual(feature.stepController.state,{base:null,visibleIds:null,ghostPlan:null});
  assert.equal(typeof feature.timelineCommit.commitTimelineRange,'function');
  feature.stepPrewarmer.dispose();
});
