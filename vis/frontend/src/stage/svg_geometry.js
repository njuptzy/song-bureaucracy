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
