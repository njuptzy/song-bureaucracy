/**
 * 机构沿革视图会话状态（展开/收起组、多聚焦机构 ID、时间视窗、无纪年抽屉开关）消毒规整工具。
 */
// Navigation-only state. Do not persist this session context to localStorage.
/**
 * 清洗并去重排序沿革子页面上报的视图交互状态对象。
 * @param {any} value 原始视图状态载荷
 * @returns {object} 结构合法的沿革视图状态
 */
export function sanitizeEvolutionViewState(value) {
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
