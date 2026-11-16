import { diffFocusFacts } from '../../domain/intra_year_stages.js';

/**
 * 创建层级分步变化揭示功能的初始空状态容器。
 * @returns {{ base: object|null, visibleIds: Set<number>|null, ghostPlan: object|null }} 初始步进状态
 */
export function createStepRevealState() { return {base: null, visibleIds: null, ghostPlan: null}; }

/** Owns temporary change-reveal state; UI refs remain in the canvas store. */
export function createStepController({refs, expansion, composition, getSnapshot, getObservedId,
  factsAt, currentChangeInfo, captureExpansion, clearMoveFocus, childrenFor,
  revealStepChanges, revealObservedGhost, stepRelationInstitutions, state = createStepRevealState()}) {
  function prepareStepReveal(prefix = "较上一步") {
    const entityId = getObservedId();
    const snapshot = getSnapshot();
    const previousFacts = snapshot && entityId != null ? factsAt(snapshot, entityId) : null;
    refs.navigation.value = null;
    return () => {
      const next = getSnapshot();
      const info = previousFacts && next ? {
        changes: diffFocusFacts(previousFacts, factsAt(next, entityId)),
        prefix,
        fromMoment: snapshot.moment,
        toMoment: next.moment,
      } : null;
      applyStepReveal(info);
    };
  }

  function applyStepReveal(info = currentChangeInfo()) {
    refs.ghostSelection.value = null;
    clearMoveFocus();
    if (!state.base) state.base = captureExpansion();
    // 每一步只展示变化及其连接路径，不能把用户原先展开的
    // 无变化分支或上一步的自动展开混入本步。原展开态仅留作退出步进时恢复。
    expansion.expandedHierarchyPath = [];
    expansion.expandedInstitutionGroupIds = [];
    composition.expandedId = null;
    composition.officialId = null;
    expansion.lastExpandedHierarchyId = null;
    expansion.lastExpandedInstitutionGroupId = null;
    // 空差异也保留，避免详情/编制标记回退到目标分段的旧变化。
    refs.reveal.value = info;
    refs.detailsOpen.value = false;
    if (info) revealStepChanges(info.changes);
    revealObservedGhost();
    const changes = info?.changes;
    state.visibleIds = new Set([
      getObservedId(), ...expansion.expandedHierarchyPath,
      ...(changes?.appeared || []), ...(changes?.disappeared || []),
      ...(changes?.childrenAdded || []), ...(changes?.childrenRemoved || []),
      ...(changes?.reparented || []).flatMap(({id, from, to}) => [id, ...from, ...to]),
      ...(changes?.disappearedFrom || []).flatMap(({id, from}) => [id, ...from]),
      ...(changes?.descendantChanges || []).flatMap(({id, from, to}) => [id, ...from, ...to]),
      ...(changes?.descendantStaffChanges || []).map(({org}) => org),
      ...(changes?.relationChanges || []).flatMap(({source, target}) => [source, target]),
      ...stepRelationInstitutions(changes),
    ]);
  }

  function settleStepReveal() {
    refs.ghostSelection.value = null;
    clearMoveFocus();
    state.base = null;
    state.visibleIds = null;
    refs.reveal.value = null;
  }

  function revealManualBranch(nodeData) {
    if (!state.visibleIds) return;
    // 自动只展开变化；用户明确展开的分支允许浏览完整成员，但不清除变化标记。
    const ids = nodeData.isVirtual ? nodeData.memberEntityIds || []
      : [...childrenFor(nodeData.id).map(edge => edge.child),
        ...(state.ghostPlan?.childGhosts?.get(nodeData.id) || []).map(ghost => ghost.id)];
    for (const id of ids) state.visibleIds.add(id);
    state.base = null;
  }
  return { state, prepareStepReveal, applyStepReveal, settleStepReveal, revealManualBranch };
}
