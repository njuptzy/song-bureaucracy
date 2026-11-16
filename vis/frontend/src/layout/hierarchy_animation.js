/**
 * 顶栏紧凑布局策略与层级视图几何过渡动画开关判定工具。
 */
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

// 层级/编制画板的细长标题栏（参照 Calli-VA）：标题、年份与视图标签同处一行，
// 栏底分隔线在 y=64，下方内容整体上移 contentShift。
// 四个设置控件（空间展开、层级动画、虚拟节点、调整上下级）移到左栏“设置”块（左栏内宽 88–459，
// 在“机构分类”之下）；settingsY 为机构分类展开时的位置，实际 y 由画布按折叠状态算出并告知 App。
// 沿用原尺寸绘制后按 settingsScale 缩小。
export const COMPACT_HEADER_LAYOUT = Object.freeze({
  ...HIERARCHY_HEADER_LAYOUT,
  centerY: 36,
  ruleY: 64,
  contentShift: -59,
  settingsScale: 0.68,
  settingsY: 284.4,
  spaceControlX: 88,
  animationControlX: 184,
  virtualNodeControlX: 280,
  reparentControlX: 376,
  // 视图标签照 Calli-VA 的格式：三个等宽文字标签贴右（右端与栏线 1815.5 齐），以栏中线 36 为中、高 32，
  // 之间以短竖线分隔，不画外框；当前视图整块深底浅字。撤销图标放在标签左侧。
  viewRowY: 20,
  viewWidth: 88,
  viewHeight: 32,
  viewLabelY: 41,
  viewFontSize: 14,
  evolutionViewX: 1551.5,
  evolutionViewLabelX: 1595.5,
  hierarchyViewX: 1639.5,
  hierarchyViewLabelX: 1683.5,
  compositionViewX: 1727.5,
  compositionViewLabelX: 1771.5,
  undoX: 1487.5,
  compact: true,
});

/**
 * 根据当前视图模式返回对应的顶栏几何布局常量（层级与编制视图共用紧凑顶栏）。
 * @param {string} viewMode 当前视图模式
 * @returns {object} 顶栏布局几何常量对象
 */
export const headerLayoutFor = (viewMode) => (
  viewMode === "hierarchy" || viewMode === "composition" ? COMPACT_HEADER_LAYOUT : HIERARCHY_HEADER_LAYOUT
);

/**
 * 综合用户开关、当前视图模式、SVG 挂载态与系统减少动态效果偏好判定是否执行层级过渡动画。
 * @param {{ enabled?: boolean, viewMode?: string, hasSvg?: boolean, reduceMotion?: boolean }} [options={}] 判定条件
 * @returns {boolean} 是否应运行过渡动画
 */
export function hierarchyAnimationShouldRun({
  enabled,
  viewMode,
  hasSvg,
  reduceMotion = false,
} = {}) {
  return Boolean(enabled && viewMode === "hierarchy" && hasSvg && !reduceMotion);
}
