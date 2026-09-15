import {buildTimelineYearTicks} from './timeline_data.js';

// Choose readable labels independently of the underlying year tick coordinates.
export function historyYearLabels(range, width, fontSize=10.03, gap=8) {
  const [start,end]=range;
  if(!(end>start) || !(width>0))return [];
  const textWidth=y=>(String(y).length*.65+1)*fontSize;
  const minStep=(Math.max(textWidth(start),textWidth(end))+gap)*(end-start)/width;
  const step=[1,2,5,10,20,25,50,100,200,500].find(s=>s>=minStep) || 500;
  const x=y=>(y-start)/(end-start)*width;
  const endLeft=width-textWidth(end);
  const result=[start];
  let right=textWidth(start);
  for(const year of buildTimelineYearTicks(start,end,step)) {
    if(year===start || year===end)continue;
    const half=textWidth(year)/2;
    if(x(year)-half>=right+gap && x(year)+half+gap<=endLeft){
      result.push(year);right=x(year)+half;
    }
  }
  if(endLeft>=right+gap)result.push(end);
  return result;
}

// Selected label has priority; only labels move/hide, never their date ticks.
export function layoutAxisYearLabels({years, x, width, measure, scale=1, selectedYear=null, gap=4}) {
  const selectedWidth=selectedYear===null?0:measure(`${selectedYear}年`,10);
  const selectedLeft=selectedYear===null?null:Math.max(0,Math.min(width-selectedWidth,x(selectedYear)+5));
  const selected=selectedLeft===null?null:{left:selectedLeft,right:selectedLeft+selectedWidth};
  const visible=[];
  let previousRight=-Infinity;
  for(const year of years){
    const half=measure(`${year}年`,10.03)*scale/2;
    const left=x(year)-half,right=x(year)+half;
    if(selected&&(year===selectedYear || (left<selected.right+gap && right>selected.left-gap)))continue;
    if(left<previousRight+gap)continue;
    visible.push(year);previousRight=right;
  }
  return {visible,selectedOffset:selected===null?0:selected.left-x(selectedYear)};
}

// Both axes consume this plan, keeping the same dates at the same density.
export function adaptiveHistoryTicks(range,width){
 const [start,end]=range,span=end-start;
 if(!(span>0&&width>0))return {labels:[],ticks:[],majorStep:1};
 const majorStep=[1,2,5,10,20,50,100,200,500,1000].find(n=>n*width/span>=38)||1000;
 const minorStep=majorStep<=5?1:majorStep===10?5:majorStep===20?5:majorStep/5;
 const labels=buildTimelineYearTicks(start,end,majorStep).filter((y,i,a)=>i===0||i===a.length-1||((y-start)*width/span>=38&&(end-y)*width/span>=38));
 return {labels,ticks:buildTimelineYearTicks(start,end,minorStep),majorStep};
}

// Keep complete names within their own date interval, without ellipsis clutter.
export function historyNameFits(name, slotWidth, fontSize, padding=4) {
 return Number.isFinite(slotWidth) && slotWidth >= Array.from(name || '').length*fontSize+padding;
}
