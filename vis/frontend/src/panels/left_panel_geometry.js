/**
 * 左栏动态几何计算器：根据当前拓宽量、紧凑顶栏、区段折叠态与搜索下拉展开态纯函数式推算各子面板精确矩形。
 */
import { clampSectionBoundary } from '../layout/left_section_resize.js';
import {
  DETAIL_PANEL_DESIGN_BOTTOM,
  ENTITY_STRIP_HEIGHT,
  LEFT_FRAME_RIGHT_BASE,
  LEFT_COLUMN_NARROW,
  DETAIL_PANEL_RIGHT,
  DETAIL_CHARS_BASE,
  CATEGORY_COLLAPSE,
  COLLAPSED_MAIN_LEFT,
  SECTION_HEADING_STEP,
  DETAIL_HEADING_BASE,
  CATEGORY_FOLD,
  FILTER_SEARCH_BLOCK,
  FILTER_SETTINGS_ROW,
  LEFT_COMPACT
} from './left_panel_constants.js';

/** Side-effect-free design geometry. State is owned by the panel controller. */
export function createLeftPanelGeometry({ state, viewMode, headerLayout, timelineAbsent }) {
    const contentShift = () => headerLayout().contentShift || 0;
  const leftExtra = () => (headerLayout().compact && !leftColumnFolded() ? state.leftColumnExtra : 0);
  const leftFrameRight = () => LEFT_FRAME_RIGHT_BASE + leftExtra();
  const sectionOffset = (key) => {
    if (!headerLayout().compact) return 0;
    const baseTimeline = 364 + (leftColumnShift() || contentShift()) + leftCompact("stats") - (categoryFolded() ? CATEGORY_FOLD : 0);
    const baseFilter = baseTimeline - leftOptionsRow();
    const filterMin = FILTER_SEARCH_BLOCK + (viewMode.value === "hierarchy" ? FILTER_SETTINGS_ROW : 0);
    if (key === "category") {
      if (state.categoryPanelCollapsed || state.settingsPanelCollapsed) return 0;
      return clampSectionBoundary(state.leftSectionSizes.category, -26.8, 824 - filterMin - baseFilter) ?? 0;
    }
    if (key === "filter") {
      if (state.settingsPanelCollapsed || state.timelinePanelCollapsed || timelineAbsent()) return 0;
      return clampSectionBoundary(state.leftSectionSizes.filter,
        baseFilter + sectionOffset("category") + filterMin - baseTimeline, 824 - baseTimeline) ?? 0;
    }
    if (state.timelinePanelCollapsed || timelineAbsent() || state.detailPanelCollapsed) return 0;
    const baseDetail = DETAIL_HEADING_BASE + leftColumnShift() + leftCompact("detail") + ENTITY_STRIP_HEIGHT + filterReleasedHeight();
    return clampSectionBoundary(state.leftSectionSizes.detail ?? 0,
      baseTimeline + sectionOffset("filter") + 80 - baseDetail, 904 - baseDetail) ?? 0;
  };
  const detailPanelShift = () => (headerLayout().compact && timelineAbsent()
    ? stripTitleY() - DETAIL_HEADING_BASE
    : headerLayout().compact && state.timelinePanelCollapsed
    ? stripTitleY() + SECTION_HEADING_STEP - DETAIL_HEADING_BASE
    : leftColumnShift() + leftCompact("detail") + (headerLayout().compact ? ENTITY_STRIP_HEIGHT : 0) + filterReleasedHeight() + sectionOffset("detail") - (headerLayout().compact ? state.timelineUnusedHeight : 0));
  const detailPanelBottom = () => 1024 - detailPanelShift();
  const detailPanelExtension = () => detailPanelBottom() - DETAIL_PANEL_DESIGN_BOTTOM;
  const detailPanelViewportBottom = () => 872 + detailPanelExtension();
  const detailPanelRight = () => DETAIL_PANEL_RIGHT + leftExtra();
  const leftColumnFolded = () => headerLayout().compact && state.leftColumnCollapsed;
  const mainAreaLeft = () => (leftColumnFolded() ? COLLAPSED_MAIN_LEFT : 500 - LEFT_COLUMN_NARROW + leftExtra());
  const stripTitleY = () => 364 + (leftColumnShift() || contentShift()) + leftCompact("stats") - (categoryFolded() ? CATEGORY_FOLD : 0) + sectionOffset("filter");
  const categoryFolded = () => headerLayout().compact && state.categoryPanelCollapsed;
  const settingsButtonWidth = () => Math.min(122 * 0.68, (371 + leftExtra() - 3 * 6) / 4);
  const settingsButtonX = (index) => 88 + index * (settingsButtonWidth() + 6);
  const filterSectionActive = () => headerLayout().compact && ["hierarchy", "composition"].includes(viewMode.value);
  const leftOptionsRow = () => (filterSectionActive()
    ? (state.settingsPanelCollapsed
      ? SECTION_HEADING_STEP
      : FILTER_SEARCH_BLOCK + (viewMode.value === "hierarchy" ? FILTER_SETTINGS_ROW : 0))
    : 0);
  const filterReleasedHeight = () => filterSectionActive() && state.settingsPanelCollapsed
    ? FILTER_SEARCH_BLOCK + (viewMode.value === "hierarchy" ? FILTER_SETTINGS_ROW : 0) - SECTION_HEADING_STEP
    : 0;
  const leftSettingsVisible = () => !leftColumnFolded() && !state.settingsPanelCollapsed && !state.entitySearchListOpen;
  const settingsHeadingY = () => stripTitleY() - sectionOffset("filter") - leftOptionsRow() + sectionOffset("category");
  const settingsControlY = () => (headerLayout().compact
    ? settingsHeadingY() + 14.4 + 10 + FILTER_SETTINGS_ROW
    : headerLayout().settingsY);
  const leftColumnShift = () => (headerLayout().compact ? contentShift() - CATEGORY_COLLAPSE + leftOptionsRow() : 0);
  const leftCompact = (key) => (headerLayout().compact ? LEFT_COMPACT[key] : 0);
  const detailCharsPerLine = () => DETAIL_CHARS_BASE + Math.floor(leftExtra() / 13.4);
  return { leftExtra, leftFrameRight, sectionOffset, detailPanelShift, detailPanelBottom, detailPanelExtension, detailPanelViewportBottom, detailPanelRight, leftColumnFolded, mainAreaLeft, stripTitleY, categoryFolded, settingsButtonWidth, settingsButtonX, filterSectionActive, leftOptionsRow, filterReleasedHeight, leftSettingsVisible, settingsHeadingY, settingsControlY, leftColumnShift, leftCompact, detailCharsPerLine };
}
