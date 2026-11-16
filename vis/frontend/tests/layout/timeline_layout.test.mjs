import test from "node:test";
import assert from "node:assert/strict";
import { HISTORY_GEOMETRY as H, historyYearX, historyYearLabels, createTimelineGeometry, normalizeWindow, panWindow, zoomWindow, fitWindow, yearPosition, dateInWindow, TIMELINE_GEOMETRY as G, layoutAxisYearLabels, adaptiveHistoryTicks, historyNameFits } from "../../src/layout/timeline_layout.js";
import { sanitizeCanvasState } from "../../src/state/canvas_state.js";

// ── history_geometry ──
await (async () => {
  test('both historical axes retain original coordinates independent of sidebar width',()=>{
   assert.equal(historyYearX(960),221.63);
   assert.ok(Math.abs(historyYearX(1280)-1546.36)<.001);
   assert.ok(Math.abs(historyYearX(1120)-(221.63+1546.36)/2)<.001);
   assert.ok(historyYearX(1279)<H.endX);
   assert.ok(Math.abs(H.right-H.left-1505.93)<.001);
   assert.equal(H.top,909.73);assert.equal(H.bottom,1024);
  });
})();

// ── history_labels ──
await (async () => {
  for(const width of [300,600,963,1400])for(const range of [[960,1279],[1000,1050],[1269,1279]])test(`history labels remain separate at ${width}px over ${range}`,()=>{
   const labels=historyYearLabels(range,width);
   assert.equal(labels[0],range[0]);assert.equal(labels.at(-1),range[1]);
   let right=-Infinity;
   for(const y of labels){
    const x=(y-range[0])/(range[1]-range[0])*width;
    const w=(String(y).length*.65+1)*10.03;
    const left=y===range[0]?0:y===range[1]?width-w:x-w/2;
    assert.ok(left>=right+7.99);right=left+w;
   }
  });

  test('wider axes reveal more labels without changing the year domain',()=>{
   assert.ok(historyYearLabels([960,1279],1400).length>historyYearLabels([960,1279],600).length);
  });
})();

// ── timeline_geometry ──
await (async () => {
  const HISTORY_GEOMETRY = H;
  test('画稿刻度与运行时间线使用相同端点，折叠侧栏只改变几何范围',()=>{
    const geometry=createTimelineGeometry({yearMin:960,scaleEnd:1280});
    geometry.apply({institutionEvolutionActive:false,sourcePanelOpen:false,sourcePanelWidth:320,mainAreaLeft:480});
    assert.equal(geometry.designX(HISTORY_GEOMETRY.startX),geometry.scale(960));
    assert.equal(geometry.designX(HISTORY_GEOMETRY.endX),geometry.scale(1280));
    const oldStart=geometry.scale(960);const oldEnd=geometry.scale(1280);
    geometry.apply({institutionEvolutionActive:false,sourcePanelOpen:false,sourcePanelWidth:320,mainAreaLeft:100});
    assert.equal(geometry.scale(1280),oldEnd);assert.ok(Math.abs(geometry.scale(960)-(oldStart-380))<1e-9);
  });

  test('沿革鱼眼与普通轴切换保留逐年对齐，不残留分段域',()=>{
    const geometry=createTimelineGeometry({yearMin:960,scaleEnd:1280});
    const options={institutionEvolutionActive:true,sourcePanelOpen:true,sourcePanelWidth:320,mainAreaLeft:480,range:[960,1083],warp:{years:[960,1082,1083],fr:[0,.6,1]}};
    geometry.apply(options);
    assert.equal(geometry.scale(1082),geometry.state.min+.6*(geometry.state.max-geometry.state.min));
    assert.equal(geometry.scale(1083),geometry.state.max);
    geometry.apply({...options,institutionEvolutionActive:false});
    assert.deepEqual(geometry.scale.domain(),[960,1280]);
    assert.equal(geometry.scale(1280),geometry.state.max);
  });
})();

// ── timeline_viewport ──
await (async () => {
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

  test('top axis and four lanes use one coordinate mapping',()=>{
    for(const range of [[960,1279],[1000,1100]])for(const year of [range[0],(range[0]+range[1])/2,range[1]]){
      const top=G.plotLeft+yearPosition(year,range);
      const lane=G.laneLeft+G.labelWidth+yearPosition(year,range);
      assert.ok(Math.abs(top-lane)<.001);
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
})();

// ── axis_year_labels ──
await (async () => {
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
})();

// ── history_name_fit ──
await (async () => {
  test('compressed era slots hide names until the complete name fits', () => {
   assert.equal(historyNameFits('太平兴国', 30, 10), false);
   assert.equal(historyNameFits('太平兴国', 44, 10), true);
   assert.equal(historyNameFits('开宝', 23, 10), false);
   assert.equal(historyNameFits('开宝', 24, 10), true);
  });

  test('emperor labels reserve the same padding when resized', () => {
   assert.equal(historyNameFits('哲宗', 34, 14.26, 6), false);
   assert.equal(historyNameFits('哲宗', 35, 14.26, 6), true);
  });
})();
