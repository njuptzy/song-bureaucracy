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
});

export function hierarchyAnimationShouldRun({
  enabled,
  viewMode,
  hasSvg,
  reduceMotion = false,
} = {}) {
  return Boolean(enabled && viewMode === "hierarchy" && hasSvg && !reduceMotion);
}
