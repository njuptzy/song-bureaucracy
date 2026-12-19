import { label as translateLabel, t } from "../text/dict.js";
import { shallowReactive, toRef, toRaw, computed, nextTick } from "vue";
import { createFocusChangesClient, createNodeChangesClient, createIdlePrewarmer } from "../workers/worker_clients.js";
import { createObservationController, createChangeJump, createStepExpansion, createStepController, createStepRevealState } from "../views/hierarchy/step.js";
import { createObservedChanges, summaryFromYearChanges, staffMarksForChange, nodeChangeEvidence, createStepEvidence } from "../domain/change_analysis.js";
import { changeSummaryForEntity } from "../domain/transition_model.js";
import { YEAR_END_FRACTION } from "../domain/snapshot.js";
import { resolveHierarchyReturnContext, resolveHierarchyReturnContexts, evolutionEventDetailPayload as buildEvolutionEventDetail } from "../domain/entity_detail.js";
import { createTemporalFocus } from "../domain/timeline.js";
import { createTemporalNavigation, createTimelineCommit } from "../views/hierarchy/temporal_motion.js";
import { createHierarchyKeyboard } from "../views/hierarchy/viewport.js";
import { createTimePickers } from "../panels/top_controls.js";
import { navigationDataIdentity } from "../state/persistence.js";
import { resolveHierarchyContext } from "../domain/hierarchy_model.js";
import { entityInstitutionGroup, institutionGroupId } from "../domain/hierarchy_model.js";
import { searchNavigationYear, buildInlineDetailValues } from "../domain/entity_detail.js";
import { createDictionaryReader, useDictionaryScan, createDetailPanelHost, createRelationSelection, createDetailCoordinator } from "../panels/detail_panel.js";
import { createEntityTimelinePanel } from "../panels/timeline_panel.js";
import {
  buildTimepointTimelineSeed,
  buildRelationTimelineSeed,
  buildCaseChangeTimelineSeed,
  buildCanvasViewAgentSeed,
  buildCanvasViewSnapshotSummary,
} from "../domain/timeline_agent_context.js";
import { updateInlineOfficialPage as refreshOfficialPage } from "../views/composition/renderer.js";
import { svgElement } from "../design/tokens.js";
import { formatRelationKey } from "../../../shared/v3_enums.js";
import { LEFT_COLUMN_NARROW, LEFT_FRAME_TOP, LEFT_FRAME_LEFT, DETAIL_HEADING_BASE, LEFT_PANEL_FONT, CATEGORY_HEADING_SCALE } from "../panels/left_panel.js";

/** Canvas-local analysis state; worker clients own request versions and cancellation. */
export function createCanvasChangeAnalysis({ yearMin, yearMax, onFocusReady, onProgress, onReady, onError, onReset = () => {} }) {
  const state=shallowReactive({timeline:null,initialState:null,progress:null,focusStatus:''});
  const focusClient=createFocusChangesClient({yearMin,yearMax,
    onStatus:status=>{state.focusStatus=status;},onResult:onFocusReady});
  const nodeClient=createNodeChangesClient({yearMin,yearMax,
    onReset:()=>{state.timeline=null;state.initialState=null;onReset();},
    onProgress:progress=>{state.progress=progress;onProgress(progress);},
    onReady:timeline=>{state.timeline=timeline;onReady(timeline);},onError});
  return {state,focusClient,nodeClient,
    progress:toRef(state,'progress'),focusStatus:toRef(state,'focusStatus'),
    query:(entityId,moment,data)=>focusClient.query(toRaw(data),entityId,moment),
    start:data=>nodeClient.start(toRaw(data)),
    schedule:data=>nodeClient.schedule(toRaw(data)),
    dispose(){nodeClient.dispose();focusClient.dispose();},
  };
}

/**
 * 节点观察与历年变化分析装配模块：连接后台变化计算 Worker、观察态控制器与年内编制变动标记。
 */

/** Owns observation identity, group caches and worker lifecycle.
 * Navigation and rendering are lazy action ports; construction starts no work. */
