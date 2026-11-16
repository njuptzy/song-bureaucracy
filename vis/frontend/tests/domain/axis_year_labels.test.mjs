import test from 'node:test';
import assert from 'node:assert/strict';
import {layoutAxisYearLabels} from '../../src/layout/history_labels.js';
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

import {adaptiveHistoryTicks} from '../../src/layout/history_labels.js';
test('axis density adapts to width with bounded label spacing and shared tick dates',()=>{
 const wide=adaptiveHistoryTicks([960,1279],1400),narrow=adaptiveHistoryTicks([960,1279],600);
 assert.ok(narrow.majorStep>wide.majorStep);
 assert.ok(narrow.ticks.length<wide.ticks.length);
 for(const width of [400,600,800,1400]){
  const p=adaptiveHistoryTicks([960,1279],width);
  for(let i=1;i<p.labels.length;i++)assert.ok((p.labels[i]-p.labels[i-1])*width/319>=38);
  assert.ok(p.labels.every(year=>p.ticks.includes(year)));
 }
});

test('Song overview uses round decades instead of 25-year labels',()=>{
 for(const width of [750,790,900]){
  const p=adaptiveHistoryTicks([960,1279],width);
  assert.equal(p.majorStep,20);
  assert.deepEqual(p.labels.slice(0,4),[960,980,1000,1020]);
  assert.ok(p.labels.filter(y=>y!==1279).every(y=>y%20===0));
  assert.ok(p.ticks.filter(y=>y!==1279).every(y=>y%5===0));
 }
});

test('hierarchy width retains ten-year labels and five-year ticks',()=>{
 const plan=adaptiveHistoryTicks([960,1279],1320);
 assert.equal(plan.majorStep,10);
 assert.deepEqual(plan.labels.slice(0,5),[960,970,980,990,1000]);
 assert.deepEqual(plan.ticks.slice(0,5),[960,965,970,975,980]);
});

for (const width of [20, 40, 80, 300, 450, 900, 1320]) {
 test(`adaptive ticks keep year text separated at ${width} units`, () => {
  const {labels, ticks} = adaptiveHistoryTicks([960, 1279], width);
  let previousRight = -Infinity;
  for (const year of labels) {
   const center = (year - 960) * width / 319;
   const half = (String(year).length * .65 + 1) * 10.03 / 2;
   assert.ok(center - half >= previousRight + 4);
   previousRight = center + half;
   assert.ok(ticks.includes(year));
  }
 });
}
test('invalid axis sizes produce no ticks', () => {
 for (const width of [0, -1, NaN, Infinity]) {
  assert.deepEqual(adaptiveHistoryTicks([960, 1279], width).labels, []);
 }
});
