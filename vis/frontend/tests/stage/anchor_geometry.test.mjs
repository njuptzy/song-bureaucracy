import test from 'node:test';
import assert from 'node:assert/strict';
import { rectPolygon, intersectPolygons, polygonCss } from '../../src/stage/anchor_geometry.js';
const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
const box = (x, y, width, height) => rectPolygon({ x, y, width, height }, identity);
test('nested viewports clip a scrolling page on both axes', () => {
  const page = box(10, 20, 100, 100);
  const result = intersectPolygons(intersectPolygons(page, box(30, 0, 100, 80)), box(0, 0, 60, 100));
  assert.equal(Math.min(...result.map(p => p.x)), 30);
  assert.equal(Math.max(...result.map(p => p.x)), 60);
  assert.equal(Math.min(...result.map(p => p.y)), 20);
  assert.equal(Math.max(...result.map(p => p.y)), 80);
});
test('rotated and mirrored clips retain the exact polygon', () => {
  const diamond = rectPolygon({ x: 0, y: 0, width: 10, height: 10 }, { a: 1, b: 1, c: 1, d: -1, e: 0, f: 10 });
  assert.deepEqual(intersectPolygons(diamond, box(-20, -20, 100, 100)), diamond);
  const result = intersectPolygons(box(-20, -20, 100, 100), diamond);
  assert.equal(result.length, 4);
  assert.ok(result.every(point => Math.abs(point.x - 10) + Math.abs(point.y - 10) <= 10 + 1e-9));
});
test('a page outside either ancestor viewport is fully hidden', () => {
  assert.deepEqual(intersectPolygons(box(100, 100, 10, 10), box(0, 0, 20, 20)), []);
  assert.equal(polygonCss([]), 'inset(100%)');
  assert.deepEqual(intersectPolygons(box(0, 0, 20, 20), []), []);
});
