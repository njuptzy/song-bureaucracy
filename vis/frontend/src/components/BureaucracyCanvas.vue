<template>
  <div ref="hostRef" class="design-template"
    :class="{ loading: loading, 'revision-panel-active': revisionPanelActive, 'edit-mode': editMode }">
    <div v-if="error" class="template-message">{{ error }}</div>
    <div v-else-if="loading" class="template-message">{{ t('vue.bureaucracyCanvas.loadingTheSvgCanvas') }}</div>
    <DesignStage ref="designStageRef" @resize="positionEvolutionFrame" @pointerdown.capture="dismissCanvasPickers">
      <template #svg>
        <div ref="svgMountRef" class="svg-mount" @pointerdown.capture="onSvgMountPointerDown" @click.capture="guardReparentClick"></div>
      </template>
      <template #html>
        <CanvasPanels :surface="panelSurface" :search="searchEntities" :font-family="LEFT_PANEL_FONT"
          :bind-timeline="bindTimelinePanel" :bind-details="bindDetailPanel"
          @select="selectSearchResult" @search-open="onSearchOpenChange" @detail-scroll="onDetailScroll"
          @source-reference="request => emit('source-reference', request)">
          <template #source-sidebar><slot name="source-sidebar" /></template>
        </CanvasPanels>
      </template>
    </DesignStage>
    <DictionaryPageButtons ref="scanViewerRef" hide-trigger :pages="scanView.pages" :entry-title="scanView.title"
      :placement-box="scanPlacementBox" />
    <div v-if="reparentDragLabel" class="hierarchy-drag-label" :style="reparentDragStyle">{{ reparentDragLabel }}</div>
    <HierarchyChangeHover :card="hierarchyChangeHover" @element="bindHierarchyHoverElement"
      @keep="keepHierarchyChangeHover" @leave="scheduleHideHierarchyChangeHover" />
    <StepChangeDetails :open="stepDetailsOpen && viewMode === 'hierarchy'" :lines="stepDetailLines"
      :prefix="stepReveal?.prefix || ''" @close="stepDetailsOpen = false" />
    <MonthPicker :picker="monthPicker && monthPicker.year === singleSelectedYear() && viewMode === 'hierarchy' ? monthPicker : null"
      :options="monthOptions" :event-options="monthEventOptions" :active-moment="activeIntraYearMoment()"
      @close="monthPicker = null" @select="selectHierarchyMonth" />
    <ComparisonPicker :picker="viewMode === 'hierarchy' ? comparePicker : null" :current-text="compareCurrentText"
      v-model:year-input="compareYearInput" :year="compareYear" :min-year="YEAR_MIN" :max-year="YEAR_MAX"
      :options="compareOptions" @close="closeComparePicker" @select="compareToMoment" />

    <EvolutionHost :frame-case="evolutionFrameCase" :frame-key="evolutionFrameKey" :frame-src="evolutionFrameSrc"
      :frame-style="evolutionFrameStyle" :jump="evolutionJump" :undated="evolutionUndated" :current-case="evolutionCase"
      :bind-frame="evolutionHost.bindFrame" @ready="postEvolutionAxis(); postEvolutionViewState()"
      @toggle-undated="toggleEvolutionUndated" @leave="leaveInstitutionEvolutionView" />
    <span v-if="evolutionEntryNotice" class="focus-navigation-status" role="status">{{ label(evolutionEntryNotice) }}</span>
    <span class="sr-only" aria-live="polite">{{ label(evidenceReviewAnnouncement) }}</span>
    <span v-if="focusNavigationStatus.includes('失败')"
      class="focus-navigation-status" role="status">{{ label(focusNavigationStatus) }}</span>
  </div>
</template>

<script setup>
import { t, label, locale } from '../text/dict.js';
/**
 * 核心可视化主画布组件：承载 1920×1080 SVG 模板舞台，协调机构层级视图、官职编制视图、机构沿革 iframe、左栏检索/详情及底部时间轴。
 */
import * as evolutionEvidence from "../views/evolution_host/use_evolution_host.js";
import { createEvolutionTimeline, createEvolutionNavigation } from "../views/evolution_host/use_evolution_host.js";
import { createCanvasFoundation, CANVAS_PROPS, CANVAS_EVENTS, createCanvasControls, createCanvasComposition, createCanvasRenderer, useCanvasLifecycle } from "../app/canvas_runtime.js";
import { createCanvasObservationFeature, createCanvasDetailFeature, createCanvasDetailState, createHierarchyNavigationFeature, createCanvasEntitySelection, createCanvasNavigation } from "../app/canvas_features.js";
import { useHierarchyView } from '../views/hierarchy/use_hierarchy_view.js';
import CanvasPanels from '../panels/CanvasPanels.vue';
import { createTimelineLayers } from "../panels/timeline_panel.js";
import { createCanvasDataObserver, createCanvasSession } from "../state/canvas_state.js";
import { hierarchyChangeHoverPayload as buildHierarchyHover } from "../domain/hierarchy_model.js";
import { createReparentPreview, previewHierarchyEdges, createHierarchyReparentDrag, reparentProposalKey } from "../views/hierarchy/reparent.js";
import { createChangeText } from "../domain/change_analysis.js";
import { createHierarchyExpansionSession } from "../state/canvas_state.js";
import HierarchyChangeHover from '../panels/HierarchyChangeHover.vue';
import StepChangeDetails from '../panels/StepChangeDetails.vue';
import MonthPicker from '../panels/MonthPicker.vue';
import ComparisonPicker from '../panels/ComparisonPicker.vue';
import EvolutionHost from '../views/evolution_host/EvolutionHost.vue';
import { useEvolutionHost, EVOLUTION_FRAME_BOTTOM } from '../views/evolution_host/use_evolution_host.js';
import { drawHierarchyStepControls } from "../panels/change_controls.js";
import { fitVerticalBarLabel as renderVerticalBarLabel, fitQuotaLabel as renderQuotaLabel, fitDynamicNodeLabel } from "../text/labels.js";
import { INLINE_COMPOSITION } from "../layout/composition_layout.js";
import { LEFT_FRAME_TOP, LEFT_FRAME_LEFT, LEFT_PANEL_SHIFT, LEFT_COMPACT, LEFT_PANEL_FONT } from "../panels/left_panel.js";
import { createHierarchyTransition } from "../views/hierarchy/temporal_motion.js";
import { computed, ref, toRaw, watch } from "vue";
import DictionaryPageButtons from "./DictionaryPageButtons.vue";
import DesignStage from "../stage/DesignStage.vue";
import { localizeCanvasShell, prepareDesignFonts } from "../design/tokens.js";
import { sourceMainRight } from "../layout/panel_layout.js";
import { entityInstitutionGroup, institutionGroupId } from "../domain/hierarchy_model.js";
import { entityRoleLetter } from "../domain/entity_detail.js";
import { orderForMoveEdges } from "../layout/hierarchy_motion.js";

