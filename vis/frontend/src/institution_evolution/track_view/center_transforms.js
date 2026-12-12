// #5 / #8: align the single endpoint with the full opposite cross section.
// Leave shared tracks, nested tracks and non-terminal flows to the lane solver.
export function wholeTransforms(tm) {
  const groups = new Map();
  for (const tr of tm.transitions) {
    const split = tr.shape === "split_whole";
    if ((!split && tr.shape !== "merge_synth") || tr.eventId == null) continue;
    const single = split ? tr.source : tr.target;
    const key = JSON.stringify([tr.moment, tr.eventId, tr.shape, single]);
    if (!groups.has(key)) groups.set(key, {single, split, moment:tr.moment, branches:new Set(), edges:new Set()});
    const group = groups.get(key);
    group.branches.add(split ? tr.target : tr.source);
    group.edges.add(tr);
  }
  return [...groups.values()].filter(g => g.branches.size > 1 && !g.branches.has(g.single));
}

export function centerTransforms({tm, topSlotY, sampleTimes, posAt, segAt, memo, topY, gap}) {
  const lines = [...tm.lineages.values()];
  for (const {single, split, moment, branches, edges} of wholeTransforms(tm)) {
    const lin = tm.lineages.get(single);
    if (!lin || !topSlotY.has(single)) continue;
    if (lin.segments.some(s => s.container != null || s.stub)
      || lines.some(l => l.segments.some(s => s.container === single))) continue;
    if (tm.transitions.some(t => !edges.has(t) && (t.source === single || t.target === single))) continue;
    const after = sampleTimes.findIndex(t => t > moment);
    if (after < 1) continue;
    const here = sampleTimes[split ? after-1 : after];
    const there = sampleTimes[split ? after : after-1];
    if (!segAt(lin, here) || segAt(lin, there)) continue;
    const peers = [...branches].map(id => tm.lineages.get(id));
    if (peers.some(l => !l || segAt(l,here) || !segAt(l,there) || segAt(l,there).container != null)) continue;
    const spans = peers.map(l => posAt(l, there));
    const top = Math.min(...spans.map(p => p.y));
    const bottom = Math.max(...spans.map(p => p.y + p.h));
    const origin = posAt(lin, here);
    const dy = (top + bottom - origin.h)/2 - origin.y;
    if (Math.abs(dy) < 1e-6) continue;
    // Check the entire swept space in every affected slice. A clear destination
    // alone is insufficient: the move must not reverse the existing lane order.
    const collision = sampleTimes.some(t => {
      if (!segAt(lin,t)) return false;
      const {y,h} = posAt(lin,t);
      const start = Math.min(y, y+dy), end = Math.max(y, y+dy)+h;
      return start < topY || lines.some(other => {
        if (other === lin) return false;
        const seg = segAt(other,t);
        if (!seg || seg.container != null) return false;
        const p = posAt(other,t);
        return start < p.y+p.h+gap && end+gap > p.y;
      });
    });
    if (!collision) {
      topSlotY.set(single, topSlotY.get(single) + dy);
      memo.clear();
    }
  }
}
