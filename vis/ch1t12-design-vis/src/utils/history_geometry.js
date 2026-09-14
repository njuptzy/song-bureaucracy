// Original hierarchy artboard coordinates; both page timelines share them.
export const HISTORY_GEOMETRY=Object.freeze({left:80.85,top:909.73,right:1586.78,bottom:1024,startX:221.63,endX:1546.36});
export function historyYearX(year,start=960,end=1279){
 const g=HISTORY_GEOMETRY;
 return g.startX+Math.max(0,Math.min(1,(year-start)/(end+1-start)))*(g.endX-g.startX);
}
