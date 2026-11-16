/**
 * 机构沿革图单选与 `Shift` 多机构联合聚焦选择状态更新纯函数。
 */
// Persistent focus membership is separate from the institution whose details
// are currently shown. Preserve order so removing the active member has a stable
// fallback and selected-chip order does not jump between interactions.
/**
 * 根据普通单选、`Shift` 增减切换或保留多选模式计算更新后的聚焦机构 ID 列表与主选中项。
 * @param {{ ids?: Iterable<number>, primary?: number|null }} state 当前选择状态
 * @param {number|null} id 本次点击的目标机构 ID
 * @param {{ toggle?: boolean, preserve?: boolean }} [options={}] 多选切换与保留已有选择标志
 * @returns {{ ids: number[], primary: number|null }} 新聚焦选择状态
 */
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
