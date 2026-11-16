/**
 * 层级视图时间步进与变化跳转装配模块：整合前后变化年定位、分步证据揭示与分支展开保持逻辑。
 */
import { createChangeJump } from '../views/hierarchy/change_jump.js';
import { computed } from 'vue';
import { createStepEvidence } from '../domain/step_evidence.js';
import { createTemporalFocus } from '../domain/temporal_focus.js';
import { createStepExpansion } from '../views/hierarchy/step_expansion.js';
import { createStepController, createStepRevealState } from '../views/hierarchy/step_controller.js';
import { createTemporalNavigation } from '../views/hierarchy/temporal_navigation.js';
import { createTimelineCommit } from '../views/hierarchy/timeline_commit.js';
import { createHierarchyKeyboard } from '../views/hierarchy/keyboard.js';
import { createTimePickers } from '../panels/time_pickers.js';
import { createIdlePrewarmer } from '../workers/idle_prewarm.js';
import { navigationDataIdentity } from '../state/navigation_data_identity.js';

/** Composition root for navigation. State is allocated before dependent controllers;
 * all external reads/actions are explicit feature ports, never component globals. */
export function createHierarchyNavigationFeature({selection, observation, data, hierarchy,
  composition, rendering, yearMin, yearMax}) {
  const {viewMode, selectedId, selectedRange, pendingRange, timelineSelectionActive,
    intraYearMoment, navigationStep, stepReveal, ghostDetailSelection, stepDetailsOpen,
    monthPicker, comparePicker, compareYearInput, selectedCategory, evolutionEntryContext,
    hierarchyReturnNotice, focusedTransition, changeTrackEntityId, hierarchyAnimationEnabled, institutionEvolutionActive} = selection;
  const stepState = createStepRevealState();
  const getSnapshot = () => data.model.currentSnapshot.value;
  const getIndex = () => data.model.index;
  const {yearSnapshot,singleSelectedYear,activeIntraYearMoment,currentIntraYearStages,
    intraYearStagesFor,currentCanvasYear} = data.model;
  const currentHierarchySvg = () => viewMode.value === 'hierarchy' ? rendering.getSvg() || null : null;
  const restoreExpansionKeepingPan = saved => {
    const {x,y} = hierarchy.pan;
    hierarchy.session.applyHierarchyExpansion(saved);
    hierarchy.pan.x=x; hierarchy.pan.y=y;
  };
  const temporalFocus = createTemporalFocus({getData:data.get, getSnapshot,
    getNavigationStep:()=>navigationStep.value, getStages:currentIntraYearStages,
    getObservedId:observation.entityId, getMoment:activeIntraYearMoment,
    getYear:singleSelectedYear, getMode:()=>viewMode.value, yearSnapshot, yearMin});
  const stepEvidence = createStepEvidence({getChangesInfo:()=>stepReveal.value, getSnapshot,
    getObservedId:observation.entityId, getIndex, getGhostPlan:()=>stepState.ghostPlan,
    getData:data.get, titleOf:data.titleOf});
  const stepComposition = {
    get expandedId(){return composition.expandedId.value;},set expandedId(value){composition.expandedId.value=value;},
    get officialId(){return composition.officialId.value;},set officialId(value){composition.officialId.value=value;},
    get field(){return composition.field.value;},set field(value){composition.field.value=value;},
    get scrollOffset(){return composition.scroll.offset;},set scrollOffset(value){composition.scroll.offset=value;},
    displayStaffFor:composition.displayStaffFor,barPitch:composition.barPitch,
  };
  const stepExpansion = createStepExpansion({expansion:hierarchy.expansion, getSnapshot,
    getObservedId:observation.entityId, getIndex, getCategory:()=>selectedCategory.value,
    getEdges:hierarchy.queries.hierarchyEdgesForView, focusContext:hierarchy.focus,
    ghostPlacement:stepEvidence.observedGhostPlacement,
    setPanFocus:id=>{hierarchy.pan.focusId=id;},composition:stepComposition});
  const stepController = createStepController({state:stepState,
    refs:{navigation:navigationStep,reveal:stepReveal,detailsOpen:stepDetailsOpen,ghostSelection:ghostDetailSelection},
    expansion:hierarchy.expansion,composition:stepComposition,getSnapshot,getObservedId:observation.entityId,
    factsAt:temporalFocus.observedFactsAt,currentChangeInfo:temporalFocus.currentStepChangeInfo,
    captureExpansion:hierarchy.session.captureHierarchyExpansion,clearMoveFocus:rendering.clearMoveFocus,
    childrenFor:hierarchy.queries.childrenFor,...stepExpansion});
  const timePickers = createTimePickers({monthPicker,comparePicker,compareYearInput,
    getData:data.get,getHost:rendering.getHost,getYear:singleSelectedYear,getStages:currentIntraYearStages,
    getMoment:activeIntraYearMoment,stagesFor:intraYearStagesFor,stageContaining:temporalFocus.stageContaining,yearMin,yearMax});
  const timelineCommit = createTimelineCommit({
    selection:{selectedRange,pendingRange,monthPicker,intraYearMoment,timelineSelectionActive,selectedId},
    focus:{evolutionEntryContext,hierarchyReturnNotice,focusedTransition,changeTrackEntityId},
    display:{viewMode,stepReveal,institutionEvolutionActive,hierarchyAnimationEnabled,isEvolutionCanvasMode:()=>viewMode.value==='evolution'},
    pan:hierarchy.pan,yearMin,yearMax,getSvg:rendering.getSvg,reducedMotion:rendering.reducedMotion,
    getData:data.get,getChangeIndex:()=>getIndex().structuralChangeIndex,getEntity:id=>getIndex().entityMap.get(id),yearSnapshot,
    expandAllChangedBranches:hierarchy.expandYear,focusHierarchyContext:hierarchy.focus,
    refreshTemplate:rendering.refresh,updateDetails:rendering.updateDetails,playHierarchyTransition:rendering.playTransition});
  const stepPrewarmer = createIdlePrewarmer({getIdentity:()=>navigationDataIdentity(data.get())});
  function prefetchStepNeighbors(year) {
    stepPrewarmer.schedule([
      ()=>year<yearMax && yearSnapshot(year+1),()=>year<yearMax && intraYearStagesFor(year+1),
      ()=>year>yearMin && intraYearStagesFor(year-1),
    ]);
  }
  const temporalNavigation = createTemporalNavigation({
    selection:{mode:viewMode,moment:intraYearMoment,range:selectedRange,active:timelineSelectionActive,navigation:navigationStep},monthPicker,
    compare:{get year(){return timePickers.compareYear.value;},get currentText(){return timePickers.compareCurrentText.value;},close:timePickers.closeComparePicker},
    getYear:singleSelectedYear,getCanvasYear:currentCanvasYear,getStages:currentIntraYearStages,stagesFor:intraYearStagesFor,
    getMoment:activeIntraYearMoment,stageContaining:temporalFocus.stageContaining,getChangeTimeline:observation.timeline,
    getRevealBase:()=>stepState.base,yearMin,yearMax,
    actions:{prepareReveal:stepController.prepareStepReveal,settleReveal:stepController.settleStepReveal,
      restoreExpansion:restoreExpansionKeepingPan,commitRange:timelineCommit.commitTimelineRange,
      expandYear:hierarchy.expandYear,prefetch:prefetchStepNeighbors,refresh:rendering.refresh}});
  const jumpToNodeChange=createChangeJump({observation,navigationStep,intraYearMoment,
    getRevealBase:()=>stepState.base,restoreExpansion:restoreExpansionKeepingPan,
    settleStepReveal:stepController.settleStepReveal,applyStepReveal:stepController.applyStepReveal,
    intraYearStagesFor,hasFocusChanges:temporalFocus.hasFocusChanges,singleSelectedYear,
    commitRange:timelineCommit.commitTimelineRange,prefetchStepNeighbors,refresh:rendering.refresh});
  const hierarchyKeyboard = createHierarchyKeyboard({getSvg:currentHierarchySvg,
    getAnchorId:()=>observation.anchor.value,getSummary:observation.summary,titleOf:data.titleOf,
    jumpTo:jumpToNodeChange,stepYear:temporalNavigation.stepHierarchyYear});
  const stepDetailLines=computed(()=>data.changeLines((stepReveal.value||temporalFocus.currentStageChangeInfo())?.changes));
  return {stepController,stepEvidence,stepExpansion,temporalFocus,temporalNavigation,timelineCommit,
    timePickers,hierarchyKeyboard,stepPrewarmer,stepDetailLines,currentHierarchySvg,
    restoreExpansionKeepingPan,prefetchStepNeighbors,jumpToNodeChange};
}
