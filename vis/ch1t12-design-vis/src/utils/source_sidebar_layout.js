// Same native design-unit width as the left sidebar at its default setting.
export const SOURCE_SIDEBAR_DEFAULT_WIDTH = 467.5 - 80 - 79.61;
export const SOURCE_SIDEBAR_MIN_WIDTH = 268;
export const SOURCE_SIDEBAR_MAX_WIDTH = 600;
export function clampSourceSidebarWidth(value) {
  return Number.isFinite(value) ? Math.min(SOURCE_SIDEBAR_MAX_WIDTH, Math.max(SOURCE_SIDEBAR_MIN_WIDTH, value)) : SOURCE_SIDEBAR_DEFAULT_WIDTH;
}
export function sourceSidebarBounds(collapsed, evolution = false, requestedWidth = SOURCE_SIDEBAR_DEFAULT_WIDTH) {
  const right = evolution ? 1908 : 1830;
  const top = evolution ? 133 : 64;
  const width = collapsed ? 20 : clampSourceSidebarWidth(requestedWidth);
  const height = collapsed ? 64 : 1024 - top;
  const y = collapsed ? top + (1024 - top - height) / 2 : top;
  return { x: right - width, y, width, height };
}
export function sourceMainRight(open, width) {
  return sourceSidebarBounds(!open, false, width).x - (open ? 18 : 4);
}
