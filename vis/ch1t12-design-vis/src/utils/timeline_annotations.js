/** 时间锚点不参加文字避让：四泳道共用基线，只有注释向下排布。 */
export function layoutTimelineAnnotations(marks, baseline, lane, plotWidth) {
  const clusters=[];
  for(const mark of marks) {
    let cluster=clusters.at(-1);
    if(!cluster || mark.x-cluster.end>28){cluster={end:mark.x,marks:[]};clusters.push(cluster);}
    cluster.end=mark.x;cluster.marks.push(mark);
  }
  const levels=[];
  const seen=new Set();
  const result=[];
  for(const cluster of clusters)for(const mark of cluster.marks){
    const event=['evolution','duty'].includes(lane);
    const width=mark.width;
    const labelX=event?Math.min(plotWidth-width,cluster.end+30):Math.min(plotWidth-width,Math.max(0,mark.x-width/2));
    const left=event?labelX-26:labelX;
    let level=levels.findIndex(end=>left>end+8);
    if(level<0)level=levels.length;
    levels[level]=labelX+width;
    const labelY=baseline+18+level*(lane==='staff'?32:26);
    result.push({...mark,y:baseline,labelX:lane==='duty' && marks.length===1?Math.min(plotWidth-width,mark.x+35):labelX,labelY:lane==='duty' && marks.length===1?baseline-6:labelY,level,showAnchor:!seen.has(mark.x),calloutX:event && !(lane==='duty'&&marks.length===1)?labelX-16:null,calloutY:labelY+6});
    seen.add(mark.x);
  }
  return result;
}
