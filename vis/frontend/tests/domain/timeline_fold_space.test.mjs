import { createLeftPanelGeometry } from '../../src/panels/left_panel_geometry.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSectionSizes, clampSectionBoundary } from '../../src/layout/left_section_resize.js';
import { timelineSpareHeight } from '../../src/panels/entity_timeline_panel.js';
test('自动模式：折叠释放空间先可供时间线使用，短列表仍让出全部空白', () => {
  assert.equal(timelineSpareHeight(300, 120), 180);
  assert.equal(timelineSpareHeight(500, 120), 380);
  assert.equal(timelineSpareHeight(500, 800), 0);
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
    leftColumnExtra: -80, timelineUnusedHeight: 0, leftColumnCollapsed: false,
    entitySearchListOpen: false, categoryPanelCollapsed: true, settingsPanelCollapsed: true,
    timelinePanelCollapsed: false, detailPanelCollapsed: false,
    leftSectionSizes: { category: 100, filter: -150, detail: -250 },
  };
  const geometry = createLeftPanelGeometry({ state, viewMode: { value: 'hierarchy' },
    headerLayout: () => ({ compact: true, contentShift: -68 }), timelineAbsent: () => false });
  for (const collapsed of [true, false]) {
    state.categoryPanelCollapsed = collapsed; state.settingsPanelCollapsed = collapsed;
    const timeline = geometry.stripTitleY();
    const detail = 459.6 + geometry.detailPanelShift();
    assert.ok(detail - timeline >= 80 - 1e-6);
    assert.ok(detail <= 904);
    if (!collapsed) {
      assert.ok(timeline - geometry.settingsHeadingY() >= 121.6 - 1e-6);
    }
  }
});
