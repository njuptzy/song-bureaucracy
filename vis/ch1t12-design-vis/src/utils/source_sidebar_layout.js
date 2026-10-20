export function sourceSidebarBounds(collapsed, evolution = false) {
  const right = evolution ? 1908 : 1830;
  const top = evolution ? 133 : 64;
  const width = collapsed ? 20 : (evolution ? 507 : 400);
  return { x: right - width, y: top, width, height: 1024 - top };
}
export function sourceMainRight(open) {
  return sourceSidebarBounds(!open).x - (open ? 18 : 4);
}
