import test from 'node:test';
import assert from 'node:assert/strict';
import { allocateLaneHeights } from './timeline_layout.js';

const total = 817.302;
function conserved(heights) { assert.ok(Math.abs(heights.reduce((a,b)=>a+b,0)-total)<1e-8); }
test('a sparse duty lane releases room to all overflowing lanes', () => {
  const heights = allocateLaneHeights([500,3300,1500,52],total);
  assert.equal(heights[3],92);
  heights.slice(0,3).forEach(height=>assert.ok(height>total/4));
  conserved(heights);
});
test('multiple short lanes fit fully without a dense lane monopolizing space', () => {
  const heights=allocateLaneHeights([52,10000,500,78],total);
  assert.equal(heights[0],92);
  assert.equal(heights[3],118);
  assert.equal(heights[1],heights[2]);
  conserved(heights);
});
test('filtering to empty rows and hiding lanes recomputes available space', () => {
  const heights=allocateLaneHeights([0,3000,52],total);
  assert.equal(heights[0],72);
  assert.equal(heights[2],92);
  conserved(heights);
  assert.deepEqual(allocateLaneHeights([52],total),[total]);
  assert.deepEqual(allocateLaneHeights([],total),[]);
});
test('all sparse lanes keep the smallest lanes compact', () => {
  const heights=allocateLaneHeights([52,104,0,52],total);
  assert.deepEqual([heights[0],heights[2],heights[3]],[92,72,92]);
  conserved(heights);
});
test('empty and constrained layouts remain finite and conserve space', () => {
  conserved(allocateLaneHeights([0,0,0,0],total));
  assert.deepEqual(allocateLaneHeights([100,200,NaN],60),[20,20,20]);
});
