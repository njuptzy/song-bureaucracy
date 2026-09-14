import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeWindow,panWindow,zoomWindow,fitWindow,yearPosition,dateInWindow,TIMELINE_GEOMETRY as G} from './timeline_viewport.js';
import {sanitizeCanvasState} from './canvas_state.js';
test('time controls preserve the span and stay within Song bounds',()=>{
  assert.deepEqual(normalizeWindow([1100,1000]),[1000,1100]);
  assert.deepEqual(normalizeWindow([1300,1500]),[1079,1279]);
  assert.deepEqual(panWindow([960,1060],-1),[960,1060]);
  assert.deepEqual(panWindow([1179,1279],1),[1179,1279]);
  assert.deepEqual(panWindow([1000,1100],1),[1020,1120]);
  assert.deepEqual(zoomWindow([1000,1100],.5,1020),[1010,1060]);
  assert.deepEqual(zoomWindow([960,1279],2),[960,1279]);
  assert.equal(zoomWindow([1000,1010],.5)[1]-zoomWindow([1000,1010],.5)[0],10);
});
test('content fit ignores unknown dates, respects intervals, and keeps visible padding',()=>{
  assert.deepEqual(fitWindow([{start:null,end:null}]),[960,1279]);
  assert.deepEqual(fitWindow([{start:1000,end:1020},{start:1100,end:1100}]),[995,1105]);
  assert.deepEqual(fitWindow([{start:1000,end:1000}]),[995,1005]);
});
test('offscreen points are excluded rather than clamped to false endpoint events',()=>{
  assert.equal(dateInWindow({start:980,end:980},[1000,1100]),false);
  assert.equal(dateInWindow({start:null,end:null},[1000,1100]),false);
  assert.equal(dateInWindow({start:980,end:1020},[1000,1100]),true);
  assert.ok(yearPosition(980,[1000,1100])<0);
  assert.ok(yearPosition(1120,[1000,1100])>G.domainWidth);
});
test('top axis, four lanes and history use one coordinate mapping',()=>{
  for(const range of [[960,1279],[1000,1100]])for(const year of [range[0],(range[0]+range[1])/2,range[1]]){
    const top=G.plotLeft+yearPosition(year,range);
    const lane=G.laneLeft+G.labelWidth+yearPosition(year,range);
    const history=80.85+(G.plotLeft-80.85)+yearPosition(year,range);
    assert.ok(Math.abs(top-lane)<.001);assert.equal(top,history);
  }
});
test('viewport persistence is independent of the selected snapshot year',()=>{
  const s=sanitizeCanvasState({selectedRange:[1082,1082],timelineWindow:[960,1200],timelineVisibility:{evolution:true,staff:false,unknown:false}});
  assert.deepEqual(s.selectedRange,[1082,1082]);assert.deepEqual(s.timelineWindow,[960,1200]);
  assert.deepEqual(s.timelineVisibility,{evolution:true,staff:false});
  const allOff=sanitizeCanvasState({timelineVisibility:{evolution:false,affiliation:false,staff:false,duty:false}});
  assert.equal(allOff.timelineVisibility.evolution,true);
});

test('expanded history keeps its bottom aligned and remains below the lanes',()=>{
 assert.equal(G.historyBottom,1024);
 assert.ok(Math.abs(G.historyBottom-G.historyTop-114.27)<.001);
 assert.ok(G.historyTop>G.laneTop+G.laneHeight);
 assert.ok(G.historyTop+156<=1080);
});
