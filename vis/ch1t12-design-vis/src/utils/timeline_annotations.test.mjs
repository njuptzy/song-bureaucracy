import test from 'node:test';
import assert from 'node:assert/strict';
import {layoutTimelineAnnotations} from './timeline_annotations.js';
for(const lane of ['evolution','affiliation','staff','duty'])test(`${lane}: crowded labels never displace time anchors or quota baselines`,()=>{
 const marks=[{x:100,width:140},{x:100,width:130},{x:110,width:140},{x:400,width:80}];
 const result=layoutTimelineAnnotations(marks,35,lane,900);
 assert.deepEqual(result.map(m=>m.x),marks.map(m=>m.x));
 assert.ok(result.every(m=>m.y===35 && m.labelY>35));
 assert.equal(result.filter(m=>m.x===100&&m.showAnchor).length,1);
 for(let i=0;i<result.length;i++)for(let j=i+1;j<result.length;j++){
 const a=result[i],b=result[j];if(a.labelY===b.labelY)assert.ok(a.labelX+a.width<b.labelX||b.labelX+b.width<a.labelX);
 }
});

for(const lane of ['evolution','duty'])test(`${lane}: callouts stay at their year even in a dense cluster`,()=>{
 const result=layoutTimelineAnnotations([{x:100,width:140},{x:105,width:130},{x:110,width:140},{x:400,width:80}],35,lane,900);
 assert.ok(result.every(m=>m.calloutX===m.x));
 for(let i=0;i<result.length;i++)for(let j=i+1;j<result.length;j++){
 const a=result[i],b=result[j];assert.ok(Math.abs(a.calloutX-b.calloutX)>=24 || Math.abs(a.calloutY-b.calloutY)>=24);
 }
});

test('duplicate observations keep separate compact icon-label pairs',()=>{
 const marks=[{x:100,width:80,compactObservation:true},{x:100,width:80,compactObservation:true},{x:160,width:80,compactObservation:true}];
 const result=layoutTimelineAnnotations(marks,18,'affiliation',900);
 assert.equal(result.length,3);
 assert.deepEqual(result.map(m=>m.x),[100,100,160]);
 assert.equal(result.filter(m=>m.showAnchor).length,2);
 for(const mark of result){assert.equal(mark.calloutX,mark.x);assert.equal(mark.calloutY,mark.labelY+6);assert.equal(mark.labelX,mark.calloutX+19);}
 assert.notEqual(result[0].calloutY,result[1].calloutY);
});
