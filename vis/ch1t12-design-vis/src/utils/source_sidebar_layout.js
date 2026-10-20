import { fitDesignCanvas } from './design_canvas.js';
export function sourceSidebarBounds(collapsed, evolution = false) {
  const right = evolution ? 1908 : 1830;
  const top = evolution ? 133 : 64;
  const width = collapsed ? 20 : (evolution ? 507 : 400);
  return { x: right - width, y: top, width, height: 1024 - top };
}
export function sourceSidebarStyle(width, height, collapsed, evolution = false) {
  const fit = fitDesignCanvas(width, height);
  const bounds = sourceSidebarBounds(collapsed, evolution);
  return { left: `${fit.offsetX + bounds.x * fit.scale}px`,
    top: `${fit.offsetY + bounds.y * fit.scale}px`,
    width: `${bounds.width}px`, height: `${bounds.height}px`,
    transform: `scale(${fit.scale})` };
}
export function sourceMainRight(open) {
  return sourceSidebarBounds(!open).x - (open ? 18 : 4);
}
