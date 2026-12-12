import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterTimelineEvents,
  timelineEventChangeKeys,
  timelineKindOptions,
} from '../../src/panels/timeline_filter.js';
import { EVENT_TYPE_LABELS } from '../../src/domain/relation.js';

const events = [
  { id: 1, kind: 'affiliation_change', item: { event_type: 'affiliation_change', change_group: '改名与改置、分拆', change_type: '改置、分出独立机构', change_review_status: '已归类' } },
  { id: 2, kind: 'establish', item: { event_type: 'establish', change_group: '存废变化', change_type: '始置', change_review_status: '已归类' } },
  { id: 3, kind: 'record', item: { event_type: 'record' } },
  { id: 4, kind: 'staffing_change', item: { event_type: 'staffing_change', change_group: '编制变化', change_type: '改为兼领、官职改称', change_review_status: '已归类' } },
  { id: 5, kind: 'record', item: { event_type: 'record', change_group: '非变化', change_type: '非变化', change_review_status: '非变化' } },
  { id: 6, kind: 'affiliation_change', item: { event_type: 'affiliation_change', change_group: '待核', change_type: '待核', change_review_status: '待核' } },
];

test('按新 7 大类 × 25 细类统计选项（含多标签拆分与新增编制细类），并兼容未迁移旧字段', () => {
  assert.deepEqual(timelineKindOptions(events, EVENT_TYPE_LABELS), [
    { kind: '始置', label: '始置', group: '存废变化', count: 1 },
    { kind: '改置', label: '改置', group: '改名与改置', count: 1 },
    { kind: '分出独立机构', label: '分出独立机构', group: '分拆', count: 1 },
    { kind: '改为兼领', label: '改为兼领', group: '编制变化', count: 1 },
    { kind: '官职改称', label: '官职改称', group: '编制变化', count: 1 },
    { kind: '待核', label: '待核', group: '其他', count: 1 },
    { kind: '非变化', label: '非变化', group: '其他', count: 1 },
    { kind: '一般记载', label: '一般记载', group: '其他', count: 1 },
  ]);
  // 未迁移或仅含旧 event_type 的记录也能稳定落入规范细类或未细分
  assert.deepEqual(
    timelineKindOptions([{ id: 10, kind: 'split' }, { id: 11, kind: 'observed' }], EVENT_TYPE_LABELS),
    [
      { kind: '分拆·未细分', label: '分拆（未细分）', group: '分拆', count: 1 },
      { kind: '一般记载', label: '一般记载', group: '其他', count: 1 },
    ],
  );
  assert.deepEqual(timelineEventChangeKeys(events[0]).map(k => k.kind), ['改置', '分出独立机构']);
});

test('默认全选原样返回；多标签记载仅在全部标签被隐藏时隐去', () => {
  assert.equal(filterTimelineEvents(events, new Set()), events);
  // 仅隐藏“改置”时，同时含“分出独立机构”的 id=1 仍保留
  assert.deepEqual(filterTimelineEvents(events, new Set(['改置'])).map(e => e.id), [1, 2, 3, 4, 5, 6]);
  // 两个细类都隐藏后，id=1 隐去
  assert.deepEqual(filterTimelineEvents(events, new Set(['改置', '分出独立机构'])).map(e => e.id), [2, 3, 4, 5, 6]);
  assert.deepEqual(filterTimelineEvents(events, new Set(['一般记载', '非变化', '待核'])).map(e => e.id), [1, 2, 4]);
});
