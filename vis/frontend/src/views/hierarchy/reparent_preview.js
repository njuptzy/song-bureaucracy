/**
 * 层级拖拽改隶实时布局预览模块：在不写库的前提下将提案父节点映射叠加至当前截面边列表。
 */
import { captureReparentLayout, animateReparentLayout } from '../../layout/hierarchy_reparent_motion.js';

/**
 * 按当前改隶提案临时替换目标上下级关系的父机构 ID，生成预览边数组。
 * @param {Array<object>} edges 原始层级边数组
 * @param {{ relationId: number, parentId: number }|null} proposal 改隶提案
 * @returns {Array<object>} 叠加预览后的层级边数组
 */
export function previewHierarchyEdges(edges, proposal) {
  return proposal ? edges.map(edge => Number(edge.id) === proposal.relationId
    ? {...edge, parent:proposal.parentId} : edge) : edges;
}
/** Preview state belongs to its own controller and never mutates source relations. */
export function createReparentPreview({proposalRef, expansion, reveal, pan, getSvg, getMode,
  getSnapshot, getEntity, reducedMotion, captureHierarchyExpansion, focusHierarchyContext,
  hierarchySubtreeIds, restoreExpansionKeepingPan, refreshTemplate, onDragState,
  captureLayout = captureReparentLayout, animateLayout = animateReparentLayout}) {
  const state = {base:null,cancelMotion:null};
  function applyReparentLayout(proposal, before = null) {
    const svg = getSvg();
    if (!svg || getMode() !== "hierarchy") return;
    state.cancelMotion?.();
    const previous = before || captureLayout(svg);
    if (!state.base) state.base = {
      expansion: captureHierarchyExpansion(),
      visible: reveal.visibleIds,
    };
    proposalRef.value = proposal;
    // 预览走正式树布局：为新增下级及其整棵子树分配槽位，空间不足则滚动。
    const expanded = captureHierarchyExpansion();
    focusHierarchyContext(getEntity(proposal.parentId), true, { expandSelf: true });
    expansion.expandedHierarchyPath = [...new Set([...expanded.expandedHierarchyPath, ...expansion.expandedHierarchyPath])];
    expansion.expandedInstitutionGroupIds = [...new Set([...expanded.expandedInstitutionGroupIds, ...expansion.expandedInstitutionGroupIds])];
    if (reveal.visibleIds) reveal.visibleIds = new Set([...reveal.visibleIds, proposal.childId, proposal.parentId,
      ...hierarchySubtreeIds(proposal.childId)]);
    pan.transitionOverride = { x: pan.x, y: pan.y };
    try { refreshTemplate(); } finally { pan.transitionOverride = null; }
    svg.querySelectorAll(`.dynamic-tree-node[data-entity-id="${proposal.childId}"]`).forEach(node => node.classList.add("hierarchy-drop-preview"));
    onDragState(true);
    state.cancelMotion = animateLayout(svg, previous, {
      childId: proposal.childId, reducedMotion: reducedMotion(),
      movingIds: [proposal.childId, ...hierarchySubtreeIds(proposal.childId)],
      onFinish: () => onDragState(false),
    });
  }

  function clearReparentLayout() {
    if (!proposalRef.value) return;
    state.cancelMotion?.(); state.cancelMotion = null;
    const proposal = proposalRef.value;
    const saved = state.base;
    proposalRef.value = null; state.base = null;
    const savedAsDraft = getSnapshot()?.hierarchyEdges.some(edge => Number(edge.id) === proposal.relationId && edge.parent === proposal.parentId);
    if (saved && !savedAsDraft) {
      restoreExpansionKeepingPan(saved.expansion);
      reveal.visibleIds = saved.visible;
    }
    refreshTemplate();
  }
  function cancelMotion() {state.cancelMotion?.();state.cancelMotion=null;}
  return {state, applyReparentLayout, clearReparentLayout, cancelMotion};
}
