// Persistent focus membership is separate from the institution whose details
// are currently shown. Preserve order so removing the active member has a stable
// fallback and selected-chip order does not jump between interactions.
export function updateFocusSelection(state, id, { toggle = false, preserve = false } = {}) {
  const valid = value => Number.isSafeInteger(value) && value > 0;
  const input = Array.isArray(state?.ids) || state?.ids instanceof Set ? [...state.ids] : [];
  const ids = [...new Set(input.filter(valid))];
  const activeId = ids.includes(state?.activeId) ? state.activeId : ids.at(-1) ?? null;
  if (id == null) return { ids: [], activeId: null };
  if (!valid(id)) return { ids, activeId };
  if (toggle) {
    if (!ids.includes(id)) return { ids: [...ids, id], activeId: id };
    const remaining = ids.filter(value => value !== id);
    return { ids: remaining, activeId: activeId === id ? remaining.at(-1) ?? null : activeId };
  }
  if (preserve) return { ids: ids.includes(id) ? ids : [...ids, id], activeId: id };
  return { ids: [id], activeId: id };
}
