/**
 * 机构沿革色带存续不确定区间（`possible` / `bounded`）局部虚线轮廓裁剪绘制工具：与层级图保持一致的确定性视觉语汇。
 */
const SVG = 'http://www.w3.org/2000/svg';

// Fit each straight edge separately, with a painted half-dash on both sides
// of every vertex. Adjacent painted ends merge without adding extra shapes.
/**
 * 根据矩形或路径各边长度生成不在转角处断裂的对称虚线 `stroke-dasharray` 序列。
 * @param {number[]} lengths 轮廓各边像素长度列表
 * @returns {number[]} 虚实交替长度数组
 */
export function cornerDashArray(lengths) {
  const runs = [];
  for (const length of lengths) {
    if (!(length > 0)) continue;
    if (length < 7) {
      if (runs.length) runs[runs.length - 1] += length;
      else runs.push(length);
      continue;
    }
    const count = Math.max(1, Math.round(length / 7));
    const dash = (length - count * 3) / count;
    if (runs.length) runs[runs.length - 1] += dash / 2;
    else runs.push(dash / 2);
    for (let i = 0; i < count; i++) runs.push(3, i === count - 1 ? dash / 2 : dash);
  }
  return runs.length ? [...runs, 0].join(' ') : '4 3';
}

/**
 * 提取直角 `<rect>` 或正交 `<path>` 轮廓的逐段边长序列。
 * @param {SVGElement} shape 目标几何图形元素
 * @returns {number[]} 边长数组
 */
export function contourEdgeLengths(shape) {
  if (shape.tagName === 'rect') {
    if (Number(shape.getAttribute('rx')) || Number(shape.getAttribute('ry'))) return [];
    const w = Number(shape.getAttribute('width')), h = Number(shape.getAttribute('height'));
    return w > 0 && h > 0 ? [w, h, w, h] : [];
  }
  const d = shape.getAttribute('d') || '';
  // Curved/multiple-subpath outlines keep their original dash pattern.
  if (!/^\s*M[\s\S]*Z\s*$/.test(d) || /[a-df-zA-DF-Z]/.test(d.replace(/[MLHVZ]/g, ''))) return [];
  const tokens = d.match(/[MLHVZ]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/g) || [];
  let at = 0, current, first;
  const lengths = [];
  while (at < tokens.length) {
    const command = tokens[at++];
    if (command === 'Z') {
      if (!current || !first || at !== tokens.length) return [];
      lengths.push(Math.hypot(current[0] - first[0], current[1] - first[1]));
      break;
    }
    const n = command === 'M' || command === 'L' ? 2 : command === 'H' || command === 'V' ? 1 : 0;
    if (!n || (command === 'M' && first)) return [];
    const values = tokens.slice(at, at + n).map(Number); at += n;
    if (values.length !== n || !values.every(Number.isFinite)) return [];
    const next = n === 2 ? values : current && (command === 'H' ? [values[0], current[1]] : [current[0], values[0]]);
    if (!next) return [];
    if (current) lengths.push(Math.hypot(next[0] - current[0], next[1] - current[1]));
    else first = next;
    current = next;
  }
  return lengths;
}

/**
 * 为克隆出的不确定区间描边图形应用虚线类名与匹配透明度。
 * @param {SVGElement} shape 描边图形元素
 * @param {SVGElement} [source=shape] 原始填充色带元素
 */
function stylePossibleContour(shape, source = shape) {
  const opacity = Number(source.ownerDocument.defaultView?.getComputedStyle(source).fillOpacity
    || source.getAttribute('fill-opacity') || 1);
  shape.setAttribute('class', `${shape.getAttribute('class') || ''} possible-outline`.trim());
  shape.style.setProperty('stroke-dasharray', cornerDashArray(contourEdgeLengths(source)));
  shape.style.setProperty('stroke-dashoffset', '0');
  // Only the fill is faded; the contour must remain legible on the paper.
  shape.style.setProperty('fill-opacity', String(opacity * 89 / 255));
}

