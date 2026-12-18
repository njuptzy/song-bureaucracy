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
          :dynamic-query="dynamicQueryPanelProps"
          @select="selectSearchResult" @search-open="onSearchOpenChange" @detail-scroll="onDetailScroll"
          @source-reference="request => emit('source-reference', request)"
          @query-submit="runDynamicQuery" @preset-select="applyDynamicQueryPreset"
          @update-query-spec="updateDynamicQuerySpec" @update-query-display-mode="setDynamicQueryDisplayMode"
          @jump-query-year="jumpDynamicQueryYear" @clear-query="clearDynamicQuery"
          @step-queue="stepDynamicQueryQueue"
          @query-bar-collapse="onDynamicQueryBarCollapse"
          @query-bar-height="onDynamicQueryBarHeight">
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
      :bind-frame="evolutionHost.bindFrame" @ready="postEvolutionAxis(); postEvolutionViewState(); postEvolutionBreadcrumb()"
      @toggle-undated="toggleEvolutionUndated" @leave="leaveInstitutionEvolutionView" />
    <span v-if="evolutionEntryNotice" class="focus-navigation-status" role="status">{{ label(evolutionEntryNotice) }}</span>
    <span v-if="timelineFocusNotice" class="focus-navigation-status timeline-focus-notice" role="status">{{ timelineFocusNotice }}</span>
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
import {
  evaluateDynamicQuery,
  normalizeQuerySpec,
  requestDynamicQueryPlan,
} from "../domain/dynamic_query.js";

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

const { evidenceReviewAnnouncement, hierarchySelectedLink, stripSelectedRelation, selectedRange, pendingRange, timelineSelectionActive, selectedId, jumpHighlightId, jumpHighlightOfficialId, evolutionEntryContext, hierarchyReturnNotice, changeTrackEntityId, changeTrackGroup, focusedTransition, compositionFocusId, selectedCategory, expandedDetailId, inlineDetailField, inlineDetailOfficialId, persistedHierarchyExpansion, rowCollapseEnabled, showVirtualNodes, hideUndatedNodes, hierarchyAnimationEnabled, intraYearMoment, intraYearAnchorId, observationCleared, comparePicker, monthPicker, compareYearInput, pinnedNodeChange, navigationStep, nodeChangeGroupFocus, stepReveal, ghostDetailSelection, stepDetailsOpen } = canvasStore;

let jumpHighlightStartedAt = 0;
const JUMP_HIGHLIGHT_PULSE_MS = 2400;
const detailState = createCanvasDetailState();

// AI 动态查询状态（探索 + 校勘双环共用）：收归左栏「数据筛选」区，主画布零遮挡，草稿变动自动重算
const dynamicQuerySpec = ref(null);
const dynamicQueryPlanMeta = ref(null);
const dynamicQueryLoading = ref(false);
const dynamicQueryError = ref("");
const dynamicQueryDisplayMode = ref("filter"); // "filter" | "highlight"
const dynamicQueryQueueIndex = ref(0);
const dynamicQueryBarCollapsed = ref(false);
const dynamicQueryMeasuredHeight = ref(0);
let dynamicQueryRequestToken = 0;

const DYNAMIC_QUERY_SLOT_EXPANDED = 108;
const DYNAMIC_QUERY_SLOT_COMPARE = 166;
const DYNAMIC_QUERY_SLOT_COMPACT = 52;
let lastHandledQueryRangeKey = "";
const currentQueryRangeKey = () => `${selectedRange.value?.[0] ?? ""}:${selectedRange.value?.[1] ?? ""}:${selectedCategory.value ?? ""}`;

const dynamicQueryEvaluation = computed(() => {
  // 显式读取版本与大类依赖，确保修订草稿更新或切换大类后立即重算（柱图与当前大类树 1:1 同步）
  void props.dataVersion;
  void props.draftVersion;
  if (!dynamicQuerySpec.value) return null;
  const result = evaluateDynamicQuery(toRaw(props.data), dataModel.index, dynamicQuerySpec.value, {
    snapshot: dataModel.currentSnapshot.value,
    year: dataModel.singleSelectedYear(),
    selectedCategory: selectedCategory.value,
    yearMin: YEAR_MIN,
    yearMax: YEAR_MAX,
  });
  return { ...result, displayMode: dynamicQueryDisplayMode.value };
});