const { nodeChangeLines, staffChangeDescription, intraYearChangeLines } = createChangeText(titleOf);
const props = defineProps(CANVAS_PROPS);
const emit = defineEmits(CANVAS_EVENTS);
const { VIEW_MODES, initialState, canvasStore, surface, viewMode, viewModeLocked, headerLayout, contentShift,
  timelineAbsent, YEAR_MIN, YEAR_MAX, TIMELINE_SCALE_END, dataModel, timelineGeometry, leftPanel, compositionContentBounds
} = createCanvasFoundation({ props, emit, observedEntityId, renderTemplate });
const { panelSurface, bindTimelinePanel, bindDetailPanel, designStageRef, liveSvgRoot, searchBounds, timelineHtmlMountRef, detailPanelRef, detailBounds, detailSections, detailScroll, detailScrollKey, reparentDragLabel, reparentDragStyle, hostRef, svgMountRef, loading, error } = surface;

function onSearchOpenChange(open) {
  leftPanel.state.entitySearchListOpen = open;
  emitSettingsLayout();
}
function onDetailScroll(top) { detailState.scrollOffset = top; }

const reparentDrag = createHierarchyReparentDrag({
  getModel: () => ({ data: toRaw(props.data), snapshot: currentSnapshot.value,
    selectedId: selectedId.value, enabled: props.hierarchyReparentEnabled, viewMode: viewMode.value }),
  getEntity: id => dataModel.index.entityMap.get(id),
  getStage: () => designStageRef.value, getMount: () => svgMountRef.value,
  onBeforeDrag: () => observationController.cancelPending(),
  onProposal: result => emit("hierarchy-reparent", result),
  onDragState: active => emit("hierarchy-drag-state", active),
  onLabel: (label, style) => { reparentDragLabel.value = label; if (style) reparentDragStyle.value = style; },
  onApply: (proposal, before) => applyReparentLayout(proposal, before),
});
const { cancel: cancelReparentDrag, guardClick: guardReparentClick, start: startHierarchyReparent } = reparentDrag;
const reparentLayoutProposal = ref(null);
function proposeHierarchyReparent(parentId, relationId, childId = selectedId.value) {
  return reparentDrag.propose(parentId, relationId, childId);
}
function onSvgMountPointerDown(event) { startHierarchyReparent(event); }

const { evidenceReviewAnnouncement, hierarchySelectedLink, stripSelectedRelation, selectedRange, pendingRange, timelineSelectionActive, selectedId, jumpHighlightId, jumpHighlightOfficialId, evolutionEntryContext, hierarchyReturnNotice, changeTrackEntityId, changeTrackGroup, focusedTransition, compositionFocusId, selectedCategory, expandedDetailId, inlineDetailField, inlineDetailOfficialId, persistedHierarchyExpansion, rowCollapseEnabled, showVirtualNodes, hierarchyAnimationEnabled, intraYearMoment, intraYearAnchorId, observationCleared, comparePicker, monthPicker, compareYearInput, pinnedNodeChange, navigationStep, nodeChangeGroupFocus, stepReveal, ghostDetailSelection, stepDetailsOpen } = canvasStore;

let jumpHighlightStartedAt = 0;
const JUMP_HIGHLIGHT_PULSE_MS = 2400;
const detailState = createCanvasDetailState();

const hierarchyView = useHierarchyView({
  data: { read: () => toRaw(props.data), index: () => dataModel.index, snapshot: () => currentSnapshot.value,
    edges: () => reparentPreviewEdges.value, year: () => singleSelectedYear(), timeline: () => changeAnalysis.state.timeline },
  state: { selectedCategory, viewMode, selectedId, rowCollapseEnabled, showVirtualNodes, stepReveal,
    timelineSelectionActive, selectedRange, intraYearAnchorId, hierarchyReturnNotice, changeTrackGroup,
    hierarchySelectedLink, stripSelectedRelation, expandedDetailId, inlineDetailOfficialId,
    ghostDetailSelection, jumpHighlightId, inlineDetailField },
  layout: () => ({ hidden: institutionEvolutionActive.value, previewId: reparentLayoutProposal.value?.childId,
    highlightStartedAt: jumpHighlightStartedAt, contentShift: contentShift(), leftColumnFolded: leftColumnFolded(),
    area: { left: mainAreaLeft(), right: sourceMainRight(props.sourcePanelOpen, props.sourcePanelWidth),
      top: 118 + contentShift(), bottom: headerLayout().compact ? TREE_AREA_BOTTOM_COMPACT : 850 } }),
  composition: () => compositionFeature,
  steps: () => ({ controller: stepController, evidence: stepEvidence }), observation: () => observationController,
  actions: { getSvg: () => svgMountRef.value?.querySelector('svg.live-design-svg'), refresh: refreshTemplate,
    resetDetailScroll: () => { detailState.scrollOffset = 0; }, changeSummary: (...args) => observationFeature.entitySummary(...args),
    titleOf, jump: (...args) => navigationFeature.jumpToNodeChange(...args), hoverPayload: hierarchyChangeHoverPayload,
    orderForest: (...args) => orderForMoveEdges(...args), linkHit: (...args) => relationSelection.appendLinkHitArea(...args) },
});
const { model: hierarchyModel, pan: hierarchyPan, presentation: hierarchyPresentation, renderer: hierarchyRenderer } = hierarchyView;
const { styleGhostNode, appendStepChangeFrame, moveArrows, hierarchyChangeHover, hierarchyHoverCard,
  bindHierarchyHoverElement, nodeStructuralChangeSummary, updateObservedNodeChangeIndicators,
  stylePossibleInstitutionNode, appendRowChangeChars, keepHierarchyChangeHover,
  hideHierarchyChangeHover, scheduleHideHierarchyChangeHover, showHoverCard } = hierarchyPresentation;
