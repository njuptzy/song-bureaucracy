/**
 * 机构沿革图主显示父节点消歧解析器：当同一机构存在多父或跨期父节点时选定树状排布的唯一显示父级。
 */
// A stable owner for the display tree, not a replacement for historical edges.
// Every original interval/parents array remains available for evidence and links.
/**
 * 为一组沿革机构构建无环、确定性的主显示父节点查找函数。
 * @param {Array<object>} orgs 沿革机构对象数组
 * @returns {(org: object) => object|null} 机构主显示父节点解析函数
 */
export function createDisplayParentResolver(orgs) {
  const byId = new Map(orgs.map(org => [org.id, org]));
  const compareId = (a, b) => {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a).localeCompare(String(b), 'en', { numeric: true });
  };
  const ids = [...byId.keys()].sort(compareId);
  const intervals = new Map(ids.map(id => [id, (byId.get(id).intervals || []).filter(span =>
    Number.isFinite(span.start) && Number.isFinite(span.end) && span.end > span.start)]));
  const cuts = [...new Set([...intervals.values()].flatMap(spans =>
    spans.flatMap(span => [span.start, span.end])))].sort((a, b) => a - b);
  const scores = new Map(ids.map(id => [id, new Map()]));

  for (let index = 0; index + 1 < cuts.length; index++) {
    const moment = cuts[index], duration = cuts[index + 1] - moment;
    const active = new Map(ids.map(id => [id, intervals.get(id)
      .filter(span => span.start <= moment && moment < span.end)]).filter(([, spans]) => spans.length));
    const parents = new Map([...active].map(([id, spans]) => [id, new Set(spans
      .flatMap(span => span.parents || []).filter(parent => parent !== id && active.has(parent)))]));
    const ancestorCache = new Map();
    const ancestorsOf = id => {
      if (ancestorCache.has(id)) return ancestorCache.get(id);
      const ancestors = new Set(), seen = new Set([id]), queue = [...(parents.get(id) || [])];
      for (let cursor = 0; cursor < queue.length; cursor++) {
        const parent = queue[cursor];
        if (seen.has(parent)) continue;
        seen.add(parent); ancestors.add(parent);
        queue.push(...(parents.get(parent) || []));
      }
      ancestorCache.set(id, ancestors);
      return ancestors;
    };
    for (const [id, candidates] of parents) {
      for (const parent of candidates) {
        // Only a simultaneous, strictly deeper candidate supersedes an ancestor.
        // Mutually reachable candidates are a cycle, not evidence of depth.
        const superseded = [...candidates].some(other => other !== parent
          && ancestorsOf(other).has(parent) && !ancestorsOf(parent).has(other));
        const score = scores.get(id).get(parent) || { specific: 0, total: 0 };
        score.total += duration;
        if (!superseded) score.specific += duration;
        scores.get(id).set(parent, score);
      }
    }
  }
  const ranked = new Map(ids.map(id => [id, [...scores.get(id)].sort((a, b) =>
    b[1].specific - a[1].specific || b[1].total - a[1].total || compareId(a[0], b[0])).map(([parent]) => parent)]));
  const owners = new Map(ids.map(id => [id, ranked.get(id)[0] ?? null]));

  // Temporal slices can be acyclic while the all-period owner choices form a
  // cycle. Break only that display cycle, deterministically; retain all evidence.
  const findCycle = () => {
    const done = new Set();
    for (const start of ids) {
      const positions = new Map(), path = [];
      for (let id = start; id != null && !done.has(id); id = owners.get(id)) {
        if (positions.has(id)) return path.slice(positions.get(id));
        positions.set(id, path.length); path.push(id);
      }
      path.forEach(id => done.add(id));
    }
    return null;
  };
  for (let cycle = findCycle(); cycle; cycle = findCycle()) {
    const cycleIds = new Set(cycle);
    let repaired = false;
    for (const id of cycle.slice().sort(compareId)) {
      const alternative = ranked.get(id).find(candidate => {
        const seen = new Set();
        for (let ancestor = candidate; ancestor != null && !seen.has(ancestor); ancestor = owners.get(ancestor)) {
          if (cycleIds.has(ancestor)) return false;
          seen.add(ancestor);
        }
        return true;
      });
      if (alternative != null) { owners.set(id, alternative); repaired = true; break; }
    }
    if (!repaired) owners.set(cycle.slice().sort(compareId)[0], null);
  }
  return org => byId.get(owners.get(org?.id)) || null;
}
