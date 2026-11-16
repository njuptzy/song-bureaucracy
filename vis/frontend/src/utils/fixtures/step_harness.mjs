import { INLINE_COMPOSITION } from '../../layout/inline_composition.js';
import { createStepEvidence, addAbsentGhost } from '../../domain/step_evidence.js';
import { createStepExpansion } from '../../views/hierarchy/step_expansion.js';
import { createStepController } from '../../views/hierarchy/step_controller.js';

// The test-facing aliases keep historical fixtures readable; execution uses production modules.
export function attachStepModules(state, names) {
  const composition = {};
  for (const [property, ref] of Object.entries({expandedId:'expandedDetailId', officialId:'inlineDetailOfficialId', field:'inlineDetailField'})) {
    Object.defineProperty(composition, property, {get: () => state[ref]?.value, set: value => {state[ref] ??= {}; state[ref].value = value;}});
  }
  composition.displayStaffFor = id => state.displayStaffFor(id);
  composition.barPitch = INLINE_COMPOSITION.barPitch;
  Object.defineProperty(composition, 'scrollOffset', {get: () => state.inlineComposition?.scrollOffset,
    set: value => {state.inlineComposition ??= {}; state.inlineComposition.scrollOffset = value;}});
  const evidence = createStepEvidence({getChangesInfo: () => state.stepReveal?.value,
    getSnapshot: () => state.currentSnapshot?.value, getObservedId: () => state.observedEntityId?.(),
    getIndex: () => ({entityMap:state.entityMap}), getGhostPlan: () => state.currentGhostPlan,
    getData: () => state.props?.data, titleOf: id => state.titleOf(id)});
  const expansion = createStepExpansion({expansion:state.hierarchyExpansion,
    getSnapshot: () => state.currentSnapshot?.value, getObservedId: () => state.observedEntityId?.(),
    getIndex: () => ({entityMap:state.entityMap, collectiveEntityIds:state.collectiveEntityIds, seatEntityIds:state.seatEntityIds}),
    getCategory: () => state.selectedCategory?.value, getEdges: () => state.hierarchyEdgesForView(),
    focusContext: (...args) => state.focusHierarchyContext(...args),
    ghostPlacement: snapshot => state.observedGhostPlacement ? state.observedGhostPlacement(snapshot) : evidence.observedGhostPlacement(snapshot),
    setPanFocus: id => {state.hierarchyPanFocusId = id;}, composition});
  const controller = createStepController({refs:{navigation:state.navigationStep,
    reveal:state.stepReveal, detailsOpen:state.stepDetailsOpen, ghostSelection:state.ghostDetailSelection},
    expansion:state.hierarchyExpansion, composition, getSnapshot: () => state.currentSnapshot?.value,
    getObservedId: () => state.observedEntityId?.(), factsAt: (...args) => state.observedFactsAt(...args),
    currentChangeInfo: () => state.currentStepChangeInfo(), captureExpansion: () => state.captureHierarchyExpansion(),
    clearMoveFocus: () => state.moveArrows.clearFocus(), childrenFor: id => state.childrenFor(id),
    revealStepChanges: changes => state.revealStepChanges(changes), revealObservedGhost: () => state.revealObservedGhost(),
    stepRelationInstitutions: changes => state.stepRelationInstitutions(changes)});
  for (const [key, property] of Object.entries({stepRevealBase:'base', stepVisibleEntityIds:'visibleIds', currentGhostPlan:'ghostPlan'})) {
    controller.state[property] = state[key] ?? null;
    Object.defineProperty(state,key,{configurable:true,get:()=>controller.state[property],set:value=>{controller.state[property]=value;}});
  }
  state.stepController = controller;
  const methods = {...evidence,...expansion,...controller};
  if (state.observedGhostPlacement) methods.addObservedAbsentGhost = (plan, snapshot) =>
    addAbsentGhost(plan, snapshot, state.observedGhostPlacement(snapshot), state.stepReveal?.value?.changes, state.observedEntityId?.());
  for (const name of names) if (typeof methods[name] === 'function') state[name] = methods[name];
  return new Set(Object.keys(methods));
}
