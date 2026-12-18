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

/** 初绘、悬停与复位共用相同的箭头、标签和命中区（支持跨交界缝时的水平短脚精确贴边）。 */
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
  const dotXs = vb.dots.map((d) => (Number.isFinite(d.x) ? d.x : vb.px));
  const arrowXs = vb.arrows.map((a) => (Number.isFinite(a.x) ? a.x : vb.px));
  const parts = [`M${vb.px},${minY} V${maxY}`];
  dots.forEach((y, i) => {
    const dx = dotXs[i];
    if (Math.abs(dx - vb.px) > 0.5) parts.push(`M${dx},${y} H${vb.px}`);
  });
  arrows.forEach((y, i) => {
    const ax = arrowXs[i];
    if (Math.abs(ax - vb.px) > 0.5) parts.push(`M${vb.px},${y} H${ax}`);
  });
  const shaftPath = parts.join(" ");
  return {
    hit: { y: minY - 3, height: Math.max(8, maxY - minY + 6) },
    shaft: { y1: minY, y2: maxY },
    shaftPath,
    dots,
    dotXs,
    paths: arrows.map((y, i) => {
      const ax = arrowXs[i];
      if (Math.abs(ax - vb.px) > 0.5) {
        const dirX = Math.sign(ax - vb.px) || 1;
        const baseX = ax - dirX * 5.4;
        return `M${baseX},${y - 3} L${ax},${y} L${baseX},${y + 3} Z`;
      }
      const base = y - (vb.arrows[i].dir || 1) * 5.4;
      return `M${vb.px - 3},${base} L${vb.px},${y} L${vb.px + 3},${base} Z`;
    }),
    tagY: vb.labelY + labelShift + 3.5,
  };
}
