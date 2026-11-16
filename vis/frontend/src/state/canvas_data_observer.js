import { watch } from 'vue';

/** Evidence hydration updates details only; structural replacement resets derived navigation. */
export function createCanvasDataObserver({getData,model,getDetailContext,getMount,
  resetReveal,scheduleChanges,updateDetails,refreshTemplate}) {
  function onData(data) {
    model.rebuild(data);
    const detailOnly=data?.detailUpdateEntityId!=null && !data?.revisionPreview;
    if (detailOnly) {
      const svg=getMount()?.querySelector('svg.live-design-svg');
      const detail=getDetailContext();
      const id=Number(data.detailUpdateEntityId);
      if (svg && (id===Number(detail.selectedId) || detail.focusIds.includes(id)
        || detail.relationSelected || detail.eventEntityIds.includes(id))) {
        updateDetails(svg,{refreshTimeline:false});
      }
      return;
    }
    resetReveal();
    scheduleChanges(data);
    model.invalidate(data);
    if (getMount()) refreshTemplate({rebindStatic:true,rebindControls:true});
  }
  function connect() {return watch(getData,onData,{flush:'post'});}
  return {onData,connect};
}