const { expansion: hierarchyExpansion, rows: hierarchyRows, expandAllChangedBranches } = hierarchyModel;
const { entityActive, hierarchyEdgesForView, childrenFor, entityCategory, hierarchyRootEntities, categoryFocus, hierarchySubtreeIds } = hierarchyModel.queries;

const compositionFeature = createCanvasComposition({
  data: { get: () => props.data, index: () => dataModel.index, snapshot: () => currentSnapshot.value, children: childrenFor, staff: (...args) => entitySelection.staffFor(...args) },
  selection: { id: selectedId, expanded: expandedDetailId, official: inlineDetailOfficialId, field: inlineDetailField,
    highlight: jumpHighlightOfficialId, highlightStart: () => jumpHighlightStartedAt, pulseMs: JUMP_HIGHLIGHT_PULSE_MS,
    reparentChild: () => reparentLayoutProposal.value?.childId, focus: (...args) => entitySelection.graphFocusEntity(...args) },
  step: { reveal: stepReveal, observedId: observedEntityId, isRenamed: (...args) => observationController.isRenamed(...args),
    marks: () => stepRevealMarks(), clearBase: () => { stepController.state.base = null; } },
  geometry: { bounds: () => compositionContentBounds() },
  presentation: { fitNodeLabel: fitDynamicNodeLabel, fitVerticalBarLabel, fitQuotaLabel, setText,
    detailValues: (...args) => detailFeature.inlineDetailValues(...args), staffMarks: (...args) => observationFeature.staffMarks(...args),
    updatePage: (...args) => detailFeature.updateInlineOfficialPage(...args),
    appendRowChanges: appendRowChangeChars, ghost: styleGhostNode, stepFrame: appendStepChangeFrame, possible: stylePossibleInstitutionNode },
  actions: { resetScroll: () => { detailState.scrollOffset = 0; }, refresh: refreshTemplate, selectEntity: (...args) => entitySelection.selectLinkedEntity(...args),
    showHover: showHoverCard, scheduleHideHover: scheduleHideHierarchyChangeHover, hideHover: hideHierarchyChangeHover },
});
const { model: compositionModel, inline: inlineComposition, renderDynamicComposition } = compositionFeature;
const { displayStaffFor } = compositionModel;

let reduceMotionQuery = null;
const hierarchyTransition = createHierarchyTransition({ isReducedMotion: () => Boolean(reduceMotionQuery?.matches) });
const { cancelHierarchyTransition, playHierarchyTransition } = hierarchyTransition;

const entitySelection = createCanvasEntitySelection({
  data: { get: () => props.data, index: () => dataModel.index, snapshot: () => dataModel.currentSnapshot.value,
    yearSnapshot: (...args) => dataModel.yearSnapshot(...args), yearMin: YEAR_MIN, yearMax: YEAR_MAX },
  selection: { id: selectedId, mode: viewMode, category: selectedCategory, range: selectedRange,
    pending: pendingRange, timeActive: timelineSelectionActive, moment: intraYearMoment, transition: focusedTransition },
  composition: { expanded: expandedDetailId, official: inlineDetailOfficialId, focus: compositionFocusId },
  hierarchy: { expansion: () => hierarchyExpansion, focusPan: id => { hierarchyPan.focusId = id; },
    edges: hierarchyEdgesForView, category: entityCategory, active: entityActive, categoryFocus },
  actions: { resetDetailScroll: () => { detailState.scrollOffset = 0; }, resetCompositionScroll: () => { inlineComposition.scrollOffset = 0; },
    refresh: refreshTemplate, render: renderTemplate },
});
const { selectLinkedEntity, searchEntities, locateSearchEntity, focusHierarchyContext, revealHierarchyEntities,
  selectedEntity, staffEdgesForView, templateSelectionCategory, selectedRangeLabel } = entitySelection;
function titleOf(...args) { return entitySelection.titleOf(...args); }

const { currentSnapshot, yearSnapshot, singleSelectedYear, activeIntraYearMoment, currentIntraYearStages, currentCanvasYear } = dataModel;
const { scale: yearScale, designX: designTimelineX } = timelineGeometry;
const evolutionEntryNotice = ref("");

const evolutionHost = useEvolutionHost({
  initialState, yearMin: YEAR_MIN,
  versions: { data: () => props.dataVersion, draft: () => props.draftVersion, modelResult: () => props.modelResult },
  selection: { selectedId, compositionFocusId, viewMode, selectLinked: id => selectLinkedEntity(id) },
  data: { getEntity: id => dataModel.index.entityMap.get(Number(id)), getSnapshot: () => currentSnapshot.value },
  frame: { getStage: () => designStageRef.value, getBounds: () => ({ x: mainAreaLeft(), y: LEFT_FRAME_TOP,
    width: timelineGeometry.state.frameRight - mainAreaLeft(), height: EVOLUTION_FRAME_BOTTOM - LEFT_FRAME_TOP }) },
  timeline: { yearX: year => yearScale(year), refreshWarp: () => evolutionTimeline.refresh() },
  details: { onEvent: message => evolutionNavigation.onEvolutionEventMessage(message), onExternalRelation: message => evolutionNavigation.onEvolutionExternalRelation(message),
    refresh: options => { const svg = svgMountRef.value?.querySelector("svg.live-design-svg"); if (svg) updateDetails(svg, options); } },
  render: () => renderTemplate(), onModelContext: value => emit("model-context", value),
  onRelationIds: ids => emit("relation-entity-ids", ids),
});
const { currentCase: evolutionCase, active: institutionEvolutionActive, frameCase: evolutionFrameCase, frameKey: evolutionFrameKey, frameSrc: evolutionFrameSrc, frameStyle: evolutionFrameStyle,
  descriptorFor: evolutionDescriptorFor, cancelSelection: cancelEvolutionSelectionTimer, position: positionEvolutionFrame,
  postAxis: postEvolutionAxis, postViewState: postEvolutionViewState, postSelection: postEvolutionSelection,
  focusEntity: focusEvolutionEntity, toggleUndated: toggleEvolutionUndated, syncRoute: syncEvolutionRoute } = evolutionHost;
