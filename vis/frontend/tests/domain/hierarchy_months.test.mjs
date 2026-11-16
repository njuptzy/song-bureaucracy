import assert from 'node:assert/strict';
import test from 'node:test';
import { createTemporalNavigation } from '../../src/views/hierarchy/temporal_navigation.js';
import { hierarchyMonthOptions, hierarchyMonthEvents, hierarchyMonthLabel } from '../../src/domain/hierarchy_months.js';
import { buildMomentSnapshot, timepointMoment } from '../../src/domain/snapshot.js';

const point = (id, month, day, effect, extra = {}) => ({ id, year_start: 1132, year_end: 1132,
  time_type: 'exact', month, day, lifecycle_effect: effect, ...extra });
const fixture = () => ({ entities: [{ id: 1, title: '修政局', type: '机构' }],
  timepoints: { 1: [point(10, 5, 27, 'activate'), point(11, 9, 2, 'deactivate')] },
  hierarchyEdges: [], staffEdges: [], evolutionEdges: [] });

test('月份截面不依赖观察机构，同年设罢在中间月份出现', () => {
  const data = fixture();
  const options = hierarchyMonthOptions(data, 1132);
  assert.equal(options.length, 14);
  assert.equal(options[0].label, '年初');
  assert.equal(options.at(-1).moment, null);
  for (const [month, expected] of [[4, false], [5, true], [8, true], [9, false]]) {
    const option = options.find(option => option.month === month);
    assert.equal(buildMomentSnapshot(data, option.moment).entityIds.has(1), expected);
  }
});

test('保留原始闰月次序，普通月末不会越过闰月事件', () => {
  const data = fixture();
  data.timepoints[1] = [point(10, 4, 9, 'activate', { is_leap_month: 1 })];
  const options = hierarchyMonthOptions(data, 1132);
  const april = options.find(option => option.month === 4 && !option.leap);
  const leapApril = options.find(option => option.month === 4 && option.leap);
  assert.equal(leapApril.label, '闰四月末');
  assert.ok(april.moment < timepointMoment(data.timepoints[1][0]));
  assert.ok(timepointMoment(data.timepoints[1][0]) < leapApril.moment);
  assert.equal(options.some(option => option.month === 5 && option.leap), false);
});

test('同月设罢可选实际事件日，去重日期且不虚构未定年月', () => {
  const data = fixture();
  data.timepoints[1] = [point(10, 4, 12, 'activate', { day_text: '十二日' }),
    point(11, 4, 29, 'deactivate', { day_text: '二十九日' }),
    point(12, 4, 12, 'preserve'), point(13, 4, 15, 'preserve', { time_type: 'bounded' })];
  const events = hierarchyMonthEvents(data, 1132, 4);
  assert.deepEqual(events.map(event => event.label), ['四月十二日', '四月二十九日']);
  assert.equal(buildMomentSnapshot(data, events[0].moment).entityIds.has(1), true);
  assert.equal(buildMomentSnapshot(data, events[1].moment).entityIds.has(1), false);
  assert.equal(hierarchyMonthLabel(data, 1132, events[0].moment), '四月十二日');
});

test('月份选择退出观察对象变化过滤，作用于全图并保留可撤回时刻', () => {
  const calls = [];
  const context = {
    monthPicker: { value: { year: 1132 } }, viewMode: { value: 'hierarchy' },
    intraYearMoment: { value: null }, navigationStep: { value: { moment: 1131 } },
    stepRevealBase: { expanded: true }, singleSelectedYear: () => 1132,
    restoreExpansionKeepingPan: () => calls.push('restore'), settleStepReveal: () => calls.push('settle'),
    refreshTemplate: () => calls.push('render'),
  };
  const navigation = createTemporalNavigation({
    selection: {mode:context.viewMode,moment:context.intraYearMoment,navigation:context.navigationStep},
    monthPicker: context.monthPicker, getYear: context.singleSelectedYear,
    getRevealBase: () => context.stepRevealBase,
    actions:{restoreExpansion: context.restoreExpansionKeepingPan,settleReveal:context.settleStepReveal,refresh:context.refreshTemplate},
  });
  const option = hierarchyMonthOptions(fixture(), 1132).find(option => option.month === 6);
  navigation.selectHierarchyMonth(option);
  assert.equal(context.intraYearMoment.value, option.moment);
  assert.equal(context.monthPicker.value.month, 6);
  assert.equal(context.navigationStep.value, null);
  assert.deepEqual(calls, ['restore', 'settle', 'render']);
  navigation.selectHierarchyMonth({ moment: null });
  assert.equal(context.intraYearMoment.value, null);
});
