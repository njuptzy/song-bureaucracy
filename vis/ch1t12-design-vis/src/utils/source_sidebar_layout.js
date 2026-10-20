export function sourceSidebarBounds(collapsed, evolution = false) {
  const right = evolution ? 1908 : 1830;
  const top = evolution ? 133 : 64;
  const width = collapsed ? 20 : (evolution ? 507 : 400);
  const height = collapsed ? 64 : 1024 - top;
  const y = collapsed ? top + (1024 - top - height) / 2 : top;
  return { x: right - width, y, width, height };
}
export function sourceMainRight(open) {
  return sourceSidebarBounds(!open).x - (open ? 18 : 4);
}
