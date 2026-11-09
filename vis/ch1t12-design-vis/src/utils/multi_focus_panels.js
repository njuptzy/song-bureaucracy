// null means legacy/single-detail mode; [] is an explicit cleared focus set.
export function focusIdsFromCanvas(state) {
  if (!state?.sansiView || (state.viewMode && state.viewMode !== 'hierarchy')
    || !Array.isArray(state.sansiViewState?.focusIds)) return null;
  return [...new Set(state.sansiViewState.focusIds.map(Number)
    .filter(id => Number.isSafeInteger(id) && id > 0))];
}
export function focusRelationScope(relation, ids) {
  const selected = new Set(ids.map(Number));
  const source = relation.sourceId == null ? null : Number(relation.sourceId);
  const target = relation.targetId == null ? null : Number(relation.targetId);
  if (source == null || target == null) return 'unknown';
  if (selected.has(source) && selected.has(target)) return 'internal';
  return 'external';
}
// One stored relationship may occur in each selected endpoint's detail response.
// Show it once, preserving direction and evidence instead of merging by names.
export function uniqueFocusRelationGroups(groups, ids) {
  const seen = new Set();
  return groups.map(group => {
    let duplicateCount = 0;
    const rows = group.rows.filter(row => {
      const key = String(row.id);
      if (seen.has(key)) { duplicateCount++; return false; }
      seen.add(key); return true;
    }).map(row => ({ ...row, focusScope: focusRelationScope(row, ids) }));
    return { ...group, rows, duplicateCount };
  });
}
