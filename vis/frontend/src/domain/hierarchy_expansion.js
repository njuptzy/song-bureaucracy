/**
 * 合并现有展开节点集合与新点击分支路径（非空间感知模式下直接替换为新路径）。
 * @param {Array<number|string>} currentIds 当前已展开 ID 列表
 * @param {Array<number|string>} nextPath 新目标路径 ID 列表
 * @param {boolean} spaceAware 是否开启空间感知多分支并存
 * @returns {Array<number|string>} 合并后的展开 ID 列表
 */
/**
 * 机构层级树与制度分组展开/收起路径纯函数状态机：支持空间感知多分支并存模式与单主干聚焦模式。
 */
export function mergeExpansionPaths(currentIds, nextPath, spaceAware) {
  if (!spaceAware) return [...nextPath];
  return [...new Set([...currentIds, ...nextPath])];
}

/**
 * 收起某个父节点时一并移除其子树下所有已展开的后代节点 ID。
 * @param {Array<number|string>} currentIds 当前已展开 ID 列表
 * @param {Iterable<number|string>} subtreeIds 待收起子树节点 ID 集合
 * @returns {Array<number|string>} 清理后的展开 ID 列表
 */
export function removeExpandedSubtree(currentIds, subtreeIds) {
  const removed = new Set(subtreeIds);
  return currentIds.filter((id) => !removed.has(id));
}

/**
 * 将经视口宽度预算裁剪后的可见候选展开节点列表固化为新展开态。
 * @param {{ candidateIds: Iterable<number|string> }} params 裁剪后的候选 ID
 * @returns {Array<number|string>} 新展开 ID 数组
 */
export function expansionAfterLayout({
  candidateIds,
}) {
  return [...candidateIds];
}

/**
 * 解析单主干聚焦模式下的主锚点节点 ID。
 * @param {Array<number|string>} expandedIds 已展开 ID 列表
 * @param {boolean} spaceAware 是否开启空间感知模式
 * @returns {number|string|null} 锚点节点 ID 或 `null`
 */
export function expansionAnchorId(expandedIds, spaceAware) {
  return spaceAware ? null : expandedIds[0] ?? null;
}

/**
 * 切换顶层制度分组虚拟节点的展开或收起状态。
 * @param {string[]} currentIds 当前已展开制度组 ID 列表
 * @param {string} clickedId 被点击的制度组 ID
 * @param {boolean} spaceAware 是否允许多制度组同时展开
 * @returns {string[]} 更新后的制度组展开列表
 */
export function toggleInstitutionGroupIds(currentIds, clickedId, spaceAware) {
  if (currentIds.includes(clickedId)) {
    return currentIds.filter((id) => id !== clickedId);
  }
  return spaceAware ? [...currentIds, clickedId] : [clickedId];
}

/**
 * 固化布局宽度核查后保留展开的制度分组 ID 列表。
 * @param {{ candidateIds: Iterable<string> }} params 候选制度组 ID
 * @returns {string[]} 保留展开的制度组列表
 */
export function institutionGroupsAfterLayout({
  candidateIds,
}) {
  return [...candidateIds];
}

/**
 * 切换顶层制度组后决定是否保留已展开的下层机构路径。
 * @param {Array<number|string>} currentIds 当前已展开机构 ID 列表
 * @param {boolean} spaceAware 是否开启空间感知模式
 * @returns {Array<number|string>} 更新后的机构展开路径
 */
export function hierarchyPathAfterInstitutionGroupToggle(currentIds, spaceAware) {
  return spaceAware ? [...currentIds] : [];
}

/**
 * 将多组展开的制度组收敛为仅保留最近操作的那一组。
 * @param {string[]} expandedIds 当前展开的制度组 ID 列表
 * @param {string|null} lastExpandedId 最近一次展开的制度组 ID
 * @returns {string[]} 收敛后的单元素或空数组
 */
export function collapseInstitutionGroups(expandedIds, lastExpandedId) {
  const focusId = expandedIds.includes(lastExpandedId)
    ? lastExpandedId
    : expandedIds.at(-1);
  return focusId ? [focusId] : [];
}

/**
 * 判断层级机构节点角落的“展开内嵌编制卡”按钮是否应当显示。
 * @param {{ isVirtual?: boolean, isExpanded?: boolean, isSelected?: boolean, isDetailOpen?: boolean }} state 节点状态
 * @returns {boolean} 按钮是否可见
 */
export function compositionDetailButtonVisible({
  isVirtual,
  isExpanded,
  isSelected,
  isDetailOpen,
}) {
  return !isVirtual && !isDetailOpen && (isExpanded || isSelected);
}

/**
 * 判断层级机构节点进入独立编制视图的快捷入口按钮是否可见。
 * @param {{ isVirtual?: boolean, isSelected?: boolean }} state 节点状态
 * @returns {boolean} 按钮是否可见
 */
export function compositionViewButtonVisible({
  isVirtual,
  isSelected,
}) {
  return !isVirtual && isSelected;
}
