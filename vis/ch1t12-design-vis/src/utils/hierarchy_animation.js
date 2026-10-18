export const HIERARCHY_HEADER_LAYOUT = Object.freeze({
  settingsY: 31,
  settingsHeight: 36,
  controlWidth: 122,
  controlGap: 10,
  // 四个设置共用尺寸与右边界，下方三个视图保持原位。
  spaceControlX: 1294.5,
  animationControlX: 1426.5,
  virtualNodeControlX: 1558.5,
  reparentControlX: 1690.5,
  settingsFontSize: 16,
  viewRowY: 80,
  evolutionViewX: 1398.5,
  evolutionViewLabelX: 1461.4,
  hierarchyViewLabelX: 1605.4,
  compositionViewLabelX: 1749.4,
  settingsScale: 1,
  viewWidth: 125.8,
  viewHeight: 26,
  viewLabelY: 98.84,
  viewFontSize: null,
  compact: false,
});

// 层级/编制画板的细长标题栏（参照 Calli-VA）：标题、年份、设置与视图标签同处一行，
// 栏底分隔线在 y=64，下方内容整体上移 contentShift。设置控件沿用原尺寸绘制后按 settingsScale 缩小。
export const COMPACT_HEADER_LAYOUT = Object.freeze({
  ...HIERARCHY_HEADER_LAYOUT,
  centerY: 36,
  ruleY: 64,
  contentShift: -59,
  settingsScale: 0.7,
  settingsY: 23.4,
  spaceControlX: 1139.4,
  animationControlX: 1231.8,
  virtualNodeControlX: 1324.2,
  reparentControlX: 1416.6,
  viewRowY: 25,
  viewWidth: 88,
  viewHeight: 22,
  viewLabelY: 41,
  viewFontSize: 14,
  evolutionViewX: 1518,
  evolutionViewLabelX: 1562,
  hierarchyViewX: 1606,
  hierarchyViewLabelX: 1650,
  compositionViewX: 1694,
  compositionViewLabelX: 1738,
  undoX: 1792,
  compact: true,
});

export const headerLayoutFor = (viewMode) => (
  viewMode === "hierarchy" || viewMode === "composition" ? COMPACT_HEADER_LAYOUT : HIERARCHY_HEADER_LAYOUT
);

export function hierarchyAnimationShouldRun({
  enabled,
  viewMode,
  hasSvg,
  reduceMotion = false,
} = {}) {
  return Boolean(enabled && viewMode === "hierarchy" && hasSvg && !reduceMotion);
}
