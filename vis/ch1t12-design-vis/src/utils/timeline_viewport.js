// Shared coordinates, measured from song-project 23:2 (1920 × 1080).
export const TIMELINE_GEOMETRY = Object.freeze({
  laneLeft:80.85, laneTop:168, laneWidth:1192.7, laneHeight:735.73,
  labelWidth:124.457, plotWidth:813.602, domainWidth:789.686,
  plotLeft:205.307, dividerX:1018.909, historyTop:909.73, historyBottom:1024,
});
export const FULL_SONG = Object.freeze([960,1279]);
export function normalizeWindow(range) {
  if (!Array.isArray(range) || range.length<2 || !range.every(Number.isFinite)) return [...FULL_SONG];
  let start=Math.round(Math.min(...range)),end=Math.round(Math.max(...range));
  const span=Math.min(319,Math.max(10,end-start));
  start=Math.max(960,Math.min(1279-span,start));
  return [start,start+span];
}
export function yearPosition(year,range,width=TIMELINE_GEOMETRY.domainWidth) {
  return (year-range[0])/(range[1]-range[0])*width;
}
export function panWindow(range,direction) {
  const step=Math.max(1,Math.round((range[1]-range[0])*.2));
  return normalizeWindow(range.map(year=>year+direction*step));
}
export function zoomWindow(range,factor,anchor=(range[0]+range[1])/2) {
  const span=range[1]-range[0],nextSpan=Math.min(319,Math.max(10,Math.round(span*factor)));
  const center=Math.max(range[0],Math.min(range[1],anchor));
  const start=Math.round(center-nextSpan*(center-range[0])/span);
  return normalizeWindow([start,start+nextSpan]);
}
export function fitWindow(dates) {
  const known=dates.filter(d=>d?.start!=null && d.end>=960 && d.start<=1279);
  if(!known.length)return [...FULL_SONG];
  const min=Math.max(960,Math.min(...known.map(d=>d.start))),max=Math.min(1279,Math.max(...known.map(d=>d.end)));
  const pad=Math.max(5,Math.ceil((max-min)*.05));
  return normalizeWindow([Math.max(960,min-pad),Math.min(1279,max+pad)]);
}
export function dateInWindow(date,range) {
  return date?.start!=null && date.end>=range[0] && date.start<=range[1];
}
