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
