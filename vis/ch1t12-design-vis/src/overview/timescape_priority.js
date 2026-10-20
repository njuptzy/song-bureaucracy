// Compare display priorities within like objects before merging the two
// populations. An office's "head" role is not an institution's authority.
export function calibrateTimescapePriorities(objects, datedKeys) {
  for (const family of ['institution', 'staff']) {
    const members = objects.filter(o => (o.type === 'institution' ? 'institution' : 'staff') === family);
    const eligible = members.filter(o => datedKeys.has(o.key));
    const pairCounts = new Map();
    for (const o of eligible) pairCounts.set(o.entityId, (pairCounts.get(o.entityId) || 0) + 1);
    const masses = new Map();
    for (const o of eligible) {
      const mass = 1 / pairCounts.get(o.entityId);
      masses.set(o.priorityRaw, (masses.get(o.priorityRaw) || 0) + mass);
    }
    const scores = [...masses.keys()].sort((a, b) => a - b);
    const ranks = new Map();
    let cumulative = 0;
    for (const score of scores) {
      const mass = masses.get(score);
      ranks.set(score, cumulative + mass / 2);
      cumulative += mass;
    }
    const low = ranks.get(scores[0]), high = ranks.get(scores.at(-1));
    for (const o of members) {
      o.priorityFamily = family;
      const rank = ranks.get(o.priorityRaw);
      // No dated evidence or no ranking contrast: preserve neutrality.
      o.priority = !datedKeys.has(o.key) || rank == null || !(high > low)
        ? 0.5 : (rank - low) / (high - low);
    }
  }
}
