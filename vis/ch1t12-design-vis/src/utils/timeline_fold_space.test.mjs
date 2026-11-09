import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { normalizeSectionSizes, clampSectionBoundary } from './left_section_resize.js';
const source = readFileSync(new URL('../components/DesignTemplateCanvas.vue', import.meta.url), 'utf8');
const ctx = vm.createContext({});
vm.runInContext(source.match(/function timelineSpareHeight\([^]*?\n}/)[0], ctx);
test('自动模式：折叠释放空间先可供时间线使用，短列表仍让出全部空白', () => {
  assert.equal(ctx.timelineSpareHeight(300, 120), 180);
  assert.equal(ctx.timelineSpareHeight(500, 120), 380);
  assert.equal(ctx.timelineSpareHeight(500, 800), 0);
});
test('保存的尺寸校验无效输入且保留默认自动状态和手动零偏移', () => {
  assert.deepEqual(normalizeSectionSizes(null), {category:0, filter:0, detail:null});
  assert.deepEqual(normalizeSectionSizes({category:NaN, filter:'100', detail:0}), {category:0, filter:0, detail:0});
  const saved = {category:-20, filter:45, detail:350};
  assert.deepEqual(normalizeSectionSizes(JSON.parse(JSON.stringify(saved))), saved);
});
test('拖动限制在相邻面板最小高度内，不允许跨越', () => {
  assert.equal(clampSectionBoundary(-10, 100, 300), 100);
  assert.equal(clampSectionBoundary(500, 100, 300), 300);
  assert.equal(clampSectionBoundary(220, 100, 300), 220);
  assert.equal(clampSectionBoundary(200, 300, 100), null);
  assert.equal(clampSectionBoundary(NaN, 100, 300), null);
});
test('折叠时拖动后重新展开，分界重新受最小高度约束', () => {
  const state = {
    headerLayout: () => ({compact:true}), leftCompact: key => key === 'stats' ? -13 : -34,
    contentShift: () => -68, CATEGORY_FOLD:117.4, FILTER_SEARCH_BLOCK:89.6, FILTER_SETTINGS_ROW:32,
    ENTITY_STRIP_HEIGHT:128, DETAIL_HEADING_BASE:459.6, clampSectionBoundary,
    viewMode:{value:'hierarchy'}, categoryPanelCollapsed:true, settingsPanelCollapsed:true,
    timelinePanelCollapsed:false, detailPanelCollapsed:false, timelineAbsent:() => false,
    leftSectionSizes:{category:100, filter:-150, detail:-250},
  };
  state.categoryFolded = () => state.categoryPanelCollapsed;
  state.leftOptionsRow = () => state.settingsPanelCollapsed ? 44.4 : 121.6;
  state.leftColumnShift = () => -100 + state.leftOptionsRow();
  state.filterReleasedHeight = () => state.settingsPanelCollapsed ? 77.2 : 0;
  const sandbox = vm.createContext(state);
  vm.runInContext(source.match(/const sectionOffset = \(key\) => \{[^]*?\n};/)[0] + '\nthis.offset = sectionOffset;', sandbox);
  for (const collapsed of [true, false]) {
    state.categoryPanelCollapsed = collapsed; state.settingsPanelCollapsed = collapsed;
    const baseTimeline = 364 + state.leftColumnShift() - 13 - (collapsed ? 117.4 : 0);
    const timeline = baseTimeline + sandbox.offset('filter');
    const detail = 459.6 + state.leftColumnShift() - 34 + 128 + state.filterReleasedHeight() + sandbox.offset('detail');
    assert.ok(detail - timeline >= 80 - 1e-6);
    assert.ok(detail <= 904);
    if (!collapsed) {
      const filter = baseTimeline - state.leftOptionsRow() + sandbox.offset('category');
      assert.ok(timeline - filter >= 121.6 - 1e-6);
    }
  }
});