const { entity: evolutionEntity, caseKey: evolutionCaseKey, on: institutionEvolutionOn, range: evolutionYearRange,
  viewStates: evolutionViewStates, undated: evolutionUndated } = evolutionHost.refs;

function applyTimelineFrame() {
  timelineGeometry.apply({ institutionEvolutionActive: institutionEvolutionActive.value, sourcePanelOpen: props.sourcePanelOpen,
    sourcePanelWidth: props.sourcePanelWidth, mainAreaLeft: mainAreaLeft(),
    range: evolutionYearRange.value, warp: evolutionHost.state.warp });
}

const { leftExtra, leftColumnFolded, mainAreaLeft, categoryFolded, settingsButtonWidth, settingsButtonX, settingsControlY, leftCompact } = leftPanel.geometry;
const { emitSettingsLayout, renderCategoryFoldToggle, renderLeftColumnFold, renderSettingsSection } = leftPanel;

const expansionSession = createHierarchyExpansionSession({
  expansion: hierarchyExpansion, expandedDetailId, inlineDetailOfficialId, selectedId,
  persistedHierarchyExpansion, composition: inlineComposition, pan: hierarchyPan,
});
const { captureHierarchyExpansion, syncPersistedHierarchyExpansion, applyHierarchyExpansion } = expansionSession;

hierarchyExpansion.lastExpandedInstitutionGroupId = institutionGroupId(
  "中央机构",
  entityInstitutionGroup(dataModel.index.titleMap.get("尚书省"), "中央机构")
);
hierarchyExpansion.expandedInstitutionGroupIds = [hierarchyExpansion.lastExpandedInstitutionGroupId];
if (initialState.hierarchyExpansion) applyHierarchyExpansion(initialState.hierarchyExpansion);

const reparentPreviewEdges = computed(() => previewHierarchyEdges(
  currentSnapshot.value?.hierarchyEdges || props.data.hierarchyEdges || [],
  reparentLayoutProposal.value
));

const reparentPreview = createReparentPreview({
  proposalRef: reparentLayoutProposal, expansion: hierarchyExpansion,
  reveal: { get visibleIds() { return stepController.state.visibleIds; }, set visibleIds(value) { stepController.state.visibleIds = value; } },
  pan: hierarchyPan,
  getSvg: () => svgMountRef.value?.querySelector('svg.live-design-svg'), getMode: () => viewMode.value,
  getSnapshot: () => currentSnapshot.value, getEntity: id => dataModel.index.entityMap.get(id), reducedMotion: () => Boolean(reduceMotionQuery?.matches),
  captureHierarchyExpansion, focusHierarchyContext, hierarchySubtreeIds,
  restoreExpansionKeepingPan: (...args) => navigationFeature.restoreExpansionKeepingPan(...args),
  refreshTemplate, onDragState: active => emit('hierarchy-drag-state', active),
});
const { applyReparentLayout, clearReparentLayout } = reparentPreview;

function setEvolutionEntryContext(entityId, sourceView) {
  const year = currentCanvasYear();
  evolutionEntryContext.value = { entryYear: year, entryEntityId: entityId ?? null, currentYear: year, sourceView: sourceView || viewMode.value };
}

const canvasSession = createCanvasSession({
  selection: { viewMode, viewModeLocked, selectedRange, pendingRange, timelineSelectionActive,
    selectedId, intraYearAnchorId, intraYearMoment, observationCleared, selectedCategory },
  hierarchy: { rowCollapseEnabled, showVirtualNodes, persistedHierarchyExpansion, hierarchyExpansion,
    expandedDetailId, inlineDetailOfficialId, applyHierarchyExpansion, hierarchyReturnNotice,
    hierarchySelectedLink, stripSelectedRelation, jumpHighlightId, jumpHighlightOfficialId },
  evolution: { evolutionEntryNotice, changeTrackEntityId, changeTrackGroup, focusedTransition },
  composition: { compositionFocusId },
  institutionEvolution: { state: evolutionHost.state, institutionEvolutionOn, evolutionCaseKey, evolutionCase, evolutionEntity, evolutionViewStates, evolutionFrameKey,
    cancelEvolutionSelectionTimer, evolutionDescriptorFor, syncEvolutionRoute, postEvolutionSelection, postEvolutionViewState },
  viewModes: VIEW_MODES, yearMin: YEAR_MIN, yearMax: YEAR_MAX,
  getFixedViewMode: () => props.fixedViewMode, initialHierarchyJump: initialState.hierarchyJump,
  renderTemplate, flushTimelineRefresh: (rebindStatic = false) => refreshTemplate({ rebindStatic }),
  onStateChange: (state, options) => emit('state-change', state, options),
  onDetailEntityChange: id => emit('detail-entity-change', id),
});
const { restoreCanvasState } = canvasSession;

