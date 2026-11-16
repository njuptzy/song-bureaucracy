import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareTimelineEvents, timelineChainPositions } from '../../src/domain/timeline_order.js';

test('同年内按时间链先后：“开宝八年后不久”排在“开宝八年十一月十日”之后', () => {
  const points = [
    { id: 1200, sort_order: 97502210, prev_id: null, succ_id: 1201 },
    { id: 1201, sort_order: 97500000, prev_id: 1200, succ_id: null },
  ];
  const positions = timelineChainPositions(points);
  const events = points.map((item) => ({ id: item.id, year: 975, item })).reverse();
  assert.deepEqual(events.sort((a, b) => compareTimelineEvents(a, b, positions)).map((event) => event.id), [1200, 1201]);
});

test('跨年仍按年份，链序不改变跨年先后', () => {
  const points = [
    { id: 1, sort_order: 104500000, prev_id: null, succ_id: 2 },
    { id: 2, sort_order: 96000000, prev_id: 1, succ_id: null },
  ];
  const positions = timelineChainPositions(points);
  const events = [{ id: 1, year: 1045, item: points[0] }, { id: 2, year: 960, item: points[1] }];
  assert.deepEqual(events.sort((a, b) => compareTimelineEvents(a, b, positions)).map((event) => event.id), [2, 1]);
});

test('两条都精确到不同月日时以日期为准，不按链序', () => {
  const points = [
    { id: 1, sort_order: 99302000, prev_id: null, succ_id: 2 }, // 淳化四年十月
    { id: 2, sort_order: 99301021, prev_id: 1, succ_id: null }, // 淳化四年五月二十一日
  ];
  const positions = timelineChainPositions(points);
  const events = points.map((item) => ({ id: item.id, year: 993, item }));
  assert.deepEqual(events.sort((a, b) => compareTimelineEvents(a, b, positions)).map((event) => event.id), [2, 1]);
});