export function createCanvasObservationFeature({ data, observation, selection, hierarchy, steps, actions, yearMin, yearMax }) {
  const controller = createObservationController({ observation, selection,
    getSnapshot: data.snapshot,
    actions: { settleStep: () => steps().settle(), focusGroup, revealGhost: () => steps().revealGhost(), refresh: actions.refresh },
  });
  const observed = createObservedChanges({ getData: data.get, getTimeline: () => analysis.state.timeline,
    getIndex: () => ({ entities: data.index().entityMap, seats: data.index().seatEntityIds, collectives: data.index().collectiveEntityIds }),
    getObservation: () => ({ group: observation.group.value, entityId: controller.entityId() }),
    categoryOf: hierarchy.categoryOf, yearMin,
  });
  const analysis = createCanvasChangeAnalysis({ yearMin, yearMax,
    onReset: observed.reset, onFocusReady: actions.updateIndicators, onProgress: actions.renderMarks,
    onReady: timelineReady, onError: actions.onError,
  });
  function focusGroup(node) {
    observation.group.value = { id: node.id, title: node.title, rule: observed.ruleFor(node), changes: null };
  }
  function timelineReady() {
    observed.cache.clear();
    const pending = hierarchy.expansion.pendingYearExpansion;
    if (pending === data.year() && pending != null && selection.mode.value === 'hierarchy'
      && !steps().reveal.value && !selection.institutionEvolutionActive.value) hierarchy.expandYear(pending);
    hierarchy.expansion.pendingYearExpansion = null;
    if (actions.getSvg()) actions.refresh();
  }
  function entitySummary(entityId, year) {
    if (entityId === controller.entityId()) {
      return analysis.query(entityId, data.moment() ?? year + YEAR_END_FRACTION, data.get());
    }
    return analysis.state.timeline
      ? summaryFromYearChanges(analysis.state.timeline.get(entityId), year)
      : changeSummaryForEntity(data.index().structuralChangeIndex, entityId, year);
  }
  function staffMarks(orgId) {
    const step = steps();
    return staffMarksForChange(orgId, { info: step.reveal.value || step.currentInfo(), observedId: controller.entityId(),
      staffEdges: data.snapshot()?.staffEdges, describeStaffChange: data.describeStaffChange, titleOf: data.titleOf });
  }
  return { controller, analysis, observed, focusGroup, timelineReady, entitySummary, staffMarks,
    evidence: (entityId, year) => nodeChangeEvidence(data.index().structuralChangeIndex, entityId, year),
    subject: observed.subject, start: analysis.start, schedule: analysis.schedule,
    dispose() { controller.dispose(); analysis.dispose(); },
  };
}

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
    if (!focus) { evolutionEntryNotice.value = t('host.canvas.features.select_an_institution_in_the_hierarchy_or_search_results_to_view_its_evolution'); return; }
    evolutionEntryNotice.value = "";
    if (focus.type === "官职") {
      institutionEvolutionOn.value = false;
      if (institutionEvolution?.state) institutionEvolution.state.warp = null;
      selectedId.value = focus.id;
      evolutionEntryNotice.value = t('host.canvas.features.see_offices_in_details_or_staffing');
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

/**
 * 层级视图时间步进与变化跳转装配模块：整合前后变化年定位、分步证据揭示与分支展开保持逻辑。
 */

/** Composition root for navigation. State is allocated before dependent controllers;
 * all external reads/actions are explicit feature ports, never component globals. */
export function createHierarchyNavigationFeature({selection, observation, data, hierarchy,
  composition, rendering, yearMin, yearMax}) {
  const {viewMode, selectedId, selectedRange, pendingRange, timelineSelectionActive,
    intraYearMoment, navigationStep, stepReveal, ghostDetailSelection, stepDetailsOpen,
    monthPicker, comparePicker, compareYearInput, selectedCategory, evolutionEntryContext,
    hierarchyReturnNotice, focusedTransition, changeTrackEntityId, hierarchyAnimationEnabled, institutionEvolutionActive} = selection;
  const stepState = createStepRevealState();
  const getSnapshot = () => data.model.currentSnapshot.value;
  const getIndex = () => data.model.index;
  const {yearSnapshot,singleSelectedYear,activeIntraYearMoment,currentIntraYearStages,
    intraYearStagesFor,currentCanvasYear} = data.model;
  const currentHierarchySvg = () => viewMode.value === 'hierarchy' ? rendering.getSvg() || null : null;
  const restoreExpansionKeepingPan = saved => {
    const {x,y} = hierarchy.pan;
    hierarchy.session.applyHierarchyExpansion(saved);
    hierarchy.pan.x=x; hierarchy.pan.y=y;
  };
  const temporalFocus = createTemporalFocus({getData:data.get, getSnapshot,
    getNavigationStep:()=>navigationStep.value, getStages:currentIntraYearStages,
    getObservedId:observation.entityId, getMoment:activeIntraYearMoment,
    getYear:singleSelectedYear, getMode:()=>viewMode.value, yearSnapshot, yearMin});
  const stepEvidence = createStepEvidence({getChangesInfo:()=>stepReveal.value, getSnapshot,
    getObservedId:observation.entityId, getIndex, getGhostPlan:()=>stepState.ghostPlan,
    getData:data.get, titleOf:data.titleOf});
  const stepComposition = {
    get expandedId(){return composition.expandedId.value;},set expandedId(value){composition.expandedId.value=value;},
    get officialId(){return composition.officialId.value;},set officialId(value){composition.officialId.value=value;},
    get field(){return composition.field.value;},set field(value){composition.field.value=value;},
    get scrollOffset(){return composition.scroll.offset;},set scrollOffset(value){composition.scroll.offset=value;},
    displayStaffFor:composition.displayStaffFor,barPitch:composition.barPitch,
  };
  const stepExpansion = createStepExpansion({expansion:hierarchy.expansion, getSnapshot,
    getObservedId:observation.entityId, getIndex, getCategory:()=>selectedCategory.value,
    getEdges:hierarchy.queries.hierarchyEdgesForView, focusContext:hierarchy.focus,
    ghostPlacement:stepEvidence.observedGhostPlacement,
    setPanFocus:id=>{hierarchy.pan.focusId=id;},composition:stepComposition});
  const stepController = createStepController({state:stepState,
    refs:{navigation:navigationStep,reveal:stepReveal,detailsOpen:stepDetailsOpen,ghostSelection:ghostDetailSelection},
    expansion:hierarchy.expansion,composition:stepComposition,getSnapshot,getObservedId:observation.entityId,
    factsAt:temporalFocus.observedFactsAt,currentChangeInfo:temporalFocus.currentStepChangeInfo,
    captureExpansion:hierarchy.session.captureHierarchyExpansion,clearMoveFocus:rendering.clearMoveFocus,
    childrenFor:hierarchy.queries.childrenFor,...stepExpansion});
  const timePickers = createTimePickers({monthPicker,comparePicker,compareYearInput,
    getData:data.get,getHost:rendering.getHost,getYear:singleSelectedYear,getStages:currentIntraYearStages,
    getMoment:activeIntraYearMoment,stagesFor:intraYearStagesFor,stageContaining:temporalFocus.stageContaining,yearMin,yearMax});
  const timelineCommit = createTimelineCommit({
    selection:{selectedRange,pendingRange,monthPicker,intraYearMoment,timelineSelectionActive,selectedId},
    focus:{evolutionEntryContext,hierarchyReturnNotice,focusedTransition,changeTrackEntityId},
    display:{viewMode,stepReveal,institutionEvolutionActive,hierarchyAnimationEnabled,isEvolutionCanvasMode:()=>viewMode.value==='evolution'},
    pan:hierarchy.pan,yearMin,yearMax,getSvg:rendering.getSvg,reducedMotion:rendering.reducedMotion,
    getData:data.get,getChangeIndex:()=>getIndex().structuralChangeIndex,getEntity:id=>getIndex().entityMap.get(id),yearSnapshot,
    expandAllChangedBranches:hierarchy.expandYear,focusHierarchyContext:hierarchy.focus,
    refreshTemplate:rendering.refresh,updateDetails:rendering.updateDetails,playHierarchyTransition:rendering.playTransition});
  const stepPrewarmer = createIdlePrewarmer({getIdentity:()=>navigationDataIdentity(data.get())});
  function prefetchStepNeighbors(year) {
    stepPrewarmer.schedule([
      ()=>year<yearMax && yearSnapshot(year+1),()=>year<yearMax && intraYearStagesFor(year+1),
      ()=>year>yearMin && intraYearStagesFor(year-1),
    ]);
  }
  const temporalNavigation = createTemporalNavigation({
    selection:{mode:viewMode,moment:intraYearMoment,range:selectedRange,active:timelineSelectionActive,navigation:navigationStep},monthPicker,
    compare:{get year(){return timePickers.compareYear.value;},get currentText(){return timePickers.compareCurrentText.value;},close:timePickers.closeComparePicker},
    getYear:singleSelectedYear,getCanvasYear:currentCanvasYear,getStages:currentIntraYearStages,stagesFor:intraYearStagesFor,
    getMoment:activeIntraYearMoment,stageContaining:temporalFocus.stageContaining,getChangeTimeline:observation.timeline,
    getRevealBase:()=>stepState.base,yearMin,yearMax,
    actions:{prepareReveal:stepController.prepareStepReveal,settleReveal:stepController.settleStepReveal,
      restoreExpansion:restoreExpansionKeepingPan,commitRange:timelineCommit.commitTimelineRange,
      expandYear:hierarchy.expandYear,prefetch:prefetchStepNeighbors,refresh:rendering.refresh}});
  const jumpToNodeChange=createChangeJump({observation,navigationStep,intraYearMoment,
    getRevealBase:()=>stepState.base,restoreExpansion:restoreExpansionKeepingPan,
    settleStepReveal:stepController.settleStepReveal,applyStepReveal:stepController.applyStepReveal,
    intraYearStagesFor,hasFocusChanges:temporalFocus.hasFocusChanges,singleSelectedYear,
    commitRange:timelineCommit.commitTimelineRange,prefetchStepNeighbors,refresh:rendering.refresh});
  const hierarchyKeyboard = createHierarchyKeyboard({getSvg:currentHierarchySvg,
    getAnchorId:()=>observation.anchor.value,getSummary:observation.summary,titleOf:data.titleOf,
    jumpTo:jumpToNodeChange,stepYear:temporalNavigation.stepHierarchyYear});
  const stepDetailLines=computed(()=>data.changeLines((stepReveal.value||temporalFocus.currentStageChangeInfo())?.changes));
  return {stepController,stepEvidence,stepExpansion,temporalFocus,temporalNavigation,timelineCommit,
    timePickers,hierarchyKeyboard,stepPrewarmer,stepDetailLines,currentHierarchySvg,
    restoreExpansionKeepingPan,prefetchStepNeighbors,jumpToNodeChange};
}

/** Coordinate search, detail selection and graph context without inventing historical edges. */
export function createCanvasEntitySelection({ data, selection, composition, hierarchy, actions }) {
function selectLinkedEntity(entityId, { rebuild = false } = {}) {
  const target = data.index().entityMap.get(entityId);
  if (!target) return;
  actions.resetDetailScroll();
  actions.resetCompositionScroll();
  composition.expanded.value = null;
  composition.official.value = null;
  selection.id.value = target.id;
  if (selection.mode.value !== "composition") {
    if (target.type === "机构") {
      focusHierarchyContext(target, true);
    } else {
      const affiliation = staffEdgesForView().find((edge) => edge.official === target.id);
      const org = affiliation ? data.index().entityMap.get(affiliation.org) : null;
      if (org) focusHierarchyContext(org, true);
    }
  }
  if (rebuild) actions.render();
  else actions.refresh({ rebindControls: selection.mode.value !== "composition" });
}

function searchEntities(query, limit = 30) {
  const text = query.trim();
  if (!text) return [];
  const hits = [];
  for (const entity of data.index().entityMap.values()) {
    if (!["机构", "官职"].includes(entity.type) || data.index().seatEntityIds.has(entity.id)) continue;
    const title = String(entity.title || "");
    const index = title.indexOf(text);
    if (index < 0) continue;
    hits.push({ entity, rank: (index === 0 ? 0 : 1) * 1000 + title.length });
  }
  return hits.sort((a, b) => a.rank - b.rank || String(a.entity.title).localeCompare(String(b.entity.title), "zh"))
    .slice(0, limit)
    .map((hit) => hit.entity);
}

function locateSearchEntity(entity) {
  const year = searchNavigationYear({
    timepoints: data.get().timepoints[String(entity.id)] || [],
    minYear: data.yearMin, maxYear: data.yearMax,
    isVisible: candidate => data.yearSnapshot(candidate).entityIds.has(entity.id),
  });
  if (year != null) {
    selection.range.value = [year, year];
    selection.pending.value = [year, year];
    selection.timeActive.value = true;
    selection.moment.value = null;
    selection.transition.value = null;
  }
  if (selection.mode.value === "composition") {
    const institutionId = entity.type === "机构" ? entity.id
      : staffEdgesForView().find(edge => edge.official === entity.id)?.org;
    if (institutionId != null) composition.focus.value = institutionId;
  }
  // 搜索统一回到首次出现，并让底部刷选与主图在同一次重绘中更新。
  selectLinkedEntity(entity.id, { rebuild: year != null });
}

function focusHierarchyContext(entity, revealPath = false, { expandSelf = false } = {}) {
  const context = resolveHierarchyContext(entity.id, hierarchy.edges(), data.index().entityMap);
  const root = context.root || entity;
  const category = hierarchy.category(root);
  selection.category.value = category;
  hierarchy.expansion().lastExpandedInstitutionGroupId = institutionGroupId(
    category,
    entityInstitutionGroup(root, category)
  );
  hierarchy.expansion().expandedInstitutionGroupIds = [hierarchy.expansion().lastExpandedInstitutionGroupId];
  if (revealPath) {
    hierarchy.expansion().collapsedHierarchyIds.delete(`category:${category}`);
    const pathToExpand = expandSelf
      ? [...new Set([...context.path, entity.id])]
      : context.path.slice(0, -1);
    hierarchy.expansion().expandedHierarchyPath = pathToExpand;
    hierarchy.expansion().lastExpandedHierarchyId = entity.id ?? hierarchy.expansion().expandedHierarchyPath.at(-1) ?? null;
    hierarchy.focusPan(entity.id);
  }
  return context;
}

function revealHierarchyEntities(entities) {
  const present = entities.filter((entity) => hierarchy.active(entity.id));
  if (!present.length) return;
  const paths = [], institutionGroups = [];
  for (const entity of present) {
    focusHierarchyContext(entity, true);
    paths.push(...hierarchy.expansion().expandedHierarchyPath);
    institutionGroups.push(...hierarchy.expansion().expandedInstitutionGroupIds);
  }
  hierarchy.expansion().expandedHierarchyPath = [...new Set(paths)];
  hierarchy.expansion().expandedInstitutionGroupIds = [...new Set(institutionGroups)];
}

function selectedEntity() {
  // 详情选择与当前截面的存续/可见性独立：被撤或暂时不在图中的
  // 实体仍可查原文，读取详情不能顺带改选某个类别根机构。
  return data.index().entityMap.get(selection.id.value) || null;
}

function graphFocusEntity() {
  if (selection.mode.value === "composition" && composition.focus.value != null) {
    const compositionFocus = data.index().entityMap.get(composition.focus.value);
    if (compositionFocus?.type === "机构") return compositionFocus;
  }
  const selected = selectedEntity();
  if (selected?.type === "机构") return selected;
  // 点击编制官职只切换详情，主图仍保留点击所在的机构上下文。
  if (selected && selected.id === composition.official.value) {
    const expandedInstitution = data.index().entityMap.get(composition.expanded.value);
    if (expandedInstitution?.type === "机构") return expandedInstitution;
  }
  const affiliation = staffEdgesForView().find((edge) => edge.official === selected?.id);
  return affiliation
    ? data.index().entityMap.get(affiliation.org)
    : selected || hierarchy.categoryFocus(selection.category.value);
}

function activeTimepoints(entityId) {
  if (data.snapshot()) {
    const timepoint = data.snapshot().currentTimepointByEntity.get(entityId);
    return timepoint ? [timepoint] : [];
  }
  return (data.get().timepoints[String(entityId)] || []).filter(timepointActive);
}

function staffEdgesForView() {
  return data.snapshot()?.staffEdges || data.get().staffEdges;
}

function staffFor(entityId) {
  return staffEdgesForView().filter((edge) => edge.org === entityId);
}

function titleOf(entityId) {
  return data.index().entityMap.get(entityId)?.title || `#${entityId}`;
}

function intervalOverlapsRange(start, end) {
  const [rangeStart, rangeEnd] = selection.range.value;
  return start <= rangeEnd && end >= rangeStart;
}

function timepointActive(timepoint) {
  if (timepoint.year_start == null || timepoint.year_end == null) return true;
  return intervalOverlapsRange(timepoint.year_start, timepoint.year_end);
}

function templateSelectionCategory() {
  if (selection.mode.value !== "composition" || composition.focus.value == null) {
    return selection.category.value;
  }
  const focus = data.index().entityMap.get(composition.focus.value);
  if (!focus) return selection.category.value;
  const context = resolveHierarchyContext(focus.id, hierarchy.edges(), data.index().entityMap);
  return hierarchy.category(context.root || focus);
}

function selectedRangeLabel() {
  if (!selection.timeActive.value) return t('host.range.all', {start:data.yearMin,end:data.yearMax});
  const [start, end] = selection.range.value;
  if (start === data.yearMin && end === data.yearMax) return t('host.range.all', {start,end});
  if (start === end) return t('host.range.point', {year:start});
  return t('host.range.period', {start,end});
}
return {selectLinkedEntity,searchEntities,locateSearchEntity,focusHierarchyContext,revealHierarchyEntities,selectedEntity,graphFocusEntity,activeTimepoints,staffEdgesForView,staffFor,titleOf,intervalOverlapsRange,timepointActive,templateSelectionCategory,selectedRangeLabel};
}

/**
 * 左栏词条详情与内嵌官职页特性协调模块：维护详情滚动位置、待跳转分节与关系条带高亮焦点。
 */

/**
 * 创建画布详情面板初始可变状态（滚动偏移、待定位分节与条带焦点）。
 * @returns {{ scrollOffset: number, pendingSection: string|null, stripFocus: object|null, quoteFocus: object|null }} 详情状态对象（quoteFocus：时间线所选记载的引文定位）
 */
export function createCanvasDetailState(){return {scrollOffset:0,pendingSection:null,stripFocus:null,quoteFocus:null,pendingQuote:null,pendingQuoteNotice:'',quoteScrollInFlight:false,quoteScrollToken:0};}

/** Detail feature owns scroll/selection-local evidence surfaces; source data stays read-only. */
export function createCanvasDetailFeature({state,data,selection,layout,institutionEvolution,navigation,surface,onSelection,onTimelineContext=null,revision=null}) {
  const dataModel=data.model;
  const currentSnapshot=dataModel.currentSnapshot;
  const {selectedId,selectedRange,viewMode,expandedDetailId,inlineDetailOfficialId,
    hierarchySelectedLink,stripSelectedRelation,changeTrackGroup,hierarchyReturnNotice,selectedCategory,timelineSelectionActive}=selection;
  const {selectedEntity,activeTimepoints,timepointActive,staffFor,titleOf,selectedRangeLabel}=data.entities;
  const {childrenFor,hierarchyRootEntities,quotaText,entityTypeLetter}=data;
  const currentCanvasYear=dataModel.currentCanvasYear;
  const {leftPanel,headerLayout,timelineAbsent}=layout;
  const {leftExtra,leftFrameRight,detailPanelShift,detailPanelBottom,detailPanelRight,leftColumnFolded,
    detailPanelExtension,stripTitleY}=leftPanel.geometry;
  const {sectionFoldToggle,renderLeftSectionResizers}=leftPanel;
  const {host:evolutionHost,active:institutionEvolutionActive,viewStates:evolutionViewStates,currentCase:evolutionCase,
    timepointOwner,relationIdsAtTimepoint,requestEvolutionEventDetails,postEvolutionEventLink}=institutionEvolution;
  const {selectLinkedEntity,revealHierarchyEntities,commitTimelineRange,refreshTemplate,focusTimelineEntity}=navigation;
  const {hostRef,svgMountRef,timelineHtmlMountRef,detailPanelRef,detailBounds,detailSections,detailScroll,detailScrollKey}=surface;
  const {viewer:scanViewerRef,entry:scanView,open:openDictionaryScan,placement:scanPlacementBox}=useDictionaryScan(()=>hostRef.value);
  const dictionaryReader = createDictionaryReader({ getData: () => data.get(), onEntryLoaded: () => {
    const svg = svgMountRef.value?.querySelector('svg.live-design-svg');
    if (svg) updateDetails(svg, { refreshTimeline: false });
  } });

  const {entityDictionary}=dictionaryReader;

  function inlineDetailValues(entity) {
    return buildInlineDetailValues({ entity, data: data.get(), resolvedDictionary: entityDictionary(entity),
      timepoints: activeTimepoints(entity.id), snapshotPresent: Boolean(currentSnapshot.value),
      year: selectedRange.value[0], timepointActive, staff: staffFor(entity.id), children: childrenFor(entity.id), titleOf, quotaText });
  }

  function updateInlineOfficialPage(page) {
    return refreshOfficialPage(page, {getEntity:id=>dataModel.index.entityMap.get(id),getStatus:()=>data.get().entityDetailStatus,
      detailValues:inlineDetailValues,svgElement,font:LEFT_PANEL_FONT});
  }

  const detailHeaderActionRight = () => 447 - LEFT_COLUMN_NARROW + leftExtra();

  function cancelSelectedInstitution(event) {
    event?.preventDefault();
    event?.stopPropagation();
    selectedId.value = null;
    expandedDetailId.value = null;
    inlineDetailOfficialId.value = null;
    refreshTemplate();
  }

  const detailPanelHost = createDetailPanelHost({
    getGeometry: () => ({ shift: detailPanelShift(), bottom: detailPanelBottom(),
      frameRight: leftFrameRight(), panelRight: detailPanelRight(), compact: headerLayout().compact,
      frameTop: LEFT_FRAME_TOP, frameLeft: LEFT_FRAME_LEFT, actionRight: detailHeaderActionRight() }),
    badgeFor: entityTypeLetter,
    canCancel: () => selectedId.value != null,
    onCancel: cancelSelectedInstitution,
    onScan: openDictionaryScan,
  });

  const {setupDetailPanel,layoutDetailHeader,appendDetailCancelAction,appendDictionaryScanAction}=detailPanelHost;

  const clampTimelineYear = (year) => {
    if (year == null || !Number.isFinite(Number(year))) return null;
    return Math.max(layout.yearMin, Math.min(layout.yearMax, Math.round(Number(year))));
  };

  const entityTimelinePanel = createEntityTimelinePanel({
    getMount: () => timelineHtmlMountRef.value, revision,
    data: { get: () => data.get(), entities: () => dataModel.index.entityMap },
    selection: { mode: () => viewMode.value, range: () => selectedRange.value, entity: selectedEntity,
      timeActive: () => timelineSelectionActive.value, focus: () => state.stripFocus, quoteFocus: () => state.quoteFocus,
      institutionEvolutionActive: () => institutionEvolutionActive.value, eventFocus: () => evolutionHost.state.eventFocus,
      caseChanges: () => evolutionHost.state.changesByRoot?.[evolutionCase.value?.rootId] || null,
      relationId: () => stripSelectedRelation.value?.id, yearMin: layout.yearMin, yearMax: layout.yearMax },
    layout: { state: leftPanel.state, header: headerLayout, folded: leftColumnFolded, extra: leftExtra,
      titleY: stripTitleY, detailBottom: detailPanelBottom, detailShift: detailPanelShift, absent: timelineAbsent,
      headingBaseline: DETAIL_HEADING_BASE, font: LEFT_PANEL_FONT, headingScale: CATEGORY_HEADING_SCALE,
      foldToggle: sectionFoldToggle },
    actions: { selectEntity: selectLinkedEntity, selectRelation: selectStripRelation, postEventLink: postEvolutionEventLink,
      focusEvent(entity, event, year, { skipUpdate = false } = {}) {
        const clampedYear = clampTimelineYear(year);
        const isV3Rel = Boolean(event?.isV3Relation && event?.relationId != null);
        const isV3Duty = Boolean(event?.isV3Duty && event?.dutyAssignmentId != null);
        const tpIds = (isV3Rel || isV3Duty) ? [] : [Number(event.id)].filter(Number.isSafeInteger);
        const relIds = isV3Rel
          ? [typeof event.relationId === 'string' && event.relationId.startsWith('DT:') ? event.relationId : Number(event.relationId)]
          : (isV3Duty ? [] : relationIdsAtTimepoint(event.id));
        const daIds = isV3Duty ? [Number(event.dutyAssignmentId)] : [];
        evolutionHost.state.factFocus = null;
        evolutionHost.state.eventFocus = {
          entityId: entity.id,
          ids: tpIds,
          relationIds: relIds,
          dutyAssignmentIds: daIds,
          evidenceRelationIds: isV3Rel ? relIds : [],
          fromTimeline: true,
          focusStamp: Date.now(),
        };
        state.quoteFocus = timelineQuoteFocus(entity, event, clampedYear);
        requestEvolutionEventDetails(evolutionHost.state.eventFocus);
        stripSelectedRelation.value = null; state.scrollOffset = 0;
        onSelection?.(null);
        postEvolutionEventLink('evolution:event-focus', tpIds, year, isV3Rel ? relIds : [], daIds);
        if (!skipUpdate) {
          if (isV3Rel && event.relation) {
            onTimelineContext?.(buildRelationTimelineSeed({
              relation: event.relation,
              year: clampedYear,
              selectedEntity: entity,
              data: data.get(),
              entityMap: dataModel.index.entityMap,
              timepointOwner,
            }));
          } else {
            onTimelineContext?.(buildTimepointTimelineSeed({
              entity,
              event,
              year: clampedYear,
              data: data.get(),
              entityMap: dataModel.index.entityMap,
              timepointOwner,
            }));
          }
          const svg = svgMountRef.value?.querySelector('svg.live-design-svg');
          if (svg) updateDetails(svg);
        }
      },
      activateEvent(entity, event, year) {
        const clampedYear = clampTimelineYear(year);
        onTimelineContext?.(buildTimepointTimelineSeed({
          entity,
          event,
          year: clampedYear,
          data: data.get(),
          entityMap: dataModel.index.entityMap,
          timepointOwner,
        }));
        stripSelectedRelation.value = null;
        state.stripFocus = { entityId: entity.id, year: clampedYear, ids: [event.id] };
        state.quoteFocus = timelineQuoteFocus(entity, event, clampedYear);
        state.scrollOffset = 0;
        if (!institutionEvolutionActive.value) {
          onSelection?.({ kind: 'timepoint', id: event.id, entityId: entity.id });
        } else {
          onSelection?.(null);
        }
        commitTimelineRange([year, year], {
          beforeRender: () => {
            selectedId.value = entity.id;
            focusTimelineEntity?.(entity, clampedYear ?? year);
          },
          rebindControls: !institutionEvolutionActive.value && viewMode.value === 'hierarchy',
        });
      },
      // 时间线“取消选择”：撤销所选记载及其原文高亮，详情回到本机构原文；所选年份不变
      clearQuote() {
        state.quoteFocus = null; state.pendingQuote = null; state.stripFocus = null;
        if (evolutionHost.state.eventFocus?.fromTimeline) {
          evolutionHost.state.eventFocus = null;
          postEvolutionEventLink('evolution:event-focus', [], null);
        }
        onSelection?.(null);
        onTimelineContext?.({ clear: true, source: 'timeline' });
        state.scrollOffset = 0; state.quoteScrollInFlight = false; state.quoteScrollToken += 1;
        const svg = svgMountRef.value?.querySelector('svg.live-design-svg');
        if (svg) updateDetails(svg);
      },
      // 无纪年记载：不跳年，只在详情原文中定位其引文；层级视图下同步聚焦该实体
      quoteEvent(entity, event) {
        onTimelineContext?.(buildTimepointTimelineSeed({
          entity,
          event,
          year: null,
          data: data.get(),
          entityMap: dataModel.index.entityMap,
          timepointOwner,
        }));
        stripSelectedRelation.value = null;
        state.quoteFocus = timelineQuoteFocus(entity, event, null);
        state.scrollOffset = 0;
        if (!institutionEvolutionActive.value) {
          onSelection?.({ kind: 'timepoint', id: event.id, entityId: entity.id });
        } else {
          onSelection?.(null);
        }
        if (!institutionEvolutionActive.value && viewMode.value === 'hierarchy' && focusTimelineEntity) {
          focusTimelineEntity(entity, null);
          refreshTemplate({ rebindControls: true });
          return;
        }
        const svg = svgMountRef.value?.querySelector('svg.live-design-svg');
        if (svg) updateDetails(svg, { refreshTimeline: false });
      },
      // 全案变化条目点击：联动沿革图高亮、右栏关系与辞典原页对读，并按需跳年
      focusCaseChange(item) {
        const tpIds = (item.timepointIds || []).map(Number).filter(Number.isSafeInteger);
        // 严格保留本条变化自身携带的 relationIds，不把同时间点上其他无关编制隶属关系拉进来污染辞典对读
        const relIds = [...new Set(
          (item.relationIds || [])
            .map((id) => (typeof id === 'string' && id.startsWith('DT:') ? id : toPositiveId(id)))
            .filter((v) => v != null),
        )];
        const entityIds = (item.entityIds || []).map(Number).filter(Number.isSafeInteger);
        const currentSelected = Number(selectedId.value);
        const targetEntityId = entityIds.includes(currentSelected)
          ? currentSelected
          : (entityIds[0] ?? (Number.isSafeInteger(currentSelected) ? currentSelected : evolutionCase.value?.rootId ?? null));
        const keepEntityId = Number.isSafeInteger(currentSelected) ? currentSelected : targetEntityId;
        const label = [item.time || item.yearText, item.type || item.group, item.description]
          .filter(Boolean)
          .join(' · ');
        evolutionHost.state.eventFocus = {
          entityId: targetEntityId,
          ids: tpIds,
          relationIds: relIds,
          evidenceRelationIds: relIds,
          caseChangeId: item.id || null,
          fromTimeline: true,
          fromCaseChange: true,
          label,
          quotes: (item.quotes || []).map((q) => q?.text || q?.quotation).filter(Boolean),
        };
        const keys = [
          ...tpIds.map((id) => `T${id}`),
          ...relIds.map((id) => `R${id}`),
        ];
        const rawYear = item.year != null && Number.isFinite(Number(item.year)) ? Math.round(Number(item.year)) : null;
        const clampedYear = clampTimelineYear(rawYear);
        state.quoteFocus = {
          entityId: keepEntityId,
          year: clampedYear,
          timepointId: tpIds[0] ?? null,
          keys,
          fallback: item.quotes?.[0]?.text || '',
          extraQuotes: item.quotes || [],
          relatedEntityIds: [...new Set([targetEntityId, ...entityIds].filter(Number.isSafeInteger))],
          label,
          index: 0,
          scroll: true,
        };
        requestEvolutionEventDetails(evolutionHost.state.eventFocus);
        stripSelectedRelation.value = null;
        onSelection?.(null);
        onTimelineContext?.(buildCaseChangeTimelineSeed({
          item,
          selectedEntityId: keepEntityId,
          year: clampedYear,
          data: data.get(),
          entityMap: dataModel.index.entityMap,
          timepointOwner,
        }));
        state.scrollOffset = 0;
        evolutionHost.post({ type: 'evolution:event-focus', timepointIds: tpIds, year: item.year ?? null, relationIds: relIds });
        if (rawYear != null) {
          commitTimelineRange([rawYear, rawYear], {
            beforeRender: () => { if (keepEntityId != null) selectedId.value = keepEntityId; },
          });
        } else {
          const svg = svgMountRef.value?.querySelector('svg.live-design-svg');
          if (svg) updateDetails(svg);
        }
      },
      // 从全案变化一键切到涉事机构的本机构时间线，便于直接行内编辑
      editCaseChangeEntity(entityId, item) {
        if (entityId != null) {
          evolutionHost.focusEntity(Number(entityId), { preserve: true });
          selectLinkedEntity(Number(entityId));
        }
        if (item?.year != null && Number.isFinite(Number(item.year))) {
          const y = Math.round(Number(item.year));
          commitTimelineRange([y, y]);
        }
      },
    }, svgElement,
  });

  function renderEntityTimelineStrip(svg){return entityTimelinePanel.render(svg);}

  /**
   * 生成时间线记载的引文定位焦点：引文按点击时的数据（草稿态即草稿数据）逐字取出，scroll 表示下次渲染需滚动到引文。
   * @param {object} entity 时间线所属实体
   * @param {object} event 时间线记载（id 为时间点编号，item 为时间点行）
   * @param {number|null} year 记载年份（无纪年为 null）
   * @returns {object} 引文定位焦点
   */
  function timelineQuoteFocus(entity, event, year) {
    const item = event.item || {};
    const isV3Rel = Boolean(event?.isV3Relation && event?.relationId != null);
    const isV3Duty = Boolean(event?.isV3Duty && event?.dutyAssignmentId != null);
    return {
      entityId: entity.id,
      year,
      timepointId: (isV3Rel || isV3Duty) ? null : event.id,
      keys: [isV3Duty ? `DA${event.dutyAssignmentId}` : (isV3Rel ? `R${event.relationId}` : `T${event.id}`)],
      fallback: '',
      label: `${String(item.raw_time || item.time || '').trim() || translateLabel('年月未载')}　${String(item.event || '').trim() || translateLabel('未载事件')}`,
      index: 0,
      scroll: true,
    };
  }

  function selectFactQuote(index = 0) {
    const fact = evolutionHost.state.factFocus;
    if (!fact) return;
    const cits = fact.citations || [];
    const safeIdx = Math.max(0, Math.min(cits.length - 1, Number(index) || 0));
    state.factQuoteIdx = safeIdx;
    const ordered = safeIdx > 0 ? [cits[safeIdx], ...cits.filter((_, i) => i !== safeIdx)] : cits;
    if (state.quoteFocus) {
      state.quoteFocus = {
        ...state.quoteFocus,
        fallback: ordered[0]?.quotation || '',
        extraQuotes: ordered.map((c) => ({
          text: c.quotation || '',
          quotation: c.quotation || '',
          citation: c.citation || '',
          source: c.citation || '',
          dict_entry_id: c.dictEntryId ?? null,
          entryTitle: c.entryTitle || '',
          page: c.page ?? null,
          scope: c.scope || '',
        })),
        index: 0,
        scroll: true,
      };
    }
    const svg = svgMountRef.value?.querySelector('svg.live-design-svg');
    if (svg) updateDetails(svg, { refreshTimeline: false });
  }

  function toPositiveId(raw) {
    if (raw == null || raw === '' || typeof raw === 'boolean') return null;
    const n = Number(raw);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }

  function clearFactFocus({ notifyFrame = true } = {}) {
    evolutionHost.state.factFocus = null;
    state.factQuoteIdx = 0;
    if (evolutionHost.state.eventFocus?.fromFactInspect) {
      evolutionHost.state.eventFocus = null;
    }
    state.quoteFocus = null;
    state.pendingQuote = null;
    state.scrollOffset = 0;
    if (notifyFrame) evolutionHost.post({ type: 'evolution:clear-fact' });
    const svg = svgMountRef.value?.querySelector('svg.live-design-svg');
    if (svg) updateDetails(svg, { refreshTimeline: true });
  }

  function inspectEvolutionFact(fact) {
    if (!fact) {
      clearFactFocus({ notifyFrame: false });
      return;
    }
    const currentEntityId = toPositiveId(selectedId.value)
      ?? toPositiveId(fact.primaryEntityId)
      ?? toPositiveId(evolutionCase.value?.rootId);
    const stateIds = (fact.stateIds || []).map(toPositiveId).filter((v) => v != null);
    const relIds = (fact.relationIds || []).filter((v) => (typeof v === 'string' && v.startsWith('DT:')) || toPositiveId(v) != null);
    const daIds = (fact.dutyAssignmentIds || []).map(toPositiveId).filter((v) => v != null);
    const dictEntryIds = [...new Set((fact.citations || []).map((c) => toPositiveId(c.dictEntryId)).filter((v) => v != null))];
    const quotes = (fact.citations || []).map((c) => String(c.quotation || '').trim()).filter(Boolean);
    const label = [fact.rawTime, fact.subtypeLabel, fact.title].filter(Boolean).join(' · ');

    evolutionHost.state.factFocus = fact;
    state.factQuoteIdx = 0;
    evolutionHost.state.eventFocus = {
      entityId: currentEntityId ?? toPositiveId(fact.primaryEntityId),
      ids: stateIds,
      relationIds: relIds,
      evidenceRelationIds: relIds,
      dutyAssignmentIds: daIds,
      atomicOpIds: (fact.atomicOpIds || []).map(toPositiveId).filter((v) => v != null),
      dictEntryIds,
      fromTimeline: true,
      fromFactInspect: true,
      focusStamp: Date.now(),
      label,
      quotes,
      fact,
    };
    const keys = [
      ...daIds.map((id) => `DA${id}`),
      ...relIds.map((id) => (typeof id === 'string' && id.startsWith('DT:') ? id : `R${id}`)),
      ...stateIds.map((id) => `T${id}`),
    ];
    const relatedEntityIds = [...new Set([
      currentEntityId,
      toPositiveId(fact.primaryEntityId),
      toPositiveId(fact.focusEntityId),
      ...(fact.entities || []).map((e) => toPositiveId(e.id)),
    ].filter((v) => v != null))];
    state.quoteFocus = {
      entityId: currentEntityId,
      year: null,
      fromFactInspect: true,
      timepointId: stateIds[0] ?? null,
      keys,
      fallback: quotes[0] || '',
      extraQuotes: (fact.citations || []).map((c) => ({
        text: c.quotation || '',
        quotation: c.quotation || '',
        citation: c.citation || '',
        source: c.citation || '',
        dict_entry_id: toPositiveId(c.dictEntryId),
        entryTitle: c.entryTitle || '',
        page: toPositiveId(c.page),
        scope: c.scope || '',
      })),
      relatedEntityIds,
      label,
      index: 0,
      scroll: true,
    };
    requestEvolutionEventDetails(evolutionHost.state.eventFocus);
    stripSelectedRelation.value = null;
    state.scrollOffset = 0;
    onSelection?.(null);
    const svg = svgMountRef.value?.querySelector('svg.live-design-svg');
    if (svg) updateDetails(svg, { refreshTimeline: true });
  }

  function evolutionEventDetailPayload() {
    return buildEvolutionEventDetail({ data: data.get(), focus: evolutionHost.state.eventFocus, selectedId: selectedId.value, entityMap: dataModel.index.entityMap });
  }

  const relationSelection = createRelationSelection({
    data: { get: () => data.get(), entities: () => dataModel.index.entityMap, timepoints: () => dataModel.index.timepointRowById,
      snapshot: () => currentSnapshot.value, pointOwner: timepointOwner, dictionary: entityDictionary, year: currentCanvasYear },
    selection: { link: hierarchySelectedLink, relation: stripSelectedRelation, entityId: selectedId, range: selectedRange, mode: viewMode },
    actions: { resetScroll: () => { state.scrollOffset = 0; }, refresh: refreshTemplate,
      reveal: revealHierarchyEntities, commitRange: commitTimelineRange, select: value => onSelection(value) },
  });

  const {appendLinkHitArea,hierarchyLinkDetailPayload,stripRelationDetailPayload}=relationSelection;
  function selectStripRelation(relation, year, ...rest){
    if (relation) {
      onTimelineContext?.(buildRelationTimelineSeed({
        relation,
        year: clampTimelineYear(year),
        selectedEntity: selectedEntity(),
        data: data.get(),
        entityMap: dataModel.index.entityMap,
        timepointOwner,
      }));
    }
    return relationSelection.selectStripRelation(relation, year, ...rest);
  }

  function currentViewContext(entityOverride, requestedYear = null) {
    const entityMap = dataModel.index.entityMap;
    const entity = entityOverride == null
      ? selectedEntity()
      : entityMap.get(Number(entityOverride?.id ?? entityOverride));
    const snap = currentSnapshot.value;
    const year = snap ? clampTimelineYear(currentCanvasYear()) : null;
    if (!entity || (requestedYear != null && (year == null || Number(requestedYear) !== year))) return null;

    const mode = institutionEvolutionActive.value ? "institution-evolution" : viewMode.value;
    const display = mode === "hierarchy" ? data.getDisplayedHierarchy() : null;
    const sameSnapshot = Boolean(display && display.snapshot === snap);
    return {
      viewMode: mode,
      entity,
      year,
      rangeLabel: selectedRangeLabel(),
      hierarchyEdges: mode === "hierarchy"
        ? (sameSnapshot ? display.edges : [])
        : (snap?.hierarchyEdges || data.get()?.hierarchyEdges || []),
      hierarchyTargetVisible: mode === "hierarchy" ? sameSnapshot && display.entityIds.has(entity.id) : null,
      staffEdges: snap?.staffEdges || data.get()?.staffEdges || [],
      activeTimepoints: activeTimepoints(entity.id),
      entityMap,
    };
  }

  function openScribeAgentFromDetail(opts = {}) {
    const context = currentViewContext(opts.hierarchyEdge?.child ?? opts.entity);
    if (!context) return;
    const isFact = opts.kind === "fact" && opts.fact;
    const seed = buildCanvasViewAgentSeed({
      ...context,
      kind: isFact ? "entity" : (opts.kind || "entity"),
      hierarchyEdge: opts.hierarchyEdge || null,
      relation: opts.relation || null,
      data: data.get(),
      timepointOwner,
    });
    if (seed && isFact) {
      const fact = opts.fact;
      const factLabel = [fact.subtypeLabel, fact.title, fact.rawTime || fact.eraTime].filter(Boolean).join(" · ") || fact.factKey || "沿革图元";
      const badgeText = [fact.subtypeLabel, fact.title].filter(Boolean).join(" · ") || fact.factKey || "图元";
      const entityText = (fact.entities || [])
        .map((e) => `${e.title || `#${e.id}`} (#${e.id}${e.role ? `，${e.role}` : ""})`)
        .join("；");
      const recParts = [
        ...(fact.relationIds || []).map((id) => formatRelationKey(id)),
        ...(fact.stateIds || []).map((id) => `S${id}`),
        ...(fact.dutyAssignmentIds || []).map((id) => `DA${id}`),
        ...(fact.atomicOpIds || []).map((id) => `AO${id}`),
      ].filter(Boolean);
      const citeLines = (fact.citations || []).slice(0, 4).map((c) => {
        const q = String(c.quotation || "").trim();
        const ref = String(c.citation || (c.entryTitle ? `《${c.entryTitle}》${c.page ? ` p.${c.page}` : ""}` : "")).trim();
        return `  - ${q ? `“${q}”` : ""}${ref ? `（${ref}）` : ""}`;
      }).filter((l) => l.trim() !== "-");
      const promptLines = [
        `【沿革图元核查上下文】`,
        fact.factKey ? `- factKey：${fact.factKey}` : "",
        `- 类型：${fact.factKind}${fact.subtypeCode ? ` · #${fact.subtypeCode}` : ""}${fact.subtypeLabel ? ` ${fact.subtypeLabel}` : ""}`,
        fact.title ? `- 标题：${fact.title}` : "",
        fact.subtitle ? `- 副题：${fact.subtitle}` : "",
        (fact.rawTime || fact.eraTime || fact.timeType)
          ? `- 时间：${[fact.rawTime, fact.eraTime].filter(Boolean).join(" / ")}${fact.timeType ? `（${fact.timeType}）` : ""}`
          : "",
        entityText ? `- 涉及实体：${entityText}` : "",
        recParts.length ? `- 关联记录：${recParts.join("、")}` : "",
        citeLines.length ? `- 原文引文：\n${citeLines.join("\n")}` : "",
      ].filter(Boolean);
      seed.fact = fact;
      seed.factKey = fact.factKey || "";
      seed.relationIds = fact.relationIds || [];
      seed.timepointIds = fact.stateIds || [];
      seed.dutyAssignmentIds = fact.dutyAssignmentIds || [];
      if (Number.isFinite(fact.year)) seed.year = fact.year;
      seed.issueBadge = `沿革图元 · ${badgeText}`;
      seed.defaultMessage = `请结合《宋代官制辞典》，核查沿革图元「${factLabel}」的归属、时间与引文是否准确`;
      seed.prompt = promptLines.join("\n");
      seed.promptHint = `请核查沿革图元：${factLabel}`;
    }
    if (seed) onTimelineContext?.(seed);
  }

  function currentViewSnapshotSummary(entityOverride = null, year = null) {
    const context = currentViewContext(entityOverride, year);
    return context ? buildCanvasViewSnapshotSummary(context) : "";
  }

  const detailCoordinator = createDetailCoordinator({
    data: { get: () => data.get(), get entityMap() { return dataModel.index.entityMap; }, getChangeIndex: () => dataModel.index.structuralChangeIndex, titleOf },
    selection: { range: () => selectedRange.value, rangeLabel: selectedRangeLabel, entity: selectedEntity,
      changeGroup: () => changeTrackGroup.value, mode: () => viewMode.value, institutionEvolutionActive: () => institutionEvolutionActive.value,
      eventFocus: () => evolutionHost.state.eventFocus, stripRelation: () => stripSelectedRelation.value,
      hierarchyLink: () => hierarchySelectedLink.value, returnNotice: () => hierarchyReturnNotice.value,
      category: () => selectedCategory.value, rootEntities: hierarchyRootEntities,
      factFocus: () => evolutionHost.state.factFocus || null,
      factQuoteIdx: () => state.factQuoteIdx || 0,
      quoteFocus: () => {
        const focus = state.quoteFocus;
        if (!focus) return null;
        if (focus.fromFactInspect) return focus;
        // 改选了别的机构即作废，回到原机构时不再残留旧高亮
        if (selectedId.value !== focus.entityId) { state.quoteFocus = null; return null; }
        const [start, end] = selectedRange.value;
        // 年份已移出所选范围（用户改选了别的年份）时不再沿用旧记载的引文定位
        return focus.year == null || institutionEvolutionActive.value || (start <= focus.year && focus.year <= end) ? focus : null;
      },
      focusIds: () => evolutionViewStates.value[evolutionCase.value.rootId]?.focusIds },
    dictionary: dictionaryReader,
    payloads: { evolutionEvent: evolutionEventDetailPayload, stripRelation: stripRelationDetailPayload, hierarchyLink: hierarchyLinkDetailPayload },
    geometry: () => ({ folded: leftColumnFolded() || leftPanel.state.detailPanelCollapsed,
      shift: detailPanelShift(), narrow: LEFT_COLUMN_NARROW, extra: leftExtra(), extension: detailPanelExtension() }),
    content: {
      resetScroll: () => { state.scrollOffset = 0; state.quoteScrollInFlight = false; state.quoteScrollToken += 1; },
      requestQuoteScroll: (quote, notice = '') => { state.pendingQuote = quote; state.pendingQuoteNotice = notice; },
      write(binding) {
        detailBounds.value = binding.bounds; detailSections.value = binding.sections;
        const hasPendingQuote = state.pendingQuote != null;
        const quote = state.pendingQuote, notice = state.pendingQuoteNotice;
        state.pendingQuote = null; state.pendingQuoteNotice = '';
        const pendingSection = state.pendingSection; state.pendingSection = null;
        if (hasPendingQuote && quote >= 0) {
          const token = ++state.quoteScrollToken;
          state.quoteScrollInFlight = true;
          nextTick(async () => {
            await detailPanelRef.value?.scrollToQuote(quote);
            if (state.quoteScrollToken === token) state.quoteScrollInFlight = false;
            if (notice) detailPanelRef.value?.showNotice(notice);
          });
        } else {
          if (!state.quoteScrollInFlight) {
            detailScroll.value = state.scrollOffset;
            detailScrollKey.value += 1;
          }
          if (hasPendingQuote && notice) {
            nextTick(() => detailPanelRef.value?.showNotice(notice));
          }
        }
        if (pendingSection) {
          nextTick(() => detailPanelRef.value?.scrollToSection(pendingSection));
        }
      },
    },
    chrome: { layoutDetailHeader, appendDetailCancelAction, appendDictionaryScanAction, headingBaseline: DETAIL_HEADING_BASE },
    actions: { commitTimelineRange, updateInlineOfficialPage, renderTimeline: renderEntityTimelineStrip, renderResizers: renderLeftSectionResizers, openScribeAgent: openScribeAgentFromDetail, selectEntity: selectLinkedEntity, clearFactFocus, selectFactQuote, openScan: openDictionaryScan },
  });
  function updateDetails(...args){return detailCoordinator.updateDetails(...args);}
  function onDetailScroll(top){state.scrollOffset=top;}
  return {state,dictionaryReader,entityDictionary,inlineDetailValues,scanViewerRef,scanView,
    openDictionaryScan,scanPlacementBox,onDetailScroll,updateInlineOfficialPage,cancelSelectedInstitution,
    detailPanelHost,setupDetailPanel,layoutDetailHeader,appendDetailCancelAction,appendDictionaryScanAction,
    entityTimelinePanel,renderEntityTimelineStrip,relationSelection,appendLinkHitArea,
    hierarchyLinkDetailPayload,stripRelationDetailPayload,selectStripRelation,evolutionEventDetailPayload,
    openScribeAgentFromDetail,currentViewSnapshotSummary,
    inspectEvolutionFact,clearFactFocus,
    detailCoordinator,updateDetails};
}
