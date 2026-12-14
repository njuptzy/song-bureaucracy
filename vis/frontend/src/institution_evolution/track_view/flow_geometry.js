/** 生成视觉实例唯一键：一级/原生条带为 String(linId)，二级抽屉子司为 d:<hostLinId>:<linId>。 */
export function gatherUnitKeyOf(linId, hostLinId, rootId) {
  if (linId == null) return null;
  if (hostLinId != null && hostLinId !== rootId) return `d:${hostLinId}:${linId}`;
  return String(linId);
}

/** 多对多改置共用一条腰束，tr 仅供文字摘要，members 才是有据边集。 */
export function ribbonEdges(rb) {
  return rb.kind === "reorg_bundle" ? rb.members ?? [] : rb.tr ? [rb.tr] : [];
}

export function ribbonUnits(rb) {
  const ids = new Set();
  for (const { source, target } of ribbonEdges(rb)) {
    if (source != null) ids.add(String(source));
    if (target != null) ids.add(String(target));
  }
  return [...ids];
}

/** 初绘、悬停与复位共用相同的箭头、标签和命中区。 */
export function verticalGeometry(vb, dotShifts = [], arrowShifts = []) {
  const dots = vb.dots.map((d, i) => d.y + (dotShifts[i] || 0));
  const arrows = vb.arrows.map((a, i) => a.y + (arrowShifts[i] || 0));
  const anchors = [...dots.filter((_, i) => vb.dots[i].lineageId != null), ...arrows];
  const minY = anchors.length ? Math.min(...anchors) : vb.minY;
  const maxY = anchors.length ? Math.max(...anchors) : vb.maxY;
  const mid = (minY + maxY) / 2;
  vb.dots.forEach((dot, i) => { if (dot.lineageId == null) dots[i] = mid; });
  const labelShift = arrows.length && vb.mode !== "co_split"
    ? (arrowShifts[0] || 0) : mid - (vb.minY + vb.maxY) / 2;
  return {
    hit: { y: minY - 3, height: Math.max(8, maxY - minY + 6) },
    shaft: { y1: minY, y2: maxY },
    dots,
    paths: arrows.map((y, i) => {
      const base = y - (vb.arrows[i].dir || 1) * 5.4;
      return `M${vb.px - 3},${base} L${vb.px},${y} L${vb.px + 3},${base} Z`;
    }),
    tagY: vb.labelY + labelShift + 3.5,
  };
}
