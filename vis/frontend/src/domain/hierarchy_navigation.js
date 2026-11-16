/**
 * 沿当前截面上下级边向上回溯目标机构的无环根路径（从顶层根到目标实体）。
 * @param {number} entityId 目标机构 ID
 * @param {Array<{ parent: number, child: number }>} hierarchyEdges 当前层级边数组
 * @param {Map<number, object>} entityMap 实体映射表
 * @returns {number[]} 从根到目标机构的有序实体 ID 数组
 */
/**
 * 机构层级祖先路径解析与分类切换选中回退工具。
 */
export function resolveHierarchyContext(entityId, hierarchyEdges, entityMap) {
  const path = [entityId];
  const visited = new Set(path);
  let currentId = entityId;
  while (true) {
    const parentEdge = hierarchyEdges
      .filter((edge) => edge.child === currentId && entityMap.has(edge.parent))
      .sort((a, b) => (a.id ?? Number.MAX_SAFE_INTEGER) - (b.id ?? Number.MAX_SAFE_INTEGER))[0];
    if (!parentEdge || visited.has(parentEdge.parent)) break;
    currentId = parentEdge.parent;
    visited.add(currentId);
    path.push(currentId);
  }
  path.reverse();
  return {
    root: entityMap.get(path[0]) || entityMap.get(entityId) || null,
    path,
  };
}

/**
 * 判断当前选中实体在活跃集合中是否可见，不可见时回退至分类默认实体。
 * @param {object|null} selected 当前选中实体
 * @param {Set<number>|null} activeEntityIds 当前活跃实体 ID 集合
 * @param {object|null} categoryFallback 分类兜底实体
 * @returns {object|null} 有效选中实体
 */
export function resolveVisibleSelection(selected, activeEntityIds, categoryFallback) {
  if (!selected) return null;
  if (selected && (!activeEntityIds || activeEntityIds.has(selected.id))) return selected;
  return categoryFallback || null;
}
