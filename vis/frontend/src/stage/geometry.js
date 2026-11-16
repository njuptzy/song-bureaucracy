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

/**
 * SVG-local geometry boundary. The design root defines the coordinate space;
 * its CSS scale, scroll position and screen CTM never participate in layout.
 *
 * Detached template preparation reads declared transforms. Rendered overlays
 * pass { styleOf } to opt into native SVG-local CTMs, including CSS animation.
 * WebKit can report computed transform:none for a transformed SVG element;
 * neither that string nor hand-parsed transform origins describe its geometry.
 * Native CTMs and getBBox are confined here and never use screen coordinates.
 * Callers must retry text measurements after fonts become ready.
 */
export const IDENTITY_MATRIX = Object.freeze({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
/**
 * 检查 2D 仿射矩阵六个分量 `a..f` 是否全部为有限数值。
 * @param {object|null} matrix 待测矩阵
 * @returns {boolean} 是否为有效有限矩阵
 */
const finiteMatrix = matrix => matrix && ['a', 'b', 'c', 'd', 'e', 'f'].every(key => Number.isFinite(matrix[key]));

/**
 * 计算两个 2D SVG 仿射变换矩阵的乘积 `left × right`。
 * @param {object} left 左矩阵
 * @param {object} right 右矩阵
 * @returns {{ a: number, b: number, c: number, d: number, e: number, f: number }} 乘积矩阵
 */
export function multiplyMatrices(left, right) {
  return {
    a: left.a * right.a + left.c * right.b,
    b: left.b * right.a + left.d * right.b,
    c: left.a * right.c + left.c * right.d,
    d: left.b * right.c + left.d * right.d,
    e: left.a * right.e + left.c * right.f + left.e,
    f: left.b * right.e + left.d * right.f + left.f,
  };
}

/**
 * 在现有仿射矩阵右侧复合平移变换 `translate(x, y)`。
 * @param {object} matrix 基准矩阵
 * @param {number} x 水平平移量
 * @param {number} y 垂直平移量
 * @returns {object} 复合后的矩阵
 */
export function translateMatrix(matrix, x, y) {
  return multiplyMatrices(matrix, { ...IDENTITY_MATRIX, e: x, f: y });
}

/**
 * 在现有仿射矩阵右侧复合缩放变换 `scale(x, y)`。
 * @param {object} matrix 基准矩阵
 * @param {number} x 水平缩放比
 * @param {number} [y=x] 垂直缩放比
 * @returns {object} 复合后的矩阵
 */
export function scaleMatrix(matrix, x, y = x) {
  return multiplyMatrices(matrix, { ...IDENTITY_MATRIX, a: x, d: y });
}

/**
 * 使用 2D 仿射矩阵变换二维点坐标。
 * @param {object} matrix 2D 仿射矩阵
 * @param {{ x: number, y: number }} point 输入点
 * @returns {{ x: number, y: number }} 变换后的点
 */
export function transformPoint(matrix, point) {
  return { x: matrix.a * point.x + matrix.c * point.y + matrix.e,
    y: matrix.b * point.x + matrix.d * point.y + matrix.f };
}

/**
 * 将单个 SVG `transform` 函数（`matrix/translate/scale/rotate/skewX/skewY`）解析为 2D 仿射矩阵。
 * @param {string} name 变换函数名
 * @param {number[]} values 数值参数列表
 * @returns {object|null} 对应的仿射矩阵
 */
function transformFunction(name, values) {
  const [x, y = 0] = values;
  switch (name.toLowerCase()) {
    case 'matrix':
      return values.length === 6 ? Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map((key, i) => [key, values[i]])) : null;
    case 'matrix3d':
      // CSS can serialize a 2D animation as matrix3d. Perspective/3D geometry
      // cannot be represented by an SVG/HTML affine anchor and fails closed.
      if (values.length !== 16 || [2, 3, 6, 7, 8, 9, 11, 14].some(i => values[i] !== 0)
        || values[10] !== 1 || values[15] !== 1) return null;
      return { a: values[0], b: values[1], c: values[4], d: values[5], e: values[12], f: values[13] };
    case 'translate': return values.length >= 1 && values.length <= 2 ? translateMatrix(IDENTITY_MATRIX, x, y) : null;
    case 'translatex': return values.length === 1 ? translateMatrix(IDENTITY_MATRIX, x, 0) : null;
    case 'translatey': return values.length === 1 ? translateMatrix(IDENTITY_MATRIX, 0, x) : null;
    case 'scale': return values.length >= 1 && values.length <= 2 ? scaleMatrix(IDENTITY_MATRIX, x, values[1] ?? x) : null;
    case 'scalex': return values.length === 1 ? scaleMatrix(IDENTITY_MATRIX, x, 1) : null;
    case 'scaley': return values.length === 1 ? scaleMatrix(IDENTITY_MATRIX, 1, x) : null;
    case 'rotate': {
      if (![1, 3].includes(values.length)) return null;
      const radians = x * Math.PI / 180;
      const rotation = { a: Math.cos(radians), b: Math.sin(radians), c: -Math.sin(radians), d: Math.cos(radians), e: 0, f: 0 };
      if (values.length === 1) return rotation;
      return translateMatrix(multiplyMatrices(translateMatrix(IDENTITY_MATRIX, values[1], values[2]), rotation), -values[1], -values[2]);
    }
    case 'skewx': return values.length === 1 ? { ...IDENTITY_MATRIX, c: Math.tan(x * Math.PI / 180) } : null;
    case 'skewy': return values.length === 1 ? { ...IDENTITY_MATRIX, b: Math.tan(x * Math.PI / 180) } : null;
    default: return null;
  }
}

/** SVG transform grammar and the resolved matrix form used by CSS animations. */
export function parseSvgTransform(value = '') {
  const source = String(value).trim();
  if (!source || source === 'none') return { ...IDENTITY_MATRIX };
  let matrix = { ...IDENTITY_MATRIX }, end = 0;
  for (const match of source.matchAll(/([a-zA-Z][a-zA-Z0-9]*)\(([^()]*)\)/g)) {
    if (!/^[\s,]*$/.test(source.slice(end, match.index))) return null;
    const raw = match[2].trim();
    const tokens = raw ? raw.split(/[\s,]+/) : [];
    // No percentages or arbitrary CSS units: their reference box must first
    // be resolved by styleOf/getComputedStyle instead of guessed here.
    if (tokens.some(token => !/^[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:e[-+]?\d+)?(?:px|deg)?$/i.test(token))) return null;
    const next = transformFunction(match[1], tokens.map(parseFloat));
    if (!finiteMatrix(next)) return null;
    matrix = multiplyMatrices(matrix, next);
    end = match.index + match[0].length;
  }
  return end && /^[\s,]*$/.test(source.slice(end)) && finiteMatrix(matrix) ? matrix : null;
}

/** Declared transforms for immutable templates and clip definitions. */
export function svgLocalTransform(element) {
  return parseSvgTransform(element?.getAttribute?.('transform') || '');
}

/**
 * 优先通过浏览器原生 `getCTM()` 计算元素相对于主 SVG 根画板的复合变换矩阵。
 * @param {SVGGraphicsElement} element 目标 SVG 元素
 * @param {SVGSVGElement} root 主设计 SVG 根元素
 * @returns {object|null} 相对根画板的仿射矩阵
 */
function renderedMatrixInDesign(element, root) {
  try {
    const rootMatrix = root.getCTM?.(), elementMatrix = element.getCTM?.();
    if (!finiteMatrix(rootMatrix) || !finiteMatrix(elementMatrix)
      || rootMatrix.a * rootMatrix.d - rootMatrix.b * rootMatrix.c === 0) return null;
    const matrix = rootMatrix.inverse().multiply(elementMatrix);
    return finiteMatrix(matrix)
      ? Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map(key => [key, matrix[key]])) : null;
  } catch { return null; }
}

