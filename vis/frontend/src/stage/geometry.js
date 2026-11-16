import { fitDesignCanvas, sourceSidebarBounds } from "../layout/panel_layout.js";
import { ref, shallowRef, computed } from "vue";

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

/**
 * 将局部轴对齐矩形经 2D 仿射矩阵变换为顺时针四角顶点多边形。
 * @param {{ x: number, y: number, width: number, height: number }} rect 局部矩形
 * @param {{ a: number, b: number, c: number, d: number, e: number, f: number }} matrix 2D 仿射矩阵
 * @returns {Array<{ x: number, y: number }>} 变换后的四个顶点
 */
/**
 * SVG 锚点多边形裁剪几何工具：提供矩形仿射变换、Sutherland-Hodgman 凸多边形求交与 CSS `polygon()` 序列化。
 */
export function rectPolygon(rect, matrix) {
  return [[rect.x, rect.y], [rect.x + rect.width, rect.y],
    [rect.x + rect.width, rect.y + rect.height], [rect.x, rect.y + rect.height]]
    .map(([x, y]) => ({ x: matrix.a * x + matrix.c * y + matrix.e, y: matrix.b * x + matrix.d * y + matrix.f }));
}

/**
 * 计算二维向量叉积以判定点相对于有向裁剪边的内外侧。
 * @param {{ x: number, y: number }} a 裁剪边起点
 * @param {{ x: number, y: number }} b 裁剪边终点
 * @param {{ x: number, y: number }} point 待测点
 * @returns {number} 二维叉积标量
 */
const cross = (a, b, point) => (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x);

/** Intersection of convex clipping polygons, including rotated/scaled rectangles. */
export function intersectPolygons(subject, clip) {
  if (subject.length < 3 || clip.length < 3) return [];
  const area = clip.reduce((sum, a, i) => {
    const b = clip[(i + 1) % clip.length];
    return sum + a.x * b.y - b.x * a.y;
  }, 0);
  const direction = area >= 0 ? 1 : -1;
  let output = subject;
  for (let i = 0; i < clip.length && output.length; i++) {
    const a = clip[i], b = clip[(i + 1) % clip.length];
    const input = output;
    output = [];
    let previous = input.at(-1);
    let previousDistance = direction * cross(a, b, previous);
    for (const point of input) {
      const distance = direction * cross(a, b, point);
      if ((distance >= 0) !== (previousDistance >= 0)) {
        const ratio = previousDistance / (previousDistance - distance);
        output.push({ x: previous.x + (point.x - previous.x) * ratio, y: previous.y + (point.y - previous.y) * ratio });
      }
      if (distance >= 0) output.push(point);
      previous = point;
      previousDistance = distance;
    }
  }
  return output;
}

/**
 * 将顶点数组编码为 CSS `clip-path: polygon(...)` 字符串（退化时返回全隐藏 `inset(100%)`）。
 * @param {Array<{ x: number, y: number }>} points 多边形顶点数组
 * @returns {string} CSS `clip-path` 函数值
 */
export function polygonCss(points) {
  return points.length >= 3 ? `polygon(${points.map(point => `${point.x}px ${point.y}px`).join(',')})` : 'inset(100%)';
}

/** Element handles and HTML-layer geometry share the design stage lifetime. */
export function createCanvasSurface(getSidebar) {
const designStageRef = ref(null);
const liveSvgRoot = shallowRef(null);
const searchBounds = shallowRef(null);
const timelineHtmlMountRef = ref(null);
const detailPanelRef = ref(null);
const detailBounds = shallowRef(null);
const detailSections = shallowRef([]);
const detailScroll = ref(0);
const detailScrollKey = ref(0);
const sourceSidebarStyle = computed(() => {
  const { x, y, width, height } = sourceSidebarBounds(!getSidebar().open, false, getSidebar().width);
  return { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` };
});
const reparentDragLabel = ref("");
const reparentDragStyle = ref({});
const hostRef = ref(null);
const svgMountRef = ref(null);
const loading = ref(true);
const error = ref("");
const panelSurface = computed(() => ({
  searchBounds: searchBounds.value, detailBounds: detailBounds.value, sections: detailSections.value,
  scrollOffset: detailScroll.value, scrollKey: detailScrollKey.value, svgRoot: liveSvgRoot.value,
  sourceStyle: sourceSidebarStyle.value,
}));
const bindTimelinePanel = element => { timelineHtmlMountRef.value = element; };
const bindDetailPanel = component => { detailPanelRef.value = component; };
return { panelSurface, bindTimelinePanel, bindDetailPanel, designStageRef, liveSvgRoot, searchBounds, timelineHtmlMountRef, detailPanelRef, detailBounds, detailSections, detailScroll, detailScrollKey, sourceSidebarStyle, reparentDragLabel, reparentDragStyle, hostRef, svgMountRef, loading, error };
}

/**
 * The only DOM measurement needed by out-of-stage, absolutely positioned HTML.
 * DOMRect is in client pixels; offset size, borders and scroll are CSS pixels.
 * This supports the app's translated/scaled containing blocks (not rotation).
 * Pass no element for a position:fixed surface in viewport coordinates.
 */
export function readContainerMapping(element) {
  if (!element) return undefined;
  const bounds = element.getBoundingClientRect();
  return {
    left: bounds.left, top: bounds.top,
    scaleX: element.offsetWidth > 0 ? bounds.width / element.offsetWidth : 0,
    scaleY: element.offsetHeight > 0 ? bounds.height / element.offsetHeight : 0,
    borderLeft: element.clientLeft || 0, borderTop: element.clientTop || 0,
    scrollLeft: element.scrollLeft || 0, scrollTop: element.scrollTop || 0,
  };
}
