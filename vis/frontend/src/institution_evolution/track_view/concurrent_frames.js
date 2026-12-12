// #13a 的第二个父框只在两条正式统属共同生效的水平段内延伸。
// 不改变容器投影或原有几何，也不能把兼管、缺载、第三条带包进交集。
function sharedIntervals(tm, geo, mark, x) {
  const parents = new Set(mark.rows.flatMap(row => row.sourceIds));
  const children = new Set(mark.rows.flatMap(row => row.targetIds));
  if (parents.size !== 2 || children.size !== 1 || mark.rows.some(row => row.op !== "Attach")) return [];
  const byMember = new Map([...tm.lineages.values()].flatMap(l => l.members.map(id => [id, l])));
  const child = byMember.get([...children][0]);
  const [a, b] = [...parents].map(id => byMember.get(id));
  if (!child || !a || !b || a === b || a === child || b === child) return [];

  const participants = new Set([child, a, b]);
  const runs = geo.runGeoms.filter(r => participants.has(r.band.lineage));
  const result = [];
  for (let i = 1; i < geo.breaks.length; i++) {
    const t0 = Math.max(mark.moment, geo.breaks[i - 1]), t1 = geo.breaks[i];
    if (t1 <= t0) continue;
    const mid = (t0 + t1) / 2;
    const s = geo.segAt(child, mid);
    if (s?.containers?.length !== 2 || !s.containers.includes(a.id) || !s.containers.includes(b.id)) break;
    const upper = s.container === a.id ? a : b;
    const lower = upper === a ? b : a;
    if (!geo.segAt(upper, mid) || !geo.segAt(lower, mid)) break;
    const u = geo.posAt(upper, mid), c = geo.posAt(child, mid), l = geo.posAt(lower, mid);
    const top = u.y + geo.contentH.get(upper.id), bottom = u.y + u.h;
    if (!(top < c.y && c.y + c.h < bottom && bottom <= l.y)) continue;
    if ([...tm.lineages.values()].some(other => {
      if (participants.has(other) || !geo.segAt(other, mid)) return false;
      const p = geo.posAt(other, mid);
      const ancestor = p.y <= u.y && p.y + p.h >= l.y + l.h;
      return !ancestor && p.y < l.y && p.y + p.h > top;
    })) continue;
    let left = x(t0), right = x(t1);
    for (const run of runs) {
      for (const joint of run.joints) {
        if (joint.xm <= left + 1e-6) left = Math.max(left, joint.wb);
        if (joint.xm >= right - 1e-6) right = Math.min(right, joint.wa);
      }
    }
    if (right - left < 8) continue;
    result.push({ left, right, top, bottom, childTop: c.y, childBottom: c.y + c.h, lowerTop: l.y });
  }
  return result;
}

export function drawConcurrentFrames(tm, geo, layers, { x, el, g, palette, extraDefs }) {
  const drawn = new Set();
  const hatch = "tv-shared-frame-hatch";
  for (const mark of geo.ruleMarks) {
    if (mark.rule.kind !== "dual_parent") continue;
    const intervals = sharedIntervals(tm, geo, mark, x);
    if (!intervals.length) continue;
    const nodes = [];
    for (const { left, right, top, bottom, childTop, childBottom, lowerTop } of intervals) {
      const rect = (y, end, fill) => {
        if (end > y) nodes.push(el("rect", { x: left, y, width: right - left, height: end - y,
          fill, "pointer-events": "none" }));
      };
      rect(top, childTop, `url(#${hatch})`);
      rect(childBottom, bottom, `url(#${hatch})`);
      rect(bottom, lowerTop, palette.frame);
      // 两条框边在子带两侧断开，保留该子带的填充、名称、职事和交互。
      const border = (d, stroke) => nodes.push(el("path", { d, stroke, fill: "none",
        "stroke-width": 1, "pointer-events": "none" }));
      border(`M${left},${top} V${childTop} M${left},${childBottom} V${bottom} H${right} V${childBottom} M${right},${childTop} V${top}`, palette.bandStroke);
      border(`M${left},${lowerTop} V${childBottom} M${left},${childTop} V${top} H${right} V${childTop} M${right},${childBottom} V${lowerTop}`, palette.frameStroke);
    }
    const idx = layers.callouts.findIndex(n => n.attrs["data-rule-key"] === mark.key);
    const old = layers.callouts[idx];
    const group = g({ ...old?.attrs, class: "tv-rule tv-rule-dual_parent tv-shared-frame",
      mask: "url(#tv-right-fade)",
      "data-subtype": 13, "data-rule-key": mark.key, "data-event-id": mark.eventId,
      "data-variant": "multi_parent", "data-operation-keys": JSON.stringify([mark.key]) }, nodes, old?.meta);
    if (old) layers.callouts[idx] = group;
    else layers.callouts.push(group);
    drawn.add(mark.key);
  }
  if (drawn.size) extraDefs.push(`<pattern id="${hatch}" patternUnits="userSpaceOnUse" width="12" height="12" patternTransform="rotate(45)"><rect width="12" height="12" fill="${palette.frameL0}"/><rect width="6" height="12" fill="${palette.band}"/></pattern>`);
  return drawn;
}
