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
import { updateInlineOfficialPage as refreshOfficialPage } from "../views/composition/renderer.js";
import { svgElement } from "../design/tokens.js";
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
  if (!selection.timeActive.value) return `宋代历史全貌（${data.yearMin}—${data.yearMax}年）`;
  const [start, end] = selection.range.value;
  if (start === data.yearMin && end === data.yearMax) return `宋代历史全貌（${start}—${end}年）`;
  if (start === end) return `公元${start}年制度截面`;
  return `公元${start}—${end}年制度范围`;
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
export function createCanvasDetailState(){return {scrollOffset:0,pendingSection:null,stripFocus:null,quoteFocus:null,pendingQuote:null,pendingQuoteNotice:''};}

/** Detail feature owns scroll/selection-local evidence surfaces; source data stays read-only. */
export function createCanvasDetailFeature({state,data,selection,layout,institutionEvolution,navigation,surface,onSelection,revision=null}) {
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
  const {selectLinkedEntity,revealHierarchyEntities,commitTimelineRange,refreshTemplate}=navigation;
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

  const entityTimelinePanel = createEntityTimelinePanel({
    getMount: () => timelineHtmlMountRef.value, revision,
    data: { get: () => data.get(), entities: () => dataModel.index.entityMap },
    selection: { mode: () => viewMode.value, range: () => selectedRange.value, entity: selectedEntity,
      timeActive: () => timelineSelectionActive.value, focus: () => state.stripFocus, quoteFocus: () => state.quoteFocus,
      institutionEvolutionActive: () => institutionEvolutionActive.value, eventFocus: () => evolutionHost.state.eventFocus,
      relationId: () => stripSelectedRelation.value?.id, yearMin: layout.yearMin, yearMax: layout.yearMax },
    layout: { state: leftPanel.state, header: headerLayout, folded: leftColumnFolded, extra: leftExtra,
      titleY: stripTitleY, detailBottom: detailPanelBottom, detailShift: detailPanelShift, absent: timelineAbsent,
      headingBaseline: DETAIL_HEADING_BASE, font: LEFT_PANEL_FONT, headingScale: CATEGORY_HEADING_SCALE,
      foldToggle: sectionFoldToggle },
    actions: { selectEntity: selectLinkedEntity, selectRelation: selectStripRelation, postEventLink: postEvolutionEventLink,
      focusEvent(entity, event, year) {
        // fromTimeline：详情栏仍显示原文，只高亮这条记载的引文（沿革图上点事件图标仍显示事件详情）
        evolutionHost.state.eventFocus = { entityId: entity.id, ids: [Number(event.id)], relationIds: relationIdsAtTimepoint(event.id), fromTimeline: true };
        state.quoteFocus = timelineQuoteFocus(entity, event, year ?? null);
        requestEvolutionEventDetails(evolutionHost.state.eventFocus);
        stripSelectedRelation.value = null; state.scrollOffset = 0;
        postEvolutionEventLink('evolution:event-focus', [Number(event.id)], year);
        const svg = svgMountRef.value?.querySelector('svg.live-design-svg');
        if (svg) updateDetails(svg);
      },
      activateEvent(entity, event, year) {
        stripSelectedRelation.value = null;
        state.stripFocus = { entityId: entity.id, year, ids: [event.id] };
        state.quoteFocus = timelineQuoteFocus(entity, event, year);
        state.scrollOffset = 0;
        commitTimelineRange([year, year], { beforeRender: () => { selectedId.value = entity.id; } });
      },
      // 时间线“取消选择”：撤销所选记载及其原文高亮，详情回到本机构原文；所选年份不变
      clearQuote() {
        state.quoteFocus = null; state.pendingQuote = null; state.stripFocus = null;
        if (evolutionHost.state.eventFocus?.fromTimeline) {
          evolutionHost.state.eventFocus = null;
          postEvolutionEventLink('evolution:event-focus', [], null);
        }
        state.scrollOffset = 0;
        const svg = svgMountRef.value?.querySelector('svg.live-design-svg');
        if (svg) updateDetails(svg);
      },
      // 无纪年记载：不跳年，只在详情原文中定位其引文
      quoteEvent(entity, event) {
        stripSelectedRelation.value = null;
        state.quoteFocus = timelineQuoteFocus(entity, event, null);
        state.scrollOffset = 0;
        const svg = svgMountRef.value?.querySelector('svg.live-design-svg');
        if (svg) updateDetails(svg, { refreshTimeline: false });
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
    return { entityId: entity.id, year, timepointId: event.id, keys: [`T${event.id}`],
      fallback: '', label: `${String(item.raw_time || item.time || '').trim() || '年月未载'}　${String(item.event || '').trim() || '未载事件'}`,
      index: 0, scroll: true };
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
  function selectStripRelation(...args){return relationSelection.selectStripRelation(...args);}

  const detailCoordinator = createDetailCoordinator({
    data: { get: () => data.get(), get entityMap() { return dataModel.index.entityMap; }, getChangeIndex: () => dataModel.index.structuralChangeIndex, titleOf },
    selection: { range: () => selectedRange.value, rangeLabel: selectedRangeLabel, entity: selectedEntity,
      changeGroup: () => changeTrackGroup.value, mode: () => viewMode.value, institutionEvolutionActive: () => institutionEvolutionActive.value,
      eventFocus: () => evolutionHost.state.eventFocus, stripRelation: () => stripSelectedRelation.value,
      hierarchyLink: () => hierarchySelectedLink.value, returnNotice: () => hierarchyReturnNotice.value,
      category: () => selectedCategory.value, rootEntities: hierarchyRootEntities,
      quoteFocus: () => {
        const focus = state.quoteFocus;
        if (!focus) return null;
        // 改选了别的机构即作废，回到原机构时不再残留旧高亮
        if (selectedId.value !== focus.entityId) { state.quoteFocus = null; return null; }
        const [start, end] = selectedRange.value;
        // 年份已移出所选范围（用户改选了别的年份）时不再沿用旧记载的引文定位
        return focus.year == null || (start <= focus.year && focus.year <= end) ? focus : null;
      },
      focusIds: () => evolutionViewStates.value[evolutionCase.value.rootId]?.focusIds },
    dictionary: dictionaryReader,
    payloads: { evolutionEvent: evolutionEventDetailPayload, stripRelation: stripRelationDetailPayload, hierarchyLink: hierarchyLinkDetailPayload },
    geometry: () => ({ folded: leftColumnFolded() || leftPanel.state.detailPanelCollapsed,
      shift: detailPanelShift(), narrow: LEFT_COLUMN_NARROW, extra: leftExtra(), extension: detailPanelExtension() }),
    content: { resetScroll: () => { state.scrollOffset = 0; }, requestQuoteScroll: (quote, notice = '') => { state.pendingQuote = quote; state.pendingQuoteNotice = notice; }, write(binding) {
      detailBounds.value = binding.bounds; detailSections.value = binding.sections;
      detailScroll.value = state.scrollOffset; detailScrollKey.value += 1;
      if (state.pendingQuote != null) {
        const quote = state.pendingQuote, notice = state.pendingQuoteNotice; state.pendingQuote = null; state.pendingQuoteNotice = '';
        nextTick(() => {
          if (quote >= 0) detailPanelRef.value?.scrollToQuote(quote);
          if (notice) detailPanelRef.value?.showNotice(notice);
        });
      }
      if (state.pendingSection) {
        const key = state.pendingSection; state.pendingSection = null;
        nextTick(() => detailPanelRef.value?.scrollToSection(key));
      }
    } },
    chrome: { layoutDetailHeader, appendDetailCancelAction, appendDictionaryScanAction, headingBaseline: DETAIL_HEADING_BASE },
    actions: { commitTimelineRange, updateInlineOfficialPage, renderTimeline: renderEntityTimelineStrip, renderResizers: renderLeftSectionResizers },
  });
  function updateDetails(...args){return detailCoordinator.updateDetails(...args);}
  function onDetailScroll(top){state.scrollOffset=top;}
  return {state,dictionaryReader,entityDictionary,inlineDetailValues,scanViewerRef,scanView,
    openDictionaryScan,scanPlacementBox,onDetailScroll,updateInlineOfficialPage,cancelSelectedInstitution,
    detailPanelHost,setupDetailPanel,layoutDetailHeader,appendDetailCancelAction,appendDictionaryScanAction,
    entityTimelinePanel,renderEntityTimelineStrip,relationSelection,appendLinkHitArea,
    hierarchyLinkDetailPayload,stripRelationDetailPayload,selectStripRelation,evolutionEventDetailPayload,
    detailCoordinator,updateDetails};
}
