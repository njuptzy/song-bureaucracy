/** Serializable expansion snapshots exclude transient pan offsets and DOM state. */
export function createHierarchyExpansionSession({expansion, expandedDetailId, inlineDetailOfficialId,
  selectedId, persistedHierarchyExpansion, composition, pan}) {
  function captureHierarchyExpansion() {
    return {
      expandedHierarchyPath: [...expansion.expandedHierarchyPath],
      collapsedHierarchyIds: [...expansion.collapsedHierarchyIds],
      expandedInstitutionGroupIds: [...expansion.expandedInstitutionGroupIds],
      lastExpandedHierarchyId: expansion.lastExpandedHierarchyId,
      lastExpandedInstitutionGroupId: expansion.lastExpandedInstitutionGroupId,
      expandedDetailId: expandedDetailId.value,
      inlineDetailOfficialId: inlineDetailOfficialId.value,
    };
  }

  function syncPersistedHierarchyExpansion() {
    const next = captureHierarchyExpansion();
    if (JSON.stringify(next) !== JSON.stringify(persistedHierarchyExpansion.value)) {
      persistedHierarchyExpansion.value = next;
    }
  }

  function applyHierarchyExpansion(saved) {
    expansion.expandedHierarchyPath = [...(saved.expandedHierarchyPath || [])];
    expansion.collapsedHierarchyIds.clear();
    (saved.collapsedHierarchyIds || []).forEach((id) => expansion.collapsedHierarchyIds.add(id));
    expansion.expandedInstitutionGroupIds = [...(saved.expandedInstitutionGroupIds || [])];
    expansion.lastExpandedHierarchyId = saved.lastExpandedHierarchyId ?? null;
    expansion.lastExpandedInstitutionGroupId = saved.lastExpandedInstitutionGroupId ?? null;
    expandedDetailId.value = saved.expandedDetailId ?? null;
    inlineDetailOfficialId.value = saved.inlineDetailOfficialId ?? null;
    composition.scrollOffset = 0;
    // 平移量不持久化（拖动过于频繁）；恢复后把视口对准上次操作的节点。
    pan.x = 0;
    pan.y = 0;
    pan.focusId = saved.expandedDetailId ?? saved.lastExpandedHierarchyId ?? selectedId.value ?? null;
    persistedHierarchyExpansion.value = captureHierarchyExpansion();
  }
  return {captureHierarchyExpansion, syncPersistedHierarchyExpansion, applyHierarchyExpansion};
}