const hierarchyView = useHierarchyView({
  data: { read: () => toRaw(props.data), index: () => dataModel.index, snapshot: () => currentSnapshot.value,
    edges: () => reparentPreviewEdges.value, year: () => singleSelectedYear(), timeline: () => changeAnalysis.state.timeline },
  state: { selectedCategory, viewMode, selectedId, rowCollapseEnabled, showVirtualNodes, stepReveal,
    timelineSelectionActive, selectedRange, intraYearAnchorId, hierarchyReturnNotice, changeTrackGroup,
    hierarchySelectedLink, stripSelectedRelation, expandedDetailId, inlineDetailOfficialId,
    ghostDetailSelection, jumpHighlightId, inlineDetailField },
  layout: () => {
    const baseBottom = headerLayout().compact ? TREE_AREA_BOTTOM_COMPACT : 850;
    const areaBottom = dynamicQueryBarVisible.value && dynamicQueryEvaluation.value?.active
      ? Math.min(baseBottom, 859)
      : baseBottom;
    return { hidden: institutionEvolutionActive.value, previewId: reparentLayoutProposal.value?.childId,
      highlightStartedAt: jumpHighlightStartedAt, contentShift: contentShift(), leftColumnFolded: leftColumnFolded(),
      area: { left: mainAreaLeft(), right: sourceMainRight(props.sourcePanelOpen, props.sourcePanelWidth),
        top: 118 + contentShift(),
        bottom: areaBottom } };
  },
  composition: () => compositionFeature,
  steps: () => ({ controller: stepController, evidence: stepEvidence }), observation: () => observationController,
  dynamicQuery: () => dynamicQueryEvaluation.value,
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
const timelineFocusNotice = ref("");
let timelineFocusNoticeLock = false;

const evolutionHost = useEvolutionHost({
  initialState, yearMin: YEAR_MIN,
  versions: { data: () => props.dataVersion, draft: () => props.draftVersion, modelResult: () => props.modelResult },
  selection: { selectedId, compositionFocusId, viewMode, selectLinked: id => selectLinkedEntity(id) },
  data: { getEntity: id => dataModel.index.entityMap.get(Number(id)), getSnapshot: () => currentSnapshot.value },
  frame: { getStage: () => designStageRef.value, getBounds: () => ({ x: mainAreaLeft(), y: LEFT_FRAME_TOP,
    width: timelineGeometry.state.frameRight - mainAreaLeft(), height: EVOLUTION_FRAME_BOTTOM - LEFT_FRAME_TOP }) },
  timeline: { yearX: year => yearScale(year), refreshWarp: () => evolutionTimeline.refresh() },
  details: { onEvent: message => evolutionNavigation.onEvolutionEventMessage(message), onExternalRelation: message => evolutionNavigation.onEvolutionExternalRelation(message),
    onInspectFact: fact => detailFeature.inspectEvolutionFact(fact),
    onInspectIssue: message => {
      if (Number.isSafeInteger(Number(message.relationId)) && Number(message.relationId) > 0) {
        inspectRelation(message.relationId, {
          sourceId: message.entityId,
          targetId: Array.isArray(message.relatedEntityIds) ? message.relatedEntityIds[0] : null,
        });
      } else if (Array.isArray(message.timepointIds) && message.timepointIds.length) {
        evolutionNavigation.onEvolutionEventMessage(message);
      }
      emit("inspect-issue", message);
    },
    refresh: options => { const svg = svgMountRef.value?.querySelector("svg.live-design-svg"); if (svg) updateDetails(svg, options); } },
  render: () => renderTemplate(), onModelContext: value => emit("model-context", value),
  onRelationIds: ids => emit("relation-entity-ids", ids),
});
const { currentCase: evolutionCase, active: institutionEvolutionActive, frameCase: evolutionFrameCase, frameKey: evolutionFrameKey, frameSrc: evolutionFrameSrc, frameStyle: evolutionFrameStyle,
  descriptorFor: evolutionDescriptorFor, cancelSelection: cancelEvolutionSelectionTimer, position: positionEvolutionFrame,
  postAxis: postEvolutionAxis, postViewState: postEvolutionViewState, postBreadcrumb: postEvolutionBreadcrumb, postSelection: postEvolutionSelection,
  focusEntity: focusEvolutionEntity, toggleUndated: toggleEvolutionUndated, syncRoute: syncEvolutionRoute } = evolutionHost;
const { entity: evolutionEntity, caseKey: evolutionCaseKey, on: institutionEvolutionOn, range: evolutionYearRange,
  viewStates: evolutionViewStates, undated: evolutionUndated } = evolutionHost.refs;

function applyTimelineFrame() {
  timelineGeometry.apply({ institutionEvolutionActive: institutionEvolutionActive.value, sourcePanelOpen: props.sourcePanelOpen,
    sourcePanelWidth: props.sourcePanelWidth, mainAreaLeft: mainAreaLeft(),
    range: evolutionYearRange.value, warp: evolutionHost.state.warp });
}

const { leftExtra, leftColumnFolded, mainAreaLeft, categoryFolded, settingsButtonWidth, settingsButtonX, settingsControlY, stripTitleY, leftCompact } = leftPanel.geometry;
const { emitSettingsLayout, renderCategoryFoldToggle, renderLeftColumnFold, renderSettingsSection } = leftPanel;

const dynamicQueryBarVisible = computed(() => Boolean(
  viewMode.value === "hierarchy"
  && !institutionEvolutionActive.value
  && (dynamicQuerySpec.value || dynamicQueryLoading.value || dynamicQueryError.value),
));

const dynamicQuerySlotHeight = computed(() => {
  if (!dynamicQueryBarVisible.value) return 0;
  if (dynamicQueryMeasuredHeight.value > 0) {
    return Math.min(220, Math.max(40, dynamicQueryMeasuredHeight.value - 2));
  }
  if (dynamicQueryLoading.value || dynamicQueryError.value || dynamicQueryBarCollapsed.value) {
    return DYNAMIC_QUERY_SLOT_COMPACT;
  }
  if (dynamicQuerySpec.value?.compare?.enabled) {
    return DYNAMIC_QUERY_SLOT_COMPARE;
  }
  return DYNAMIC_QUERY_SLOT_EXPANDED;
});

function syncDynamicQueryLeftSlot({ relayout = true } = {}) {
  const nextHeight = dynamicQuerySlotHeight.value;
  if (leftPanel.state.dynamicQueryHeight === nextHeight) return false;
  leftPanel.state.dynamicQueryHeight = nextHeight;
  if (relayout && liveSvgRoot.value) renderTemplate();
  return true;
}

const dynamicQueryBarBounds = computed(() => {
  if (!dynamicQueryBarVisible.value || leftColumnFolded() || leftPanel.state.settingsPanelCollapsed) return null;
  const x = 88;
  const y = settingsControlY() + 28;
  const width = Math.max(220, 371 + leftExtra());
  const maxHeight = Math.max(44, stripTitleY() - 33 - y);
  return { x, y, width, maxHeight };
});

const dynamicQueryPanelProps = computed(() => ({
  enabled: viewMode.value === "hierarchy" && !institutionEvolutionActive.value,
  active: Boolean(dynamicQuerySpec.value),
  bounds: dynamicQueryBarBounds.value,
  spec: dynamicQuerySpec.value,
  evaluation: dynamicQueryEvaluation.value,
  planMeta: dynamicQueryPlanMeta.value,
  loading: dynamicQueryLoading.value,
  error: dynamicQueryError.value,
  displayMode: dynamicQueryDisplayMode.value,
  currentYear: singleSelectedYear(),
  queueIndex: dynamicQueryQueueIndex.value,
}));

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
  hierarchy: { rowCollapseEnabled, showVirtualNodes, hideUndatedNodes, persistedHierarchyExpansion, hierarchyExpansion,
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

function inspectRelation(relationId, { sourceId = null, targetId = null } = {}) {
  const id = Number(relationId);
  if (!Number.isSafeInteger(id) || id <= 0) return;
  const raw = (props.data?.timelineRelations || []).find(row => Number(row.id) === id);
  const change = (props.data?.changeRelations || []).find(row => Number(row.id) === id);
  const subTp = raw?.subject_tp_id ?? raw?.subject_id ?? change?.source_timepoint_id;
  const objTp = raw?.object_tp_id ?? raw?.object_id ?? change?.target_timepoint_id;
  const source = Number(
    (subTp != null ? timepointOwner(subTp) : null)
    ?? change?.source
    ?? sourceId
  );
  const target = Number(
    (objTp != null ? timepointOwner(objTp) : null)
    ?? change?.target
    ?? targetId
  );
  if (!Number.isSafeInteger(source) || !Number.isSafeInteger(target)) return;
  cancelEvolutionSelectionTimer();
  hierarchySelectedLink.value = null;
  stripSelectedRelation.value = {
    ...(raw || {}),
    ...(change || {}),
    id,
    source,
    target,
    relation_type: raw?.relation_type || change?.relation_type || "关联",
    display_relation_type: change?.display_relation_type || raw?.display_relation_type || raw?.relation_type || "关联",
  };
  detailState.scrollOffset = 0;
  const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
  if (svg) updateDetails(svg, { refreshTimeline: false });
}

function getViewAgentSnapshot(entityOverride = null, year = null) {
  return detailFeature.currentViewSnapshotSummary(entityOverride, year);
}

defineExpose({ restoreCanvasState, proposeHierarchyReparent, focusEvolutionEntity, inspectRelation, getViewAgentSnapshot });
evolutionHost.connect();
// 沿革事件焦点（左栏时间线点记载或图上点事件）上报给右栏，关系栏据此只列该事件的关系；
// 同步触发，保证“点记载下的关系子行”时关系选中晚于事件焦点到达
watch(() => evolutionHost.state.eventFocus, (focus) => emit("event-focus-change", focus
  ? {
      entityId: focus.entityId,
      fromCaseChange: Boolean(focus.fromCaseChange),
      fromFactInspect: Boolean(focus.fromFactInspect),
      label: focus.label || "",
      timepointIds: [...(focus.ids || [])],
      relationIds: [...(focus.relationIds || [])],
      dutyAssignmentIds: [...(focus.dutyAssignmentIds || [])],
      dictEntryIds: [...(focus.dictEntryIds || [])],
      evidenceTimepointIds: Array.isArray(focus.evidenceTimepointIds) ? [...focus.evidenceTimepointIds] : null,
      evidenceRelationIds: Array.isArray(focus.evidenceRelationIds) ? [...focus.evidenceRelationIds] : null,
      quotes: Array.isArray(focus.quotes) ? [...focus.quotes] : [],
      fact: focus.fact || null,
    }
  : null), { flush: "sync" });

const timepointOwner = timepointId => evolutionEvidence.timepointOwner(props.data, timepointId);
const relationIdsAtTimepoint = timepointId => evolutionEvidence.relationIdsAtTimepoint(props.data, timepointId);
const evolutionEventEntityIds = focus => evolutionEvidence.evolutionEventEntityIds(props.data, focus);
const requestEvolutionEventDetails = focus => emit("details-request", { entityIds: evolutionEventEntityIds(focus) });
// 严格按调用方提供的 timepointIds / relationIds 联动沿革图高亮，不再自动把时间点扩散为所有挂接其上的无关编制隶属关系
const postEvolutionEventLink = (type, timepointIds, year = null, relationIds = [], dutyAssignmentIds = []) =>
  evolutionHost.post({ type, timepointIds, year, relationIds, dutyAssignmentIds });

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
  data: { get: () => props.data, model: dataModel, entities: entitySelection, childrenFor, hierarchyRootEntities, quotaText, entityTypeLetter,
    getDisplayedHierarchy: () => hierarchyRenderer.getDisplayedHierarchy(svgMountRef.value?.querySelector("svg.live-design-svg")) },
  selection: { selectedId, selectedRange, viewMode, expandedDetailId, inlineDetailOfficialId,
    hierarchySelectedLink, stripSelectedRelation, changeTrackGroup, hierarchyReturnNotice, selectedCategory, timelineSelectionActive },
  layout: { leftPanel, headerLayout, timelineAbsent, yearMin: YEAR_MIN, yearMax: YEAR_MAX },
  institutionEvolution: { host: evolutionHost, active: institutionEvolutionActive, viewStates: evolutionViewStates, currentCase: evolutionCase,
    timepointOwner, relationIdsAtTimepoint, requestEvolutionEventDetails, postEvolutionEventLink },
  navigation: { selectLinkedEntity, revealHierarchyEntities, commitTimelineRange, refreshTemplate, focusTimelineEntity },
  surface: { hostRef, svgMountRef, timelineHtmlMountRef, detailPanelRef, detailBounds, detailSections, detailScroll, detailScrollKey },
  onSelection: value => emit('selection-change', value),
  onTimelineContext: value => emit('timeline-agent-context', value),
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
  dynamicQuery: () => dynamicQueryEvaluation.value,
  actions: { commitTimelineRange, openHierarchyMonthPicker: (...args) => timePickers.openHierarchyMonthPicker(...args),
    openComparePicker: (...args) => timePickers.openComparePicker(...args), closeComparePicker: (...args) => timePickers.closeComparePicker(...args),
    selectIntraYearStage: (...args) => selectIntraYearStage(...args) },
});

const canvasControls = createCanvasControls({
  view: { mode: viewMode, locked: viewModeLocked, institutionEvolutionActive, compositionFocusId },
  selection: { id: selectedId, category: selectedCategory, expandedDetail: expandedDetailId, inlineOfficial: inlineDetailOfficialId },
  settings: { collapse: rowCollapseEnabled, animation: hierarchyAnimationEnabled, virtual: showVirtualNodes, undated: hideUndatedNodes },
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
  sidebar: { renderCategoryFold: renderCategoryFoldToggle, renderSettings: renderSettingsSection, selectedCategory: templateSelectionCategory,
    categoryBadges: () => (dynamicQueryEvaluation.value?.active ? dynamicQueryEvaluation.value.categoryCounts : null) },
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
  const cmp = dynamicQueryEvaluation.value?.compare;
  if (cmp?.active) {
    const entityId = nodeData.isGhost ? nodeData.ghostOf : nodeData.id;
    const diff = cmp.diffByEntityId?.get(entityId);
    if (diff) {
      const { baseYear, targetYear } = cmp;
      const fromText = diff.fromTitles?.length ? diff.fromTitles.join("、") : "无上级";
      const toText = diff.toTitles?.length ? diff.toTitles.join("、") : "独立／无上级";
      const lines = [];
      if (diff.kind === "added") {
        lines.push(`${baseYear}年未见存 → ${targetYear}年新增${diff.toTitles?.length ? `（隶${toText}）` : ""}`);
      } else if (diff.kind === "removed") {
        lines.push(`${baseYear}年存在${diff.fromTitles?.length ? `（原隶${fromText}）` : ""} → ${targetYear}年未见存`);
      } else if (diff.kind === "reparented") {
        lines.push(`改隶：${baseYear}年 ${fromText} → ${targetYear}年 ${toText}`);
      } else {
        lines.push(`${baseYear}↔${targetYear} 持续存续${diff.toTitles?.length ? `（隶${toText}）` : ""}`);
      }
      return {
        when: `对照 ${baseYear} ↔ ${targetYear}`,
        title: nodeData.title,
        lines,
      };
    }
  }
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

/**
 * 在当前机构大类内一次性展开所有动态查询命中实体及双年对照裁撤虚影所需的祖先路径与制度分组。
 * 严格保持 O(E + N) 复杂度且绝不改动 `selectedCategory`，避免跨类根机构触发响应式死循环。
 */
function expandDynamicQueryBranches(evalResult, { includeEntityId = null, focusId = null } = {}) {
  if (!evalResult?.active) {
    if (focusId != null) hierarchyPan.focusId = focusId;
    return;
  }
  const cat = selectedCategory.value;
  const entityMap = dataModel.index.entityMap;
  const collectives = dataModel.index.collectiveEntityIds;
  const seats = dataModel.index.seatEntityIds;
  const snapIds = currentSnapshot.value?.entityIds || new Set();
  const edges = hierarchyEdgesForView();

  // 与 resolveHierarchyContext 保持一致：为每个子节点选择 id 最小的现存有效上级
  const primaryParentByChild = new Map();
  for (const edge of edges || []) {
    if (!entityMap.has(edge.parent)) continue;
    const prev = primaryParentByChild.get(edge.child);
    const edgeOrder = edge.id ?? Number.MAX_SAFE_INTEGER;
    const prevOrder = prev ? (prev.id ?? Number.MAX_SAFE_INTEGER) : Infinity;
    if (!prev || edgeOrder < prevOrder) primaryParentByChild.set(edge.child, edge);
  }

  const paths = new Set();
  const groups = new Set();
  let focusEntityId = focusId ?? null;

  const traceAndReveal = (entityId, { expandSelf = false } = {}) => {
    if (!entityActive(entityId)) return;
    const path = [entityId];
    const seen = new Set(path);
    let cur = entityId;
    while (true) {
      const parentEdge = primaryParentByChild.get(cur);
      if (!parentEdge || seen.has(parentEdge.parent)) break;
      cur = parentEdge.parent;
      seen.add(cur);
      path.push(cur);
    }
    path.reverse();
    const root = entityMap.get(path[0]) || entityMap.get(entityId);
    if (!root || entityCategory(root) !== cat) return;
    groups.add(institutionGroupId(cat, entityInstitutionGroup(root, cat)));
    const stop = expandSelf ? path.length : path.length - 1;
    for (let i = 0; i < stop; i += 1) paths.add(path[i]);
    if (focusEntityId == null) focusEntityId = entityId;
  };

  if (includeEntityId != null) {
    const included = entityMap.get(includeEntityId);
    if (included?.type === "机构" && entityCategory(included) === cat) {
      traceAndReveal(includeEntityId, { expandSelf: false });
    }
  }

  for (const id of evalResult.snapshotMatchedEntityIds || []) {
    const entity = entityMap.get(id);
    if (entity?.type === "机构" && entityCategory(entity) === cat) {
      traceAndReveal(id, { expandSelf: false });
    }
  }

  if (evalResult.compare?.active && evalResult.compare.visibleRemovedGhosts?.length) {
    for (const ghost of evalResult.compare.visibleRemovedGhosts) {
      if (ghost.category !== cat || snapIds.has(ghost.id)) continue;
      const survivingParents = (ghost.baseParents || []).filter((pid) => {
        if (!snapIds.has(pid) || collectives.has(pid) || seats.has(pid)) return false;
        const parent = entityMap.get(pid);
        return parent?.type === "机构" && entityCategory(parent) === cat;
      });
      if (survivingParents.length) {
        for (const pid of survivingParents) traceAndReveal(pid, { expandSelf: true });
      } else {
        const ghostEntity = entityMap.get(ghost.id);
        if (ghostEntity) {
          groups.add(institutionGroupId(cat, entityInstitutionGroup(ghostEntity, cat)));
        }
      }
    }
  }

  if (!groups.size && !paths.size) {
    if (focusEntityId != null) hierarchyPan.focusId = focusEntityId;
    return;
  }
  hierarchyExpansion.collapsedHierarchyIds.delete(`category:${cat}`);
  hierarchyExpansion.expandedHierarchyPath = [...paths];
  hierarchyExpansion.expandedInstitutionGroupIds = [...groups];
  hierarchyExpansion.lastExpandedInstitutionGroupId = hierarchyExpansion.expandedInstitutionGroupIds[0] ?? null;
  hierarchyExpansion.lastExpandedHierarchyId = focusEntityId ?? hierarchyExpansion.expandedHierarchyPath.at(-1) ?? null;
  if (focusEntityId != null) hierarchyPan.focusId = focusEntityId;
}

function findNearestActiveYearForEntity(entityId, referenceYear) {
  const rows = props.data?.timepoints?.[String(entityId)] || [];
  const candidates = new Set();
  for (const row of rows) {
    for (const raw of [row?.year, row?.year_start, row?.year_end]) {
      if (raw == null || !Number.isFinite(Number(raw))) continue;
      const y = Math.max(YEAR_MIN, Math.min(YEAR_MAX, Math.round(Number(raw))));
      candidates.add(y);
    }
  }
  let best = null;
  let bestDist = Infinity;
  for (const candidate of candidates) {
    if (!yearSnapshot(candidate)?.entityIds?.has(entityId)) continue;
    const dist = Math.abs(candidate - referenceYear);
    if (dist < bestDist || (dist === bestDist && candidate > (best ?? -Infinity))) {
      best = candidate;
      bestDist = dist;
    }
  }
  return best;
}

/**
 * 点击左栏时间线记载（或动态队列步进）时，在右侧层级树中展开并水平/垂直居中定位对应机构；
 * 若当年以对照裁撤虚影或撤去虚影呈现，定位至虚影并说明；若当年确实未见存续，则清晰提示原因与可点在存年份。
 */
function focusTimelineEntity(entity, targetYear = null) {
  if (!entity || institutionEvolutionActive.value || viewMode.value !== "hierarchy") return;
  timelineFocusNoticeLock = true;
  timelineFocusNotice.value = "";
  Promise.resolve().then(() => { timelineFocusNoticeLock = false; });

  const year = targetYear != null && Number.isFinite(Number(targetYear))
    ? Math.max(YEAR_MIN, Math.min(YEAR_MAX, Math.round(Number(targetYear))))
    : singleSelectedYear();
  const snap = currentSnapshot.value;
  const snapIds = snap?.entityIds || new Set();
  const entityMap = dataModel.index.entityMap;

  let targetOrg = null;
  if (entity.type === "机构") {
    targetOrg = entity;
  } else {
    const affiliation = staffEdgesForView().find((edge) => edge.official === entity.id && snapIds.has(edge.org));
    if (affiliation) targetOrg = entityMap.get(affiliation.org) || null;
  }

  if (targetOrg && snapIds.has(targetOrg.id)) {
    focusHierarchyContext(targetOrg, true);
    if (dynamicQuerySpec.value) {
      expandDynamicQueryBranches(dynamicQueryEvaluation.value, {
        includeEntityId: targetOrg.id,
        focusId: targetOrg.id,
      });
      lastHandledQueryRangeKey = currentQueryRangeKey();
    }
    jumpHighlightId.value = null;
    return;
  }

  if (!targetOrg) {
    timelineFocusNotice.value = t("vue.bureaucracyCanvas.timelineFocusOfficialAbsent", {
      title: entity.title,
      year,
    });
    return;
  }

  // 1. 双年对照裁撤虚影
  const evalResult = dynamicQueryEvaluation.value;
  const cmpGhost = evalResult?.compare?.active
    ? (evalResult.compare.visibleRemovedGhosts || []).find((ghost) => ghost.id === targetOrg.id)
    : null;
  if (cmpGhost) {
    const cat = cmpGhost.category || entityCategory(targetOrg);
    selectedCategory.value = cat;
    expandDynamicQueryBranches(dynamicQueryEvaluation.value, { focusId: targetOrg.id });
    const groupId = institutionGroupId(cat, entityInstitutionGroup(targetOrg, cat));
    if (!hierarchyExpansion.expandedInstitutionGroupIds.includes(groupId)) {
      hierarchyExpansion.expandedInstitutionGroupIds = [...hierarchyExpansion.expandedInstitutionGroupIds, groupId];
    }
    hierarchyExpansion.collapsedHierarchyIds.delete(`category:${cat}`);
    hierarchyPan.focusId = targetOrg.id;
    jumpHighlightId.value = null;
    lastHandledQueryRangeKey = currentQueryRangeKey();
    timelineFocusNotice.value = t("vue.bureaucracyCanvas.timelineFocusGhost", {
      title: entity.title,
      year,
    });
    return;
  }

  // 2. 普通模式下当年刚罢废的「撤」虚影（上一年存续、当年未存续且开启同级折叠）
  const prevSnap = rowCollapseEnabled.value && !dynamicQuerySpec.value && year > YEAR_MIN
    ? yearSnapshot(year - 1)
    : null;
  if (prevSnap?.entityIds?.has(targetOrg.id)) {
    const cat = entityCategory(targetOrg);
    selectedCategory.value = cat;
    const prevParents = (prevSnap.hierarchyEdges || [])
      .filter((edge) => edge.child === targetOrg.id && snapIds.has(edge.parent))
      .map((edge) => entityMap.get(edge.parent))
      .filter((parent) => parent?.type === "机构" && entityCategory(parent) === cat);
    if (prevParents.length) {
      focusHierarchyContext(prevParents[0], true, { expandSelf: true });
    } else {
      const groupId = institutionGroupId(cat, entityInstitutionGroup(targetOrg, cat));
      hierarchyExpansion.collapsedHierarchyIds.delete(`category:${cat}`);
      hierarchyExpansion.expandedInstitutionGroupIds = [groupId];
      hierarchyExpansion.lastExpandedInstitutionGroupId = groupId;
    }
    hierarchyPan.focusId = targetOrg.id;
    jumpHighlightId.value = null;
    timelineFocusNotice.value = t("vue.bureaucracyCanvas.timelineFocusAbolishedGhost", {
      title: entity.title,
      year,
    });
    return;
  }

  // 3. 当年确实未见存续（已废或未建），且无虚影节点可定位
  const hintYear = findNearestActiveYearForEntity(targetOrg.id, year);
  timelineFocusNotice.value = hintYear != null
    ? t("vue.bureaucracyCanvas.timelineFocusAbsentWithHint", { title: entity.title, year, hintYear })
    : t("vue.bureaucracyCanvas.timelineFocusAbsent", { title: entity.title, year });
}

function focusDynamicQueryResults({ jumpToPeak = false } = {}) {
  const relayoutNeeded = syncDynamicQueryLeftSlot({ relayout: false });
  const spec = dynamicQuerySpec.value;
  if (!spec) {
    if (relayoutNeeded) renderTemplate();
    else refreshTemplate({ rebindControls: true });
    return;
  }

  // 双年对照模式优先按请求规格中的 targetYear 定位（不要读被 activeYear 覆盖后的 evalResult.spec）
  let jumpedByCommit = false;
  if (jumpToPeak) {
    if (spec.compare?.enabled && spec.compare.targetYear != null) {
      const targetYear = spec.compare.targetYear;
      if (targetYear !== singleSelectedYear()) {
        commitTimelineRange([targetYear, targetYear], {
          skipRender: relayoutNeeded,
          beforeRender: () => {
            const ev = dynamicQueryEvaluation.value;
            const counts = ev?.categoryCounts || {};
            if (!(counts[selectedCategory.value] > 0)) {
              const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
              if (best && best[1] > 0) selectedCategory.value = best[0];
            }
            expandDynamicQueryBranches(dynamicQueryEvaluation.value);
          },
        });
        jumpedByCommit = true;
      }
    } else {
      const initialEval = dynamicQueryEvaluation.value;
      const preferredPeaks = initialEval?.windowPeakYears?.length ? initialEval.windowPeakYears : initialEval?.peakYears;
      if (preferredPeaks?.length) {
        const currentYear = singleSelectedYear();
        const inRequestedWindow = !initialEval.spec?.temporal?.yearActive
          || (currentYear != null && currentYear >= initialEval.spec.temporal.startYear && currentYear <= initialEval.spec.temporal.endYear);
        const currentHasHits = initialEval.stats.currentYearEntities > 0;
        if (!currentHasHits || !inRequestedWindow) {
          const peakYear = preferredPeaks[0];
          if (peakYear !== currentYear) {
            commitTimelineRange([peakYear, peakYear], {
              skipRender: relayoutNeeded,
              beforeRender: () => {
                const ev = dynamicQueryEvaluation.value;
                const counts = ev?.categoryCounts || {};
                if (!(counts[selectedCategory.value] > 0)) {
                  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
                  if (best && best[1] > 0) selectedCategory.value = best[0];
                }
                expandDynamicQueryBranches(dynamicQueryEvaluation.value);
              },
            });
            jumpedByCommit = true;
          }
        }
      }
    }
  }

  if (!jumpedByCommit) {
    const evalResult = dynamicQueryEvaluation.value;
    if (!evalResult?.active) {
      lastHandledQueryRangeKey = currentQueryRangeKey();
      if (relayoutNeeded) renderTemplate();
      else refreshTemplate({ rebindControls: true });
      return;
    }
    const counts = evalResult.categoryCounts || {};
    if (!(counts[selectedCategory.value] > 0)) {
      const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
      if (best && best[1] > 0) selectedCategory.value = best[0];
    }
    expandDynamicQueryBranches(dynamicQueryEvaluation.value);
    lastHandledQueryRangeKey = currentQueryRangeKey();
    if (relayoutNeeded) renderTemplate();
    else refreshTemplate({ rebindControls: true });
  } else {
    lastHandledQueryRangeKey = currentQueryRangeKey();
    if (relayoutNeeded) {
      renderTemplate();
    } else {
      // commitTimelineRange 内部已完成中心树与时间轴刷新，仅需补刷新分类角标
      const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
      if (svg) canvasControls.bindTemplateControls(svg);
    }
  }
}

async function runDynamicQuery(queryText) {
  const clean = String(queryText || "").trim();
  if (!clean) return;
  if (institutionEvolutionActive.value) leaveInstitutionEvolutionView();
  if (viewMode.value !== "hierarchy") viewMode.value = "hierarchy";
  const token = ++dynamicQueryRequestToken;
  dynamicQueryLoading.value = true;
  dynamicQueryError.value = "";
  dynamicQueryBarCollapsed.value = false;
  if (!syncDynamicQueryLeftSlot({ relayout: true })) refreshTemplate({ rebindControls: true });
  try {
    const response = await requestDynamicQueryPlan(clean, {
      year: singleSelectedYear(),
      category: selectedCategory.value,
      selectedTitle: selectedEntity()?.title || "",
    });
    if (token !== dynamicQueryRequestToken) return;
    dynamicQueryMeasuredHeight.value = 0;
    dynamicQuerySpec.value = normalizeQuerySpec(response.querySpec, {
      yearMin: YEAR_MIN,
      yearMax: YEAR_MAX,
      titleMap: dataModel.index.titleMap,
    });
    dynamicQueryPlanMeta.value = {
      source: response.source || "rule_fallback",
      model: response.model || null,
      explanation: response.explanation || "",
      warnings: response.warnings || [],
      fallbackReason: response.fallbackReason || "",
      audit: response.audit || null,
    };
    dynamicQueryQueueIndex.value = 0;
    dynamicQueryLoading.value = false;
    focusDynamicQueryResults({ jumpToPeak: true });
  } catch (reason) {
    if (token !== dynamicQueryRequestToken) return;
    dynamicQueryLoading.value = false;
    dynamicQueryError.value = t("vue.dynamicQuery.planFailed", { reason: reason?.message || String(reason) });
    syncDynamicQueryLeftSlot({ relayout: true });
  } finally {
    if (token === dynamicQueryRequestToken) dynamicQueryLoading.value = false;
  }
}

function applyDynamicQueryPreset(preset) {
  if (!preset?.querySpec) return;
  if (institutionEvolutionActive.value) leaveInstitutionEvolutionView();
  if (viewMode.value !== "hierarchy") viewMode.value = "hierarchy";
  dynamicQueryRequestToken += 1;
  dynamicQueryLoading.value = false;
  dynamicQueryError.value = "";
  dynamicQueryBarCollapsed.value = false;
  dynamicQueryMeasuredHeight.value = 0;
  dynamicQuerySpec.value = normalizeQuerySpec(preset.querySpec, {
    yearMin: YEAR_MIN,
    yearMax: YEAR_MAX,
    titleMap: dataModel.index.titleMap,
  });
  dynamicQueryPlanMeta.value = {
    source: "preset",
    model: null,
    explanation: t(preset.subtitleKey),
    warnings: [],
    fallbackReason: "",
    audit: null,
  };
  dynamicQueryQueueIndex.value = 0;
  focusDynamicQueryResults({ jumpToPeak: true });
}

function updateDynamicQuerySpec(nextSpec) {
  dynamicQueryError.value = "";
  const prevCompare = Boolean(dynamicQuerySpec.value?.compare?.enabled);
  const normalized = normalizeQuerySpec(nextSpec, {
    yearMin: YEAR_MIN,
    yearMax: YEAR_MAX,
    titleMap: dataModel.index.titleMap,
  });
  if (prevCompare !== Boolean(normalized.compare?.enabled)) {
    dynamicQueryMeasuredHeight.value = 0;
  }
  dynamicQuerySpec.value = normalized;
  const needsCompareJump = Boolean(
    normalized.compare?.enabled
    && normalized.compare.targetYear != null
    && normalized.compare.targetYear !== singleSelectedYear(),
  );
  focusDynamicQueryResults({ jumpToPeak: needsCompareJump });
  const total = dynamicQueryEvaluation.value?.queueItems?.length || 0;
  if (dynamicQueryQueueIndex.value >= total) dynamicQueryQueueIndex.value = 0;
}

function clearDynamicQuery() {
  dynamicQueryRequestToken += 1;
  dynamicQueryLoading.value = false;
  dynamicQueryError.value = "";
  dynamicQuerySpec.value = null;
  dynamicQueryPlanMeta.value = null;
  dynamicQueryQueueIndex.value = 0;
  dynamicQueryBarCollapsed.value = false;
  dynamicQueryMeasuredHeight.value = 0;
  lastHandledQueryRangeKey = "";
  if (!syncDynamicQueryLeftSlot({ relayout: true })) refreshTemplate({ rebindControls: true });
}

function setDynamicQueryDisplayMode(mode) {
  dynamicQueryDisplayMode.value = mode === "filter" ? "filter" : "highlight";
  focusDynamicQueryResults({ jumpToPeak: false });
}

function jumpDynamicQueryYear(year) {
  if (!Number.isFinite(Number(year))) return;
  const target = Math.max(YEAR_MIN, Math.min(YEAR_MAX, Math.round(Number(year))));
  dynamicQueryQueueIndex.value = 0;
  commitTimelineRange([target, target], {
    beforeRender: () => expandDynamicQueryBranches(dynamicQueryEvaluation.value),
  });
  lastHandledQueryRangeKey = currentQueryRangeKey();
  const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
  if (svg) canvasControls.bindTemplateControls(svg);
}

function onDynamicQueryBarCollapse(val) {
  dynamicQueryBarCollapsed.value = Boolean(val);
  dynamicQueryMeasuredHeight.value = 0;
  if (!syncDynamicQueryLeftSlot({ relayout: true })) refreshTemplate();
}

function onDynamicQueryBarHeight(height) {
  const next = Number.isFinite(Number(height)) ? Math.max(0, Math.ceil(Number(height))) : 0;
  if (next === dynamicQueryMeasuredHeight.value) return;
  dynamicQueryMeasuredHeight.value = next;
  if (Math.abs(leftPanel.state.dynamicQueryHeight - dynamicQuerySlotHeight.value) >= 2) {
    syncDynamicQueryLeftSlot({ relayout: true });
  }
}

function stepDynamicQueryQueue(delta) {
  const evalResult = dynamicQueryEvaluation.value;
  const items = evalResult?.currentYearQueueItems?.length
    ? evalResult.currentYearQueueItems
    : (evalResult?.queueItems || []);
  if (!items.length) return;
  const nextIndex = ((dynamicQueryQueueIndex.value + delta) % items.length + items.length) % items.length;
  dynamicQueryQueueIndex.value = nextIndex;
  const item = items[nextIndex];
  if (!item) return;
  const targetEntity = dataModel.index.entityMap.get(item.entityId) || null;
  if (item.year != null && item.year !== singleSelectedYear()) {
    commitTimelineRange([item.year, item.year], {
      beforeRender: () => {
        selectedId.value = item.entityId;
        if (targetEntity) focusTimelineEntity(targetEntity, item.year);
      },
      rebindControls: true,
    });
  } else if (targetEntity) {
    selectedId.value = item.entityId;
    focusTimelineEntity(targetEntity, singleSelectedYear());
    refreshTemplate({ rebindControls: true });
  } else {
    selectLinkedEntity(item.entityId);
  }
  if (item.kind === "timepoint" && item.recordId != null) {
    emit("selection-change", {
      kind: "timepoint",
      id: item.recordId,
      entityId: item.entityId,
    });
  } else if (item.kind === "relation" && item.recordId != null) {
    emit("selection-change", {
      kind: "relation",
      id: item.recordId,
      relationId: item.recordId,
      entityId: item.entityId,
    });
  }
}

watch(() => [props.dataVersion, props.draftVersion], () => {
  if (!dynamicQuerySpec.value) return;
  const evalResult = dynamicQueryEvaluation.value;
  const total = evalResult?.currentYearQueueItems?.length || evalResult?.queueItems?.length || 0;
  if (dynamicQueryQueueIndex.value >= total) dynamicQueryQueueIndex.value = Math.max(0, total - 1);
  refreshTemplate({ rebindControls: true });
});

watch([selectedRange, selectedCategory], ([nextRange, nextCat], [prevRange, prevCat]) => {
  if (!timelineFocusNoticeLock) timelineFocusNotice.value = "";
  if (!dynamicQuerySpec.value) return;
  const key = `${nextRange?.[0] ?? ""}:${nextRange?.[1] ?? ""}:${nextCat ?? ""}`;
  if (key === lastHandledQueryRangeKey) return;
  if (nextRange?.[0] === prevRange?.[0] && nextRange?.[1] === prevRange?.[1] && nextCat === prevCat) return;
  lastHandledQueryRangeKey = key;
  dynamicQueryQueueIndex.value = 0;
  const keepSelected = selectedId.value != null && entityActive(selectedId.value) ? selectedId.value : null;
  expandDynamicQueryBranches(dynamicQueryEvaluation.value, { includeEntityId: keepSelected });
  refreshTemplate({ rebindControls: true });
});

watch([selectedId, viewMode, institutionEvolutionActive], () => {
  if (!timelineFocusNoticeLock) timelineFocusNotice.value = "";
});

watch(dynamicQuerySlotHeight, (nextHeight) => {
  if (nextHeight === 0 ? leftPanel.state.dynamicQueryHeight !== 0 : Math.abs(leftPanel.state.dynamicQueryHeight - nextHeight) >= 2) {
    leftPanel.state.dynamicQueryHeight = nextHeight;
    if (liveSvgRoot.value && viewMode.value === "hierarchy" && !institutionEvolutionActive.value) {
      renderTemplate();
    }
  }
});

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
    changeMarks: (...args) => timelineLayers.renderNodeChangeMarks(...args),
    queryHistogram: (...args) => timelineLayers.renderDynamicQueryHistogram(...args),
    yearStages: (...args) => timelineLayers.renderIntraYearStages(...args),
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
