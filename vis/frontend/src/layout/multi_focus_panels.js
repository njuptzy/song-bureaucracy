/**
 * 机构沿革多选聚焦（Shift 多机构选中）在右侧制度与关系面板中的联合展示与跨机构共享关系去重工具。
 */
// null means legacy/single-detail mode; [] is an explicit cleared focus set.
/**
 * 从画布上报的沿革视图状态中提取有效正整数聚焦机构 ID 列表。
 * @param {object|null} state 画布状态对象
 * @returns {number[]|null} 去重聚焦机构 ID 数组或非沿革态下的 `null`
 */
export function focusIdsFromCanvas(state) {
  const isEvolution = state?.institutionEvolutionView ?? state?.sansiView;
  const viewState = state?.evolutionViewState ?? state?.sansiViewState;
  if (!isEvolution || (state?.viewMode && state.viewMode !== 'hierarchy')
    || !Array.isArray(viewState?.focusIds)) return null;
  return [...new Set(viewState.focusIds.map(Number)
    .filter(id => Number.isSafeInteger(id) && id > 0))];
}
/**
 * 判定单条关系在多聚焦机构集合中属于内部互连（`between`）还是与集合外机构关联（`external`）。
 * @param {{ sourceId?: number|null, targetId?: number|null }} relation 关系条目
 * @param {Array<number|string>} ids 当前聚焦机构 ID 列表
 * @returns {'between'|'external'|null} 聚焦关系作用域分类
 */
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
/**
 * 对多聚焦机构关系分组去重（避免两聚焦机构间的同一条关系在列表重复出现两次）并标注作用域。
 * @param {Array<object>} groups 原始关系分组列表
 * @param {Array<number|string>} ids 当前聚焦机构 ID 列表
 * @returns {Array<object>} 去重并补充统计后的关系分组列表
 */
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
