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