defineExpose({ restoreCanvasState, proposeHierarchyReparent, focusEvolutionEntity });
evolutionHost.connect();
// 沿革事件焦点（左栏时间线点记载或图上点事件）上报给右栏，关系栏据此只列该事件的关系；
// 同步触发，保证“点记载下的关系子行”时关系选中晚于事件焦点到达
watch(() => evolutionHost.state.eventFocus, (focus) => emit("event-focus-change", focus
  ? {
      entityId: focus.entityId,
      fromCaseChange: Boolean(focus.fromCaseChange),
      label: focus.label || "",
      timepointIds: [...(focus.ids || [])],
      relationIds: [...(focus.relationIds || [])],
      evidenceTimepointIds: Array.isArray(focus.evidenceTimepointIds) ? [...focus.evidenceTimepointIds] : null,
      evidenceRelationIds: Array.isArray(focus.evidenceRelationIds) ? [...focus.evidenceRelationIds] : null,
      quotes: Array.isArray(focus.quotes) ? [...focus.quotes] : [],
    }
  : null), { flush: "sync" });

const timepointOwner = timepointId => evolutionEvidence.timepointOwner(props.data, timepointId);
const relationIdsAtTimepoint = timepointId => evolutionEvidence.relationIdsAtTimepoint(props.data, timepointId);
const evolutionEventEntityIds = focus => evolutionEvidence.evolutionEventEntityIds(props.data, focus);
const requestEvolutionEventDetails = focus => emit("details-request", { entityIds: evolutionEventEntityIds(focus) });
// 严格按调用方提供的 timepointIds / relationIds 联动沿革图高亮，不再自动把时间点扩散为所有挂接其上的无关编制隶属关系
const postEvolutionEventLink = (type, timepointIds, year = null, relationIds = []) =>
  evolutionHost.post({ type, timepointIds, year, relationIds });

const evolutionNavigation = createEvolutionNavigation({
  host: evolutionHost,
  data: { get: () => props.data, entities: () => dataModel.index.entityMap, snapshot: yearSnapshot,
    singleYear: singleSelectedYear, yearMin: YEAR_MIN, yearMax: YEAR_MAX },
  selection: { entity: selectedId, mode: viewMode, compositionFocus: compositionFocusId, locked: viewModeLocked,
    notice: evolutionEntryNotice, relation: stripSelectedRelation, link: hierarchySelectedLink },
  actions: { render: renderTemplate, setEntry: setEvolutionEntryContext, enterOfficer: (...args) => canvasNavigation.enterEvolutionView(...args),
    returnHierarchy: (...args) => canvasNavigation.openHierarchyFromEvolution(...args), requestDetails: requestEvolutionEventDetails,
    resetScroll: () => { detailState.scrollOffset = 0; }, setStripFocus: focus => { detailState.stripFocus = focus; },
    commitRange: commitTimelineRange, svg: () => svgMountRef.value?.querySelector('svg.live-design-svg'),
    updateDetails, select: value => emit('selection-change', value) },
});
const { jump: evolutionJump, evolutionEntryEntity, enterInstitutionEvolutionView,
  leaveInstitutionEvolutionView, evolutionHierarchyTarget } = evolutionNavigation;

/**
 * 搜索结果选中：沿革视图里选中机构时直接切到该机构的沿革图；官职没有独立沿革页，其余情况照常在当前视图定位。
 * @param {object} entity 搜索命中的实体
 */
function selectSearchResult(entity) {
  if (institutionEvolutionActive.value && entity?.type === "机构") {
    enterInstitutionEvolutionView(entity.id, "hierarchy");
    return;
  }
  locateSearchEntity(entity);
}

const evolutionTimeline = createEvolutionTimeline({
  getSvg: () => svgMountRef.value?.querySelector('svg.live-design-svg'),
  getWarp: () => institutionEvolutionActive.value ? evolutionHost.state.warp : null,
  scale: yearScale, bottom: EVOLUTION_FRAME_BOTTOM, render: renderTemplate,
  applyFrame: applyTimelineFrame, bindAxis: (...args) => timelineLayers.bindTimelineRange(...args),
});

const dataObserver = createCanvasDataObserver({
  getData: () => props.data, model: { rebuild: data => dataModel.rebuild(toRaw(data)), invalidate: dataModel.invalidate },
  getMount: () => svgMountRef.value,
  getDetailContext: () => ({ selectedId: selectedId.value,
    focusIds: institutionEvolutionActive.value ? evolutionViewStates.value[evolutionCase.value.rootId]?.focusIds || [] : [],
    relationSelected: hierarchySelectedLink.value || stripSelectedRelation.value,
    eventEntityIds: evolutionHost.state.eventFocus ? evolutionEventEntityIds(evolutionHost.state.eventFocus) : [] }),
  resetReveal: () => { navigationStep.value = null; stepReveal.value = null; ghostDetailSelection.value = null; stepController.state.visibleIds = null; },
  scheduleChanges: (...args) => observationFeature.schedule(...args), updateDetails, refreshTemplate,
});
dataObserver.connect();

function setText(element, text) {
  if (!element) return;
  element.replaceChildren(document.createTextNode(String(text ?? "")));
}
function fitVerticalBarLabel(label, fullTitle, rect) { renderVerticalBarLabel(label, fullTitle, rect, INLINE_COMPOSITION); }
function fitQuotaLabel(quota, person, edge, rect) { renderQuotaLabel(quota, person, edge, rect, INLINE_COMPOSITION); }
function entityTypeLetter(entity) {
  return entityRoleLetter(entity, {
    staffEdges: currentSnapshot.value?.staffEdges || [],
    allStaffEdges: props.data?.staffEdges || [],
    timepoints: props.data?.timepoints?.[String(entity?.id)] || [],
    year: currentSnapshot.value?.year ?? null,
    collectiveIds: dataModel.index.collectiveEntityIds,
  });
}
function quotaText(edge) {
  const quota = edge.staff_quota ? t('vue.bureaucracyCanvas.quotaPeople', { count: edge.staff_quota }) : t('vue.bureaucracyCanvas.quotaUnrecorded');
  return t('vue.bureaucracyCanvas.officeAndQuota', { office: titleOf(edge.official), quota, type: edge.staff_type ? t('vue.bureaucracyCanvas.quotaType', { type: label(edge.staff_type) }) : "" });
}

