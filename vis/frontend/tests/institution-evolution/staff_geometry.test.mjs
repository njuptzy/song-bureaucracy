import test from 'node:test';
import assert from 'node:assert/strict';
import { staffSegmentGeometry } from '../../src/institution-evolution/layout_geometry.js';
const span = (start, end) => ({ start, end });
test('short dated records render when the zoomed interval has enough pixels', () => {
  assert.deepEqual(staffSegmentGeometry(span(1000, 1000.01), span(990, 1010), year => (year - 1000) * 10000, 9),
    { start: 1000, end: 1000.01, x0: 9, x1: (1000.01 - 1000) * 10000 - 9 });
});
test('institution boundaries clip the record and disjoint ranges produce no cell', () => {
  assert.deepEqual(staffSegmentGeometry(span(10, 30), span(20, 40), year => year * 10, 2),
    { start: 20, end: 30, x0: 202, x1: 298 });
  assert.equal(staffSegmentGeometry(span(10, 20), span(20, 30), year => year, 0), null);
});
test('pixel width controls visibility without inventing time or a minimum width', () => {
  assert.equal(staffSegmentGeometry(span(10, 20), span(10, 20), year => year, 5), null);
  assert.equal(staffSegmentGeometry(span(NaN, 20), span(10, 20), year => year, 0), null);
  assert.equal(staffSegmentGeometry(span(10, 20), span(10, 20), () => Infinity, 0), null);
});

test('相接的两段在接缝处不内缩，存续段边缘仍内缩', () => {
  const span = { start: 0, end: 100 };
  const left = staffSegmentGeometry({ start: 0, end: 50 }, span, (year) => year, 9, 2, { joinEnd: true });
  const right = staffSegmentGeometry({ start: 50, end: 100 }, span, (year) => year, 9, 2, { joinStart: true });
  assert.deepEqual([left.x0, left.x1, right.x0, right.x1], [9, 50, 50, 91]);
});
