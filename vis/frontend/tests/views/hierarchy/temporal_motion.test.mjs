import test from "node:test";
import assert from "node:assert/strict";
import { createTemporalNavigation } from "../../../src/views/hierarchy/temporal_motion.js";
import { createTemporalFocus } from "../../../src/domain/timeline.js";
import { hierarchyMonthOptions, hierarchyMonthEvents, hierarchyMonthLabel } from "../../../src/domain/hierarchy_queries.js";
import { buildMomentSnapshot, timepointMoment } from "../../../src/domain/snapshot.js";

// ── temporal_navigation ──
await (async () => {
  function setup({year=1000,timeline=new Map(),stages=[]}={}) {
    const selection={mode:{value:'hierarchy'},moment:{value:null},range:{value:[year,year]},active:{value:true},navigation:{value:null}};
    const calls=[]; const compare={year:1001,currentText:'1000年',close:()=>calls.push('close')};
    const focus=createTemporalFocus({});
    const nav=createTemporalNavigation({selection,compare,getYear:()=>selection.range.value[0],getCanvasYear:()=>year,
      getStages:()=>stages,stagesFor:()=>[],getMoment:()=>selection.moment.value,stageContaining:focus.stageContaining,
      getChangeTimeline:()=>timeline,getRevealBase:()=>({saved:true}),yearMin:960,yearMax:1279,
      actions:{restoreExpansion:()=>calls.push('restore'),settleReveal:()=>calls.push('settle'),
        prepareReveal:prefix=>{calls.push(['prepare',prefix]);return()=>calls.push('reveal');},
        commitRange:(range,{beforeRender}={})=>{selection.range.value=range;calls.push(['range',range]);beforeRender?.();},
        expandYear:y=>calls.push(['expand',y]),prefetch:y=>calls.push(['prefetch',y]),refresh:()=>calls.push('render')}});
    return {nav,selection,calls,compare};
  }

  test('年度索引就绪时整年步进恢复展开基线并在渲染前展开目标年',()=>{
    const h=setup();assert.equal(h.nav.stepHierarchyYear(1),true);
    assert.deepEqual(h.calls,['restore','settle',['range',[1001,1001]],['expand',1001],['prefetch',1001]]);
  });

  test('未算好年度变化时后退保留前一画面比较，不跳过年份边界',()=>{
    const h=setup({timeline:null});assert.equal(h.nav.stepHierarchyYear(-1),true);
    assert.deepEqual(h.selection.range.value,[999,999]);
    assert.ok(h.calls.includes('reveal'));
    const bound=setup({year:960});assert.equal(bound.nav.stepHierarchyYear(-1),false);
    assert.deepEqual(bound.calls,[]);
  });

  test('年内分段步进停在下一分段，最后一段使用年末状态',()=>{
    const h=setup({timeline:null,stages:[{moment:1000.1},{moment:1000.5}]});
    h.selection.moment.value=1000.1;
    assert.equal(h.nav.stepHierarchyStage(1),true);
    assert.equal(h.selection.moment.value,null);
    assert.deepEqual(h.calls,[['prepare',undefined],'reveal','render']);
  });

  test('任意截面比较先捕获旧画面再跨年，所选月末保留',()=>{
    const h=setup();h.nav.compareToMoment({key:'month',moment:1001.5,label:'六月末'});
    assert.equal(h.selection.moment.value,1001.5);
    assert.equal(h.calls[0][0],'prepare');
    assert.equal(h.calls[1],'close');
    assert.deepEqual(h.selection.range.value,[1001,1001]);
    assert.ok(h.calls.includes('reveal'));
  });
})();

// ── hierarchy_months ──
await (async () => {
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
})();