const detailFeature = createCanvasDetailFeature({
  state: detailState,
  data: { get: () => props.data, model: dataModel, entities: entitySelection, childrenFor, hierarchyRootEntities, quotaText, entityTypeLetter },
  selection: { selectedId, selectedRange, viewMode, expandedDetailId, inlineDetailOfficialId,
    hierarchySelectedLink, stripSelectedRelation, changeTrackGroup, hierarchyReturnNotice, selectedCategory, timelineSelectionActive },
  layout: { leftPanel, headerLayout, timelineAbsent, yearMin: YEAR_MIN, yearMax: YEAR_MAX },
  institutionEvolution: { host: evolutionHost, active: institutionEvolutionActive, viewStates: evolutionViewStates, currentCase: evolutionCase,
    timepointOwner, relationIdsAtTimepoint, requestEvolutionEventDetails, postEvolutionEventLink },
  navigation: { selectLinkedEntity, revealHierarchyEntities, commitTimelineRange, refreshTemplate },
  surface: { hostRef, svgMountRef, timelineHtmlMountRef, detailPanelRef, detailBounds, detailSections, detailScroll, detailScrollKey },
  onSelection: value => emit('selection-change', value),
  // 时间线记载行内编辑：草稿交给 App 的修订工作区，回调返回错误信息（成功为 null）
  revision: { locked: () => props.timepointEditLocked,
    version: () => JSON.stringify([props.dataVersion, props.draftVersion]),
    save: payload => new Promise(resolve => emit("timepoint-edit", payload, resolve)) },
});
const { dictionaryReader, scanViewerRef, scanView, scanPlacementBox, detailPanelHost, entityTimelinePanel, relationSelection, detailCoordinator } = detailFeature;
const { setupDetailPanel } = detailPanelHost;
function updateDetails(...args) { return detailCoordinator.updateDetails(...args); }

const DESIGN_ASSET_VERSION = encodeURIComponent(__APP_BUILD_ID__);
const versionedDesignAsset = (path) => `${path}?v=${DESIGN_ASSET_VERSION}`;

const renderDynamicHierarchy = svg => hierarchyRenderer.render(svg);
const renderSelectedYearHeader = (...args) => timelineLayers.renderSelectedYearHeader(...args);
function populateCenter(svg) {
  if (viewMode.value === "hierarchy") renderDynamicHierarchy(svg);
  else renderDynamicComposition(svg);
  renderSelectedYearHeader(svg);
}
function intraYearChangeText(changes) {
  return intraYearChangeLines(changes).join("；");
}

const timelineLayers = createTimelineLayers({
  getData: () => toRaw(props.data), getIndex: () => dataModel.index,
  selection: { viewMode, timelineSelectionActive, pendingRange, selectedRange, pinnedNodeChange,
    stepReveal, stepDetailsOpen, monthPicker, comparePicker },
  observation: { nodeChangeSubject: (...args) => observationFeature.subject(...args), currentIntraYearStages, singleSelectedYear, activeIntraYearMoment, observedEntityId,
    currentStageChangeInfo: () => currentStageChangeInfo(), stageContaining: (...args) => stageContaining(...args),
    nodeChangeEvidence: (...args) => observationFeature.evidence(...args), nodeChangeLines, titleOf, intraYearChangeText, progress: () => nodeChangeProgress.value },
  calendar: { yearMin: YEAR_MIN, yearMax: YEAR_MAX, scaleEnd: TIMELINE_SCALE_END, institutionEvolutionActive, evolutionYearRange },
  geometry: { state: timelineGeometry.state, scale: yearScale, headerLayout, selectedRangeLabel },
  actions: { commitTimelineRange, openHierarchyMonthPicker: (...args) => timePickers.openHierarchyMonthPicker(...args),
    openComparePicker: (...args) => timePickers.openComparePicker(...args), closeComparePicker: (...args) => timePickers.closeComparePicker(...args),
    selectIntraYearStage: (...args) => selectIntraYearStage(...args) },
});

const canvasControls = createCanvasControls({
  view: { mode: viewMode, locked: viewModeLocked, institutionEvolutionActive, compositionFocusId },
  selection: { id: selectedId, category: selectedCategory, expandedDetail: expandedDetailId, inlineOfficial: inlineDetailOfficialId },
  settings: { collapse: rowCollapseEnabled, animation: hierarchyAnimationEnabled, virtual: showVirtualNodes },
  expansion: hierarchyExpansion, pan: hierarchyPan, getOpenRuns: () => hierarchyRows.state.openRuns,
  getEntity: id => dataModel.index.entityMap.get(id), categoryFocus, headerLayout,
  sidebarGeometry: () => ({ shift: LEFT_PANEL_SHIFT + contentShift(), compact: headerLayout().compact,
    extra: leftExtra(), folded: categoryFolded(), compactOffsets: { heading: leftCompact('heading'), buttons: LEFT_COMPACT.buttons },
    columns: { left: LEFT_COMPACT.columnLeft, right: LEFT_COMPACT.columnRight } }),
  settingsGeometry: { x: settingsButtonX, y: settingsControlY, width: settingsButtonWidth },
  navigation: { enterInstitutionEvolution: enterInstitutionEvolutionView, leaveInstitutionEvolution: leaveInstitutionEvolutionView, evolutionTarget: evolutionHierarchyTarget,
    entryEntity: evolutionEntryEntity,
    enterComposition: (...args) => canvasNavigation.enterCompositionView(...args), compositionEntity: (...args) => canvasNavigation.compositionEntryEntity(...args),
    openHierarchy: (...args) => canvasNavigation.openHierarchyFromEvolution(...args), focusHierarchy: focusHierarchyContext, returnYear: (...args) => canvasNavigation.evolutionSelectedYear(...args) },
  sidebar: { renderCategoryFold: renderCategoryFoldToggle, renderSettings: renderSettingsSection, selectedCategory: templateSelectionCategory },
  actions: { refresh: refreshTemplate, resetDetailScroll: () => { detailState.scrollOffset = 0; }, cancelAnimation: cancelHierarchyTransition },
  undo: { available: () => props.globalUndoAvailable, run: () => emit('global-undo') },
  reducedMotion: () => Boolean(reduceMotionQuery?.matches),
});

