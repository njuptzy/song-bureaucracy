import test from 'node:test';
import assert from 'node:assert/strict';
import { timelineKindOptions, filterTimelineEvents } from '../../src/panels/timeline_filter.js';
import { EVENT_TYPE_LABELS } from '../../src/domain/relation.js';

const events = [
  { id: 1, kind: 'split' }, { id: 2, kind: 'establish' }, { id: 3, kind: 'record' },
  { id: 4, kind: 'split' }, { id: 5 }, { id: 6, kind: 'staffing_change' },
];

test('只列出现过的变化类型，名称取记载事件类型字段的标签表并附条数', () => {
  assert.deepEqual(timelineKindOptions(events, EVENT_TYPE_LABELS), [
    { kind: 'establish', label: '建置', count: 1 },
    { kind: 'split', label: '分拆', count: 2 },
    { kind: 'staffing_change', label: '编制变化', count: 1 },
    { kind: 'record', label: '一般记载', count: 2 },
  ]);
  assert.deepEqual(timelineKindOptions([{ kind: 'observed' }], EVENT_TYPE_LABELS), [{ kind: 'observed', label: '一般记载', count: 1 }]);
});

test('默认全选原样返回；取消的类型被隐去，缺类型的记载按一般记载处理', () => {
  assert.equal(filterTimelineEvents(events, new Set()), events);
  assert.deepEqual(filterTimelineEvents(events, new Set(['split'])).map(e => e.id), [2, 3, 5, 6]);
  assert.deepEqual(filterTimelineEvents(events, new Set(['record', 'staffing_change'])).map(e => e.id), [1, 2, 4]);
});
