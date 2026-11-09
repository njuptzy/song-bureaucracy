// Explicit collapse takes precedence over expansion caused by selection.
export function isDirectExpanded(state, id) {
  if (state.collapsed.has(id)) return false;
  return state.expanded.has(id) || state.autoExpanded.has(id);
}

export function toggleDirectExpansion(state, id) {
  if (isDirectExpanded(state, id)) {
    state.expanded.delete(id);
    state.collapsed.add(id);
  } else {
    revealDirectExpansion(state, id);
  }
}

// Explicit navigation must reveal its target even after an earlier collapse.
export function revealDirectExpansion(state, id) {
  state.collapsed.delete(id);
  state.expanded.add(id);
}