/**
 * 严格解析 SVG 元素几何属性中的有限浮点数。
 * @param {Element} element SVG 元素
 * @param {string} name 属性名
 * @param {number} [fallback=0] 缺省值
 * @returns {number} 解析数值（非法格式返回 `NaN`）
 */
function attributeNumber(element, name, fallback = 0) {
  const value = element.getAttribute?.(name);
  if (value == null || value === '') return fallback;
  return /^[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:e[-+]?\d+)?(?:px)?$/i.test(value.trim()) ? parseFloat(value) : NaN;
}

/**
 * 计算嵌套 `<svg>` 元素的 `x/y/width/height/viewBox/preserveAspectRatio` 视口变换矩阵。
 * @param {SVGSVGElement} element 嵌套 SVG 元素
 * @returns {object|null} 视口仿射矩阵
 */
function nestedViewportMatrix(element) {
  const x = attributeNumber(element, 'x'), y = attributeNumber(element, 'y');
  let matrix = translateMatrix(IDENTITY_MATRIX, x, y);
  const rawBox = element.getAttribute?.('viewBox');
  if (!rawBox) return finiteMatrix(matrix) ? matrix : null;
  const box = rawBox.trim().split(/[\s,]+/).map(Number);
  const width = attributeNumber(element, 'width', NaN), height = attributeNumber(element, 'height', NaN);
  if (box.length !== 4 || box.some(value => !Number.isFinite(value)) || !(box[2] > 0 && box[3] > 0 && width >= 0 && height >= 0)) return null;
  let sx = width / box[2], sy = height / box[3];
  const aspect = (element.getAttribute?.('preserveAspectRatio') || 'xMidYMid meet').replace(/^defer\s+/, '').trim();
  if (aspect !== 'none') {
    const [align, mode = 'meet'] = aspect.split(/\s+/);
    if (!/^x(Min|Mid|Max)Y(Min|Mid|Max)$/.test(align) || !['meet', 'slice'].includes(mode)) return null;
    sx = sy = mode === 'slice' ? Math.max(sx, sy) : Math.min(sx, sy);
    const factor = token => token === 'Min' ? 0 : token === 'Mid' ? 0.5 : 1;
    const [, horizontal, vertical] = /^x(Min|Mid|Max)Y(Min|Mid|Max)$/.exec(align);
    matrix = translateMatrix(matrix, (width - box[2] * sx) * factor(horizontal), (height - box[3] * sy) * factor(vertical));
  }
  return translateMatrix(scaleMatrix(matrix, sx, sy), -box[0], -box[1]);
}

