/**
 * Build the institutions needed for a persistent focus without changing the
 * user's expansion state. relationIds contains institution IDs reached through
 * evolution links, including the selected institution; it is not a set of links.
 */
export function buildDirectFocus({ orgs, links, selectedId, parentOf, parentsOf, visibleIds = [] }) {
  const orgById = new Map(orgs.map((org) => [org.id, org]));
  if (selectedId == null || !orgById.has(selectedId)) return null;

  // Row order may use one stable layout parent. Focus must use all attested
  // memberships, and only chain dated memberships while their periods overlap.
  const parentsById = new Map();
  for (const org of orgById.values()) {
    const edges = [];
    if (Array.isArray(org.intervals)) {
      for (const span of org.intervals) {
        const start = Number.isFinite(span.start) ? span.start : -Infinity;
        const end = Number.isFinite(span.end) ? span.end : Infinity;
        if (end <= start) continue;
        const unknown = Boolean(org.undated || span.attested || span.displayOnly)
          || !Number.isFinite(span.start) || !Number.isFinite(span.end)
          || ["undated", "unknown", "unresolved"].includes(span.timeBasis)
          || span.timeBasis?.status === "display_only"
          || ["one_sided", "undated", "unattested"].includes(span.timeBasis?.affiliation?.status);
        for (const parent of span.parents || []) {
          if (parent !== org.id && orgById.has(parent)) edges.push({ id: parent, start, end, unknown });
        }
      }
    } else {
      // Backward compatibility for callers without temporal membership data.
      // An explicitly empty intervals array is authoritative: never invent a
      // historical parent from a row-layout fallback.
      const values = parentsOf ? parentsOf(org) : [parentOf?.(org)];
      for (const value of values || []) {
        const id = typeof value === "object" ? value?.id : value;
        if (id !== org.id && orgById.has(id)) edges.push({ id, start: -Infinity, end: Infinity, unknown: false });
      }
    }
    // Unknown dates may be rendered in one display-only span with parents: [].
    // Keep its actual source-attested direct affiliations as context, never the
    // displayParents field used to position the row.
    const records = [...(org.affiliationRecords || []), ...(org.intervals || []).flatMap((span) => span.affiliationRecords || [])];
    for (const record of records) {
      if (record.child !== org.id || record.parent === org.id || !orgById.has(record.parent)) continue;
      if (!edges.some((edge) => edge.id === record.parent)) {
        edges.push({ id: record.parent, start: -Infinity, end: Infinity, unknown: true });
      }
    }
    parentsById.set(org.id, edges);
  }

  // A separate traversal per seed keeps disjoint historical paths separate.
  // Remember covered windows, not only visited IDs: a second path may reach the
  // same parent in another century and legitimately expose a different ancestor.
  const ancestorCache = new Map();
  const ancestorsOf = (seed) => {
    if (ancestorCache.has(seed)) return ancestorCache.get(seed);
    const result = new Set();
    const visited = new Map([[seed, [[-Infinity, Infinity]]]]);
    const pending = [{ id: seed, start: -Infinity, end: Infinity }];
    while (pending.length) {
      const current = pending.pop();
      for (const edge of parentsById.get(current.id) || []) {
        if (edge.id === seed) continue;
        // An undated direct relationship is useful context, but its display
        // extent cannot establish a concurrent multi-level hierarchy.
        if (edge.unknown) {
          if (current.id === seed) result.add(edge.id);
          continue;
        }
        const start = Math.max(current.start, edge.start);
        const end = Math.min(current.end, edge.end);
        if (end <= start) continue;
        result.add(edge.id);
        const covered = visited.get(edge.id) || [];
        if (covered.some(([a, b]) => a <= start && b >= end)) continue;
        visited.set(edge.id, [...covered.filter(([a, b]) => !(start <= a && end >= b)), [start, end]]);
        pending.push({ id: edge.id, start, end });
      }
    }
    ancestorCache.set(seed, result);
    return result;
  };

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
  const relationIds = new Set([selectedId]);
  let frontier = [selectedId];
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
  const ids = new Set(relationIds);
  // Expansion is honored beneath the selected institution and its evolution
  // neighbors. Context-only ancestors do not pull their other branches back in.
  for (const id of visibleIds) {
    if (!orgById.has(id)) continue;
    if ([...ancestorsOf(id)].some((parent) => relationIds.has(parent))) ids.add(id);
  }

  // Core objects and their visible descendants can expand. Ancestors added only
  // for positioning are context, not exploration seeds.
  const expandableIds = new Set(ids);
  // Every retained institution needs its own parent chain, including endpoints
  // that were hidden under a collapsed parent before selection.
  for (const id of [...ids]) {
    for (const parent of ancestorsOf(id)) ids.add(parent);
  }
  return { ids, relationIds, expandableIds };
}
