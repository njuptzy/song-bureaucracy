/** Moves the observation to an exact change moment, preserving its evidence baseline. */
export function createChangeJump({observation,navigationStep,intraYearMoment,getRevealBase,
  restoreExpansion,settleStepReveal,applyStepReveal,intraYearStagesFor,hasFocusChanges,
  singleSelectedYear,commitRange,prefetchStepNeighbors,refresh}) {
  function jumpToNodeChange(nodeData,target) {
    observation.cleared.value=false;
    const year=typeof target==='number'?target:target.year;
    if(getRevealBase()) restoreExpansion(getRevealBase());
    settleStepReveal();navigationStep.value=null;observation.pinned.value=null;
    if(nodeData.isVirtual){observation.focusGroup(nodeData);intraYearMoment.value=null;}
    else {
      observation.group.value=null;observation.anchor.value=nodeData.id;
      if(Number.isFinite(target?.moment)) {
        intraYearMoment.value=target.moment;navigationStep.value={...target,entityId:nodeData.id};
      } else {
        const stages=intraYearStagesFor(year);
        const first=stages.findIndex(stage=>hasFocusChanges(stage.changes));
        intraYearMoment.value=first>=0?stages[first].moment:null;
      }
    }
    if(singleSelectedYear()===year){applyStepReveal();refresh();return;}
    commitRange([year,year],{beforeRender:applyStepReveal});
    prefetchStepNeighbors(year);
  }
  return jumpToNodeChange;
}
