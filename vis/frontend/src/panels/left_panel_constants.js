/**
 * 左栏（机构分类、数据筛选、实体时间线、词条详情）设计画板基准坐标、折叠阈值与区段最小高度常量定义。
 */
import { DESIGN_TOKENS } from '../design/tokens.js';

export const DETAIL_PANEL_DESIGN_BOTTOM = DESIGN_TOKENS.detail.designBottom;
export const ENTITY_STRIP_HEIGHT = 128;
export const LEFT_FRAME_TOP = DESIGN_TOKENS.left.top;
export const LEFT_FRAME_LEFT = DESIGN_TOKENS.left.left;
export const LEFT_FRAME_RIGHT_BASE = DESIGN_TOKENS.left.right;
export const LEFT_COLUMN_EXTRA_MIN = DESIGN_TOKENS.left.extraMin;
export const LEFT_COLUMN_EXTRA_DEFAULT = DESIGN_TOKENS.left.extraDefault;
export const LEFT_COLUMN_EXTRA_MAX = DESIGN_TOKENS.left.extraMax;
export const LEFT_COLUMN_NARROW = DESIGN_TOKENS.left.narrow;
export const DETAIL_PANEL_RIGHT = 475.49 - LEFT_COLUMN_NARROW;
export const DETAIL_CONTENT_LEFT_SHIFT = DESIGN_TOKENS.detail.contentLeftShift;
export const DETAIL_CHARS_BASE = DESIGN_TOKENS.detail.charsPerLine;
export const DETAIL_PANEL_BOUNDS = {
  x: 81.77,
  y: 497.57,
  width: 393.72 - LEFT_COLUMN_NARROW,
  height: 1024 - 497.57,
};
export const DETAIL_PANEL_CONTENT_TOP = DESIGN_TOKENS.detail.contentTop;
export const DETAIL_PANEL_FIRST_LABEL_Y = DESIGN_TOKENS.detail.firstLabelY;
export const LEFT_PANEL_SHIFT = DESIGN_TOKENS.left.shift;
export const CATEGORY_BUTTON_SCALE = DESIGN_TOKENS.category.buttonScale;
export const CATEGORY_HEADING_SCALE = DESIGN_TOKENS.category.headingScale;
export const CATEGORY_COLLAPSE = 128 * (1 - CATEGORY_BUTTON_SCALE);
export const LEFT_TAB_WIDTH = DESIGN_TOKENS.left.tabWidth;
export const COLLAPSED_MAIN_LEFT = LEFT_FRAME_LEFT + LEFT_TAB_WIDTH + 12;
export const SECTION_HEADING_STEP = 14.4 + 12 + 18;
export const DETAIL_HEADING_BASE = 459.6;
export const CATEGORY_FOLD = DESIGN_TOKENS.category.fold;
export const FILTER_SEARCH_HEIGHT = 24;
export const FILTER_SEARCH_BLOCK = 89.6;
export const FILTER_SETTINGS_ROW = 32;
export const LEFT_COMPACT = DESIGN_TOKENS.left.compact;
export const LEFT_PANEL_FONT = DESIGN_TOKENS.fonts.display;
