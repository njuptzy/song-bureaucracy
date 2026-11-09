// Navigation-only state. Do not persist this session context to localStorage.
export function sanitizeSansiViewState(value) {
  const ids = values => [...new Set((Array.isArray(values) ? values : [])
    .filter(id => Number.isSafeInteger(id) && id > 0))].sort((a, b) => a - b);
  const collapsed = ids(value?.collapsed);
  const state = {
    expanded: ids(value?.expanded).filter(id => !collapsed.includes(id)),
    collapsed,
    showUndated: value?.showUndated === true,
    expandAll: value?.expandAll === true,
  };
  // Missing focus fields mean a legacy expansion-only snapshot. An explicit
  // empty collection is a real unfocused state, not an instruction to select root.
  if (Object.prototype.hasOwnProperty.call(value || {}, 'focusIds')) {
    state.focusIds = [...new Set((Array.isArray(value.focusIds) ? value.focusIds : [])
      .filter(id => Number.isSafeInteger(id) && id > 0))];
    state.focusedId = Object.prototype.hasOwnProperty.call(value, 'focusedId')
      ? (state.focusIds.includes(value.focusedId) ? value.focusedId : null)
      : state.focusIds.at(-1) ?? null;
  }
  return state;
}
