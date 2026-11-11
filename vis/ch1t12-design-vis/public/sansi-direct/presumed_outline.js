const SVG = 'http://www.w3.org/2000/svg';

// Clip the original contour, rather than drawing a bounding-box substitute.
// End teeth extend past the nominal time coordinate and belong to the end state.
export function presumedOutlineRanges(existence, interval, box, x) {
  const left = box.x - 2, right = box.x + box.width + 2;
  const spans = existence.filter(part => part.state === 'presumed')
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

export function applyPresumedOutline(surface, existence, interval, x, defs, prefix) {
  if (!existence?.some(part => part.state === 'presumed')) return;
  const shapes = ['rect', 'path'].includes(surface.tagName)
    ? [surface] : [...surface.children].filter(node => ['rect', 'path'].includes(node.tagName));
  for (const [index, shape] of shapes.entries()) {
    const box = shape.getBBox();
    if (!box.width || !box.height) continue;
    const { dashed, solid } = presumedOutlineRanges(existence, interval, box, x);
    if (!dashed.length) continue;
    if (!solid.length) {
      shape.style.setProperty('stroke-dasharray', '4 3');
      continue;
    }
    const clone = shape.cloneNode(false);
    clone.removeAttribute('id');
    clone.__data__ = shape.__data__;
    clone.style.setProperty('stroke-dasharray', '4 3');
    const originalClip = shape.getAttribute('clip-path');
    for (const [kind, node, ranges] of [['solid', shape, solid], ['dashed', clone, dashed]]) {
      const id = `${prefix}-${index}-${kind}`;
      const clip = shape.ownerDocument.createElementNS(SVG, 'clipPath');
      clip.setAttribute('id', id);
      clip.setAttribute('clipPathUnits', 'userSpaceOnUse');
      const group = shape.ownerDocument.createElementNS(SVG, 'g');
      if (originalClip) group.setAttribute('clip-path', originalClip);
      for (const [a, b] of ranges) {
        const rect = shape.ownerDocument.createElementNS(SVG, 'rect');
        for (const [key, value] of Object.entries({ x: a, y: box.y - 2, width: b - a, height: box.height + 4 })) rect.setAttribute(key, value);
        group.appendChild(rect);
      }
      clip.appendChild(group);
      defs.appendChild(clip);
      node.setAttribute('clip-path', `url(#${id})`);
    }
    // Disjoint clips preserve the existing fill, mask, selection and geometry.
    // Cloning only the primitive leaves text and event annotations untouched.
    shape.parentNode.insertBefore(clone, shape.nextSibling);
  }
}