/** Null means the requested root is not an ancestor or a transform is unsupported. */
export function svgMatrixInDesign(element, root, options = {}) {
  if (!element || !root) return null;
  if (options.styleOf && element.isConnected) {
    let ancestor = element;
    while (ancestor && ancestor !== root) ancestor = ancestor.parentElement;
    // No declaration fallback when live geometry is unavailable: that would
    // silently ignore CSS overrides, transform-box origins or interpolation.
    return ancestor === root && root.isConnected ? renderedMatrixInDesign(element, root) : null;
  }
  let matrix = { ...IDENTITY_MATRIX }, node = element;
  while (node && node !== root) {
    let local = svgLocalTransform(node);
    if (!local) return null;
    if (node.localName === 'svg') {
      const viewport = nestedViewportMatrix(node);
      if (!viewport) return null;
      local = multiplyMatrices(local, viewport);
    }
    matrix = multiplyMatrices(local, matrix);
    node = node.parentElement;
  }
  return node === root && finiteMatrix(matrix) ? matrix : null;
}

/**
 * 将目标 SVG 元素局部坐标系中的点换算至 1920×1080 根设计画板坐标。
 * @param {Element} element 目标 SVG 元素
 * @param {{ x: number, y: number }} point 局部坐标点
 * @param {SVGSVGElement} root 主设计 SVG 根元素
 * @param {object} [options={}] 矩阵计算选项
 * @returns {{ x: number, y: number }|null} 设计画板坐标点
 */
export function svgPointToDesign(element, point, root, options = {}) {
  const matrix = svgMatrixInDesign(element, root, options);
  return matrix && Number.isFinite(point?.x) && Number.isFinite(point?.y) ? transformPoint(matrix, point) : null;
}

/**
 * One renderer-dependent measurement boundary, in local SVG user units.
 * getBBox deliberately excludes the element's own transform and outer CSS
 * scaling. No screen-space inverse is needed, including scale(0) ancestors.
 * Null denotes unavailable geometry; a legitimate zero-area line is retained.
 */
export function svgLocalBounds(element) {
  try {
    const box = element?.getBBox?.();
    if (!box || !['x', 'y', 'width', 'height'].every(key => Number.isFinite(box[key]))) return null;
    return { x: box.x, y: box.y, width: box.width, height: box.height };
  } catch { return null; }
}

/**
 * 计算任意 SVG 元素局部包围盒在根设计画板坐标系中的轴对齐外接矩形。
 * @param {Element} element 目标 SVG 元素
 * @param {SVGSVGElement} root 主设计 SVG 根元素
 * @param {object} [options={}] 矩阵计算选项
 * @returns {{ x: number, y: number, width: number, height: number }|null} 设计画板包围盒
 */
export function svgBoundsInDesign(element, root, options = {}) {
  const box = svgLocalBounds(element), matrix = svgMatrixInDesign(element, root, options);
  if (!box || !matrix) return null;
  const points = [[box.x, box.y], [box.x + box.width, box.y],
    [box.x + box.width, box.y + box.height], [box.x, box.y + box.height]]
    .map(([x, y]) => transformPoint(matrix, { x, y }));
  const x = Math.min(...points.map(point => point.x)), y = Math.min(...points.map(point => point.y));
  const right = Math.max(...points.map(point => point.x)), bottom = Math.max(...points.map(point => point.y));
  return { x, y, width: right - x, height: bottom - y };
}

/** Keep browser text measurement behind a single fallback boundary. */
export function svgTextRight(text, fallback) {
  try {
    const right = Number(text.getAttribute('x')) + text.getComputedTextLength();
    return Number.isFinite(right) ? right : fallback;
  } catch { return fallback; }
}

/** Native SVG text metrics are restricted to horizontal labels after fonts settle.
 * They do not determine tree topology or canvas geometry. Keeping the native
 * advance preserves the existing mixed CJK/Latin line-break and endpoint spacing.
 */
export const svgTextLength = element => element.getComputedTextLength();
/**
 * 调用原生 `SVGTextContentElement.getSubStringLength` 测量子串渲染宽度。
 * @param {SVGTextContentElement} element SVG 文本元素
 * @param {number} start 起始字符索引
 * @param {number} length 字符长度
 * @returns {number} 子串几何长度
 */
export const svgSubstringLength = (element, start, length) => element.getSubStringLength(start, length);
