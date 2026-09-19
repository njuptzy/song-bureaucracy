/** 时间锚点不参加文字避让：四泳道共用基线，只有注释向下排布。 */
export function layoutTimelineAnnotations(marks, baseline, lane, plotWidth) {
  const hasRange=marks.some(mark=>mark.record?.date?.start!=null && mark.record.date.end!==mark.record.date.start);
  const compactRow=!hasRange && marks.length>0 && marks.every(mark=>mark.compactObservation);
  const baselineObservation=compactRow && lane!=='evolution';
  const levels=[];
  const seen=new Set();
  const result=[];
  // Later dates above earlier dates keep long right-hand labels out of the
  // vertical leaders of the remaining changes. Records and time coordinates stay intact.
  // 演变主线按时间从左到右分配行：同一年的多条记录才能挨在一起，
  // 不会出现“先排的晚年份占了上面的行、同年的记录被挤到下面”造成的大空隙。
  const ordered=lane==='evolution'
    ? [...marks].sort((a,b)=>a.x-b.x)
    : marks.every(mark=>mark.changeAnnotation || mark.compactObservation)?[...marks].sort((a,b)=>b.x-a.x):marks;
  for(const mark of ordered){
    const event=['evolution','duty'].includes(lane) || mark.compactObservation || mark.changeAnnotation;
    const width=mark.width;
    const gap=mark.compactObservation?10:mark.changeAnnotation?8:8;
    const half=mark.compactObservation?6:12;
    // 事件标签一律紧贴圆点右侧（小间距），不再翻到左侧、也不居中；
    // 右侧剩余空间不足时按剩余宽度裁剪标签（CSS 省略号），保证“年份”始终挨着圆点。
    const centered=Math.min(plotWidth-width,Math.max(0,mark.x-width/2));
    let labelX=event?mark.x+gap:centered;
    let labelWidth=event?Math.min(width,Math.max(40,plotWidth-labelX)):width;
    let left=event?Math.min(mark.x-half,labelX):labelX;
    let right=event?Math.max(mark.x+half,labelX+labelWidth):labelX+labelWidth;
    const padding=mark.compactObservation?4:8;
    let level=levels.findIndex(spans=>spans.every(([a,b])=>left>b+padding || right<a-padding));
    // Staff labels can move a few pixels beside their fixed time anchor before
    // consuming another full text row. Keep the year inside the label bounds.
    if(lane==='staff' && !event){
      for(let i=0;i<(level<0?levels.length:level);i++){
        let candidate=left;
        for(const [a,b] of [...levels[i]].sort((a,b)=>a[0]-b[0])){
          if(candidate<=b+padding && candidate+width>=a-padding)candidate=b+padding+1;
        }
        if(candidate-left<=24 && candidate<=mark.x && candidate+width<=plotWidth){
          labelX=candidate;left=candidate;right=candidate+width;level=i;break;
        }
      }
    }
    if(level<0)level=levels.length;
    if(!levels[level])levels[level]=[];
    levels[level].push([left,right]);
    // 机构演变主线的事件标签按 24px 行距排（文字 12px 高，留 12px 空隙），
    // 同行之间不再出现空行，也不会挤到引线穿过图标。
    const baseOffset=baselineObservation?-6:compactRow?10:lane==='evolution'?20:18;
    const levelStep=lane==='staff'&&!mark.changeAnnotation?32:compactRow?18:lane==='evolution'?24:26;
    const labelY=baseline+baseOffset+level*levelStep;
    result.push({...mark,width:labelWidth,y:baseline,labelX:lane==='duty' && marks.length===1 && !hasRange?Math.min(plotWidth-width,mark.x+35):labelX,labelY:lane==='duty' && marks.length===1 && !hasRange?baseline-6:labelY,level,showAnchor:!seen.has(mark.x),calloutX:event && !(lane==='duty'&&marks.length===1&&!hasRange)?mark.x:null,calloutY:labelY+6});
    seen.add(mark.x);
  }
  return result;
}

