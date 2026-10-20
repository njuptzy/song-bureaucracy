import assert from 'node:assert/strict';
import { test } from 'node:test';
import { markCaption, presenceSegments, timepointMarks } from './entity_timeline_strip.js';

test('presence segments follow appear and disappear years', () => {
  const changes = [
    { year: 983, kinds: ['disappear'] },
    { year: 994, kinds: ['appear'] },
    { year: 1000, kinds: ['reparent'] },
    { year: 1082, kinds: ['disappear'] },
  ];
  assert.deepEqual(presenceSegments({ initiallyPresent: true, changes, yearMin: 960, yearMax: 1279 }),
    [{ start: 960, end: 983 }, { start: 994, end: 1082 }]);
  assert.deepEqual(presenceSegments({ initiallyPresent: false, changes: [{ year: 1005, kinds: ['appear'] }], yearMin: 960, yearMax: 1279 }),
    [{ start: 1005, end: 1280 }]);
  assert.deepEqual(presenceSegments({ initiallyPresent: false, changes: [], yearMin: 960, yearMax: 1279 }), []);
});

test('timepoints group by year and skip undated ones', () => {
  const marks = timepointMarks([
    { id: 2, year_start: 1082, sort_order: 2, event: '废罢' },
    { id: 1, year_start: 960, sort_order: 1, event: '三司二十四案之一' },
    { id: 3, year_start: 1082, sort_order: 1, event: '改隶户部' },
    { id: 4, year_start: null, event: '无纪年' },
    { id: 5, year_start: 1300, event: '越界' },
  ], { yearMin: 960, yearMax: 1279 });
  assert.deepEqual(marks.map((mark) => [mark.year, mark.items.map((item) => item.id)]), [[960, [1]], [1082, [3, 2]], [1279, [5]]]);
  assert.equal(markCaption(marks[1], 40), '1082年 · 改隶户部（另 1 条）');
  assert.equal(markCaption(marks[1], 8), '1082年 ·…');
});

test('interval scheduling keeps the heavier of two clashing cards', async () => {
  const { cardInterval, scheduleCardIntervals } = await import('./entity_timeline_strip.js');
  const items = [cardInterval(100, 40, 4, 1), cardInterval(110, 40, 4, 3), cardInterval(200, 40, 4, 1)];
  assert.deepEqual([...scheduleCardIntervals(items)], [0, 1, 1]);
  // 可偏移量足够时两张都放得下
  const roomy = [cardInterval(100, 40, 30, 1), cardInterval(110, 40, 30, 1)];
  assert.deepEqual([...scheduleCardIntervals(roomy)], [1, 1]);
});

test('weighted cluster layout separates overlapping cards toward the heavier one', async () => {
  const { cardInterval, layoutCardIntervals } = await import('./entity_timeline_strip.js');
  const a = cardInterval(100, 40, 30, 1), b = cardInterval(110, 40, 30, 3);
  layoutCardIntervals([a, b], 0, 500);
  assert.ok(Math.abs((b.cx2 - a.cx2) - 40) < 1e-9);
  assert.ok(Math.abs(b.cx2 - 110) < Math.abs(a.cx2 - 100));
  const edge = cardInterval(5, 40, 30, 1);
  layoutCardIntervals([edge], 0, 500);
  assert.equal(edge.cx2, 20);
});

test('text choice falls back to short phrases when space is tight', async () => {
  const { chooseCardTexts } = await import('./entity_timeline_strip.js');
  const widths = [{ full: 100, short: 30 }, { full: 100, short: 30 }];
  assert.ok(chooseCardTexts(widths, 400, 10).every((item) => item.useFull));
  assert.ok(chooseCardTexts(widths, 40, 10).every((item) => !item.useFull));
});
