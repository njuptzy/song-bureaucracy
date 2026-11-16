/**
 * 编制视图特性装配模块：整合共享编制领域模型、层级内嵌编制卡控制器与独立编制视图渲染器。
 */
import { toRaw } from 'vue';
import { createCompositionModel } from '../domain/composition.js';
import { createInlineCompositionController } from '../views/composition/inline_controller.js';
import { createCompositionRenderer } from '../views/composition/renderer.js';
import { INLINE_TITLE_POLYGON_BOUNDS } from '../layout/inline_composition.js';
import { appendSelectedNodeFrame, appendObservedNodeFrame } from '../views/hierarchy/node_chrome.js';

/** Composition feature assembly: shared model, inline card, and standalone renderer. */
export function createCanvasComposition({data,selection,step,geometry,presentation,actions}) {
  const getData=()=>toRaw(data.get());
  const model=createCompositionModel({getData,getIndex:data.index,getSnapshot:data.snapshot,
    getStepReveal:()=>step.reveal.value,getObservedEntityId:step.observedId});
  const inline=createInlineCompositionController({model,getData,getIndex:data.index,getSnapshot:data.snapshot,
    getSelection:()=>({expandedDetailId:selection.expanded.value,inlineDetailOfficialId:selection.official.value,
      jumpHighlightOfficialId:selection.highlight.value,jumpHighlightStartedAt:selection.highlightStart(),
      jumpHighlightPulseMs:selection.pulseMs,reparentChildId:selection.reparentChild()}),
    actions:{
      selectOfficial(entityId,officialId,isSelected){
        selection.expanded.value=entityId;selection.official.value=isSelected?null:officialId;
        selection.id.value=isSelected?entityId:officialId;actions.resetScroll();selection.field.value='duty';actions.refresh();
      },
      closeCard(entityId){
        step.clearBase();
        if(step.reveal.value)step.reveal.value={...step.reveal.value,
          closedCompositionIds:[...new Set([...(step.reveal.value.closedCompositionIds||[]),entityId])]};
        selection.expanded.value=null;selection.official.value=null;actions.refresh();
      },
    },
    presentation:{...presentation,decorateCard(card,label,entity,nodeData){
      if(nodeData?.isGhost && label?.parentElement)presentation.ghost(label.parentElement,INLINE_TITLE_POLYGON_BOUNDS,nodeData);
      if(!nodeData?.isGhost && entity.id===selection.id.value)appendSelectedNodeFrame(card,INLINE_TITLE_POLYGON_BOUNDS,label);
      if(entity.id===step.observedId() || (!nodeData?.isGhost && step.isRenamed(entity.id)))appendObservedNodeFrame(card,INLINE_TITLE_POLYGON_BOUNDS);
      else {
        const mark=step.marks().get(entity.id)||(model.stepCompositionOfficials(entity.id).size?'编制变化':null);
        if(mark)presentation.stepFrame(card,INLINE_TITLE_POLYGON_BOUNDS,mark);
      }
      if(!nodeData?.isGhost)presentation.possible(card,entity.id,label);
    }},
  });
  const renderer=createCompositionRenderer({getSelectedId:()=>selection.id.value,getFocus:selection.focus,
    getIndex:data.index,childrenFor:data.children,staffFor:data.staff,getBounds:geometry.bounds,
    actions:{selectEntity:actions.selectEntity,showHover:actions.showHover,
      scheduleHideHover:actions.scheduleHideHover,hideHover:actions.hideHover}});
  return {model,inline,...renderer};
}
