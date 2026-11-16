import { fitDesignCanvas } from '../layout/design_canvas.js';

/**
 * 将非有限数值安全回退为 `0`。
 * @param {number} value 输入数值
 * @returns {number} 有限数值
 */
const finite = value => Number.isFinite(value) ? value : 0;

/** The design artboard and both render layers share this one viewport mapping. */
export function stageMapping({ left = 0, top = 0, width = 0, height = 0 } = {}) {
  const fit = fitDesignCanvas(Math.max(0, finite(width)), Math.max(0, finite(height)));
  return { ...fit, left: finite(left) + fit.offsetX, top: finite(top) + fit.offsetY };
}

/**
 * 检查舞台映射对象是否具备正缩放比与有限偏移坐标。
 * @param {object|null|undefined} mapping 舞台映射对象
 * @returns {boolean} 映射是否可用
 */
export function isStageMappingReady(mapping) {
  return Boolean(mapping && Number.isFinite(mapping.scale) && mapping.scale > 0
    && Number.isFinite(mapping.left) && Number.isFinite(mapping.top));
}

/**
 * 将 1920×1080 设计画板坐标点转换为浏览器视口 `clientX/clientY` 坐标。
 * @param {{ x: number, y: number }} point 设计画板点
 * @param {object} mapping 舞台映射对象
 * @returns {{ x: number, y: number }|null} 客户区像素坐标
 */
export function designToClient(point, mapping) {
  if (!isStageMappingReady(mapping)) return null;
  return {
    x: mapping.left + point.x * mapping.scale,
    y: mapping.top + point.y * mapping.scale,
  };
}

/** Compose an element's local-to-design affine matrix with the stage mapping. */
export function designMatrixToClient(matrix, mapping) {
  if (!isStageMappingReady(mapping) || !matrix
    || !['a', 'b', 'c', 'd', 'e', 'f'].every(key => Number.isFinite(matrix[key]))) return null;
  const { scale, left, top } = mapping;
  return {
    a: scale * matrix.a, b: scale * matrix.b,
    c: scale * matrix.c, d: scale * matrix.d,
    e: left + scale * matrix.e, f: top + scale * matrix.f,
  };
}

/** Hidden/zero-size stages have no inverse; callers must wait for a resize. */
export function clientToDesign(point, mapping) {
  if (!isStageMappingReady(mapping)) return null;
  return {
    x: (point.x - mapping.left) / mapping.scale,
    y: (point.y - mapping.top) / mapping.scale,
  };
}

/**
 * 将设计画板矩形转换为浏览器视口像素矩形。
 * @param {{ x: number, y: number, width: number, height: number }} rect 设计画板矩形
 * @param {object} mapping 舞台映射对象
 * @returns {object|null} 视口像素矩形
 */
export function designRectToClient(rect, mapping) {
  if (!isStageMappingReady(mapping)) return null;
  const { x, y } = designToClient(rect, mapping);
  const width = rect.width * mapping.scale;
  const height = rect.height * mapping.scale;
  return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height };
}

/**
 * 将浏览器 `getBoundingClientRect()` 矩形逆向换算回 1920×1080 设计画板矩形。
 * @param {DOMRect|{ x?: number, left?: number, y?: number, top?: number, width: number, height: number }} rect 视口像素矩形
 * @param {object} mapping 舞台映射对象
 * @returns {{ x: number, y: number, width: number, height: number }|null} 设计画板矩形
 */
export function clientRectToDesign(rect, mapping) {
  const point = clientToDesign({ x: rect.x ?? rect.left, y: rect.y ?? rect.top }, mapping);
  if (!point) return null;
  return { ...point, width: rect.width / mapping.scale, height: rect.height / mapping.scale };
}

/** CSS absolute positioning uses the containing block's padding edge. */
export function clientToContainer(point, surface = {}) {
  const { left = 0, top = 0, scaleX = 1, scaleY = 1,
    borderLeft = 0, borderTop = 0, scrollLeft = 0, scrollTop = 0 } = surface;
  if (!(scaleX > 0 && scaleY > 0)) return null;
  return {
    x: (point.x - left) / scaleX - borderLeft + scrollLeft,
    y: (point.y - top) / scaleY - borderTop + scrollTop,
  };
}

/**
 * 将浏览器视口像素矩形换算为指定缩放容器的本地坐标矩形。
 * @param {object|null} rect 视口像素矩形
 * @param {object} surface 容器表面缩放与偏移描述
 * @returns {object|null} 容器本地坐标矩形
 */
export function clientRectToContainer(rect, surface) {
  if (!rect) return null;
  const point = clientToContainer({ x: rect.x ?? rect.left, y: rect.y ?? rect.top }, surface);
  if (!point) return null;
  const width = rect.width / (surface?.scaleX ?? 1), height = rect.height / (surface?.scaleY ?? 1);
  return { ...point, left: point.x, top: point.y, width, height,
    right: point.x + width, bottom: point.y + height };
}
