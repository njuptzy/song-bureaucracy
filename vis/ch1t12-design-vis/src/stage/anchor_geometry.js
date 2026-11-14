export function rectPolygon(rect, matrix) {
  return [[rect.x, rect.y], [rect.x + rect.width, rect.y],
    [rect.x + rect.width, rect.y + rect.height], [rect.x, rect.y + rect.height]]
    .map(([x, y]) => ({ x: matrix.a * x + matrix.c * y + matrix.e, y: matrix.b * x + matrix.d * y + matrix.f }));
}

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

export function polygonCss(points) {
  return points.length >= 3 ? `polygon(${points.map(point => `${point.x}px ${point.y}px`).join(',')})` : 'inset(100%)';
}
