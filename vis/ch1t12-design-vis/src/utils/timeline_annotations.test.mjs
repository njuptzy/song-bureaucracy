import test from 'node:test';
import assert from 'node:assert/strict';
import {layoutTimelineAnnotations,annotationLeaderPaths} from './timeline_annotations.js';
for(const lane of ['evolution','affiliation','staff','duty'])test(`${lane}: crowded labels never displace time anchors or quota baselines`,()=>{
 const marks=[{x:100,width:140},{x:100,width:130},{x:110,width:140},{x:400,width:80}];
 const result=layoutTimelineAnnotations(marks,35,lane,900);
 assert.deepEqual(result.map(m=>m.x),marks.map(m=>m.x));
 // 时间锚点与配额基线不被标签挤动；演变主线会把拥挤的标签排到虚线上方，用上那条空白。
 assert.ok(result.every(m=>m.y===35));
 if(lane==='evolution')assert.ok(result.some(m=>m.labelY<35),'演变主线允许标签排到虚线上方');
 else assert.ok(result.every(m=>m.labelY>35));
 assert.equal(result.filter(m=>m.x===100&&m.showAnchor).length,1);
 for(let i=0;i<result.length;i++)for(let j=i+1;j<result.length;j++){
 const a=result[i],b=result[j];if(a.labelY===b.labelY)assert.ok(a.labelX+a.width<b.labelX||b.labelX+b.width<a.labelX);
 }
});

for(const lane of ['evolution','duty'])test(`${lane}: callouts stay at their year even in a dense cluster`,()=>{
 const result=layoutTimelineAnnotations([{x:100,width:140},{x:105,width:130},{x:110,width:140},{x:400,width:80}],35,lane,900);
 assert.ok(result.every(m=>m.calloutX===m.x));
 // 演变主线的行内小图标是 16px、行距 18px；其余泳道图标 24px、行距 26px。
 const glyphSize=lane==='evolution'?16:24;
 for(let i=0;i<result.length;i++)for(let j=i+1;j<result.length;j++){
 const a=result[i],b=result[j];assert.ok(Math.abs(a.calloutX-b.calloutX)>=glyphSize || Math.abs(a.calloutY-b.calloutY)>=glyphSize);
 }
});

test('duplicate observations keep separate compact icon-label pairs',()=>{
 const marks=[{x:100,width:80,compactObservation:true},{x:100,width:80,compactObservation:true},{x:160,width:80,compactObservation:true}];
 const result=layoutTimelineAnnotations(marks,18,'affiliation',900);
 assert.equal(result.length,3);
 assert.deepEqual(result.map(m=>m.x),[160,100,100]);
 assert.equal(result[0].level,0);
 assert.equal(result.filter(m=>m.showAnchor).length,2);
 for(const mark of result){assert.equal(mark.calloutX,mark.x);assert.equal(mark.calloutY,mark.labelY+6);assert.equal(mark.labelX,mark.calloutX+10);}
 assert.notEqual(result[1].calloutY,result[2].calloutY);
});

test('stacked leaders stop at glyph edges and skip earlier circle interiors',()=>{
 const marks=layoutTimelineAnnotations([{x:100,width:70,compactObservation:true},{x:100,width:70,compactObservation:true}],18,'affiliation',900);
 const paths=annotationLeaderPaths(marks,18,'affiliation');
 assert.equal(marks[0].calloutY,18);
 assert.equal(paths[0],'');
 assert.equal(paths[1],'M 100 24.2 V 29.8');
});
test('baseline labels use only vertical leaders, with gaps through earlier text',()=>{
 const marks=[{x:100,y:18,labelX:80,labelY:36,width:60,calloutX:null},{x:102,y:18,labelX:80,labelY:68,width:60,calloutX:null,pinnedEnd:true}];
 const paths=annotationLeaderPaths(marks,18,'staff');
 assert.deepEqual(paths,['M 100 25 V 35','M 102 25 V 35 M 102 63 V 67']);
 assert.ok(paths.every(p=>!/[HQC]/.test(p)));
});

