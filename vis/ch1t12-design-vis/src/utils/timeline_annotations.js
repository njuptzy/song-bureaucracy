/** 时间锚点不参加文字避让：四泳道共用基线，只有注释向下排布。 */
export function layoutTimelineAnnotations(marks, baseline, lane, plotWidth) {
  const levels=[];
  const seen=new Set();
  const result=[];
  for(const mark of marks){
    const event=['evolution','duty'].includes(lane) || mark.compactObservation;
    const width=mark.width;
    const labelX=event?(mark.x+19+width<=plotWidth?mark.x+19:Math.max(0,mark.x-width-19)):Math.min(plotWidth-width,Math.max(0,mark.x-width/2));
    const left=event?Math.min(mark.x-12,labelX):labelX;
    let level=levels.findIndex(end=>left>end+8);
    if(level<0)level=levels.length;
    levels[level]=event?Math.max(mark.x+12,labelX+width):labelX+width;
    const labelY=baseline+18+level*(lane==='staff'?32:26);
    result.push({...mark,y:baseline,labelX:lane==='duty' && marks.length===1?Math.min(plotWidth-width,mark.x+35):labelX,labelY:lane==='duty' && marks.length===1?baseline-6:labelY,level,showAnchor:!seen.has(mark.x),calloutX:event && !(lane==='duty'&&marks.length===1)?mark.x:null,calloutY:labelY+6});
    seen.add(mark.x);
  }
  return result;
}
