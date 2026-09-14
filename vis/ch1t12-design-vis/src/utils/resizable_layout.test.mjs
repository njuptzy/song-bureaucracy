import test from 'node:test';
import assert from 'node:assert/strict';
import {readLayout,resizeAdjacent,fitPaneWeights,sidebarLeftFor} from './resizable_layout.js';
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
 assert.equal(saved.sidebar,620);assert.equal(saved.undated,180);assert.equal(saved.ai,300);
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
 assert.equal(sidebarLeftFor(panes),1908);
 assert.equal(panes.ai,230);
 panes.sidebarCollapsed=false;
 assert.equal(sidebarLeftFor(panes),1348);
 assert.equal(panes.sidebar,560);
 assert.equal(readLayout(null).sidebarCollapsed,false);
});
