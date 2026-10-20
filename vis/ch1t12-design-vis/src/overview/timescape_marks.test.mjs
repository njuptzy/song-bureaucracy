import test from 'node:test';
import assert from 'node:assert/strict';
import {clusterTimescapeMarkers} from './timescape_marks.js';

test('selection anchors a dense cluster at the selected event year without dropping neighboring evidence',()=>{
  const events=[{id:'early',year:1000},{id:'chosen',year:1009},{id:'later',year:1015}];
  const clusters=clusterTimescapeMarkers(events,{yearToX:y=>y-1000,selectedId:'chosen'});
  assert.equal(clusters.length,1);
  assert.equal(clusters[0].anchor.id,'chosen');
  assert.equal(clusters[0].x,9);
  assert.deepEqual(new Set(clusters.flatMap(c=>c.events.map(e=>e.id))),new Set(events.map(e=>e.id)));
});

test('all displayed glyph centers remain separated even when a selected event is near the next cluster',()=>{
  const events=Array.from({length:40},(_,i)=>({id:String(i),year:1000+i*3}));
  for(const selectedId of [null,'3','8','16','39']){
    const clusters=clusterTimescapeMarkers(events,{yearToX:y=>y-1000,selectedId});
    assert.equal(clusters.reduce((n,c)=>n+c.events.length,0),40);
    for(let i=1;i<clusters.length;i++)assert.ok(clusters[i].x-clusters[i-1].x>=14);
  }
});
