const SAME_MOMENT = 0.05;
/**
 * 演变链：自选中的机构顺时间向后（并入、分出、改名后的去向，及去向此后的各次变化）、
 * 逆时间向前（由哪些机构分合而来，及它们此前的变化）一直追到底，不限步数。
 * 一次分合的其他参与者（合并的其他来源、分出的其他去向）一并算作这次事件的一部分，但不再从它们继续追。
 * 返回链上的机构编号与链上的连线（原 link 对象）。
 */
export function traceLineage(links, seeds) {
  const ids = new Set(seeds);
  const onChain = new Set();
  const usable = links.filter((link) => link.source !== link.target && Number.isFinite(link.moment));
  for (const forward of [true, false]) {
    const arrived = new Map(seeds.map((id) => [id, forward ? -Infinity : Infinity]));
    const queue = [...seeds];
    while (queue.length) {
      const id = queue.shift();
      const at = arrived.get(id);
      for (const link of usable) {
        if ((forward ? link.source : link.target) !== id) continue;
        if (forward ? link.moment < at - SAME_MOMENT : link.moment > at + SAME_MOMENT) continue;
        const next = forward ? link.target : link.source;
        onChain.add(link);
        ids.add(next);
        for (const peer of usable) {
          if (Math.abs(peer.moment - link.moment) >= SAME_MOMENT) continue;
          if (forward ? peer.target === link.target : peer.source === link.source) {
            onChain.add(peer);
            ids.add(forward ? peer.source : peer.target);
          }
        }
        const previous = arrived.get(next);
        if (previous === undefined || (forward ? link.moment < previous : link.moment > previous)) {
          arrived.set(next, link.moment);
          queue.push(next);
        }
      }
    }
  }
  return { ids, links: onChain };
}

/**
 * Build the institutions needed for a persistent focus without changing the
 * user's expansion state. relationIds contains institution IDs reached through
 * evolution links, including the selected institutions; it is not a set of links.
 */
export function buildDirectFocus({ orgs, links, selectedId, selectedIds, parentOf, visibleIds = [] }) {
  const orgById = new Map(orgs.map((org) => [org.id, org]));
  // An explicit empty collection clears focus; selectedId is only a legacy
  // single-selection fallback. Multi-source BFS retains the same three-hop cap.
  const candidates = selectedIds == null ? [selectedId]
    : Array.isArray(selectedIds) || selectedIds instanceof Set ? [...selectedIds] : [];
  const seeds = [...new Set(candidates.filter(id => orgById.has(id)))];
  if (!seeds.length) return null;

  // Only parents present in this dataset can be used for layout or traversal.
  const parentById = new Map();
  for (const org of orgById.values()) {
    const parent = parentOf(org);
    if (parent && orgById.has(parent.id)) parentById.set(org.id, parent.id);
  }

  // Keep evolution traversal separate from hierarchy membership: a visible
  // descendant must still advance the BFS when reached through an evolution link.
  const adjacency = new Map();
  for (const { source, target } of links) {
    if (!orgById.has(source) || !orgById.has(target)) continue;
    if (!adjacency.has(source)) adjacency.set(source, new Set());
    if (!adjacency.has(target)) adjacency.set(target, new Set());
    adjacency.get(source).add(target);
    adjacency.get(target).add(source);
  }
  const relationIds = new Set(seeds);
  let frontier = [...seeds];
  for (let depth = 0; depth < 3 && frontier.length; depth += 1) {
    const next = [];
    for (const id of frontier) {
      for (const neighbor of adjacency.get(id) || []) {
        if (relationIds.has(neighbor)) continue;
        relationIds.add(neighbor);
        next.push(neighbor);
      }
    }
    frontier = next;
  }
  // 演变链上的机构（合并、分出后的去向及其此后的变化）不受三步的限制，一并纳入焦点
  for (const id of traceLineage(links.filter((link) => orgById.has(link.source) && orgById.has(link.target)), seeds).ids) relationIds.add(id);
  const ids = new Set(relationIds);
  // Expansion is honored beneath the selected institution and its evolution
  // neighbors. Context-only ancestors do not pull their other branches back in.
  for (const id of visibleIds) {
    if (!orgById.has(id)) continue;
    const seen = new Set([id]);
    for (let parent = parentById.get(id); parent != null && !seen.has(parent); parent = parentById.get(parent)) {
      if (relationIds.has(parent)) {
        ids.add(id);
        break;
      }
      seen.add(parent);
    }
  }

  // Core objects and their visible descendants can expand. Ancestors added only
  // for positioning are context, not exploration seeds.
  const expandableIds = new Set(ids);
  // Every retained institution needs its own parent chain, including endpoints
  // that were hidden under a collapsed parent before selection.
  for (const id of [...ids]) {
    const seen = new Set([id]);
    for (let parent = parentById.get(id); parent != null && !seen.has(parent); parent = parentById.get(parent)) {
      ids.add(parent);
      seen.add(parent);
    }
  }
  return { ids, relationIds, expandableIds };
}