test('dense staffing change labels do not intersect other vertical leaders',()=>{
 const marks=[100,110,120,130,140,145].map(x=>({x,width:200,changeAnnotation:true}));
 const laid=layoutTimelineAnnotations(marks,18,'staff',900);
 assert.equal(laid.length,marks.length);
 assert.deepEqual(laid.map(m=>m.x).sort((a,b)=>a-b),marks.map(m=>m.x));
 for(const m of laid){
   assert.equal(m.calloutX,m.x);
   for(const other of laid){
     if(other===m)continue;
     const crosses=other.labelY<m.calloutY-7 && other.labelY+12>18 && m.x>=other.labelX && m.x<=other.labelX+other.width;
     assert.equal(crosses,false);
   }
 }
 const paths=annotationLeaderPaths(laid,18,'staff');
 // Leaders may legitimately break at another glyph; labels must not cut them.
 assert.ok(paths.every(p=>p.length>0));
 for(let i=0;i<laid.length;i++)for(let j=i+1;j<laid.length;j++){
   assert.ok(Math.abs(laid[i].calloutX-laid[j].calloutX)>=24 || Math.abs(laid[i].calloutY-laid[j].calloutY)>=24);
 }
 for(const path of paths)for(const segment of path.matchAll(/M ([\d.]+) ([\d.]+) V ([\d.]+)/g)){
   const [,x,a,b]=segment.map(Number);
   for(const m of laid)assert.ok(x<m.labelX || x>m.labelX+m.width || b<=m.labelY || a>=m.labelY+12);
 }
});

 test('observations reuse the top row when their full icon and label fit',()=>{
 const result=layoutTimelineAnnotations([100,100,160,350].map(x=>({x,width:80,compactObservation:true})),18,'affiliation',900);
 assert.equal(result.find(m=>m.x===350).level,0);
 assert.equal(result.find(m=>m.x===160).level,0);
 assert.deepEqual(result.filter(m=>m.x===100).map(m=>m.level),[1,2]);
 for(const m of result){
   assert.equal(m.calloutX,m.x);
   for(const other of result){
     if(other===m)continue;
     assert.ok(!(other.labelY<m.calloutY-6 && m.x>=other.labelX && m.x<=other.labelX+other.width));
   }
 }
 });

test('nonoverlapping observation circles sit directly on the axis; only collisions drop',()=>{
 const marks=layoutTimelineAnnotations([100,100,160,350].map(x=>({x,width:80,compactObservation:true})),18,'affiliation',900);
 for(const m of marks.filter(m=>m.level===0)){
   assert.equal(m.calloutY,18);
   assert.equal(m.labelY,12);
 }
 assert.ok(marks.filter(m=>m.x===100).every(m=>m.calloutY>18));
 const paths=annotationLeaderPaths(marks,18,'affiliation');
 assert.ok(marks.every((m,i)=>m.level!==0 || paths[i]===''));
});

test('staff quota-unknown observation sits on the axis with two-line labels beside it',()=>{
 const marks=layoutTimelineAnnotations([{x:100,width:65,compactObservation:true},{x:100,width:65,compactObservation:true}],22,'staff',900);
 assert.equal(marks[0].calloutY,22);
 assert.equal(marks[0].labelY,16);
 assert.equal(marks[0].labelX,110);
 assert.equal(marks[1].calloutY,54);
 assert.equal(annotationLeaderPaths(marks,22,'staff')[0],'');
});

test('nearby staff endpoints use a small label adjustment before a lower row',()=>{
 const result=layoutTimelineAnnotations([{x:100,width:44},{x:140,width:54}],22,'staff',900);
 assert.equal(result[0].labelY,result[1].labelY);
 assert.ok(result[1].labelX>result[0].labelX+result[0].width);
 assert.ok(result[1].labelX<=140);
 assert.ok(result.every(m=>m.y===22));
});

for(const lane of ['evolution','affiliation','staff','duty'])test(`${lane}: range annotation stays below its extent and endpoint caps`,()=>{
 const [mark]=layoutTimelineAnnotations([{x:100,width:100,compactObservation:true,record:{date:{start:1068,end:1077}}}],18,lane,900);
 assert.ok(mark.labelY>mark.y+4);
 assert.equal(mark.x,100);
});

