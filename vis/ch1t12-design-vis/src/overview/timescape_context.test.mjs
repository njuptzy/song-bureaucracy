import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layoutTimescape } from './timescape_layout.js';
import { renderTimescapeContext, hitTestTimescapeContext } from './timescape_context.js';

test('whole-period marks include early extinct and late established objects, even without labels', () => {
  const objects = Array.from({ length: 500 }, (_, i) => ({ key: `o:${i}`, title: `机构${i}`, priority: i,
    segments: i%2 ? [{start:960,end:980},{start:1000,end:1020}] : [{start:1200,end:1280}] }));
  const layout = layoutTimescape(objects, { width: 640, height: 200 });
  assert.ok(layout.items.length < objects.length);
  const svg = renderTimescapeContext(layout.contextItems, {width:640});
  assert.equal((svg.match(/data-context-object=/g) || []).length, objects.length);
  for (const object of objects) assert.ok(svg.includes(`data-context-object="${object.key}"`));
  const restored = layout.contextItems.find(item => item.key==='o:1');
  assert.deepEqual(restored.intervals.map(s=>[s.x1,s.x2]), [[0,40],[80,120]]);
});

test('uncertain caps, absent lifespans and safely escaped IDs retain their meaning', () => {
  const svg = renderTimescapeContext([
    {key:'unknown',y:0,intervals:[],markerXs:[]},
    {key:'point',y:10,intervals:[],markerXs:[50]},
    {key:'"<',y:30,intervals:[{x1:0,x2:100,uncertainStart:true,uncertainEnd:true}]},
  ], {width:100});
  assert.ok(!svg.includes('data-context-object="unknown"'));
  assert.ok(svg.includes('M50,28.6V31.4'));
  assert.ok(svg.includes('data-context-object="&quot;&lt;"'));
  assert.ok(svg.includes('M12,50H88'));
  assert.ok(svg.includes('stroke-dasharray="2 3"'));
});

test('dense line picking returns the nearest actual interval, never bridges an abolition gap', () => {
  const items = [
    {key:'early',y:10,intervals:[{x1:0,x2:20},{x1:80,x2:100}]},
    {key:'late',y:10.2,intervals:[{x1:0,x2:100}]},
    {key:'point',y:30,intervals:[],markerXs:[50]},
  ];
  assert.equal(hitTestTimescapeContext(items,10,10.01)?.key, 'early');
  assert.equal(hitTestTimescapeContext(items,50,10.01)?.key, 'late');
  assert.equal(hitTestTimescapeContext(items,50,30)?.key, 'point');
  assert.equal(hitTestTimescapeContext(items,80,30), null);
});