const canvasNavigation = createCanvasNavigation({
  selection: { viewMode, viewModeLocked, selectedId, selectedRange, pendingRange, timelineSelectionActive },
  evolution: { evolutionEntryNotice, evolutionEntryContext },
  hierarchy: { expandedDetailId, inlineDetailOfficialId, inlineDetailField, hierarchyReturnNotice,
    jumpHighlightId, jumpHighlightOfficialId },
  composition: { compositionFocusId, set scrollOffset(value) { inlineComposition.scrollOffset = value; } },
  institutionEvolution: { institutionEvolutionOn, state: evolutionHost.state }, getData: () => props.data, getEntityMap: () => dataModel.index.entityMap,
  yearMin: YEAR_MIN, yearMax: YEAR_MAX, currentCanvasYear, yearSnapshot, commitTimelineRange,
  focusHierarchyContext, staffEdgesForView, evolutionEntryEntity, enterInstitutionEvolutionView,
  onJumpHighlight: () => { jumpHighlightStartedAt = performance.now(); }, resetDetailScroll: () => { detailState.scrollOffset = 0; },
});

const navigationFeature = createHierarchyNavigationFeature({
  selection: { viewMode, selectedId, selectedRange, pendingRange, timelineSelectionActive, intraYearMoment,
    navigationStep, stepReveal, ghostDetailSelection, stepDetailsOpen, monthPicker, comparePicker, compareYearInput,
    selectedCategory, evolutionEntryContext, hierarchyReturnNotice, focusedTransition, changeTrackEntityId,
    hierarchyAnimationEnabled, institutionEvolutionActive },
  observation: { entityId: observedEntityId, timeline: () => changeAnalysis.state.timeline, summary: nodeStructuralChangeSummary,
    focusGroup: (...args) => observationFeature.focusGroup(...args), cleared: observationCleared, pinned: pinnedNodeChange, group: nodeChangeGroupFocus, anchor: intraYearAnchorId },
  data: { get: () => toRaw(props.data), model: dataModel, titleOf, changeLines: intraYearChangeLines },
  hierarchy: { expansion: hierarchyExpansion, session: expansionSession, pan: hierarchyPan, queries: hierarchyModel.queries,
    focus: focusHierarchyContext, expandYear: expandAllChangedBranches },
  composition: { expandedId: expandedDetailId, officialId: inlineDetailOfficialId, field: inlineDetailField,
    scroll: { get offset() { return inlineComposition.scrollOffset; }, set offset(value) { inlineComposition.scrollOffset = value; } },
    displayStaffFor, barPitch: INLINE_COMPOSITION.barPitch },
  rendering: { getSvg: () => svgMountRef.value?.querySelector('svg.live-design-svg'), getHost: () => hostRef.value,
    reducedMotion: () => Boolean(reduceMotionQuery?.matches), refresh: refreshTemplate, updateDetails,
    playTransition: playHierarchyTransition, clearMoveFocus: () => moveArrows.clearFocus() },
  yearMin: YEAR_MIN, yearMax: YEAR_MAX,
});
const { stepController, stepEvidence, stepExpansion, temporalFocus, temporalNavigation, timelineCommit,
  timePickers, hierarchyKeyboard, stepPrewarmer, stepDetailLines } = navigationFeature;
const { stageContaining, currentStageChangeInfo } = temporalFocus;
const { selectHierarchyMonth, compareToMoment, stepHierarchyYear, selectIntraYearStage } = temporalNavigation;
const { monthOptions, monthEventOptions, compareYear, compareOptions, compareCurrentText,
  closeComparePicker, dismissCanvasPickers } = timePickers;
const { settleStepReveal } = stepController;
const { revealObservedGhost } = stepExpansion;
const { stepRevealMarks } = stepEvidence;
const { panHierarchyHorizontally, onHierarchyKeydown } = hierarchyKeyboard;
function commitTimelineRange(...args) { return timelineCommit.commitTimelineRange(...args); }

const observationFeature = createCanvasObservationFeature({
  data: { get: () => toRaw(props.data), index: () => dataModel.index, snapshot: () => currentSnapshot.value,
    year: singleSelectedYear, moment: activeIntraYearMoment, describeStaffChange: staffChangeDescription, titleOf },
  observation: { cleared: observationCleared, anchor: intraYearAnchorId, group: nodeChangeGroupFocus, pinned: pinnedNodeChange },
  selection: { id: selectedId, moment: intraYearMoment, ghost: ghostDetailSelection, mode: viewMode, institutionEvolutionActive },
  hierarchy: { expansion: hierarchyExpansion, categoryOf: entityCategory, expandYear: expandAllChangedBranches },
  steps: () => ({ settle: settleStepReveal, revealGhost: revealObservedGhost, reveal: stepReveal, currentInfo: currentStageChangeInfo }),
  actions: { refresh: refreshTemplate, getSvg: () => svgMountRef.value?.querySelector('svg.live-design-svg'),
    updateIndicators: updateObservedNodeChangeIndicators,
    renderMarks: () => timelineLayers.renderNodeChangeMarks(svgMountRef.value?.querySelector('svg.live-design-svg')),
    onError: error => console.warn('节点变化点推算失败：', error) },
  yearMin: YEAR_MIN, yearMax: YEAR_MAX,
});
const { analysis: changeAnalysis, controller: observationController } = observationFeature;
const { progress: nodeChangeProgress, focusStatus: focusNavigationStatus } = changeAnalysis;
function observedEntityId(...args) { return observationController.entityId(...args); }

function hierarchyChangeHoverPayload(nodeData) {
  return buildHierarchyHover(nodeData, { year: singleSelectedYear(), step: stepReveal.value,
    marks: stepRevealMarks(), observedId: observedEntityId(), snapshot: currentSnapshot.value,
    timeline: changeAnalysis.state.timeline, edges: hierarchyEdgesForView(), titleOf });
}

