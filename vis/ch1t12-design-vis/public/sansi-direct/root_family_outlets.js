// Root ribbons encode the visible outer families, not every database edge.
// All ancestry checks use the same instant; future relationships cannot hide an outlet.
export function rootFamilyOutlets({ items, rootIds, moment, isAttested, bottomOf }) {
  const roots = new Set(rootIds);
  const byId = new Map(items.map(item => [item.org.id, item]));
  const spans = item => item.org.intervals.filter(span => span.start <= moment && moment < span.end);
  const parents = new Map(items.map(item => [item.org.id, new Set(spans(item)
    .flatMap(span => span.parents).filter(id => id !== item.org.id && byId.has(id) && spans(byId.get(id)).length))]));
  const ancestors = id => {
    const seen = new Set([id]), result = new Set(), queue = [...parents.get(id)];
    for (let i = 0; i < queue.length; i++) {
      const parent = queue[i];
      if (seen.has(parent)) continue;
      seen.add(parent); result.add(parent); queue.push(...parents.get(parent));
    }
    return result;
  };
  const ancestry = new Map(items.map(item => [item.org.id, ancestors(item.org.id)]));
  const candidates = [...byId.values()].filter(item => isAttested(item.org)
    && spans(item).some(span => span.parents.some(id => roots.has(id))));
  return candidates.filter(item => !candidates.some(parent => parent !== item
    && ancestry.get(item.org.id).has(parent.org.id)
    // Conflicting cycles must not erase all outlets.
    && !ancestry.get(parent.org.id).has(item.org.id)))
    .map(item => ({ org: item.org, y: item.y,
      h: Math.max(item.stripe, bottomOf(item, spans(item)) - item.y) }));
}

// Descendants must be connected by relationships active at the same instant.
export function familyDescendantsAt(items, rootId, moment) {
  const ids = new Set([rootId]);
  for (let changed = true; changed;) {
    changed = false;
    for (const item of items) {
      if (!ids.has(item.org.id) && item.org.intervals.some(span => span.start <= moment
        && moment < span.end && span.parents.some(id => ids.has(id)))) {
        ids.add(item.org.id); changed = true;
      }
    }
  }
  return ids;
}

// Preserve every event boundary so masks and frames can share temporal membership.
export function familyTemporalSections(items, rootId, interval) {
  if (!(interval.end > interval.start)) return [];
  const cuts = [...new Set([interval.start, interval.end, ...items.flatMap(item =>
    item.org.intervals.flatMap(span => [span.start, span.end]))])]
    .filter(moment => moment >= interval.start && moment <= interval.end)
    .sort((a, b) => a - b);
  return cuts.slice(0, -1).map((start, index) => ({
    start, end: cuts[index + 1], descendants: familyDescendantsAt(items, rootId, start),
  }));
}

// Union actual simultaneous descendants, never concatenate paths across periods.
export function familyDescendants(items, rootId, interval) {
  const ids = new Set([rootId]);
  for (const section of familyTemporalSections(items, rootId, interval)) {
    for (const id of section.descendants) ids.add(id);
  }
  return ids;
}
