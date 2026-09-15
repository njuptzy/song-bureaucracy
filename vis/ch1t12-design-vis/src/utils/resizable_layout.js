import {HISTORY_DOMAIN_RIGHT_INSET,HISTORY_LEGEND_GAP} from './history_geometry.js';
export const ENCODING_MIN_WIDTH=218.49;
export const LAYOUT_KEY='song-timeline-pane-layout-v1';
export const DEFAULT_LAYOUT=Object.freeze({sidebar:507,undated:ENCODING_MIN_WIDTH,ai:216,correction:300,lanes:null,sidebarCollapsed:false});
export const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
export function readLayout(storage){
  try{const raw=JSON.parse(storage?.getItem(LAYOUT_KEY)||'null')||{};return {
    sidebar:clamp(Number(raw.sidebar)||507,420,620),undated:clamp(Number(raw.undated)||ENCODING_MIN_WIDTH,ENCODING_MIN_WIDTH,320),
    ai:clamp(Number(raw.ai)||216,170,400),correction:clamp(Number(raw.correction)||300,280,450),
    sidebarCollapsed:raw.sidebarCollapsed===true,
    lanes:raw.lanes && Object.values(raw.lanes).every(v=>Number.isFinite(v)&&v>0)?raw.lanes:null};
  }catch{return {...DEFAULT_LAYOUT};}
}
export function resizeAdjacent(sizes,index,delta,min=100){
  const result=[...sizes];if(index<0||index>=sizes.length-1)return result;
  const total=result[index]+result[index+1],floor=Math.min(min,total/2);
  result[index]=clamp(result[index]+delta,floor,total-floor);result[index+1]=total-result[index];return result;
}
export function fitPaneWeights(ids,weights,fallback,total,min=100){
  if(!weights||ids.some(id=>!Number.isFinite(weights[id])))return fallback;
  const floor=Math.min(min,total/ids.length),extra=total-floor*ids.length;
  const values=ids.map(id=>Math.max(0,weights[id]-floor)),sum=values.reduce((a,b)=>a+b,0);
  return values.map(v=>floor+extra*(sum?v/sum:1/ids.length));
}

export function sidebarLeftFor(panes){return 1802.55-(panes.sidebarCollapsed?0:panes.sidebar);}

export function timelinePaneGeometry(panes, base){
 const laneWidth=sidebarLeftFor(panes)-(panes.sidebarCollapsed?0:22)-base.laneLeft;
 const plotWidth=laneWidth-base.labelWidth-panes.undated;
 return {...base,laneWidth,plotWidth,domainWidth:plotWidth-HISTORY_LEGEND_GAP-HISTORY_DOMAIN_RIGHT_INSET,dividerX:base.plotLeft+plotWidth};
}
