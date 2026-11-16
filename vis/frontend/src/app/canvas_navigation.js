import { resolveHierarchyReturnContext, resolveHierarchyReturnContexts } from '../domain/evolution_context.js';

/** Cross-view entry/return semantics; institution and official routes remain distinct. */
export function createCanvasNavigation({selection,evolution,hierarchy,composition,institutionEvolution,
  getData,getEntityMap,yearMin,yearMax,currentCanvasYear,yearSnapshot,commitTimelineRange,
  focusHierarchyContext,staffEdgesForView,evolutionEntryEntity,
  enterInstitutionEvolutionView,onJumpHighlight,resetDetailScroll}) {
  const {viewMode,viewModeLocked,selectedId,selectedRange,pendingRange,timelineSelectionActive} = selection;
  const {evolutionEntryNotice,evolutionEntryContext} = evolution;
  const {expandedDetailId,inlineDetailOfficialId,inlineDetailField,hierarchyReturnNotice,
    jumpHighlightId,jumpHighlightOfficialId} = hierarchy;
  const {compositionFocusId} = composition;
  const {institutionEvolutionOn} = institutionEvolution;
  function enterEvolutionView({ entityId = null, sourceView = viewMode.value } = {}) {
    if (viewModeLocked.value) return;
    const focus = evolutionEntryEntity(entityId);
    if (!focus) { evolutionEntryNotice.value = "请先在层级图或搜索结果中选择一个机构，再查看沿革。"; return; }
    evolutionEntryNotice.value = "";
    if (focus.type === "官职") {
      institutionEvolutionOn.value = false;
      if (institutionEvolution?.state) institutionEvolution.state.warp = null;
      selectedId.value = focus.id;
      evolutionEntryNotice.value = "官职独立演变页已移除，请在详情和编制视图中查看。";
      return;
    }
    if (focus.type === "机构") enterInstitutionEvolutionView(focus.id, sourceView);
  }

  function evolutionSelectedYear() {
    return currentCanvasYear();
  }

  function evolutionReturnEntityId() {
    return selectedId.value ?? evolutionEntryContext.value?.entryEntityId ?? null;
  }

  function openHierarchyFromEvolution({ entityId = null, year = null, reason = "entry" } = {}) {
    if (viewModeLocked.value) return;
    const requestedId = entityId ?? evolutionReturnEntityId();
    const requested = getEntityMap().get(requestedId);
    if (!requested) return;
    const targetYear = Number.isFinite(Number(year))
      ? Math.round(Number(year))
      : evolutionSelectedYear();
    const targetSnapshot = yearSnapshot(targetYear);
    const context = resolveHierarchyReturnContext({
      entityId: requested.id,
      entities: getData().entities,
      hierarchyEdges: targetSnapshot.hierarchyEdges,
      staffEdges: targetSnapshot.staffEdges,
      activeEntityIds: targetSnapshot.entityIds,
    });
    if (!context) return;

    const institution = getEntityMap().get(context.institutionId);
    if (!institution) return;
    if (targetYear !== currentCanvasYear()) {
      commitTimelineRange([targetYear, targetYear]);
    }
    selectedId.value = institution.id;
    focusHierarchyContext(institution, true, { expandSelf: true });
    if (requested.type === "官职") {
      expandedDetailId.value = institution.id;
      inlineDetailOfficialId.value = requested.id;
    } else {
      expandedDetailId.value = null;
      inlineDetailOfficialId.value = null;
    }
    hierarchyReturnNotice.value = context.active
      ? null
      : {
        requestedEntityId: requested.id,
        institutionId: institution.id,
        title: requested.title,
        year: targetYear,
        reason,
      };
    viewMode.value = "hierarchy";
  }

  function applyHierarchyJump(jump) {
    if (!jump || viewMode.value !== "hierarchy") return;
    const requested = getEntityMap().get(jump.entityId)
      || getEntityMap().get(Number(jump.entityId))
      || getEntityMap().get(String(jump.entityId));
    if (!requested) return;
    const rawYear = Number.isFinite(Number(jump.year)) ? Math.round(Number(jump.year)) : currentCanvasYear();
    const targetYear = Math.max(yearMin, Math.min(yearMax, rawYear));
    selectedRange.value = [targetYear, targetYear];
    pendingRange.value = [targetYear, targetYear];
    timelineSelectionActive.value = true;

    const snapshot = yearSnapshot(targetYear);
    const resolveWith = (staffEdges) => resolveHierarchyReturnContexts({
      entityId: requested.id,
      entities: getData().entities,
      hierarchyEdges: snapshot.hierarchyEdges,
      staffEdges,
      activeEntityIds: snapshot.entityIds,
    });
    // 官职当年没有编制记录时退回全时段编制，至少定位到它曾隶属的机构并给出提示。
    let contexts = resolveWith(snapshot.staffEdges);
    if (!contexts.length && requested.type !== "机构") contexts = resolveWith(getData().staffEdges || []);
    // 从某条编制关系跳来时优先落到这条关系的机构。
    const hinted = jump.institutionId == null
      ? null
      : contexts.find((item) => String(item.institutionId) === String(jump.institutionId));
    const context = hinted || contexts.find((item) => item.active) || contexts[0];
    const institution = context ? getEntityMap().get(context.institutionId) : null;
    if (!institution) return;
    const isOfficial = requested.type !== "机构";

    selectedId.value = institution.id;
    jumpHighlightId.value = institution.id;
    jumpHighlightOfficialId.value = isOfficial ? requested.id : null;
    onJumpHighlight();
    // 机构：展开到它自身及其下属；官职：只展开到所属机构，再就地展开编制并选中该官职。
    focusHierarchyContext(institution, true, { expandSelf: !isOfficial });
    if (isOfficial) {
      resetDetailScroll();
      inlineDetailField.value = "duty";
      composition.scrollOffset = 0;
      expandedDetailId.value = institution.id;
      inlineDetailOfficialId.value = requested.id;
    }
    hierarchyReturnNotice.value = context.active
      ? null
      : {
        requestedEntityId: requested.id,
        institutionId: institution.id,
        title: requested.title,
        year: targetYear,
        reason: "timeline-jump",
      };
  }

  function compositionEntryEntity() {
    const entity = getEntityMap().get(selectedId.value);
    if (!entity) return null;
    if (entity.type === "机构") return entity;
    const affiliation = staffEdgesForView().find((edge) => edge.official === entity.id);
    return affiliation ? getEntityMap().get(affiliation.org) || null : null;
  }

  function enterCompositionView(entity) {
    if (!entity || viewModeLocked.value) return;
    resetDetailScroll();
    inlineDetailField.value = "duty";
    composition.scrollOffset = 0;
    expandedDetailId.value = null;
    inlineDetailOfficialId.value = null;
    selectedId.value = entity.id;
    compositionFocusId.value = entity.id;
    viewMode.value = "composition";
  }
  return {enterEvolutionView,evolutionSelectedYear,evolutionReturnEntityId,
    openHierarchyFromEvolution,applyHierarchyJump,compositionEntryEntity,enterCompositionView};
}
