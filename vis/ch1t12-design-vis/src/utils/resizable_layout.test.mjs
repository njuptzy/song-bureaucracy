import test from 'node:test';
import assert from 'node:assert/strict';
import {readLayout,resizeAdjacent,fitPaneWeights,sidebarLeftFor,timelinePaneGeometry} from './resizable_layout.js';
test('drag redistributes only adjacent panes and preserves total at both limits',()=>{
 for(const delta of [-1000,-40,60,1000]){
  const result=resizeAdjacent([200,200,200,200],1,delta);
  assert.equal(result.reduce((a,b)=>a+b),800);assert.equal(result[0],200);assert.equal(result[3],200);
  assert.ok(result[1]>=100 && result[2]>=100);
 }
});
test('saved sizes survive reload while corrupted values fall back safely',()=>{
 assert.equal(readLayout({getItem:()=>'{bad'}).sidebar,507);
 const saved=readLayout({getItem:()=>JSON.stringify({sidebar:999,undated:100,ai:300,lanes:{a:160,b:640}})});
 assert.equal(saved.sidebar,620);assert.equal(saved.undated,218.49);assert.equal(saved.ai,300);
 assert.deepEqual(fitPaneWeights(['a','b'],saved.lanes,[],800),[160,640]);
});
test('pane visibility changes retain minimum space and exact available height',()=>{
 const sizes=fitPaneWeights(['a','b'],{a:100,b:200,c:500},[],817);
 assert.equal(sizes.reduce((a,b)=>a+b),817);assert.ok(sizes.every(v=>v>=100));
 assert.deepEqual(fitPaneWeights(['missing'],{a:100},[817],817),[817]);
});

test('normalizing saved drag sizes does not move untouched panes',()=>{
 const ids=['a','b','c','d'];const sizes=[150,240,280,147];const next=resizeAdjacent(sizes,1,70);
 const fitted=fitPaneWeights(ids,Object.fromEntries(ids.map((id,i)=>[id,next[i]])),[],817);
 assert.deepEqual(fitted,next);
 const initial=fitPaneWeights(ids,{a:72,b:72,c:72,d:601},[],817);
 assert.ok(initial.every(n=>n>=100));assert.equal(initial.reduce((a,b)=>a+b),817);
});

test('collapsing the whole sidebar releases its width and preserves saved pane sizes',()=>{
 const panes=readLayout({getItem:()=>JSON.stringify({sidebar:560,ai:230,sidebarCollapsed:true})});
 assert.equal(sidebarLeftFor(panes),1802.55);
 assert.equal(panes.ai,230);
 panes.sidebarCollapsed=false;
 assert.equal(sidebarLeftFor(panes),1242.55);
 assert.equal(panes.sidebar,560);
 assert.equal(readLayout(null).sidebarCollapsed,false);
});

import {TIMELINE_GEOMETRY,yearPosition} from './timeline_viewport.js';
test('collapsed and expanded layouts keep every axis and undated column aligned',()=>{
 for(const sidebar of [420,507,620])for(const undated of [180,254.641,320]){
  const panes={sidebar,undated,sidebarCollapsed:false};
  const original=timelinePaneGeometry(panes,TIMELINE_GEOMETRY);
  for(const collapsed of [true,false]){
   panes.sidebarCollapsed=collapsed;
   const g=timelinePaneGeometry(panes,TIMELINE_GEOMETRY);
   assert.equal(g.laneTop,original.laneTop);assert.equal(g.laneHeight,original.laneHeight);
   assert.equal(g.historyTop,original.historyTop);assert.equal(g.historyBottom,original.historyBottom);
   assert.ok(Math.abs(g.laneLeft+g.labelWidth+g.plotWidth-g.dividerX)<.001);
   for(const range of [[960,1279],[1000,1050]])for(const year of [range[0],(range[0]+range[1])/2,range[1]]){
    const x=yearPosition(year,range,g.domainWidth);
    assert.ok(Math.abs(g.laneLeft+g.labelWidth+x-(g.plotLeft+x))<.001);
    const history=g.laneLeft+(g.plotLeft-g.laneLeft)+x;
    assert.equal(history,g.plotLeft+x);
    assert.ok(Math.abs(x/g.domainWidth-(year-range[0])/(range[1]-range[0]))<.00001);
   }
   if(collapsed)assert.ok(Math.abs(g.plotWidth-original.plotWidth-sidebar-22)<.001);
   else assert.deepEqual(g,original);
  }
 }
});

test('expanded and collapsed content retain hierarchy artboard outer margins',()=>{
 for(const sidebarCollapsed of [false,true]){
  const panes={sidebar:507,undated:254.641,sidebarCollapsed};
  const g=timelinePaneGeometry(panes,TIMELINE_GEOMETRY);
  assert.equal(g.laneLeft,80.85);
  const right=sidebarCollapsed?g.laneLeft+g.laneWidth:sidebarLeftFor(panes)+panes.sidebar;
  assert.ok(Math.abs(right-1802.55)<.001);
  assert.equal(g.historyBottom,1024);
  assert.ok(g.historyTop-g.laneTop-g.laneHeight>=5.99);
 }
});

test('legend shares undated boundaries while bottom dates use the upper domain',()=>{
 for(const undated of [218.49,254.641,320])for(const sidebarCollapsed of [false,true]){
  const g=timelinePaneGeometry({sidebar:507,undated,sidebarCollapsed},TIMELINE_GEOMETRY);
  const historyWidth=g.labelWidth+g.plotWidth-8.45;
  const legendWidth=g.laneWidth-g.labelWidth-g.plotWidth;
  assert.ok(Math.abs(g.laneLeft+historyWidth+8.45-g.dividerX)<1e-6);
  assert.ok(Math.abs(g.dividerX+legendWidth-g.laneLeft-g.laneWidth)<1e-6);
  assert.ok(g.plotLeft+g.domainWidth<g.laneLeft+historyWidth);
 }
});

test('evolution year origin matches the original hierarchy origin',()=>{
 assert.equal(TIMELINE_GEOMETRY.plotLeft,221.63);
 assert.equal(TIMELINE_GEOMETRY.laneLeft+TIMELINE_GEOMETRY.labelWidth,221.63);
});