// Clip the original contour, rather than drawing a bounding-box substitute.
// End teeth extend past the nominal time coordinate and belong to the end state.
/**
 * 计算单个存续区间内属于 `possible` 状态的子时间段在像素空间中的水平裁剪范围列表。
 * @param {Array<{ start: number, end: number, state: string }>} existence 存在确定性分段数组
 * @param {{ start: number, end: number }|null} interval 当前绘制的色带区间
 * @param {{ x: number, width: number }} box 色带像素包围盒
 * @param {(year: number) => number} x 时间比例尺
 * @returns {Array<{ x: number, width: number }>} 需改画虚线外框的水平像素区间列表
 */
export function possibleOutlineRanges(existence, interval, box, x) {
  const left = box.x - 2, right = box.x + box.width + 2;
  const spans = existence.filter(part => part.state === 'possible')
    .filter(part => !interval || (part.start < interval.end && part.end > interval.start))
    .map(part => [
      interval && part.start <= interval.start ? left : Math.max(left, x(part.start)),
      interval && part.end >= interval.end ? right : Math.min(right, x(part.end)),
    ]).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
  const dashed = [];
  for (const span of spans) {
    const last = dashed.at(-1);
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
    else dashed.push([...span]);
  }
  const solid = [];
  let cursor = left;
  for (const [a, b] of dashed) {
    if (a > cursor) solid.push([cursor, a]);
    cursor = b;
  }
  if (cursor < right) solid.push([cursor, right]);
  return { dashed, solid };
}

/**
 * 将色带在不确定存续时段内的实线外框裁剪替换为转角规整的虚线轮廓。
 * @param {SVGElement} surface 色带图形或容器元素
 * @param {Array<object>} existence 存在确定性分段列表
 * @param {object|null} interval 当前存续区间
 * @param {(year: number) => number} x 时间比例尺
 * @param {any} defs D3 `<defs>` 选择集
 * @param {string} prefix 唯一 `clipPath` ID 前缀
 */
export function applyPossibleOutline(surface, existence, interval, x, defs, prefix) {
  if (!existence?.some(part => part.state === 'possible')) return;
  const shapes = ['rect', 'path'].includes(surface.tagName)
    ? [surface] : [...surface.children].filter(node => ['rect', 'path'].includes(node.tagName));
  for (const [index, shape] of shapes.entries()) {
    let box;
    try { box = shape.getBBox(); } catch { continue; }
    if (!box || !box.width || !box.height) continue;
    const { dashed, solid } = possibleOutlineRanges(existence, interval, box, x);
    if (!dashed.length) continue;
    if (!solid.length) {
      stylePossibleContour(shape);
      continue;
    }
    const clone = shape.cloneNode(false);
    clone.removeAttribute('id');
    clone.__data__ = shape.__data__;
    stylePossibleContour(clone, shape);
    const originalClip = shape.getAttribute('clip-path');
    for (const [kind, node, ranges] of [['solid', shape, solid], ['dashed', clone, dashed]]) {
      const id = `${prefix}-${index}-${kind}`;
      const clip = shape.ownerDocument.createElementNS(SVG, 'clipPath');
      clip.setAttribute('id', id);
      clip.setAttribute('clipPathUnits', 'userSpaceOnUse');
      for (const [a, b] of ranges) {
        const rect = shape.ownerDocument.createElementNS(SVG, 'rect');
        for (const [key, value] of Object.entries({ x: a, y: box.y - 2, width: b - a, height: box.height + 4 })) rect.setAttribute(key, value);
        // clipPath accepts graphics primitives directly, not a containing <g>.
        // A group here leaves the clip empty in browsers and hides both fills.
        if (originalClip) rect.setAttribute('clip-path', originalClip);
        clip.appendChild(rect);
      }
      defs.appendChild(clip);
      node.setAttribute('clip-path', `url(#${id})`);
    }
    // Disjoint clips preserve the existing fill, mask, selection and geometry.
    // Cloning only the primitive leaves text and event annotations untouched.
    shape.parentNode.insertBefore(clone, shape.nextSibling);
  }
}