const TIMELINE_CONTROL_DROP = 144;
const timelineControlDrop = () => (headerLayout().compact ? TIMELINE_CONTROL_DROP : 0);
const TREE_AREA_BOTTOM_COMPACT = 895;

const HIERARCHY_STEP_CONTROLS = [
  { key: "pan-left", x: 1737, width: 17, labelKey: 'vue.bureaucracyCanvas.panLeft', run: () => panHierarchyHorizontally(-1) },
  { key: "pan-right", x: 1761, width: 17, labelKey: 'vue.bureaucracyCanvas.panRight', run: () => panHierarchyHorizontally(1) },
  { key: "year-plus", x: 1781.87, width: 13.99, labelKey: 'vue.bureaucracyCanvas.stepNextYear', glyph: "plus", run: () => stepHierarchyYear(1) },
  { key: "year-minus", x: 1799.32, width: 13.99, labelKey: 'vue.bureaucracyCanvas.stepPreviousYear', glyph: "minus", run: () => stepHierarchyYear(-1) },
];
function ensureHierarchyStepControls(svg) {
  drawHierarchyStepControls(svg, { controls: HIERARCHY_STEP_CONTROLS.map(control => ({ ...control, label: t(control.labelKey) })), drop: timelineControlDrop(),
    frameRight: timelineGeometry.state.frameRight, visible: viewMode.value === 'hierarchy' });
}

watch(() => [props.sourcePanelOpen, props.sourcePanelWidth], () => renderTemplate());
watch(viewMode, () => { cancelReparentDrag?.(); renderTemplate(); });
watch(locale, () => {
  const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
  if (svg) {
    localizeCanvasShell(svg);
    evolutionTimeline.refresh();
    refreshTemplate({ rebindControls: true });
  }
});
watch(() => props.hierarchyReparentEnabled, () => cancelReparentDrag?.());
watch(() => props.hierarchyReparentProposal, (proposal) => {
  if (!proposal) clearReparentLayout();
  else if (reparentProposalKey(proposal) !== reparentProposalKey(reparentLayoutProposal.value)) applyReparentLayout(proposal);
});
watch(() => props.globalUndoAvailable, () => {
  const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
  if (svg) canvasControls.ensureGlobalUndoControl(svg);
});

const canvasRenderer = createCanvasRenderer({
  surface: { mount: () => svgMountRef.value, mode: () => viewMode.value,
    setLive: svg => { liveSvgRoot.value = svg; }, resetPanels() {
      searchBounds.value = null; detailBounds.value = null; timelineHtmlMountRef.value?.replaceChildren();
    } },
  status: { start() { if (!liveSvgRoot.value) { loading.value = true; emit('ready-change', false); } error.value = ''; },
    error(reason) { error.value = t('vue.bureaucracyCanvas.canvasRenderError', { reason: reason.message }); },
    settled() { loading.value = false; emit('ready-change', !error.value); } },
  prepare: async () => { await prepareDesignFonts({ assetUrl: versionedDesignAsset }).firstPaint; return designStageRef.value?.whenReady(); },
  layout: { applyFrame: applyTimelineFrame, header: headerLayout, left: LEFT_FRAME_LEFT,
    get timelineLeft() { return timelineGeometry.state.frameLeft; }, get timelineRight() { return timelineGeometry.state.frameRight; },
    timelineX: designTimelineX, timelineDrop: timelineControlDrop },
  layers: { normalizeSelection: selectedEntity, center: populateCenter, summary: (...args) => canvasControls.renderLeftPanelSummary(...args),
    axis: (...args) => timelineLayers.bindTimelineRange(...args), setupDetails: setupDetailPanel, details: updateDetails,
    changeMarks: (...args) => timelineLayers.renderNodeChangeMarks(...args), yearStages: (...args) => timelineLayers.renderIntraYearStages(...args),
    persistExpansion: syncPersistedHierarchyExpansion, warp: svg => evolutionTimeline.mark(svg), positionIframe: positionEvolutionFrame },
  controls: { bind: (...args) => canvasControls.bindTemplateControls(...args), tabHover: svg => canvasControls.bindCompactViewTabHover(svg),
    steps: ensureHierarchyStepControls, fold: renderLeftColumnFold },
  interaction: { cancelResize: leftPanel.cancelResize, cancelTransition: cancelHierarchyTransition, cancelTransient() {
    hideHierarchyChangeHover(); cancelReparentDrag?.();
    reparentPreview.cancelMotion(); emit('hierarchy-drag-state', false);
  } },
});
function renderTemplate() { return canvasRenderer.render(); }
function refreshTemplate(options = {}) { return canvasRenderer.refresh(options); }

useCanvasLifecycle({
  fonts: () => prepareDesignFonts({ assetUrl: versionedDesignAsset }), attached: () => Boolean(svgMountRef.value), render: renderTemplate,
  initialize() {
    hierarchyHoverCard.listen(); evolutionHost.start();
    reduceMotionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)') || null;
    canvasNavigation.applyHierarchyJump(initialState.hierarchyJump);
  },
  afterPaint() { canvasSession.history.replaceOnSync = false; observationFeature.start(props.data); },
  listeners: [[window, 'resize', positionEvolutionFrame], [window, 'keydown', onHierarchyKeydown]],
  disposers: [observationFeature.dispose, dictionaryReader.dispose, canvasRenderer.dispose, hideHierarchyChangeHover, hierarchyHoverCard.dispose,
    reparentDrag.dispose, cancelEvolutionSelectionTimer, evolutionHost.dispose, entityTimelinePanel.dispose, leftPanel.cancelResize,
    () => reparentPreview.cancelMotion(), () => cancelReparentDrag?.(), stepPrewarmer.dispose,
    () => { const svg = svgMountRef.value?.querySelector('svg.live-design-svg'); if (svg) cancelHierarchyTransition(svg); else hierarchyTransition.dispose(); }],
});
</script>

<style scoped src="../styles/canvas.css"></style>
