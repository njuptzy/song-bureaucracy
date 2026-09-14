import test from 'node:test';
import assert from 'node:assert/strict';
import {layoutAxisYearLabels} from './history_labels.js';
const measure=(text,size)=>text.length*size*.65;
for(const width of [790,1320])for(const selectedYear of [960,1059,1060,1066,1279]){
 test(`selected year ${selectedYear} avoids labels at width ${width}`,()=>{
  const x=y=>(y-960)/319*width,scale=width/1320;
  const years=Array.from({length:32},(_,i)=>960+i*10).concat(1279);
  const r=layoutAxisYearLabels({years,x,width,measure,scale,selectedYear});
  const left=x(selectedYear)+r.selectedOffset,right=left+measure(`${selectedYear}年`,10);
  assert.ok(left>=0&&right<=width+1e-8);
  assert.ok(!r.visible.includes(selectedYear));
  for(const year of r.visible){const half=measure(`${year}年`,10.03)*scale/2;assert.ok(x(year)+half<=left-4||x(year)-half>=right+4);}
 });
}
test('clearing selection restores unobstructed labels',()=>{
 const args={years:[1050,1060,1070],x:y=>(y-1050)*5,width:160,measure};
 assert.deepEqual(layoutAxisYearLabels(args).visible,args.years);
 assert.ok(layoutAxisYearLabels({...args,selectedYear:1060}).visible.length<3);
});