/** Route leaders to visual edges, masking every intervening glyph and label. */
export function annotationLeaderPaths(marks,baseline,lane){
  const glyphEdge=m=>m.compactObservation?6.2:7;
  const boxes=[];
  for(const m of marks){
    const cx=m.calloutX??m.x,cy=m.calloutX==null?m.y:m.calloutY;
    const edge=glyphEdge(m);
    boxes.push({x1:cx-edge,x2:cx+edge,y1:cy-edge,y2:cy+edge});
    if(!m.hideLabel)boxes.push({x1:m.labelX-1,x2:m.labelX+m.width+1,y1:m.labelY-1,y2:m.labelY+(lane==='staff'&&!m.changeAnnotation?26:12)+1});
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
    // Keep every leader on its time coordinate; leave gaps at intervening labels.
    return clipped(m.x,baseline,m.x,m.labelY-1);
  });
}

/**
 * 存续终点（机构状态=罢废）标签在固定轴带里的排布，以及同一个时间锚点上图标的合并。
 *
 * 1. 终点标签一律排在基线（轴带虚线）上方 `clearance` 像素处，绝不与虚线相交；
 *    同一行两个标签横向冲突时，后一个再向上让一行。
 * 2. 同一个时间锚点只保留一个图标，且保留的那一个表示**机构状态**（启用=起始、罢废=结束），
 *    不表示事件类型：存续线上的圆点/竖线只跟机构状态相关。事件文字仍旧显示在标签里。
 */
export function layoutLifecycleEndLabels(marks, baseline, { rowHeight = 14, clearance = 20, gap = 6 } = {}) {
  const spans = [];
  const placed = marks.map((mark) => {
    if (!mark.pinnedEnd) return mark;
    const left = mark.labelX ?? mark.x;
    const right = left + (mark.width || 0);
    const clash = spans.some(([a, b]) => !(left > b + gap || right < a - gap));
    spans.push([left, right]);
    return { ...mark, pinnedLabelY: baseline - clearance - (clash ? rowHeight : 0) };
  });
  const pinned = placed.filter((mark) => mark.calloutX == null);
  const isStatus = (mark) => Boolean(mark.record?.statusRecord) || /^E:T\d+:/.test(String(mark.record?.contract?.source_key || ""));
  const byAnchor = new Map();
  const hidden = new Set();
  for (const mark of pinned) {
    const anchor = `${mark.record?.date?.start ?? "undated"}@${Math.round((mark.x ?? 0) * 10) / 10}`;
    const kept = byAnchor.get(anchor);
    if (!kept) { byAnchor.set(anchor, mark); continue; }
    // 机构状态记录优先：它是存续线的端点；事件图标让位，只保留文字标签。
    if (!isStatus(kept) && isStatus(mark)) {
      byAnchor.set(anchor, mark);
      hidden.add(kept.record?.key);
    } else {
      hidden.add(mark.record?.key);
    }
  }
  return hidden.size
    ? placed.map((mark) => (hidden.has(mark.record?.key) ? { ...mark, hideGlyph: true } : mark))
    : placed;
}

/**
 * 相邻状态图标（例如 993 实心圆点与 994 实心竖线）的点击归属：
 * 按点击位置在时间轴上的坐标取最近的那一个，这样点圆点就选圆点、点竖线就选竖线；
 * 只有两个图标中心完全重合（差值 1.5px 以内）时才轮到组内下一个，保证都点得到。
 */
export function pickPinnedMark(marks, currentKey, plotX, { radius = 12, sameAnchor = 1.5 } = {}) {
  const pinned = (marks || []).filter((mark) => mark?.calloutX == null && !mark.hideGlyph && mark.record);
  const base = pinned.find((mark) => mark.record.key === currentKey);
  if (!base) return null;
  const group = pinned.filter((mark) => Math.abs(mark.x - base.x) <= radius);
  if (group.length <= 1) return base.record;
  const nearest = group.reduce((best, mark) => (
    Math.abs(mark.x - plotX) < Math.abs(best.x - plotX) ? mark : best
  ), group[0]);
  if (Math.abs(nearest.x - plotX) < sameAnchor) {
    const index = group.findIndex((mark) => mark.record.key === currentKey);
    return group[(index + 1) % group.length].record;
  }
  return nearest.record;
}
