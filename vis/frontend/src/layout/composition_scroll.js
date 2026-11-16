/**
 * 将内嵌编制区水平滚动偏移量限制在 `[0, maxScroll]` 范围内。
 * @param {number} offset 原始偏移量
 * @param {number} maxScroll 最大可滚动距离
 * @returns {number} 裁剪后的滚动偏移
 */
/**
 * 层级内嵌编制卡片水平滚动条滑块几何与拖拽偏移换算纯函数工具。
 */
export function clampCompositionScroll(offset, maxScroll) {
  return Math.max(0, Math.min(Math.max(0, maxScroll), Number(offset) || 0));
}

/**
 * 根据面板视口宽度、内容总宽与当前偏移计算自定义滚动条滑块宽度与位置。
 * @param {{ panelWidth: number, totalContentWidth: number, scrollOffset: number, maxScroll: number, minThumbWidth?: number }} params 面板与内容尺寸参数
 * @returns {{ enabled: boolean, thumbWidth: number, thumbTravel: number, thumbOffset: number }} 滑块几何状态
 */
export function compositionSliderGeometry({
  panelWidth,
  totalContentWidth,
  scrollOffset,
  maxScroll,
  minThumbWidth = 52,
}) {
  if (maxScroll <= 0 || totalContentWidth <= panelWidth) {
    return { enabled: false, thumbWidth: panelWidth, thumbTravel: 0, thumbOffset: 0 };
  }
  const thumbWidth = Math.max(minThumbWidth, panelWidth * panelWidth / totalContentWidth);
  const thumbTravel = Math.max(0, panelWidth - thumbWidth);
  const clampedOffset = clampCompositionScroll(scrollOffset, maxScroll);
  return {
    enabled: true,
    thumbWidth,
    thumbTravel,
    thumbOffset: clampedOffset / maxScroll * thumbTravel,
  };
}

/**
 * 将滚动条滑块的指针水平拖拽位移换算为新的内容滚动偏移量。
 * @param {{ currentOffset: number, deltaX: number, maxScroll: number, thumbTravel: number }} params 起始偏移、鼠标位移与滑块行程
 * @returns {number} 拖拽后的目标滚动偏移
 */
export function compositionScrollAfterDrag({ currentOffset, deltaX, maxScroll, thumbTravel }) {
  if (maxScroll <= 0 || thumbTravel <= 0) return 0;
  return clampCompositionScroll(
    currentOffset + deltaX * maxScroll / thumbTravel,
    maxScroll
  );
}
