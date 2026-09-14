/** 时间锚点不参加文字避让：四泳道共用基线，只有注释向下排布。 */
export function layoutTimelineAnnotations(marks, baseline, lane, plotWidth) {
  const compactRow=marks.length>0 && marks.every(mark=>mark.compactObservation) && lane!=='staff';
  const levels=[];
  const seen=new Set();
  const result=[];
  for(const mark of marks){
    const event=['evolution','duty'].includes(lane) || mark.compactObservation;
    const width=mark.width;
    const gap=mark.compactObservation?10:19;
    const half=mark.compactObservation?6:12;
    const labelX=event?(mark.x+gap+width<=plotWidth?mark.x+gap:Math.max(0,mark.x-width-gap)):Math.min(plotWidth-width,Math.max(0,mark.x-width/2));
    const left=event?Math.min(mark.x-half,labelX):labelX;
    let level=levels.findIndex(end=>left>end+(mark.compactObservation?4:8));
    if(level<0)level=levels.length;
    levels[level]=event?Math.max(mark.x+half,labelX+width):labelX+width;
    const labelY=baseline+(compactRow?10:18)+level*(lane==='staff'?32:compactRow?18:26);
    result.push({...mark,y:baseline,labelX:lane==='duty' && marks.length===1?Math.min(plotWidth-width,mark.x+35):labelX,labelY:lane==='duty' && marks.length===1?baseline-6:labelY,level,showAnchor:!seen.has(mark.x),calloutX:event && !(lane==='duty'&&marks.length===1)?mark.x:null,calloutY:labelY+6});
    seen.add(mark.x);
  }
  return result;
}

/** Route leaders to visual edges, masking every intervening glyph and label. */
export function annotationLeaderPaths(marks,baseline,lane){
  const glyphEdge=m=>m.compactObservation?6.5:8;
  const boxes=[];
  for(const m of marks){
    const cx=m.calloutX??m.x,cy=m.calloutX==null?m.y:m.calloutY;
    const edge=glyphEdge(m);
    boxes.push({x1:cx-edge,x2:cx+edge,y1:cy-edge,y2:cy+edge});
    if(!m.hideLabel)boxes.push({x1:m.labelX-2,x2:m.labelX+m.width+2,y1:m.labelY-2,y2:m.labelY+(lane==='staff'?26:12)+2});
  }
  function clipped(x1,y1,x2,y2){
    const vertical=x1===x2,a=vertical?y1:x1,b=vertical?y2:x2;
    let spans=[[Math.min(a,b),Math.max(a,b)]];
    for(const box of boxes){
      if(vertical?(x1<box.x1||x1>box.x2):(y1<box.y1||y1>box.y2))continue;
      const lo=vertical?box.y1:box.x1,hi=vertical?box.y2:box.x2;
      spans=spans.flatMap(([s,e])=>hi<=s||lo>=e?[[s,e]]:[[s,Math.min(e,lo)],[Math.max(s,hi),e]].filter(([u,v])=>v>u));
    }
    return spans.filter(([s,e])=>e-s>.5).map(([s,e])=>vertical?`M ${x1} ${s} V ${e}`:`M ${s} ${y1} H ${e}`).join(' ');
  }
  return marks.map(m=>{
    if(m.hideLabel || m.labelY<=baseline+8)return '';
    if(m.calloutX!=null)return clipped(m.x,baseline,m.calloutX,m.calloutY-glyphEdge(m));
    // Baseline endpoints connect from below the symbol around the label column.
    const nearby=marks.filter(other=>!other.hideLabel && other.labelY>baseline && other.labelX<=m.labelX+m.width && other.labelX+other.width>=m.labelX);
    const corridor=Math.max(1,Math.min(...nearby.map(other=>other.labelX))-6);
    const bend=baseline+10, target=m.labelY+6;
    return [clipped(m.x,baseline,m.x,bend),clipped(m.x,bend,corridor,bend),clipped(corridor,bend,corridor,target),clipped(corridor,target,m.labelX-3,target)].join(' ');
  });
}
