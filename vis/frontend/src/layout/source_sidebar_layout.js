/**
 * 右侧古籍原文侧栏宽度裁剪与主画布右边界让位坐标纯函数。
 */
// Same native design-unit width as the left sidebar at its default setting.
export const SOURCE_SIDEBAR_DEFAULT_WIDTH = 467.5 - 80 - 79.61;
export const SOURCE_SIDEBAR_MIN_WIDTH = 268;
export const SOURCE_SIDEBAR_MAX_WIDTH = 600;
/**
 * 将右侧栏请求宽度限制在设计最小与最大宽度之间。
 * @param {number} value 请求的设计像素宽度
 * @returns {number} 合法侧栏宽度
 */
export function clampSourceSidebarWidth(value) {
  return Number.isFinite(value) ? Math.min(SOURCE_SIDEBAR_MAX_WIDTH, Math.max(SOURCE_SIDEBAR_MIN_WIDTH, value)) : SOURCE_SIDEBAR_DEFAULT_WIDTH;
}
/**
 * 计算右侧栏在展开或折叠为窄书签态下的 1920×1080 画板矩形坐标。
 * @param {boolean} collapsed 是否处于收起态
 * @param {boolean} [evolution=false] 是否处于沿革布局顶部高度
 * @param {number} [requestedWidth] 展开宽度
 * @returns {{ x: number, y: number, width: number, height: number }} 侧栏设计坐标矩形
 */
export function sourceSidebarBounds(collapsed, evolution = false, requestedWidth = SOURCE_SIDEBAR_DEFAULT_WIDTH) {
  const right = evolution ? 1908 : 1830;
  const top = evolution ? 133 : 64;
  const width = collapsed ? 20 : clampSourceSidebarWidth(requestedWidth);
  const height = collapsed ? 64 : 1024 - top;
  const y = collapsed ? top + (1024 - top - height) / 2 : top;
  return { x: right - width, y, width, height };
}
/**
 * 计算右侧栏开合后左侧主可视化区域可用的右边界 X 坐标。
 * @param {boolean} open 右侧栏是否展开
 * @param {number} width 右侧栏宽度
 * @returns {number} 主区域右边界 X 坐标
 */
export function sourceMainRight(open, width) {
  return sourceSidebarBounds(!open, false, width).x - (open ? 18 : 4);
}
