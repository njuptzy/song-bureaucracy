/**
 * 机构沿革图下属机构组展开/收起状态纯函数操作工具。
 */
// Explicit collapse takes precedence over expansion caused by selection.
/**
 * 判断指定机构或分组在当前手动收起、手动展开与默认自动展开集合下是否处于展开态。
 * @param {{ collapsed: Set<any>, expanded: Set<any>, autoExpanded: Set<any> }} state 展开状态集合
 * @param {number|string} id 机构或分组 ID
 * @returns {boolean} 是否展开
 */
export function isDirectExpanded(state, id) {
  if (state.collapsed.has(id)) return false;
  return state.expanded.has(id) || state.autoExpanded.has(id);
}

/**
 * 切换指定机构或分组的展开/收起状态。
 * @param {object} state 展开状态集合
 * @param {number|string} id 机构或分组 ID
 */
export function toggleDirectExpansion(state, id) {
  if (isDirectExpanded(state, id)) {
    state.expanded.delete(id);
    state.collapsed.add(id);
  } else {
    revealDirectExpansion(state, id);
  }
}

// Explicit navigation must reveal its target even after an earlier collapse.
/**
 * 强制展开指定机构或分组并移除其手动收起标记。
 * @param {object} state 展开状态集合
 * @param {number|string} id 机构或分组 ID
 */
export function revealDirectExpansion(state, id) {
  state.collapsed.delete(id);
  state.expanded.add(id);
}
