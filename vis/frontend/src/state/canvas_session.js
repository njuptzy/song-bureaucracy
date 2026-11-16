import { computed, watch } from 'vue';
import { sanitizeEvolutionViewState } from './evolution_view_state.js';

/** Serializes/restores navigation intent and coordinates history notifications across views. */
export function createCanvasSession({selection, hierarchy, evolution, composition, institutionEvolution,
  viewModes, yearMin, yearMax, getFixedViewMode, initialHierarchyJump,
  renderTemplate, flushTimelineRefresh, onStateChange, onDetailEntityChange}) {
  const {viewMode, viewModeLocked, selectedRange, pendingRange, timelineSelectionActive,
    selectedId, intraYearAnchorId, intraYearMoment, observationCleared, selectedCategory} = selection;
  const {rowCollapseEnabled, showVirtualNodes, persistedHierarchyExpansion, hierarchyExpansion,
    expandedDetailId, inlineDetailOfficialId, applyHierarchyExpansion, hierarchyReturnNotice,
    hierarchySelectedLink, stripSelectedRelation, jumpHighlightId, jumpHighlightOfficialId} = hierarchy;
  const {evolutionEntryNotice, changeTrackEntityId, changeTrackGroup, focusedTransition} = evolution;
  const {compositionFocusId} = composition;
  const {institutionEvolutionOn, evolutionCaseKey, evolutionCase, evolutionEntity, evolutionViewStates, evolutionFrameKey,
    cancelEvolutionSelectionTimer, evolutionDescriptorFor, syncEvolutionRoute, postEvolutionSelection, postEvolutionViewState} = institutionEvolution;
  const persistedCanvasState = computed(() => ({
    viewMode: viewMode.value,
    institutionEvolutionView: institutionEvolutionOn.value,
    institutionEvolutionCase: evolutionCaseKey.value,
    institutionEvolutionEntityId: evolutionCase.value.rootId,
    evolutionViewState: evolutionViewStates.value[evolutionCase.value.rootId] || sanitizeEvolutionViewState(null),
    selectedRange: [...selectedRange.value],
    timelineSelectionActive: timelineSelectionActive.value,
    selectedId: selectedId.value,
    observedId: intraYearAnchorId.value,
    intraYearMoment: intraYearMoment.value,
    observationCleared: observationCleared.value,
    compositionFocusId: compositionFocusId.value,
    selectedCategory: selectedCategory.value,
    rowCollapseEnabled: rowCollapseEnabled.value,
    showVirtualNodes: showVirtualNodes.value,
    hierarchyExpansion: persistedHierarchyExpansion.value,
  }));

  function restoreCanvasState(state) {
    if (!state || typeof state !== "object") return;
    cancelEvolutionSelectionTimer();
    const previousFrameKey = evolutionFrameKey.value;
    const nextViewMode = viewModeLocked.value
      ? getFixedViewMode()
      : viewModes.includes(state.viewMode)
        ? state.viewMode
        : viewMode.value;
    const savedActive = (state.institutionEvolutionView ?? state.sansiView) === true;
    const savedEntityId = state.institutionEvolutionEntityId ?? state.sansiEntityId;
    const savedViewState = state.evolutionViewState ?? state.sansiViewState;
    const viewChanged = nextViewMode !== viewMode.value || savedActive !== institutionEvolutionOn.value;

    institutionEvolution.state.restoredSelection = savedActive
      ? { rootId: Number(savedEntityId), selectedId: state.selectedId ?? null } : null;
    viewMode.value = nextViewMode;
    institutionEvolutionOn.value = nextViewMode === "hierarchy" && savedActive;
    const restoredEvolutionEntity = evolutionDescriptorFor(savedEntityId);
    if (restoredEvolutionEntity) {
      evolutionEntity.value = restoredEvolutionEntity;
      evolutionCaseKey.value = restoredEvolutionEntity.key;
    }
    if (savedViewState) {
      evolutionViewStates.value[evolutionCase.value.rootId] = sanitizeEvolutionViewState(savedViewState);
    }

    const rawRange = Array.isArray(state.selectedRange) ? state.selectedRange : selectedRange.value;
    const rangeStart = Number.isFinite(Number(rawRange[0])) ? Number(rawRange[0]) : yearMin;
    const rangeEnd = Number.isFinite(Number(rawRange[1])) ? Number(rawRange[1]) : rangeStart;
    const normalizedRange = [
      Math.max(yearMin, Math.min(yearMax, Math.round(rangeStart))),
      Math.max(yearMin, Math.min(yearMax, Math.round(rangeEnd))),
    ].sort((a, b) => a - b);
    selectedRange.value = normalizedRange;
    pendingRange.value = [...normalizedRange];
    intraYearMoment.value = Number.isFinite(state.intraYearMoment)
      && normalizedRange[0] === normalizedRange[1]
      && Math.floor(state.intraYearMoment) === normalizedRange[0] ? state.intraYearMoment : null;
    timelineSelectionActive.value = state.timelineSelectionActive !== false;
    selectedId.value = state.selectedId ?? null;
    intraYearAnchorId.value = state.observedId ?? null;
    observationCleared.value = state.observationCleared === true;
    compositionFocusId.value = state.compositionFocusId ?? null;
    if (typeof state.selectedCategory === "string" && state.selectedCategory.trim()) {
      selectedCategory.value = state.selectedCategory.trim();
    }
    rowCollapseEnabled.value = state.rowCollapseEnabled !== false;
    showVirtualNodes.value = state.showVirtualNodes !== false;

    // 这些是当前点击产生的临时高亮，不属于上一个画布状态。
    hierarchyReturnNotice.value = null;
    changeTrackEntityId.value = null;
    changeTrackGroup.value = null;
    focusedTransition.value = null;
    if (state.hierarchyExpansion) {
      applyHierarchyExpansion(state.hierarchyExpansion);
    } else {
      expandedDetailId.value = null;
      inlineDetailOfficialId.value = null;
      hierarchyExpansion.collapsedHierarchyIds.clear();
      hierarchyExpansion.expandedHierarchyPath = [];
      hierarchyExpansion.lastExpandedHierarchyId = null;
    }

    evolutionEntryNotice.value = "";
    syncEvolutionRoute(institutionEvolutionOn.value && nextViewMode === "hierarchy");
    if (viewChanged) renderTemplate();
    else flushTimelineRefresh(true);
    if (institutionEvolutionOn.value && institutionEvolution.state.ready && previousFrameKey === evolutionFrameKey.value) {
      institutionEvolution.state.restoredSelection = null;
      postEvolutionSelection(true, true);
      postEvolutionViewState();
    }
  }

  const history = {replaceOnSync: Boolean(initialHierarchyJump)};
  watch(persistedCanvasState, (state) => {
    onStateChange(state, { replace: history.replaceOnSync || institutionEvolution.state.replaceInitialState || institutionEvolution.state.replaceDetailState });
    institutionEvolution.state.replaceInitialState = false;
    institutionEvolution.state.replaceDetailState = false;
  }, {
    immediate: true,
    deep: true,
  });

  watch(selectedId, (entityId) => {
    evolutionEntryNotice.value = "";
    if (jumpHighlightId.value != null && entityId !== jumpHighlightId.value) {
      jumpHighlightId.value = null;
      jumpHighlightOfficialId.value = null;
    }
  }, { flush: "sync" });
  watch(inlineDetailOfficialId, (officialId) => {
    if (jumpHighlightOfficialId.value != null && officialId !== jumpHighlightOfficialId.value) {
      jumpHighlightOfficialId.value = null;
    }
  });
  // 选中的机构一变（搜索、点节点、时间线跳转等），就退出“看关系”的状态，详情回到机构
  watch(selectedId, () => {
    hierarchySelectedLink.value = null;
    stripSelectedRelation.value = null;
  });
  watch(selectedId, (entityId) => onDetailEntityChange(entityId), {
    immediate: true,
  });

  return {persistedCanvasState, restoreCanvasState, history};
}