test('事件标签一律紧贴圆点右侧，空间不足时按剩余宽度裁剪',()=>{
 const laid=layoutTimelineAnnotations([{x:100,width:200},{x:850,width:200}],35,'evolution',900);
 for(const mark of laid){assert.equal(mark.labelX,mark.x+8);assert.equal(mark.calloutX,mark.x);}
 const [wide,narrow]=[...laid].sort((a,b)=>a.x-b.x);
 assert.equal(wide.width,200);                        // 空间充足：保持原宽
 assert.equal(narrow.width,Math.max(40,900-858));     // 右侧只剩 42px：裁剪到 42
});

// 存续终点标签必须排在轴带虚线上方，且同日同源的状态记录不再叠画图标。
import { layoutLifecycleEndLabels } from './timeline_annotations.js';
const endMark=(key,x,width,extra={})=>({record:{key,contract:{source_key:extra.sourceKey||`T${key.slice(1)}`},date:{start:extra.year??1000}},x,labelX:extra.labelX??x+14,width,pinnedEnd:true,calloutX:null,evidenceKeys:extra.keys||[`T${key.slice(1)}`]});
test('存续终点标签排在虚线上方并留出空隙',()=>{
  const baseline=35.52;
  const [mark]=layoutLifecycleEndLabels([endMark('V1',100,90)],baseline);
  assert.ok(mark.pinnedLabelY+12<=baseline,'标签底边应在虚线之上');
  assert.ok(baseline-(mark.pinnedLabelY+12)>=4,'至少要留出可见空隙');
});
test('同一行两个终点标签横向冲突时向上让一行',()=>{
  const baseline=35.52;
  const marks=layoutLifecycleEndLabels([endMark('V1',100,90),endMark('V2',120,90)],baseline);
  assert.equal(marks[0].pinnedLabelY,baseline-20);
  assert.equal(marks[1].pinnedLabelY,baseline-34);
});
test('同一锚点只留一个图标，且保留的是机构状态图标',()=>{
  const baseline=35.52;
  const native={...endMark('V798',100,90,{keys:['T807']}),x:100};
  const status=endMark('V73231',100,90,{sourceKey:'E:T807:deactivate',keys:['T807']});
  native.record.date.start=status.record.date.start=994;
  const marks=layoutLifecycleEndLabels([native,status],baseline);
  assert.equal(marks[0].hideGlyph,true,'事件图标让位');
  assert.equal(marks[1].hideGlyph,undefined,'机构状态图标保留');
});
test('不同时间锚点的状态记录保留图标',()=>{
  const marks=layoutLifecycleEndLabels([endMark('V1',100,90,{year:983}),endMark('V2',300,90,{sourceKey:'E:T9:deactivate',keys:['T9'],year:994})],35.52);
  assert.equal(marks[1].hideGlyph,undefined);
});

test('同一时间锚点上的两条普通记录只保留一个图标',()=>{
  const a=endMark('V1',100,60,{keys:['T1']});
  const b=endMark('V2',100,60,{keys:['T2']});
  const marks=layoutLifecycleEndLabels([a,b],35.52);
  assert.equal(marks.filter(m=>m.hideGlyph).length,1);
  assert.equal(marks.find(m=>m.hideGlyph).record.key,'V2','保留排在前面的那条');
});

import { pickPinnedMark } from './timeline_annotations.js';
const statusMark=(key,x,extra={})=>({record:{key,contract:{source_key:`E:T${key.slice(1)}:deactivate`},date:{start:1000}},x,calloutX:null,labelX:x,width:60,...extra});
test('点击状态图标时按位置取最近的一个',()=>{
  const dot=statusMark('V1',100);
  const bar=statusMark('V2',104);
  const marks=[dot,bar];
  assert.equal(pickPinnedMark(marks,'V2',99).key,'V1','点左边命中圆点');
  assert.equal(pickPinnedMark(marks,'V1',106).key,'V2','点右边命中竖线');
});
test('两个状态图标中心完全重合时轮流选中',()=>{
  const a=statusMark('V1',100),b=statusMark('V2',100);
  assert.equal(pickPinnedMark([a,b],'V1',100).key,'V2');
  assert.equal(pickPinnedMark([a,b],'V2',100).key,'V1');
});
