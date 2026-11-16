import { scaleLinear } from 'd3';
import { HISTORY_GEOMETRY } from './history_geometry.js';
import { sourceMainRight, sourceSidebarBounds } from './source_sidebar_layout.js';

/** Shared year-to-design mapping for hierarchy and the embedded institutional timeline. */
export function createTimelineGeometry({yearMin,scaleEnd}) {
  const axisInset=24;
  const evolutionInset=10;
  const state={frameRight:1813.32,frameLeft:503.48-24,min:503.48,max:1813.32-axisInset,yearWidth:0};
  const scale=scaleLinear().domain([yearMin,scaleEnd]).range([state.min,state.max]).clamp(true);
  state.yearWidth=scale(yearMin+1)-scale(yearMin);
  function designX(x) {
    return state.min+(x-HISTORY_GEOMETRY.startX)*(state.max-state.min)/(HISTORY_GEOMETRY.endX-HISTORY_GEOMETRY.startX);
  }
  function apply({institutionEvolutionActive,sourcePanelOpen,sourcePanelWidth,mainAreaLeft,range,warp}) {
    state.frameRight=institutionEvolutionActive
      ? sourceSidebarBounds(!sourcePanelOpen,false,sourcePanelWidth).x-4
      : sourceMainRight(sourcePanelOpen,sourcePanelWidth);
    state.max=state.frameRight-(institutionEvolutionActive?evolutionInset:axisInset);
    state.frameLeft=mainAreaLeft+3.48;
    state.min=state.frameLeft+(institutionEvolutionActive?evolutionInset:axisInset);
    const activeWarp=institutionEvolutionActive?warp:null;
    scale.domain(activeWarp?activeWarp.years:institutionEvolutionActive?range:[yearMin,scaleEnd]);
    scale.range(activeWarp?activeWarp.fr.map(f=>state.min+f*(state.max-state.min)):[state.min,state.max]);
    state.yearWidth=scale(yearMin+1)-scale(yearMin);
  }
  return {state,scale,designX,apply};
}
