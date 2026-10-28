<template>
  <div ref="hostRef" class="design-template"
    :class="{ loading: loading, 'revision-panel-active': revisionPanelActive, 'edit-mode': editMode }">
    <div v-if="error" class="template-message">{{ error }}</div>
    <div v-else-if="loading" class="template-message">载入 SVG 设计画板…</div>
    <div ref="svgMountRef" class="svg-mount" @pointerdown.capture="onSvgMountPointerDown" @click.capture="guardReparentClick"></div>
    <Teleport v-if="sourceSidebarTarget" :to="sourceSidebarTarget"><slot name="source-sidebar" /></Teleport>
    <DictionaryPageButtons ref="scanViewerRef" hide-trigger :pages="scanView.pages" :entry-title="scanView.title"
      :placement-box="scanPlacementBox" />
    <div v-if="reparentDragLabel" class="hierarchy-drag-label" :style="reparentDragStyle">{{ reparentDragLabel }}</div>
    <aside v-if="stepDetailsOpen && stepDetailLines.length && viewMode === 'hierarchy'"
      class="step-change-details" aria-label="本步完整变化" @keydown.esc="stepDetailsOpen = false">
      <header><strong>完整变化{{ stepReveal?.prefix ? ` · ${stepReveal.prefix}` : "" }}</strong><button type="button" @click="stepDetailsOpen = false">收起</button></header>
      <p>图中展开当前类别的相关节点；跨类别、已撤编制等变化一并列在下方。</p>
      <ul><li v-for="(line, index) in stepDetailLines" :key="index">{{ line }}</li></ul>
    </aside>
    <div v-if="comparePicker && viewMode === 'hierarchy'" class="compare-picker" role="dialog" aria-label="选择比较截面"
      :style="{ left: `${comparePicker.left}px`, top: `${comparePicker.top}px` }"
      @keydown.esc.stop="closeComparePicker" @pointerdown.stop @click.stop>
      <header>
        <span>{{ compareCurrentText }} →</span>
        <input v-model="compareYearInput" type="number" inputmode="numeric" :min="YEAR_MIN" :max="YEAR_MAX"
          aria-label="比较年份" title="回车比较该年年末"
          @keydown.enter.prevent="compareOptions.length && compareToMoment(compareOptions.at(-1))" />年
        <button type="button" class="compare-close" aria-label="关闭" @click="closeComparePicker">×</button>
      </header>
      <div v-if="compareYear != null" class="compare-months">
        <button v-for="option in compareOptions" :key="option.key" type="button" :title="option.title"
          @click="compareToMoment(option)">{{ option.label }}</button>
      </div>
      <p v-else class="compare-hint">{{ YEAR_MIN }}–{{ YEAR_MAX }}</p>
    </div>
    <iframe v-if="sansiFrameCase" :key="sansiFrameKey" ref="sansiFrameRef" class="sansi-frame" :style="sansiFrameStyle"
      :src="sansiFrameSrc" :title="`宋代${sansiFrameCase.title}机构设置沿革`" @load="postSansiAxis(); postSansiViewState()"></iframe>
    <span v-if="evolutionEntryNotice" class="focus-navigation-status" role="status">{{ evolutionEntryNotice }}</span>
    <span class="sr-only" aria-live="polite">{{ evidenceReviewAnnouncement }}</span>
    <span v-if="focusNavigationStatus.includes('失败')"
      class="focus-navigation-status" role="status">{{ focusNavigationStatus }}</span>
  </div>
</template>

<script setup>
import { DIRECT_CASES } from "../../public/sansi-direct/case_catalog.js";
import {bindHierarchyHistory} from "../utils/hierarchy_history.js";
import {HISTORY_GEOMETRY} from '../utils/history_geometry.js';
import {DESIGN_VIEW_BOX} from '../utils/design_canvas.js';
import { shallowRef, computed, nextTick, onMounted, onUnmounted, ref, toRaw, watch } from "vue";
import DictionaryPageButtons from "./DictionaryPageButtons.vue";
import * as d3 from "d3";
import { sanitizeSansiViewState } from '../utils/sansi_view_state.js';
import { sourceMainRight, sourceSidebarBounds, SOURCE_SIDEBAR_DEFAULT_WIDTH } from '../utils/source_sidebar_layout.js';
import { decorateSourceReferences } from '../utils/source_links';
import { buildHierarchyReparentProposal } from "../utils/hierarchy_reparent.js";
import { captureReparentLayout, animateReparentLayout } from "../utils/hierarchy_reparent_motion.js";
import {
  buildMomentSnapshot,
  buildYearSnapshot,
  hierarchyEdgesWithoutCollectives,
  timepointMoment,
  YEAR_END_FRACTION,
} from "../utils/snapshot";
import { diffFocusFacts, focusFacts, focusLineage, intraYearStages } from "../utils/intra_year_stages";
import { observedGhostPlacementForMoment } from "../utils/observed_ghost.js";
import { stepCarriedStaffItems, stepChangeEntityIds, stepEvidenceItems } from "../utils/step_evidence.js";
import { compareStageOptions, momentText } from "../utils/compare_moments.js";
import {
  buildInstitutionGroupNodes,
  CENTRAL_GROUP_NAMES,
  entityInstitutionGroup,
  institutionGroupId,
} from "../utils/central_groups";
import {
  buildSubordinateGroupNodes,
  subordinateGroupFor,
  subordinateGroupId,
} from "../utils/subordinate_groups";
import {
  anchorBranchToGroup,
  buildHierarchyEdgeIndex,
  fitRangeShift,
  focusPanToCenter,
  hierarchyCardSeparation,
  hierarchyPackingBranches,
  hierarchyPanBounds,
  isHorizontalWheelGesture,
  nextHierarchyLayerY,
  panFromScrollbarOffset,
  panScrollbarGeometry,
  pushOverlappingBranches,
  relativeAffineMatrix,
  virtualBusRange,
  virtualBusY,
} from "../utils/hierarchy_layout";
import {
  collapseInstitutionGroups,
  compositionDetailButtonVisible,
  expansionAfterLayout,
  expansionAnchorId,
  hierarchyPathAfterInstitutionGroupToggle,
  institutionGroupsAfterLayout,
  mergeExpansionPaths,
  removeExpandedSubtree,
  toggleInstitutionGroupIds,
} from "../utils/hierarchy_expansion";
import {
  headerLayoutFor,
  hierarchyAnimationShouldRun,
} from "../utils/hierarchy_animation";
import {
  resolveHierarchyContext,
} from "../utils/hierarchy_navigation";
import {
  clampCompositionScroll,
  compositionScrollAfterDrag,
  compositionSliderGeometry,
} from "../utils/composition_scroll";
import { buildCompositionModel } from "../utils/composition_model";
import { collectiveDictionaryTitles } from "../utils/collective_dictionary.js";
import { searchNavigationYear } from "../utils/search_navigation.js";
import { normalizeSectionSizes, clampSectionBoundary } from "../utils/left_section_resize.js";
import { presenceSegments } from "../utils/entity_timeline_strip.js";
import { collectiveLifecycleTimepoints } from "../../../shared/collective_lifecycle.js";
import { entityRoleLetter } from "../utils/entity_role_badge.js";
import { compareTimelineEvents, timelineChainPositions } from "../utils/timeline_order.js";
import { basisParagraphs, relationMentionNames } from "../utils/relation_basis.js";
import { CONTRACT_EVENT_LABELS } from "../utils/event_timeline.js";
import {
  fitCompositionBlock,
  layoutComposition,
  COMPOSITION_GEOMETRY,
} from "../utils/composition_layout";
import { buildEvolutionLanes, buildEvolutionModel } from "../utils/evolution_model";
import { layoutEvolutionModel } from "../utils/evolution_layout";
import { windowEvolutionModel } from "../utils/evolution_window";
import {
  compositeEventDetailHeader,
  compositeEventSelection,
  evolutionComparisonAfterAdd,
  evolutionDetailSelection,
} from "../utils/evolution_selection";
import {
  evolutionSelectionComparison,
  formatYearOffset,
  resolveHierarchyReturnContext,
  resolveHierarchyReturnContexts,
  staffEdgesForEvolutionTimepoint,
} from "../utils/evolution_context";
import {
  crossReferencedTitles,
  entityDictionaryOriginal,
  entityOriginalSections,
  entrySourceLabel,
  mentionNames,
  mergedSectionNote,
  resolveEntityDictionary,
  sourceMentions,
  separateDutyComposition,
} from "../utils/dictionary_entry";
import { deferredStaffFor } from "../utils/deferred_staff";
import { governanceSeatEntityIds, hierarchyEdgesWithoutSeats } from "../utils/governance_seats";
import { primaryChangeKind } from "../utils/node_change_marks";
import { navigationDataIdentity } from "../utils/navigation_data_identity.js";
import {
  NODE_CHANGE_ALGORITHM_VERSION,
  hashText,
  nodeChangePayload,
  nodeStateForYear,
} from "../utils/node_change_timeline";
import { groupChangeTimeline } from "../utils/group_change_marks";
import { timepointContextSections } from "../utils/evolution_detail_metadata";
import { relationshipSourceOriginal } from "../utils/relationship_source";
import {
  evidenceHighlightMask,
  evidenceHighlightTerms,
} from "../utils/evidence_highlight";
import { relationOriginalSections } from "../utils/relation_detail_sections";
import {
  uniqueEvidenceCitations,
  evidenceReviewButtonLabel,
  evidenceReviewDictionaryHighlights,
  evidenceReviewKey,
  evidenceReviewQuotationHighlights,
  evidenceReviewSections,
  requestCachedEvidenceReview,
  requestEvidenceReview,
} from "../utils/evidence_review";
import {
  compareInstitutionIdsBySourceOrder,
  compareInstitutionsBySourceOrder,
} from "../utils/institution_order";
import { orderForMoveEdges } from "../utils/diff_layout_order.js";
import { renderEvolutionOverlay } from "../renderers/evolution_renderer";
import { renderTimetreeOverlay } from "../renderers/timetree_renderer";
import {
  buildTimetreeRows,
  defaultTimetreeExpandedKeys,
  timetreeCategoryKey,
  timetreeLaneEntityIds,
  toggleTimetreeExpansion,
} from "../utils/timetree_model";
import {
  clampTimetreeScroll,
  layoutTimetreeEvents,
  layoutTimetreeRelations,
  layoutTimetreeSegments,
  TIMETREE_GEOMETRY,
  timetreeLayoutSpan,
  timetreeEventsForLane,
  timetreeRelationEndpointIds,
  timetreeRelationsForEntity,
  timetreeYearToX,
} from "../utils/timetree_layout";
import { formatStandardTime } from "../utils/time_format";
import {
  formatTimelineSelectionHeader,
  normalizeTimelineEras,
  normalizeTimelineEmperorReigns,
} from "../utils/timeline_data";

import { detailHeaderLayout } from "../utils/detail_header";
import {
  nodeChangeIndicatorAriaLabel,
  nodeChangeIndicatorItems,
  nodeChangeIndicatorLayout,
} from "../utils/node_change_indicator";
import {
  CHANGE_TYPE_LABELS,
  buildSnapshotTransition,
  buildStructuralChangeIndex,
  changeSummaryForEntities,
  changeSummaryForEntity,
  changesForEntities,
  changesForEntity,
  resolveTransitionSelection,
} from "../utils/transition_model";
import { buildCompositeEvolutionModel } from "../utils/composite_evolution_model";

const props = defineProps({
  data: { type: Object, required: true },
  dataVersion: { type: String, default: "" },
  draftVersion: { type: String, default: "" },
  modelResult: { type: Object, default: null },
  initialState: { type: Object, default: null },
  sourcePanelWidth: { type: Number, default: SOURCE_SIDEBAR_DEFAULT_WIDTH },
  sourcePanelOpen: { type: Boolean, default: false },
  revisionPanelActive: { type: Boolean, default: false },
  editMode: { type: Boolean, default: false },
  hierarchyReparentEnabled: { type: Boolean, default: false },
  hierarchyReparentProposal: { type: Object, default: null },
  globalUndoAvailable: { type: Boolean, default: false },
  fixedViewMode: { type: String, default: "" },
});
const emit = defineEmits(["state-change", "selection-change", "detail-entity-change", "global-undo", "hierarchy-reparent", "hierarchy-drag-state", "left-settings-layout", "source-reference", "ready-change", "model-context", "relation-entity-ids", "details-request"]);
const sourceSidebarTarget = shallowRef(null);
let sourceSidebarViewport = null;
const reparentDragLabel = ref("");
const reparentDragStyle = ref({});
let cancelReparentDrag = null;
const reparentLayoutProposal = ref(null);
let reparentLayoutBase = null;
let cancelReparentLayoutMotion = null;
let suppressReparentClickUntil = 0;

function proposeHierarchyReparent(parentId, relationId, childId = selectedId.value) {
  try {
    const proposal = buildHierarchyReparentProposal(toRaw(props.data), currentSnapshot.value,
      Number(childId), Number(parentId), relationId ? { relationId: Number(relationId) } : {});
    emit("hierarchy-reparent", { proposal });
    return proposal;
  } catch (reason) {
    emit("hierarchy-reparent", { error: reason.message, candidates: reason.candidates || [], childId, parentId });
  }
}

function guardReparentClick(event) {
  if (Date.now() < suppressReparentClickUntil) {
    event.preventDefault(); event.stopImmediatePropagation();
  }
}

function reparentProposalKey(proposal) {
  return proposal ? `${proposal.childId}:${proposal.parentId}:${proposal.relationId}` : "";
}

function startHierarchyReparent(event) {
  if (!props.hierarchyReparentEnabled || viewMode.value !== "hierarchy" || event.button !== 0) return;
  const node = event.target.closest?.(".dynamic-tree-node[data-entity-id]");
  const id = Number(node?.dataset.entityId);
  if (!id || id !== selectedId.value || entityMap.get(id)?.type !== "机构") return;
  if (event.target.closest?.(".node-change-indicator, .composition-detail-button")) return;
  event.preventDefault(); event.stopPropagation();
  if (pendingNodeClick) { window.clearTimeout(pendingNodeClick.timer); pendingNodeClick = null; }
  cancelReparentDrag?.();
  let moved = false, target = null, frame = null, landingFrame = null, avatar = null;
  let delta = { x: 0, y: 0 }, lastEvent = event, targetProposal = null;
  const svg = node.ownerSVGElement;
  const source = node.classList.contains("inline-design-detail")
    ? node.querySelector("polygon")?.parentElement || node : node;
  const rootMatrix = svg.getScreenCTM();
  const sourceMatrix = source.getScreenCTM();
  if (!rootMatrix || !sourceMatrix) return;
  const inverse = rootMatrix.inverse();
  const matrix = inverse.multiply(sourceMatrix);
  const origin = new DOMPoint(event.clientX, event.clientY).matrixTransform(inverse);
  const matrixText = `matrix(${matrix.a} ${matrix.b} ${matrix.c} ${matrix.d} ${matrix.e} ${matrix.f})`;
  const originalOpacity = source.style.opacity;
  const proposals = new Map();
  const clearTarget = () => {
    target?.classList.remove("hierarchy-drop-target", "hierarchy-drop-invalid");
    target = null; targetProposal = null;
  };
  const placeAvatar = (point) => avatar?.setAttribute("transform", `translate(${point.x} ${point.y}) ${matrixText}`);
  const detach = () => {
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", up, true);
    window.removeEventListener("pointercancel", cancel, true);
    window.removeEventListener("keydown", key, true);
    window.removeEventListener("blur", cancel);
  };
  const cleanup = () => {
    detach();
    if (frame != null) cancelAnimationFrame(frame);
    if (landingFrame != null) cancelAnimationFrame(landingFrame);
    avatar?.remove();
    source.style.opacity = originalOpacity;
    clearTarget(); reparentDragLabel.value = "";
    emit("hierarchy-drag-state", false);
    cancelReparentDrag = null;
  };
  const draw = () => {
    frame = null;
    const e = lastEvent;
    const point = new DOMPoint(e.clientX, e.clientY).matrixTransform(inverse);
    delta = { x: point.x - origin.x, y: point.y - origin.y };
    placeAvatar(delta);
    const nextTarget = document.elementsFromPoint(e.clientX, e.clientY)
      .map(el => el.closest?.(".dynamic-tree-node[data-entity-id]"))
      .find(el => el && svgMountRef.value?.contains(el) && Number(el.dataset.entityId) !== id) || null;
    if (nextTarget !== target) {
      clearTarget(); target = nextTarget;
      if (target) {
        const parentId = Number(target.dataset.entityId);
        if (!proposals.has(parentId)) {
          try { proposals.set(parentId, { proposal: buildHierarchyReparentProposal(toRaw(props.data), currentSnapshot.value, id, parentId) }); }
          catch (error) { proposals.set(parentId, { error }); }
        }
        targetProposal = proposals.get(parentId);
        target.classList.add(targetProposal.proposal ? "hierarchy-drop-target" : "hierarchy-drop-invalid");
      }
    }
    reparentDragLabel.value = targetProposal?.proposal
      ? `松开：移至${targetProposal.proposal.parentTitle}`
      : targetProposal?.error?.message || "拖到新上级，Esc 取消";
    reparentDragStyle.value = { left: `${Math.min(e.clientX + 18, window.innerWidth - 280)}px`, top: `${Math.min(e.clientY + 18, window.innerHeight - 80)}px` };
  };
  const settle = (destination) => {
    detach();
    if (frame != null) { cancelAnimationFrame(frame); frame = null; }
    reparentDragLabel.value = "";
    const from = { ...delta }, start = performance.now();
    const duration = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 0 : 240;
    const tick = (now) => {
      const progress = duration ? Math.min(1, (now - start) / duration) : 1;
      const eased = 1 - (1 - progress) ** 3;
      placeAvatar({ x: from.x + (destination.x - from.x) * eased, y: from.y + (destination.y - from.y) * eased });
      if (progress < 1) landingFrame = requestAnimationFrame(tick);
      else cleanup();
    };
    landingFrame = requestAnimationFrame(tick);
  };
  const move = (e) => {
    if (e.pointerId !== event.pointerId) return;
    moved ||= Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) > 5;
    if (!moved) return;
    e.preventDefault(); e.stopPropagation();
    if (!avatar) {
      emit("hierarchy-drag-state", true);
      avatar = document.createElementNS("http://www.w3.org/2000/svg", "g");
      avatar.classList.add("hierarchy-drag-avatar");
      avatar.setAttribute("aria-hidden", "true");
      const clone = source.cloneNode(true);
      clone.removeAttribute("transform"); clone.style.visibility = "visible"; clone.style.opacity = "1";
      for (const element of [clone, ...clone.querySelectorAll("*")]) {
        element.removeAttribute("id"); element.removeAttribute("data-entity-id");
        element.removeAttribute("tabindex"); element.style.pointerEvents = "none";
      }
      clone.querySelectorAll(".node-change-indicator").forEach(el => el.remove());
      avatar.appendChild(clone); svg.appendChild(avatar);
      source.style.opacity = "0.25";
    }
    lastEvent = e;
    if (frame == null) frame = requestAnimationFrame(draw);
  };
  const up = (e) => {
    if (e.pointerId !== event.pointerId) return;
    if (!moved) { cleanup(); return; }
    lastEvent = e;
    if (frame != null) { cancelAnimationFrame(frame); frame = null; }
    draw();
    const parentId = Number(target?.dataset.entityId);
    suppressReparentClickUntil = Date.now() + 400;
    e.preventDefault(); e.stopPropagation();
    const proposal = parentId ? proposeHierarchyReparent(parentId, null, id) : null;
    if (proposal) {
      const before = captureReparentLayout(svg);
      const dragged = before.get(String(id));
      if (dragged && avatar?.getScreenCTM()) dragged.matrix = avatar.getScreenCTM();
      cleanup();
      applyReparentLayout(proposal, before);
    } else {
      if (!parentId) emit("hierarchy-reparent", { error: "未放到上级机构，节点已退回原位。" });
      settle({ x: 0, y: 0 }, false);
    }
  };
  const cancel = (e) => {
    if (e?.type === "pointercancel" && e.pointerId !== event.pointerId) return;
    suppressReparentClickUntil = Date.now() + 400;
    if (avatar) settle({ x: 0, y: 0 }, false); else cleanup();
  };
  const key = (e) => { if (e.key === "Escape") { e.stopPropagation(); cancel(); } };
  cancelReparentDrag = cleanup;
  window.addEventListener("pointermove", move, { capture: true, passive: false });
  window.addEventListener("pointerup", up, true);
  window.addEventListener("pointercancel", cancel, true);
  window.addEventListener("keydown", key, true);
  window.addEventListener("blur", cancel);
}
const initialState = props.initialState || {};

const hostRef = ref(null);
const svgMountRef = ref(null);
const loading = ref(true);
const error = ref("");
const VIEW_MODES = ["hierarchy", "composition", "evolution"];
const viewMode = ref(VIEW_MODES.includes(props.fixedViewMode)
  ? props.fixedViewMode
  : new URLSearchParams(window.location.search).get("view") === "sansi"
    ? "hierarchy"
    : VIEW_MODES.includes(initialState.viewMode)
      ? initialState.viewMode
      : "hierarchy");
const viewModeLocked = computed(() => VIEW_MODES.includes(props.fixedViewMode));
// 层级/编制画板使用细长标题栏（见 COMPACT_HEADER_LAYOUT），下方内容随之上移 contentShift。
const headerLayout = () => headerLayoutFor(viewMode.value);
const contentShift = () => headerLayout().contentShift || 0;
function isEvolutionCanvasMode() {
  return viewMode.value === "evolution";
}
const evolutionMode = ref(initialState.evolutionMode === "compare" ? "compare" : "single");
const evolutionEntityIds = ref(Array.isArray(initialState.evolutionEntityIds)
  ? initialState.evolutionEntityIds.slice(0, 4)
  : []);
const selectedEvolutionItem = ref(initialState.selectedEvolutionItem
  ? { ...initialState.selectedEvolutionItem, item: null }
  : null);
const evidenceReviewAnnouncement = ref("");
const evidenceReviewResults = new Map();
const evidenceReviewHydratedKeys = new Set();
let evidenceReviewGeneration = 0;
let evidenceReviewController = null;
watch(
  () => `${selectedEvolutionItem.value?.kind || ""}:${selectedEvolutionItem.value?.id || ""}`,
  () => {
    evidenceReviewGeneration += 1;
    evidenceReviewController?.abort();
    evidenceReviewController = null;
  },
);
const evolutionLanePage = ref(Number.isFinite(initialState.evolutionLanePage)
  ? Math.max(1, Math.floor(initialState.evolutionLanePage))
  : 1);
const evolutionSearchOpen = ref(false);
const compositeExpandedEntityIds = ref(new Set());
const compositeScopeScrollOffset = ref(0);
const compositeStaffScrollOffset = ref(0);
const compositeBandScrollOffsets = ref({
  subordinate: 0,
  staff: 0,
  responsibility: 0,
});
const compositeSelectedEvent = ref(null);
const compositeExpandedBands = ref(new Set(["subordinate", "staff", "responsibility"]));
const comparisonPaneOffsets = ref({
  hierarchy: {
    x: Number(initialState.comparisonPaneOffsets?.hierarchy?.x) || 0,
    y: Number(initialState.comparisonPaneOffsets?.hierarchy?.y) || 0,
  },
  evolution: {
    x: Number(initialState.comparisonPaneOffsets?.evolution?.x) || 0,
    y: Number(initialState.comparisonPaneOffsets?.evolution?.y) || 0,
  },
});
// 时间线树视图状态：展开键 null = 用默认（制度组全展开）；滚动与选中独立于其他视图。
const timetreeExpandedKeys = ref(null);
const timetreeScroll = ref(0);
const timetreeSelectedEventId = ref(null);
const timetreeSelectedRelationId = ref(null);
const timetreeSelectedRelation = ref(null);
// 层级图中选中的上下级连线（看这条关系的依据）：{ parentId, childId }
const hierarchySelectedLink = ref(null);
// 左栏时间线里点选的关系（分合、演变等 changeRelations 一条）：层级展开到两端，详情显示这条关系
const stripSelectedRelation = ref(null);
// 选着上下级连线时，时间线不属于任何一端：整块（标题、折叠钮、列表）不画，详情顶上来
const timelineAbsent = () => viewMode.value === "hierarchy" && hierarchySelectedLink.value != null;
const selectedRange = ref(Array.isArray(initialState.selectedRange)
  ? initialState.selectedRange.slice(0, 2)
  : [1080, 1080]);
const pendingRange = ref([...selectedRange.value]);
const timelineSelectionActive = ref(initialState.timelineSelectionActive ?? true);
const selectedId = ref(initialState.selectedId ?? null);
// 一键跳转的目标机构：层级图中以朱色外框标出，刚跳入时短暂脉动；选中其他实体后取消。
const jumpHighlightId = ref(null);
// 跳转目标是官职时：在所属机构的就地编制面板中高亮该官职。
const jumpHighlightOfficialId = ref(null);
let jumpHighlightStartedAt = 0;
const JUMP_HIGHLIGHT_PULSE_MS = 2400;
// 入口上下文只存在于本次层级 → 演变会话，不写入 localStorage。
const evolutionEntryContext = ref(null);
const hierarchyReturnNotice = ref(null);
const changeTrackEntityId = ref(null);
const changeTrackGroup = ref(null);
const focusedTransition = ref(null);
const compositionFocusId = ref(initialState.compositionFocusId ?? null);
const selectedCategory = ref(initialState.selectedCategory || "中央机构");
const expandedDetailId = ref(null);
const inlineDetailField = ref("duty");
const inlineDetailOfficialId = ref(null);
// 层级树展开状态多为非响应式变量，每次重绘后同步一份快照供持久化，
// 刷新页面后据此恢复原有展开界面。
const persistedHierarchyExpansion = ref(null);
const spaceAwareExpansion = ref(initialState.spaceAwareExpansion ?? false);
const showVirtualNodes = ref(initialState.showVirtualNodes !== false);
const hierarchyAnimationEnabled = ref(false);
const svgCache = new Map();
const hierarchyTemplateCache = new WeakMap();
const yearSnapshotCache = new Map();
let yearSnapshotDataIdentity = null;
// 年内分段：选中单一年份时，可按月日查看该年内某一时刻的截面；null 表示年末。
const intraYearMoment = ref(initialState.intraYearMoment ?? null);
const intraYearStagesCache = new Map();
// 观察对象（机构）：双击节点设定，与单击选中分开；时间轴变化点、年内分段与编制高亮
// 都围绕它。该机构某时不存在、选中被自动改到别处时也不变。
const intraYearAnchorId = ref(initialState.observedId ?? null);
const observationCleared = ref(initialState.observationCleared === true);
let detailPanelScrollOffset = 0;
let pendingDetailSectionKey = null;
// 左栏机构时间线上点中的记载：{ entityId, year, ids }；详情框据此列出该年记载。
let stripFocus = null;
// 沿革图里点中的事件图标（或时间线里点中的记载）：{ entityId, ids（本机构的时间点）, relationIds }；
// 左栏时间线高亮并滚到这几条，详情显示这条记载及其原文
let sansiEventFocus = null;
const collapsedHierarchyIds = new Set();
let expandedHierarchyPath = [];
let hierarchyPanX = 0;
let hierarchyPanY = 0;
let hierarchyPanFocusId = null;
let hierarchyPanTransitionOverride = null;
let hierarchyEdgeIndexCache = {
  sourceEdges: null,
  collectiveIds: null,
  index: buildHierarchyEdgeIndex(),
};
let expandedInstitutionGroupIds = [];
let lastExpandedInstitutionGroupId = null;
let expandedSubordinateGroupIds = [];
let lastExpandedSubordinateGroupId = null;
let inlineCompositionScrollOffset = 0;
let renderRevision = 0;
let lastExpandedHierarchyId = null;
let timelineRefreshFrame = null;
let timelineRefreshNeedsStatic = false;
let evolutionModelCacheKey = "";
let evolutionModelCache = null;
let compositeEvolutionModelCacheKey = "";
let compositeEvolutionModelCache = null;
const compositeEventCache = new Map();
let evolutionLayoutCacheKey = "";
let evolutionLayoutCache = null;
let structuralChangeIndex = null;
let activeTransitionAnimation = 0;
let activeTransitionCleanupFrame = null;
let reduceMotionQuery = null;
const expandedChangeEvidenceKeys = new Set();
const transitionTrackItemKeyCache = new WeakMap();

// 服务器接口仍兼容旧的 institution/duty 键；进入新综合时间线前统一
// 映射为下属机构/职责泳道，避免异步返回后把新泳道重新覆盖成旧结构。
function normalizeCompositeBands(bands) {
  if (!bands || typeof bands !== "object") return bands;
  const subordinate = bands.subordinate || bands.institution || [];
  const responsibility = bands.responsibility || bands.duty || [];
  const remap = (items, lane) => (items || []).map((event) => ({
    ...event,
    band: lane,
    laneType: lane,
  }));
  return {
    main: remap(bands.main, "main"),
    subordinate: remap(subordinate, "subordinate"),
    staff: remap(bands.staff, "staff"),
    responsibility: remap(responsibility, "responsibility"),
  };
}

function requestCompositeEvents(focusEntityId, year) {
  if (focusEntityId == null) return;
  const normalizedYear = Number.isFinite(Number(year)) ? Math.round(Number(year)) : "all";
  const key = `${focusEntityId}:${normalizedYear}`;
  if (compositeEventCache.has(key)) return;
  const params = new URLSearchParams({
    focus_entity_id: String(focusEntityId),
    include_details: "1",
  });
  if (normalizedYear !== "all") params.set("year", String(normalizedYear));
  const pending = fetch(`/api/composite-events?${params.toString()}`, { cache: "no-store" })
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    })
    .catch(() => {
      compositeEventCache.set(key, { error: true });
      if (compositeEvolutionModelCacheKey === key) refreshTemplate();
      return null;
    })
    .then((result) => {
      if (!result) return null;
      compositeEventCache.set(key, result);
      if (compositeEvolutionModelCacheKey === key && compositeEvolutionModelCache) {
        compositeEvolutionModelCache.bands = normalizeCompositeBands(result.bands)
          || compositeEvolutionModelCache.bands;
        compositeEvolutionModelCache.bandEvents = Object.values(compositeEvolutionModelCache.bands)
          .flat();
        // 新焦点的异步事件到达时必须直接可见。此前整带误触会留下
        // 折叠状态，造成接口已有几十条记录而画面看似为空。
        compositeExpandedBands.value = new Set(["subordinate", "staff", "responsibility"]);
        compositeBandScrollOffsets.value = { subordinate: 0, staff: 0, responsibility: 0 };
        refreshTemplate();
      }
      return result;
    });
  compositeEventCache.set(key, pending);
}

const YEAR_MIN = props.data.meta?.yearMin ?? 960;
const YEAR_MAX = props.data.meta?.yearMax ?? 1279;
const TIMELINE_SCALE_END = YEAR_MAX + 1;
// 直接沿用原设计稿“年份”刻度竖线的两个端点：960 年 x=221.63，
// 1280 年 x=1546.36。210.2/1535.6 是原稿年份文字的左起点，
// 不是刻度坐标；若误用文字起点，960 年的所有运行标记都会整体偏左。
// 时间轴上的所有运行数据（年号、事件、范围选择）必须共用这条坐标映射。
// 时间轴去掉左侧行名与右侧编码信息图例后，框线与层级/编制区域（503.48–1813.32）左右对齐；
// 刻度两端各留 TIMELINE_AXIS_INSET，原稿静态刻度按 designTimelineX 线性换算到新坐标。
// 左界随左栏收窄 24 左移；整个左栏折起时再随主区左移（见 applyTimelineFrame，每次重建画板前调用）。
let TIMELINE_FRAME_RIGHT = 1813.32;
const TIMELINE_AXIS_INSET = 24;
let TIMELINE_FRAME_LEFT = 503.48 - 24;
let TIMELINE_X_MIN = TIMELINE_FRAME_LEFT + TIMELINE_AXIS_INSET;
let TIMELINE_X_MAX = TIMELINE_FRAME_RIGHT - TIMELINE_AXIS_INSET;
const designTimelineX = (x) => TIMELINE_X_MIN
  + (x - HISTORY_GEOMETRY.startX) * (TIMELINE_X_MAX - TIMELINE_X_MIN) / (HISTORY_GEOMETRY.endX - HISTORY_GEOMETRY.startX);
const yearScale = d3.scaleLinear()
  .domain([YEAR_MIN, TIMELINE_SCALE_END])
  .range([TIMELINE_X_MIN, TIMELINE_X_MAX])
  .clamp(true);
let TIMELINE_YEAR_WIDTH = yearScale(YEAR_MIN + 1) - yearScale(YEAR_MIN);
// 沿革案例共用原项目时间轴；确切范围由 iframe 的数据元信息回传。
const SANSI_CASES = DIRECT_CASES;
function sansiDescriptorFor(entityId) {
  const entity = (props.data?.entities || []).find(item => item.id === Number(entityId));
  if (!entity || entity.type !== "机构") return null;
  return SANSI_CASES.find(item => item.rootId === entity.id)
    || { key: `entity-${entity.id}`, title: entity.title, rootId: entity.id, start: 960, end: 1280 };
}
const initialSansiParams = new URLSearchParams(window.location.search);
const initialCaseKey = initialSansiParams.get("case") || initialState.sansiCase;
const initialSansiEntity = sansiDescriptorFor(initialSansiParams.get("entity")
  || (initialSansiParams.has("case") ? SANSI_CASES.find(item => item.key === initialCaseKey)?.rootId : initialState.sansiEntityId));
const sansiEntity = ref(initialSansiEntity);
const evolutionEntryNotice = ref("");
const sansiCaseKey = ref(initialSansiEntity?.key || (SANSI_CASES.some((item) => item.key === initialCaseKey) ? initialCaseKey : "sansi"));
const sansiCase = computed(() => (sansiEntity.value?.key === sansiCaseKey.value ? sansiEntity.value : null)
  || SANSI_CASES.find((item) => item.key === sansiCaseKey.value) || SANSI_CASES[0]);
// 详情补载和草稿预览不更改正式数据版本，不能因此反复卸载沿革图。
// 已核对的三司静态案例不跟随正式库刷新；其他机构重新读取当前版本。
// 预画：未进沿革视图时，选中的机构约 0.3 秒后就在隐藏的沿革图里取数、画好；
// 进入沿革视图若正是这个机构，直接显示同一个 iframe，不再重新加载。
const SANSI_PREWARM_MS = 300;
const sansiPrewarm = shallowRef(null);
const sansiFrameCase = computed(() => (sansiActive.value ? sansiCase.value : sansiPrewarm.value));
// 各机构（含三司）都按主库实时数据出图；主库或草稿变化时重新取数（有草稿时服务端按“主库 + 草稿”生成）
const sansiFrameKey = computed(() => !sansiFrameCase.value ? null : `${sansiFrameCase.value.key}:${props.dataVersion}:${props.draftVersion}`);
const sansiFrameSrc = computed(() => !sansiFrameCase.value ? "about:blank"
  : `./sansi-direct/direct.html?embed=1&ui=destination-paper-2&entity=${sansiFrameCase.value.rootId}`);
const sansiYearRange = ref([sansiCase.value.start, sansiCase.value.end]);
const sansiModelStatus = shallowRef(null);
let sansiWarp = null;   // 沿革图聚焦时的横向鱼眼（sansi:warp），见 applyTimelineFrame
// 沿革图左侧只留根机构外框的内边距与框线（直属版已无根块与出根弧线），图向左铺满
const SANSI_AXIS_INSET = 10;
function applyTimelineFrame() {
  TIMELINE_FRAME_RIGHT = sourceMainRight(props.sourcePanelOpen, props.sourcePanelWidth);
  TIMELINE_X_MAX = TIMELINE_FRAME_RIGHT - TIMELINE_AXIS_INSET;
  TIMELINE_FRAME_LEFT = mainAreaLeft() + 3.48;
  TIMELINE_X_MIN = TIMELINE_FRAME_LEFT + (sansiActive.value ? SANSI_AXIS_INSET : TIMELINE_AXIS_INSET);
  // 三司图聚焦时横向鱼眼：时间线照三司图传来的分段比例重画（年份 → 0—1），与图逐年对齐
  const warp = sansiActive.value ? sansiWarp : null;
  yearScale.domain(warp ? warp.years : sansiActive.value ? sansiYearRange.value : [YEAR_MIN, TIMELINE_SCALE_END]);
  yearScale.range(warp ? warp.fr.map((f) => TIMELINE_X_MIN + f * (TIMELINE_X_MAX - TIMELINE_X_MIN)) : [TIMELINE_X_MIN, TIMELINE_X_MAX]);
  TIMELINE_YEAR_WIDTH = yearScale(YEAR_MIN + 1) - yearScale(YEAR_MIN);
}

// 详情框底边原在 877.67；时间轴让出左侧后，详情框下延到时间轴底线 1024。
// 细长标题栏下详情框整组上移 contentShift（transform），框内坐标不变，只把框内底边相应放低，
// 使画面上的底边仍落在 1024。
const DETAIL_PANEL_DESIGN_BOTTOM = 877.67;
// 细长标题栏下，统计与详情框之间留出“机构时间线”一栏与“机构详情”标题（ENTITY_STRIP_HEIGHT），
// 详情框整体下移、底边不动。左栏由此分成三块：机构分类、机构时间线、机构详情，各有一个同样式的标题。
const ENTITY_STRIP_HEIGHT = 128;
// 左栏整体外框：不画顶边，左右两边直接接到细长标题栏的底线（y=64）；左边比原详情框外移
const LEFT_FRAME_TOP = 64;
const LEFT_FRAME_LEFT = 79.61; // 与标题栏底线左端对齐，左上角才接得上
// 右边外移，离主区（左界 479.5）只留 12，不再空出原来的 28；详情正文宽度不变，滚动条随右边外移
// 左栏右边（即与主区之间的分割线）可拖动：leftColumnExtra 为相对原稿右界 467.5 的偏移（允许负值）（细长标题栏且左栏展开时生效），
// 主区、时间轴、编制区左界与详情正文每行字数随之变化；拖完按缓存整张重建。宽度记在本机浏览器里。
const LEFT_FRAME_RIGHT_BASE = 467.5;
const LEFT_COLUMN_EXTRA_MIN = -120;
const LEFT_COLUMN_EXTRA_DEFAULT = -80;
const LEFT_COLUMN_EXTRA_MAX = 600;
const LEFT_COLUMN_WIDTH_KEY = "song-left-column-extra-v2";
let leftColumnExtra = (() => {
  try {
    const stored = window.localStorage.getItem(LEFT_COLUMN_WIDTH_KEY);
    const legacy = Number(window.localStorage.getItem("song-left-column-extra"));
    const saved = stored === null ? (legacy > 0 ? legacy : LEFT_COLUMN_EXTRA_DEFAULT) : Number(stored);
    return Number.isFinite(saved)
      ? Math.max(LEFT_COLUMN_EXTRA_MIN, Math.min(LEFT_COLUMN_EXTRA_MAX, saved))
      : LEFT_COLUMN_EXTRA_DEFAULT;
  } catch {
    return LEFT_COLUMN_EXTRA_DEFAULT;
  }
})();
const leftExtra = () => (headerLayout().compact && !leftColumnFolded() ? leftColumnExtra : 0);
const leftFrameRight = () => LEFT_FRAME_RIGHT_BASE + leftExtra();
// 机构时间线折起时，“机构详情”标题紧接在时间线标题下（两标题基线相距 SECTION_HEADING_STEP），详情框随之上移。
let timelineUnusedHeight = 0;
const LEFT_SECTION_SIZES_KEY = "song-left-section-sizes-v1";
let leftSectionSizes = (() => {
  try { return normalizeSectionSizes(JSON.parse(window.localStorage.getItem(LEFT_SECTION_SIZES_KEY))); }
  catch { return normalizeSectionSizes(null); }
})();
let cancelSectionResize = null;
const sectionOffset = (key) => {
  if (!headerLayout().compact) return 0;
  const baseTimeline = 364 + (leftColumnShift() || contentShift()) + leftCompact("stats") - (categoryFolded() ? CATEGORY_FOLD : 0);
  const baseFilter = baseTimeline - leftOptionsRow();
  const filterMin = FILTER_SEARCH_BLOCK + (viewMode.value === "hierarchy" ? FILTER_SETTINGS_ROW : 0);
  if (key === "category") {
    if (categoryPanelCollapsed || settingsPanelCollapsed) return 0;
    return clampSectionBoundary(leftSectionSizes.category, -26.8, 824 - filterMin - baseFilter) ?? 0;
  }
  if (key === "filter") {
    if (settingsPanelCollapsed || timelinePanelCollapsed || timelineAbsent()) return 0;
    return clampSectionBoundary(leftSectionSizes.filter,
      baseFilter + sectionOffset("category") + filterMin - baseTimeline, 824 - baseTimeline) ?? 0;
  }
  if (timelinePanelCollapsed || timelineAbsent() || detailPanelCollapsed) return 0;
  const baseDetail = DETAIL_HEADING_BASE + leftColumnShift() + leftCompact("detail") + ENTITY_STRIP_HEIGHT + filterReleasedHeight();
  return clampSectionBoundary(leftSectionSizes.detail ?? 0,
    baseTimeline + sectionOffset("filter") + 80 - baseDetail, 904 - baseDetail) ?? 0;
};
function saveSectionSizes() {
  try { window.localStorage.setItem(LEFT_SECTION_SIZES_KEY, JSON.stringify(leftSectionSizes)); } catch { /* 会话内仍生效 */ }
}
const detailPanelShift = () => (headerLayout().compact && timelineAbsent()
  ? stripTitleY() - DETAIL_HEADING_BASE
  : headerLayout().compact && timelinePanelCollapsed
  ? stripTitleY() + SECTION_HEADING_STEP - DETAIL_HEADING_BASE
  : leftColumnShift() + leftCompact("detail") + (headerLayout().compact ? ENTITY_STRIP_HEIGHT : 0) + filterReleasedHeight() + sectionOffset("detail") - (headerLayout().compact ? timelineUnusedHeight : 0));
const detailPanelBottom = () => 1024 - detailPanelShift();
const detailPanelExtension = () => detailPanelBottom() - DETAIL_PANEL_DESIGN_BOTTOM;
const detailPanelViewportBottom = () => 872 + detailPanelExtension();
// 左栏比原稿收窄 LEFT_COLUMN_NARROW：详情框右边 475.49 → 451.49，正文每行 28 → 25 字；
// 层级/编制区与时间轴左边界同步左移，宽度让给主区域。
const LEFT_COLUMN_NARROW = 24;
const DETAIL_PANEL_RIGHT = 475.49 - LEFT_COLUMN_NARROW;
const detailPanelRight = () => DETAIL_PANEL_RIGHT + leftExtra();
// 每行字数随左栏加宽增加（正文字距约 13.4）；每次重建画板前由 applyLeftColumnWidth 更新
const DETAIL_CONTENT_LEFT_SHIFT = 12;
const DETAIL_CHARS_BASE = 25;
let DETAIL_CHARS_PER_LINE = DETAIL_CHARS_BASE;
function applyLeftColumnWidth() {
  DETAIL_CHARS_PER_LINE = DETAIL_CHARS_BASE + Math.floor(leftExtra() / 13.4);
}
const DETAIL_PANEL_BOUNDS = {
  x: 81.77,
  y: 497.57,
  width: 393.72 - LEFT_COLUMN_NARROW,
  height: 1024 - 497.57,
};
// 正文向标题收紧 12px，同时保留首行字面上沿的裁剪安全区。
const DETAIL_PANEL_CONTENT_TOP = 512.81;
const DETAIL_PANEL_FIRST_LABEL_Y = 532.92;

// 原画板4-02右侧完整制度构成区域。进入具体机构后，该机构按原稿“省级总框”
// 语法使用整块空间，不再把中书/门下示例区当成独立静态内容保留。
// 编制画板使用细长标题栏，区域上沿随 COMPACT_HEADER_LAYOUT.contentShift（-59）上移、底边不变。
// 左栏折起时左界随 mainAreaLeft 左移，右边界（1813.32）不变
const compositionContentBounds = () => {
  const x = mainAreaLeft() + 3.48;
  // 下界随时间轴控件下移而下延到 TREE_AREA_BOTTOM_COMPACT
  return { x, y: 147.58 - 59, width: sourceMainRight(props.sourcePanelOpen, props.sourcePanelWidth) - x, height: TREE_AREA_BOTTOM_COMPACT - (147.58 - 59) };
};

let entityMap = new Map();
let collectiveEntityIds = new Set();
// 治所（官员办公处所）不是下设机构，层级视图中隐藏。
let seatEntityIds = new Set();
let titleMap = new Map();
let timepointRowById = new Map();
let institutionGroupNames = { 中央机构: CENTRAL_GROUP_NAMES };

function rebuildDataIndexes(data) {
  // 索引由数据整体替换时重建，无需为数万条静态记录逐字段访问响应式代理。
  data = toRaw(data);
  entityMap = new Map((data?.entities || []).map((entity) => [entity.id, entity]));
  collectiveEntityIds = new Set(data?.collectiveEntityIds || []);
  seatEntityIds = governanceSeatEntityIds(data?.timepoints);
  titleMap = new Map();
  for (const entity of data?.entities || []) {
    if (!titleMap.has(entity.title)) titleMap.set(entity.title, entity);
  }
  timepointRowById = new Map();
  for (const rows of Object.values(data?.timepoints || {})) {
    for (const row of rows || []) {
      if (row?.id != null) timepointRowById.set(row.id, row);
    }
  }
  institutionGroupNames = data?.meta?.institutionGroupNames || {
    中央机构: CENTRAL_GROUP_NAMES,
  };
  structuralChangeIndex = buildStructuralChangeIndex(data || {});
}

rebuildDataIndexes(props.data);
lastExpandedInstitutionGroupId = institutionGroupId(
  "中央机构",
  entityInstitutionGroup(titleMap.get("尚书省"), "中央机构")
);
expandedInstitutionGroupIds = [lastExpandedInstitutionGroupId];
if (initialState.hierarchyExpansion) applyHierarchyExpansion(initialState.hierarchyExpansion);

function captureHierarchyExpansion() {
  return {
    expandedHierarchyPath: [...expandedHierarchyPath],
    collapsedHierarchyIds: [...collapsedHierarchyIds],
    expandedInstitutionGroupIds: [...expandedInstitutionGroupIds],
    expandedSubordinateGroupIds: [...expandedSubordinateGroupIds],
    lastExpandedHierarchyId,
    lastExpandedInstitutionGroupId,
    lastExpandedSubordinateGroupId,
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
  expandedHierarchyPath = [...(saved.expandedHierarchyPath || [])];
  collapsedHierarchyIds.clear();
  (saved.collapsedHierarchyIds || []).forEach((id) => collapsedHierarchyIds.add(id));
  expandedInstitutionGroupIds = [...(saved.expandedInstitutionGroupIds || [])];
  expandedSubordinateGroupIds = [...(saved.expandedSubordinateGroupIds || [])];
  lastExpandedHierarchyId = saved.lastExpandedHierarchyId ?? null;
  lastExpandedInstitutionGroupId = saved.lastExpandedInstitutionGroupId ?? null;
  lastExpandedSubordinateGroupId = saved.lastExpandedSubordinateGroupId ?? null;
  expandedDetailId.value = saved.expandedDetailId ?? null;
  inlineDetailOfficialId.value = saved.inlineDetailOfficialId ?? null;
  inlineCompositionScrollOffset = 0;
  // 平移量不持久化（拖动过于频繁）；恢复后把视口对准上次操作的节点。
  hierarchyPanX = 0;
  hierarchyPanY = 0;
  hierarchyPanFocusId = saved.expandedDetailId ?? saved.lastExpandedHierarchyId ?? selectedId.value ?? null;
  persistedHierarchyExpansion.value = captureHierarchyExpansion();
}

function yearSnapshot(year) {
  // 草稿切换必须在首次读取时失效，不能等 post watcher 再清缓存。
  // 否则清除拖动预览会读到旧上级，并让 computed 缓住错误快照。
  const data = toRaw(props.data);
  const identity = navigationDataIdentity(data);
  if (yearSnapshotDataIdentity !== identity) {
    yearSnapshotCache.clear();
    yearSnapshotDataIdentity = identity;
  }
  if (yearSnapshotCache.has(year)) {
    const cached = yearSnapshotCache.get(year);
    yearSnapshotCache.delete(year);
    yearSnapshotCache.set(year, cached);
    return cached;
  }
  // 传原始对象：数据挂在深层响应式 ref 上，经代理遍历数千时间点会慢数倍。
  const snapshot = buildYearSnapshot(data, year);
  yearSnapshotCache.set(year, snapshot);
  if (yearSnapshotCache.size > 16) {
    yearSnapshotCache.delete(yearSnapshotCache.keys().next().value);
  }
  return snapshot;
}

function singleSelectedYear() {
  return timelineSelectionActive.value && selectedRange.value[0] === selectedRange.value[1]
    ? selectedRange.value[0]
    : null;
}

function activeIntraYearMoment() {
  const moment = intraYearMoment.value;
  return moment != null && Math.floor(moment) === singleSelectedYear() ? moment : null;
}

const currentSnapshot = computed(() => {
  if (!timelineSelectionActive.value) return null;
  const moment = activeIntraYearMoment();
  return moment != null
    ? buildMomentSnapshot(toRaw(props.data), moment)
    : yearSnapshot(selectedRange.value[0]);
});
const reparentPreviewEdges = computed(() => {
  const edges = currentSnapshot.value?.hierarchyEdges || props.data.hierarchyEdges || [];
  const proposal = reparentLayoutProposal.value;
  return proposal ? edges.map(edge => Number(edge.id) === proposal.relationId
    ? { ...edge, parent: proposal.parentId } : edge) : edges;
});

function applyReparentLayout(proposal, before = null) {
  const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
  if (!svg || viewMode.value !== "hierarchy") return;
  cancelReparentLayoutMotion?.();
  const previous = before || captureReparentLayout(svg);
  if (!reparentLayoutBase) reparentLayoutBase = {
    expansion: captureHierarchyExpansion(), space: spaceAwareExpansion.value,
    visible: stepVisibleEntityIds,
  };
  reparentLayoutProposal.value = proposal;
  // 预览走正式树布局：为新增下级及其整棵子树分配槽位，空间不足则滚动。
  spaceAwareExpansion.value = true;
  const expanded = captureHierarchyExpansion();
  focusHierarchyContext(entityMap.get(proposal.parentId), true, { expandSelf: true });
  expandedHierarchyPath = [...new Set([...expanded.expandedHierarchyPath, ...expandedHierarchyPath])];
  expandedInstitutionGroupIds = [...new Set([...expanded.expandedInstitutionGroupIds, ...expandedInstitutionGroupIds])];
  expandedSubordinateGroupIds = [...new Set([...expanded.expandedSubordinateGroupIds, ...expandedSubordinateGroupIds])];
  if (stepVisibleEntityIds) stepVisibleEntityIds = new Set([...stepVisibleEntityIds, proposal.childId, proposal.parentId,
    ...hierarchySubtreeIds(proposal.childId)]);
  hierarchyPanTransitionOverride = { x: hierarchyPanX, y: hierarchyPanY };
  try { refreshTemplate(); } finally { hierarchyPanTransitionOverride = null; }
  svg.querySelectorAll(`.dynamic-tree-node[data-entity-id="${proposal.childId}"]`).forEach(node => node.classList.add("hierarchy-drop-preview"));
  emit("hierarchy-drag-state", true);
  cancelReparentLayoutMotion = animateReparentLayout(svg, previous, {
    childId: proposal.childId, reducedMotion: Boolean(reduceMotionQuery?.matches),
    movingIds: [proposal.childId, ...hierarchySubtreeIds(proposal.childId)],
    onFinish: () => emit("hierarchy-drag-state", false),
  });
}

function clearReparentLayout() {
  if (!reparentLayoutProposal.value) return;
  cancelReparentLayoutMotion?.(); cancelReparentLayoutMotion = null;
  const proposal = reparentLayoutProposal.value;
  const saved = reparentLayoutBase;
  reparentLayoutProposal.value = null; reparentLayoutBase = null;
  const savedAsDraft = currentSnapshot.value?.hierarchyEdges.some(edge => Number(edge.id) === proposal.relationId && edge.parent === proposal.parentId);
  if (saved && !savedAsDraft) {
    restoreExpansionKeepingPan(saved.expansion);
    spaceAwareExpansion.value = saved.space;
    stepVisibleEntityIds = saved.visible;
  }
  refreshTemplate();
}

function currentIntraYearStages() {
  const year = singleSelectedYear();
  if (year == null || viewMode.value !== "hierarchy") return [];
  return intraYearStagesFor(year);
}

function intraYearStagesFor(year) {
  const anchor = entityMap.get(observedEntityId());
  if (!anchor || anchor.type !== "机构") return [];
  const key = `${year}:${anchor.id}`;
  if (!intraYearStagesCache.has(key)) {
    intraYearStagesCache.set(key, intraYearStages(toRaw(props.data), year, anchor.id));
    if (intraYearStagesCache.size > 64) intraYearStagesCache.delete(intraYearStagesCache.keys().next().value);
  }
  return intraYearStagesCache.get(key);
}

function currentCanvasYear() {
  return Number.isFinite(Number(selectedRange.value[0]))
    ? Math.round(Number(selectedRange.value[0]))
    : YEAR_MIN;
}

function evolutionEntryYear() {
  return evolutionEntryContext.value?.entryYear ?? currentCanvasYear();
}

function setEvolutionEntryContext(entityId, sourceView) {
  const year = currentCanvasYear();
  evolutionEntryContext.value = {
    entryYear: year,
    entryEntityId: entityId ?? null,
    currentYear: year,
    sourceView: sourceView || viewMode.value,
  };
}
// 三司图视图开关：顶栏“演变视图”即进入三司图（见下方三司图视图一节）；?view=sansi 直接打开
const sansiOn = ref(new URLSearchParams(window.location.search).get("view") === "sansi" || initialState.sansiView === true);
let restoredSansiSelection = null;
const sansiViewStates = ref({});
if (initialState.sansiViewState && Number.isSafeInteger(Number(initialState.sansiEntityId))) {
  sansiViewStates.value[Number(initialState.sansiEntityId)] = sanitizeSansiViewState(initialState.sansiViewState);
}
let replaceSansiInitialState = false;
let replaceSansiDetailState = false;
const persistedCanvasState = computed(() => ({
  viewMode: viewMode.value,
  sansiView: sansiOn.value,
  sansiCase: sansiCaseKey.value,
  sansiEntityId: sansiCase.value.rootId,
  sansiViewState: sansiViewStates.value[sansiCase.value.rootId] || sanitizeSansiViewState(null),
  evolutionMode: evolutionMode.value,
  evolutionEntityIds: [...evolutionEntityIds.value],
  selectedEvolutionItem: selectedEvolutionItem.value
    ? { kind: selectedEvolutionItem.value.kind, id: selectedEvolutionItem.value.id }
    : null,
  evolutionLanePage: evolutionLanePage.value,
  selectedRange: [...selectedRange.value],
  timelineSelectionActive: timelineSelectionActive.value,
  selectedId: selectedId.value,
  observedId: intraYearAnchorId.value,
  intraYearMoment: intraYearMoment.value,
  observationCleared: observationCleared.value,
  compositeExpandedEntityIds: [...compositeExpandedEntityIds.value],
  compositeExpandedBands: [...compositeExpandedBands.value],
  compositionFocusId: compositionFocusId.value,
  selectedCategory: selectedCategory.value,
  spaceAwareExpansion: spaceAwareExpansion.value,
  showVirtualNodes: showVirtualNodes.value,
  hierarchyExpansion: persistedHierarchyExpansion.value,
}));

function restoreCanvasState(state) {
  if (!state || typeof state !== "object") return;
  cancelSansiSelectionTimer();
  const previousFrameKey = sansiFrameKey.value;
  const nextViewMode = viewModeLocked.value
    ? props.fixedViewMode
    : VIEW_MODES.includes(state.viewMode)
      ? state.viewMode
      : viewMode.value;
  const viewChanged = nextViewMode !== viewMode.value || Boolean(state.sansiView) !== sansiOn.value;

  restoredSansiSelection = state.sansiView === true
    ? { rootId: Number(state.sansiEntityId), selectedId: state.selectedId ?? null } : null;
  viewMode.value = nextViewMode;
  sansiOn.value = nextViewMode === "hierarchy" && state.sansiView === true;
  const restoredSansiEntity = sansiDescriptorFor(state.sansiEntityId);
  if (restoredSansiEntity) {
    sansiEntity.value = restoredSansiEntity;
    sansiCaseKey.value = restoredSansiEntity.key;
  } else if (SANSI_CASES.some((item) => item.key === state.sansiCase)) {
    sansiEntity.value = null;
    sansiCaseKey.value = state.sansiCase;
  }
  if (state.sansiViewState) {
    sansiViewStates.value[sansiCase.value.rootId] = sanitizeSansiViewState(state.sansiViewState);
  }
  evolutionMode.value = state.evolutionMode === "compare" ? "compare" : "single";
  evolutionEntityIds.value = Array.isArray(state.evolutionEntityIds)
    ? state.evolutionEntityIds.slice(0, 4)
    : [];
  selectedEvolutionItem.value = state.selectedEvolutionItem
    ? { ...state.selectedEvolutionItem, item: null }
    : null;
  evolutionLanePage.value = Number.isFinite(state.evolutionLanePage)
    ? Math.max(1, Math.floor(state.evolutionLanePage))
    : 1;

  const rawRange = Array.isArray(state.selectedRange) ? state.selectedRange : selectedRange.value;
  const rangeStart = Number.isFinite(Number(rawRange[0])) ? Number(rawRange[0]) : YEAR_MIN;
  const rangeEnd = Number.isFinite(Number(rawRange[1])) ? Number(rawRange[1]) : rangeStart;
  const normalizedRange = [
    Math.max(YEAR_MIN, Math.min(YEAR_MAX, Math.round(rangeStart))),
    Math.max(YEAR_MIN, Math.min(YEAR_MAX, Math.round(rangeEnd))),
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
  if (Array.isArray(state.compositeExpandedEntityIds)) {
    compositeExpandedEntityIds.value = new Set(state.compositeExpandedEntityIds);
  }
  if (Array.isArray(state.compositeExpandedBands)) {
    compositeExpandedBands.value = new Set(
      state.compositeExpandedBands.filter((band) => ["subordinate", "staff", "responsibility"].includes(band)),
    );
  }
  compositionFocusId.value = state.compositionFocusId ?? null;
  if (typeof state.selectedCategory === "string" && state.selectedCategory.trim()) {
    selectedCategory.value = state.selectedCategory.trim();
  }
  spaceAwareExpansion.value = state.spaceAwareExpansion === true;
  showVirtualNodes.value = state.showVirtualNodes !== false;

  // 这些是当前点击产生的临时高亮，不属于上一个画布状态。
  evolutionSearchOpen.value = false;
  hierarchyReturnNotice.value = null;
  changeTrackEntityId.value = null;
  changeTrackGroup.value = null;
  focusedTransition.value = null;
  if (state.hierarchyExpansion) {
    applyHierarchyExpansion(state.hierarchyExpansion);
  } else {
    expandedDetailId.value = null;
    inlineDetailOfficialId.value = null;
    collapsedHierarchyIds.clear();
    expandedHierarchyPath = [];
    lastExpandedHierarchyId = null;
  }

  evolutionEntryNotice.value = "";
  syncSansiRoute(sansiOn.value && nextViewMode === "hierarchy");
  if (viewChanged) renderTemplate();
  else flushTimelineRefresh(true);
  if (sansiOn.value && sansiCaseReady && previousFrameKey === sansiFrameKey.value) {
    restoredSansiSelection = null;
    postSansiSelection(true, true);
    postSansiViewState();
  }
}

defineExpose({ restoreCanvasState, proposeHierarchyReparent, focusSansiEntity });

// 由演变视图一键跳转而来时，挂载期间的状态同步只替换当前记录，不单独入栈，
// 这样右上角撤回一次即可回到跳转前的演变视图。
let replaceHistoryOnSync = Boolean(initialState.hierarchyJump);
watch(persistedCanvasState, (state) => {
  emit("state-change", state, { replace: replaceHistoryOnSync || replaceSansiInitialState || replaceSansiDetailState });
  replaceSansiInitialState = false;
  replaceSansiDetailState = false;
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
});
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
watch(selectedId, (entityId) => emit("detail-entity-change", entityId), {
  immediate: true,
});

// ── 三司图视图（?view=sansi）：沿用层级视图的整张画板与左栏（机构分类、数据筛选、时间线、详情及其折叠、拖宽），
// 主区（左栏右界到主区右界、标题栏以下到左栏框底）盖上三司直属机构沿革图（public/sansi-direct，嵌入模式）。
// 选中互通：图中点选机构 → 左栏时间线、详情随之切换；左栏搜索等选中机构 → 图中随之聚焦。
const sansiActive = computed(() => sansiOn.value && viewMode.value === "hierarchy");
watch(() => [sansiActive.value, sansiCaseKey.value, props.dataVersion, sansiModelStatus.value], () => {
  const status = sansiModelStatus.value;
  const ready = status?.entityId === sansiCase.value.rootId && status?.version === props.dataVersion;
  emit('model-context', sansiActive.value ? {
    entityId: sansiCase.value.rootId, title: sansiCase.value.title,
    version: props.dataVersion, ready, configured: ready && status.configured,
  } : null);
}, { immediate: true });
// 离开层级视图（进编制视图等）即退出三司图
watch(viewMode, (mode) => { if (mode !== "hierarchy") { sansiOn.value = false; sansiWarp = null; } });
function syncSansiRoute(active) {
  const url = new URL(window.location.href);
  url.searchParams.set("view", active ? "sansi" : viewMode.value);
  const entityId = active ? sansiCase.value.rootId : selectedId.value;
  if (entityMap.has(entityId)) url.searchParams.set("entity", String(entityId));
  else url.searchParams.delete("entity");
  url.searchParams.delete("case");
  url.searchParams.delete("org");
  window.history.replaceState(window.history.state, "", url);
}
function evolutionEntryEntity(entityId = null) {
  // 只使用明确选择；层级页面不能借用旧编制焦点或分类中的第一个机构。
  if (entityId != null) return entityMap.get(entityId) || null;
  return entityMap.get(selectedId.value)
    || (viewMode.value === "composition" ? entityMap.get(compositionFocusId.value) : null) || null;
}
function enterSansiView(entityId = null, sourceView = viewMode.value) {
  restoredSansiSelection = null;
  if (viewModeLocked.value) return;
  const focus = evolutionEntryEntity(entityId);
  if (!focus) { evolutionEntryNotice.value = "请先在层级图或搜索结果中选择一个机构，再查看沿革。"; return; }
  evolutionEntryNotice.value = "";
  // 官职沿用独立事件视图，不伪装成沿革图根机构。
  if (focus?.type === "官职") {
    enterEvolutionView({ entityId: focus.id, sourceView });
    return;
  }
  const descriptor = sansiDescriptorFor(focus?.id);
  if (!descriptor) return;
  // 正常进入先看全貌；详情仍显示入口机构。撤回走独立的状态恢复路径。
  sansiViewStates.value[descriptor.rootId] = sanitizeSansiViewState({
    ...sansiViewStates.value[descriptor.rootId], focusIds: [], focusedId: null,
  });
  selectedId.value = descriptor.rootId;
  setEvolutionEntryContext(descriptor.rootId, sourceView);
  sansiEntity.value = descriptor;
  sansiCaseKey.value = descriptor.key;
  sansiOn.value = true;
  syncSansiRoute(true);
  if (viewMode.value !== "hierarchy") viewMode.value = "hierarchy";
  else renderTemplate();
}
function leaveSansiView() {
  sansiOn.value = false;
  sansiWarp = null;
  syncSansiRoute(false);
  renderTemplate();
}
const sansiFrameRef = ref(null);
const sansiFrameStyle = ref({ display: "none" });
let sansiCaseReady = false;
const SANSI_FRAME_BOTTOM = 905;   // 紧挨底部时间线上框线（约 909）
const SANSI_ANIMATION_MS = 750;   // 三司图点选后行移动画约 0.6 秒
let sansiSelectTimer = 0;
let sansiSelectionToken = 0;
function cancelSansiSelectionTimer() {
  clearTimeout(sansiSelectTimer);
  sansiSelectTimer = 0;
  sansiSelectionToken += 1;
}
function scheduleSansiSelection(id) {
  cancelSansiSelectionTimer();
  if (id == null) return;
  const token = sansiSelectionToken;
  const rootId = sansiCase.value.rootId;
  sansiSelectTimer = setTimeout(() => {
    if (token !== sansiSelectionToken || !sansiActive.value || rootId !== sansiCase.value.rootId) return;
    sansiSelectTimer = 0;
    if (id !== selectedId.value) {
      const state = sansiViewStates.value[rootId];
      // A focus action already created its navigation entry. Updating its
      // delayed detail panel completes that entry instead of adding a second one.
      replaceSansiDetailState = Boolean(state && Array.isArray(state.focusIds) && state.focusedId === id);
      selectLinkedEntity(id);
    }
  }, SANSI_ANIMATION_MS);
}
let sansiLastSent;
let sansiLastReceived;
// 隐藏预画的沿革图已发来的就绪消息，进入沿革视图时再处理
let sansiPendingCase = null;
// A new canvas must not inherit candidates from the previously mounted graph.
watch(currentSnapshot, snapshot => { if (!sansiActive.value) emit("relation-entity-ids", [...(snapshot?.entityIds || [])]); }, { immediate: true });
let sansiPrewarmTimer = 0;
// 进入沿革视图的同一刻（随后那次重绘之前）同步接手预画好的图，免得就绪处理再整页重绘一遍
watch(sansiActive, (active) => {
  const pending = sansiPendingCase;
  if (active && !sansiCaseReady && Number(pending?.rootId) === sansiCase.value.rootId) applySansiCase(pending, { render: false });
}, { flush: "sync" });
watch(sansiActive, (active) => {
  emit("relation-entity-ids", active ? (Number(sansiPendingCase?.rootId) === sansiCase.value.rootId ? (sansiPendingCase?.relationEntityIds || []) : []) : [...(currentSnapshot.value?.entityIds || [])]);
  clearTimeout(sansiPrewarmTimer);
  if (active) return;
  // 退出后把刚看的图留作预画，再进同一机构不用重载
  sansiPrewarm.value = sansiCase.value;
  cancelSansiSelectionTimer();
  sansiCaseReady = false;
  sansiLastSent = undefined;
  sansiLastReceived = undefined;
});
watch(selectedId, (entityId) => {
  clearTimeout(sansiPrewarmTimer);
  if (sansiActive.value) return;
  sansiPrewarmTimer = setTimeout(() => {
    const descriptor = sansiActive.value ? null : sansiDescriptorFor(entityId);
    if (!descriptor || descriptor.key === sansiPrewarm.value?.key) return;
    sansiPrewarm.value = descriptor;
    nextTick(positionSansiFrame);
  }, SANSI_PREWARM_MS);
});
watch(sansiFrameKey, () => {
  if (sansiActive.value) emit("relation-entity-ids", []);
  sansiPendingCase = null;
  cancelSansiSelectionTimer();
  sansiCaseReady = false;
  sansiLastSent = undefined;
  sansiLastReceived = undefined;
  sansiWarp = null;
  sansiYearRange.value = [sansiCase.value.start, sansiCase.value.end];
  if (sansiActive.value) { syncSansiRoute(true); renderTemplate(); }
});
function positionSansiFrame() {
  const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
  const matrix = svg?.getScreenCTM();
  if (!sansiFrameCase.value || !matrix) {
    sansiFrameStyle.value = { display: "none" };
    return;
  }
  const a = new DOMPoint(mainAreaLeft(), LEFT_FRAME_TOP).matrixTransform(matrix);
  const b = new DOMPoint(TIMELINE_FRAME_RIGHT, SANSI_FRAME_BOTTOM).matrixTransform(matrix);
  // 预画时与正式显示同位同尺寸（图按此尺寸排好），只是不可见、不接收指针
  const hidden = sansiActive.value ? {} : { visibility: "hidden", pointerEvents: "none" };
  sansiFrameStyle.value = { left: `${a.x}px`, top: `${a.y}px`, width: `${b.x - a.x}px`, height: `${Math.max(0, b.y - a.y)}px`, ...hidden };
  postSansiAxis();
}
// 时间线上标出聚焦时被拉宽的时段：浅色底，读者看得出这几段的刻度是放大过的
function markSansiWarp(svg) {
  svg.querySelector(".sansi-warp-bands")?.remove();
  const warp = sansiActive.value ? sansiWarp : null;
  if (!warp) return;
  const base = (warp.fr.at(-1) - warp.fr[0]) / (warp.years.at(-1) - warp.years[0]);
  const layer = svgElement("g", { class: "sansi-warp-bands", "pointer-events": "none" });
  for (let i = 1; i < warp.years.length; i += 1) {
    const density = (warp.fr[i] - warp.fr[i - 1]) / (warp.years[i] - warp.years[i - 1]);
    if (density < base * 1.15) continue;
    const x0 = yearScale(warp.years[i - 1]), x1 = yearScale(warp.years[i]);
    layer.appendChild(svgElement("rect", { x: x0, y: SANSI_FRAME_BOTTOM + 4, width: Math.max(0.5, x1 - x0), height: 1024 - SANSI_FRAME_BOTTOM - 4,
      fill: "#918069", "fill-opacity": 0.14 }));
  }
  svg.appendChild(layer);
}
// Focus changes only the horizontal year mapping. Keep the mounted diagram,
// detail reader and controls; rebuilding the whole design here blocks the
// iframe's animation on the same main thread.
function refreshSansiWarpTimeline() {
  const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
  if (!svg) { renderTemplate(); return; }
  applyTimelineFrame();
  // The first history binding consumes the design's tick lines. Preserve one
  // runtime tick as a donor before removing the old generated timeline layers.
  const tickTemplate = svg.querySelector('.timeline-year-ticks line[y1="1018"]')?.cloneNode(true)
    || svg.querySelector('.timeline-year-ticks line')?.cloneNode(true);
  svg.querySelectorAll(".timeline-year-ticks, .timeline-major-events, .timeline-data-labels, .timeline-range-control")
    .forEach(node => node.remove());
  if (tickTemplate) {
    tickTemplate.setAttribute("y1", "1018");
    svg.appendChild(tickTemplate);
  }
  bindTimelineRange(svg);
  tickTemplate?.remove();
  markSansiWarp(svg);
}
// 沿革图横轴与底部时间线逐年对齐：发送当前案例起止年份在 iframe 内的横坐标
function postSansiAxis() {
  const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
  const matrix = svg?.getScreenCTM();
  const frame = sansiFrameRef.value;
  if (!sansiActive.value || !matrix || !frame?.contentWindow) return;
  const left = parseFloat(sansiFrameStyle.value.left) || 0;
  const at = (year) => new DOMPoint(yearScale(year), 0).matrixTransform(matrix).x - left;
  frame.contentWindow.postMessage({ type: "sansi:axis", left: at(sansiYearRange.value[0]), right: at(sansiYearRange.value[1]) }, window.location.origin);
}
// 关系编号落到本机构自己的那条记载（编制隶属等关系的一端是本机构的时间点）
function entityTimepointIds(entityId) {
  return new Set((props.data.timepoints?.[String(entityId)] || []).map((point) => Number(point.id)));
}
// 时间点属于哪个实体（草稿里新建的时间点编号是“tmp:…”字符串，按字符串比对）
function timepointOwner(timepointId) {
  return Object.entries(props.data.timepoints || {})
    .find(([, list]) => list.some((item) => String(item.id) === String(timepointId)))?.[0];
}
function timepointsOfRelations(entityId, relationIds = []) {
  const own = entityTimepointIds(entityId);
  const wanted = new Set(relationIds.map(Number));
  return (props.data.timelineRelations || []).filter((row) => wanted.has(Number(row.id)))
    .flatMap((row) => [row.subject_id ?? row.source_timepoint_id, row.object_id ?? row.target_timepoint_id])
    .map(Number).filter((id) => own.has(id));
}
function relationIdsAtTimepoint(timepointId) {
  return (props.data.timelineRelations || []).filter((row) => Number(row.subject_id ?? row.source_timepoint_id) === Number(timepointId)
    || Number(row.object_id ?? row.target_timepoint_id) === Number(timepointId)).map((row) => Number(row.id));
}
// 详情要列各方原文：职官一方与关系另一端的引文按实体补载（补载后详情自动重画）
function sansiEventEntityIds(focus) {
  const pointIds = [...(focus.ids || []), ...(focus.others || []).map((item) => item.id)].map(String);
  const relationEnds = (props.data.timelineRelations || [])
    .filter((row) => pointIds.includes(String(row.subject_id)) || pointIds.includes(String(row.object_id)))
    .flatMap((row) => [row.subject_id, row.object_id]).map(timepointOwner);
  return [...new Set([focus.entityId, ...(focus.others || []).map((item) => item.owner), ...relationEnds]
    .map(Number).filter(Number.isFinite))];
}
function requestSansiEventDetails(focus) {
  emit("details-request", { entityIds: sansiEventEntityIds(focus) });
}
function onSansiEventMessage(data) {
  const entityId = Number(data.entityId);
  if (!entityMap.has(entityId)) return;
  const own = entityTimepointIds(entityId);
  // 编制 ◆ 只带关系编号：关系在本机构一端的记载常被几条编制共用，取与图标同年的那条；
  // 都不同年时，取本机构当年的记载；当年没有记载才退回关系端点
  const yearOf = (id) => Number((props.data.timepoints?.[String(entityId)] || []).find((point) => Number(point.id) === id)?.year_start);
  const viaRelations = timepointsOfRelations(entityId, data.relationIds || []);
  const sameYear = data.year == null ? viaRelations : viaRelations.filter((id) => yearOf(id) === Number(data.year));
  // 图标自带职官一方的记载时（如编制 ■ 罢某使），本机构只取与它同一天的记载；同年别的月份是另一件事，不一并列出
  const dateOf = (point) => point?.raw_time || point?.time;
  const iconDates = new Set((data.timepointIds || []).filter((id) => !own.has(Number(id)))
    .map((id) => dateOf(props.data.timepoints?.[timepointOwner(id)]?.find((point) => String(point.id) === String(id)))).filter(Boolean));
  const sameDate = (id) => !iconDates.size
    || iconDates.has(dateOf((props.data.timepoints?.[String(entityId)] || []).find((point) => Number(point.id) === id)));
  const yearPoints = data.year == null ? [] : [...own].filter((id) => yearOf(id) === Number(data.year) && sameDate(id));
  // 当年本机构没有记载的（编制变化只记在职官一方），时间线不硬选别年的条目，详情改列职官一方那条记载
  // 图标自己记着本机构的哪条记载时就只取那条，不再按年份补别的记载
  const iconOwn = (data.timepointIds || []).some((id) => own.has(Number(id)));
  const related = iconOwn ? [] : sameYear.length ? sameYear : yearPoints;
  const ids = [...new Set([...(data.timepointIds || []).map(Number).filter((id) => own.has(id)), ...related])];
  // 职官一方的记载：图标自带的（编制 ◆ 记下职位自己的置、复置、罢），加上关系另一端与图标同年（相差一年内）的；
  // 详情把机构与职官两侧的记载一并列出
  const yearOfPoint = (item) => Number(props.data.timepoints?.[String(item.owner)]?.find((point) => String(point.id) === String(item.id))?.year_start);
  const near = (item) => data.year == null || Math.abs(yearOfPoint(item) - Number(data.year)) <= 1;
  const others = [...new Map([
    ...(data.timepointIds || []).filter((id) => !own.has(Number(id))).map((id) => ({ id, owner: Number(timepointOwner(id)) })),
    ...(props.data.timelineRelations || [])
      .filter((row) => (data.relationIds || []).map(Number).includes(Number(row.id)))
      .flatMap((row) => [row.subject_id, row.object_id]).filter((id) => !own.has(Number(id)))
      .map((id) => ({ id, owner: Number(timepointOwner(id)) })).filter(near),
  ].filter((item) => item.owner).map((item) => [String(item.id), item])).values()];
  if (!ids.length && !others.length) return;
  // 详情只列图标本身所记的那条（左栏时间线仍可定位到本机构同日的记载）；
  // 编制图标只带关系时，所记的是职官一方的那条
  const primary = (data.timepointIds?.length ? data.timepointIds : others.map((item) => item.id)).map(String);
  sansiEventFocus = { entityId, ids, others, primary, relationIds: (data.relationIds || []).map(Number) };
  requestSansiEventDetails(sansiEventFocus);
  stripSelectedRelation.value = null;
  hierarchySelectedLink.value = null;
  detailPanelScrollOffset = 0;
  sansiLastReceived = entityId;
  sansiLastSent = entityId;
  const year = Number.isFinite(Number(data.year)) && data.year != null ? Number(data.year) : null;
  // 时间轴跳到这个事件的年份（与点左栏时间线记载同一做法），左栏时间线随之定位到这几条
  stripFocus = year != null && ids.length ? { entityId, year, ids } : null;
  if (year != null) {
    cancelSansiSelectionTimer();
    commitTimelineRange([year, year], { beforeRender: () => { selectedId.value = entityId; } });
  } else if (selectedId.value === entityId) {
    const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
    if (svg) updateDetails(svg);
  } else scheduleSansiSelection(entityId);
}
function postSansiEventLink(type, timepointIds, year = null) {
  sansiFrameRef.value?.contentWindow?.postMessage({ type, timepointIds, year,
    relationIds: timepointIds.flatMap(relationIdsAtTimepoint) }, window.location.origin);
}
// 引文常是整条词条释文：只留写到这条记载年份的句子（按年号纪年“淳化三年”等匹配），
// 一句被另一句包含的（同一句带与不带出处）只留较完整的；匹配不到年份时保留全文
function relevantQuotation(text, rawTime) {
  const key = /([\u4e00-\u9fff]{2}(?:元|[〇一二三四五六七八九十]+)年)/.exec(String(rawTime || "").replace(/^[北南]宋/, ""))?.[1];
  const clauses = String(text || "").split(/(?<=[。；])/).map((item) => item.replace(/^[①-⑳\s]+/, "").trim()).filter(Boolean);
  const picked = key ? clauses.filter((item) => item.includes(key)) : [];
  const kept = picked.length ? picked : clauses;
  const bare = (item) => item.replace(/（[^）]*）|\([^)]*\)/g, "").replace(/[，。；、：“”\s]/g, "");
  // 另一句包含本句且更完整（正文更长，或正文相同而带出处），或与前面某句完全相同，本句即删
  const covers = (other, item) => bare(other).includes(bare(item))
    && (bare(other).length > bare(item).length || other.length > item.length);
  return kept.filter((item, index) => !kept.some((other, j) => j !== index && (covers(other, item) || (other === item && j < index))))
    .join("").replace(/；$/, "。");
}
// 详情：一条记载（时间、事件、类型、存废影响、原文、出处，及这一刻牵涉的关系）
function sansiEventDetailPayload() {
  const focus = sansiEventFocus;
  if (!focus || selectedId.value !== focus.entityId) return null;
  const entity = entityMap.get(focus.entityId);
  // 职官一方的记载是图标本身所记的事，排在前面；本机构同日的记载随后
  const points = [
    ...(focus.others || []).map((item) => ({ ...(props.data.timepoints?.[String(item.owner)] || []).find((point) => String(point.id) === String(item.id)), owner: item.owner }))
      .filter((point) => point.id != null),
    ...(props.data.timepoints?.[String(focus.entityId)] || []).filter((point) => focus.ids.includes(Number(point.id))),
  ].filter((point) => !focus.primary?.length || focus.primary.includes(String(point.id)));
  if (!entity || !points.length) return null;
  const effects = { activate: "启用（存续开始）", deactivate: "罢废（存续结束）", preserve: "普通记载（延续）", ignore: "拟议未行" };
  // 几条记载常引同一段原文：已列过的不再重复
  const shown = new Set();
  const fresh = (text) => (shown.has(text) ? false : (shown.add(text), true));
  const sections = points.flatMap((point) => {
    const evidence = evidenceLines(`T${point.id}`, point.quotation || "");
    const quotation = evidence.quotation.startsWith("当前记录没有") ? evidence.quotation
      : relevantQuotation(evidence.quotation, point.raw_time || point.time);
    const evidenceFresh = fresh(quotation);
    // 草稿里新建的关系与时间点编号是“tmp:…”字符串，按字符串比对
    const relations = (props.data.timelineRelations || []).filter((row) => String(row.subject_id ?? row.source_timepoint_id) === String(point.id)
      || String(row.object_id ?? row.target_timepoint_id) === String(point.id));
    const relationText = relations.map((row) => {
      // 两端机构：演变关系自带两端；其余按端点时间点所属的机构查
      const change = (props.data.changeRelations || []).find((item) => String(item.id) === String(row.id));
      const ends = (change ? [change.source, change.target] : [timepointOwner(row.subject_id), timepointOwner(row.object_id)])
        .map((id) => entityMap.get(Number(id))?.title || "未载");
      const quota = row.staff_quota != null && row.staff_quota !== "" ? `（${row.staff_quota}员）` : "";
      const kind = row.relation_subtype || change?.relation_subtype || String(change?.display_relation_type || row.relation_type).replace(/（[^）]*）/g, "");
      return `${kind}：${ends.join(" → ")}${quota}`;
    }).join("；");
    return [
      { label: point.owner ? `${entityMap.get(point.owner)?.title || ""}记载：` : "记载：", value: `${point.raw_time || point.time || "年月未载"}　${String(point.event || "未载事件").trim()}` },
      { label: "类型：", value: `${CONTRACT_EVENT_LABELS[point.event_type] || "记载"}；${effects[point.lifecycle_effect] || "普通记载（延续）"}` },
      ...(relationText ? [{ label: "牵涉关系：", value: relationText }] : []),
      ...(evidenceFresh ? [{ label: "原文：", value: quotation }, { label: "出处：", value: evidence.source }]
        : [{ label: "原文：", value: "同上（见前条原文）" }]),
    ];
  });
  return { title: `${entity.title}的记载`, year: points.map((point) => point.raw_time || point.time).filter(Boolean).join("、") || "年月未载",
    yearBelowTitle: true, sections };
}
// 改选别的机构：放下事件联动（图上高亮一并取消）
watch(selectedId, (id) => {
  if (!sansiEventFocus || sansiEventFocus.entityId === id) return;
  sansiEventFocus = null;
  sansiFrameRef.value?.contentWindow?.postMessage({ type: "sansi:event-focus", timepointIds: [], relationIds: [] }, window.location.origin);
});
function postSansiSelection(force = false, restoring = false) {
  const frame = sansiFrameRef.value?.contentWindow;
  const id = selectedId.value ?? null;
  if (!frame || !sansiCaseReady || (!force && (id === sansiLastSent || id === sansiLastReceived))) return;
  const state = sansiViewStates.value[sansiCase.value.rootId];
  if (force && !restoring && Array.isArray(state?.focusIds)) {
    // A late iframe load restores the complete focus state, including an empty
    // collection. The detail panel can still show an entity outside that state.
    postSansiViewState();
    return;
  }
  sansiLastSent = id;
  frame.postMessage({ type: "sansi:select", id, restoring, preserveFocus: false }, window.location.origin);
}
// Sidebar member navigation changes the detail target without replacing the
// iframe's focus collection. Ordinary external entity selection still replaces it.
function focusSansiEntity(id, { preserve = true } = {}) {
  if (!sansiActive.value || !sansiCaseReady || !Number.isSafeInteger(id) || id <= 0) return false;
  cancelSansiSelectionTimer();
  sansiLastSent = id;
  sansiLastReceived = id;
  if (selectedId.value !== id) selectLinkedEntity(id);
  sansiFrameRef.value?.contentWindow?.postMessage({ type: "sansi:select", id,
    preserveFocus: preserve === true, restoring: false }, window.location.origin);
  return true;
}
function postSansiViewState() {
  const state = sansiViewStates.value[sansiCase.value.rootId];
  if (!state || !sansiActive.value) return;
  sansiFrameRef.value?.contentWindow?.postMessage({
    type: "sansi:restore-view-state", rootId: sansiCase.value.rootId,
    state: sanitizeSansiViewState(state),
  }, window.location.origin);
}
// 沿革图就绪（sansi:case）：对齐时间轴范围、定位根机构。预画的隐藏图在进入沿革视图时补做。
function applySansiCase(data, { render = true } = {}) {
  const { start, end, rootId } = data;
  if (Number(rootId) !== sansiCase.value.rootId || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) return;
  emit("relation-entity-ids", Array.isArray(data.relationEntityIds) ? data.relationEntityIds : []);
  const rangeChanged = start !== sansiYearRange.value[0] || end !== sansiYearRange.value[1];
  sansiYearRange.value = [start, end];
  const firstReady = !sansiCaseReady;
  if (rangeChanged || firstReady) sansiWarp = null;
  sansiCaseReady = true;
  sansiModelStatus.value = { entityId: Number(rootId), version: props.dataVersion,
    configured: data.hasConfiguredPhases === true };
  if (firstReady) {
    if (restoredSansiSelection?.rootId === Number(rootId)) {
      // 撤回恢复的子机构选择不能被 iframe 的首次就绪消息覆盖。
      selectedId.value = restoredSansiSelection.selectedId;
      restoredSansiSelection = null;
      postSansiSelection(true, true);
    } else {
      sansiLastSent = Number(rootId);
      sansiLastReceived = Number(rootId);
      selectLinkedEntity(Number(rootId));
    }
    postSansiViewState();
  }
  if (render && sansiActive.value && (rangeChanged || firstReady)) renderTemplate();
  else postSansiAxis();
}
function onSansiMessage(event) {
  if (event.source !== sansiFrameRef.value?.contentWindow || event.origin !== window.location.origin) return;
  if (event.data?.type === "sansi:case") sansiPendingCase = event.data;
  if (!sansiActive.value) return;
  if (event.data?.type === "sansi:event" || event.data?.type === "sansi:event-hover") {
    onSansiEventMessage(event.data);
    return;
  }
  if (event.data?.type === "sansi:view-state") {
    if (!sansiActive.value || Number(event.data.rootId) !== sansiCase.value.rootId) return;
    const rootId = sansiCase.value.rootId;
    if (event.data.initial === true && sansiViewStates.value[rootId]) {
      postSansiViewState();
      return;
    }
    const next = sanitizeSansiViewState(event.data.state);
    const previous = sansiViewStates.value[rootId] || sanitizeSansiViewState(null);
    if (JSON.stringify(next) === JSON.stringify(previous)) {
      if (!sansiViewStates.value[rootId]) sansiViewStates.value[rootId] = next;
      return;
    }
    replaceSansiInitialState = event.data.initial === true;
    sansiViewStates.value[rootId] = next;
    const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
    if (svg) updateDetails(svg, { refreshTimeline: false });
    return;
  }
  if (event.data?.type === "sansi:case") {
    applySansiCase(event.data);
    return;
  }
  if (!sansiCaseReady) return;
  if (event.data?.type === "sansi:warp") {
    sansiWarp = event.data.warp || null;
    if (sansiActive.value) refreshSansiWarpTimeline();
    return;
  }
  if (event.data?.type === "sansi:external-relation") {
    const id = Number(event.data.id), source = Number(event.data.source), target = Number(event.data.target);
    const relation = props.data.timelineRelations?.find(row => Number(row.id) === id);
    if (!sansiActive.value || !relation || !entityMap.has(source) || !entityMap.has(target)) return;
    cancelSansiSelectionTimer();
    hierarchySelectedLink.value = null;
    stripSelectedRelation.value = { ...relation, id, source, target };
    emit("selection-change", { kind: "relation", id, entityId: source,
      relatedEntityIds: [target], item: { evidenceKeys: [`R${id}`] } });
    detailPanelScrollOffset = 0;
    const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
    if (svg) updateDetails(svg, { refreshTimeline: false });
    return;
  }
  if (event.data?.type !== "sansi:selected") return;
  const id = event.data.id ?? null;
  sansiLastReceived = id;
  sansiLastSent = id;
  // 左栏（及盖在下面的层级画板）重排约 0.2 秒，与三司图的点选动画同在一个线程：等动画放完再更新，免得动画卡顿
  scheduleSansiSelection(id); // null 取消旧任务，左栏仍留着最后看的机构。
}
watch(selectedId, () => {
  // 左栏搜索、年份导航等较新的选择，必须取消尚未落地的 iframe 点击。
  cancelSansiSelectionTimer();
  postSansiSelection();
});
watch(() => props.modelResult, payload => {
  if (!sansiActive.value || !sansiCaseReady || Number(payload?.entityId) !== sansiCase.value.rootId) return;
  sansiFrameRef.value?.contentWindow?.postMessage({ type: 'sansi:phase-result',
    entityId: payload.entityId, result: payload.result }, window.location.origin);
});

watch(() => props.data, (data) => {
  rebuildDataIndexes(data);
  const detailOnly = data?.detailUpdateEntityId != null && !data?.revisionPreview;
  if (detailOnly) {
    const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
    // 选着层级连线时，补载的是关系两端或统称的详情/关系来源，同样要重画关系依据
    if (svg && (Number(data.detailUpdateEntityId) === Number(selectedId.value) || (sansiActive.value && sansiViewStates.value[sansiCase.value.rootId]?.focusIds?.includes(Number(data.detailUpdateEntityId))) || hierarchySelectedLink.value || stripSelectedRelation.value
      || (sansiEventFocus && sansiEventEntityIds(sansiEventFocus).includes(Number(data.detailUpdateEntityId))))) {
      updateDetails(svg, { refreshTimeline: false });
    }
    return;
  }
  navigationStep.value = null;
  stepReveal.value = null;
  ghostDetailSelection.value = null;
  stepVisibleEntityIds = null;
  scheduleNodeChangeRestart(data);
  const affectedEntityIds = new Set(data?.revisionPreview?.affectedEntityIds || []);
  const affectedYears = data?.revisionPreview?.affectedYears || [];
  intraYearStagesCache.clear();
  if (!data?.revisionPreview) {
    yearSnapshotCache.clear();
  } else if (affectedYears.length) {
    const earliest = Math.min(...affectedYears);
    for (const year of yearSnapshotCache.keys()) {
      if (year >= earliest) yearSnapshotCache.delete(year);
    }
  }
  const currentEvolutionIds = new Set([
    ...(evolutionModelCache?.visibleEntityIds || []),
    ...evolutionEntityIds.value,
  ]);
  const evolutionAffected = !data?.revisionPreview
    || [...affectedEntityIds].some((id) => currentEvolutionIds.has(id));
  if (evolutionAffected) {
    evolutionModelCacheKey = "";
    evolutionModelCache = null;
    compositeEvolutionModelCacheKey = "";
    compositeEvolutionModelCache = null;
    evolutionLayoutCacheKey = "";
    evolutionLayoutCache = null;
  }
  if (svgMountRef.value) refreshTemplate({ rebindStatic: true, rebindControls: true });
}, { flush: "post" });

function normalizeText(element) {
  return (element.textContent || "").replace(/\s+/g, "").trim();
}

function position(element) {
  const match = /translate\(([-.\d]+)[ ,]([-.\d]+)/.exec(element.getAttribute("transform") || "");
  return match ? { x: Number(match[1]), y: Number(match[2]) } : null;
}

function findTextAt(svg, x, y, tolerance = 1) {
  return [...svg.querySelectorAll("text")].find((element) => {
    const point = position(element);
    return point && Math.abs(point.x - x) <= tolerance && Math.abs(point.y - y) <= tolerance;
  });
}

function setText(element, text) {
  if (!element) return;
  element.replaceChildren(document.createTextNode(String(text ?? "")));
}

// 详情按实际裁剪视口与字体量宽，侧栏变宽后不再沿用固定字数。
function detailLineEnd(element, text, offset, charsPerLine) {
  const fallback = Math.min(text.length, offset + charsPerLine);
  const viewport = element.closest?.(".detail-panel-scroll-viewport");
  const clip = element.ownerSVGElement?.querySelector("#detail-panel-content-clip rect");
  const matrix = element.getCTM?.();
  const viewportMatrix = viewport?.getCTM();
  if (!viewport || !clip || !matrix || !viewportMatrix) return fallback;
  const right = Number(clip.getAttribute("x")) + Number(clip.getAttribute("width")) - 8;
  const localRight = new DOMPoint(right, 0).matrixTransform(viewportMatrix).matrixTransform(matrix.inverse()).x;
  if (!(localRight > 0)) return fallback;
  const probe = svgElement("tspan", { visibility: "hidden" });
  element.appendChild(probe);
  try {
    let low = offset + 1, high = text.length, best = low;
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      probe.textContent = text.slice(offset, mid);
      const width = probe.getComputedTextLength();
      if (!(width > 0)) return fallback;
      if (width <= localRight) { best = mid; low = mid + 1; }
      else high = mid - 1;
    }
    return best;
  } finally { probe.remove(); }
}

function wrapText(element, text, charsPerLine = 28, lineHeight = 24, maxLines = 7) {
  if (!element) return 0;
  element.__nameHighlightBackground?.remove();
  const content = String(text || "暂无资料").replace(/\r\n?/g, "\n").trim();
  const lines = [];
  const closingPunctuation = /[，。；：！？、〉》）】」』]/;
  const paragraphs = content.split("\n");
  paragraphs.forEach((paragraph, paragraphIndex) => {
    if (lines.length >= maxLines) return;
    const normalized = paragraph.replace(/\s+/g, " ").trim();
    if (!normalized) {
      if (paragraphIndex < paragraphs.length - 1 && lines.length < maxLines) lines.push("");
      return;
    }
    let offset = 0;
    while (offset < normalized.length && lines.length < maxLines) {
      let end = detailLineEnd(element, normalized, offset, charsPerLine);
      while (end < normalized.length && closingPunctuation.test(normalized[end])) end += 1;
      let line = normalized.slice(offset, end);
      if (end < normalized.length && lines.length === maxLines - 1) line = `${line.slice(0, -1)}…`;
      lines.push(line);
      offset = end;
    }
    if (paragraphIndex < paragraphs.length - 1 && lines.length < maxLines) lines.push("");
  });
  if (!lines.length) lines.push("暂无资料");
  if (lines.length > maxLines) lines.length = maxLines;
  element.replaceChildren();
  for (const [index, line] of lines.entries()) {
    const tspan = document.createElementNS("http://www.w3.org/2000/svg", "tspan");
    tspan.setAttribute("x", "0");
    tspan.setAttribute("y", String(index * lineHeight));
    tspan.textContent = line;
    element.appendChild(tspan);
  }
  decorateSourceReferences(element, content, request => emit("source-reference", request));
  return lines.length;
}

function wrapEvidenceText(
  element,
  text,
  highlightTerms = [],
  charsPerLine = 28,
  lineHeight = 18,
  { className = "detail-evidence-highlight", tooltip = "该片段是当前关系的逐字原文证据" } = {},
) {
  if (!element) return 0;
  const content = String(text || "暂无资料").replace(/\r\n?/g, "\n").trim();
  const terms = evidenceHighlightTerms(highlightTerms);
  if (!terms.length) return wrapText(element, content, charsPerLine, lineHeight, Infinity);
  const closingPunctuation = /[，。；：！？、〉》）】」』]/;
  const lines = [];
  content.split("\n").forEach((paragraph, paragraphIndex, paragraphs) => {
    const normalized = paragraph.replace(/\s+/g, " ").trim();
    if (!normalized) {
      if (paragraphIndex < paragraphs.length - 1) lines.push({ text: "", mask: [] });
      return;
    }
    const paragraphMask = evidenceHighlightMask(normalized, terms);
    let offset = 0;
    while (offset < normalized.length) {
      let end = detailLineEnd(element, normalized, offset, charsPerLine);
      while (end < normalized.length && closingPunctuation.test(normalized[end])) end += 1;
      lines.push({
        text: normalized.slice(offset, end),
        mask: paragraphMask.slice(offset, end),
      });
      offset = end;
    }
    if (paragraphIndex < paragraphs.length - 1) lines.push({ text: "", mask: [] });
  });
  if (!lines.length) lines.push({ text: "暂无资料", mask: [] });
  element.replaceChildren();
  lines.forEach((line, lineIndex) => {
    const segments = [];
    Array.from(line.text).forEach((character, characterIndex) => {
      const highlighted = Boolean(line.mask[characterIndex]);
      const previous = segments.at(-1);
      if (previous?.highlighted === highlighted) previous.text += character;
      else segments.push({ text: character, highlighted });
    });
    if (!segments.length) segments.push({ text: "", highlighted: false });
    segments.forEach((segment, segmentIndex) => {
      const tspan = document.createElementNS("http://www.w3.org/2000/svg", "tspan");
      if (segmentIndex === 0) {
        tspan.setAttribute("x", "0");
        tspan.setAttribute("y", String(lineIndex * lineHeight));
      }
      tspan.textContent = segment.text;
      if (segment.highlighted) {
        tspan.classList.add(className);
        const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
        title.textContent = tooltip;
        tspan.appendChild(title);
      }
      element.appendChild(tspan);
    });
  });
  decorateSourceReferences(element, content, request => emit("source-reference", request));
  renderNameHighlightBackground(element);
  return lines.length;
}

function renderNameHighlightBackground(element) {
  element.__nameHighlightBackground?.remove();
  const spans = [...element.querySelectorAll("tspan.detail-name-highlight")];
  if (!spans.length || !element.parentNode) return;
  const background = svgElement("g", {
    class: "detail-name-highlight-background",
    transform: element.getAttribute("transform") || "",
    "pointer-events": "none", "aria-hidden": "true",
  });
  for (const span of spans) {
    const box = span.getBBox();
    if (!box.width || !span.getNumberOfChars()) continue;
    const fontSize = Number.parseFloat(getComputedStyle(span).fontSize) || 14;
    const baseline = span.getStartPositionOfChar(0).y;
    background.appendChild(svgElement("rect", {
      x: box.x - 1.5, y: baseline - fontSize * 0.85 - 1,
      width: box.width + 3, height: fontSize + 3, rx: 1.5,
    }));
  }
  element.parentNode.insertBefore(background, element);
  element.__nameHighlightBackground = background;
}

function selectLinkedEntity(entityId, { rebuild = false } = {}) {
  const target = entityMap.get(entityId);
  if (!target) return;
  detailPanelScrollOffset = 0;
  inlineCompositionScrollOffset = 0;
  expandedDetailId.value = null;
  inlineDetailOfficialId.value = null;
  selectedId.value = target.id;
  if (isEvolutionCanvasMode()) {
    selectedEvolutionItem.value = null;
    evolutionEntityIds.value = evolutionMode.value === "single"
      ? [target.id]
      : [...new Set([...evolutionEntityIds.value, target.id])].slice(0, 4);
    evolutionLanePage.value = 1;
    refreshTemplate();
    return;
  }
  if (viewMode.value !== "composition") {
    if (target.type === "机构") {
      focusHierarchyContext(target, true);
    } else {
      const affiliation = staffEdgesForView().find((edge) => edge.official === target.id);
      const org = affiliation ? entityMap.get(affiliation.org) : null;
      if (org) focusHierarchyContext(org, true);
    }
  }
  if (rebuild) renderTemplate();
  else refreshTemplate({ rebindControls: viewMode.value !== "composition" });
}

// 辞典原书页图：入口固定在详情区顶部，与时间轴视图共用同一查看器。
const scanViewerRef = ref(null);
const scanView = ref({ pages: [], title: "" });
function openDictionaryScan(entry) {
  const pages = (entry?.imagePages || []).filter((page) => Number.isFinite(Number(page)));
  if (!pages.length) return;
  scanView.value = { pages, title: entry.title || "" };
  nextTick(() => scanViewerRef.value?.open(pages[0]));
}
// 原图摆在详情栏右侧的图区，上下避开标题栏与时间轴。
function scanPlacementBox() {
  const rect = hostRef.value?.getBoundingClientRect();
  if (!rect) return null;
  const left = rect.left + rect.width * 0.25;
  return {
    left,
    right: Math.min(rect.right - 16, left + 720),
    top: rect.top + rect.height * 0.16,
    bottom: rect.top + rect.height * 0.8,
  };
}
function appendDictionaryScanAction(layer, labelY, entry) {
  const pages = entry?.imagePages || [];
  if (!layer || !pages.length) return;
  const action = svgElement("g", { class: "detail-evidence-action detail-scan-action", role: "button", tabindex: "0" });
  action.setAttribute("aria-label", `查看《${entry.title || "词条"}》原书第${pages.join("、")}页原图`);
  const right = 447 - LEFT_COLUMN_NARROW + leftExtra();
  const hit = svgElement("rect", { class: "detail-evidence-action-hit", x: right - 73, y: labelY - 21, width: 73, height: 30 });
  const surface = svgElement("line", { class: "detail-evidence-action-surface", x1: right - 60, x2: right, y1: labelY + 5, y2: labelY + 5 });
  const text = svgElement("text", { class: "cls-51 detail-evidence-action-text", x: right, y: labelY, "text-anchor": "end" });
  text.textContent = "查看原图";
  action.append(hit, surface, text);
  const activate = (event) => {
    event.preventDefault();
    event.stopPropagation();
    openDictionaryScan(entry);
  };
  action.addEventListener("click", activate);
  action.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") activate(event);
  });
  layer.appendChild(action);
}

// 本步变化的原文依据：记载取自画布数据，原文与出处按实体从详情接口取回并缓存
// （只读，不并入数据，免得每次取回都重算全部截面）。
const stepEvidenceDetails = new Map();
function loadStepEvidenceDetails(entityIds) {
  for (const entityId of entityIds) {
    if (stepEvidenceDetails.has(entityId)) continue;
    stepEvidenceDetails.set(entityId, null);
    fetch(`/api/details/entity/${entityId}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((details) => {
        if (!details) return;
        stepEvidenceDetails.set(entityId, details);
        if (stepReveal.value) refreshTemplate();
      })
      .catch(() => stepEvidenceDetails.delete(entityId));
  }
}

// 整条词条被当作引文时会很长，只留开头，完整原文见上方词条。
const STEP_QUOTE_LIMIT = 90;
function clipQuote(text) {
  return text.length > STEP_QUOTE_LIMIT ? `${text.slice(0, STEP_QUOTE_LIMIT)}……` : text;
}

function stepEvidenceText(info) {
  if (!info?.changes || !Number.isFinite(info.fromMoment) || !Number.isFinite(info.toMoment)) return "";
  const ids = stepChangeEntityIds(info.changes, observedEntityId());
  const direct = stepEvidenceItems(props.data, ids, info.fromMoment, info.toMoment);
  const carried = stepCarriedStaffItems(props.data, info.changes, observedEntityId(),
    info.fromMoment, info.toMoment, new Set(direct.map((item) => item.key)));
  const items = [...direct, ...carried];
  if (!items.length) return "";
  loadStepEvidenceDetails([...new Set(items.flatMap((item) => item.entityIds))]);
  const shownQuotes = new Set();
  const blocks = items.map((item) => {
    const details = item.entityIds.map((id) => stepEvidenceDetails.get(id)).filter(Boolean);
    const loading = details.length < item.entityIds.filter((id) => stepEvidenceDetails.has(id)).length && !details.length;
    const id = item.key.slice(1);
    const citations = details.flatMap((entry) => entry.citations?.[item.key] || []);
    const fallback = details.map((entry) => (item.kind === "timepoint"
      ? entry.timepointQuotations?.[id] : entry.relationQuotations?.[id])).find(Boolean);
    const quotes = [...new Map((citations.length ? citations : fallback ? [{ quotation: fallback, citation: "" }] : [])
      .map((citation) => [String(citation.quotation || "").trim(), citation])).values()]
      .filter((citation) => citation.quotation);
    const head = item.carried
      ? `◆ ${item.label}：${item.event}${item.time ? `（原载${item.time}）` : ""}`
      : `◆ ${item.label}${item.time ? ` · ${item.time}` : ""}${item.event ? `：${item.event}` : ""}`;
    const fresh = quotes.filter((citation) => !shownQuotes.has(String(citation.quotation).trim()));
    if (!quotes.length) return `${head}${loading || !details.length ? "（原文加载中）" : "（未录原文）"}`;
    // 原文都已在前面列出的，只在标题行后注明，不再逐句重复。
    if (!fresh.length) return `${head}（原文同上）`;
    return [head, ...fresh.map((citation) => {
      const text = String(citation.quotation).trim();
      shownQuotes.add(text);
      return `　“${clipQuote(text)}”${citation.citation ? `（${citation.citation}）` : ""}`;
    })].join("\n");
  });
  if (!carried.length) return blocks.join("\n");
  return [...blocks.slice(0, direct.length),
    "〔以下编制本步无直接记载，随所属机构的设撤、改名而增减，列其原始记载〕",
    ...blocks.slice(direct.length)].join("\n");
}

function renderLinkedTokens(element, tokens, emptyText, charsPerLine = DETAIL_CHARS_PER_LINE, lineHeight = 18) {
  if (!element) return 0;
  const normalized = tokens.length ? tokens : [{ text: emptyText }];
  element.replaceChildren();
  let line = 0;
  let lineLength = 0;
  for (const token of normalized) {
    let remaining = token.text;
    while (remaining) {
      const room = charsPerLine - lineLength;
      if (room <= 0) {
        line += 1;
        lineLength = 0;
        continue;
      }
      const chunk = remaining.slice(0, room);
      remaining = remaining.slice(chunk.length);
      const tspan = document.createElementNS("http://www.w3.org/2000/svg", "tspan");
      if (lineLength === 0) {
        tspan.setAttribute("x", "0");
        tspan.setAttribute("y", String(line * lineHeight));
      }
      tspan.textContent = chunk;
      if (token.entityId != null) {
        tspan.dataset.entityId = String(token.entityId);
        tspan.style.cursor = "pointer";
        tspan.style.fill = "#866d6d";
        tspan.style.textDecoration = "underline";
        d3.select(tspan).on("click.detail-entity-link", (event) => {
          event.preventDefault();
          event.stopPropagation();
          selectLinkedEntity(token.entityId);
        });
      }
      element.appendChild(tspan);
      lineLength += chunk.length;
    }
  }
  return line + 1;
}

function wrapVerticalText(element, text, charsPerColumn = 11, maxColumns = 6, columnGap = 9.81) {
  if (!element) return;
  const content = (text || "暂无资料").replace(/\s+/g, " ").trim();
  const columns = [];
  let offset = 0;
  while (offset < content.length && columns.length < maxColumns) {
    const end = Math.min(content.length, offset + charsPerColumn);
    let column = content.slice(offset, end);
    if (end < content.length && columns.length === maxColumns - 1) {
      column = `${column.slice(0, -1)}…`;
    }
    columns.push(column);
    offset = end;
  }
  element.replaceChildren();
  columns.forEach((column, index) => {
    const tspan = document.createElementNS("http://www.w3.org/2000/svg", "tspan");
    tspan.setAttribute("x", String(-index * columnGap));
    tspan.setAttribute("y", "0");
    tspan.textContent = column;
    element.appendChild(tspan);
  });
}

function fitVerticalBarLabel(label, fullTitle, rect) {
  if (!label || !rect) return;
  const x = Number(rect.getAttribute("x"));
  const y = Number(rect.getAttribute("y"));
  const width = Number(rect.getAttribute("width"));
  const height = Number(rect.getAttribute("height"));
  if (![x, y, width, height].every(Number.isFinite)) return;
  const glyphs = [...String(fullTitle || "")];
  label.replaceChildren();
  label.removeAttribute("transform");
  label.removeAttribute("text-anchor");
  label.removeAttribute("dominant-baseline");
  label.style.writingMode = "horizontal-tb";
  label.style.textOrientation = "mixed";
  label.setAttribute("text-anchor", "middle");
  // 官职名完整显示：六字以内单列；更长的按传统顺序分成右起若干列，列数取字号最大
  // 的方案（受书脊正文高度与宽度共同约束），不截断。
  const bodyHeight = height - 34;
  const usableWidth = width * 0.9;
  const sizeFor = (count) => {
    const longest = Math.max(...splitVerticalColumns(glyphs, count).map((column) => column.length), 1);
    return Math.min(INLINE_COMPOSITION.titleFontSize, bodyHeight / longest, usableWidth / (count * 1.08));
  };
  let columnCount = 1;
  if (glyphs.length > 6) {
    columnCount = 2;
    for (let count = 3; count <= 4; count += 1) if (sizeFor(count) > sizeFor(columnCount)) columnCount = count;
  }
  const columns = splitVerticalColumns(glyphs, columnCount).map((column) => column.join(""));
  const fontSize = sizeFor(columnCount);
  label.style.fontSize = `${fontSize}px`;
  const centerX = x + width / 2;
  const top = y + 7;
  const columnGap = Math.min(width * 0.34, fontSize * 1.08);
  columns.forEach((column, columnIndex) => {
    const columnX = centerX + ((columns.length - 1) / 2 - columnIndex) * columnGap;
    [...column].forEach((character, index) => {
      const tspan = document.createElementNS("http://www.w3.org/2000/svg", "tspan");
      tspan.setAttribute("x", String(columnX));
      tspan.setAttribute("y", String(top + fontSize * (index + 0.82)));
      tspan.textContent = character;
      label.appendChild(tspan);
    });
  });
}

function fitQuotaLabel(quota, person, edge, rect) {
  if (!quota || !rect) return;
  const x = Number(rect.getAttribute("x"));
  const y = Number(rect.getAttribute("y"));
  const width = Number(rect.getAttribute("width"));
  const height = Number(rect.getAttribute("height"));
  if (![x, y, width, height].every(Number.isFinite)) return;
  const text = edge.staff_quota ? `（${edge.staff_quota}）` : "未载";
  setText(quota, text);
  quota.removeAttribute("transform");
  quota.style.writingMode = "horizontal-tb";
  quota.setAttribute("text-anchor", "middle");
  quota.removeAttribute("dominant-baseline");
  quota.style.fontSize = `${Math.min(
    INLINE_COMPOSITION.quotaFontSize,
    24 / Math.max(2, text.length)
  )}px`;
  quota.setAttribute("x", String(x + width / 2));
  quota.setAttribute("y", String(y + height - 7));
  if (person) {
    person.style.display = edge.staff_quota ? "" : "none";
    person.removeAttribute("transform");
    person.style.writingMode = "horizontal-tb";
    person.setAttribute("text-anchor", "middle");
    person.style.fontSize = `${INLINE_COMPOSITION.personFontSize}px`;
    person.setAttribute("x", String(x + width / 2));
    person.setAttribute("y", String(y + height - 2));
  }
}

function clearTextWidthConstraint(element) {
  if (!element) return;
  element.removeAttribute("textLength");
  element.removeAttribute("lengthAdjust");
}

function detailHeaderSlots(svg) {
  const title = svg.querySelector("[data-detail-header-title]")
    || findTextAt(svg, 99.85, 505.87);
  const year = svg.querySelector("[data-detail-header-year]")
    || findTextAt(svg, 189.74, 502.91);
  if (title) title.dataset.detailHeaderTitle = "";
  if (year) year.dataset.detailHeaderYear = "";
  return { title, year };
}

// 关系详情（上级 → 下级）两端各带类型徽标：下级名称前留出一段横向空位（tspan dx），量出位置后把徽标画在空位上。
const ENDPOINT_ICON_GAP = 28;
const DETAIL_TITLE_FONT_SIZE = 18;
const DETAIL_ICON_SIZE = 20;
const DETAIL_ICON_X = 99.85;
const DETAIL_TITLE_X = DETAIL_ICON_X + DETAIL_ICON_SIZE + 8;

function entityTypeLetter(entity) {
  return entityRoleLetter(entity, {
    staffEdges: currentSnapshot.value?.staffEdges || [],
    allStaffEdges: props.data?.staffEdges || [],
    timepoints: props.data?.timepoints?.[String(entity?.id)] || [],
    year: currentSnapshot.value?.year ?? null,
    collectiveIds: collectiveEntityIds,
  });
}

function detailTypeIcon(letterText, x, centerY, color, ariaLabel) {
  const icon = svgElement("g", {
    class: "detail-entity-type-icon",
    transform: `translate(${-DETAIL_CONTENT_LEFT_SHIFT} 0)`,
    role: "img", "aria-label": ariaLabel,
  });
  icon.appendChild(svgElement("rect", {
    x, y: centerY - DETAIL_ICON_SIZE / 2, width: DETAIL_ICON_SIZE, height: DETAIL_ICON_SIZE, rx: 3, fill: color,
  }));
  const letter = svgElement("text", {
    x: x + DETAIL_ICON_SIZE / 2, y: centerY, "text-anchor": "middle",
    "dominant-baseline": "central", fill: "#fff",
    "font-size": 14, "font-family": LEFT_PANEL_FONT,
  });
  letter.textContent = letterText;
  icon.appendChild(letter);
  return icon;
}

function layoutDetailHeader(svg, titleText, yearText, options = {}) {
  const slots = detailHeaderSlots(svg);
  // 详情标题须小于栏目标题“详情”（24.45 × 0.82 ≈ 20），模板原为 22 号，反而更大
  slots.title?.style.setProperty("font-size", `${DETAIL_TITLE_FONT_SIZE}px`);
  const endpoints = Array.isArray(options.endpoints) && options.endpoints.length === 2 && options.endpoints.every(Boolean)
    ? options.endpoints : null;
  const endpointPrefix = endpoints ? `${endpoints[0].title} → ` : "";
  if (endpoints && slots.title) {
    const tail = document.createElementNS("http://www.w3.org/2000/svg", "tspan");
    tail.setAttribute("dx", String(ENDPOINT_ICON_GAP));
    tail.textContent = endpoints[1].title;
    slots.title.replaceChildren(document.createTextNode(endpointPrefix), tail);
  } else {
    setText(slots.title, titleText);
  }
  setText(slots.year, yearText);
  // 保留机构名称，仅隐藏旁边的制度截面描述。
  slots.title?.style.removeProperty("display");
  slots.year?.style.setProperty("display", "none");
  clearTextWidthConstraint(slots.title);
  clearTextWidthConstraint(slots.year);
  if (!slots.title || !slots.year) return { ...slots, contentOffsetY: 0 };

  svg.querySelectorAll(".detail-entity-type-icon").forEach((node) => node.remove());
  const entityType = (endpoints ? endpoints[0] : options.entity)?.type;
  const hasTypeIcon = entityType === "机构" || entityType === "官职";
  if (hasTypeIcon) {
    const titleBox = slots.title.getBBox();
    const centerY = 505.87 + titleBox.y + titleBox.height / 2;
    const titleColor = getComputedStyle(slots.title).fill || "#563905";
    const first = endpoints ? endpoints[0] : options.entity;
    const letter = entityTypeLetter(first) || (entityType === "机构" ? "机" : "官");
    slots.title.parentNode.insertBefore(
      detailTypeIcon(letter, DETAIL_ICON_X, centerY, titleColor, letter === "吏" ? "吏" : letter === "统" ? "统称" : entityType),
      slots.title,
    );
    if (endpoints) {
      // 第二端徽标落在占位空格上（标题位置先按有徽标排好再量）
      slots.title.setAttribute("transform", `translate(${DETAIL_TITLE_X - DETAIL_CONTENT_LEFT_SHIFT} 505.87)`);
      const before = slots.title.getSubStringLength(0, endpointPrefix.length);
      const second = endpoints[1];
      const secondLetter = entityTypeLetter(second) || (second.type === "机构" ? "机" : "官");
      slots.title.parentNode.insertBefore(
        detailTypeIcon(secondLetter, DETAIL_TITLE_X + before + (ENDPOINT_ICON_GAP - DETAIL_ICON_SIZE) / 2, centerY, titleColor,
          secondLetter === "吏" ? "吏" : secondLetter === "统" ? "统称" : second.type),
        slots.title,
      );
    }
  }
  slots.title.setAttribute("transform", `translate(${(hasTypeIcon ? DETAIL_TITLE_X : DETAIL_ICON_X) - DETAIL_CONTENT_LEFT_SHIFT} 505.87)`);
  slots.year.setAttribute("transform", "translate(189.74 502.91)");
  const layout = detailHeaderLayout({
    titleWidth: slots.title.getComputedTextLength(),
    yearWidth: slots.year.getComputedTextLength(),
    forceStacked: options.forceStacked === true,
    panelRight: detailPanelRight(),
  });
  slots.year.setAttribute("transform", `translate(${layout.yearX} ${layout.yearY})`);

  const panelGroup = svg.querySelector(".detail-panel-group");
  const topRightBorder = panelGroup?.__topRightBorder;
  if (headerLayout().compact) {
    // 细长标题栏下，详情框向上延伸，把机构分类、机构时间线、机构详情三块一并框住；
    // 机构名一行留在框内。左边外移到 LEFT_FRAME_LEFT，给各块标题留出与右侧相当的空隙。
    const frameTop = LEFT_FRAME_TOP - detailPanelShift();
    // 顶边由左栏自身闭合，不依赖标题栏底线的长度或偏移。
    if (panelGroup && !panelGroup.__frameTopLine) {
      panelGroup.__frameTopLine = svgElement("line", { class: "left-column-top-border", stroke: "#563905", "stroke-width": 1.15 });
      panelGroup.appendChild(panelGroup.__frameTopLine);
    }
    panelGroup?.__frameTopLine?.setAttribute("x1", LEFT_FRAME_LEFT);
    panelGroup?.__frameTopLine?.setAttribute("x2", leftFrameRight());
    panelGroup?.__frameTopLine?.setAttribute("y1", frameTop);
    panelGroup?.__frameTopLine?.setAttribute("y2", frameTop);
    // 左边与右侧分割线调浅；底边保持原深色（顶边是标题栏底线，也是原色）。
    // 原稿两条折线：左折线只留左边，右折线改作底边，分割线另画一条。
    panelGroup?.__topLeftBorder?.setAttribute("points", `${LEFT_FRAME_LEFT} ${frameTop} ${LEFT_FRAME_LEFT} ${detailPanelBottom()}`);
    panelGroup?.__topLeftBorder?.style.setProperty("stroke", "#563905");
    panelGroup?.__topLeftBorder?.style.setProperty("stroke-opacity", "0.3");
    topRightBorder?.setAttribute("points", `${LEFT_FRAME_LEFT} ${detailPanelBottom()} ${leftFrameRight()} ${detailPanelBottom()}`);
    topRightBorder?.style.removeProperty("stroke");
    topRightBorder?.style.removeProperty("stroke-opacity");
    if (panelGroup && !panelGroup.__dividerLine) {
      panelGroup.__dividerLine = svgElement("line", { class: "left-column-divider", stroke: "#563905", "stroke-opacity": 0.3, "stroke-width": 1.15 });
      panelGroup.appendChild(panelGroup.__dividerLine);
    }
    panelGroup?.__dividerLine?.setAttribute("x1", leftFrameRight());
    panelGroup?.__dividerLine?.setAttribute("x2", leftFrameRight());
    panelGroup?.__dividerLine?.setAttribute("y1", frameTop);
    panelGroup?.__dividerLine?.setAttribute("y2", detailPanelBottom());
  } else {
    topRightBorder?.setAttribute(
      "points",
      `229.27 ${detailPanelBottom()} ${DETAIL_PANEL_RIGHT} ${detailPanelBottom()} ${DETAIL_PANEL_RIGHT} 497.57 ${layout.borderStartX} 497.57`,
    );
  }
  return {
    ...slots,
    contentOffsetY: 0,
  };
}

function intervalOverlapsRange(start, end) {
  const [rangeStart, rangeEnd] = selectedRange.value;
  return start <= rangeEnd && end >= rangeStart;
}

function timepointActive(timepoint) {
  if (timepoint.year_start == null || timepoint.year_end == null) return true;
  return intervalOverlapsRange(timepoint.year_start, timepoint.year_end);
}

function selectedRangeLabel() {
  if (!timelineSelectionActive.value) return `宋代历史全貌（${YEAR_MIN}—${YEAR_MAX}年）`;
  const [start, end] = selectedRange.value;
  if (start === YEAR_MIN && end === YEAR_MAX) return `宋代历史全貌（${start}—${end}年）`;
  if (start === end) return `公元${start}年制度截面`;
  return `公元${start}—${end}年制度范围`;
}

function activeTimepoints(entityId) {
  if (currentSnapshot.value) {
    const timepoint = currentSnapshot.value.currentTimepointByEntity.get(entityId);
    return timepoint ? [timepoint] : [];
  }
  return (props.data.timepoints[String(entityId)] || []).filter(timepointActive);
}

function entityActive(entityId) {
  if (currentSnapshot.value) return currentSnapshot.value.entityIds.has(entityId);
  const timepoints = props.data.timepoints[String(entityId)] || [];
  return timepoints.length > 0;
}

function hierarchyEdgesForView() {
  return hierarchyEdgeIndexForView().edges;
}

function hierarchyEdgeIndexForView() {
  const sourceEdges = reparentPreviewEdges.value;
  if (
    hierarchyEdgeIndexCache.sourceEdges !== sourceEdges
    || hierarchyEdgeIndexCache.collectiveIds !== collectiveEntityIds
    || hierarchyEdgeIndexCache.seatIds !== seatEntityIds
  ) {
    hierarchyEdgeIndexCache = {
      sourceEdges,
      collectiveIds: collectiveEntityIds,
      seatIds: seatEntityIds,
      index: buildHierarchyEdgeIndex(
        hierarchyEdgesWithoutSeats(
          hierarchyEdgesWithoutCollectives(sourceEdges, collectiveEntityIds),
          seatEntityIds,
        ),
      ),
    };
  }
  return hierarchyEdgeIndexCache.index;
}

function staffEdgesForView() {
  return currentSnapshot.value?.staffEdges || props.data.staffEdges;
}

function staffFor(entityId) {
  return staffEdgesForView().filter((edge) => edge.org === entityId);
}

function childrenFor(entityId) {
  return hierarchyEdgeIndexForView().childrenFor(entityId);
}

function titleOf(entityId) {
  return entityMap.get(entityId)?.title || `#${entityId}`;
}

function compareInstitutionIds(firstId, secondId) {
  return compareInstitutionIdsBySourceOrder(entityMap, firstId, secondId);
}

const CATEGORY_NAMES = ["内廷机构", "中央机构", "路级机构", "州县机构", "军队机构"];
const DESIGN_ASSET_VERSION = encodeURIComponent(__APP_BUILD_ID__);
const versionedDesignAsset = (path) => `${path}?v=${DESIGN_ASSET_VERSION}`;
const HIERARCHY_DESIGN_URL = versionedDesignAsset("/api/design/hierarchy.svg");
const DESIGN_URL_BY_MODE = {
  hierarchy: HIERARCHY_DESIGN_URL,
  composition: versionedDesignAsset("/api/design/composition.svg"),
  evolution: HIERARCHY_DESIGN_URL,
  timetree: HIERARCHY_DESIGN_URL,
  comparison: HIERARCHY_DESIGN_URL,
};

function templateCategoryItems(svg) {
  const sharedItems = [...svg.querySelectorAll(
    ".shared-category-navigation > .shared-category-item"
  )].map((group) => ({
    category: group.dataset.category || "",
    textElement: [...group.children].find(
      (child) => child.tagName.toLowerCase() === "text"
    ),
    group,
  })).filter(({ category, textElement }) => (
    CATEGORY_NAMES.includes(category) && textElement
  ));
  if (sharedItems.length) return sharedItems;

  // 详情框标题、左栏统计里也会出现“中央机构”等同名文字，不能被当成分类按钮。
  return [...svg.children]
    .filter((group) => group.tagName.toLowerCase() === "g"
      && !group.matches(".detail-panel-group, .left-panel-summary"))
    .map((group) => {
      const textElement = [...group.children].find((child) => (
        child.tagName.toLowerCase() === "text"
        && CATEGORY_NAMES.includes(normalizeText(child))
      ));
      return textElement
        ? { category: normalizeText(textElement), textElement, group }
        : null;
    })
    .filter(Boolean);
}

function prepareSharedCategoryGroup(group, category) {
  [group, ...group.querySelectorAll("[class]")].forEach((element) => {
    element.removeAttribute("class");
  });
  group.classList.add("shared-category-item");
  group.dataset.category = category;

  const label = [...group.children].find(
    (child) => child.tagName.toLowerCase() === "text"
  );
  label?.classList.add("shared-category-label");

  const outline = [...group.children].find(
    (child) => child.tagName.toLowerCase() === "polygon"
  );
  outline?.classList.add("shared-category-outline");

  const selection = [...group.children].find((child) => (
    child.tagName.toLowerCase() === "g" && child.querySelector("polygon")
  ));
  if (selection) {
    selection.classList.add("shared-category-selection");
    selection.querySelector("polygon")?.classList.add("shared-category-selection-shape");
  }
  return group;
}

// 两张设计画板的内容区不同，但顶部品牌标题和朝代标题必须保持同一基准。
// 只同步几何位置，不复制 class：两份 SVG 的 cls 编号各自独立，不能跨画板复用。
function alignCompositionHeader(svg) {
  const hierarchyTemplate = svgCache.get(HIERARCHY_DESIGN_URL);
  if (!hierarchyTemplate) throw new Error("层级视图头部模板未加载");

  const headerTexts = new Set(["中国古代职官体系", "宋朝", "层级视图", "编制视图"]);
  const sourceTexts = [...hierarchyTemplate.querySelectorAll("text")].filter((element) => {
    const point = position(element);
    return point && point.y < 115 && headerTexts.has(normalizeText(element));
  });
  const targetTexts = [...svg.querySelectorAll("text")].filter((element) => {
    const point = position(element);
    return point && point.y < 115 && headerTexts.has(normalizeText(element));
  });

  for (const source of sourceTexts) {
    const target = targetTexts.find((element) => (
      normalizeText(element) === normalizeText(source)
    ));
    if (!target) continue;
    const transform = source.getAttribute("transform");
    if (transform) target.setAttribute("transform", transform);
  }

  // 朝代标题右侧的前后切换箭头也是头部几何的一部分。编制原稿的
  // 两枚箭头仍在旧的宋朝坐标（约 750），不能只移动文字而留下旧图标。
  // 仅复制 d 路径，保留目标 SVG 自己的 class，避免跨画板复用 cls 编号。
  const dynastyControls = (root) => [...root.querySelectorAll("path")]
    .filter((element) => {
      const path = element.getAttribute("d") || "";
      const match = /^M([-\.\d]+),([-\.\d]+)/.exec(path);
      if (!match || path.length > 180) return false;
      const x = Number(match[1]);
      const y = Number(match[2]);
      return x >= 500 && x <= 900 && y >= 70 && y <= 90;
    })
    .sort((left, right) => {
      const leftX = Number(/^M([-\.\d]+)/.exec(left.getAttribute("d") || "")?.[1]);
      const rightX = Number(/^M([-\.\d]+)/.exec(right.getAttribute("d") || "")?.[1]);
      return leftX - rightX;
    });
  const sourceControls = dynastyControls(hierarchyTemplate);
  const targetControls = dynastyControls(svg);
  if (sourceControls.length !== 2 || targetControls.length !== 2) {
    throw new Error("朝代切换符号槽位不完整");
  }
  sourceControls.forEach((source, index) => {
    targetControls[index].setAttribute("d", source.getAttribute("d"));
  });

  // 标题左侧还有一条朝代装饰横线。它与标题、切换符号属于同一组
  // 几何槽位；只移动标题和符号会让编制画板的原稿横线压到“宋朝”文字。
  const dynastyRule = (root) => [...root.querySelectorAll("line")]
    .filter((element) => {
      const x1 = Number(element.getAttribute("x1"));
      const x2 = Number(element.getAttribute("x2"));
      const y1 = Number(element.getAttribute("y1"));
      const y2 = Number(element.getAttribute("y2"));
      return [x1, x2, y1, y2].every(Number.isFinite)
        && Math.abs(y1 - y2) < 0.1
        && y1 >= 70 && y1 <= 90
        && x1 >= 500 && x1 <= 700
        && x2 > x1 && x2 - x1 < 30;
    })
    .sort((left, right) => Number(left.getAttribute("x1")) - Number(right.getAttribute("x1")));
  const sourceRule = dynastyRule(hierarchyTemplate)[0];
  const targetRule = dynastyRule(svg)[0];
  if (!sourceRule || !targetRule) throw new Error("朝代标题装饰横线缺失");
  ["x1", "x2", "y1", "y2"].forEach((attribute) => {
    targetRule.setAttribute(attribute, sourceRule.getAttribute(attribute));
  });

}

// 4-02 原稿把路级四司嵌进分类栏；完整编制画板只需沿用层级画板的
// 五大类导航。直接克隆 4-01 的五个原始 group，避免维护第二套坐标。
function alignCompositionCategoryNavigation(svg) {
  const hierarchyTemplate = svgCache.get(HIERARCHY_DESIGN_URL);
  if (!hierarchyTemplate) throw new Error("层级视图分类栏模板未加载");
  const sourceItems = templateCategoryItems(hierarchyTemplate);
  const targetItems = templateCategoryItems(svg);
  if (sourceItems.length !== CATEGORY_NAMES.length || targetItems.length !== CATEGORY_NAMES.length) {
    throw new Error("机构分类栏槽位不完整");
  }

  const sourceByCategory = new Map(sourceItems.map((item) => [item.category, item]));
  const targetGroups = [...new Set(targetItems.map((item) => item.group))];
  const insertionPoint = targetGroups[0];
  const parent = insertionPoint?.parentNode;
  if (!parent) throw new Error("机构分类栏挂载点缺失");

  const navigation = svgElement("g", { class: "shared-category-navigation" });
  for (const category of CATEGORY_NAMES) {
    const source = sourceByCategory.get(category);
    if (!source) throw new Error(`层级视图缺少${category}槽位`);
    navigation.appendChild(
      prepareSharedCategoryGroup(source.group.cloneNode(true), category)
    );
  }
  parent.insertBefore(navigation, insertionPoint);
  targetGroups.forEach((group) => group.remove());
}

// 左栏：去掉原稿简介文字，机构分类上移到简介位置，下方整块画所选机构的时间线。
const LEFT_PANEL_SHIFT = -133;
// 细长标题栏下机构分类按钮各自就地缩到 0.75（一排仍铺满左栏），标题缩到 0.82；
// 省下的高度（按钮原高 128 × 0.25 = 32）让给下方统计与详情框整体上移。
const CATEGORY_BUTTON_SCALE = 0.75;
const CATEGORY_HEADING_SCALE = 0.82;
const CATEGORY_COLLAPSE = 128 * (1 - CATEGORY_BUTTON_SCALE);
// “机构分类”可折叠（细长标题栏下）：折起时藏起五个按钮，机构时间线上移 CATEGORY_FOLD
// （按钮所占高度 106.4，另把下划线到下一标题的间距从约 23 收到约 12），省出的高度全给时间线列表，机构详情不动。
// 切换时整张画板按缓存重建。
let categoryPanelCollapsed = false;
let timelinePanelCollapsed = false;
let detailPanelCollapsed = false;
// 整个左栏可折起（细长标题栏下）：折起后左栏只剩一条窄竖条（点它展开），
// 层级树与编制区的左界从 476 移到 COLLAPSED_MAIN_LEFT，空间给右边的树；底部时间轴不动。
let leftColumnCollapsed = false;
const LEFT_TAB_WIDTH = 22;
const COLLAPSED_MAIN_LEFT = 79.61 + LEFT_TAB_WIDTH + 12;
const leftColumnFolded = () => headerLayout().compact && leftColumnCollapsed;
const mainAreaLeft = () => (leftColumnFolded() ? COLLAPSED_MAIN_LEFT : 500 - LEFT_COLUMN_NARROW + leftExtra());
// 折起的块只留标题与下划线：下划线（基线下 14.4）到下一标题字顶约 12，标题字高约 18
const SECTION_HEADING_STEP = 14.4 + 12 + 18;
// “机构详情”标题基线 = DETAIL_HEADING_BASE + detailPanelShift()（压在详情框机构名一行之上）
const DETAIL_HEADING_BASE = 459.6;
// “机构时间线”标题基线：机构分类折起时随之上移
const stripTitleY = () => 364 + (leftColumnShift() || contentShift()) + leftCompact("stats") - (categoryFolded() ? CATEGORY_FOLD : 0) + sectionOffset("filter");
const CATEGORY_FOLD = 117.4;
const categoryFolded = () => headerLayout().compact && categoryPanelCollapsed;
// 层级视图下“机构分类”之后是“设置”块：标题（在原“时间线”标题处）+ 一行四个设置控件（下划线下 10），
// 其下时间线、详情整体下移 leftOptionsRow()：展开时下移到控件底下再空约 23（与分类按钮到下一标题同距），
// 折起时只留标题，按块标题间距下移。
// “数据筛选”块（原“设置”）：标题下先是一行搜索框（高 FILTER_SEARCH_HEIGHT），层级视图再接一行四个设置控件。
// 块高：标题到下一标题字顶，编制视图只含搜索框 89.6，层级视图多一行控件 +32。
const FILTER_SEARCH_HEIGHT = 24;
const FILTER_SEARCH_BLOCK = 89.6;
const FILTER_SETTINGS_ROW = 32;
// 四个纯文字控件等宽排成一行，最窄左栏也保留原字号。
const settingsButtonWidth = () => Math.min(122 * 0.68, (371 + leftExtra() - 3 * 6) / 4);
const settingsButtonX = (index) => 88 + index * (settingsButtonWidth() + 6);
let settingsPanelCollapsed = false;
const filterSectionActive = () => headerLayout().compact && ["hierarchy", "composition"].includes(viewMode.value);
const leftOptionsRow = () => (filterSectionActive()
  ? (settingsPanelCollapsed
    ? SECTION_HEADING_STEP
    : FILTER_SEARCH_BLOCK + (viewMode.value === "hierarchy" ? FILTER_SETTINGS_ROW : 0))
  : 0);
// 筛选折起释放的高度优先给时间线：详情位置不动；时间线也折起时仍由详情接收。
const filterReleasedHeight = () => filterSectionActive() && settingsPanelCollapsed
  ? FILTER_SEARCH_BLOCK + (viewMode.value === "hierarchy" ? FILTER_SETTINGS_ROW : 0) - SECTION_HEADING_STEP
  : 0;
// 设置控件是否露出（左栏折起或设置块折起时都藏）；“调整上下级”是 App 里的网页按钮，靠事件同步位置与显隐
// 搜索结果列表展开时也暂藏（网页按钮浮在画布之上，会压住列表）
let entitySearchListOpen = false;
const leftSettingsVisible = () => !leftColumnFolded() && !settingsPanelCollapsed && !entitySearchListOpen;
// “设置”标题基线：紧接机构分类（随其折叠上移），即不计设置块时“时间线”标题所在处
const settingsHeadingY = () => stripTitleY() - sectionOffset("filter") - leftOptionsRow() + sectionOffset("category");
// 设置控件的 y：细长标题栏下在“设置”下划线下 10，否则沿用标题栏布局
const settingsControlY = () => (headerLayout().compact
  ? settingsHeadingY() + 14.4 + 10 + FILTER_SETTINGS_ROW
  : headerLayout().settingsY);
let lastSettingsLayoutKey = "";
function emitSettingsLayout() {
  const layout = {
    visible: leftSettingsVisible(),
    x: settingsButtonX(3),
    width: settingsButtonWidth(),
    y: settingsControlY(),
  };
  const key = JSON.stringify(layout);
  if (key === lastSettingsLayoutKey) return;
  lastSettingsLayoutKey = key;
  emit("left-settings-layout", layout);
}
const leftColumnShift = () => (headerLayout().compact ? contentShift() - CATEGORY_COLLAPSE + leftOptionsRow() : 0);
// 细长标题栏下左栏再压紧各块间距：标题距栏底线 16、按钮距下划线 10、统计距按钮 14、详情距统计 16；
// 五个分类按钮在左栏全宽（88–468）内等距排开。数值为相对上面整体上移后的额外位移。
const LEFT_COMPACT = { heading: -15, buttons: -16, stats: -13, detail: -34, rowStep: 18, columnLeft: 88, columnRight: 444 };
const leftCompact = (key) => (headerLayout().compact ? LEFT_COMPACT[key] : 0);
const LEFT_PANEL_FONT = "FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif";
function arrangeLeftPanel(svg) {
  if (svg.dataset.leftPanelArranged) return;
  svg.dataset.leftPanelArranged = "1";
  const shift = LEFT_PANEL_SHIFT + contentShift();
  const compact = headerLayout().compact;
  for (const element of svg.querySelectorAll("text")) {
    const text = normalizeText(element);
    if (text.startsWith("宋朝的职官体系是自秦朝以来")) element.style.display = "none";
    const point = position(element);
    if (text === "机构分类" && point && point.x < 120 && point.y > 280 && point.y < 330) {
      element.setAttribute("transform", `translate(${point.x} ${point.y + shift + leftCompact("heading")})${compact ? ` scale(${CATEGORY_HEADING_SCALE})` : ""}`);
    }
  }
  for (const line of svg.querySelectorAll("line")) {
    if (Math.abs(Number(line.getAttribute("y1")) - 319.8) < 0.5 && Number(line.getAttribute("x1")) < 100) {
      line.setAttribute("y1", 319.8 + shift + leftCompact("heading"));
      line.setAttribute("y2", 319.8 + shift + leftCompact("heading"));
    }
  }
  const pitch = (LEFT_COMPACT.columnRight + leftExtra() - LEFT_COMPACT.columnLeft) / CATEGORY_NAMES.length;
  for (const { group, category } of templateCategoryItems(svg)) {
    const outline = [...group.children].find((child) => child.tagName.toLowerCase() === "polygon");
    const box = compact ? (outline || group).getBBox() : null;
    const center = box ? box.x + box.width / 2 : 0;
    const dx = box ? LEFT_COMPACT.columnLeft + pitch * (CATEGORY_NAMES.indexOf(category) + 0.5) - center : 0;
    group.setAttribute("transform", box
      ? `translate(${dx} ${shift + LEFT_COMPACT.buttons}) translate(${center} ${box.y}) scale(${Math.min(CATEGORY_BUTTON_SCALE, (pitch - 4) / box.width)}) translate(${-center} ${-box.y})`
      : `translate(0 ${shift})`);
    group.style.display = categoryFolded() ? "none" : "";
  }
}

// “机构分类”标题后的折叠开关：▾ 展开、▸ 折起；点标题或箭头切换
function renderCategoryFoldToggle(svg) {
  svg.querySelector(".category-fold-toggle")?.remove();
  if (!headerLayout().compact || leftColumnFolded()) return;
  const heading = [...svg.querySelectorAll("text")].find((element) => {
    const point = position(element);
    return normalizeText(element) === "机构分类" && point && point.x < 120;
  });
  if (!heading) return;
  const toggle = sectionFoldToggle({
    name: "机构分类", baseline: position(heading)?.y ?? 98.41, arrowX: 176, collapsed: categoryPanelCollapsed,
    onFlip: () => { categoryPanelCollapsed = !categoryPanelCollapsed; },
  });
  toggle.classList.add("category-fold-toggle");
  svg.appendChild(toggle);
}

// 左栏展开与收起均使用侧边中间的箭头按钮，折起时不保留竖条。
function renderLeftColumnFold(svg) {
  svg.querySelector(".left-column-fold")?.remove();
  if (!["hierarchy", "composition"].includes(viewMode.value) || !headerLayout().compact) return;
  const flip = (event) => {
    event.preventDefault();
    event.stopPropagation();
    leftColumnCollapsed = !leftColumnCollapsed;
    renderTemplate();
  };
  const control = svgElement("g", { class: "left-column-fold", cursor: "pointer", role: "button", tabindex: "0",
    "aria-label": leftColumnCollapsed ? "展开左栏" : "收起左栏", "font-family": LEFT_PANEL_FONT });
  if (leftColumnCollapsed) {
    // 左栏内容（标题栏底线以下、主区左界以左）全部藏起
    for (const element of [...svg.children]) {
      if (["defs", "style"].includes(element.tagName.toLowerCase())) continue;
      let box;
      try {
        const bounds = element.getBBox();
        const matrix = svg.getCTM()?.inverse().multiply(element.getCTM());
        const a = new DOMPoint(bounds.x, bounds.y).matrixTransform(matrix);
        const b = new DOMPoint(bounds.x + bounds.width, bounds.y + bounds.height).matrixTransform(matrix);
        box = { left: Math.min(a.x, b.x), right: Math.max(a.x, b.x), top: Math.min(a.y, b.y) };
      } catch {
        continue;
      }
      // 外框竖边从标题栏底线（y=64）起，故以底线为界；标题栏本身的横线向右贯穿全页，不会落入此范围
      if (box.right < 470 && box.left >= 70 && box.top >= LEFT_FRAME_TOP - 4) element.style.display = "none";
    }
    svg.querySelector(".detail-panel-group")?.style.setProperty("display", "none");
  } else {
    appendLeftColumnResizer(svg);
  }
  const centerY = (LEFT_FRAME_TOP + 1024) / 2;
  const buttonX = leftColumnCollapsed ? LEFT_FRAME_LEFT : leftFrameRight() - 20;
  control.appendChild(svgElement("rect", {
    x: buttonX, y: centerY - 32, width: 20, height: 64, fill: "transparent",
  }));
  control.appendChild(svgElement("path", {
    d: leftColumnCollapsed ? "M6 3 L11 8 L6 13" : "M10 3 L5 8 L10 13",
    transform: `translate(${buttonX + 2} ${centerY - 8})`,
    fill: "none", stroke: "#918069", "stroke-width": 1.4,
    "pointer-events": "none",
  }));
  control.addEventListener("click", flip);
  control.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") flip(event); });
  svg.appendChild(control);
}

// 分割线拖动：分割线上一条 10 宽的透明把手，拖动时画一条参考线，松手后按新宽度重建画板
function appendLeftColumnResizer(svg) {
  svg.querySelector(".left-column-resizer")?.remove();
  const x = leftFrameRight();
  const handle = svgElement("rect", { class: "left-column-resizer", x: x - 5, y: LEFT_FRAME_TOP, width: 10,
    height: 1024 - LEFT_FRAME_TOP, fill: "transparent", cursor: "col-resize" });
  handle.appendChild(svgElement("title", {}));
  handle.firstChild.textContent = "左右拖动调整左栏宽度，双击恢复默认";
  handle.style.touchAction = "none";
  const toSvgX = (event) => new DOMPoint(event.clientX, event.clientY).matrixTransform(svg.getScreenCTM().inverse()).x;
  const clampX = (value) => Math.max(LEFT_FRAME_RIGHT_BASE + LEFT_COLUMN_EXTRA_MIN, Math.min(LEFT_FRAME_RIGHT_BASE + LEFT_COLUMN_EXTRA_MAX, value));
  handle.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const guide = svgElement("line", { x1: x, x2: x, y1: LEFT_FRAME_TOP, y2: 1024, stroke: "#563905", "stroke-width": 1, "stroke-dasharray": "4 3", "pointer-events": "none" });
    svg.appendChild(guide);
    const move = (moveEvent) => {
      const next = clampX(toSvgX(moveEvent));
      guide.setAttribute("x1", next);
      guide.setAttribute("x2", next);
    };
    const up = (upEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      guide.remove();
      leftColumnExtra = Math.round(clampX(toSvgX(upEvent)) - LEFT_FRAME_RIGHT_BASE);
      try { window.localStorage.setItem(LEFT_COLUMN_WIDTH_KEY, String(leftColumnExtra)); } catch { /* 存不了就只在本次生效 */ }
      renderTemplate();
    };
    // 拖动在窗口上跟踪，指针离开 10 宽的把手也不断
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  });
  handle.addEventListener("dblclick", (event) => {
    event.stopPropagation();
    leftColumnExtra = LEFT_COLUMN_EXTRA_DEFAULT;
    try { window.localStorage.setItem(LEFT_COLUMN_WIDTH_KEY, String(leftColumnExtra)); } catch { /* 同上 */ }
    renderTemplate();
  });
  svg.appendChild(handle);
}

// 左栏块标题的折叠开关：标题后一个小箭头（▾ 展开、▸ 折起），点标题或箭头切换，切换后整张画板按缓存重建
function sectionFoldToggle({ name, baseline, arrowX, collapsed, onFlip }) {
  const toggle = svgElement("g", { cursor: "pointer", role: "button", tabindex: "0",
    "aria-label": `${collapsed ? "展开" : "折起"}${name}` });
  toggle.appendChild(svgElement("rect", { x: 84, y: baseline - 22, width: arrowX - 84 + 16, height: 28, fill: "transparent" }));
  const arrow = svgElement("text", { x: arrowX, y: baseline - 3, fill: "#918069", "font-size": 13, "font-family": LEFT_PANEL_FONT });
  arrow.textContent = collapsed ? "▸" : "▾";
  toggle.appendChild(arrow);
  const flip = (event) => {
    event.stopPropagation();
    onFlip();
    renderTemplate();
  };
  toggle.addEventListener("click", flip);
  toggle.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") flip(event); });
  return toggle;
}

// 左栏分类按钮之下原为类型与机构分类统计条形图，现整块让给机构时间线（renderEntityTimelineStrip）。
function renderLeftPanelSummary(svg) {
  if (!["hierarchy", "composition"].includes(viewMode.value)) return;
  arrangeLeftPanel(svg);
  svg.querySelector(".left-panel-summary")?.remove();
  renderCategoryFoldToggle(svg);
  renderSettingsSection(svg);
}

// 左栏“设置”块（仅层级视图）：标题、下划线与折叠开关；折起时藏起三个画板内设置控件
// （用 visibility，不碰各控件自己按视图切换的 display）。
function renderSettingsSection(svg) {
  svg.querySelector(".left-settings-section")?.remove();
  svg.querySelector(".entity-search-results")?.remove();
  entitySearchListOpen = false;
  emitSettingsLayout();
  const active = filterSectionActive() && !leftColumnFolded();
  const headingY = settingsHeadingY();
  for (const selector of [".space-aware-expansion-control", ".hierarchy-animation-control", ".virtual-node-visibility-control"]) {
    svg.querySelector(selector)?.setAttribute("visibility",
      active && viewMode.value === "hierarchy" && !settingsPanelCollapsed ? "visible" : "hidden");
  }
  if (!active) return;
  const layer = svgElement("g", { class: "left-settings-section" });
  const heading = svgElement("text", {
    transform: `translate(86.88 ${headingY}) scale(${CATEGORY_HEADING_SCALE})`,
    fill: "#563905", "font-size": 24.45, "font-family": "FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif",
    style: "writing-mode:horizontal-tb;",
  });
  heading.textContent = "数据筛选";
  layer.appendChild(heading);
  layer.appendChild(svgElement("line", { x1: 88.53, x2: 261.28, y1: headingY + 14.4, y2: headingY + 14.4, stroke: "#351704", "stroke-width": 0.82 }));
  layer.appendChild(sectionFoldToggle({
    name: "数据筛选", baseline: headingY, arrowX: 176, collapsed: settingsPanelCollapsed,
    onFlip: () => { settingsPanelCollapsed = !settingsPanelCollapsed; },
  }));
  svg.appendChild(layer);
  if (!settingsPanelCollapsed) appendEntitySearch(svg, layer, headingY + 14.4 + 10);
}

// 数据筛选里的搜索：按名称搜机构与官职，点选（或回车）即选中该实体，与层级树、编制区、时间线、详情联动。
// 结果列表浮在下方内容之上；输入内容在重绘之间保留。
let entitySearchQuery = "";
function searchEntities(query, limit = 30) {
  const text = query.trim();
  if (!text) return [];
  const hits = [];
  for (const entity of entityMap.values()) {
    if (!["机构", "官职"].includes(entity.type) || seatEntityIds.has(entity.id)) continue;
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
    timepoints: props.data.timepoints[String(entity.id)] || [],
    minYear: YEAR_MIN, maxYear: YEAR_MAX,
    isVisible: candidate => yearSnapshot(candidate).entityIds.has(entity.id),
  });
  if (year != null) {
    selectedRange.value = [year, year];
    pendingRange.value = [year, year];
    timelineSelectionActive.value = true;
    intraYearMoment.value = null;
    focusedTransition.value = null;
  }
  if (viewMode.value === "composition") {
    const institutionId = entity.type === "机构" ? entity.id
      : staffEdgesForView().find(edge => edge.official === entity.id)?.org;
    if (institutionId != null) compositionFocusId.value = institutionId;
  }
  // 搜索统一回到首次出现，并让底部刷选与主图在同一次重绘中更新。
  selectLinkedEntity(entity.id, { rebuild: year != null });
}

function appendEntitySearch(svg, layer, top) {
  const left = 88, width = 371 + leftExtra();
  const rowHeight = 24, listMax = 240;
  const viewport = svgElement("foreignObject", { x: left, y: top, width, height: FILTER_SEARCH_HEIGHT });
  const html = (tag, style = "", text = null) => {
    const element = document.createElementNS("http://www.w3.org/1999/xhtml", tag);
    if (style) element.setAttribute("style", style);
    if (text != null) element.textContent = text;
    return element;
  };
  const box = html("div", `position:relative;width:100%;height:100%;font-family:${LEFT_PANEL_FONT};color:#563905;`);
  const input = html("input", "box-sizing:border-box;width:100%;height:"
    + `${FILTER_SEARCH_HEIGHT}px;padding:2px 28px 2px 8px;border:.8px solid #563905;border-radius:0;background:transparent;`
    + `font:inherit;font-size:12px;color:#563905;outline:none;`);
  input.setAttribute("type", "search");
  input.classList.add("entity-search-input");
  input.setAttribute("placeholder", "搜索机构或官职");
  input.setAttribute("aria-label", "搜索机构或官职");
  input.value = entitySearchQuery;
  const clearButton = html("button");
  clearButton.classList.add("entity-search-clear");
  clearButton.setAttribute("type", "button");
  clearButton.setAttribute("aria-label", "清除搜索");
  clearButton.hidden = !input.value;
  const clearIcon = svgElement("svg", { width: 10, height: 10, viewBox: "0 0 10 10", "aria-hidden": "true" });
  clearIcon.appendChild(svgElement("path", { d: "M2 2L8 8M8 2L2 8", fill: "none", stroke: "currentColor", "stroke-width": 1 }));
  clearButton.appendChild(clearIcon);
  // 结果列表独立置顶；移动包含输入框的 SVG 会令正在输入的控件失焦。
  const popup = svgElement("foreignObject", {
    class: "entity-search-results", x: left, y: top + FILTER_SEARCH_HEIGHT - 1,
    width, height: 0, visibility: "hidden",
  });
  const list = html("div", `width:100%;height:100%;overflow-y:auto;font-family:${LEFT_PANEL_FONT};color:#563905;`
    + "box-sizing:border-box;border:.8px solid #563905;");
  list.classList.add("entity-search-list");
  list.setAttribute("role", "listbox");
  list.id = "entity-search-options";
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", list.id);
  input.setAttribute("aria-expanded", "false");
  box.appendChild(input);
  box.appendChild(clearButton);
  viewport.appendChild(box);
  layer.appendChild(viewport);
  popup.appendChild(list);
  svg.appendChild(popup);
  for (const container of [box, list]) {
    for (const type of ["wheel", "pointerdown", "mousedown", "click", "dblclick"]) {
      container.addEventListener(type, (event) => event.stopPropagation());
    }
  }
  // 鼠标选择候选项时保持输入焦点，避免 blur 先于 click 关闭列表。
  list.addEventListener("mousedown", (event) => event.preventDefault());

  let results = [];
  let activeIndex = -1;
  let composing = false;
  const choose = (entity) => {
    entitySearchQuery = entity.title;
    close();
    locateSearchEntity(entity);
  };
  const close = () => {
    if (!viewport.isConnected) return;
    popup.setAttribute("visibility", "hidden");
    popup.setAttribute("height", "0");
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    entitySearchListOpen = false;
    emitSettingsLayout();
  };
  const paintActive = () => {
    for (const [index, row] of [...list.querySelectorAll('[role="option"]')].entries()) {
      const active = index === activeIndex;
      row.style.background = active ? "#a5a68d4d" : "";
      row.setAttribute("aria-selected", String(active));
    }
    if (results[activeIndex]) input.setAttribute("aria-activedescendant", `entity-search-option-${activeIndex}`);
    else input.removeAttribute("aria-activedescendant");
  };
  const paint = () => {
    list.replaceChildren();
    results.forEach((entity, index) => {
      const row = html("div", `display:flex;justify-content:space-between;gap:8px;align-items:baseline;padding:3px 8px;cursor:pointer;`
        + `font-size:12px;line-height:${rowHeight - 6}px;`);
      row.setAttribute("role", "option");
      row.id = `entity-search-option-${index}`;
      row.appendChild(html("span", "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;", entity.title));
      const tag = entity.type === "机构" ? `机构 · ${entityCategory(entity)}` : "官职";
      row.appendChild(html("span", "flex:none;font-size:11px;color:#918069;", tag));
      row.addEventListener("mouseenter", () => { activeIndex = index; paintActive(); });
      row.addEventListener("click", (event) => { event.stopPropagation(); choose(entity); });
      list.appendChild(row);
    });
    paintActive();
    if (!results.length && input.value.trim()) list.appendChild(html("div", "padding:4px 8px;font-size:12px;color:#756156;", "没有匹配的机构或官职"));
    const open = Boolean(input.value.trim()) && document.activeElement === input;
    popup.setAttribute("visibility", open ? "visible" : "hidden");
    input.setAttribute("aria-expanded", String(open));
    if (entitySearchListOpen !== open) {
      entitySearchListOpen = open;
      emitSettingsLayout();
    }
    const listHeight = open ? Math.min(listMax, Math.max(1, results.length) * rowHeight + 2) : 0;
    popup.setAttribute("height", String(listHeight));
    // 只移动结果列表，输入框始终保持原 DOM 位置与焦点。
    if (open) svg.appendChild(popup);
  };
  const update = () => {
    entitySearchQuery = input.value;
    clearButton.hidden = !input.value;
    if (composing) return;
    results = searchEntities(input.value);
    activeIndex = results.length ? 0 : -1;
    paint();
  };
  input.addEventListener("input", update);
  clearButton.addEventListener("mousedown", (event) => event.preventDefault());
  clearButton.addEventListener("click", () => {
    input.value = "";
    input.focus();
    update();
  });
  input.addEventListener("focus", update);
  input.addEventListener("compositionstart", () => { composing = true; });
  input.addEventListener("compositionend", () => { composing = false; update(); });
  input.addEventListener("blur", () => setTimeout(() => {
    if (document.activeElement !== input) close();
  }, 150));
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (composing || event.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!results.length) return;
      activeIndex = (activeIndex + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
      paintActive();
      list.children[activeIndex]?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (results[activeIndex]) choose(results[activeIndex]);
    } else if (event.key === "Escape") {
      input.value = "";
      update();
      input.blur();
    }
  });
}

// 时间线上点中的记载只在“同一实体、当前正是该年”时生效；换实体或换年份后自然失效。
function stripFocusFor(entity) {
  if (!entity || stripFocus?.entityId !== entity.id) return null;
  const [start, end] = selectedRange.value;
  return timelineSelectionActive.value && start === stripFocus.year && end === stripFocus.year ? stripFocus : null;
}

// 左栏“机构时间线”：仿 TimeScape 的“选中人物信息”——名称标签、简介，下面是一条竖线串起的逐条记载
// （年份与原文纪年、类型标签、事件文字），可上下滚动。颜色沿用左栏墨色 #563905、辅色 #918069 与浅底 #e6dcd4。
// 点一条记载即跳到该年，详情框随之换成该年截面并在最前列出所点记载；详情所在年份的记载以浅底标出。
let stripScroll = null; // { entityId, top, focusKey }：重绘时保留列表滚动位置，所点或当年记载变化时滚到它

// 统称传到实例的派生设撤记载，数据整体替换时重建。
let stripInheritedCache = { data: null, map: new Map() };
function stripInheritedLifecycle() {
  const data = toRaw(props.data);
  if (stripInheritedCache.data !== data) stripInheritedCache = { data, map: collectiveLifecycleTimepoints(data) };
  return stripInheritedCache.map;
}

// 时间线下的“牵涉机构”：changeRelations 按记载（时间点）归档，记下对方机构、方向与关系名。
// 数据整体替换时重建。
let stripRelationCache = { data: null, index: new Map() };
function stripRelationIndex() {
  const data = toRaw(props.data);
  if (stripRelationCache.data === data) return stripRelationCache.index;
  const index = new Map();
  const push = (timepointId, entry) => {
    if (timepointId == null) return;
    if (!index.has(timepointId)) index.set(timepointId, []);
    const list = index.get(timepointId);
    if (!list.some((item) => item.otherId === entry.otherId && item.outgoing === entry.outgoing)) list.push(entry);
  };
  for (const relation of data?.changeRelations || []) {
    const label = String(relation.display_relation_type || relation.relation_type || "关联").replace(/（[^）]*）|\([^)]*\)/g, "");
    push(relation.source_timepoint_id, { otherId: relation.target, outgoing: true, label, relation });
    push(relation.target_timepoint_id, { otherId: relation.source, outgoing: false, label, relation });
  }
  stripRelationCache = { data, index };
  return index;
}

function timelineSpareHeight(available, contentHeight) {
  return Math.max(0, available - contentHeight);
}

function renderLeftSectionResizers(svg) {
  svg.querySelector(".left-section-resizers")?.remove();
  if (!headerLayout().compact || leftColumnFolded() || !["hierarchy", "composition"].includes(viewMode.value)) return;
  const categoryHeading = [...svg.querySelectorAll("text")].find(node => normalizeText(node) === "机构分类");
  const categoryY = position(categoryHeading)?.y ?? 98;
  const filterY = settingsHeadingY(), timelineY = stripTitleY();
  const detailY = DETAIL_HEADING_BASE + detailPanelShift();
  const filterMin = FILTER_SEARCH_BLOCK + (viewMode.value === "hierarchy" ? FILTER_SETTINGS_ROW : 0);
  const specs = [
    { key: "category", name: "机构分类与数据筛选", y: filterY, min: categoryY + 135, max: 824 - filterMin,
      enabled: !categoryPanelCollapsed && !settingsPanelCollapsed },
    { key: "filter", name: "数据筛选与时间线", y: timelineY, min: filterY + filterMin, max: 824,
      enabled: !settingsPanelCollapsed && !timelinePanelCollapsed && !timelineAbsent() },
    { key: "detail", name: "时间线与详情", y: detailY, min: timelineY + 80, max: 904,
      enabled: !timelinePanelCollapsed && !timelineAbsent() && !detailPanelCollapsed },
  ];
  const layer = svgElement("g", { class: "left-section-resizers" });
  svg.appendChild(layer);
  for (const spec of specs) {
    if (!spec.enabled || spec.max < spec.min) continue;
    const y = spec.y - 29;
    const group = svgElement("g", { role: "separator", tabindex: "0", cursor: "row-resize",
      "aria-label": `调整${spec.name}高度`, "aria-orientation": "horizontal",
      "aria-valuemin": spec.min, "aria-valuemax": spec.max, "aria-valuenow": spec.y });
    const line = svgElement("line", { x1: 88, x2: leftFrameRight() - 12, y1: y, y2: y,
      stroke: "#918069", "stroke-opacity": 0.2, "stroke-width": 1 });
    group.append(line, svgElement("rect", { x: 84, y: y - 5, width: leftFrameRight() - 92,
      height: 10, fill: "transparent", style: "touch-action:none" }));
    group.addEventListener("mouseenter", () => line.setAttribute("stroke-opacity", "0.75"));
    group.addEventListener("mouseleave", () => line.setAttribute("stroke-opacity", "0.2"));
    const apply = (nextY) => {
      const bounded = clampSectionBoundary(nextY, spec.min, spec.max);
      if (bounded == null) return;
      // 第一次接管第三边界从实际显示位置开始，避免短列表让出的高度突然弹回。
      const base = sectionOffset(spec.key) - (spec.key === "detail" ? timelineUnusedHeight : 0);
      leftSectionSizes[spec.key] = base + bounded - spec.y;
      saveSectionSizes();
      renderTemplate();
    };
    group.addEventListener("dblclick", event => {
      event.preventDefault(); event.stopPropagation();
      leftSectionSizes[spec.key] = spec.key === "detail" ? null : 0;
      saveSectionSizes(); renderTemplate();
    });
    group.addEventListener("keydown", event => {
      if (["ArrowUp", "ArrowDown"].includes(event.key)) {
        event.preventDefault(); event.stopPropagation();
        apply(spec.y + (event.key === "ArrowUp" ? -1 : 1) * (event.shiftKey ? 20 : 5));
      }
    });
    group.addEventListener("pointerdown", event => {
      if (event.button !== 0) return;
      event.preventDefault(); event.stopPropagation();
      cancelSectionResize?.();
      const matrix = svg.getScreenCTM();
      if (!matrix) return;
      const inverse = matrix.inverse();
      const start = new DOMPoint(event.clientX, event.clientY).matrixTransform(inverse).y;
      let next = spec.y;
      const guide = line.cloneNode(true);
      guide.setAttribute("stroke-opacity", "0.9"); guide.setAttribute("stroke-dasharray", "4 3");
      layer.appendChild(guide);
      const previousCursor = document.body.style.cursor;
      const previousSelect = document.body.style.userSelect;
      document.body.style.cursor = "row-resize"; document.body.style.userSelect = "none";
      const move = pointer => {
        if (pointer.pointerId !== event.pointerId) return;
        const point = new DOMPoint(pointer.clientX, pointer.clientY).matrixTransform(inverse);
        next = clampSectionBoundary(spec.y + point.y - start, spec.min, spec.max) ?? spec.y;
        guide.setAttribute("y1", next - 29); guide.setAttribute("y2", next - 29);
      };
      const cleanup = () => {
        window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel); window.removeEventListener("blur", cleanup);
        document.body.style.cursor = previousCursor; document.body.style.userSelect = previousSelect;
        guide.remove(); cancelSectionResize = null;
      };
      const up = pointer => {
        if (pointer.pointerId !== event.pointerId) return;
        move(pointer); cleanup();
        if (Math.abs(next - spec.y) > 0.5) apply(next);
      };
      const cancel = pointer => { if (pointer.pointerId === event.pointerId) cleanup(); };
      cancelSectionResize = cleanup;
      window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel); window.addEventListener("blur", cleanup);
    });
    layer.appendChild(group);
  }
}

function renderEntityTimelineStrip(svg) {
  timelineUnusedHeight = 0;
  svg.querySelector(".entity-timeline-strip")?.remove();
  if (!["hierarchy", "composition"].includes(viewMode.value) || !headerLayout().compact || leftColumnFolded()) return;
  const left = 88, right = 444 + leftExtra();
  // 块标题与“机构分类”同一套样式（字号 24.45、墨色，同样缩到 0.82；下划线 0.82 宽深褐线）：
  // 下划线在基线下 14.4，内容从下划线下约 8 开始。
  // 不借用原稿的 cls-41 / cls-5 类名——各画板的类名含义不同（编制画板里 cls-41 是竖排字），一律写明属性。
  const titleY = stripTitleY(), listTop = titleY + 22;
  // “机构详情”标题压在详情框标题（机构名）上方，详情框随 ENTITY_STRIP_HEIGHT 下移
  // Collapsed details dock at the frame bottom, giving their height to the timeline.
  const detailTitleY = detailPanelCollapsed
    ? detailPanelBottom() + detailPanelShift() - 28
    : DETAIL_HEADING_BASE + detailPanelShift();
  // 列表底到“详情”标题字顶（基线上约 18）只留约 8，与标题下划线到内容的间距相当
  const listBottom = detailTitleY - 26;
  const layer = svgElement("g", { class: "entity-timeline-strip", "font-family": LEFT_PANEL_FONT });
  const sectionHeading = (text, baseline) => {
    const heading = svgElement("text", {
      transform: `translate(86.88 ${baseline}) scale(${CATEGORY_HEADING_SCALE})`,
      fill: "#563905", "font-size": 24.45, "font-family": "FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif",
      style: "writing-mode:horizontal-tb;",
    });
    heading.textContent = text;
    layer.appendChild(heading);
    layer.appendChild(svgElement("line", { x1: 88.53, x2: 261.28, y1: baseline + 14.4, y2: baseline + 14.4, stroke: "#351704", "stroke-width": 0.82 }));
  };
  const absent = timelineAbsent();
  if (!absent) sectionHeading("时间线", titleY);
  sectionHeading("详情", detailTitleY);
  const detailHeadingNodes = [...layer.children].slice(-2);
  svg.appendChild(layer);
  if (!absent) {
    layer.appendChild(sectionFoldToggle({
      name: "时间线", baseline: titleY, arrowX: 156, collapsed: timelinePanelCollapsed,
      onFlip: () => { timelinePanelCollapsed = !timelinePanelCollapsed; },
    }));
  }
  layer.appendChild(sectionFoldToggle({
    name: "详情", baseline: detailTitleY, arrowX: 136, collapsed: detailPanelCollapsed,
    onFlip: () => { detailPanelCollapsed = !detailPanelCollapsed; },
  }));
  detailHeadingNodes.push(layer.lastElementChild);
  const detailGroup = svg.querySelector(".detail-panel-group");
  detailGroup?.setAttribute("transform", `translate(0 ${detailPanelShift()})`);
  detailGroup?.classList.toggle("is-section-collapsed", detailPanelCollapsed);
  if (timelinePanelCollapsed || absent) return;
  const html = (tag, style = "", text = null) => {
    const element = document.createElementNS("http://www.w3.org/1999/xhtml", tag);
    if (style) element.setAttribute("style", style);
    if (text != null) element.textContent = text;
    return element;
  };
  const viewport = svgElement("foreignObject", { x: left - 2, y: listTop, width: right - left + 4, height: listBottom - listTop });
  const scroll = html("div", `height:100%;overflow-y:auto;overflow-x:hidden;box-sizing:border-box;padding:2px 4px 2px 2px;font-family:${LEFT_PANEL_FONT};color:#563905;`);
  viewport.appendChild(scroll);
  layer.appendChild(viewport);
  // 在同次绘制中量取自然内容高度，短列表把空白交给详情，长列表保持原有高度和滚动。
  const fitTimelineContent = () => {
    if (detailPanelCollapsed || leftSectionSizes.detail !== null) return;
    scroll.style.height = "auto";
    const contentHeight = Math.ceil(scroll.scrollHeight);
    scroll.style.height = "100%";
    const available = listBottom - listTop;
    // 先给时间线可用空间，实际内容用不完时再让给详情。
    timelineUnusedHeight = timelineSpareHeight(available, contentHeight);
    viewport.setAttribute("height", String(Math.max(0, available - timelineUnusedHeight)));
    for (const node of detailHeadingNodes) {
      const original = node.getAttribute("transform") || "";
      node.setAttribute("transform", `translate(0 ${-timelineUnusedHeight}) ${original}`);
    }
    detailGroup?.setAttribute("transform", `translate(0 ${detailPanelShift()})`);
  };
  // 列表自己滚动，不带动画布的缩放与平移
  for (const type of ["wheel", "pointerdown", "mousedown", "dblclick"]) scroll.addEventListener(type, (event) => event.stopPropagation());
  const entity = selectedEntity();
  if (!entity) {
    scroll.appendChild(html("div", "font-size:12px;color:#756156;padding-top:6px;", "点选一个机构，这里列出它的逐条记载"));
    fitTimelineContent();
    return;
  }
  // 记载：有纪年的按年份排，无纪年的列在最后
  const yearOf = (item) => (item.year_start == null || item.year_start === "" || !Number.isFinite(Number(item.year_start)) ? null : Number(item.year_start));
  // 统称的整体设撤传到本实例的派生记载（见 shared/collective_lifecycle.js）一并列出
  const ownPoints = props.data.timepoints[String(entity.id)] || [];
  const chainPositions = timelineChainPositions(ownPoints);
  const events = [...ownPoints, ...(stripInheritedLifecycle().get(entity.id) || [])]
    .map((item) => ({ id: item.id, year: yearOf(item), kind: item.event_type, item }))
    .sort((a, b) => compareTimelineEvents(a, b, chainPositions));
  const focused = stripFocusFor(entity);
  const [rangeStart, rangeEnd] = selectedRange.value;
  const yearActive = timelineSelectionActive.value && !(rangeStart === YEAR_MIN && rangeEnd === YEAR_MAX);
  const jumpTo = (year, ids = null) => {
    stripSelectedRelation.value = null;
    stripFocus = ids ? { entityId: entity.id, year, ids } : null;
    detailPanelScrollOffset = 0;
    // 换年时截面规则可能把选择移到继承机构（如三司罢后转到户部）；从时间线跳转时仍看这个机构。
    commitTimelineRange([year, year], { beforeRender: () => { selectedId.value = entity.id; } });
  };

  // 时间线只依赖首屏已有的记载；辞典正文在详情展示，异步补全不改变列表高度。
  if (!events.length) {
    scroll.appendChild(html("div", "font-size:12px;color:#756156;", "没有记载"));
    fitTimelineContent();
    return;
  }
  // 照 TimeScape“选中人物信息”的结构：一条细竖线穿过各条记载的圆点；每条记载先一行“年份 + 原文纪年”，
  // 再一行“类型标签 + 事件”，其下缩进列出这条记载牵涉的其他机构（分合、演变等，可点选跳过去）。
  // 颜色沿用左栏：墨色 #563905、辅色 #918069、浅底 #e6dcd4。
  const relationsByTimepoint = stripRelationIndex();
  const LINE_X = 6, ROW_INDENT = 20, DOT = 9, DOT_CENTER_Y = 11;
  const list = html("div", `position:relative;padding-left:${ROW_INDENT}px;`);
  scroll.appendChild(list);
  let focusRow = null;
  const eventFocused = sansiActive.value && sansiEventFocus?.entityId === entity.id ? sansiEventFocus : null;
  events.forEach((event, index) => {
    const isFocused = Boolean(focused && focused.ids.includes(event.id)) || Boolean(eventFocused?.ids.includes(Number(event.id)));
    const inYear = yearActive && event.year != null && Math.round(event.year) >= rangeStart && Math.round(event.year) <= rangeEnd;
    const dated = event.year != null;
    const first = index === 0, last = index === events.length - 1;
    const row = html("div", `position:relative;padding:3px 6px 6px;border-radius:0;${dated ? "cursor:pointer;" : ""}`
      + (isFocused ? "background:#91806914;box-shadow:inset 1px 0 #91806980;" : inYear ? "background:#9180690a;" : ""));
    // 竖线分段画在每条记载里：首条从圆点开始，末条到圆点为止，连起来就是一条穿过各圆点的线
    if (!(first && last)) {
      row.appendChild(html("span", `position:absolute;left:${LINE_X - ROW_INDENT - 0.75}px;width:1.5px;background:#918069;opacity:.55;`
        + (first ? `top:${DOT_CENTER_Y}px;bottom:0;` : last ? `top:0;height:${DOT_CENTER_Y}px;` : "top:0;bottom:0;")));
    }
    row.appendChild(html("span", `position:absolute;left:${LINE_X - ROW_INDENT - DOT / 2}px;top:${DOT_CENTER_Y - DOT / 2}px;`
      + `width:${DOT}px;height:${DOT}px;border-radius:50%;box-sizing:border-box;`
      + (isFocused || inYear ? "background:#563905;" : "background:#918069;")));
    // 年份与原文纪年：同一行、同一颜色，年份略重
    const raw = String(event.item.raw_time || "").trim();
    const yearText = dated ? `${Math.round(event.year)}年` : "未详年份";
    const date = html("div", "font-size:13px;line-height:16px;color:#918069;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;");
    date.appendChild(html("span", "font-weight:700;", yearText));
    if (raw && raw !== yearText) date.appendChild(html("span", "margin-left:8px;", raw));
    row.appendChild(date);
    // 类型标签 + 事件
    const body = html("div", "margin-top:3px;font-size:12.5px;line-height:1.6;color:#563905;");
    const label = CONTRACT_EVENT_LABELS[event.kind] || "记载";
    body.appendChild(html("span", "display:inline-block;background:#563905;color:#fff;font-size:11px;line-height:17px;padding:0 4px;border-radius:2px;margin-right:6px;vertical-align:1px;", label));
    body.appendChild(document.createTextNode(String(event.item.event || "未载事件").trim()));
    row.appendChild(body);
    // 派生记载：注明来自哪个统称（点选可看该统称）
    const inherited = event.item.inheritedFrom ? entityMap.get(event.item.inheritedFrom.collectiveId) : null;
    if (inherited) {
      const sub = html("div", "display:flex;align-items:baseline;gap:6px;margin:3px 0 0 14px;font-size:11.5px;line-height:1.5;color:#756156;");
      sub.appendChild(html("span", "flex:none;background:#e6dcd4;color:#563905;font-size:10.5px;line-height:16px;padding:0 4px;border-radius:2px;", "随统称"));
      const name = html("span", "color:#563905;cursor:pointer;border-bottom:1px dotted #91806999;", inherited.title);
      name.addEventListener("click", (pointer) => {
        pointer.stopPropagation();
        selectLinkedEntity(inherited.id);
      });
      sub.appendChild(name);
      row.appendChild(sub);
    }
    // 牵涉的其他机构：缩进小行，浅底标签写关系，后接对方名称（点选即选中该机构）
    for (const relation of relationsByTimepoint.get(event.id) || []) {
      const other = entityMap.get(relation.otherId);
      if (!other) continue;
      const sub = html("div", "display:flex;align-items:baseline;gap:6px;margin:3px 0 0 14px;font-size:11.5px;line-height:1.5;color:#756156;");
      sub.appendChild(html("span", "flex:none;background:#e6dcd4;color:#563905;font-size:10.5px;line-height:16px;padding:0 4px;border-radius:2px;", relation.label));
      const selectedRelation = stripSelectedRelation.value?.id === relation.relation?.id;
      if (selectedRelation) sub.style.background = "#e6dcd4b3";
      const name = html("span", `color:#563905;cursor:pointer;border-bottom:1px dotted #91806999;${selectedRelation ? "font-weight:600;" : ""}`, `${relation.outgoing ? "→ " : "← "}${other.title}`);
      name.title = "查看这条关系：层级展开到两端，详情显示依据";
      name.addEventListener("click", (pointer) => {
        pointer.stopPropagation();
        stripScroll = { entityId: entity.id, top: scroll.scrollTop, focusKey: `${event.id}` };
        selectStripRelation(relation.relation, event.year == null ? null : Math.round(event.year));
      });
      sub.appendChild(name);
      row.appendChild(sub);
    }
    row.dataset.timepointId = String(event.id);
    // 沿革图联动：悬停这条记载，图上对应的事件图标高亮；点选则保持高亮，详情显示这条记载
    if (sansiActive.value) {
      const rowYear = event.year == null ? null : Math.round(event.year);
      row.addEventListener("mouseenter", () => postSansiEventLink("sansi:event-highlight", [Number(event.id)], rowYear));
      row.addEventListener("mouseleave", () => postSansiEventLink("sansi:event-highlight", []));
      row.addEventListener("click", () => {
        stripScroll = { entityId: entity.id, top: scroll.scrollTop, focusKey: `${event.id}` };
        sansiEventFocus = { entityId: entity.id, ids: [Number(event.id)], relationIds: relationIdsAtTimepoint(event.id) };
        requestSansiEventDetails(sansiEventFocus);
        stripSelectedRelation.value = null;
        detailPanelScrollOffset = 0;
        postSansiEventLink("sansi:event-focus", [Number(event.id)], rowYear);
        const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
        if (svg) updateDetails(svg);
      }, { capture: true });
    }
    if (dated) {
      row.addEventListener("mouseenter", () => { if (!isFocused) row.style.background = "#91806918"; });
      row.addEventListener("mouseleave", () => { if (!isFocused) row.style.background = inYear ? "#9180690a" : ""; });
      row.addEventListener("click", (pointer) => {
        pointer.stopPropagation();
        stripScroll = { entityId: entity.id, top: scroll.scrollTop, focusKey: `${event.id}` };
        jumpTo(Math.round(event.year), [event.id]);
      });
    }
    if (!focusRow && (isFocused || inYear)) focusRow = row;
    list.appendChild(row);
  });
  fitTimelineContent();
  // 滚动位置：同一机构保留原位；所点或当年记载变了，就把它滚到可见处
  const focusKey = eventFocused ? `event:${eventFocused.ids.join(",")}` : focused ? focused.ids.join(",") : yearActive ? `${rangeStart}-${rangeEnd}` : "";
  const keep = stripScroll?.entityId === entity.id ? stripScroll : null;
  stripScroll = { entityId: entity.id, top: keep?.top ?? 0, focusKey };
  scroll.scrollTop = keep?.top ?? 0;
  if (focusRow && keep?.focusKey !== focusKey) {
    // 画布整体有缩放，按屏幕上的相对位置折回列表自身的像素
    const box = scroll.getBoundingClientRect(), rowBox = focusRow.getBoundingClientRect();
    const scale = box.height / Math.max(1, scroll.clientHeight) || 1;
    const target = scroll.scrollTop + (rowBox.top - box.top) / scale - 8;
    const visible = target >= scroll.scrollTop && target + rowBox.height / scale <= scroll.scrollTop + scroll.clientHeight;
    if (!visible) scroll.scrollTop = target;
  }
  stripScroll.top = scroll.scrollTop;
  // 列表上下边缘：还有内容被截在外面的一侧渐隐 6px，不让半行字被生硬切开
  const fadeEdges = () => {
    const fadeTop = scroll.scrollTop > 1;
    const fadeBottom = scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 1;
    const mask = `linear-gradient(to bottom, ${fadeTop ? "transparent 0, #000 6px" : "#000 0"}, ${fadeBottom ? "#000 calc(100% - 6px), transparent 100%" : "#000 100%"})`;
    scroll.style.maskImage = mask;
    scroll.style.webkitMaskImage = mask;
  };
  fadeEdges();
  scroll.addEventListener("scroll", () => {
    if (stripScroll?.entityId === entity.id) stripScroll.top = scroll.scrollTop;
    fadeEdges();
  });
}

function entityCategory(entity) {
  return entity.category || "中央机构";
}

function templateSelectionCategory() {
  if (viewMode.value !== "composition" || compositionFocusId.value == null) {
    return selectedCategory.value;
  }
  const focus = entityMap.get(compositionFocusId.value);
  if (!focus) return selectedCategory.value;
  const context = resolveHierarchyContext(focus.id, hierarchyEdgesForView(), entityMap);
  return entityCategory(context.root || focus);
}

function focusHierarchyContext(entity, revealPath = false, { expandSelf = false } = {}) {
  const context = resolveHierarchyContext(entity.id, hierarchyEdgesForView(), entityMap);
  const root = context.root || entity;
  const category = entityCategory(root);
  selectedCategory.value = category;
  lastExpandedInstitutionGroupId = institutionGroupId(
    category,
    entityInstitutionGroup(root, category)
  );
  expandedInstitutionGroupIds = [lastExpandedInstitutionGroupId];
  if (revealPath) {
    collapsedHierarchyIds.delete(`category:${category}`);
    const pathToExpand = expandSelf
      ? [...new Set([...context.path, entity.id])]
      : context.path.slice(0, -1);
    expandedHierarchyPath = pathToExpand;
    lastExpandedHierarchyId = entity.id ?? expandedHierarchyPath.at(-1) ?? null;
    const nextSubordinateGroupIds = spaceAwareExpansion.value ? [...expandedSubordinateGroupIds] : [];
    for (let index = 0; index < context.path.length - 1; index += 1) {
      const parent = entityMap.get(context.path[index]);
      const child = entityMap.get(context.path[index + 1]);
      const group = subordinateGroupFor(parent?.title, child?.title);
      if (!group) continue;
      const groupId = subordinateGroupId(parent.id, group);
      nextSubordinateGroupIds.push(groupId);
      lastExpandedSubordinateGroupId = groupId;
    }
    if (expandSelf) {
      const childEdges = childrenFor(entity.id);
      for (const edge of childEdges) {
        const child = entityMap.get(edge.child);
        const group = subordinateGroupFor(entity?.title, child?.title);
        if (group) {
          const groupId = subordinateGroupId(entity.id, group);
          nextSubordinateGroupIds.push(groupId);
          lastExpandedSubordinateGroupId = groupId;
        }
      }
    }
    expandedSubordinateGroupIds = [...new Set(nextSubordinateGroupIds)];
    hierarchyPanFocusId = entity.id;
  }
  return context;
}

function hierarchyRootEntities(category) {
  const hierarchyEdges = hierarchyEdgesForView();
  const childIds = new Set(hierarchyEdges.map((edge) => edge.child));
  return props.data.entities.filter(
    (entity) => entity.type === "机构"
      && !collectiveEntityIds.has(entity.id)
      && !seatEntityIds.has(entity.id)
      && entityCategory(entity) === category
      && entityActive(entity.id)
      && !childIds.has(entity.id)
  );
}

function categoryFocus(category) {
  const roots = hierarchyRootEntities(category);
  return [...roots].sort(compareInstitutionsBySourceOrder)[0] || null;
}

function quotaText(edge) {
  const quota = edge.staff_quota ? `${edge.staff_quota}人` : "员额未载";
  return `${titleOf(edge.official)}（${quota}${edge.staff_type ? `，${edge.staff_type}` : ""}）`;
}

const INLINE_DETAIL_FIELDS = [
  { key: "source", label: "出处：" },
  { key: "origin", label: "职源与沿革文本：" },
  { key: "aliases", label: "简称与别名：" },
  { key: "duty", label: "执掌：" },
  { key: "office", label: "衙署：" },
  { key: "composition", label: "编制文本：" },
];
const DETAIL_PANEL_EXTRA_KEYS = ["extra-1", "extra-2", "extra-3"];
const DETAIL_PANEL_SECTION_KEYS = [
  ...INLINE_DETAIL_FIELDS.map((field) => field.key),
  ...DETAIL_PANEL_EXTRA_KEYS,
];

const collectiveEntryCache = new Map();
function collectiveDictionaryEntry(title) {
  const direct = props.data.dictionary?.[title];
  if (direct) return { ...direct, title };
  if (collectiveEntryCache.has(title)) return collectiveEntryCache.get(title);
  collectiveEntryCache.set(title, null);
  fetch(`/api/dictionary/entry?title=${encodeURIComponent(title)}`, { cache: "no-store" })
    .then(response => response.ok ? response.json() : null)
    .then(entry => {
      if (!entry || entry.error) return;
      collectiveEntryCache.set(title, entry);
      const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
      if (svg) updateDetails(svg, { refreshTimeline: false });
    }).catch(() => collectiveEntryCache.delete(title));
  return null;
}
function entityDictionary(entity) {
  const resolved = resolveEntityDictionary(props.data, entity || {});
  const collectiveEntries = collectiveDictionaryTitles(props.data, entity?.id)
    .map(collectiveDictionaryEntry).filter(Boolean);
  return { ...resolved, collectiveEntries };
}

// 详情栏原文中本实体名称的高亮词：全名；借用来源词条时再加 sourceMentions 用的
// 同一组省称（如“三司”条里的“主辖支收司”），与摘句逻辑一致。
function entityNameHighlightTerms(entity) {
  if (!entity?.title) return [];
  const resolvedDictionary = entityDictionary(entity);
  const sources = resolvedDictionary.via ? resolvedDictionary.sourceEntries : [];
  return [...new Set([
    entity.title,
    ...sources.flatMap((entry) => mentionNames(entity.title, entry.title)),
  ])];
}

const ENTITY_NAME_HIGHLIGHT = { className: "detail-name-highlight", tooltip: "本实体名称" };
// 层级关系详情的依据句：与机构详情里的名称高亮同一样式（浅黄底），不用红色下划线
const BASIS_SENTENCE_HIGHLIGHT = { className: "detail-name-highlight", tooltip: "作为依据的原文句子" };

function inlineDetailValues(entity) {
  const resolvedDictionary = entityDictionary(entity);
  const via = resolvedDictionary.via;
  // 没有独立词条时借用来源词条：只摘出其中提到本实体的句子，按所在栏目放置并标明
  // 出处；来源词条讲的往往是别的机构（如“三司”条之于三司都主辖支收司），不能把它
  // 整段沿革、职掌挪给本实体。
  const dictionary = via ? {} : separateDutyComposition(resolvedDictionary.entry || {});
  const mentions = { origin: [], duty: [], composition: [], other: [] };
  for (const entry of via ? resolvedDictionary.sourceEntries : []) {
    const found = sourceMentions(entry, entity.title);
    for (const key of Object.keys(mentions)) {
      mentions[key].push(...found[key].map((text) => `据“${entry.title}”条：${text}`));
    }
  }
  const mentionText = (...keys) => keys.flatMap((key) => mentions[key]).join("\n");
  const timepoints = activeTimepoints(entity.id);
  const detailTimepoints = (props.data.timepoints[String(entity.id)] || [])
    .filter((timepoint) => Object.keys(timepoint).some((key) => key.startsWith("detail_")))
    .filter((timepoint) => (
      currentSnapshot.value
        ? timepoint.year_start <= selectedRange.value[0]
        : timepointActive(timepoint)
    ))
    .sort((a, b) => a.year_start - b.year_start || a.id - b.id);
  const currentTimepoint = detailTimepoints.at(-1) || timepoints.at(-1) || {};
  const staff = staffFor(entity.id);
  const children = childrenFor(entity.id);
  const events = timepoints
    .map((item) => `${item.time || "时间未明"}：${item.event || item.quotation || "未载事件"}`)
    .join("；");
  const page = String(dictionary.page || "");
  const viaSources = resolvedDictionary.sourceEntries.map((entry) => (
    `本实体无独立词条，见${entrySourceLabel(entry)}${entry.catalog ? `（${entry.catalog}）` : ""}`
  ));
  const buildBasis = via && resolvedDictionary.decisions.length
    ? [`构建依据：${resolvedDictionary.decisions.join("；")}`]
    : [];
  const unmatchedSources = resolvedDictionary.unmatchedSources.map((item) => (
    `构建记录标注来源为“${item.title}”${item.page ? `（第${item.page}页）` : ""}，未匹配到辞典词条`
  ));
  // 有同名词条时写明条目名，如“《宋代官制辞典》第369页“药蜜库”条（九、太府寺门）”，
  // 只写页码和门类容易被读成没有这一条。
  const ownEntry = via ? null : resolvedDictionary.entry;
  const ownEntryLabel = ownEntry && page && !page.startsWith("《")
    ? `${entrySourceLabel(ownEntry)}${dictionary.catalog ? `（${dictionary.catalog}）` : ""}`
    : "";
  const source = [
    ownEntryLabel || (page ? (page.startsWith("《") ? page : `《宋代官制辞典》第${page}页`) : ""),
    ownEntryLabel ? "" : dictionary.catalog || "",
    ...viaSources,
    ...buildBasis,
    ...(viaSources.length ? [] : unmatchedSources),
    currentTimepoint.detail_source || dictionary.source || "",
  ].filter(Boolean).join("；");
  const hasDictionary = Boolean(resolvedDictionary.entry);
  // 事件摘要是抽取结果而非辞典原文：只在完全没有词条时放进沿革栏并注明，
  // 绝不填进“职掌”。
  const eventOrigin = !hasDictionary && events ? `（无辞典原文，以下为抽取的事件摘要）${events}` : "";
  // 词条开头释义单独显示在名称下方；沿革栏仅保留原书的沿革字段。
  const lead = String(dictionary.text || "").trim();
  const dictionaryOrigin = String(dictionary.origin || "").trim();
  const merged = (key) => mergedSectionNote(dictionary, key);
  return {
    definition: lead,
    source: source || "当前实体未匹配到辞典词条。",
    origin: currentTimepoint.detail_origin || dictionaryOrigin
      || mentionText("other", "origin")
      || eventOrigin || "原文未单列职源与沿革。",
    aliases: merged("aliases") || dictionary.aliases || "原文未单列简称与别名。",
    duty: currentTimepoint.detail_duty || merged("duty") || dictionary.duty
      || mentionText("duty")
      || "原文未载明确职掌。",
    children: children.length
      ? children.map((edge) => titleOf(edge.child)).join("、")
      : merged("children") || dictionary.children || "当前年份未载明确下级机构。",
    office: currentTimepoint.detail_office || merged("office") || dictionary.office || "原文未单列衙署。",
    composition: currentTimepoint.detail_composition || merged("composition") || dictionary.composition
      || mentionText("composition")
      || (staff.length ? staff.map(quotaText).join("；") : "当前年份未载明确编制。"),
  };
}

function selectedEntity() {
  if (isEvolutionCanvasMode()) {
    const evolutionSelection = entityMap.get(selectedId.value)
      || entityMap.get(evolutionEntityIds.value[0]);
    if (evolutionSelection?.id !== selectedId.value) {
      selectedId.value = evolutionSelection?.id ?? null;
    }
    return evolutionSelection || null;
  }
  // 详情选择与当前截面的存续/可见性独立：被撤或暂时不在图中的
  // 实体仍可查原文，读取详情不能顺带改选某个类别根机构。
  return entityMap.get(selectedId.value) || null;
}

function graphFocusEntity() {
  if (viewMode.value === "composition" && compositionFocusId.value != null) {
    const compositionFocus = entityMap.get(compositionFocusId.value);
    if (compositionFocus?.type === "机构") return compositionFocus;
  }
  const selected = selectedEntity();
  if (selected?.type === "机构") return selected;
  // 点击编制官职只切换详情，主图仍保留点击所在的机构上下文。
  if (selected && selected.id === inlineDetailOfficialId.value) {
    const expandedInstitution = entityMap.get(expandedDetailId.value);
    if (expandedInstitution?.type === "机构") return expandedInstitution;
  }
  const affiliation = staffEdgesForView().find((edge) => edge.official === selected?.id);
  return affiliation
    ? entityMap.get(affiliation.org)
    : selected || categoryFocus(selectedCategory.value);
}

function hierarchyLevels(rootId, maxDepth) {
  const levels = [[rootId]];
  const visited = new Set([rootId]);
  for (let depth = 1; depth <= maxDepth; depth += 1) {
    const next = [];
    for (const parentId of levels[depth - 1]) {
      const children = childrenFor(parentId)
        .map((edge) => edge.child)
        .filter((id) => !visited.has(id))
        .sort(compareInstitutionIds);
      for (const childId of children) {
        visited.add(childId);
        next.push(childId);
      }
    }
    levels.push(next);
  }
  return levels;
}

function revealManualBranch(nodeData) {
  if (!stepVisibleEntityIds) return;
  // 自动只展开变化；用户明确展开的分支允许浏览完整成员，但不清除变化标记。
  const ids = nodeData.isVirtual ? nodeData.memberEntityIds || []
    : [...childrenFor(nodeData.id).map(edge => edge.child),
      ...(currentGhostPlan?.childGhosts?.get(nodeData.id) || []).map(ghost => ghost.id)];
  for (const id of ids) stepVisibleEntityIds.add(id);
  stepRevealBase = null;
}

function hierarchyTreeData(rootId, depth = 0, visiting = new Set()) {
  const entity = entityMap.get(rootId);
  if (!entity || visiting.has(rootId)) return null;
  const nextVisiting = new Set(visiting).add(rootId);
  const allChildren = childrenFor(rootId)
    .map((edge) => edge.child)
    .filter((id) => !nextVisiting.has(id))
    .sort(compareInstitutionIds);
  const shouldExpand = expandedHierarchyPath.includes(rootId);
  // 本步撤去/移出的下级以虚影留在原分组中（只在该机构展开时显示）。
  const ghosts = (currentGhostPlan?.childGhosts.get(rootId) || [])
    .filter((ghost) => !allChildren.includes(ghost.id));
  const ghostTag = new Map(ghosts.map((ghost) => [ghost.id, ghost.tag]));
  const childIdsWithGhosts = [...allChildren, ...ghosts.map((ghost) => ghost.id)].sort(compareInstitutionIds);
  const childTree = (id, childDepth) => stepVisibleEntityIds && !stepVisibleEntityIds.has(id) ? null : (ghostTag.has(id)
    ? ghostTreeNode(id, ghostTag.get(id))
    : hierarchyTreeData(id, childDepth, nextVisiting));
  const groupedChildren = shouldExpand
    && showVirtualNodes.value
    ? buildSubordinateGroupNodes({
      parent: entity,
      childIds: childIdsWithGhosts,
      entityMap,
      expandedGroupIds: expandedSubordinateGroupIds,
      treeForChild: (id) => childTree(id, depth + 2),
    })
    : null;
  const shownChildren = shouldExpand ? childIdsWithGhosts : [];
  return {
    id: rootId,
    title: entity.title,
    childCount: allChildren.length,
    hiddenCount: shouldExpand ? 0 : allChildren.length,
    children: groupedChildren || shownChildren
      .map((id) => childTree(id, depth + 1))
      .filter(Boolean),
  };
}

function hierarchyExpansionPath(node) {
  return node.ancestors()
    .reverse()
    .filter((ancestor) => !ancestor.data.isVirtual)
    .map((ancestor) => ancestor.data.id);
}

function hierarchySubtreeIds(rootId) {
  return hierarchyEdgeIndexForView().subtreeIds(rootId);
}

function renderExpansionCandidate() {
  expandedHierarchyPath = expansionAfterLayout({
    candidateIds: expandedHierarchyPath,
  });
  refreshTemplate();
}

function renderInstitutionGroupCandidate() {
  expandedInstitutionGroupIds = institutionGroupsAfterLayout({
    candidateIds: expandedInstitutionGroupIds,
  });
  refreshTemplate();
}

function renderSubordinateGroupCandidate() {
  expandedSubordinateGroupIds = institutionGroupsAfterLayout({
    candidateIds: expandedSubordinateGroupIds,
  });
  refreshTemplate();
}

function categoryForestData(category) {
  const roots = hierarchyRootEntities(category).map((entity) => entity.id);
  const orderedRoots = roots.sort(compareInstitutionIds);
  // 虚影也占据制度组；仅剩观察虚影时不能把该组当作空组折叠。
  const ghostRoots = [...(currentGhostPlan?.rootGhosts || new Map())]
    .filter(([id]) => !orderedRoots.includes(id) && entityMap.get(id) && entityCategory(entityMap.get(id)) === category);
  const ghostRootTag = new Map(ghostRoots);
  const rootsWithGhosts = [...orderedRoots, ...ghostRootTag.keys()].sort(compareInstitutionIds);
  const availableGroupIds = new Set(rootsWithGhosts.map((entityId) => {
    const entity = entityMap.get(entityId);
    return institutionGroupId(category, entityInstitutionGroup(entity, category));
  }));
  const previousExpandedGroupIds = expandedInstitutionGroupIds;
  expandedInstitutionGroupIds = expandedInstitutionGroupIds.filter((id) => availableGroupIds.has(id));
  if (!stepReveal.value && previousExpandedGroupIds.length && !expandedInstitutionGroupIds.length && orderedRoots.length) {
    const fallback = entityMap.get(orderedRoots[0]);
    lastExpandedInstitutionGroupId = institutionGroupId(
      category,
      entityInstitutionGroup(fallback, category)
    );
    expandedInstitutionGroupIds = [lastExpandedInstitutionGroupId];
  }
  const virtualId = `category:${category}`;
  const showRoots = !collapsedHierarchyIds.has(virtualId);
  const rootTree = (id, depth) => stepVisibleEntityIds && !stepVisibleEntityIds.has(id) ? null : (ghostRootTag.has(id)
    ? ghostTreeNode(id, ghostRootTag.get(id))
    : hierarchyTreeData(id, depth));
  const visibleRoots = !showVirtualNodes.value
    ? rootsWithGhosts.map((id) => rootTree(id, 1)).filter(Boolean)
    : showRoots
    ? buildInstitutionGroupNodes({
      rootIds: rootsWithGhosts,
      entityMap,
      category,
      groupNames: institutionGroupNames[category] || [],
      expandedGroupIds: expandedInstitutionGroupIds,
      treeForRoot: (id) => rootTree(id, 2),
    })
    : [];
  if (showVirtualNodes.value) {
    visibleRoots.forEach((group) => {
      group.memberEntityIds = group.memberEntityIds.flatMap(hierarchySubtreeIds);
    });
  }
  return {
    id: virtualId,
    title: category,
    childCount: orderedRoots.length,
    hiddenCount: showVirtualNodes.value ? orderedRoots.length - visibleRoots.length : 0,
    isVirtual: true,
    // 大类根（中央机构、路级机构等）始终是可见导航节点；关闭开关时
    // 只把它作为真实机构的布局根，隐藏制度组和下属分组这些辅助节点。
    isLayoutRoot: false,
    memberEntityIds: orderedRoots.flatMap(hierarchySubtreeIds),
    children: visibleRoots,
  };
}

function elementBounds(element) {
  try {
    return element.getBBox();
  } catch {
    return null;
  }
}

// 竖排长名分成若干列（按传统顺序从右往左）：各断点优先落在目标位置附近的顿号等
// 标点之后，标点不落在列首；附近没有标点时均分。
const VERTICAL_LABEL_BREAK_AFTER = new Set(["、", "，", "；"]);
function splitVerticalColumns(glyphs, count) {
  const length = glyphs.length;
  if (count <= 1 || length <= 1) return [glyphs];
  const window = Math.max(1, Math.floor(length / (3 * count)));
  const breaks = [];
  let previous = 0;
  for (let index = 1; index < count; index += 1) {
    const target = Math.round(length * index / count);
    let split = target;
    let best = Infinity;
    for (let candidate = target - window; candidate <= target + window; candidate += 1) {
      if (candidate <= previous || candidate >= length) continue;
      if (VERTICAL_LABEL_BREAK_AFTER.has(glyphs[candidate - 1]) && Math.abs(candidate - target) < best) {
        best = Math.abs(candidate - target);
        split = candidate;
      }
    }
    while (split < length && VERTICAL_LABEL_BREAK_AFTER.has(glyphs[split])) split += 1;
    split = Math.max(previous + 1, Math.min(split, length - (count - index)));
    breaks.push(split);
    previous = split;
  }
  return [0, ...breaks].map((from, index) => glyphs.slice(from, breaks[index] ?? length));
}

// 机构名总是完整显示：放得下时用原字号单列；稍长时单列缩小字号；再长则按传统
// 顺序分右、左两列，字号取节点高、宽都放得下的较小值。
const NODE_LABEL_FONT_SIZE = 17.14;
const NODE_LABEL_MIN_SINGLE_COLUMN_SIZE = 12;
function fitDynamicNodeLabel(label, fullTitle, polygonBounds) {
  if (!label || !polygonBounds) return;
  const title = [...String(fullTitle || "")];
  const availableLength = polygonBounds.height - 4;
  const availableWidth = polygonBounds.width - 4;
  const singleSize = Math.min(NODE_LABEL_FONT_SIZE, availableLength / Math.max(1, title.length));
  label.replaceChildren();
  if (singleSize >= NODE_LABEL_MIN_SINGLE_COLUMN_SIZE) {
    label.textContent = title.join("");
    if (singleSize < NODE_LABEL_FONT_SIZE) label.style.fontSize = `${singleSize}px`;
    else label.style.removeProperty("font-size");
  } else {
    const columns = splitVerticalColumns(title, 2);
    const perColumn = Math.max(...columns.map((column) => column.length));
    const size = Math.min(availableLength / perColumn, availableWidth / 2);
    label.style.fontSize = `${size}px`;
    // 两列顶端对齐（竖排的行首在上）：各列从同一高度起排。
    const top = -(perColumn * size) / 2;
    columns.forEach((column, index) => {
      const tspan = document.createElementNS("http://www.w3.org/2000/svg", "tspan");
      tspan.setAttribute("x", String((index === 0 ? 1 : -1) * size / 2));
      tspan.setAttribute("y", String(top));
      tspan.setAttribute("text-anchor", "start");
      tspan.textContent = column.join("");
      label.appendChild(tspan);
    });
  }
  label.setAttribute("text-anchor", "middle");
  label.setAttribute("dominant-baseline", "central");
  label.setAttribute(
    "transform",
    `translate(${polygonBounds.x + polygonBounds.width / 2} ${polygonBounds.y + polygonBounds.height / 2})`
  );
}

function nodeStructuralChangeSummary(node) {
  if (!timelineSelectionActive.value || selectedRange.value[0] !== selectedRange.value[1]) {
    return null;
  }
  const year = selectedRange.value[0];
  // 只给双击设定的观察实体预留、绘制圆圈；单击选中和虚拟分组不获得入口。
  const anchorId = intraYearAnchorId.value;
  const nodeEntityId = node.data.isGhost ? node.data.ghostOf : node.data.id;
  const entityId = !node.data.isGhost && isRenamedObserved(nodeEntityId) ? observedEntityId() : nodeEntityId;
  if (anchorId == null || node.data.isVirtual || observedEntityId() !== anchorId || entityId !== anchorId) return null;
  return entityNodeChangeSummary(entityId, year) || { pending: true, total: 0 };
}

function entityNodeChangeSummary(entityId, year) {
  if (entityId === observedEntityId()) {
    return observedMomentSummary(entityId, activeIntraYearMoment() ?? year + YEAR_END_FRACTION);
  }
  const summary = nodeChangeTimeline
    ? summaryFromYearChanges(nodeChangeTimeline.get(entityId), year)
    : changeSummaryForEntity(structuralChangeIndex, entityId, year);
  return summary;
}

function hierarchyChangeIndicatorGeometry(node) {
  // 类别根仅作导航，不显示组内变化圆圈。
  if (node.data.isVirtual && !node.parent) return null;
  const summary = nodeStructuralChangeSummary(node);
  // 后台结果回来只补圆圈，不重排树；等待时为观察节点预留同样的双圈空间。
  if (summary?.pending) return { summary, layout: nodeChangeIndicatorLayout([{ kind: "past" }, { kind: "future" }]) };
  if (!summary?.total) return null;
  const items = nodeChangeIndicatorItems(summary);
  return items.length ? { summary, layout: nodeChangeIndicatorLayout(items) } : null;
}

const nodeChangeIndicatorContexts = new WeakMap();

function updateObservedNodeChangeIndicators() {
  if (viewMode.value !== "hierarchy") return;
  const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
  if (!svg) return;
  for (const nodeGroup of svg.querySelectorAll(".dynamic-tree-node")) {
    const context = nodeChangeIndicatorContexts.get(nodeGroup);
    if (!context) continue;
    nodeGroup.querySelector(".node-change-indicator")?.remove();
    appendNodeChangeIndicator(nodeGroup, context.node, context.hitBounds);
  }
}

function appendNodeChangeIndicator(
  nodeGroup, node, hitBounds, geometry = hierarchyChangeIndicatorGeometry(node),
) {
  if (!geometry || !hitBounds) return;
  nodeChangeIndicatorContexts.set(nodeGroup, { node, hitBounds });
  const { summary, layout } = geometry;
  if (summary.pending) return;
  const marker = svgElement("g", { class: "node-change-indicator" });
  // 展开编制时基础节点整体隐藏（由卡片书脊替代），圆圈须单独保持可见，才能继续点击跳转。
  marker.style.visibility = "visible";
  marker.style.pointerEvents = "auto"; // 虚影整体不接收点击，圆圈仍要可点
  const centerX = hitBounds.x + hitBounds.width / 2;
  marker.setAttribute(
    "transform",
    `translate(${centerX - layout.width / 2} ${hitBounds.y - layout.height - 2})`,
  );
  marker.setAttribute("aria-label", nodeChangeIndicatorAriaLabel(
    node.data.title,
    summary,
    node.data.isVirtual,
  ));
  marker.setAttribute("role", "button");
  marker.setAttribute("tabindex", "0");
  marker.appendChild(svgElement("rect", {
    class: "node-change-indicator-hit-area",
    x: -4,
    y: -4,
    width: layout.width + 8,
    height: layout.height + 8,
    fill: "transparent",
    "pointer-events": "all",
  }));
  layout.items.forEach((item) => {
    const itemGroup = svgElement("g", {
      class: `node-change-indicator-item is-${item.kind}`,
      transform: `translate(${item.centerX} ${item.centerY})`,
    });
    const surface = svgElement("circle", {
      class: "node-change-indicator-surface",
      cx: 0,
      cy: 0,
      r: item.radius,
    });
    const label = svgElement("text", {
      x: 0,
      y: 0,
      "text-anchor": "middle",
      "dominant-baseline": "central",
    });
    label.textContent = item.label;
    // 数字与几何箭头使用同样明确的粗笔画；按含正负号的位数适配圆内宽度。
    label.style.fontSize = `${item.label.length <= 2 ? 12 : item.label.length === 3 ? 10 : 8.5}px`;
    // 同年导航用明确尺寸的矢量箭头，避免宋体箭头字形过细、过小。
    const isArrow = item.label === "←" || item.label === "→";
    const glyph = isArrow ? svgElement("path", {
      class: "node-change-indicator-arrow",
      d: "M -5.5 0 H 5.5 M 1.5 -4 L 5.5 0 L 1.5 4",
      transform: item.kind === "past" ? "rotate(180)" : "rotate(0)",
      fill: "none",
      stroke: item.kind === "past" ? "#fffdf8" : "#351704",
      "stroke-width": 1.8,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "pointer-events": "none",
    }) : label;
    const title = svgElement("title");
    title.textContent = item.title;
    itemGroup.append(surface, glyph, title);
    marker.appendChild(itemGroup);
  });
  // 左圈跳到最近过去的变化年份，右圈跳到最近未来的。透明点击区比圆圈大一圈，
  // 点在圆圈外（边缘、两圈之间）时按离哪个圆心近判定，不能一律当作“过去”，
  // 否则点“+N”边缘会跳回过去的变化。
  const activate = (event) => {
    event.preventDefault();
    event.stopPropagation();
    const item = event.target?.closest?.(".node-change-indicator-item");
    let kind = item ? (item.classList.contains("is-future") ? "future" : "past") : null;
    if (!kind && Number.isFinite(event.clientX) && layout.items.length) {
      const [pointerX] = d3.pointer(event, marker);
      kind = layout.items.reduce((best, candidate) => (
        Math.abs(candidate.centerX - pointerX) < Math.abs(best.centerX - pointerX) ? candidate : best
      )).kind;
    }
    const target = (kind && summary[kind]) || summary.past || summary.future;
    // 虚影与改名后身都代表观察对象本身，跳转时仍以观察对象为锚。
    const nodeData = node.data.isGhost ? { id: node.data.ghostOf, title: node.data.title }
      : isRenamedObserved(node.data.id) ? { id: observedEntityId(), title: titleOf(observedEntityId()) }
        : node.data;
    if (target) jumpToNodeChange(nodeData, target);
  };
  marker.style.cursor = "pointer";
  d3.select(marker)
    .on("click.change-indicator", activate)
    .on("keydown.change-indicator", (event) => {
      if (event.key === "Enter" || event.key === " ") activate(event);
    });
  nodeGroup.appendChild(marker);
}

function appendCompositionNodeButton(nodeGroup, {
  className,
  x,
  y,
  ariaLabel,
  titleText,
  onActivate,
}) {
  const buttonSize = 11;
  const button = document.createElementNS(SVG_NS, "g");
  button.classList.add("composition-detail-button", className);
  button.setAttribute("transform", `translate(${x} ${y})`);
  button.setAttribute("role", "button");
  button.setAttribute("tabindex", "0");
  button.setAttribute("aria-label", ariaLabel);
  button.style.cursor = "pointer";

  const hitArea = document.createElementNS(SVG_NS, "rect");
  hitArea.setAttribute("x", "-4");
  hitArea.setAttribute("y", "-4");
  hitArea.setAttribute("width", "19");
  hitArea.setAttribute("height", "19");
  hitArea.setAttribute("fill", "transparent");
  hitArea.setAttribute("pointer-events", "all");

  const surface = document.createElementNS(SVG_NS, "rect");
  surface.classList.add("composition-detail-button-surface");
  surface.setAttribute("width", String(buttonSize));
  surface.setAttribute("height", String(buttonSize));
  surface.setAttribute("rx", "1.5");
  surface.setAttribute("fill", "#563905");
  surface.setAttribute("fill-opacity", "0");
  surface.setAttribute("stroke", "none");

  const bookIcon = document.createElementNS(SVG_NS, "path");
  bookIcon.setAttribute(
    "d",
    "M4 5.5c2.15-.7 4.02-.28 5.5 1.05v8.05C8 13.32 6.15 12.9 4 13.55V5.5Zm11 0c-2.15-.7-4.02-.28-5.5 1.05v8.05c1.5-1.28 3.35-1.7 5.5-1.05V5.5Z"
  );
  bookIcon.setAttribute("fill", "none");
  bookIcon.setAttribute("stroke", "#563905");
  bookIcon.setAttribute("stroke-width", "1.15");
  bookIcon.setAttribute("stroke-linecap", "round");
  bookIcon.setAttribute("stroke-linejoin", "round");
  bookIcon.setAttribute("transform", "scale(0.62)");
  bookIcon.setAttribute("opacity", "0.9");

  button.append(hitArea, surface, bookIcon);
  d3.select(button)
    .on("pointerdown.composition-action", (event) => event.stopPropagation())
    .on("click.composition-action", onActivate)
    .on("keydown.composition-action", (event) => {
      if (event.key === "Enter" || event.key === " ") onActivate(event);
    })
    .on("mouseenter.composition-action", () => {
      surface.setAttribute("fill-opacity", "0.12");
    })
    .on("mouseleave.composition-action", () => {
      surface.setAttribute("fill-opacity", "0");
    });
  nodeGroup.appendChild(button);
}

const INLINE_DETAIL_BOUNDS = {
  left: 747.3 - 763.56,
  top: 160.96 - 196.11,
  bottom: 287.81 - 196.11,
};
const INLINE_COMPOSITION = {
  spineX: 763.56,
  panelX: 786.04,
  barX: 794.72,
  panelY: 160.96,
  panelHeight: 126.85,
  barY: 169.5,
  barHeight: 110,
  barWidth: 32,
  barPitch: 40,
  titleFontSize: 13.2,
  quotaFontSize: 7.5,
  personFontSize: 8,
  pageXOffset: 37,
  pageWidth: 126,
  pageShift: 134,
  panelRightPadding: 12,
  maxPanelWidth: 330,
  trackY: 284.6,
};
const INLINE_TITLE_POLYGON_BOUNDS = {
  x: 747.3,
  y: 160.96,
  width: 33.22,
  height: 126.85,
};
function displayStaffFor(entityId) {
  const byOfficial = new Map();
  for (const edge of staffFor(entityId)) {
    const official = entityMap.get(edge.official);
    if (!official?.title?.trim() || official.type !== "官职") continue;
    const current = byOfficial.get(edge.official);
    if (!current || (!current.staff_quota && edge.staff_quota)) {
      byOfficial.set(edge.official, edge);
    }
  }
  // 观察对象及任意层下属机构，本步撤去的编制都保留虚影书脊。
  const changes = stepReveal.value?.changes;
  const removed = [
    ...(entityId === observedEntityId() ? changes?.staffRemoved || [] : []),
    ...(changes?.descendantStaffChanges || []).filter((item) => item.org === entityId && item.kind === 'removed')
      .map((item) => ({ official: item.official, quota: item.from })),
  ]
      .filter((item) => !byOfficial.has(item.official) && entityMap.get(item.official)?.title?.trim())
      .map((item) => ({ org: entityId, official: item.official, staff_quota: item.quota, ghostRemoved: true }));
  return [...byOfficial.values(), ...deferredStaffForView(entityId), ...removed];
}

function stepCompositionOfficials(entityId) {
  if (stepReveal.value?.closedCompositionIds?.includes(entityId)) return new Set();
  const changes = stepReveal.value?.changes;
  const officials = new Set();
  if (!changes) return officials;
  if (entityId === observedEntityId()) {
    for (const item of [...changes.staffAdded, ...changes.staffRemoved, ...changes.staffChanged]) officials.add(item.official);
  }
  for (const item of changes.descendantStaffChanges || []) {
    if (item.org === entityId) officials.add(item.official);
  }
  const endpoints = new Set((changes.relationChanges || []).flatMap(item => [item.source, item.target]));
  for (const edge of currentSnapshot.value?.staffEdges || []) {
    if (edge.org === entityId && endpoints.has(edge.official)) officials.add(edge.official);
  }
  return officials;
}

function stepRelationInstitutions(changes) {
  const endpoints = new Set((changes?.relationChanges || []).flatMap(item => [item.source, item.target]));
  return [...new Set((currentSnapshot.value?.staffEdges || [])
    .filter(edge => endpoints.has(edge.official)).map(edge => edge.org))];
}

// 机构当年存续却无编制、而最早一批编制锚定在更晚年份时，以淡色书脊
// 占位提示“编制后见”，便于识别员额概述句被挂到较晚时间点的情况。
// 编制关系最早生效的时刻：每个状态取两端时间点中较晚者，多个状态取最早的一个；
// 同时带回决定该时刻的时间点，供标注月日。
function staffEdgeMomentInfo(edge) {
  let best = null;
  for (const state of edge.states || []) {
    let stateBest = null;
    for (const id of [state.subject_timepoint_id, state.object_timepoint_id]) {
      const timepoint = timepointRowById.get(id);
      const moment = timepointMoment(timepoint);
      if (moment != null && (!stateBest || moment > stateBest.moment)) stateBest = { moment, timepoint };
    }
    if (stateBest && (!best || stateBest.moment < best.moment)) best = stateBest;
  }
  return best;
}

function deferredStaffForView(entityId) {
  const snapshot = currentSnapshot.value;
  if (!snapshot) return [];
  return deferredStaffFor({
    orgId: entityId,
    year: snapshot.year,
    moment: snapshot.moment,
    edgeMoment: (edge) => staffEdgeMomentInfo(edge)?.moment ?? null,
    currentStaffEdges: snapshot.staffEdges,
    allStaffEdges: props.data.staffEdges,
  }).filter((edge) => {
    const official = entityMap.get(edge.official);
    return official?.title?.trim() && official.type === "官职";
  }).map((edge) => {
    // 同一年内晚设的写月份（书脊上）与月日（提示里），跨年的写年份。
    const timepoint = staffEdgeMomentInfo(edge)?.timepoint;
    const sameYear = edge.deferredYear === snapshot.year;
    const monthText = timepoint?.month_text || "";
    return {
      ...edge,
      deferredShort: sameYear ? (monthText || "年内") : String(edge.deferredYear),
      deferredSuffix: sameYear ? "始见" : "年始见",
      deferredText: sameYear
        ? `${edge.deferredYear}年${monthText}${timepoint?.day_text || ""}`
        : `${edge.deferredYear}年`,
    };
  });
}

function inlineCompositionGeometry(entityId) {
  // 一个有效官职实体只生成一根书脊；重复关系和无标题端点不占空槽。
  const changedOfficials = stepCompositionOfficials(entityId);
  const automatic = changedOfficials.size > 0;
  const staff = displayStaffFor(entityId).filter((edge) => !automatic || (edge.deferredYear == null && changedOfficials.has(edge.official)));
  const selectedIndex = staff.findIndex(
    (edge) => entityId === expandedDetailId.value && edge.official === inlineDetailOfficialId.value
  );
  const barX = (index) => (
    INLINE_COMPOSITION.barX
    + index * INLINE_COMPOSITION.barPitch
    + (selectedIndex >= 0 && index > selectedIndex ? INLINE_COMPOSITION.pageShift : 0)
  );
  let contentRight = staff.length
    ? barX(staff.length - 1) + INLINE_COMPOSITION.barWidth
    : INLINE_COMPOSITION.panelX + 4;
  if (selectedIndex >= 0) {
    contentRight = Math.max(
      contentRight,
      barX(selectedIndex) + INLINE_COMPOSITION.pageXOffset + INLINE_COMPOSITION.pageWidth
    );
  }
  const totalContentWidth = contentRight + INLINE_COMPOSITION.panelRightPadding
    - INLINE_COMPOSITION.panelX;
  const panelWidth = automatic ? totalContentWidth : Math.min(totalContentWidth, INLINE_COMPOSITION.maxPanelWidth);
  const panelRight = INLINE_COMPOSITION.panelX + panelWidth;
  const maxScroll = Math.max(0, totalContentWidth - panelWidth);
  let scrollOffset = clampCompositionScroll(
    automatic ? 0 : inlineCompositionScrollOffset,
    maxScroll
  );
  if (selectedIndex >= 0 && maxScroll > 0) {
    const selectedLeft = barX(selectedIndex) - INLINE_COMPOSITION.panelX;
    const selectedRight = barX(selectedIndex)
      + INLINE_COMPOSITION.pageXOffset
      + INLINE_COMPOSITION.pageWidth
      - INLINE_COMPOSITION.panelX;
    if (selectedLeft < scrollOffset) {
      scrollOffset = selectedLeft;
    } else if (selectedRight > scrollOffset + panelWidth) {
      scrollOffset = selectedRight - panelWidth;
    }
    scrollOffset = clampCompositionScroll(
      scrollOffset,
      maxScroll
    );
  }
  return {
    staff,
    selectedIndex,
    barX,
    panelRight,
    panelWidth,
    totalContentWidth,
    maxScroll,
    scrollOffset,
    left: INLINE_DETAIL_BOUNDS.left,
    right: panelRight - INLINE_COMPOSITION.spineX,
  };
}

function renderInlineDetailCard(svg, layer, templateGroup, layout, entity, nodeData = null) {
  if (!templateGroup || !layout || !entity) return;
  const card = templateGroup.cloneNode(true);
  card.classList.add("inline-design-detail", "dynamic-tree-node");
  card.dataset.entityId = String(entity.id);
  card.dataset.layoutId = String(entity.id);
  if (reparentLayoutProposal.value?.childId === entity.id) card.classList.add("hierarchy-drop-preview");
  card.setAttribute("transform", `translate(${layout.x - 763.56} ${layout.y - 196.11})`);

  const titleLabel = findTextAt(card, 763.56, 196.11, 2);
  fitDynamicNodeLabel(titleLabel, entity.title, INLINE_TITLE_POLYGON_BOUNDS);

  const geometry = inlineCompositionGeometry(entity.id);
  let cardScrollOffset = geometry.scrollOffset;
  const officialGroups = [...card.children].filter(
    (element) => element.tagName.toLowerCase() === "g" && element.querySelector("text.cls-64")
  );
  const officialTemplate = officialGroups.find((group) => (
    Math.abs(Number(group.querySelector("rect.cls-15")?.getAttribute("x")) - INLINE_COMPOSITION.barX) < 0.1
  )) || officialGroups[0];
  const pageGroup = [...card.children].find(
    (element) => element.tagName.toLowerCase() === "g" && element.querySelector("text.cls-66")
  );
  const pageTemplate = pageGroup?.cloneNode(true);
  officialGroups.forEach((group) => group.remove());
  pageGroup?.remove();

  // 设计稿中的七栏摘要在机构详情页重复信息且挤压核心编制视图，整体移除。
  const directoryLabel = [...card.querySelectorAll("text.cls-67")][0];
  directoryLabel?.parentElement?.remove();

  const panelRect = [...card.children].find((element) => (
    element.tagName.toLowerCase() === "rect"
    && Math.abs(Number(element.getAttribute("x")) - INLINE_COMPOSITION.panelX) < 0.1
  ));
  if (panelRect) {
    panelRect.setAttribute("y", String(INLINE_COMPOSITION.panelY));
    panelRect.setAttribute("height", String(INLINE_COMPOSITION.panelHeight));
    panelRect.setAttribute("width", String(geometry.panelRight - INLINE_COMPOSITION.panelX));
  }
  const panelBorder = [...card.children].find((element) => (
    element.tagName.toLowerCase() === "line"
    && Math.abs(Number(element.getAttribute("x1")) - 1075.8) < 0.1
  ));
  if (panelBorder) {
    panelBorder.setAttribute("x1", String(geometry.panelRight + 2.42));
    panelBorder.setAttribute("x2", String(geometry.panelRight + 2.42));
    panelBorder.setAttribute("y1", String(INLINE_COMPOSITION.panelY));
    panelBorder.setAttribute("y2", String(INLINE_COMPOSITION.panelY + INLINE_COMPOSITION.panelHeight));
  }
  const panelTrack = [...card.children].find((element) => (
    element.tagName.toLowerCase() === "rect" && element.classList.contains("cls-79")
  ));
  const panelProgress = [...card.children].find((element) => (
    element.tagName.toLowerCase() === "rect" && element.classList.contains("cls-37")
  ));
  const panelWidth = geometry.panelWidth;

  const clipId = `inline-composition-clip-${String(nodeData?.id ?? entity.id).replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  const clipPath = document.createElementNS("http://www.w3.org/2000/svg", "clipPath");
  clipPath.id = clipId;
  clipPath.setAttribute("clipPathUnits", "userSpaceOnUse");
  const clipRect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  clipRect.setAttribute("x", String(INLINE_COMPOSITION.panelX));
  clipRect.setAttribute("y", String(INLINE_COMPOSITION.panelY));
  clipRect.setAttribute("width", String(panelWidth));
  clipRect.setAttribute("height", String(INLINE_COMPOSITION.panelHeight));
  clipPath.appendChild(clipRect);
  svg.querySelector("defs")?.appendChild(clipPath);
  const compositionViewport = document.createElementNS("http://www.w3.org/2000/svg", "g");
  compositionViewport.classList.add("inline-composition-scroll-viewport");
  compositionViewport.setAttribute("clip-path", `url(#${clipId})`);
  const compositionContent = document.createElementNS("http://www.w3.org/2000/svg", "g");
  compositionContent.classList.add("inline-composition-scroll-content");
  compositionViewport.appendChild(compositionContent);

  const slider = compositionSliderGeometry({
    panelWidth,
    totalContentWidth: geometry.totalContentWidth,
    scrollOffset: geometry.scrollOffset,
    maxScroll: geometry.maxScroll,
  });
  const sliderEnabled = slider.enabled;
  const { thumbWidth, thumbTravel } = slider;
  const updateCompositionScroll = (nextOffset) => {
    cardScrollOffset = clampCompositionScroll(nextOffset, geometry.maxScroll);
    if (entity.id === expandedDetailId.value) inlineCompositionScrollOffset = cardScrollOffset;
    compositionContent.setAttribute(
      "transform",
      `translate(${-cardScrollOffset} 0)`
    );
    if (panelProgress && sliderEnabled) {
      const thumbX = INLINE_COMPOSITION.panelX
        + compositionSliderGeometry({
          panelWidth,
          totalContentWidth: geometry.totalContentWidth,
          scrollOffset: cardScrollOffset,
          maxScroll: geometry.maxScroll,
        }).thumbOffset;
      panelProgress.setAttribute("x", String(thumbX));
    }
  };

  if (panelTrack) {
    panelTrack.removeAttribute("transform");
    panelTrack.setAttribute("x", String(INLINE_COMPOSITION.panelX));
    panelTrack.setAttribute("y", String(INLINE_COMPOSITION.trackY));
    panelTrack.setAttribute("width", String(panelWidth));
    panelTrack.setAttribute("height", "2.77");
    panelTrack.style.display = sliderEnabled ? "" : "none";
  }
  if (panelProgress) {
    panelProgress.removeAttribute("transform");
    panelProgress.setAttribute("y", String(INLINE_COMPOSITION.trackY - 0.7));
    panelProgress.setAttribute("width", String(thumbWidth));
    panelProgress.setAttribute("height", "4.2");
    panelProgress.setAttribute("rx", "2.1");
    panelProgress.style.display = sliderEnabled ? "" : "none";
    panelProgress.style.cursor = sliderEnabled ? "grab" : "default";
  }
  if (sliderEnabled && panelProgress) {
    const sliderHitArea = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    sliderHitArea.classList.add("inline-composition-slider-hit-area");
    sliderHitArea.setAttribute("x", String(INLINE_COMPOSITION.panelX));
    sliderHitArea.setAttribute("y", String(INLINE_COMPOSITION.trackY - 5));
    sliderHitArea.setAttribute("width", String(panelWidth));
    sliderHitArea.setAttribute("height", "12");
    sliderHitArea.setAttribute("fill", "transparent");
    sliderHitArea.style.cursor = "ew-resize";
    card.insertBefore(sliderHitArea, panelProgress);
    d3.select(sliderHitArea).on("click.inline-composition-slider", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const [pointerX] = d3.pointer(event, card);
      const desiredThumbOffset = Math.max(
        0,
        Math.min(thumbTravel, pointerX - INLINE_COMPOSITION.panelX - thumbWidth / 2)
      );
      updateCompositionScroll(desiredThumbOffset / Math.max(1, thumbTravel) * geometry.maxScroll);
    });
  }
  updateCompositionScroll(geometry.scrollOffset);

  const selectedOfficial = geometry.selectedIndex >= 0
    ? entityMap.get(geometry.staff[geometry.selectedIndex].official)
    : null;
  const values = selectedOfficial ? inlineDetailValues(selectedOfficial) : null;
  geometry.staff.forEach((edge, index) => {
    if (!officialTemplate) return;
    const group = officialTemplate.cloneNode(true);
    const label = group.querySelector("text.cls-64");
    const offsetX = geometry.barX(index) - INLINE_COMPOSITION.barX;
    group.setAttribute("transform", `translate(${offsetX} 0)`);
    for (const bar of group.querySelectorAll("rect")) {
      bar.setAttribute("y", String(INLINE_COMPOSITION.barY));
      bar.setAttribute("width", String(INLINE_COMPOSITION.barWidth));
      bar.setAttribute("height", String(INLINE_COMPOSITION.barHeight));
    }
    const officialTitleText = titleOf(edge.official);
    fitVerticalBarLabel(label, officialTitleText, group.querySelector("rect.cls-15"));
    const quota = group.querySelector("text.cls-72");
    const person = group.querySelector("text.cls-74");
    fitQuotaLabel(quota, person, edge, group.querySelector("rect.cls-15"));
    const isSelected = entity.id === expandedDetailId.value && edge.official === inlineDetailOfficialId.value;
    label.style.fill = isSelected ? "#866d6d" : "#351704";
    const isJumpTarget = isSelected && edge.official === jumpHighlightOfficialId.value;
    group.style.cursor = "pointer";
    if (edge.ghostRemoved) {
      // 本步撤去的编制保留虚影样式，也允许点击核对详情。
      group.classList.add("inline-official-ghost");
      group.style.cursor = "pointer";
      group.style.pointerEvents = "auto";
      for (const bar of group.querySelectorAll("rect.cls-15")) {
        bar.style.opacity = "0.4";
        bar.style.stroke = "#a23a26";
        bar.style.strokeOpacity = "0.6";
        bar.style.strokeDasharray = "2 2";
      }
      label.style.opacity = "0.45";
      if (quota) quota.style.opacity = "0.45";
      if (person) person.style.opacity = "0.45";
      const tag = document.createElementNS("http://www.w3.org/2000/svg", "text");
      tag.setAttribute("x", String(INLINE_COMPOSITION.barX + INLINE_COMPOSITION.barWidth / 2));
      tag.setAttribute("y", String(INLINE_COMPOSITION.barY - 3.2));
      tag.setAttribute("text-anchor", "middle");
      tag.setAttribute("class", "cls-39");
      tag.style.fontSize = "7.5px";
      tag.style.fontWeight = "600";
      tag.style.fill = "#a23a26";
      tag.textContent = "撤";
      group.appendChild(tag);
      compositionContent.appendChild(group);
      return;
    }
    const stageMark = edge.deferredYear == null ? intraYearStaffMarks(entity.id).get(edge.official) : null;
    if (stageMark) {
      // 本段新增或员额变化的编制：书脊描朱红边框，顶端标“新”/“改”。
      group.classList.add("inline-official-stage-change");
      for (const bar of group.querySelectorAll("rect.cls-15")) {
        bar.style.stroke = "#a23a26";
        bar.style.strokeWidth = "1.6";
        bar.style.strokeDasharray = "";
      }
      const tag = document.createElementNS("http://www.w3.org/2000/svg", "text");
      tag.setAttribute("x", String(INLINE_COMPOSITION.barX + INLINE_COMPOSITION.barWidth / 2));
      tag.setAttribute("y", String(INLINE_COMPOSITION.barY - 3.2));
      tag.setAttribute("text-anchor", "middle");
      tag.setAttribute("class", "cls-39");
      tag.style.fontSize = "7.5px";
      tag.style.fontWeight = "600";
      tag.style.fill = "#a23a26";
      tag.textContent = stageMark.short;
      group.appendChild(tag);
      const tagTitle = document.createElementNS("http://www.w3.org/2000/svg", "title");
      tagTitle.textContent = `${officialTitleText}：${stageMark.text}`;
      group.appendChild(tagTitle);
    }
    if (edge.deferredYear != null) {
      group.classList.add("inline-official-deferred");
      // 只淡化书脊底色与官名，年份提示保持实色，保证小尺寸下可读。
      // 底色矩形自带设计稿透明度，不能覆盖；只把外框改为淡色虚线。
      for (const bar of group.querySelectorAll("rect.cls-15")) {
        bar.setAttribute("stroke-dasharray", "3 2");
        bar.style.opacity = isSelected ? "0.9" : "0.55";
      }
      label.style.opacity = isSelected ? "1" : "0.6";
      const bar = group.querySelector("rect.cls-15");
      const barBottom = Number(bar?.getAttribute("y")) + Number(bar?.getAttribute("height"));
      if (quota && Number.isFinite(barBottom)) {
        setText(quota, edge.deferredShort ?? String(edge.deferredYear));
        quota.style.fontSize = "9px";
        quota.style.fontWeight = "600";
        quota.style.fill = "#7a3b1e";
        quota.setAttribute("y", String(barBottom - 13));
      }
      if (person && Number.isFinite(barBottom)) {
        setText(person, edge.deferredSuffix ?? "年始见");
        person.style.display = "";
        person.style.fontSize = "8px";
        person.style.fill = "#7a3b1e";
        person.setAttribute("y", String(barBottom - 3));
      }
      const hintTitle = document.createElementNS("http://www.w3.org/2000/svg", "title");
      hintTitle.textContent = `${officialTitleText}：本机构此时尚无编制记录，`
        + `最早一批编制关系锚定于${edge.deferredText ?? `${edge.deferredYear}年`}`
        + `${edge.staff_quota ? `（${edge.staff_quota}人${edge.staff_type ? `，${edge.staff_type}` : ""}）` : ""}。`
        + (edge.deferredSuffix === "始见" ? "" : "若原文员额为概述性记载，锚定时间可能偏晚，待核。");
      group.appendChild(hintTitle);
    }
    group.classList.toggle("inline-official-selected", isSelected);
    group.setAttribute("aria-pressed", String(isSelected));
    group.setAttribute("role", "button");
    if (isSelected) {
      for (const bar of group.querySelectorAll("rect.cls-15")) {
        bar.style.fill = "#d9c5a2";
        bar.style.fillOpacity = "1";
        bar.style.stroke = "#795325";
        bar.style.strokeWidth = "2";
        bar.style.opacity = "1";
      }
      label.style.fill = "#563905";
      label.style.fontWeight = "700";
      label.style.opacity = "1";
    }
    d3.select(group).on("click.inline-official", (event) => {
      event.preventDefault();
      event.stopPropagation();
      expandedDetailId.value = entity.id;
      inlineDetailOfficialId.value = isSelected ? null : edge.official;
      selectedId.value = isSelected ? entity.id : edge.official;
      detailPanelScrollOffset = 0;
      inlineDetailField.value = "duty";
      refreshTemplate();
    });
    compositionContent.appendChild(group);
    if (isJumpTarget) {
      const bar = group.querySelector("rect.cls-15") || group.querySelector("rect");
      const barX = Number(bar?.getAttribute("x"));
      const box = Number.isFinite(barX)
        ? {
          x: barX,
          y: INLINE_COMPOSITION.barY,
          width: INLINE_COMPOSITION.barWidth,
          height: INLINE_COMPOSITION.barHeight,
        }
        : null;
      if (box) {
        const pulsing = performance.now() - jumpHighlightStartedAt < JUMP_HIGHLIGHT_PULSE_MS;
        for (const [className, inset] of [["jump-highlight-halo", 4], ["jump-highlight-ring", 1.5]]) {
          const ring = document.createElementNS("http://www.w3.org/2000/svg", "rect");
          ring.classList.add(className);
          if (pulsing) ring.classList.add("pulsing");
          ring.setAttribute("x", String(box.x - inset));
          ring.setAttribute("y", String(box.y - inset));
          ring.setAttribute("width", String(box.width + inset * 2));
          ring.setAttribute("height", String(box.height + inset * 2));
          ring.setAttribute("rx", String(inset));
          ring.setAttribute("aria-hidden", "true");
          group.appendChild(ring);
        }
      }
    }
  });

  if (selectedOfficial && pageTemplate && values) {
    const pageX = geometry.barX(geometry.selectedIndex) + INLINE_COMPOSITION.pageXOffset;
    pageTemplate.setAttribute("transform", `translate(${pageX - 812.52} 0)`);
    for (const [index, pageRect] of [...pageTemplate.querySelectorAll("rect")].entries()) {
      pageRect.setAttribute("y", String(INLINE_COMPOSITION.barY + (index ? 4 : 0)));
      pageRect.setAttribute("width", String(INLINE_COMPOSITION.pageWidth));
      pageRect.setAttribute("height", String(INLINE_COMPOSITION.barHeight - (index ? 8 : 0)));
    }
    const description = pageTemplate.querySelector("text.cls-66");
    description.setAttribute(
      "transform",
      `translate(${812.52 + INLINE_COMPOSITION.pageWidth - 12} ${INLINE_COMPOSITION.barY + 10})`
    );
    description.style.fontSize = "9px";
    pageTemplate.dataset.inlineOfficialPage = String(selectedOfficial.id);
    updateInlineOfficialPage(pageTemplate);
    compositionContent.appendChild(pageTemplate);
  }

  const scrollComposition = (event) => {
    if (!sliderEnabled) return;
    event.preventDefault();
    event.stopPropagation();
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY)
      ? event.deltaX
      : event.deltaY;
    updateCompositionScroll(cardScrollOffset + delta);
  };
  compositionViewport.addEventListener("wheel", scrollComposition, { passive: false });
  panelRect?.addEventListener("wheel", scrollComposition, { passive: false });
  if (panelProgress && sliderEnabled) {
    d3.select(panelProgress).call(
      d3.drag()
        .on("start", (event) => {
          event.sourceEvent?.stopPropagation();
          panelProgress.style.cursor = "grabbing";
        })
        .on("drag", (event) => {
          updateCompositionScroll(compositionScrollAfterDrag({
            currentOffset: cardScrollOffset,
            deltaX: event.dx,
            maxScroll: geometry.maxScroll,
            thumbTravel,
          }));
        })
        .on("end", () => {
          panelProgress.style.cursor = "grab";
        })
    );
  }
  card.appendChild(compositionViewport);

  const cardTitle = document.createElementNS("http://www.w3.org/2000/svg", "title");
  cardTitle.textContent = `${entity.title}：点击官职翻开详情书页，点击机构书脊收起`;
  card.appendChild(cardTitle);
  d3.select(card)
    .on("click.inline-detail", (event) => event.stopPropagation())
    .on("dblclick.inline-detail", (event) => event.stopPropagation());
  if (titleLabel?.parentElement) {
    titleLabel.parentElement.style.cursor = "zoom-out";
    d3.select(titleLabel.parentElement).on("click.inline-detail-close", (event) => {
      event.preventDefault();
      event.stopPropagation();
      stepRevealBase = null;
      if (stepReveal.value) stepReveal.value = {
        ...stepReveal.value,
        closedCompositionIds: [...new Set([...(stepReveal.value.closedCompositionIds || []), entity.id])],
      };
      expandedDetailId.value = null;
      inlineDetailOfficialId.value = null;
      refreshTemplate();
    });
  }
  if (nodeData?.isGhost) {
    const spine = titleLabel?.parentElement;
    if (spine) styleGhostNode(spine, INLINE_TITLE_POLYGON_BOUNDS, nodeData);
  }
  if (!nodeData?.isGhost && entity.id === selectedId.value) {
    appendSelectedNodeFrame(card, INLINE_TITLE_POLYGON_BOUNDS, titleLabel);
  }
  if (entity.id === observedEntityId() || (!nodeData?.isGhost && isRenamedObserved(entity.id))) {
    appendObservedNodeFrame(card, INLINE_TITLE_POLYGON_BOUNDS);
  }
  else {
    const mark = stepRevealMarks().get(entity.id)
      || (stepCompositionOfficials(entity.id).size ? '编制变化' : null);
    if (mark) appendStepChangeFrame(card, INLINE_TITLE_POLYGON_BOUNDS, mark);
  }
  layer.appendChild(card);
}

function hierarchyTemplates(svg) {
  if (hierarchyTemplateCache.has(svg)) return hierarchyTemplateCache.get(svg);
  const templateText = findTextAt(svg, 763.56, 196.11, 2);
  const templateGroup = templateText?.parentElement?.cloneNode(true);
  const inlineDetailTemplate = templateText?.parentElement?.parentElement?.cloneNode(true);
  const templatePolygonBounds = elementBounds(templateText?.parentElement?.querySelector("polygon"));
  const emperorText = findTextAt(svg, 1141.69, 153.09, 2);
  const emperorRect = [...svg.querySelectorAll("rect")].find(
    (element) => Math.abs(Number(element.getAttribute("x")) - 1128.61) <= 0.1
      && Math.abs(Number(element.getAttribute("y")) - 133.04) <= 0.1
      && Math.abs(Number(element.getAttribute("width")) - 60.84) <= 0.1
      && Math.abs(Number(element.getAttribute("height")) - 28.23) <= 0.1
  );
  if (!templateGroup || !emperorText || !emperorRect || !templatePolygonBounds) return null;

  // 缓存必须保存脱离画板的不可变模板。原节点随后会被状态绑定调整透明度，
  // 若直接缓存引用，下一次局部重绘会把变淡后的样式复制到虚拟分类标题。
  const emperorTextTemplate = emperorText.cloneNode(true);
  const emperorRectTemplate = emperorRect.cloneNode(true);

  // 原稿的“皇帝”只作为横排分类根的样式模板，不在动态机构树中重复显示。
  emperorText.style.display = "none";
  emperorRect.style.display = "none";

  const centerNodes = [...svg.children].filter((element) => {
    if (["defs", "style", "image"].includes(element.tagName.toLowerCase())) return false;
    const bounds = elementBounds(element);
    return bounds
      && bounds.x >= 480
      && bounds.y >= 130
      && bounds.x + bounds.width <= 1835
      && bounds.y + bounds.height <= 885;
  });
  centerNodes.forEach((element) => {
    element.style.display = "none";
  });

  const templates = {
    templateGroup,
    inlineDetailTemplate,
    templatePolygonBounds,
    emperorText: emperorTextTemplate,
    emperorRect: emperorRectTemplate,
  };
  hierarchyTemplateCache.set(svg, templates);
  return templates;
}

// 选中态沿用原书脊轮廓，不额外叠加矩形底色或外围框。
// 层级节点悬停时以自身中心放大一些（CSS 变换，不改节点的 transform 属性，移开即复原）。
// 过渡只在进出悬停的那一下生效：层级动画逐帧改写节点的 transform 属性，若过渡常驻，
// 每一帧位移都会被拖慢追赶，节点就会颤动。悬停期间节点若被移动，放大态跟着新位置即时更新。
// 进出两端的变换写成同一串函数、只有 scale 数值不同：若一端是节点原本的单个 translate，
// 浏览器会把绕中心缩放用的那对平移也一起插值，节点在过渡中途先横移再弹回（移到相邻节点时就是“颤”）。
const NODE_HOVER_SCALE = 1.08;
const NODE_HOVER_MS = 140;
function bindNodeHoverZoom(nodeGroup, bounds) {
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  let hovered = false;
  let settleTimer = null;
  let observer = null;
  const transformAt = (scale) => {
    const base = (nodeGroup.getAttribute("transform") || "")
      .replace(/translate\(\s*([-\d.e]+)[\s,]+([-\d.e]+)\s*\)/g, "translate($1px, $2px)");
    return `${base} translate(${cx}px, ${cy}px) scale(${scale}) translate(${-cx}px, ${-cy}px)`;
  };
  const animateTo = (scale, done) => {
    window.clearTimeout(settleTimer);
    if (!nodeGroup.style.transform) {
      // 起点先落成同结构的 scale(1)，再开过渡，保证只插值缩放
      nodeGroup.style.transition = "";
      nodeGroup.style.transform = transformAt(1);
      nodeGroup.getBoundingClientRect();
    }
    nodeGroup.style.transition = `transform ${NODE_HOVER_MS}ms ease-out`;
    nodeGroup.style.transform = transformAt(scale);
    settleTimer = window.setTimeout(() => {
      nodeGroup.style.transition = "";
      done?.();
    }, NODE_HOVER_MS + 20);
  };
  nodeGroup.addEventListener("mouseenter", () => {
    hovered = true;
    animateTo(NODE_HOVER_SCALE);
    observer ??= new MutationObserver(() => {
      if (!nodeGroup.style.transform) return;
      window.clearTimeout(settleTimer);
      nodeGroup.style.transition = "";
      nodeGroup.style.transform = hovered ? transformAt(NODE_HOVER_SCALE) : "";
    });
    observer.observe(nodeGroup, { attributes: true, attributeFilter: ["transform"] });
  });
  nodeGroup.addEventListener("mouseleave", () => {
    hovered = false;
    animateTo(1, () => {
      if (hovered) return;
      nodeGroup.style.transform = "";
      observer?.disconnect();
    });
  });
}

function appendSelectedNodeFrame(nodeGroup, bounds, label) {
  nodeGroup.classList.add("is-selected-entity");
  nodeGroup.setAttribute("aria-pressed", "true");
  const spine = label?.parentElement?.querySelector("polygon") || nodeGroup.querySelector("polygon");
  if (spine) {
    spine.style.fill = "#d8c5a0";
    spine.style.fillOpacity = "1";
    spine.style.stroke = "#563905";
    spine.style.strokeWidth = "1.8px";
    spine.style.strokeOpacity = "1";
  }
  if (label) {
    // 原稿文字排在透明 polygon 之前；加底色后必须把文字提升到同组最上层。
    label.parentNode.appendChild(label);
    label.style.fill = "#351704";
    label.querySelectorAll("tspan").forEach(span => { span.style.fill = "#351704"; });
    label.style.fontWeight = "600";
  }
}

// 双击观察对象保留独立的朱红外框，不与普通选中混用。
const OBSERVED_FRAME_GAP = 5;
const OBSERVED_FRAME_STROKE = 2.2;
const NODE_VIEWPORT_OUTSET = OBSERVED_FRAME_GAP + OBSERVED_FRAME_STROKE / 2 + 3;

function appendObservedNodeFrame(nodeGroup, bounds) {
  const gap = OBSERVED_FRAME_GAP;
  const box = {
    x: bounds.x - gap,
    y: bounds.y - gap,
    width: bounds.width + gap * 2,
    height: bounds.height + gap * 2,
    rx: 4,
    "pointer-events": "none",
  };
  // 淡朱红底衬在节点之下，外框压在节点之上。
  const glow = svgElement("rect", { ...box, class: "observed-node-glow", fill: "#a23a26", "fill-opacity": 0.1 });
  // 展开编制时基础节点隐藏，观察标记仍要显示在卡片书脊外围。
  glow.style.visibility = "visible";
  nodeGroup.insertBefore(glow, nodeGroup.firstChild);
  const frame = svgElement("rect", {
    ...box,
    style: "visibility: visible",
    class: "observed-node-frame",
    fill: "none",
    stroke: "#a23a26",
    "stroke-width": OBSERVED_FRAME_STROKE,
  });
  nodeGroup.appendChild(frame);
}

function renderDynamicHierarchy(svg) {
  const templates = hierarchyTemplates(svg);
  // 沿革图复用画板导航和左栏，不再把旧层级树画在透明 iframe 后面。
  // 仍调用 hierarchyTemplates 隐藏原设计稿节点，退出沿革态后按原路径重建树。
  if (sansiActive.value) {
    svg.querySelector(".dynamic-tree-viewport")?.remove();
    return;
  }
  if (!templates) return;
  const {
    templateGroup,
    inlineDetailTemplate,
    templatePolygonBounds,
    emperorText,
    emperorRect,
  } = templates;

  currentGhostPlan = stepGhostPlan();
  addObservedAbsentGhost(currentGhostPlan, currentSnapshot.value);
  const forest = categoryForestData(selectedCategory.value);
  if (!forest) return;
  // 比较两截面时按移出边重排兄弟，缩短并理顺移出箭头（无移出边时原样返回）。
  const orderStart = performance.now();
  const diffOrder = orderForMoveEdges(forest);
  // 供验收统计读取（交叉数、总长、偏移、耗时），不参与绘制。
  svg.__diffOrderStats = diffOrder.stats && { ...diffOrder.stats, ms: performance.now() - orderStart };
  const data = diffOrder.root;
  ghostIdsWithMoveArrow = new Set(diffOrder.edges.map(({ ghost }) => ghost.id));
  const root = d3.hierarchy(data);
  const area = { left: mainAreaLeft(), right: sourceMainRight(props.sourcePanelOpen, props.sourcePanelWidth), top: 130 + contentShift(), bottom: headerLayout().compact ? TREE_AREA_BOTTOM_COMPACT : 850 };
  // 变化气泡位于子节点上方；为真实层级之间预留独立空隙，
  // 避免第三层气泡侵入第二层节点的底部区域。
  const depthGap = 150;
  const institutionDepthY = 295 + contentShift();
  const compositionGeometries = new Map();
  for (const node of root.descendants()) {
    if (node.data.isVirtual || node.data.isLayoutRoot) continue;
    // 虚影只标示原位置，编制变化在实体当前所在位置展开，不在虚影旁重复。
    if (node.data.isGhost) continue;
    const id = node.data.id;
    if (id === expandedDetailId.value || stepCompositionOfficials(id).size) {
      compositionGeometries.set(node.data.id, inlineCompositionGeometry(id));
    }
  }
  const compositionFor = (node) => compositionGeometries.get(node.data.id);
  const virtualNodeWidth = (node) => Math.max(
    Number(emperorRect.getAttribute("width")),
    node.data.title.length * 17.14 + 24
  );
  const nodeLeftExtent = (node) => {
    if (node.data.isVirtual) return virtualNodeWidth(node) / 2;
    return compositionFor(node)
      ? Math.abs(compositionFor(node).left)
      : 17;
  };
  const nodeRightExtent = (node) => {
    if (node.data.isVirtual) return virtualNodeWidth(node) / 2;
    return compositionFor(node)
      ? Math.max(17, compositionFor(node).right)
      : 17;
  };
  d3.tree()
    .nodeSize([52, depthGap])
    .separation(hierarchyCardSeparation(root, nodeLeftExtent, nodeRightExtent))(root);
  const hierarchyNodes = root.descendants();

  // 制度组是稳定导航层，必须完整铺在中央区域；下方机构树单独按当前组定位。
  // 不能直接用整棵不对称树的坐标，否则展开某组时会把其他制度组推出画布。
  const areaCenterX = (area.left + area.right) / 2;
  const institutionGroupNodes = (root.children || []).filter(
    (node) => node.data.isInstitutionGroup
  );
  const expandedInstitutionGroupIdSet = new Set(expandedInstitutionGroupIds);
  const expandedInstitutionGroupNodes = institutionGroupNodes.filter(
    (node) => expandedInstitutionGroupIdSet.has(node.data.id)
  );
  const institutionGroupRowX = new Map();
  if (institutionGroupNodes.length) {
    const nodeWidths = institutionGroupNodes.map(virtualNodeWidth);
    const availableGap = institutionGroupNodes.length > 1
      ? ((area.right - area.left) - d3.sum(nodeWidths)) / (institutionGroupNodes.length - 1)
      : 22;
    const groupGap = Math.max(12, Math.min(22, availableGap));
    const rowWidth = d3.sum(nodeWidths) + groupGap * (institutionGroupNodes.length - 1);
    let cursorX = areaCenterX - rowWidth / 2;
    for (const [index, node] of institutionGroupNodes.entries()) {
      const width = nodeWidths[index];
      institutionGroupRowX.set(node.data.id, cursorX + width / 2);
      cursorX += width + groupGap;
    }
  }

  // 空间展开保持制度组及各分支的原始相对位置；超宽内容只通过整体平移浏览。
  const expandedBranchCenterX = new Map();
  let focusedBranchNode = null;
  for (const expandedInstitutionGroupNode of expandedInstitutionGroupNodes) {
    let branchCenterX = institutionGroupRowX.get(expandedInstitutionGroupNode.data.id)
      ?? areaCenterX;
    if (expandedInstitutionGroupNode.descendants().length <= 1) {
      expandedBranchCenterX.set(expandedInstitutionGroupNode.data.id, branchCenterX);
      continue;
    }
    const branchNodes = expandedInstitutionGroupNode.descendants().slice(1);
    const anchorId = expansionAnchorId(
      expandedHierarchyPath,
      spaceAwareExpansion.value || expandedInstitutionGroupNodes.length > 1
    );
    const branchFocus = branchNodes.find((node) => node.data.id === anchorId);
    if (branchFocus) focusedBranchNode = branchFocus;
    const minOffset = d3.min(
      branchNodes,
      (node) => node.x - expandedInstitutionGroupNode.x - nodeLeftExtent(node)
    );
    const maxOffset = d3.max(
      branchNodes,
      (node) => node.x - expandedInstitutionGroupNode.x + nodeRightExtent(node)
    );
    const branchWidth = maxOffset - minOffset;
    const viewportWidth = area.right - area.left;
    if (branchFocus) {
      // 展开大机构时让它仍位于所属制度组正下方；超宽的下级树交给视口拖动，
      // 不能为了塞满画布把父节点漂到相邻制度组下面。
      branchCenterX = anchorBranchToGroup(
        branchCenterX,
        expandedInstitutionGroupNode.x,
        branchFocus.x
      );
    } else if (expandedInstitutionGroupNodes.length === 1) {
      branchCenterX = branchWidth <= viewportWidth
        ? Math.max(
          area.left - minOffset,
          Math.min(area.right - maxOffset, branchCenterX)
        )
        : areaCenterX - (minOffset + maxOffset) / 2;
    }
    expandedBranchCenterX.set(expandedInstitutionGroupNode.data.id, branchCenterX);
  }

  const clipId = "dynamic-tree-viewport-clip";
  const clipPath = document.createElementNS("http://www.w3.org/2000/svg", "clipPath");
  clipPath.id = clipId;
  const clipRect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  clipRect.setAttribute("x", String(area.left));
  clipRect.setAttribute("y", String(area.top));
  clipRect.setAttribute("width", String(area.right - area.left));
  clipRect.setAttribute("height", String(area.bottom - area.top));
  clipPath.appendChild(clipRect);
  const defs = svg.querySelector("defs");
  defs?.appendChild(clipPath);

  const nodeLabelClipId = "dynamic-tree-node-label-clip";
  const nodeLabelClipPath = document.createElementNS("http://www.w3.org/2000/svg", "clipPath");
  nodeLabelClipPath.id = nodeLabelClipId;
  nodeLabelClipPath.setAttribute("clipPathUnits", "userSpaceOnUse");
  const nodeLabelClipRect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  nodeLabelClipRect.setAttribute("x", String(templatePolygonBounds.x + 3));
  nodeLabelClipRect.setAttribute("y", String(templatePolygonBounds.y + 2));
  nodeLabelClipRect.setAttribute("width", String(templatePolygonBounds.width - 6));
  nodeLabelClipRect.setAttribute("height", String(templatePolygonBounds.height - 4));
  nodeLabelClipPath.appendChild(nodeLabelClipRect);
  defs?.appendChild(nodeLabelClipPath);

  const viewport = document.createElementNS("http://www.w3.org/2000/svg", "g");
  viewport.classList.add("dynamic-tree-viewport");
  viewport.setAttribute("clip-path", `url(#${clipId})`);
  const dragSurface = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  dragSurface.setAttribute("x", String(area.left));
  dragSurface.setAttribute("y", String(area.top));
  dragSurface.setAttribute("width", String(area.right - area.left));
  dragSurface.setAttribute("height", String(area.bottom - area.top));
  dragSurface.setAttribute("fill", "transparent");
  dragSurface.style.cursor = "grab";
  viewport.appendChild(dragSurface);

  // Keep the fade in viewport coordinates while the tree pans beneath it.
  // Alpha masking reveals the existing paper texture on both sidebar edges.
  const fadeWidth = Math.min(8, (area.right - area.left) / 4);
  const gradient = document.createElementNS("http://www.w3.org/2000/svg", "linearGradient");
  gradient.id = "dynamic-tree-edge-gradient";
  gradient.setAttribute("data-tree-fade-def", "");
  gradient.setAttribute("gradientUnits", "userSpaceOnUse");
  gradient.setAttribute("x1", String(area.left));
  gradient.setAttribute("x2", String(area.right));
  const edgeRatio = fadeWidth / (area.right - area.left);
  for (const [offset, opacity] of [[0, 0], [edgeRatio, 1], [1 - edgeRatio, 1], [1, 0]]) {
    const stop = document.createElementNS("http://www.w3.org/2000/svg", "stop");
    stop.setAttribute("offset", String(offset));
    stop.setAttribute("stop-color", "white");
    stop.setAttribute("stop-opacity", String(opacity));
    gradient.appendChild(stop);
  }
  const edgeMask = document.createElementNS("http://www.w3.org/2000/svg", "mask");
  edgeMask.id = "dynamic-tree-edge-mask";
  edgeMask.setAttribute("data-tree-fade-def", "");
  edgeMask.setAttribute("maskUnits", "userSpaceOnUse");
  edgeMask.setAttribute("maskContentUnits", "userSpaceOnUse");
  edgeMask.style.maskType = "alpha";
  const fadeRect = clipRect.cloneNode();
  for (const attribute of ["x", "y", "width", "height"]) {
    edgeMask.setAttribute(attribute, clipRect.getAttribute(attribute));
  }
  fadeRect.setAttribute("fill", "url(#dynamic-tree-edge-gradient)");
  edgeMask.appendChild(fadeRect);
  defs?.append(gradient, edgeMask);
  const fadedContent = document.createElementNS("http://www.w3.org/2000/svg", "g");
  fadedContent.setAttribute("mask", "url(#dynamic-tree-edge-mask)");
  viewport.appendChild(fadedContent);
  const layer = document.createElementNS("http://www.w3.org/2000/svg", "g");
  layer.classList.add("dynamic-tree-layer");
  fadedContent.appendChild(layer);

  const nodeVerticalOffsets = (node) => {
    if (node.data.isVirtual) {
      const height = Number(emperorRect.getAttribute("height"));
      return { top: -height / 2, bottom: height / 2 };
    }
    return {
      top: compositionFor(node)
        ? INLINE_DETAIL_BOUNDS.top
        : templatePolygonBounds.y - 196.11,
      bottom: compositionFor(node)
        ? INLINE_DETAIL_BOUNDS.bottom
        : templatePolygonBounds.y + templatePolygonBounds.height - 196.11,
    };
  };
  const noVirtualNodeY = new Map();
  if (!showVirtualNodes.value) {
    for (const node of hierarchyNodes) {
      if (!node.parent) {
        noVirtualNodeY.set(node, (147.15 + contentShift()));
        continue;
      }
      const parentY = noVirtualNodeY.get(node.parent) ?? (147.15 + contentShift());
      const parentOffsets = nodeVerticalOffsets(node.parent);
      const childOffsets = nodeVerticalOffsets(node);
      noVirtualNodeY.set(node, nextHierarchyLayerY(
        parentY,
        parentOffsets.bottom,
        childOffsets.top,
        24,
      ));
    }
  }

  // 制度组是新增的一层导航，不能再完整占用旧树的一层高度。
  // 一级机构贴近制度组，后续真实上下级仍沿用设计稿的层间距。
  // 下属虚拟分组只是矮横框：它与上级、与组内机构之间都按真实层级
  // 相同的净空紧贴排布，不再各占一整层层高。
  const realLayerClearance = depthGap - templatePolygonBounds.height;
  const layerYCache = new Map();
  const hierarchyLayerY = (node) => {
    if (layerYCache.has(node)) return layerYCache.get(node);
    let y;
    if (!showVirtualNodes.value) y = noVirtualNodeY.get(node) ?? (147.15 + contentShift());
    else if (node.depth === 0) y = (147.15 + contentShift());
    else if (node.depth === 1) y = 221.11 + contentShift();
    else if (node.depth === 2) y = institutionDepthY;
    else if (node.data.isSubordinateGroup || node.parent.data.isSubordinateGroup) {
      y = nextHierarchyLayerY(
        hierarchyLayerY(node.parent),
        nodeVerticalOffsets(node.parent).bottom,
        nodeVerticalOffsets(node).top,
        realLayerClearance,
      );
    } else y = hierarchyLayerY(node.parent) + depthGap;
    layerYCache.set(node, y);
    return y;
  };

  const nodeLayout = new Map(hierarchyNodes.map((node) => {
    let x;
    if (node.depth === 0) {
      x = areaCenterX;
    } else if (node.data.isInstitutionGroup) {
      x = institutionGroupRowX.get(node.data.id) ?? areaCenterX;
    } else {
      const institutionGroupAncestor = node.ancestors().find(
        (ancestor) => expandedInstitutionGroupIdSet.has(ancestor.data.id)
      );
      x = institutionGroupAncestor
        ? (expandedBranchCenterX.get(institutionGroupAncestor.data.id) ?? areaCenterX)
        + node.x - institutionGroupAncestor.x
        : areaCenterX + node.x - root.x;
    }
    const y = hierarchyLayerY(node);
    if (node.data.isVirtual) {
      const width = virtualNodeWidth(node);
      const height = Number(emperorRect.getAttribute("height"));
      return [node, { x, y, top: y - height / 2, bottom: y + height / 2, width, height }];
    }
    return [node, {
      x,
      y,
      left: x + (
        compositionFor(node)
          ? compositionFor(node).left
          : -17
      ),
      right: x + (
        compositionFor(node) ? compositionFor(node).right : 17
      ),
      top: y + (
        compositionFor(node)
          ? INLINE_DETAIL_BOUNDS.top
          : templatePolygonBounds.y - 196.11
      ),
      bottom: y + (
        compositionFor(node)
          ? INLINE_DETAIL_BOUNDS.bottom
          : templatePolygonBounds.y + templatePolygonBounds.height - 196.11
      ),
    }];
  }));

  // 碰撞与绘制共用折线路由，防止只避让节点，却把另一组的线压进空隙。
  // 中央到各制度组的公共总线不属于单组占位；组内连线随整组一起移动。
  const linksFromNode = (node) => {
    if (!node.children?.length || node.data.isLayoutRoot) return [];
    const source = nodeLayout.get(node);
    const targets = node.children.map((child) => nodeLayout.get(child));
    if (node.data.isVirtual) {
      const busY = virtualBusY(
        source.bottom, Math.min(...targets.map((target) => target.top)), node.depth,
      );
      const [left, right] = virtualBusRange(source.x, targets.map((target) => target.x));
      // 虚拟分组（如三司下的“勾院与帐籍审核”）不是真实上级：落到各下级的竖段按最近的真实祖先绑定关系，可点看依据
      let ancestor = node.parent;
      while (ancestor?.data.isVirtual) ancestor = ancestor.parent;
      const realParentId = ancestor && !ancestor.data.isLayoutRoot ? ancestor.data.id : null;
      return [
        { points: [[source.x, source.bottom], [source.x, busY]] },
        { points: [[left, busY], [right, busY]] },
        ...targets.map((target, index) => ({
          points: [[target.x, busY], [target.x, target.top]],
          relation: realParentId != null ? { sourceId: realParentId, targetId: node.children[index].data.id } : null,
        })),
      ];
    }
    return targets.map((target, index) => {
      const middleY = (source.bottom + target.top) / 2;
      return {
        points: [
          [source.x, source.bottom], [source.x, middleY],
          [target.x, middleY], [target.x, target.top],
        ],
        endpoints: { sourceId: node.data.id, targetId: node.children[index].data.id },
      };
    });
  };
  const indicatorGeometryByNode = new Map(hierarchyNodes.map((node) => (
    [node, hierarchyChangeIndicatorGeometry(node)]
  )));

  // 虚拟节点开启时按制度组打包；关闭后则直接按真实根机构打包。
  // 两种模式都必须让整条分支一起平移，否则点击展开真实机构后，各根分支
  // 仍可能互相覆盖。占位按实际高度分段，不把最深层宽度扩成整高矩形。
  const packingBranchNodes = hierarchyPackingBranches(
    root.children,
    showVirtualNodes.value,
  );
  if (packingBranchNodes.length > 1) {
    const branches = packingBranchNodes
      .map((branchNode) => {
        const branchNodes = branchNode.descendants();
        const bounds = [];
        for (const node of branchNodes) {
          const layout = nodeLayout.get(node);
          bounds.push({
            left: layout.left ?? layout.x - (layout.width || 34) / 2,
            right: layout.right ?? layout.x + (layout.width || 34) / 2,
            top: layout.top,
            bottom: layout.bottom,
          });
          const indicator = indicatorGeometryByNode.get(node)?.layout;
          if (indicator) {
            const top = node.data.isVirtual
              ? layout.top
              : layout.y + templatePolygonBounds.y - 196.11;
            bounds.push({
              left: layout.x - indicator.width / 2,
              right: layout.x + indicator.width / 2,
              top: top - indicator.height - 2,
              bottom: top - 2,
            });
          }
          for (const { points } of linksFromNode(node)) {
            for (let index = 1; index < points.length; index += 1) {
              const [a, b] = [points[index - 1], points[index]];
              bounds.push({
                left: Math.min(a[0], b[0]), right: Math.max(a[0], b[0]),
                top: Math.min(a[1], b[1]), bottom: Math.max(a[1], b[1]),
              });
            }
          }
        }
        return { id: branchNode.data.id, bounds };
      });
    const packedBranches = pushOverlappingBranches(branches, 24);
    const groupById = new Map(
      packingBranchNodes.map((node) => [node.data.id, node]),
    );
    const shiftLayout = (layout, delta) => {
      if (!layout || !delta) return;
      layout.x += delta;
      if (layout.left != null) layout.left += delta;
      if (layout.right != null) layout.right += delta;
    };
    for (const { id, offset: delta } of packedBranches) {
      const group = groupById.get(id);
      if (!group) continue;
      if (!delta) continue;
      group.descendants().forEach((node) => {
        shiftLayout(nodeLayout.get(node), delta);
      });
    }
  }

  if (!spaceAwareExpansion.value && focusedBranchNode?.children?.length) {
    const descendantLayouts = focusedBranchNode.descendants()
      .slice(1)
      .map((node) => nodeLayout.get(node));
    const descendantLeft = d3.min(
      descendantLayouts,
      (layout) => layout.left ?? layout.x - (layout.width || 34) / 2
    );
    const descendantRight = d3.max(
      descendantLayouts,
      (layout) => layout.right ?? layout.x + (layout.width || 34) / 2
    );
    const descendantShift = fitRangeShift(
      descendantLeft,
      descendantRight,
      area.left + 18,
      area.right - 18
    );
    if (descendantShift) {
      descendantLayouts.forEach((layout) => {
        layout.x += descendantShift;
        if (layout.left != null) layout.left += descendantShift;
        if (layout.right != null) layout.right += descendantShift;
      });
    }
  }

  // 视口边缘按观察红框的真实外沿计算，并留 3px 间隙，避免与裁剪边界重合。
  const nodeStrokeOutset = NODE_VIEWPORT_OUTSET;
  const horizontalBounds = [...nodeLayout.values()].map((layout) => ({
    left: (layout.left ?? layout.x - (layout.width || 34) / 2) - nodeStrokeOutset,
    right: (layout.right ?? layout.x + (layout.width || 34) / 2) + nodeStrokeOutset,
  }));
  const contentLeft = d3.min(horizontalBounds, (bounds) => bounds.left) ?? area.left;
  const contentRight = d3.max(horizontalBounds, (bounds) => bounds.right) ?? area.right;
  const contentWidth = contentRight - contentLeft;
  const viewportWidth = area.right - area.left;
  let { minPan, maxPan } = hierarchyPanBounds(
    contentLeft, contentRight, area.left, area.right,
  );
  // 左栏折起后视口变宽：放得下的树在视口里居中，不再只做最小纠偏而贴在原位置
  if (leftColumnFolded() && contentWidth <= viewportWidth) {
    minPan = maxPan = (area.left + area.right) / 2 - (contentLeft + contentRight) / 2;
  }
  const contentTop = (d3.min([...nodeLayout.values()], (layout) => layout.top) ?? area.top) - NODE_VIEWPORT_OUTSET;
  const contentBottom = (d3.max([...nodeLayout.values()], (layout) => layout.bottom) ?? area.bottom) + NODE_VIEWPORT_OUTSET;
  const contentHeight = contentBottom - contentTop;
  const viewportHeight = area.bottom - area.top;
  const { minPan: minPanY, maxPan: maxPanY } = hierarchyPanBounds(
    contentTop, contentBottom, area.top, area.bottom,
  );
  const panControls = document.createElementNS("http://www.w3.org/2000/svg", "g");
  panControls.classList.add("dynamic-tree-pan-controls");
  viewport.appendChild(panControls);
  const makePanRect = (className, attributes) => {
    const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    rect.classList.add(className, "dynamic-tree-scroll-control");
    Object.entries(attributes).forEach(([name, value]) => rect.setAttribute(name, String(value)));
    panControls.appendChild(rect);
    return rect;
  };
  let horizontalTrack = null;
  let horizontalThumb = null;
  let horizontalHitArea = null;
  if (contentWidth > viewportWidth) {
    horizontalHitArea = makePanRect("dynamic-tree-scroll-hit-horizontal", {
      x: area.left,
      y: area.bottom - 13,
      width: viewportWidth,
      height: 13,
      fill: "transparent",
    });
    horizontalTrack = makePanRect("dynamic-tree-scroll-track-horizontal", {
      x: area.left,
      y: area.bottom - 6,
      width: viewportWidth,
      height: 1.5,
      rx: 0.75,
      fill: "#563905",
      opacity: 0.2,
    });
    horizontalTrack.style.pointerEvents = "none";
    horizontalThumb = makePanRect("dynamic-tree-scroll-thumb-horizontal", {
      x: area.left,
      y: area.bottom - 7.4,
      width: 42,
      height: 4.2,
      rx: 2.1,
      fill: "#563905",
      opacity: 0.7,
    });
    horizontalHitArea.style.cursor = "ew-resize";
    horizontalThumb.style.cursor = "grab";
  }
  let verticalTrack = null;
  let verticalThumb = null;
  let verticalHitArea = null;
  if (contentHeight > viewportHeight) {
    verticalHitArea = makePanRect("dynamic-tree-scroll-hit-vertical", {
      x: area.right - 13,
      y: area.top,
      width: 13,
      height: viewportHeight,
      fill: "transparent",
    });
    verticalTrack = makePanRect("dynamic-tree-scroll-track-vertical", {
      x: area.right - 6,
      y: area.top,
      width: 1.5,
      height: viewportHeight,
      rx: 0.75,
      fill: "#563905",
      opacity: 0.2,
    });
    verticalTrack.style.pointerEvents = "none";
    verticalThumb = makePanRect("dynamic-tree-scroll-thumb-vertical", {
      x: area.right - 7.4,
      y: area.top,
      width: 4.2,
      height: 42,
      rx: 2.1,
      fill: "#563905",
      opacity: 0.7,
    });
    verticalHitArea.style.cursor = "ns-resize";
    verticalThumb.style.cursor = "grab";
  }
  const updatePanControls = () => {
    if (horizontalThumb) {
      const geometry = panScrollbarGeometry({
        viewportSize: viewportWidth,
        contentSize: contentWidth,
        minPan,
        maxPan,
        currentPan: hierarchyPanX,
      });
      horizontalThumb.setAttribute("x", String(area.left + geometry.thumbOffset));
      horizontalThumb.setAttribute("width", String(geometry.thumbSize));
    }
    if (verticalThumb) {
      const geometry = panScrollbarGeometry({
        viewportSize: viewportHeight,
        contentSize: contentHeight,
        minPan: minPanY,
        maxPan: maxPanY,
        currentPan: hierarchyPanY,
      });
      verticalThumb.setAttribute("y", String(area.top + geometry.thumbOffset));
      verticalThumb.setAttribute("height", String(geometry.thumbSize));
    }
  };
  const applyHierarchyPan = (nextPanX, nextPanY = hierarchyPanY) => {
    // 切年过渡必须沿用切换前的画布偏移。新年份的内容范围不同，
    // 如果此处立即按新范围 clamp，会在正式节点生成的瞬间把整棵树
    // 向上/向下推一段距离，过渡层随后只能表现为“最后一帧跳动”。
    // 过渡结束后 hierarchyPanTransitionOverride 已清空，用户拖拽和
    // 滚轮仍然走正常边界裁剪。
    if (hierarchyPanTransitionOverride) {
      hierarchyPanX = nextPanX;
      hierarchyPanY = nextPanY;
    } else {
      hierarchyPanX = Math.max(minPan, Math.min(maxPan, nextPanX));
      hierarchyPanY = Math.max(minPanY, Math.min(maxPanY, nextPanY));
    }
    layer.setAttribute("transform", `translate(${hierarchyPanX} ${hierarchyPanY})`);
    // Fade only once actual content crosses this side of the clipping boundary.
    // Ramp with overflow so a fully visible node never fades just for being near it.
    const leftOverflow = Math.max(0, area.left - (contentLeft + hierarchyPanX));
    const rightOverflow = Math.max(0, contentRight + hierarchyPanX - area.right);
    gradient.firstElementChild.setAttribute("stop-opacity", String(1 - Math.min(1, leftOverflow / fadeWidth)));
    gradient.lastElementChild.setAttribute("stop-opacity", String(1 - Math.min(1, rightOverflow / fadeWidth)));
    updatePanControls();
  };
  // 供键盘左右键平移使用；每次重绘都会以最新的边界重新挂载。
  svg.__panHierarchyBy = (dx) => applyHierarchyPan(hierarchyPanX + dx, hierarchyPanY);
  if (horizontalHitArea && horizontalThumb) {
    d3.select(horizontalHitArea).on("click.tree-scroll", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const geometry = panScrollbarGeometry({
        viewportSize: viewportWidth,
        contentSize: contentWidth,
        minPan,
        maxPan,
        currentPan: hierarchyPanX,
      });
      const [pointerX] = d3.pointer(event, viewport);
      const offset = pointerX - area.left - geometry.thumbSize / 2;
      applyHierarchyPan(
        panFromScrollbarOffset(offset, geometry.thumbTravel, minPan, maxPan),
        hierarchyPanY
      );
    });
    d3.select(horizontalThumb).call(
      d3.drag()
        .on("start", (event) => {
          event.sourceEvent?.stopPropagation();
          horizontalThumb.style.cursor = "grabbing";
        })
        .on("drag", (event) => {
          const geometry = panScrollbarGeometry({
            viewportSize: viewportWidth,
            contentSize: contentWidth,
            minPan,
            maxPan,
            currentPan: hierarchyPanX,
          });
          applyHierarchyPan(
            panFromScrollbarOffset(
              geometry.thumbOffset + event.dx,
              geometry.thumbTravel,
              minPan,
              maxPan
            ),
            hierarchyPanY
          );
        })
        .on("end", () => {
          horizontalThumb.style.cursor = "grab";
        })
    );
  }
  if (verticalHitArea && verticalThumb) {
    d3.select(verticalHitArea).on("click.tree-scroll", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const geometry = panScrollbarGeometry({
        viewportSize: viewportHeight,
        contentSize: contentHeight,
        minPan: minPanY,
        maxPan: maxPanY,
        currentPan: hierarchyPanY,
      });
      const [, pointerY] = d3.pointer(event, viewport);
      const offset = pointerY - area.top - geometry.thumbSize / 2;
      applyHierarchyPan(
        hierarchyPanX,
        panFromScrollbarOffset(offset, geometry.thumbTravel, minPanY, maxPanY)
      );
    });
    d3.select(verticalThumb).call(
      d3.drag()
        .on("start", (event) => {
          event.sourceEvent?.stopPropagation();
          verticalThumb.style.cursor = "grabbing";
        })
        .on("drag", (event) => {
          const geometry = panScrollbarGeometry({
            viewportSize: viewportHeight,
            contentSize: contentHeight,
            minPan: minPanY,
            maxPan: maxPanY,
            currentPan: hierarchyPanY,
          });
          applyHierarchyPan(
            hierarchyPanX,
            panFromScrollbarOffset(
              geometry.thumbOffset + event.dy,
              geometry.thumbTravel,
              minPanY,
              maxPanY
            )
          );
        })
        .on("end", () => {
          verticalThumb.style.cursor = "grab";
        })
    );
  }
  const panOverride = hierarchyPanTransitionOverride;
  let nextPanX = panOverride?.x ?? hierarchyPanX;
  let nextPanY = panOverride?.y ?? hierarchyPanY;
  if (!panOverride && hierarchyPanFocusId != null) {
    const focusNode = hierarchyNodes.find((node) => (
      node.data.id === hierarchyPanFocusId
    ));
    if (focusNode) {
      const focusLayout = nodeLayout.get(focusNode);
      if (focusLayout) {
        nextPanX = focusPanToCenter(
          focusLayout.x,
          (area.left + area.right) / 2,
          minPan,
          maxPan,
        );
      }
    }
    hierarchyPanFocusId = null;
  }
  const expandedLayout = nodeLayout.get(
    hierarchyNodes.find((node) => (
      !node.data.isVirtual && node.data.id === expandedDetailId.value
    ))
  );
  if (expandedLayout && !panOverride) {
    const detailLeft = expandedLayout.left + nextPanX;
    const detailRight = expandedLayout.right + nextPanX;
    const detailTop = expandedLayout.top + nextPanY;
    const detailBottom = expandedLayout.bottom + nextPanY;
    if (detailLeft < area.left) nextPanX += area.left - detailLeft;
    if (detailRight > area.right) nextPanX -= detailRight - area.right;
    if (detailTop < area.top) nextPanY += area.top - detailTop;
    if (detailBottom > area.bottom) nextPanY -= detailBottom - area.bottom;
  }
  applyHierarchyPan(nextPanX, nextPanY);

  d3.select(viewport)
    .call(d3.drag()
      .filter((event) => (
        !event.target.closest?.(".dynamic-tree-node")
        && !event.target.closest?.(".dynamic-tree-scroll-control")
        && !event.target.closest?.(".step-ghost-move")
      ))
      .on("start", () => {
        dragSurface.style.cursor = "grabbing";
      })
      .on("drag", (event) => {
        applyHierarchyPan(hierarchyPanX + event.dx, hierarchyPanY + event.dy);
      })
      .on("end", () => {
        dragSurface.style.cursor = "grab";
      }))
    .on("wheel.tree-pan", (event) => {
      const horizontalGesture = isHorizontalWheelGesture(event);
      if (horizontalGesture) {
        event.preventDefault();
        event.stopPropagation();
      }
      if (event.ctrlKey) return;
      if (contentWidth <= viewportWidth && contentHeight <= viewportHeight) return;
      event.preventDefault();
      event.stopPropagation();
      if (contentHeight > viewportHeight && !event.shiftKey && Math.abs(event.deltaY) >= Math.abs(event.deltaX)) {
        applyHierarchyPan(hierarchyPanX, hierarchyPanY - event.deltaY);
      } else {
        const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
        applyHierarchyPan(hierarchyPanX - delta, hierarchyPanY);
      }
    }, { passive: false });

  // 当年截面里的上下级关系，按“上级:下级”查找，供连线点选查看依据。
  const snapshotEdgeByPair = new Map((currentSnapshot.value?.hierarchyEdges || [])
    .map((edge) => [`${edge.parent}:${edge.child}`, edge]));
  const appendLink = (points, endpoints = null, rawPoints = null, relation = endpoints) => {
    const polyline = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
    polyline.setAttribute("class", "cls-26 dynamic-tree-link");
    polyline.setAttribute("points", points);
    if (endpoints) {
      polyline.dataset.sourceEntityId = String(endpoints.sourceId);
      polyline.dataset.targetEntityId = String(endpoints.targetId);
    }
    polyline.style.pointerEvents = "none";
    const selectedLink = hierarchySelectedLink.value;
    if (relation && selectedLink?.parentId === relation.sourceId && selectedLink?.childId === relation.targetId) {
      polyline.classList.add("is-selected-relation");
      polyline.style.stroke = "#563905";
      polyline.style.strokeWidth = "2.4px";
    }
    layer.appendChild(polyline);
    const edge = relation ? snapshotEdgeByPair.get(`${relation.sourceId}:${relation.targetId}`) : null;
    if (edge && rawPoints?.length >= 2) appendLinkHitArea(layer, polyline, rawPoints.slice(-2), edge);
  };

  // 平移后重新计算同一套路由，节点与所有连线端点保持同步。
  for (const node of hierarchyNodes) {
    for (const { points, endpoints, relation } of linksFromNode(node)) {
      appendLink(points.map((point) => point.join(",")).join(" "), endpoints, points, relation ?? endpoints ?? null);
    }
  }

  const expandedDetailNodes = [];
  const stepMarks = stepRevealMarks();
  for (const node of hierarchyNodes) {
    if (node.data.isLayoutRoot) continue;
    const layout = nodeLayout.get(node);
    const nodeGroup = node.data.isVirtual
      ? document.createElementNS("http://www.w3.org/2000/svg", "g")
      : templateGroup.cloneNode(true);
    nodeGroup.classList.add("dynamic-tree-node");
    nodeGroup.dataset.layoutId = String(node.data.id);
    if (reparentLayoutProposal.value?.childId === node.data.id) nodeGroup.classList.add("hierarchy-drop-preview");
    nodeGroup.setAttribute("role", "button");
    nodeGroup.setAttribute("tabindex", "0");
    if (!node.data.isVirtual && !node.data.isGhost) nodeGroup.dataset.entityId = String(node.data.id);
    if (node.data.isVirtual) {
      nodeGroup.dataset.virtualRole = node.data.isInstitutionGroup
        ? "institution-group"
        : node.data.isSubordinateGroup
          ? "subordinate-group"
          : "category-root";
      nodeGroup.setAttribute("aria-label", `${node.data.title}，${node.data.childCount}项`);
      const rootRect = emperorRect.cloneNode(true);
      rootRect.style.removeProperty("display");
      rootRect.setAttribute("x", String(-layout.width / 2));
      rootRect.setAttribute("y", String(-layout.height / 2));
      rootRect.setAttribute("width", String(layout.width));
      rootRect.setAttribute("height", String(layout.height));
      rootRect.removeAttribute("opacity");
      rootRect.style.removeProperty("opacity");
      const rootLabel = emperorText.cloneNode(true);
      rootLabel.style.removeProperty("display");
      rootLabel.removeAttribute("opacity");
      rootLabel.style.removeProperty("opacity");
      rootLabel.removeAttribute("transform");
      rootLabel.setAttribute("x", "0");
      rootLabel.setAttribute("y", "0");
      rootLabel.setAttribute("text-anchor", "middle");
      rootLabel.setAttribute("dominant-baseline", "central");
      setText(rootLabel, node.data.title);
      if (node.data.isInstitutionGroup) rootRect.setAttribute("opacity", "0.82");
      nodeGroup.append(rootRect, rootLabel);
      nodeGroup.setAttribute("transform", `translate(${layout.x} ${layout.y})`);
    } else {
      nodeGroup.setAttribute("transform", `translate(${layout.x - 763.56} ${layout.y - 196.11})`);
    }
    const label = nodeGroup.querySelector("text");
    const hiddenCount = node.data.hiddenCount || 0;
    if (!node.data.isVirtual) setText(label, node.data.title);
    if (label && !node.data.isVirtual && !node.data.isGhost) label.dataset.entityId = String(node.data.id);
    const isExpanded = node.data.isInstitutionGroup
      ? expandedInstitutionGroupIds.includes(node.data.id)
      : node.data.isSubordinateGroup
        ? expandedSubordinateGroupIds.includes(node.data.id)
        : node.data.isVirtual
          ? !collapsedHierarchyIds.has(node.data.id)
          : expandedHierarchyPath.includes(node.data.id);
    if (!node.data.isVirtual && node.data.id !== selectedId.value && !isExpanded) {
      nodeGroup.querySelector("g.cls-81")?.remove();
    }
    layer.appendChild(nodeGroup);

    const polygonBounds = node.data.isVirtual ? null : templatePolygonBounds;
    const hitBounds = node.data.isVirtual
      ? { x: -layout.width / 2, y: -layout.height / 2, width: layout.width, height: layout.height }
      : polygonBounds;
    if (hitBounds) {
      const hitArea = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      hitArea.classList.add("dynamic-tree-node-hit-area");
      hitArea.setAttribute("x", String(hitBounds.x));
      hitArea.setAttribute("y", String(hitBounds.y));
      hitArea.setAttribute("width", String(hitBounds.width));
      hitArea.setAttribute("height", String(hitBounds.height));
      hitArea.setAttribute("fill", "transparent");
      hitArea.setAttribute("pointer-events", "all");
      hitArea.setAttribute("aria-hidden", "true");
      nodeGroup.insertBefore(hitArea, nodeGroup.firstChild);
      if (!node.data.isGhost) bindNodeHoverZoom(nodeGroup, hitBounds);
    }
    if (hitBounds && (node.data.id === observedNodeId() || (!node.data.isGhost && isRenamedObserved(node.data.id)))) {
      appendObservedNodeFrame(nodeGroup, hitBounds);
    }
    else if (hitBounds && stepMarks.has(node.data.id)) appendStepChangeFrame(nodeGroup, hitBounds, stepMarks.get(node.data.id));
    if (!node.data.isVirtual && !node.data.isGhost && hitBounds) {
      nodeGroup.setAttribute("aria-pressed", String(node.data.id === selectedId.value));
      // 选着一条上下级连线时不再突出某个机构，免得把关系详情误读成该机构的详情
      if (node.data.id === selectedId.value && !hierarchySelectedLink.value && !stripSelectedRelation.value) appendSelectedNodeFrame(nodeGroup, hitBounds, label);
    }
    if (!node.data.isVirtual) fitDynamicNodeLabel(label, node.data.title, polygonBounds);
    if (compositionFor(node)) {
      expandedDetailNodes.push(node);
      // 详情 SVG 自带同一根书脊，隐藏基础节点以免两层描边和文字叠在一起。
      nodeGroup.style.visibility = "hidden";
    }
    if (label && polygonBounds) {
      const labelClipGroup = document.createElementNS("http://www.w3.org/2000/svg", "g");
      labelClipGroup.setAttribute("clip-path", `url(#${nodeLabelClipId})`);
      label.parentNode.insertBefore(labelClipGroup, label);
      labelClipGroup.appendChild(label);
    }
    if (!node.data.isVirtual && polygonBounds && hiddenCount > 0) {
      const bounds = polygonBounds;
      const barCount = Math.min(5, Math.max(1, Math.ceil(Math.log2(hiddenCount + 1))));
      for (let index = 0; index < barCount; index += 1) {
        const bar = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        bar.setAttribute("x", String(bounds.x + 1));
        bar.setAttribute("y", String(bounds.y + bounds.height - 4 - index * 3));
        bar.setAttribute("width", String(bounds.width - 2));
        bar.setAttribute("height", "1.8");
        bar.setAttribute("fill", "#563905");
        bar.setAttribute("opacity", ".55");
        nodeGroup.appendChild(bar);
      }
    }
    const parentStatus = !node.data.isGhost && !node.data.isVirtual ? parentStatusMark(node.data.id) : null;
    if (hitBounds && parentStatus) appendParentStatusMark(nodeGroup, hitBounds, node.data, parentStatus);
    const renamedFromId = !node.data.isGhost && !node.data.isVirtual ? stepRenamedFrom(node.data.id) : null;
    if (hitBounds && renamedFromId != null) appendRenameMark(nodeGroup, hitBounds, node.data, renamedFromId, parentStatus ? 1 : 0);
    if (node.data.isGhost) {
      // 撤去的对象仍可核对详情，不因此清除本步变化或伪造当前编制。
      styleGhostNode(nodeGroup, hitBounds, node.data);
      nodeGroup.style.pointerEvents = "auto";
      nodeGroup.style.cursor = "pointer";
      nodeGroup.setAttribute("role", "button");
      nodeGroup.setAttribute("tabindex", "0");
      const inspectGhost = (event) => {
        event.preventDefault();
        event.stopPropagation();
        ghostDetailSelection.value = { id: node.data.ghostOf, moment: currentSnapshot.value?.moment };
        selectedId.value = node.data.ghostOf;
        changeTrackGroup.value = null;
        hierarchyReturnNotice.value = null;
        detailPanelScrollOffset = 0;
        refreshTemplate();
      };
      d3.select(nodeGroup).on("click.ghost-detail", (event) => {
        event.preventDefault();
        event.stopPropagation();
        queueGhostNodeClick(node.data, () => inspectGhost(event));
      }).on("dblclick.ghost-detail", (event) => {
        event.preventDefault();
        event.stopPropagation();
      })
        .on("keydown.ghost-detail", (event) => {
          if (event.key === "Enter" || event.key === " ") inspectGhost(event);
        });
      if (node.data.ghostOf === observedEntityId()) {
        appendObservedNodeFrame(nodeGroup, hitBounds);
        appendNodeChangeIndicator(nodeGroup, node, hitBounds, indicatorGeometryByNode.get(node));
      }
      continue;
    }
    appendNodeChangeIndicator(nodeGroup, node, hitBounds, indicatorGeometryByNode.get(node));
    // 点击其他节点时会同步重绘，早于 selectedId 的 watch 清除标记，所以这里同时校验当前选中。
    if (
      !node.data.isVirtual
      && polygonBounds
      && node.data.id === jumpHighlightId.value
      && selectedId.value === jumpHighlightId.value
    ) {
      const pulsing = performance.now() - jumpHighlightStartedAt < JUMP_HIGHLIGHT_PULSE_MS;
      // 外圈半透明光晕 + 内圈实线外框，缩小显示时仍能一眼看出跳转目标。
      for (const [className, inset] of [["jump-highlight-halo", 7], ["jump-highlight-ring", 3.5]]) {
        const ring = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        ring.classList.add(className);
        if (pulsing) ring.classList.add("pulsing");
        ring.setAttribute("x", String(polygonBounds.x - inset));
        ring.setAttribute("y", String(polygonBounds.y - inset));
        ring.setAttribute("width", String(polygonBounds.width + inset * 2));
        ring.setAttribute("height", String(polygonBounds.height + inset * 2));
        ring.setAttribute("rx", String(inset));
        ring.setAttribute("aria-hidden", "true");
        nodeGroup.appendChild(ring);
      }
    }

    nodeGroup.setAttribute("aria-label", node.data.title);

    nodeGroup.style.cursor = "pointer";

    if (inlineCompositionGeometry(node.data.id).staff.length > 0 && compositionDetailButtonVisible({
      isVirtual: node.data.isVirtual,
      isExpanded,
      isSelected: node.data.id === selectedId.value,
      isDetailOpen: Boolean(compositionFor(node)),
    }) && polygonBounds) {
      const buttonSize = 11;
      const buttonX = polygonBounds.x + polygonBounds.width - buttonSize - 3;
      appendCompositionNodeButton(nodeGroup, {
        className: "inline-composition-button",
        x: buttonX,
        y: polygonBounds.y + 3,
        ariaLabel: `展开${node.data.title}的编制关系`,
        titleText: "就地展开编制关系",
        onActivate: (event) => {
          event.preventDefault();
          event.stopPropagation();
          detailPanelScrollOffset = 0;
          inlineDetailField.value = "duty";
          inlineCompositionScrollOffset = 0;
          expandedDetailId.value = node.data.id;
          inlineDetailOfficialId.value = null;
          refreshTemplate();
        },
      });
    }

    // “进入编制视图”不再放在机构上，改由顶栏“编制视图”标签进入（见 compositionEntryEntity）。

    const toggleVirtualNode = (event) => {
      event.preventDefault();
      event.stopPropagation();
      hierarchyReturnNotice.value = null;
      changeTrackGroup.value = null;
      hierarchyPanFocusId = node.data.id;
      if (node.data.isSubordinateGroup) {
        const wasExpanded = expandedSubordinateGroupIds.includes(node.data.id);
        expandedSubordinateGroupIds = toggleInstitutionGroupIds(
          expandedSubordinateGroupIds,
          node.data.id,
          spaceAwareExpansion.value
        );
        if (!wasExpanded) lastExpandedSubordinateGroupId = node.data.id;
        if (!wasExpanded) {
          revealManualBranch(node.data);
          renderSubordinateGroupCandidate();
          return;
        }
      } else if (node.data.isInstitutionGroup) {
        const wasExpanded = expandedInstitutionGroupIds.includes(node.data.id);
        expandedInstitutionGroupIds = toggleInstitutionGroupIds(
          expandedInstitutionGroupIds,
          node.data.id,
          spaceAwareExpansion.value
        );
        if (!wasExpanded) lastExpandedInstitutionGroupId = node.data.id;
        expandedHierarchyPath = hierarchyPathAfterInstitutionGroupToggle(
          expandedHierarchyPath,
          spaceAwareExpansion.value,
        );
        if (!spaceAwareExpansion.value) lastExpandedHierarchyId = null;
        if (!wasExpanded) {
          revealManualBranch(node.data);
          renderInstitutionGroupCandidate();
          return;
        }
      } else if (collapsedHierarchyIds.has(node.data.id)) {
        revealManualBranch(node.data);
        collapsedHierarchyIds.delete(node.data.id);
      } else {
        collapsedHierarchyIds.add(node.data.id);
        expandedHierarchyPath = [];
        lastExpandedHierarchyId = null;
      }
      refreshTemplate();
    };
    const nodeSelection = d3.select(nodeGroup)
      .on("dblclick.dynamic-tree", (event) => {
        // 双击由下方 click 自行识别；这里只阻止浏览器选中页面文字。
        event.preventDefault();
        event.stopPropagation();
      })
      .on("click.dynamic-tree", (event) => {
        event.preventDefault();
        event.stopPropagation();
        // 双击设观察对象暂时停用：单击立即执行，不再等 NODE_DOUBLE_CLICK_MS 的双击判定。
        flushPendingNodeClick();
        const run = () => {
          // 阅读详情或手动展开不结束本步变化；只解除旧展开态的自动恢复。
          stepRevealBase = null;
          hierarchySelectedLink.value = null;
          stripSelectedRelation.value = null;
          if (node.data.isVirtual) {
            toggleVirtualNode(event);
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          hierarchyReturnNotice.value = null;
          detailPanelScrollOffset = 0;
          inlineCompositionScrollOffset = 0;
          hierarchyPanFocusId = node.data.id;
          changeTrackGroup.value = null;
          expandedDetailId.value = null;
          inlineDetailOfficialId.value = null;
          selectedId.value = node.data.id;
          if (node.data.childCount) {
            const expandedIndex = expandedHierarchyPath.indexOf(node.data.id);
            if (expandedIndex >= 0) {
              expandedHierarchyPath = removeExpandedSubtree(
                expandedHierarchyPath,
                hierarchySubtreeIds(node.data.id)
              );
              lastExpandedHierarchyId = expandedHierarchyPath.at(-1) ?? null;
            } else {
              revealManualBranch(node.data);
              const fallbackPath = hierarchyExpansionPath(node);
              expandedHierarchyPath = mergeExpansionPaths(
                expandedHierarchyPath,
                fallbackPath,
                spaceAwareExpansion.value
              );
              lastExpandedHierarchyId = node.data.id;
              renderExpansionCandidate();
              return;
            }
          }
          refreshTemplate();
        };
        run();
      });
    nodeSelection.on("keydown.dynamic-tree", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (node.data.isVirtual) {
        toggleVirtualNode(event);
      } else {
        event.preventDefault();
        event.stopPropagation();
        nodeGroup.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      }
    });
  }

  ensureGhostMoveArrowhead(svg);
  appendGhostMoveArrows(layer, hierarchyNodes, nodeLayout);
  for (const expandedDetailNode of expandedDetailNodes) {
    renderInlineDetailCard(
      svg,
      layer,
      inlineDetailTemplate,
      nodeLayout.get(expandedDetailNode),
      entityMap.get(expandedDetailNode.data.ghostOf ?? expandedDetailNode.data.id),
      expandedDetailNode.data
    );
  }
  // 编制书页等后画的卡片会盖住节点底边；改名注记连同所属节点的平移移到最上层。
  for (const mark of layer.querySelectorAll(".dynamic-tree-node > .rename-mark")) {
    const transform = mark.parentNode.getAttribute("transform");
    if (transform) mark.setAttribute("transform", transform);
    layer.appendChild(mark);
  }
  svg.appendChild(viewport);
}

function ensureGlobalUndoControl(svg) {
  const compact = headerLayout().compact;
  const x = compact ? headerLayout().undoX : 1828;
  const y = compact ? headerLayout().viewRowY : 75;
  const width = compact ? 56 : 39;
  const height = compact ? headerLayout().viewHeight : 36;
  let control = svg.querySelector(".global-undo-control");
  if (!control) {
    control = svgElement("g", { class: "global-undo-control", role: "button" });
    control.appendChild(svgElement("title"));
    control.appendChild(svgElement("rect", { class: "global-undo-surface", rx: 0, fill: "#563905", "fill-opacity": 0, stroke: "none" }));
    control.appendChild(svgElement("path", {
      class: "global-undo-icon", d: "M7 4 L3 8 L7 12 M3 8 H10 A5 5 0 0 1 10 18 H7",
      fill: "none", stroke: "currentColor", "stroke-width": 1.35,
      "stroke-linecap": "round", "stroke-linejoin": "round", "pointer-events": "none",
    }));
    const label = svgElement("text", { class: "global-undo-label", "pointer-events": "none" });
    label.style.fontFamily = "FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif";
    label.style.fontSize = "12px";
    label.style.fontWeight = "400";
    setText(label, "撤回");
    control.appendChild(label);
  }
  control.setAttribute("transform", `translate(${x} ${y})`);
  const active = props.globalUndoAvailable;
  const surface = control.querySelector(".global-undo-surface");
  surface.setAttribute("width", String(width));
  surface.setAttribute("height", String(height));
  const icon = control.querySelector(".global-undo-icon");
  icon.setAttribute("transform", `translate(${compact ? 3 : 10} ${(height - 22) / 2})`);
  const label = control.querySelector("text");
  label.setAttribute("x", "25");
  label.setAttribute("y", String(height / 2 + 4));
  label.style.display = compact ? "" : "none";
  label.style.fill = "currentColor";
  control.querySelector("title").textContent = active ? "撤回上一步界面操作" : "暂无可撤回的界面操作";
  control.setAttribute("tabindex", active ? "0" : "-1");
  control.setAttribute("aria-label", "撤回上一步界面操作");
  control.setAttribute("aria-disabled", String(!active));
  control.style.cursor = active ? "pointer" : "default";
  const paint = highlighted => {
    control.style.color = active ? (highlighted ? "#563905" : "#918069") : "#b7aa91";
    // 与相邻视图标签一致；无历史时仍反馈悬停，但保持禁用文字与点击保护。
    surface.setAttribute("fill-opacity", highlighted ? "0.1" : "0");
  };
  control.style.pointerEvents = "all";
  surface.setAttribute("pointer-events", "all");
  paint(control.matches(":hover") || control.contains(document.activeElement));
  const activate = event => {
    event.preventDefault(); event.stopPropagation();
    if (props.globalUndoAvailable) emit("global-undo");
  };
  d3.select(control)
    .on("click.global-undo", activate)
    .on("keydown.global-undo", event => { if (event.key === "Enter" || event.key === " ") activate(event); })
    .on("mouseenter.global-undo focusin.global-undo", () => paint(true))
    .on("mouseleave.global-undo focusout.global-undo", () => paint(false));
  svg.appendChild(control);
}

function assignSlots(slots, entityIds) {
  const ordered = [...slots].sort((a, b) => {
    const pa = position(a);
    const pb = position(b);
    return pa.x - pb.x || pa.y - pb.y;
  });
  ordered.forEach((slot, index) => {
    const entityId = entityIds[index];
    if (entityId == null) {
      slot.style.opacity = "0";
      slot.removeAttribute("data-entity-id");
      return;
    }
    const title = titleOf(entityId);
    slot.style.opacity = "1";
    slot.dataset.entityId = String(entityId);
    setText(slot, title.length > 13 ? `${title.slice(0, 12)}…` : title);
  });
}

function populateHierarchyCenter(svg) {
  const focus = graphFocusEntity();
  if (!focus) return;
  const texts = [...svg.querySelectorAll("text")];
  const rootSlot = findTextAt(svg, 763.56, 196.11, 2);
  const buckets = [
    rootSlot ? [rootSlot] : [],
    texts.filter((element) => {
      const point = position(element);
      return point && point.x > 480 && point.y >= 300 && point.y < 400 && element.getAttribute("class") === "cls-56";
    }),
    texts.filter((element) => {
      const point = position(element);
      return point && point.x > 480 && point.y >= 430 && point.y < 550 && ["cls-48", "cls-56"].includes(element.getAttribute("class"));
    }),
    texts.filter((element) => {
      const point = position(element);
      return point && point.x > 480 && point.y >= 570 && point.y < 700 && ["cls-38", "cls-59"].includes(element.getAttribute("class"));
    }),
    texts.filter((element) => {
      const point = position(element);
      return point && point.x > 480 && point.y >= 700 && point.y < 850 && element.getAttribute("class") === "cls-59";
    }),
  ];
  const levels = hierarchyLevels(focus.id, buckets.length - 1);
  buckets.forEach((slots, depth) => assignSlots(slots, levels[depth] || []));

  // 原画板还预留了两个皇帝直属机构槽；填入焦点机构的同级机构，而非保留示例名称。
  const siblingSlots = [findTextAt(svg, 1735.2, 196.3, 2), findTextAt(svg, 1780.8, 196.3, 2)].filter(Boolean);
  const parentEdge = hierarchyEdgesForView().find((edge) => edge.child === focus.id);
  const siblings = parentEdge
    ? childrenFor(parentEdge.parent)
      .map((edge) => edge.child)
      .filter((id) => id !== focus.id)
      .sort(compareInstitutionIds)
    : [];
  assignSlots(siblingSlots, siblings);
  const contextSlot = findTextAt(svg, 1446.2, 183, 2);
  if (contextSlot) assignSlots([contextSlot], parentEdge ? [parentEdge.parent] : []);
}

// —— 编制视图（画板 4-02）：数据 join + 模板盖章 ——
// 设计稿中的示例机构列只作为样式来源（cls-17/18 边框、cls-28/38/50/31 文字类），
// 首次进入编制视图时整批隐藏；实际内容由 composition_model（数据 join）
// 和 composition_layout（坐标排版）两个纯函数生成，不再复用示例槽位。
const compositionExampleCache = new WeakMap();

function hideCompositionExamples(svg) {
  if (compositionExampleCache.has(svg)) return;
  [...svg.children].forEach((element) => {
    if (["defs", "style", "image"].includes(element.tagName.toLowerCase())) return;
    // getBBox 不含元素自身的 translate，文本类元素必须用 transform 里的参考点判断位置。
    const point = position(element);
    const rawX = element.getAttribute("x");
    const rawY = element.getAttribute("y");
    const attrX = rawX == null ? null : Number(rawX);
    const attrY = rawY == null ? null : Number(rawY);
    const bbox = elementBounds(element);
    const x = point?.x ?? attrX ?? bbox?.x;
    const y = point?.y ?? attrY ?? bbox?.y;
    if (x == null || y == null) return;
    if (x >= 480 && y >= 130 && x <= 1835 && y <= 885) {
      element.style.display = "none";
    }
  });
  compositionExampleCache.set(svg, true);
}

const SVG_NS = "http://www.w3.org/2000/svg";

function svgElement(tag, attrs = {}) {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, String(value));
  return element;
}

// 只改变文字方向与换行；格子的坐标、面积及原稿字体/颜色均由原实现提供。
function stampHorizontalText(parent, { rect, text, cls, fontSize, entityId = null }) {
  const lineHeight = fontSize * 1.25;
  const maxLines = Math.floor(rect.height / lineHeight);
  if (!text || rect.width <= 0 || maxLines < 1) return { height: 0, width: 0 };
  const element = svgElement("text", {
    class: cls, transform: `translate(${rect.x} ${rect.y + fontSize})`,
  });
  element.style.writingMode = "horizontal-tb";
  element.style.textOrientation = "mixed";
  element.style.fontSize = `${fontSize}px`;
  if (entityId != null) element.dataset.entityId = String(entityId);
  parent.appendChild(element);
  const measure = (value) => {
    element.textContent = value;
    return element.getComputedTextLength();
  };
  const chars = Array.from(String(text));
  const lines = [];
  let offset = 0;
  while (offset < chars.length && lines.length < maxLines) {
    let line = "";
    while (offset < chars.length && measure(line + chars[offset]) <= rect.width) {
      line += chars[offset++];
    }
    if (!line) break;
    if (lines.length === maxLines - 1 && offset < chars.length) {
      while (line && measure(line + "…") > rect.width) line = Array.from(line).slice(0, -1).join("");
      if (measure(line + "…") <= rect.width) line += "…";
    }
    lines.push(line);
  }
  if (!lines.length) { element.remove(); return { height: 0, width: 0 }; }
  const width = Math.max(...lines.map(measure));
  element.textContent = "";
  lines.forEach((line, index) => {
    const span = svgElement("tspan", { x: 0, y: index * lineHeight });
    span.textContent = line;
    element.appendChild(span);
  });
  return { height: lines.length * lineHeight, width, element };
}

// 焦点总框以下各层框线统一 1.15px、不铺底色：层级只由框内缩进与标题字号表达，
// 颜色只留给“员额全部未载”的斜线这一种含义。
const COMPOSITION_LEVEL_TINT = "fill: none; stroke-width: 1.15px";

function stampCompositionItem(layer, item, geometry) {
  const { rect } = item;
  const labelRect = item.labelRect || rect;
  const group = svgElement("g", { class: `composition-item composition-${item.kind}` });
  group.style.cursor = "pointer";
  const selected = item.id === selectedId.value;
  group.setAttribute("role", "button");
  group.setAttribute("tabindex", "0");
  group.setAttribute("aria-label", item.title);
  group.setAttribute("aria-pressed", String(selected));
  // 只强调名称栏，避免将整个员额面积铺满选中色。
  const selection = svgElement("rect", {
    class: "composition-selection", x: labelRect.x, y: labelRect.y,
    width: labelRect.width, height: labelRect.height,
    fill: "#918069", "fill-opacity": selected ? 0.08 : 0,
    stroke: "#918069", "stroke-opacity": selected ? 0.45 : 0,
    "stroke-width": 0.8, "pointer-events": "none",
  });
  group.appendChild(selection);
  const emphasize = (active) => selection.setAttribute("fill-opacity", selected ? "0.08" : active ? "0.06" : "0");
  group.addEventListener("mouseenter", () => emphasize(true));
  group.addEventListener("mouseleave", () => emphasize(false));
  group.addEventListener("focus", () => emphasize(true));
  group.addEventListener("blur", () => emphasize(false));
  group.addEventListener("keydown", event => {
    if (event.target !== group || !["Enter", " "].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    selectLinkedEntity(item.id);
  });
  // 编制面积按员额：本机构员额未载（或无编制记录）时面积只是 1 人占位，名称栏铺淡斜线提示。
  if (item.quotaMissing) {
    group.appendChild(svgElement("rect", {
      class: "composition-quota-missing",
      x: labelRect.x,
      y: labelRect.y,
      width: labelRect.width,
      height: labelRect.height,
      fill: "url(#composition-missing-hatch)",
      "pointer-events": "none",
    }));
  }
  if (item.kind === "column") {
    const level = Math.min(4, Math.max(3, Number(item.depth || 1) + 2));
    group.appendChild(svgElement("rect", {
      class: `cls-18 composition-institution-border composition-level-${level}`,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      style: COMPOSITION_LEVEL_TINT,
    }));
  } else {
    group.appendChild(svgElement("rect", {
      class: "composition-item-hit-area",
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    }));
  }
  d3.select(group).on("click", (event) => {
    event.stopPropagation();
    selectLinkedEntity(item.id);
  });
  const titleClass = item.kind === "focus"
    ? "cls-28"
    : item.kind === "section"
      ? "cls-38"
      : "cls-50";
  const titleFontSize = item.fontSize || (item.kind === "focus"
    ? geometry.focusTitleFontSize
    : item.kind === "section"
      ? geometry.sectionTitleFontSize
      : geometry.columnTitleFontSize);
  // 先挂入 SVG，再按原字体实际宽度换行；不把文字测量反馈给布局。
  layer.appendChild(group);

  // 窄格减少文字边距，原本容得下一字的格子仍能逐字换行。
  const paddingX = Math.min(4, Math.max(0, (labelRect.width - titleFontSize - 1) / 2));
  const textRect = {
    x: labelRect.x + paddingX, y: labelRect.y + 4,
    width: Math.max(0, labelRect.width - paddingX * 2),
    height: Math.max(0, labelRect.height - 8),
  };
  const title = stampHorizontalText(group, {
    rect: textRect, text: item.title, cls: titleClass,
    fontSize: titleFontSize, entityId: item.id,
  });
  if (item.titlePlateRect && title.element) {
    const plate = svgElement("rect", {
      class: "composition-focus-title-plate",
      fill: "#918069", "fill-opacity": 0.06,
      x: Math.max(labelRect.x, textRect.x - 2), y: textRect.y - 2,
      width: Math.min(labelRect.width, title.width + 4), height: title.height + 4,
    });
    group.insertBefore(plate, title.element);
  }
  const staffTop = title.height + 5;
  stampHorizontalText(group, {
    rect: { ...textRect, y: textRect.y + staffTop, height: Math.max(0, textRect.height - staffTop) },
    text: item.staff?.length ? item.staffText : "",
    cls: `${item.staffClass || "cls-31"} composition-staff-text`,
    fontSize: item.staffFontSize || geometry.staffFontSize,
  });
  for (const child of item.children || []) stampCompositionItem(layer, child, geometry);
}

function renderDynamicComposition(svg) {
  svg.querySelector(".dynamic-composition-layer")?.remove();
  hideCompositionExamples(svg);
  const layer = svgElement("g", { class: "dynamic-composition-layer" });
  svg.appendChild(layer);
  if (!svg.querySelector("#composition-missing-hatch")) {
    const defs = svg.querySelector("defs") || svg.insertBefore(svgElement("defs"), svg.firstChild);
    const pattern = svgElement("pattern", {
      id: "composition-missing-hatch", width: 5, height: 5,
      patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)",
    });
    pattern.appendChild(svgElement("line", { x1: 0, y1: 0, x2: 0, y2: 5, stroke: "#756156", "stroke-opacity": 0.62, "stroke-width": 1.1 }));
    defs.appendChild(pattern);
  }
  const focus = graphFocusEntity();
  const model = focus && buildCompositionModel({
    focusId: focus.id,
    entityMap,
    childrenFor,
    staffFor,
    titleOf,
  });
  const contentBounds = compositionContentBounds();
  const layout = model && layoutComposition(model, {
    layoutAlgorithm: "squarify-sorted",
    origin: {
      x: contentBounds.x,
      y: contentBounds.y,
    },
    maxWidth: contentBounds.width,
    maxHeight: contentBounds.height,
  });
  if (!layout) return;
  const { geometry } = layout;
  const fitted = fitCompositionBlock(layout.bounds, contentBounds);
  if (!fitted) return;
  const content = svgElement("g", {
    class: "dynamic-composition-fitted-content",
    transform: `translate(${fitted.translateX} ${fitted.translateY}) scale(${fitted.scale})`,
  });
  layer.appendChild(content);

  content.appendChild(svgElement("rect", {
    class: "cls-3 composition-institution-border composition-level-1",
    x: layout.parentRect.x,
    y: layout.parentRect.y,
    width: layout.parentRect.width,
    height: layout.parentRect.height,
  }));
  stampCompositionItem(content, layout.focusLabel, geometry);
  for (const block of layout.blocks) {
    content.appendChild(svgElement("rect", {
      class: "cls-17 composition-institution-border composition-level-2",
      x: block.rect.x,
      y: block.rect.y,
      width: block.rect.width,
      height: block.rect.height,
      style: COMPOSITION_LEVEL_TINT,
    }));
    if (block.label) stampCompositionItem(content, block.label, geometry);
    for (const item of block.items) stampCompositionItem(content, item, geometry);
  }
}

const evolutionTemplateCache = new WeakMap();

function hideEvolutionExamples(svg) {
  hierarchyTemplates(svg);
  if (evolutionTemplateCache.has(svg)) return;
  [...svg.children].forEach((element) => {
    if (["defs", "style", "image"].includes(element.tagName.toLowerCase())) return;
    if (normalizeText(element).startsWith("宋朝的职官体系是自秦朝以来")) {
      element.classList.add("evolution-intro-copy");
      element.style.display = "none";
    }
    const point = position(element);
    const bounds = elementBounds(element);
    const x = point?.x ?? bounds?.x;
    const y = point?.y ?? bounds?.y;
    if (x == null || y == null) return;
    if (x >= 58 && x <= 480 && y >= 270 && y <= 478) {
      element.style.display = "none";
    }
  });
  evolutionTemplateCache.set(svg, true);
}

function evolutionFocusEntities() {
  return evolutionEntityIds.value
    .map((entityId) => entityMap.get(entityId))
    .filter(Boolean)
    .slice(0, 4);
}

function ensureEvolutionFocus() {
  let focusEntities = evolutionFocusEntities();
  if (!focusEntities.length) {
    const fallback = entityMap.get(selectedId.value) || categoryFocus(selectedCategory.value);
    if (fallback) {
      evolutionEntityIds.value = [fallback.id];
      selectedId.value = fallback.id;
      focusEntities = [fallback];
    }
  }
  if (evolutionMode.value === "single" && focusEntities.length > 1) {
    const activeId = focusEntities.some((entity) => entity.id === selectedId.value)
      ? selectedId.value
      : focusEntities[0].id;
    evolutionEntityIds.value = [activeId];
    focusEntities = [entityMap.get(activeId)].filter(Boolean);
  }
  return focusEntities;
}

const COMPARISON_PLOT_BOUNDS = {
  x: 520,
  y: 238,
  width: 1278,
  height: 610,
};
const COMPARISON_GAP = 18;
// 对照视图左右两块共用的等比例缩放入口：1 = 当前大小，1.1 = 放大 10%。
// 只允许统一缩放，不能分别修改宽高，否则会破坏设计稿比例。
const COMPARISON_PANE_SCALE = 0.7;
const COMPARISON_VIEWBOX = {
  x: 500,
  y: 120,
  width: 1340,
  height: 750,
};

function comparisonPaneScale() {
  const propValue = Number(props.comparisonScale);
  if (Number.isFinite(propValue) && propValue > 0) return propValue;
  const queryValue = new URLSearchParams(window.location.search).get("comparisonScale");
  const parsed = Number(queryValue);
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : COMPARISON_PANE_SCALE;
}

function createComparisonChildSvg() {
  const child = svgCache.get(HIERARCHY_DESIGN_URL).cloneNode(true);
  child.removeAttribute("width");
  child.removeAttribute("height");
  child.setAttribute(
    "viewBox",
    `${COMPARISON_VIEWBOX.x} ${COMPARISON_VIEWBOX.y} ${COMPARISON_VIEWBOX.width} ${COMPARISON_VIEWBOX.height}`
  );
  // 保持原设计稿比例；空间通过裁剪区和上沿对齐利用，不能靠非等比拉伸。
  child.setAttribute("preserveAspectRatio", "xMidYMin meet");
  child.classList.add("comparison-child-svg");
  return child;
}

function retainComparisonLayer(child, selector) {
  [...child.children].forEach((element) => {
    const tag = element.tagName.toLowerCase();
    if (["defs", "style"].includes(tag) || element.matches(selector)) return;
    element.remove();
  });
}

function hideComparisonPlotExamples(svg) {
  const area = COMPARISON_PLOT_BOUNDS;
  for (const element of [...svg.children]) {
    const tag = element.tagName.toLowerCase();
    if (["defs", "style", "image"].includes(tag)) continue;
    if (element.classList.contains("detail-panel-group")) continue;
    const bounds = elementBounds(element);
    const textPoints = [...element.querySelectorAll("text")]
      .map((text) => position(text))
      .filter(Boolean);
    const overlaps = (bounds
      && bounds.x < area.x + area.width
      && bounds.x + bounds.width > area.x
      && bounds.y < area.y + area.height
      && bounds.y + bounds.height > area.y)
      || textPoints.some((point) => (
        point.x >= area.x - 20
        && point.x <= area.x + area.width + 20
        && point.y >= area.y - 20
        && point.y <= area.y + area.height + 20
      ));
    if (overlaps) element.style.display = "none";
  }
}

function comparisonPointerPoint(svg, event) {
  const point = svg.createSVGPoint();
  point.x = event.clientX;
  point.y = event.clientY;
  const matrix = svg.getScreenCTM();
  return matrix ? point.matrixTransform(matrix.inverse()) : { x: event.clientX, y: event.clientY };
}

function clampComparisonPaneOffset(svg, baseX, baseY, width, height, offset) {
  const viewBox = svg.viewBox?.baseVal;
  const bounds = viewBox?.width
    ? viewBox
    : { x: 0, y: 0, width: 1920, height: 1080 };
  const handleTop = baseY - 30;
  return {
    x: Math.max(bounds.x - baseX, Math.min(
      bounds.x + bounds.width - baseX - width,
      offset.x,
    )),
    y: Math.max(bounds.y - handleTop, Math.min(
      bounds.y + bounds.height - baseY - height,
      offset.y,
    )),
  };
}

function bindComparisonPaneDrag(svg, group, handle, key, baseX, baseY, width, height) {
  const apply = (offset) => {
    group.setAttribute("transform", `translate(${offset.x} ${offset.y})`);
  };
  const save = (offset) => {
    comparisonPaneOffsets.value = {
      ...comparisonPaneOffsets.value,
      [key]: { ...offset },
    };
    apply(offset);
  };
  apply(clampComparisonPaneOffset(
    svg,
    baseX,
    baseY,
    width,
    height,
    comparisonPaneOffsets.value[key] || { x: 0, y: 0 },
  ));

  let drag = null;
  handle.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const startOffset = comparisonPaneOffsets.value[key] || { x: 0, y: 0 };
    drag = {
      pointerId: event.pointerId,
      start: comparisonPointerPoint(svg, event),
      startOffset: { ...startOffset },
      current: { ...startOffset },
    };
    handle.setPointerCapture?.(event.pointerId);
    handle.classList.add("is-dragging");
  });
  handle.addEventListener("pointermove", (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const point = comparisonPointerPoint(svg, event);
    drag.current = clampComparisonPaneOffset(svg, baseX, baseY, width, height, {
      x: drag.startOffset.x + point.x - drag.start.x,
      y: drag.startOffset.y + point.y - drag.start.y,
    });
    apply(drag.current);
  });
  const finishDrag = (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    handle.releasePointerCapture?.(event.pointerId);
    handle.classList.remove("is-dragging");
    save(drag.current);
    drag = null;
  };
  handle.addEventListener("pointerup", finishDrag);
  handle.addEventListener("pointercancel", finishDrag);
  handle.addEventListener("dblclick", (event) => {
    event.preventDefault();
    event.stopPropagation();
    save({ x: 0, y: 0 });
  });
  handle.addEventListener("keydown", (event) => {
    const delta = event.shiftKey ? 20 : 8;
    const movement = {
      ArrowLeft: [-delta, 0],
      ArrowRight: [delta, 0],
      ArrowUp: [0, -delta],
      ArrowDown: [0, delta],
    }[event.key];
    if (!movement) return;
    event.preventDefault();
    event.stopPropagation();
    const current = comparisonPaneOffsets.value[key] || { x: 0, y: 0 };
    save(clampComparisonPaneOffset(svg, baseX, baseY, width, height, {
      x: current.x + movement[0],
      y: current.y + movement[1],
    }));
  });
}

function renderDynamicComparison(svg) {
  hideEvolutionExamples(svg);
  hideComparisonPlotExamples(svg);
  svg.querySelector(".dynamic-comparison-layer")?.remove();

  const layer = svgElement("g", { class: "dynamic-comparison-layer" });
  const blockWidth = (COMPARISON_PLOT_BOUNDS.width - COMPARISON_GAP) / 2;
  const leftX = COMPARISON_PLOT_BOUNDS.x;
  const rightX = leftX + blockWidth + COMPARISON_GAP;
  const leftSvg = createComparisonChildSvg();
  const rightSvg = createComparisonChildSvg();
  const paneScale = Math.max(0.1, comparisonPaneScale());
  const childWidth = blockWidth * paneScale;
  const childHeight = COMPARISON_PLOT_BOUNDS.height * paneScale;
  const createPaneViewport = (child, x, key, title) => {
    // 不再用固定 clipPath 截断放大后的画板；每一侧改成独立的 HTML 滚动视口。
    // 这样比例超过 100% 时内容仍然完整存在，只是通过滚动查看超出部分。
    const paneGroup = svgElement("g", { class: `comparison-pane-group comparison-pane-${key}` });
    const viewport = svgElement("foreignObject", {
      class: "comparison-pane-viewport",
      x,
      y: COMPARISON_PLOT_BOUNDS.y,
      width: blockWidth,
      height: COMPARISON_PLOT_BOUNDS.height,
    });
    const scroll = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
    scroll.className = "comparison-pane-scroll";
    scroll.setAttribute("role", "region");
    scroll.setAttribute("aria-label", `${title}可滚动画布`);
    const stage = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
    stage.className = "comparison-pane-stage";
    stage.style.width = `${Math.max(blockWidth, childWidth)}px`;
    stage.style.height = `${Math.max(COMPARISON_PLOT_BOUNDS.height, childHeight)}px`;
    child.setAttribute("x", "0");
    child.setAttribute("y", "0");
    child.setAttribute("width", String(childWidth));
    child.setAttribute("height", String(childHeight));
    stage.appendChild(child);
    scroll.appendChild(stage);
    viewport.appendChild(scroll);
    const handle = svgElement("g", {
      class: "comparison-pane-drag-handle",
      role: "button",
      tabindex: "0",
      "aria-label": `拖动${title}整体位置；双击复位`,
    });
    handle.appendChild(svgElement("rect", {
      class: "comparison-pane-drag-surface",
      x,
      y: COMPARISON_PLOT_BOUNDS.y - 28,
      width: blockWidth,
      height: 24,
      rx: 2,
    }));
    const heading = svgElement("text", {
      class: "comparison-pane-heading",
      x: x + blockWidth / 2,
      y: COMPARISON_PLOT_BOUNDS.y - 11,
      "text-anchor": "middle",
    });
    setText(heading, title);
    const hint = svgElement("title");
    setText(hint, `按住拖动${title}整体位置；双击恢复默认位置`);
    handle.append(heading, hint);
    paneGroup.append(handle, viewport);
    bindComparisonPaneDrag(
      svg,
      paneGroup,
      handle,
      key,
      x,
      COMPARISON_PLOT_BOUNDS.y,
      blockWidth,
      COMPARISON_PLOT_BOUNDS.height,
    );
    return paneGroup;
  };
  layer.append(
    createPaneViewport(leftSvg, leftX, "hierarchy", "层级结构"),
    createPaneViewport(rightSvg, rightX, "evolution", "时间沿革"),
  );
  const divider = svgElement("line", {
    class: "comparison-pane-divider",
    x1: String(leftX + blockWidth + COMPARISON_GAP / 2),
    x2: String(leftX + blockWidth + COMPARISON_GAP / 2),
    y1: String(COMPARISON_PLOT_BOUNDS.y),
    y2: String(COMPARISON_PLOT_BOUNDS.y + COMPARISON_PLOT_BOUNDS.height),
  });
  layer.appendChild(divider);
  svg.appendChild(layer);

  // 先在各自的嵌套画板中运行原有渲染器，保留节点/事件处理器，
  // 再移除设计稿示例，只留下动态层；不会复制整张页面。
  renderDynamicHierarchy(leftSvg);
  retainComparisonLayer(leftSvg, ".dynamic-tree-viewport");
  renderDynamicEvolution(rightSvg);
  // 对照区只保留时间轴本体；对象选择器属于独立演变视图入口，
  // 放在双栏中会覆盖层级内容并造成误解。
  rightSvg.querySelector(".evolution-selector-layer")?.remove();
  retainComparisonLayer(rightSvg, ".dynamic-evolution-layer");

  svg.__evolutionModel = rightSvg.__evolutionModel;
  svg.__evolutionLayout = rightSvg.__evolutionLayout;
}

function renderDynamicEvolution(svg) {
  hideEvolutionExamples(svg);
  const focusEntities = ensureEvolutionFocus();
  const focusIds = focusEntities.map((entity) => entity.id);
  const modelKey = focusIds.join(":");
  if (!evolutionModelCache || evolutionModelCacheKey !== modelKey) {
    evolutionModelCache = buildEvolutionModel(
      props.data,
      focusIds,
      { yearMin: YEAR_MIN, yearMax: YEAR_MAX },
    );
    evolutionModelCacheKey = modelKey;
    evolutionLayoutCacheKey = "";
    evolutionLayoutCache = null;
  }
  const compositeFocusId = selectedId.value ?? focusIds[0] ?? null;
  const compositeYear = Number(selectedRange.value?.[0]);
  const compositeApiKey = `${String(compositeFocusId ?? "")}:${Number.isFinite(compositeYear) ? compositeYear : "all"}`;
  // 服务端事件缓存只代表正式库。草稿预览时必须使用 props.data 中已应用
  // 补丁的本地模型，否则编制/职级修改会被旧接口结果重新覆盖。
  const compositeKey = props.data?.revisionPreview
    ? `${compositeApiKey}:draft`
    : compositeApiKey;
  if (compositeEvolutionModelCacheKey !== compositeKey) {
    compositeEvolutionModelCache = compositeFocusId == null
      ? null
      : buildCompositeEvolutionModel(props.data, compositeFocusId, {
        yearMin: YEAR_MIN,
        yearMax: YEAR_MAX,
        year: compositeYear,
      });
    compositeEvolutionModelCacheKey = compositeKey;
    const restoredExpanded = compositeEvolutionModelCache
      ? [...compositeExpandedEntityIds.value]
        .filter((id) => compositeEvolutionModelCache.nodesById?.has(id))
      : [];
    compositeExpandedEntityIds.value = compositeFocusId == null
      ? new Set()
      : new Set([compositeFocusId, ...restoredExpanded]);
    compositeScopeScrollOffset.value = 0;
    compositeStaffScrollOffset.value = 0;
    compositeExpandedBands.value = new Set(["subordinate", "staff", "responsibility"]);
    compositeBandScrollOffsets.value = { subordinate: 0, staff: 0, responsibility: 0 };
    compositeSelectedEvent.value = null;
  }
  if (!props.data?.revisionPreview) requestCompositeEvents(compositeFocusId, compositeYear);
  const compositeApiResult = props.data?.revisionPreview
    ? null
    : compositeEventCache.get(compositeApiKey);
  const compositeEventsLoading = !props.data?.revisionPreview && Boolean(compositeEvolutionModelCache)
    && !compositeApiResult?.bands
    && compositeApiResult?.error !== true;
  const compositeEventsError = compositeApiResult?.error === true;
  if (compositeApiResult?.bands && compositeEvolutionModelCache) {
    compositeEvolutionModelCache.bands = normalizeCompositeBands(compositeApiResult.bands);
    compositeEvolutionModelCache.bandEvents = Object.values(compositeEvolutionModelCache.bands).flat();
  }
  const windowedModel = windowEvolutionModel(evolutionModelCache, evolutionLanePage.value, 8);
  if (windowedModel.laneWindow.page !== evolutionLanePage.value) {
    evolutionLanePage.value = windowedModel.laneWindow.page;
  }
  const compositeHasOffAxis = Object.values(compositeEvolutionModelCache?.bands || {})
    .flat()
    .some((event) => event.yearStart == null && event.yearEnd == null);
  const layoutKey = `${modelKey}:${windowedModel.laneWindow.page}:${compositeHasOffAxis ? "off-axis" : "dated"}`;
  if (!evolutionLayoutCache || evolutionLayoutCacheKey !== layoutKey) {
    evolutionLayoutCache = layoutEvolutionModel(windowedModel, {
      x: 520,
      y: 258,
      width: 1278,
      height: 568,
    }, { reserveOffAxis: compositeHasOffAxis });
    evolutionLayoutCacheKey = layoutKey;
  }
  const model = windowedModel;
  const layout = evolutionLayoutCache;
  if (selectedEvolutionItem.value) {
    const { kind, id } = selectedEvolutionItem.value;
    const item = kind === "relation"
      ? layout.relations.find((relation) => relation.id === id)
      : layout.lanes
        .flatMap((lane) => [...(lane.events || []), ...(lane.offAxisEvents || [])])
        .find((event) => event.id === id);
    selectedEvolutionItem.value = item ? { kind, id, item } : null;
  }
  svg.__evolutionModel = model;
  svg.__evolutionLayout = layout;

  const handlers = {
    onSelectEntity(entityId) {
      evolutionEntityIds.value = [entityId];
      evolutionMode.value = "single";
      evolutionLanePage.value = 1;
      selectedId.value = entityId;
      selectedEvolutionItem.value = null;
      emit("selection-change", null);
      detailPanelScrollOffset = 0;
      refreshTemplate();
    },
    onRemoveEntity(entityId) {
      const remaining = evolutionEntityIds.value.filter((id) => id !== entityId);
      if (!remaining.length) return;
      evolutionEntityIds.value = remaining;
      if (selectedId.value === entityId) selectedId.value = remaining[0];
      selectedEvolutionItem.value = null;
      evolutionLanePage.value = 1;
      detailPanelScrollOffset = 0;
      refreshTemplate();
    },
    onAddEntity(entityId) {
      const next = evolutionComparisonAfterAdd(evolutionEntityIds.value, entityId);
      evolutionMode.value = next.mode;
      evolutionEntityIds.value = next.entityIds;
      selectedId.value = next.activeEntityId;
      selectedEvolutionItem.value = null;
      evolutionLanePage.value = 1;
      evolutionSearchOpen.value = false;
      detailPanelScrollOffset = 0;
      refreshTemplate();
    },
    onModeChange(mode) {
      if (mode === evolutionMode.value) return;
      evolutionMode.value = mode;
      evolutionSearchOpen.value = false;
      selectedEvolutionItem.value = null;
      evolutionLanePage.value = 1;
      if (mode === "single") {
        const activeId = evolutionEntityIds.value.includes(selectedId.value)
          ? selectedId.value
          : evolutionEntityIds.value[0];
        evolutionEntityIds.value = activeId == null ? [] : [activeId];
      }
      refreshTemplate();
    },
    onSearchOpenChange(open) {
      evolutionSearchOpen.value = Boolean(open);
      refreshTemplate();
    },
    onCompositeToggle(entityId) {
      const next = new Set(compositeExpandedEntityIds.value);
      if (next.has(entityId)) next.delete(entityId);
      else next.add(entityId);
      compositeExpandedEntityIds.value = next;
      refreshTemplate();
    },
    onCompositeScroll(offset) {
      compositeScopeScrollOffset.value = Math.max(0, Number(offset) || 0);
    },
    onCompositeStaffScroll(offset) {
      compositeStaffScrollOffset.value = Math.max(0, Number(offset) || 0);
    },
    onCompositeBandScroll(band, offset) {
      if (!(band in compositeBandScrollOffsets.value)) return;
      compositeBandScrollOffsets.value = {
        ...compositeBandScrollOffsets.value,
        [band]: Math.max(0, Number(offset) || 0),
      };
    },
    onSelectCompositeEvent(event) {
      const current = compositeSelectedEvent.value;
      const next = current?.id === event.id ? null : event;
      compositeSelectedEvent.value = next;
      selectedEvolutionItem.value = null;
      detailPanelScrollOffset = 0;
      emit("selection-change", compositeEventSelection(next));
      refreshTemplate();
    },
    onToggleCompositeBand(band) {
      const next = new Set(compositeExpandedBands.value);
      if (next.has(band)) next.delete(band);
      else next.add(band);
      compositeExpandedBands.value = next;
      refreshTemplate();
    },
    onLanePageChange(page) {
      const nextPage = Math.max(1, Math.min(model.laneWindow.pageCount, Math.floor(page)));
      if (nextPage === evolutionLanePage.value) return;
      evolutionLanePage.value = nextPage;
      selectedEvolutionItem.value = null;
      if (!focusIds.includes(selectedId.value)) selectedId.value = focusIds[0] ?? null;
      detailPanelScrollOffset = 0;
      refreshTemplate();
    },
    onSelectEvent(event) {
      compositeSelectedEvent.value = null;
      const current = selectedEvolutionItem.value;
      if (current?.kind === "timepoint" && current.id === event.id) {
        // 再次点击已选中的事件 = 取消选择；入口年份线保持不动。
        selectedEvolutionItem.value = null;
        emit("selection-change", null);
        refreshTemplate();
        return;
      }
      selectedId.value = event.entityId;
      selectedEvolutionItem.value = { kind: "timepoint", id: event.id, item: event };
      emit("selection-change", {
        kind: "timepoint",
        id: event.id,
        entityId: event.entityId,
        item: { ...event },
      });
      detailPanelScrollOffset = 0;
      refreshTemplate();
    },
    onSelectRelation(relation) {
      compositeSelectedEvent.value = null;
      const current = selectedEvolutionItem.value;
      if (current?.kind === "relation" && current.id === relation.id) {
        // 再次点击已选中的关系 = 取消选择；入口年份线保持不动。
        selectedEvolutionItem.value = null;
        emit("selection-change", null);
        refreshTemplate();
        return;
      }
      selectedEvolutionItem.value = { kind: "relation", id: relation.id, item: relation };
      emit("selection-change", {
        kind: "relation",
        id: relation.id,
        item: { ...relation },
      });
      detailPanelScrollOffset = 0;
      refreshTemplate();
    },
    onCommitYear(year) {
      if (year == null) return;
      commitTimelineRange([year, year]);
    },
    onOpenHierarchy(entityId, year) {
      openHierarchyFromEvolution({ entityId, year, reason: "selected-action" });
    },
  };

  renderEvolutionOverlay(svg, {
    layout,
    entities: props.data.entities,
    focusEntities,
    selectedItem: selectedEvolutionItem.value
      || (compositeSelectedEvent.value ? compositeEventSelection(compositeSelectedEvent.value) : null),
    selectedRange: selectedRange.value,
    selectionActive: timelineSelectionActive.value,
    entryContext: evolutionEntryContext.value,
    hierarchyResolution: evolutionHierarchyResolution(),
    mode: evolutionMode.value,
    searchOpen: evolutionSearchOpen.value,
    compositeModel: compositeEvolutionModelCache,
    compositeExpandedEntityIds: compositeExpandedEntityIds.value,
    compositeScrollOffset: compositeScopeScrollOffset.value,
    compositeStaffScrollOffset: compositeStaffScrollOffset.value,
    compositeBandScrollOffsets: compositeBandScrollOffsets.value,
    compositeSelectedEvent: compositeSelectedEvent.value,
    compositeExpandedBands: compositeExpandedBands.value,
    compositeEventsLoading,
    compositeEventsError,
    handlers,
  });
}

// —— 时间线树视图：左侧层级树（原层级逆时针旋转 90°）+ 右侧逐行对齐的时间线 ——

function timetreeActiveExpandedKeys(category) {
  if (timetreeExpandedKeys.value !== null) return timetreeExpandedKeys.value;
  const categoryKey = timetreeCategoryKey(category);
  if (collapsedHierarchyIds.has(categoryKey)) return [];
  return defaultTimetreeExpandedKeys({
    category,
  });
}

function renderDynamicTimetree(svg) {
  hideEvolutionExamples(svg);
  // hideEvolutionExamples 的隐藏区（x58–480/y270–478）覆盖了左侧分类导航，
  // 时间线树视图仍需要它切换分类，恢复显示。
  for (const element of svg.children) {
    if (element.style?.display !== "none") continue;
    const text = normalizeText(element);
    if (CATEGORY_NAMES.some((name) => text.includes(name))) {
      element.style.removeProperty("display");
    }
  }
  const treeTemplates = hierarchyTemplates(svg);
  const category = selectedCategory.value;
  const rows = buildTimetreeRows({
    entities: props.data.entities,
    hierarchyEdges: hierarchyEdgesForView(),
    category,
    collectiveIds: [...collectiveEntityIds],
    activeEntityIds: currentSnapshot.value?.entityIds || null,
    groupNames: institutionGroupNames[category] || [],
    expandedIds: new Set(timetreeActiveExpandedKeys(category)),
  });
  const laneModel = buildEvolutionLanes(
    props.data,
    timetreeLaneEntityIds(rows),
    { yearMin: YEAR_MIN, yearMax: YEAR_MAX },
  );

  const geometry = TIMETREE_GEOMETRY;
  const layoutSpan = timetreeLayoutSpan(rows);
  const scrollOffset = clampTimetreeScroll(timetreeScroll.value, layoutSpan, geometry);
  if (scrollOffset !== timetreeScroll.value) timetreeScroll.value = scrollOffset;
  const xOf = (year) => timetreeYearToX(year, YEAR_MIN, YEAR_MAX, geometry.plot);
  const yByEntityId = new Map(rows
    .filter((row) => row.entityId != null)
    .map((row) => [row.entityId, geometry.rowsTop
      + (row.layoutIndex ?? row.rowIndex) * geometry.rowPitch
      + geometry.rowPitch / 2 - scrollOffset]));

  const lanesByEntityId = new Map(laneModel.lanes.map((lane) => [lane.entityId, lane]));
  const visibleLaneIds = new Set(laneModel.lanes.map((lane) => lane.entityId));
  const activeLaneId = visibleLaneIds.has(selectedId.value) ? selectedId.value : null;
  const focusedLaneRelations = timetreeRelationsForEntity(laneModel.relations, activeLaneId);
  const linkedEndpointIds = activeLaneId == null
    ? null
    : timetreeRelationEndpointIds(focusedLaneRelations);
  const eventsByLane = new Map();
  const segmentsByLane = new Map();
  const eventPositionById = new Map();
  for (const lane of laneModel.lanes) {
    const y = yByEntityId.get(lane.entityId);
    const events = layoutTimetreeEvents(
      timetreeEventsForLane(lane.events, {
        active: lane.entityId === activeLaneId,
        linkedEndpointIds,
      }),
      xOf,
    );
    eventsByLane.set(lane.entityId, events);
    segmentsByLane.set(lane.entityId, layoutTimetreeSegments(lane.segments, xOf));
    for (const event of events) {
      eventPositionById.set(event.id, {
        x: event.baseX,
        y: y + (event.dy || 0),
        iconType: event.iconType,
        rawTime: event.rawTime,
        effectiveYear: event.effectiveYear,
      });
    }
  }
  const relations = layoutTimetreeRelations(focusedLaneRelations, eventPositionById)
    .filter((relation) => relation.drawable);

  const handlers = {
    onSelectEntity(entityId) {
      selectedId.value = entityId;
      timetreeSelectedEventId.value = null;
      timetreeSelectedRelationId.value = null;
      timetreeSelectedRelation.value = null;
      emit("selection-change", null);
      detailPanelScrollOffset = 0;
      refreshTemplate();
    },
    onToggleNode(key) {
      timetreeExpandedKeys.value = toggleTimetreeExpansion(
        rows,
        timetreeActiveExpandedKeys(category),
        key,
      );
      refreshTemplate();
    },
    onExpandAll() {
      const next = new Set(timetreeActiveExpandedKeys(category));
      for (const row of buildTimetreeRows({
        entities: props.data.entities,
        hierarchyEdges: hierarchyEdgesWithoutCollectives(props.data.hierarchyEdges || []),
        category,
        collectiveIds: [...collectiveEntityIds],
        groupNames: institutionGroupNames[category] || [],
        expandedIds: new Set(["__none__"]),
      })) {
        if (row.totalChildren > 0) next.add(row.key);
      }
      // 全部展开需要递归收集： collapsed 节点的下级键也要在集合里。
      let grew = true;
      while (grew) {
        grew = false;
        for (const row of buildTimetreeRows({
          entities: props.data.entities,
          hierarchyEdges: hierarchyEdgesWithoutCollectives(props.data.hierarchyEdges || []),
          category,
          collectiveIds: [...collectiveEntityIds],
          groupNames: institutionGroupNames[category] || [],
          expandedIds: next,
        })) {
          if (row.totalChildren > 0 && !next.has(row.key)) {
            next.add(row.key);
            grew = true;
          }
        }
      }
      timetreeExpandedKeys.value = [...next];
      refreshTemplate();
    },
    onCollapseAll() {
      timetreeExpandedKeys.value = [];
      refreshTemplate();
    },
    onSelectEvent(event) {
      if (timetreeSelectedEventId.value === event.id) {
        // 再次点击已选中的事件 = 取消选择（与演变视图一致）。
        timetreeSelectedEventId.value = null;
        refreshTemplate();
        return;
      }
      selectedId.value = event.entityId;
      timetreeSelectedEventId.value = event.id;
      timetreeSelectedRelationId.value = null;
      timetreeSelectedRelation.value = null;
      emit("selection-change", {
        kind: "timepoint",
        id: event.id,
        entityId: event.entityId,
        item: { ...event },
      });
      detailPanelScrollOffset = 0;
      refreshTemplate();
    },
    onSelectRelation(relation) {
      const deselect = timetreeSelectedRelationId.value === relation.id;
      timetreeSelectedRelationId.value = deselect ? null : relation.id;
      timetreeSelectedRelation.value = deselect ? null : relation;
      timetreeSelectedEventId.value = null;
      emit("selection-change", deselect ? null : {
        kind: "relation",
        id: relation.id,
        item: { ...relation },
      });
      detailPanelScrollOffset = 0;
      refreshTemplate();
    },
    onScroll(deltaY) {
      const next = clampTimetreeScroll(
        timetreeScroll.value + deltaY * 0.6,
        layoutSpan,
        geometry,
      );
      if (next === timetreeScroll.value) return;
      timetreeScroll.value = next;
      scheduleTimelineRefresh();
    },
    onScrollToFraction(fraction) {
      const maxOffset = clampTimetreeScroll(Number.POSITIVE_INFINITY, layoutSpan, geometry);
      timetreeScroll.value = clampTimetreeScroll(maxOffset * fraction, layoutSpan, geometry);
      scheduleTimelineRefresh();
    },
    onOpenEvolution(entityId) {
      if (viewModeLocked.value) return;
      enterEvolutionView({ entityId, sourceView: "timetree" });
    },
  };

  renderTimetreeOverlay(svg, {
    rows,
    lanesByEntityId,
    eventsByLane,
    segmentsByLane,
    relations,
    yearMin: YEAR_MIN,
    yearMax: YEAR_MAX,
    scroll: {
      offset: scrollOffset,
      maxOffset: clampTimetreeScroll(Number.POSITIVE_INFINITY, layoutSpan, geometry),
      viewportHeight: geometry.rowsBottom - geometry.rowsTop,
      contentHeight: layoutSpan * geometry.rowPitch,
    },
    selectedEntityId: selectedId.value,
    selectedEventId: timetreeSelectedEventId.value,
    selectedRelationId: timetreeSelectedRelationId.value,
    treeTemplates,
    handlers,
  });
}

function renderSelectedYearHeader(svg) {
  svg.querySelector(".hierarchy-year-marker")?.remove();
  const yearMarker = svgElement("g", { class: "hierarchy-year-marker" });
  const yearLabel = formatTimelineSelectionHeader({
    selectionActive: timelineSelectionActive.value,
    range: selectedRange.value,
    rangeLabel: selectedRangeLabel(),
    eras: props.data.meta?.eras,
    reigns: props.data.meta?.emperorReigns,
  });
  // 有年内分段时，停在年末也标出最后一段的日期，逐段步进时标题日期不会忽有忽无。
  const stageLabel = stageContaining(currentIntraYearStages(), activeIntraYearMoment() ?? Infinity)?.label || "";
  // 原稿标题基线为 94.2，42.86px 字号的可见字框中轴约为 78；
  // 使用固定中轴和与原稿文字一致的 central 基线，避免年号贴到上端。
  const headerCenterY = 78;
  const yearText = svgElement("text", {
    class: "selected-year-heading",
    x: 960,
    y: headerCenterY,
    "text-anchor": "middle",
    "dominant-baseline": "central",
  });
  yearText.style.writingMode = "horizontal-tb";
  yearText.style.textOrientation = "mixed";
  yearText.style.fontSize = "32px";
  yearText.style.fontFamily = LEFT_PANEL_FONT;
  yearText.style.fill = "#563905";
  setText(yearText, yearLabel);
  if (stageLabel) {
    // 月日继承时间标题的字体、字号和颜色，作为同一行完整纪年居中显示。
    const stageSpan = svgElement("tspan");
    stageSpan.textContent = ` · ${stageLabel}`;
    yearText.appendChild(stageSpan);
  }
  yearMarker.appendChild(yearText);
  svg.appendChild(yearMarker);
  // 以实际字框和右侧控件界定标题空间，长月日整体等比例缩小，不能压住品牌标题。
  const screenMatrix = svg.getScreenCTM();
  if (screenMatrix) {
    const inverse = screenMatrix.inverse();
    const svgX = (x, y) => new DOMPoint(x, y).matrixTransform(inverse).x;
    const brand = [...svg.querySelectorAll('text')].find((text) => normalizeText(text) === '宋朝');
    const controls = svg.querySelector('.space-aware-expansion-control');
    const brandBox = brand?.getBoundingClientRect();
    const controlBox = controls?.getBoundingClientRect();
    const left = brandBox ? svgX(brandBox.right, brandBox.top) + 32 : 690;
    const right = controlBox ? svgX(controlBox.left, controlBox.top) - 20 : 1385;
    if (headerLayout().compact) {
      // 时间以整个画板的水平中点为中心；比较按钮仍跟在时间右侧。
      const compactLeft = brandBox ? svgX(brandBox.right, brandBox.top) + 28 : 420;
      const viewBox = svg.viewBox.baseVal;
      const centerX = viewBox.x + viewBox.width / 2;
      yearText.setAttribute("text-anchor", "middle");
      yearText.setAttribute("x", String(centerX));
      yearText.setAttribute("y", String(headerLayout().centerY));
      yearText.style.fontSize = "24px";
      const maxWidth = Math.max(1, Math.min(330, 2 * (centerX - compactLeft), 2 * (headerLayout().undoX - 16 - centerX)));
      const width = yearText.getBBox().width;
      if (width > maxWidth) yearText.style.fontSize = `${24 * maxWidth / width}px`;
    } else {
      const availableWidth = Math.max(1, right - left);
      const textWidth = yearText.getBBox().width;
      yearText.setAttribute('x', String((left + right) / 2));
      if (textWidth > availableWidth) yearText.style.fontSize = `${32 * availableWidth / textWidth}px`;
    }
  }
}

function populateCenter(svg) {
  if (viewMode.value === "hierarchy") renderDynamicHierarchy(svg);
  else if (viewMode.value === "composition") renderDynamicComposition(svg);
  else renderDynamicEvolution(svg);
  renderSelectedYearHeader(svg);
}

function bindEntityTexts(svg) {
  const activeIds = new Set();
  for (const edge of hierarchyEdgesForView()) {
    activeIds.add(edge.parent);
    activeIds.add(edge.child);
  }
  for (const edge of staffEdgesForView()) {
    activeIds.add(edge.org);
    activeIds.add(edge.official);
  }

  d3.select(svg)
    .selectAll("text")
    .each(function () {
      if (this.closest(".dynamic-tree-layer, .dynamic-evolution-layer, .dynamic-composition-layer")) return;
      const entity = this.dataset.entityId
        ? entityMap.get(Number(this.dataset.entityId))
        : titleMap.get(normalizeText(this));
      if (!entity) return;
      const point = position(this);
      // 左侧详情标题和顶部信息卡由 updateDetails 单独处理。
      if (point && point.x < 500) return;
      this.dataset.entityId = String(entity.id);
      this.style.cursor = "pointer";
      this.style.transition = "opacity .18s ease";
      this.style.opacity = activeIds.has(entity.id) || activeTimepoints(entity.id).length ? "1" : "0.2";
      d3.select(this)
        .on("mouseenter", () => this.classList.add("svg-entity-hover"))
        .on("mouseleave", () => this.classList.remove("svg-entity-hover"))
        .on("click", (event) => {
          event.stopPropagation();
          selectLinkedEntity(entity.id);
        });
    });
}

function setupDetailPanel(svg) {
  const panelNodes = [...svg.children].filter((element) => {
    if (["defs", "style", "image"].includes(element.tagName.toLowerCase())) return false;
    let bounds;
    try {
      bounds = element.getBBox();
    } catch {
      return false;
    }
    return bounds.x >= 70
      && bounds.y >= 480
      && bounds.x + bounds.width <= 482
      && bounds.y + bounds.height <= 885;
  });
  if (!panelNodes.length) return;

  const panelGroup = document.createElementNS("http://www.w3.org/2000/svg", "g");
  panelGroup.classList.add("detail-panel-group");
  if (detailPanelShift()) panelGroup.setAttribute("transform", `translate(0 ${detailPanelShift()})`);
  svg.insertBefore(panelGroup, panelNodes[0]);
  panelNodes.forEach((node) => panelGroup.appendChild(node));
  // 标题与年份文字的位置写在自身 transform 上，上面的 getBBox 判定取不到它们；
  // 详情框整组上移时须一并纳入，否则标题会留在原位压住正文。
  [findTextAt(svg, 99.85, 505.87), findTextAt(svg, 189.74, 502.91)]
    .filter((node) => node && !panelGroup.contains(node))
    .forEach((node) => panelGroup.appendChild(node));
  panelGroup.__topRightBorder = [...panelGroup.querySelectorAll("polyline")].find((polyline) => (
    (polyline.getAttribute("points") || "").includes("475.49 497.57 308.55 497.57")
  ));
  panelGroup.__topLeftBorder = [...panelGroup.querySelectorAll("polyline")].find((polyline) => (
    (polyline.getAttribute("points") || "").startsWith("92.34 497.57")
  ));
  panelGroup.__topRightBorder?.classList.add("detail-panel-frame");
  panelGroup.__topLeftBorder?.classList.add("detail-panel-frame");
  panelGroup.querySelectorAll("polyline").forEach((polyline) => {
    const points = polyline.getAttribute("points") || "";
    if (points.includes(String(DETAIL_PANEL_DESIGN_BOTTOM))) {
      polyline.setAttribute("points", points
        .replaceAll(String(DETAIL_PANEL_DESIGN_BOTTOM), String(detailPanelBottom()))
        .replaceAll("475.49", String(DETAIL_PANEL_RIGHT)));
    }
  });

  const defs = svg.querySelector("defs") || svg.insertBefore(
    document.createElementNS("http://www.w3.org/2000/svg", "defs"),
    svg.firstChild
  );
  const clipPath = document.createElementNS("http://www.w3.org/2000/svg", "clipPath");
  clipPath.id = "detail-panel-content-clip";
  clipPath.setAttribute("clipPathUnits", "userSpaceOnUse");
  const clipRect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  clipRect.setAttribute("x", "88");
  clipRect.setAttribute("y", String(DETAIL_PANEL_CONTENT_TOP));
  clipRect.setAttribute("width", String(371 - LEFT_COLUMN_NARROW + leftExtra()));
  clipRect.setAttribute("height", String(352.41 + 524.81 - DETAIL_PANEL_CONTENT_TOP + detailPanelExtension()));
  clipPath.appendChild(clipRect);
  defs.appendChild(clipPath);

  const scrollViewport = document.createElementNS("http://www.w3.org/2000/svg", "g");
  scrollViewport.classList.add("detail-panel-scroll-viewport");
  scrollViewport.setAttribute("clip-path", "url(#detail-panel-content-clip)");
  // 仅对正文施加窄渐隐，标题、边框与滚动条保持清晰。
  const fadeHeight = 6;
  const fadeBottom = Number(clipRect.getAttribute("y")) + Number(clipRect.getAttribute("height"));
  const gradient = svgElement("linearGradient", {
    id: "detail-panel-edge-gradient", gradientUnits: "userSpaceOnUse",
    x1: 0, x2: 0, y1: DETAIL_PANEL_CONTENT_TOP, y2: fadeBottom,
  });
  const fadeRatio = fadeHeight / (fadeBottom - DETAIL_PANEL_CONTENT_TOP);
  const topFade = svgElement("stop", { offset: 0, "stop-color": "white", "stop-opacity": 1 });
  const bottomFade = svgElement("stop", { offset: 1, "stop-color": "white", "stop-opacity": 1 });
  gradient.append(
    topFade,
    svgElement("stop", { offset: fadeRatio, "stop-color": "white" }),
    svgElement("stop", { offset: 1 - fadeRatio, "stop-color": "white" }),
    bottomFade,
  );
  const mask = svgElement("mask", {
    id: "detail-panel-edge-mask", maskUnits: "userSpaceOnUse",
    x: 88, y: DETAIL_PANEL_CONTENT_TOP,
    width: clipRect.getAttribute("width"), height: clipRect.getAttribute("height"),
    style: "mask-type:alpha",
  });
  const fadeRect = clipRect.cloneNode(false);
  fadeRect.setAttribute("fill", "url(#detail-panel-edge-gradient)");
  mask.appendChild(fadeRect);
  defs.append(gradient, mask);
  scrollViewport.setAttribute("mask", "url(#detail-panel-edge-mask)");
  const scrollContent = document.createElementNS("http://www.w3.org/2000/svg", "g");
  scrollContent.classList.add("detail-panel-scroll-content");
  scrollViewport.appendChild(scrollContent);
  panelGroup.appendChild(scrollViewport);

  const bodyPositions = [
    [101.29, 570.06],
    [100.33, 536.92],
    [101.29, 783.54],
    [100.33, 750.4],
    [100.33, 846.08],
  ];
  const contentNodes = bodyPositions
    .map(([x, y]) => findTextAt(svg, x, y))
    .filter(Boolean);
  const labelTemplate = findTextAt(svg, 100.33, 536.92)?.cloneNode(false);
  const contentTemplate = findTextAt(svg, 101.29, 570.06)?.cloneNode(false);
  contentNodes.forEach((node) => node.remove());
  if (labelTemplate && contentTemplate) {
    const sectionLayer = document.createElementNS("http://www.w3.org/2000/svg", "g");
    sectionLayer.classList.add("detail-panel-sections");
    sectionLayer.setAttribute("transform", `translate(${-DETAIL_CONTENT_LEFT_SHIFT} 0)`);
    for (const key of DETAIL_PANEL_SECTION_KEYS) {
      const label = labelTemplate.cloneNode(false);
      label.dataset.detailSectionLabel = key;
      const content = contentTemplate.cloneNode(false);
      content.dataset.detailSectionContent = key;
      sectionLayer.append(label, content);
    }
    scrollContent.appendChild(sectionLayer);
  }

  const scrollTrack = [...panelGroup.querySelectorAll("rect")].find((rect) => (
    Math.abs(Number(rect.getAttribute("x")) - 471.34) < 1
    && Math.abs(Number(rect.getAttribute("y")) - 524.81) < 1
    && Number(rect.getAttribute("height")) > 300
  ));
  const scrollThumb = [...panelGroup.querySelectorAll("rect")].find((rect) => (
    Math.abs(Number(rect.getAttribute("x")) - 471.34) < 1
    && Math.abs(Number(rect.getAttribute("y")) - 524.81) < 1
    && Number(rect.getAttribute("height")) > 20
    && Number(rect.getAttribute("height")) < 200
  ));
  if (scrollTrack) {
    scrollTrack.removeAttribute("class");
    scrollTrack.classList.add("detail-panel-scroll-track");
    scrollTrack.setAttribute("x", String(headerLayout().compact ? leftFrameRight() - 10 : 465.25 - LEFT_COLUMN_NARROW));
    scrollTrack.setAttribute("y", String(DETAIL_PANEL_CONTENT_TOP));
    scrollTrack.setAttribute("width", "1.5");
    scrollTrack.setAttribute("rx", "0.75");
    scrollTrack.setAttribute("fill", "#563905");
    scrollTrack.setAttribute("opacity", "0.2");
    scrollTrack.setAttribute("height", String(352.41 + 524.81 - DETAIL_PANEL_CONTENT_TOP + detailPanelExtension()));
  }
  if (scrollThumb) {
    scrollThumb.removeAttribute("class");
    scrollThumb.classList.add("detail-panel-scroll-thumb");
    scrollThumb.setAttribute("x", String(headerLayout().compact ? leftFrameRight() - 11 : 464.25 - LEFT_COLUMN_NARROW));
    scrollThumb.setAttribute("width", "3.5");
    scrollThumb.setAttribute("rx", "1.75");
    scrollThumb.setAttribute("fill", "#563905");
    scrollThumb.setAttribute("opacity", "0.62");
  }

  const scrollHitArea = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  scrollHitArea.classList.add("detail-panel-scroll-hit-area");
  scrollHitArea.setAttribute("x", String(DETAIL_PANEL_BOUNDS.x));
  scrollHitArea.setAttribute("y", String(DETAIL_PANEL_CONTENT_TOP));
  scrollHitArea.setAttribute("width", String(DETAIL_PANEL_BOUNDS.width + leftExtra()));
  scrollHitArea.setAttribute("height", String(352.41 + 524.81 - DETAIL_PANEL_CONTENT_TOP + detailPanelExtension()));
  scrollHitArea.setAttribute("fill", "transparent");
  scrollHitArea.setAttribute("pointer-events", "all");
  scrollHitArea.style.cursor = "default";
  panelGroup.insertBefore(scrollHitArea, scrollViewport);
  if (scrollThumb) panelGroup.appendChild(scrollThumb);

  const updateScroll = () => {
    const contentBottom = Number(scrollContent.dataset.contentBottom || DETAIL_PANEL_FIRST_LABEL_Y);
    const viewportBottom = detailPanelViewportBottom();
    // 自动分配与手动边界共用实际视口，不能保留重排前的裁剪/命中范围。
    const clipHeight = Math.max(0, 352.41 + 524.81 - DETAIL_PANEL_CONTENT_TOP + detailPanelExtension());
    for (const element of [clipRect, fadeRect, mask, scrollHitArea, scrollTrack]) element?.setAttribute("height", String(clipHeight));
    gradient.setAttribute("y2", String(DETAIL_PANEL_CONTENT_TOP + clipHeight));
    const ratio = Math.min(0.5, fadeHeight / Math.max(1, clipHeight));
    gradient.children[1].setAttribute("offset", String(ratio));
    gradient.children[2].setAttribute("offset", String(1 - ratio));
    const maxScroll = Math.max(0, contentBottom - viewportBottom);
    detailPanelScrollOffset = Math.max(0, Math.min(maxScroll, detailPanelScrollOffset));
    scrollContent.setAttribute("transform", `translate(0 ${-detailPanelScrollOffset})`);
    topFade.setAttribute("stop-opacity", String(1 - Math.min(1, detailPanelScrollOffset / fadeHeight)));
    bottomFade.setAttribute("stop-opacity", String(1 - Math.min(1, (maxScroll - detailPanelScrollOffset) / fadeHeight)));
    if (!scrollTrack || !scrollThumb) return;
    const trackY = Number(scrollTrack.getAttribute("y"));
    const trackHeight = Number(scrollTrack.getAttribute("height"));
    const contentHeight = Math.max(1, contentBottom - DETAIL_PANEL_FIRST_LABEL_Y);
    const viewportHeight = viewportBottom - DETAIL_PANEL_FIRST_LABEL_Y;
    const proportionalThumbHeight = trackHeight * viewportHeight / contentHeight;
    const thumbHeight = Math.max(30, Math.min(96, trackHeight, proportionalThumbHeight));
    const thumbTravel = trackHeight - thumbHeight;
    const thumbY = trackY + (maxScroll ? detailPanelScrollOffset / maxScroll * thumbTravel : 0);
    scrollThumb.setAttribute("y", String(thumbY));
    scrollThumb.setAttribute("height", String(thumbHeight));
    scrollTrack.style.display = maxScroll ? "" : "none";
    scrollThumb.style.display = maxScroll ? "" : "none";
    scrollThumb.style.cursor = maxScroll ? "grab" : "default";
  };
  panelGroup.__updateDetailScroll = updateScroll;

  const scrollDetailPanel = (event) => {
    event.preventDefault();
    event.stopPropagation();
    const renderedHeight = svg.getBoundingClientRect().height || svg.viewBox.baseVal.height;
    detailPanelScrollOffset += event.deltaY * svg.viewBox.baseVal.height / renderedHeight;
    updateScroll();
  };
  // 正文链接位于 scrollViewport，空白区域由底层 hit area 承接；
  // 两层都监听滚轮，保持整个详情框可滚动。
  scrollViewport.addEventListener("wheel", scrollDetailPanel, { passive: false });
  scrollHitArea.addEventListener("wheel", scrollDetailPanel, { passive: false });

  if (scrollThumb) {
    d3.select(scrollThumb).call(
      d3.drag()
        .on("start", (event) => {
          event.sourceEvent?.stopPropagation();
          scrollThumb.style.cursor = "grabbing";
        })
        .on("drag", (event) => {
          const contentBottom = Number(scrollContent.dataset.contentBottom || DETAIL_PANEL_FIRST_LABEL_Y);
          const maxScroll = Math.max(0, contentBottom - detailPanelViewportBottom());
          const trackHeight = Number(scrollTrack?.getAttribute("height") || 352.41 + detailPanelExtension());
          const thumbHeight = Number(scrollThumb.getAttribute("height"));
          const thumbTravel = Math.max(1, trackHeight - thumbHeight);
          detailPanelScrollOffset += event.dy * maxScroll / thumbTravel;
          updateScroll();
        })
        .on("end", updateScroll)
    );
  }

}

const EVOLUTION_EFFECT_LABELS = {
  activate: "启用",
  preserve: "普通记载",
  deactivate: "罢废",
  ignore: "拟议未行",
};

const EVOLUTION_EVENT_TYPE_LABELS = {
  establish: "建置",
  restore: "复置",
  abolish: "罢废",
  rename: "改称",
  reorganize: "改置",
  merge: "合并",
  split: "分拆",
  incorporate: "并入",
  duty_transfer: "职掌移交",
  affiliation_change: "隶属变化",
  staffing_change: "编制变化",
  record: "一般记载",
};

const EVOLUTION_TIME_TYPE_LABELS = {
  exact: "明确时间点",
  range: "明确连续区间",
  bounded: "模糊时间边界",
  undated: "年代未明",
  unresolved: "时间待核查",
  pre_song: "宋前资料",
};

function evidenceLinesForKeys(keys, fallbackQuotation = "") {
  const citations = uniqueEvidenceCitations((keys || []).flatMap(key => props.data.citations?.[key] || []));
  const uniqueValues = (field) => [...new Set(
    citations.map((item) => item[field]).filter(Boolean),
  )];
  const quotation = uniqueValues("quotation").join("；") || fallbackQuotation;
  const source = uniqueValues("citation").join("；");
  const note = uniqueValues("note").join("；");
  return {
    quotation: quotation || "当前记录没有可展示的逐字引文。",
    quotations: evidenceHighlightTerms([
      ...uniqueValues("quotation"),
      ...(fallbackQuotation ? [fallbackQuotation] : []),
    ]),
    source: source || "当前记录没有单列出处。",
    note: note || "无补充校勘说明。",
  };
}

function evidenceLines(key, fallbackQuotation = "") {
  return evidenceLinesForKeys([key], fallbackQuotation);
}

async function runEvidenceReview(timepointId, citationRowId, key, expectedQuotation) {
  const existing = evidenceReviewResults.get(key);
  if (existing?.status === "loading" || existing?.verdict) return;
  const generation = evidenceReviewGeneration;
  evidenceReviewController?.abort();
  const controller = new AbortController();
  evidenceReviewController = controller;
  evidenceReviewResults.set(key, { status: "loading" });
  refreshTemplate();
  try {
    const result = await requestEvidenceReview(timepointId, citationRowId, controller.signal);
    const selected = selectedEvolutionItem.value;
    if (
      generation !== evidenceReviewGeneration
      || selected?.kind !== "timepoint"
      || Number(selected.id) !== Number(timepointId)
      || Number(result.timepoint_id) !== Number(timepointId)
      || Number(result.citation_row_id) !== Number(citationRowId)
      || (props.data.citations?.[`T${timepointId}`] || [])
        .find((citation) => Number(citation.id) === Number(citationRowId))?.quotation !== expectedQuotation
    ) return;
    evidenceReviewResults.set(key, { ...result, status: "complete" });
    evidenceReviewAnnouncement.value = result.verdict === "supported"
      ? "本条引文支持该事件"
      : result.verdict === "contradicted"
        ? "本条引文与该事件冲突"
        : result.verdict === "irrelevant"
          ? "本条引文与该事件完全无关，属于高风险错误"
          : "本条引文相关，但证据不足";
  } catch (reason) {
    if (reason?.name === "AbortError" || generation !== evidenceReviewGeneration) return;
    evidenceReviewResults.set(key, { status: "error", code: reason?.code || "service_unavailable" });
    evidenceReviewAnnouncement.value = "引文核验未完成，可以重试";
  } finally {
    if (evidenceReviewController === controller) evidenceReviewController = null;
    if (generation === evidenceReviewGeneration) refreshTemplate();
  }
}

async function hydrateEvidenceReview(timepointId, citation, key) {
  if (evidenceReviewResults.has(key) || evidenceReviewHydratedKeys.has(key)) return;
  evidenceReviewHydratedKeys.add(key);
  try {
    const result = await requestCachedEvidenceReview(timepointId, citation.id);
    if (!result) return;
    const currentQuotation = (props.data.citations?.[`T${timepointId}`] || [])
      .find((item) => Number(item.id) === Number(citation.id))?.quotation;
    if (
      currentQuotation !== citation.quotation
      || Number(result.timepoint_id) !== Number(timepointId)
      || Number(result.citation_row_id) !== Number(citation.id)
    ) return;
    evidenceReviewResults.set(key, { ...result, status: "complete" });
    const selected = selectedEvolutionItem.value;
    if (selected?.kind === "timepoint" && Number(selected.id) === Number(timepointId)) {
      refreshTemplate();
    }
  } catch {
    // 持久化缓存读取失败时保留手动核验按钮，不自动调用模型。
  }
}

function memberTimeLabel(member) {
  const row = timepointRowById.get(member?.timepointId) || {};
  return formatStandardTime({
    yearStart: member?.yearStart ?? row.year_start,
    yearEnd: member?.yearEnd ?? row.year_end,
    month: row.month,
    day: row.day,
    isLeapMonth: row.is_leap_month,
    rawTime: member?.rawTime || row.raw_time,
  });
}

function eventTimeLabel(event) {
  const row = timepointRowById.get(event?.id) || {};
  return formatStandardTime({
    yearStart: event?.yearStart ?? row.year_start,
    yearEnd: event?.yearEnd ?? row.year_end,
    month: row.month,
    day: row.day,
    isLeapMonth: row.is_leap_month,
    rawTime: event?.rawTime || row.raw_time,
  });
}

function relationEndpointLabel(member) {
  const entity = entityMap.get(member?.entityId);
  return `${entity?.title || `#${member?.entityId}`}（${memberTimeLabel(member)}）`;
}

function evolutionComparisonText(comparison) {
  if (!comparison) return "距入口年份未定";
  if (comparison.kind === "timepoint") return comparison.label;
  return comparison.endpoints.map((endpoint) => (
    `${endpoint.role === "source" ? "来源" : "目标"} ${titleOf(endpoint.entityId)}：${endpoint.label}`
  )).join("；") || "距入口年份未定";
}

function evolutionCurrentEntryText() {
  const entryYear = evolutionEntryYear();
  const currentYear = currentCanvasYear();
  const suffix = entryYear === currentYear
    ? ""
    : `；当前年份：${currentYear}年（${formatYearOffset(entryYear, currentYear)}）`;
  return `入口年份：${entryYear}年${suffix}`;
}

function relationEndpointDictionaryOriginal(relation) {
  const entityIds = [...new Set(
    [...(relation.sourceMembers || []), ...(relation.targetMembers || [])]
      .map((member) => member.entityId)
      .filter((entityId) => entityId != null),
  )];
  const entries = entityIds.map((entityId) => {
    const entity = entityMap.get(entityId);
    const original = entityDictionaryOriginal(entityDictionary(entity));
    return original ? `【${entity?.title || `#${entityId}`}】\n${original}` : "";
  }).filter(Boolean);
  return entries.join("\n\n") || "关系端点未匹配到辞典原文词条。";
}

// 层级连线的点选区：只取连线落到下级的那一竖段（同级各线在此不重叠），加宽透明描边便于点中。
function appendLinkHitArea(layer, polyline, segment, edge) {
  const hit = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
  hit.setAttribute("class", "dynamic-tree-link-hit");
  hit.setAttribute("points", segment.map((point) => point.join(",")).join(" "));
  hit.setAttribute("fill", "none");
  hit.setAttribute("stroke", "transparent");
  hit.setAttribute("stroke-width", "12");
  hit.setAttribute("pointer-events", "stroke");
  hit.style.cursor = "pointer";
  const parent = entityMap.get(edge.parent);
  const child = entityMap.get(edge.child);
  const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
  title.textContent = `查看依据：${parent?.title || edge.parent} → ${child?.title || edge.child}`;
  hit.appendChild(title);
  const selected = () => polyline.classList.contains("is-selected-relation");
  hit.addEventListener("mouseenter", () => {
    if (selected()) return;
    polyline.style.stroke = "#563905";
    polyline.style.strokeWidth = "2px";
  });
  hit.addEventListener("mouseleave", () => {
    if (selected()) return;
    polyline.style.removeProperty("stroke");
    polyline.style.removeProperty("stroke-width");
  });
  hit.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    selectHierarchyLink(edge);
  });
  layer.appendChild(hit);
}

// 被“参‘某’条”引用的词条原文，按词条名缓存；读完后重画详情。
const referencedDictionaryEntries = new Map();
function referencedDictionaryEntry(title) {
  const cached = referencedDictionaryEntries.get(title);
  if (cached) return cached;
  const state = { status: "loading", entry: null };
  referencedDictionaryEntries.set(title, state);
  fetch(`/api/dictionary/entry?title=${encodeURIComponent(title)}`, { cache: "no-store" })
    .then((response) => (response.ok ? response.json() : null))
    .then((entry) => {
      state.status = entry && !entry.error ? "loaded" : "missing";
      state.entry = entry && !entry.error ? entry : null;
    })
    .catch(() => { state.status = "missing"; })
    .finally(() => {
      const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
      if (svg) updateDetails(svg, { refreshTimeline: false });
    });
  return state;
}

function hierarchyLinkRelationIds(edge) {
  return (edge.sourceRelationIds?.length ? edge.sourceRelationIds : [edge.id]).filter((id) => id != null);
}

function selectHierarchyLink(edge) {
  const current = hierarchySelectedLink.value;
  const deselect = current?.parentId === edge.parent && current?.childId === edge.child;
  hierarchySelectedLink.value = deselect ? null : { parentId: edge.parent, childId: edge.child };
  stripSelectedRelation.value = null;
  const relationIds = hierarchyLinkRelationIds(edge);
  emit("selection-change", deselect ? null : {
    kind: "relation",
    id: relationIds[0],
    entityId: edge.child,
    relatedEntityIds: [edge.parent, edge.viaCollective].filter((id) => id != null),
    item: { evidenceKeys: relationIds.map((id) => `R${id}`), hierarchyLink: true },
  });
  detailPanelScrollOffset = 0;
  refreshTemplate();
}

// 层级图中点选上下级连线时的详情：
// - 依据原文：只摘录来源词条中作为依据的整段（字面点到关系另一端名称的段落），逐条注出自哪一条；
// - 两端（及统称）各自的词条原文全文照列，其中点到关系另一端名称的整段高亮。不加推断性说明。
function hierarchyLinkDetailPayload() {
  const link = hierarchySelectedLink.value;
  const edge = (currentSnapshot.value?.hierarchyEdges || [])
    .find((item) => item.parent === link?.parentId && item.child === link?.childId);
  if (!edge) return null;
  const via = edge.viaCollective != null ? entityMap.get(edge.viaCollective) : null;
  return relationBasisPayload({
    source: entityMap.get(edge.parent),
    target: entityMap.get(edge.child),
    via,
    relationIds: hierarchyLinkRelationIds(edge),
    relationLabel: via ? `上下级机构（经统称“${via.title}”）` : "上下级机构",
  });
}

// 时间线里点选的关系（分合、演变等）：格式与层级连线的关系详情相同
function stripRelationDetailPayload() {
  const relation = stripSelectedRelation.value;
  if (!relation) return null;
  return relationBasisPayload({
    source: entityMap.get(relation.source),
    target: entityMap.get(relation.target),
    relationIds: [relation.id],
    relationLabel: String(relation.display_relation_type || relation.relation_type || "关联"),
  });
}

// 时间线里点关系：跳到该记载的年份，层级展开到关系两端（两端各自的上级路径取并集），详情显示这条关系
function selectStripRelation(relation, year) {
  if (!relation) return;
  hierarchySelectedLink.value = null;
  stripSelectedRelation.value = relation;
  const keepSelected = selectedId.value;
  const ends = [relation.source, relation.target].map((id) => entityMap.get(id)).filter((entity) => entity?.type === "机构");
  const reveal = () => {
    selectedId.value = keepSelected;
    if (viewMode.value === "hierarchy") revealHierarchyEntities(ends);
  };
  emit("selection-change", {
    kind: "relation",
    id: relation.id,
    entityId: relation.target,
    relatedEntityIds: [relation.source].filter((id) => id != null),
    item: { evidenceKeys: [relation.evidence_key || `R${relation.id}`] },
  });
  detailPanelScrollOffset = 0;
  const [start, end] = selectedRange.value;
  if (Number.isFinite(year) && !(start === year && end === year)) {
    commitTimelineRange([year, year], { beforeRender: reveal });
    return;
  }
  reveal();
  refreshTemplate();
}

// 同时展开到几个机构：逐个求上级路径后取并集（focusHierarchyContext 一次只管一个机构）
function revealHierarchyEntities(entities) {
  const present = entities.filter((entity) => entityActive(entity.id));
  if (!present.length) return;
  const paths = [], subordinateGroups = [], institutionGroups = [];
  for (const entity of present) {
    focusHierarchyContext(entity, true);
    paths.push(...expandedHierarchyPath);
    subordinateGroups.push(...expandedSubordinateGroupIds);
    institutionGroups.push(...expandedInstitutionGroupIds);
  }
  expandedHierarchyPath = [...new Set(paths)];
  expandedSubordinateGroupIds = [...new Set(subordinateGroups)];
  expandedInstitutionGroupIds = [...new Set(institutionGroups)];
}

function relationBasisPayload({ source: parent, target: child, via = null, relationIds, relationLabel }) {
  if (!parent && !child) return null;
  const keys = relationIds.map((id) => `R${id}`);
  const parties = [parent, child, via].filter(Boolean);
  const sourceEntries = [];
  const seen = new Set();
  for (const id of relationIds) {
    for (const record of props.data.relationshipSources?.[String(id)] || []) {
      for (const entry of record.entries || []) {
        const key = `${entry.id || ""}|${entry.title || ""}|${entry.page || ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        sourceEntries.push(entry);
      }
    }
  }
  const loaded = relationIds.every((id) => Object.prototype.hasOwnProperty.call(props.data.relationshipSources || {}, String(id)));
  // 出自 ownTitle 词条（或属于 ownEntity）的原文，依据段是点到其余各方名称的整段
  const paragraphsFor = (text, ownTitle, ownEntity = null) => basisParagraphs(text, parties
    .filter((entity) => entity !== ownEntity && entity.title !== ownTitle)
    .flatMap((entity) => relationMentionNames(entity.title, ownTitle)));
  const excerpts = sourceEntries.map((entry) => {
    const text = String(entry.originalText || entry.text || "").trim();
    const own = parties.find((entity) => entity.title === entry.title) || null;
    const paragraphs = paragraphsFor(text, entry.title, own);
    const page = entry.page == null || entry.page === "" ? "" : `第${entry.page}页`;
    return `${paragraphs.length ? paragraphs.join("\n") : text}\n——《宋代官制辞典》${page}“${entry.title || "未题名词条"}”条`;
  }).filter(Boolean);
  const excerptText = excerpts.length
    ? excerpts.join("\n\n")
    : loaded
      ? relationshipSourceOriginal(props.data, keys, { plain: true }).text
      : "正在读取该关系的来源词条原文…";
  const originalSection = (entity) => {
    if (!entity) return [];
    const text = entityDictionaryOriginal(entityDictionary(entity));
    const highlights = text ? paragraphsFor(text, entity.title, entity) : [];
    return [{
      label: `${entity.title}原文：`,
      value: text || "未匹配到辞典词条。",
      ...(highlights.length ? { highlightTerms: highlights, highlightStyle: "name" } : {}),
    }];
  };
  return {
    title: `${parent?.title || "未知"} → ${child?.title || "未知"}`,
    endpoints: parent && child ? [parent, child] : null,
    year: `${currentCanvasYear()}年截面`,
    yearBelowTitle: true,
    sections: [
      { label: "关系：", value: relationLabel },
      { label: "依据原文：", value: excerptText },
      ...(excerpts.length || !loaded ? [] : [{ label: "出处：", value: evidenceLinesForKeys(keys).source }]),
      ...originalSection(parent),
      ...originalSection(child),
      ...originalSection(via),
    ],
  };
}

function relationDetailPayload(relation) {
  const evidenceKey = relation.evidenceKey || `R${relation.id}`;
  const evidence = evidenceLines(evidenceKey, relation.quotation);
  const relationshipOriginal = relationshipSourceOriginal(props.data, [evidenceKey]);
  const comparison = evolutionSelectionComparison(
    { kind: "relation", id: relation.id, item: relation },
    evolutionEntryYear(),
  );
  const sources = (relation.sourceMembers || []).map(relationEndpointLabel).join("、");
  const targets = (relation.targetMembers || []).map(relationEndpointLabel).join("、");
  const endpointYears = [...new Set(
    [...(relation.sourceMembers || []), ...(relation.targetMembers || [])]
      .map((member) => memberTimeLabel(member)),
  )];
  return {
    title: relation.label,
    year: endpointYears.length ? endpointYears.join(" → ") : "年代未明",
    yearBelowTitle: true,
    sections: [
      {
        label: "层级跳转：",
        value: `前往${currentCanvasYear()}年层级图（自动展开）`,
        evidenceAction: {
          label: "打开层级",
          ariaLabel: `在${currentCanvasYear()}年打开层级图`,
          run: () => openHierarchyFromEvolution({
            entityId: evolutionReturnEntityId(),
            year: currentCanvasYear(),
            reason: "detail-action",
          }),
        },
      },
      { label: "关系：", value: relation.label },
      { label: "来源：", value: sources || "来源端点未完整记录。" },
      { label: "目标：", value: targets || "目标端点未完整记录。" },
      ...relationOriginalSections({
        relationshipLabel: relationshipOriginal.count > 1
          ? `关系来源词条原文（${relationshipOriginal.count}条）：`
          : "关系来源词条原文：",
        relationshipText: relationshipOriginal.text,
        dictionaryText: relationEndpointDictionaryOriginal(relation),
        quotation: evidence.quotation,
        highlightTerms: evidence.quotations,
      }),
      { label: "距入口年份：", value: evolutionComparisonText(comparison) },
      {
        label: "编码状态：",
        value: relation.implementationStatus === "unclassified"
          ? "旧前后演变关系，尚未结构化细分；界面不依据自由文本猜测。"
          : `结构化关系${relation.groupId ? `；事件组 ${relation.groupId}` : "；未设置事件组"}。`,
      },
      { label: "出处：", value: evidence.source },
      { label: "校勘说明：", value: evidence.note },
    ],
  };
}

function evolutionDetailPayload(svg) {
  const model = svg.__evolutionModel;
  const detailSelection = evolutionDetailSelection(
    selectedEvolutionItem.value,
    compositeSelectedEvent.value,
  );
  const selected = detailSelection.selectedEvolutionItem;
  const compositeEvent = detailSelection.compositeSelectedEvent;
  if (compositeEvent) {
    const subject = compositeEvent.subject || {};
    const eventTitle = compositeEvent.displayTitle || compositeEvent.subtype || "未载事件";
    const detailHeader = compositeEventDetailHeader(compositeEvent);
    const eventSummary = String(compositeEvent.displaySummary || "").trim();
    const summaryAddsInformation = eventSummary && eventSummary !== String(eventTitle).trim();
    const evidence = evidenceLinesForKeys(
      compositeEvent.evidenceKeys,
      compositeEvent.quotation || compositeEvent.displaySummary,
    );
    const relationshipOriginal = relationshipSourceOriginal(
      props.data,
      compositeEvent.evidenceKeys || [],
    );
    const dictionaryOriginal = entityDictionaryOriginal(entityDictionary(
      entityMap.get(subject.entityId ?? compositeEvent.entityId) || { title: subject.title },
    ));
    return {
      title: detailHeader.title,
      year: detailHeader.year,
      yearBelowTitle: compositeEvent.band === "institution",
      sections: [
        {
          label: "层级跳转：",
          value: `前往${compositeEvent.year ?? compositeEvent.yearStart ?? currentCanvasYear()}年层级图（自动展开）`,
          evidenceAction: {
            label: "打开层级",
            ariaLabel: `在${compositeEvent.year ?? compositeEvent.yearStart ?? currentCanvasYear()}年打开层级图`,
            run: () => openHierarchyFromEvolution({
              entityId: subject.entityId ?? compositeEvent.entityId ?? selectedId.value,
              year: compositeEvent.year ?? compositeEvent.yearStart ?? currentCanvasYear(),
              reason: "detail-action",
            }),
          },
        },
        { label: "信息带：", value: compositeEvent.band === "institution" ? "机构结构演变" : compositeEvent.band === "staff" ? "官员 / 吏员 / 编制演变" : "职责演变" },
        { label: "事件：", value: eventTitle },
        ...relationOriginalSections({
          relationshipLabel: relationshipOriginal.count > 1
            ? `关系来源词条原文（${relationshipOriginal.count}条）：`
            : "关系来源词条原文：",
          relationshipText: relationshipOriginal.text || compositeEvent.quotation || "当前事件没有关系级原文。",
          dictionaryText: dictionaryOriginal || "当前主体未匹配到辞典原文词条。",
          quotation: evidence.quotation || compositeEvent.quotation || "未载引文。",
          highlightTerms: evidence.quotations,
        }),
        ...(summaryAddsInformation ? [{ label: "摘要：", value: eventSummary }] : []),
        { label: "出处：", value: evidence.source || "当前事件没有独立出处。" },
        { label: "不确定性：", value: compositeEvent.uncertainty || "未标注不确定性。" },
        {
          label: "订正状态：",
          value: compositeEvent.revisionStatus
            ? `已人工订正${compositeEvent.revisionId ? `（${compositeEvent.revisionId}）` : ""}`
            : "原始记录",
        },
        { label: "校勘说明：", value: evidence.note || "未载校勘说明。" },
      ],
    };
  }
  if (selected?.kind === "timepoint") {
    const event = selected.item;
    const entity = entityMap.get(event.entityId) || selectedEntity();
    const jumpComparison = evolutionSelectionComparison(selected, evolutionEntryYear());
    const jumpYear = jumpComparison?.year ?? currentCanvasYear();
    const jumpEntityId = event.entityId ?? entity?.id ?? selectedId.value;
    if (event.structuralHierarchyChange && event.hierarchyChange) {
      const change = event.hierarchyChange;
      const child = entityMap.get(change.childId);
      const previousParent = entityMap.get(change.previousParentId);
      const nextParent = entityMap.get(change.nextParentId);
      const evidence = evidenceLinesForKeys(event.evidenceKeys, event.quotation);
      const relationshipOriginal = relationshipSourceOriginal(props.data, event.evidenceKeys);
      const comparison = jumpComparison;
      const role = event.hierarchyRole === "subject"
        ? "本机构的上级发生变化"
        : event.hierarchyRole === "former_parent"
          ? "本机构失去一个直属下属"
          : "本机构新增一个直属下属";
      const hierarchySummary = [
        event.hierarchyChangeLabel || event.event,
        `本车道含义：${role}`,
        `变动机构：${child?.title || `#${change.childId}`}`,
        `原上级机构：${previousParent?.title || `#${change.previousParentId}`}`,
        `新上级机构：${nextParent?.title || `#${change.nextParentId}`}`,
      ].join("；");
      const derivationNote = "改隶事件根据相邻的无歧义年份中明确记载的上下级关系变化派生；同年存在多个上级时不作推断，也不改变相关机构的存废状态。";
      return {
        title: entity?.title || "层级变化",
        year: eventTimeLabel(event),
        sections: [
          {
            label: "层级跳转：",
            value: `前往${jumpYear}年层级图（自动展开）`,
            evidenceAction: {
              label: "打开层级",
              ariaLabel: `在${jumpYear}年打开层级图`,
              run: () => openHierarchyFromEvolution({
                entityId: jumpEntityId,
                year: jumpYear,
                reason: "detail-action",
              }),
            },
          },
          { label: "事件：", value: event.event || event.hierarchyChangeLabel || "改隶事件" },
          {
            label: "事件类型：",
            value: EVOLUTION_EVENT_TYPE_LABELS[event.eventType] || "隶属变化",
          },
          {
            label: relationshipOriginal.count > 1
              ? `关系来源词条原文（${relationshipOriginal.count}条）：`
              : "关系来源词条原文：",
            value: relationshipOriginal.text,
            highlightTerms: evidence.quotations,
          },
          {
            label: "存废判定：",
            value: `${EVOLUTION_EFFECT_LABELS[event.effect] || event.effect || "普通记载"}。关系箭头不参与这一判定。`,
          },
          {
            label: "时间精度：",
            value: `${EVOLUTION_TIME_TYPE_LABELS[event.timeType] || event.timeType || "未标注"}${event.parse_note ? `；${event.parse_note}` : ""}`,
          },
          { label: "距入口年份：", value: evolutionComparisonText(comparison) },
          { label: "相关关系：", value: hierarchySummary },
          { label: "出处：", value: evidence.source },
          { label: "校勘说明：", value: `${derivationNote}${evidence.note ? `；${evidence.note}` : ""}` },
        ],
      };
    }
    const dictionaryOriginal = entityDictionaryOriginal(entityDictionary(entity));
    const evidence = evidenceLines(`T${event.id}`, event.quotation);
    const citationRows = (props.data.citations?.[`T${event.id}`] || [])
      .filter((citation) => citation.id != null && citation.quotation);
    const reviewStateForCitation = (citation) => evidenceReviewResults.get(evidenceReviewKey(
      event.id,
      citation.id,
      `${event.event || ""}\u0000${citation.citation || ""}\u0000${citation.quotation}`,
    ));
    citationRows.forEach((citation) => {
      const key = evidenceReviewKey(
        event.id,
        citation.id,
        `${event.event || ""}\u0000${citation.citation || ""}\u0000${citation.quotation}`,
      );
      void hydrateEvidenceReview(event.id, citation, key);
    });
    const dictionaryReviewHighlights = citationRows.flatMap((citation) => (
      evidenceReviewDictionaryHighlights(reviewStateForCitation(citation), dictionaryOriginal)
    ));
    const comparison = evolutionSelectionComparison(selected, evolutionEntryYear());
    const related = (model?.relations || []).filter((relation) => (
      relation.sourceTimepointId === event.id || relation.targetTimepointId === event.id
    ));
    const contextSections = timepointContextSections({
      timeType: event.timeType,
      timeTypeLabel: EVOLUTION_TIME_TYPE_LABELS[event.timeType] || event.timeType,
      parseNote: event.parse_note,
      entryComparisonText: evolutionComparisonText(comparison),
      relatedRelationshipLabels: related.map((relation) => relation.label),
    });
    const citationNotes = [...new Set(citationRows.map((citation) => citation.note).filter(Boolean))]
      .join("；");
    const citationSections = citationRows.flatMap((citation, index) => {
      const reviewKey = evidenceReviewKey(
        event.id,
        citation.id,
        `${event.event || ""}\u0000${citation.citation || ""}\u0000${citation.quotation}`,
      );
      const state = reviewStateForCitation(citation);
      const suffix = citationRows.length > 1 ? `（${index + 1}/${citationRows.length}）` : "";
      return [
        {
          label: `原文引文${suffix}：`,
          value: citation.quotation,
          highlightTerms: evidenceReviewQuotationHighlights(state, citation.quotation),
          evidenceAction: {
            label: evidenceReviewButtonLabel(state),
            disabled: state?.status === "loading" || Boolean(state?.verdict),
            ariaLabel: `核验第 ${index + 1} 条引文是否支持当前事件`,
            run: () => runEvidenceReview(event.id, citation.id, reviewKey, citation.quotation),
          },
        },
        ...evidenceReviewSections(state),
        { label: `出处${suffix}：`, value: citation.citation || "当前记录没有单列出处。" },
      ];
    });
    return {
      title: entity?.title || "时间节点",
      year: eventTimeLabel(event),
      sections: [
        {
          label: "层级跳转：",
          value: `前往${jumpYear}年层级图（自动展开）`,
          evidenceAction: {
            label: "打开层级",
            ariaLabel: `在${jumpYear}年打开层级图`,
            run: () => openHierarchyFromEvolution({
              entityId: jumpEntityId,
              year: jumpYear,
              reason: "detail-action",
            }),
          },
        },
        { label: "事件：", value: event.event || "原文未单列事件名。" },
        {
          label: "事件类型：",
          value: EVOLUTION_EVENT_TYPE_LABELS[event.eventType] || event.eventType || "一般记载",
        },
        {
          label: "词条原文：",
          value: dictionaryOriginal || "当前实体未匹配到辞典原文词条。",
          highlightTerms: dictionaryReviewHighlights,
        },
        ...contextSections,
        ...(citationSections.length ? citationSections : [
          { label: "原文引文：", value: evidence.quotation },
          { label: "出处：", value: evidence.source },
        ]),
        ...(citationNotes ? [{ label: "校勘说明：", value: citationNotes }] : []),
      ],
    };
  }

  if (selected?.kind === "relation") {
    return relationDetailPayload(selected.item);
  }

  const entity = selectedEntity();
  if (!entity) return null;
  const lane = model?.lanes?.find((item) => item.entityId === entity.id);
  const relations = (model?.relations || []).filter((relation) => (
    relation.sourceEntityId === entity.id || relation.targetEntityId === entity.id
  ));
  const timepoints = props.data.timepoints[String(entity.id)] || [];
  const resolvedDictionary = entityDictionary(entity);
  const dictionary = resolvedDictionary.via ? {} : (resolvedDictionary.entry || {});
  const dictionaryOriginal = entityDictionaryOriginal(resolvedDictionary);
  const segmentLabel = lane?.segments?.length
    ? lane.segments.map((segment) => `${segment.startYear}—${segment.endYear}`).join("；")
    : "当前算法未确认宋代存续段。";
  const jumpYear = currentCanvasYear();
  return {
    title: entity.title,
    year: `${timepoints.length} 个时间点`,
    sections: [
      {
        label: "层级跳转：",
        value: `前往${jumpYear}年层级图（自动展开）`,
        evidenceAction: {
          label: "打开层级",
          ariaLabel: `在${jumpYear}年打开层级图`,
          run: () => openHierarchyFromEvolution({
            entityId: entity.id,
            year: jumpYear,
            reason: "detail-action",
          }),
        },
      },
      { label: "实体类型：", value: entity.type },
      { label: "入口上下文：", value: evolutionCurrentEntryText() },
      {
        label: "词条原文：",
        value: dictionaryOriginal || "当前实体未匹配到辞典原文词条。",
      },
      { label: "确认存续段：", value: segmentLabel },
      {
        label: "时间节点：",
        value: timepoints.length
          ? timepoints.map((item) => `${formatStandardTime(item)}：${item.event || item.quotation || "未载事件"}`).join("；")
          : "没有时间节点。",
      },
      {
        label: "结构化关系：",
        value: relations.length
          ? relations.map((relation) => relation.label).join("；")
          : "没有直接演变关系。",
      },
      {
        label: "数据异常：",
        value: lane?.anomalies?.length
          ? `${lane.anomalies.length} 项时间链异常；各链按断开的轨道展示，不自动补线。`
          : "未发现多链头、悬空链接或环。",
      },
      {
        label: "职源与沿革：",
        // 借用来源词条时只摘提到本实体的句子，不挪用来源词条讲别的机构的整段沿革。
        value: dictionary.origin || dictionary.text
          || resolvedDictionary.sourceEntries.flatMap((entry) => {
            const found = sourceMentions(entry, entity.title);
            return [...found.other, ...found.origin, ...found.duty, ...found.composition]
              .map((text) => `据“${entry.title}”条：${text}`);
          }).join("\n")
          || "原文未单列职源与沿革。",
      },
      {
        label: "出处：",
        value: dictionary.source || dictionary.catalog || dictionary.page
          || (resolvedDictionary.via ? `本实体无独立词条，见${entrySourceLabel(resolvedDictionary.entry)}` : "")
          || "当前实体未匹配到辞典词条。",
      },
    ],
  };
}

function updateEvolutionDetails(svg, payloadOverride = null) {
  const payload = payloadOverride || evolutionDetailPayload(svg);
  if (!payload) return;
  const detailHeader = layoutDetailHeader(svg, payload.title, payload.year, {
    forceStacked: payload.yearBelowTitle === true,
    endpoints: payload.endpoints,
  });

  const sectionLayer = svg.querySelector(".detail-panel-sections");
  if (!sectionLayer) return;
  let labels = [...sectionLayer.querySelectorAll("[data-detail-section-label]")];
  let contents = [...sectionLayer.querySelectorAll("[data-detail-section-content]")];
  while (labels.length < payload.sections.length && labels[0] && contents[0]) {
    const index = labels.length;
    const label = labels[0].cloneNode(false);
    const content = contents[0].cloneNode(false);
    label.dataset.detailSectionLabel = `dynamic-${index}`;
    content.dataset.detailSectionContent = `dynamic-${index}`;
    sectionLayer.append(label, content);
    labels.push(label);
    contents.push(content);
  }
  sectionLayer.querySelectorAll(".detail-evidence-action").forEach((node) => node.remove());

  let cursorY = DETAIL_PANEL_FIRST_LABEL_Y + detailHeader.contentOffsetY;
  labels.forEach((label, index) => {
    const content = contents[index];
    const section = payload.sections[index];
    if (!label || !content) return;
    if (!section) {
      label.style.display = "none";
      content.style.display = "none";
      return;
    }
    label.style.display = "";
    content.style.display = "";
    label.setAttribute("transform", `translate(100.33 ${cursorY})`);
    label.style.fill = "#351704";
    label.style.cursor = "default";
    d3.select(label).on("click.detail-field-link", null);
    setText(label, section.label);
    if (section.evidenceAction) {
      const action = document.createElementNS("http://www.w3.org/2000/svg", "g");
      action.classList.add("detail-evidence-action");
      action.setAttribute("role", "button");
      action.setAttribute("tabindex", section.evidenceAction.disabled ? "-1" : "0");
      action.setAttribute("aria-label", section.evidenceAction.ariaLabel);
      action.setAttribute("aria-disabled", section.evidenceAction.disabled ? "true" : "false");

      const hit = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      hit.classList.add("detail-evidence-action-hit");
      hit.setAttribute("x", String(374 + leftExtra()));
      hit.setAttribute("y", String(cursorY - 21));
      hit.setAttribute("width", "73");
      hit.setAttribute("height", "30");
      const surface = document.createElementNS("http://www.w3.org/2000/svg", "line");
      surface.classList.add("detail-evidence-action-surface");
      surface.setAttribute("x1", String(387 + leftExtra()));
      surface.setAttribute("x2", String(447 - LEFT_COLUMN_NARROW + leftExtra()));
      surface.setAttribute("y1", String(cursorY + 5));
      surface.setAttribute("y2", String(cursorY + 5));
      const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
      text.setAttribute("class", "cls-51 detail-evidence-action-text");
      text.setAttribute("x", String(447 - LEFT_COLUMN_NARROW + leftExtra()));
      text.setAttribute("y", String(cursorY));
      text.setAttribute("text-anchor", "end");
      text.textContent = section.evidenceAction.label;
      action.append(hit, surface, text);
      const activate = (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (section.evidenceAction.disabled) return;
        section.evidenceAction.run();
      };
      action.addEventListener("click", activate);
      action.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") activate(event);
      });
      sectionLayer.appendChild(action);
    }
    cursorY += section.evidenceAction ? 31 : 25;
    content.setAttribute("transform", `translate(101.29 ${cursorY})`);
    content.style.fill = section.reviewTone === "green"
      ? "#357346"
      : section.reviewTone === "amber"
        ? "#8a611f"
        : section.reviewTone === "critical"
          ? "#6f1d1b"
      : section.reviewTone === "red"
        ? "#9a3f35"
        : "#351704";
    content.style.fontWeight = section.reviewTone && section.reviewTone !== "neutral" ? "700" : "";
    const lines = section.highlightTerms?.length
      ? wrapEvidenceText(content, section.value, section.highlightTerms, DETAIL_CHARS_PER_LINE, 18,
        section.highlightStyle === "name" ? BASIS_SENTENCE_HIGHLIGHT : undefined)
      : wrapText(content, section.value, DETAIL_CHARS_PER_LINE, 18, Infinity);
    cursorY += Math.max(1, lines) * 18 + 13;
  });
  const scrollContent = svg.querySelector(".detail-panel-scroll-content");
  if (scrollContent) scrollContent.dataset.contentBottom = String(cursorY + 2);
  svg.querySelector(".detail-panel-group")?.__updateDetailScroll?.();
}

function transitionEndpointLabel(change) {
  const names = (ids) => ids.map((id) => titleOf(id)).join("、") || "未确定";
  if (change.type === "reparent") {
    return `${names([change.previousParentId])} → ${names([change.nextParentId])}`;
  }
  if (change.type === "create" || change.type === "restore") {
    return `来源未定 → ${names(change.targetIds)}`;
  }
  if (change.type === "remove") return `${names(change.sourceIds)} → 后继未定`;
  if (["evolve", "unclassified"].includes(change.type)) {
    return `${names(change.sourceIds)} → ${names(change.targetIds)}`;
  }
  return "同一机构保持对象身份";
}

function transitionEvidence(change) {
  const values = [...(change.citations || [])];
  if (change.quotation && !values.some((item) => item.quotation === change.quotation)) {
    values.unshift({ quotation: change.quotation, citation: "", note: "" });
  }
  return values;
}

function appendTrackTextLine(element, lineIndex, pieces) {
  let first = true;
  for (const piece of pieces) {
    const span = svgElement("tspan");
    if (first) {
      span.setAttribute("x", "0");
      span.setAttribute("y", String(lineIndex * 18));
      first = false;
    }
    span.textContent = piece.text;
    if (piece.className) span.classList.add(piece.className);
    if (piece.title) {
      const title = svgElement("title");
      title.textContent = piece.title;
      span.appendChild(title);
    }
    if (piece.onActivate) {
      span.setAttribute("role", "button");
      span.setAttribute("tabindex", "0");
      span.style.cursor = "pointer";
      d3.select(span)
        .on("click.transition-track", piece.onActivate)
        .on("keydown.transition-track", (event) => {
          if (event.key === "Enter" || event.key === " ") piece.onActivate(event);
        });
    }
    element.appendChild(span);
  }
}

function appendWrappedTrackText(element, text, lineIndex, className = "") {
  const normalized = String(text || "").replace(/\s+/g, " ").trim() || "未载说明";
  let offset = 0;
  let line = lineIndex;
  while (offset < normalized.length) {
    const chunk = normalized.slice(offset, offset + 27);
    appendTrackTextLine(element, line, [{ text: chunk, className }]);
    offset += chunk.length;
    line += 1;
  }
  return line;
}

function transitionTrackRenderKey(items) {
  let itemKey = transitionTrackItemKeyCache.get(items);
  if (!itemKey) {
    itemKey = items.map((change) => change.key).join(",");
    transitionTrackItemKeyCache.set(items, itemKey);
  }
  return [
    itemKey,
    focusedTransition.value?.key || "",
    [...expandedChangeEvidenceKeys].sort().join(","),
  ].join("|");
}

function renderTransitionTrackItems(svg, element, items) {
  const renderKey = transitionTrackRenderKey(items);
  if (element.dataset.transitionTrackRenderKey === renderKey) {
    return Number(element.dataset.transitionTrackLineCount) || 1;
  }
  element.replaceChildren();
  if (!items.length) {
    appendTrackTextLine(element, 0, [{ text: "当前机构暂无可定位的结构变化记录。" }]);
    element.dataset.transitionTrackRenderKey = renderKey;
    element.dataset.transitionTrackLineCount = "1";
    return 1;
  }
  let line = 0;
  items.forEach((change, index) => {
    const active = focusedTransition.value?.key === change.key;
    const yearLabel = change.eventYear != null ? `${change.eventYear}` : "未定";
    appendTrackTextLine(element, line, [
      { text: `${change.eventTime || `${yearLabel}年`} · `, className: active ? "is-focused" : "" },
      { text: CHANGE_TYPE_LABELS[change.type] || "结构变化", className: "transition-track-type" },
      { text: "  " },
      {
        text: `前往${yearLabel}年`,
        className: "transition-track-action",
        title: `跳转到${yearLabel}年制度截面`,
        onActivate: (event) => {
          event.preventDefault();
          event.stopPropagation();
          commitTimelineRange([change.eventYear, change.eventYear], { focusedChange: change });
        },
      },
    ]);
    line += 1;
    line = appendWrappedTrackText(element, change.eventText, line);
    line = appendWrappedTrackText(
      element,
      transitionEndpointLabel(change),
      line,
      "transition-track-endpoints",
    );
    const evidence = transitionEvidence(change);
    if (evidence.length) {
      const evidenceExpanded = expandedChangeEvidenceKeys.has(change.key);
      appendTrackTextLine(element, line, [{
        text: evidenceExpanded ? "收起证据" : `查看证据（${evidence.length}）`,
        className: "transition-track-action",
        onActivate: (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (evidenceExpanded) expandedChangeEvidenceKeys.delete(change.key);
          else expandedChangeEvidenceKeys.add(change.key);
          updateDetails(svg);
        },
      }]);
      line += 1;
      if (evidenceExpanded) {
        for (const evidenceItem of evidence) {
          if (evidenceItem.quotation) {
            line = appendWrappedTrackText(
              element,
              `原文：${evidenceItem.quotation}`,
              line,
              "transition-track-evidence",
            );
          }
          if (evidenceItem.citation) {
            line = appendWrappedTrackText(
              element,
              `出处：${evidenceItem.citation}`,
              line,
              "transition-track-evidence",
            );
          }
          if (evidenceItem.note) {
            line = appendWrappedTrackText(
              element,
              `说明：${evidenceItem.note}`,
              line,
              "transition-track-evidence",
            );
          }
        }
      }
    }
    if (index < items.length - 1) line += 0.55;
  });
  const lineCount = Math.max(1, line);
  element.dataset.transitionTrackRenderKey = renderKey;
  element.dataset.transitionTrackLineCount = String(lineCount);
  return lineCount;
}

function renderTransitionTrack(svg, element, entityId) {
  return renderTransitionTrackItems(
    svg,
    element,
    changesForEntity(structuralChangeIndex, entityId),
  );
}

function transitionSummaryText(entityId) {
  const items = changesForEntity(structuralChangeIndex, entityId);
  const summary = changeSummaryForEntity(
    structuralChangeIndex,
    entityId,
    selectedRange.value[0],
  );
  const parts = [`共${items.length}项结构变化`];
  if (summary.past) parts.push(`最近过去为${summary.past.year}年`);
  if (summary.current) parts.push(`同年${summary.current.count}项`);
  if (summary.future) parts.push(`最近未来为${summary.future.year}年`);
  return parts.join("；");
}

function groupTransitionSummaryText(group) {
  const items = group.changes || changesForEntities(structuralChangeIndex, group.memberEntityIds);
  const summary = changeSummaryForEntities(
    structuralChangeIndex,
    group.memberEntityIds,
    selectedRange.value[0],
  );
  const parts = [
    `组内${group.memberEntityIds.length}个机构`,
    `共${items.length}项结构变化`,
  ];
  if (summary.past) parts.push(`最近过去为${summary.past.year}年`);
  if (summary.current) parts.push(`同年${summary.current.count}项`);
  if (summary.future) parts.push(`最近未来为${summary.future.year}年`);
  return parts.join("；");
}

function updateGroupChangeDetails(svg, group) {
  INLINE_DETAIL_FIELDS.forEach((field) => {
    const label = svg.querySelector(`[data-detail-section-label='${field.key}']`);
    const content = svg.querySelector(`[data-detail-section-content='${field.key}']`);
    if (label) label.style.display = "none";
    if (content) content.style.display = "none";
  });
  const detailSlots = layoutDetailHeader(
    svg,
    `${group.title} · 组内变化`,
    selectedRangeLabel(),
  );
  const unusedExtra = svg.querySelector("[data-detail-section-label='extra-3']");
  const unusedExtraContent = svg.querySelector("[data-detail-section-content='extra-3']");
  if (unusedExtra) unusedExtra.style.display = "none";
  if (unusedExtraContent) unusedExtraContent.style.display = "none";
  let cursorY = DETAIL_PANEL_FIRST_LABEL_Y + detailSlots.contentOffsetY;
  const summaryLabel = svg.querySelector("[data-detail-section-label='extra-1']");
  const summaryContent = svg.querySelector("[data-detail-section-content='extra-1']");
  if (summaryLabel && summaryContent) {
    summaryLabel.style.display = "";
    summaryContent.style.display = "";
    summaryLabel.setAttribute("transform", `translate(100.33 ${cursorY})`);
    setText(summaryLabel, "组内结构变化：");
    summaryLabel.style.fill = "#866d6d";
    cursorY += 25;
    summaryContent.setAttribute("transform", `translate(101.29 ${cursorY})`);
    const summaryLines = wrapText(
      summaryContent,
      groupTransitionSummaryText(group),
      DETAIL_CHARS_PER_LINE,
      18,
      Infinity,
    );
    cursorY += Math.max(1, summaryLines) * 18 + 13;
  }
  const trackLabel = svg.querySelector("[data-detail-section-label='extra-2']");
  const trackContent = svg.querySelector("[data-detail-section-content='extra-2']");
  if (trackLabel && trackContent) {
    trackLabel.style.display = "";
    trackContent.style.display = "";
    trackLabel.setAttribute("transform", `translate(100.33 ${cursorY})`);
    setText(trackLabel, "组内演变轨：");
    trackLabel.style.fill = "#866d6d";
    cursorY += 25;
    trackContent.setAttribute("transform", `translate(101.29 ${cursorY})`);
    const trackLines = renderTransitionTrackItems(
      svg,
      trackContent,
      group.changes || changesForEntities(structuralChangeIndex, group.memberEntityIds),
    );
    cursorY += Math.max(1, trackLines) * 18 + 13;
  }
  const scrollContent = svg.querySelector(".detail-panel-scroll-content");
  if (scrollContent) scrollContent.dataset.contentBottom = String(cursorY + 2);
  if (pendingDetailSectionKey) {
    const target = svg.querySelector(
      `[data-detail-section-label='${pendingDetailSectionKey}']`,
    );
    const targetY = position(target)?.y;
    if (Number.isFinite(targetY)) detailPanelScrollOffset = Math.max(0, targetY - DETAIL_PANEL_FIRST_LABEL_Y);
    pendingDetailSectionKey = null;
  }
  svg.querySelector(".detail-panel-group")?.__updateDetailScroll?.();
}

// 详情异步补全时只更新图内展开页文字，保留主图布局和编制滚动位置。
function updateInlineOfficialPage(page) {
  const official = entityMap.get(Number(page.dataset.inlineOfficialPage));
  if (!official) return;
  page.querySelector("text.cls-66")?.remove();
  const loaded = !props.data.entityDetailStatus || props.data.entityDetailStatus[official.id] === "loaded";
  const text = loaded ? inlineDetailValues(official).duty : "正在载入…";
  let content = page.querySelector("foreignObject.inline-duty-page");
  if (!content) {
    content = document.createElementNS("http://www.w3.org/2000/svg", "foreignObject");
    content.setAttribute("class", "inline-duty-page");
    content.setAttribute("x", "822.52");
    content.setAttribute("y", String(INLINE_COMPOSITION.barY + 9));
    content.setAttribute("width", String(INLINE_COMPOSITION.pageWidth - 20));
    content.setAttribute("height", String(INLINE_COMPOSITION.barHeight - 18));
    const box = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
    box.style.cssText = `height:100%;display:flex;flex-direction:column;color:#351704;font-family:${LEFT_PANEL_FONT};font-size:10px;line-height:1.5;`;
    const heading = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
    heading.textContent = "执掌";
    heading.style.cssText = "flex:none;font-size:11px;margin-bottom:4px;";
    const body = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
    body.className = "inline-duty-body";
    body.style.cssText = "min-height:0;overflow:auto;overflow-wrap:anywhere;white-space:pre-wrap;";
    box.append(heading, body);
    content.appendChild(box);
    content.addEventListener("wheel", (event) => event.stopPropagation());
    page.appendChild(content);
  }
  content.querySelector(".inline-duty-body").textContent = text;
  let title = page.querySelector(":scope > title");
  if (!title) {
    title = document.createElementNS("http://www.w3.org/2000/svg", "title");
    page.appendChild(title);
  }
  title.textContent = text ? `${official.title}：${text}` : official.title;
}

function updateDetails(svg, { refreshTimeline = true } = {}) {
  svg.querySelectorAll(".detail-name-highlight-background").forEach((node) => node.remove());
  svg.querySelectorAll(".detail-scan-action").forEach((node) => node.remove());
  svg.querySelectorAll(".detail-original-block").forEach((node) => node.remove());
  svg.querySelectorAll("[data-inline-official-page]").forEach(updateInlineOfficialPage);
  if (refreshTimeline) {
    renderEntityTimelineStrip(svg);
    renderLeftSectionResizers(svg);
  }
  if (isEvolutionCanvasMode()) {
    updateEvolutionDetails(svg);
    return;
  }
  if (changeTrackGroup.value) {
    updateGroupChangeDetails(svg, changeTrackGroup.value);
    return;
  }
  if (viewMode.value === "timetree" && timetreeSelectedRelation.value) {
    updateEvolutionDetails(svg, relationDetailPayload(timetreeSelectedRelation.value));
    return;
  }
  if (viewMode.value === "hierarchy" && sansiActive.value && sansiEventFocus && !stripSelectedRelation.value) {
    const payload = sansiEventDetailPayload();
    if (payload) {
      updateEvolutionDetails(svg, payload);
      return;
    }
  }
  if (viewMode.value === "hierarchy" && stripSelectedRelation.value) {
    const payload = stripRelationDetailPayload();
    if (payload) {
      updateEvolutionDetails(svg, payload);
      return;
    }
  }
  if (viewMode.value === "hierarchy" && hierarchySelectedLink.value) {
    const payload = hierarchyLinkDetailPayload();
    if (payload) {
      updateEvolutionDetails(svg, payload);
      return;
    }
  }
  if (hierarchyReturnNotice.value && !hierarchyReturnNotice.value.active) {
    const notice = hierarchyReturnNotice.value;
    const detailHeader = layoutDetailHeader(
      svg,
      notice.title || "返回层级",
      selectedRangeLabel(),
    );
    const [firstField, ...hiddenFields] = INLINE_DETAIL_FIELDS;
    const label = svg.querySelector(`[data-detail-section-label='${firstField.key}']`);
    const content = svg.querySelector(`[data-detail-section-content='${firstField.key}']`);
    if (label && content) {
      label.style.display = "";
      content.style.display = "";
      label.setAttribute("transform", `translate(100.33 ${DETAIL_PANEL_FIRST_LABEL_Y + detailHeader.contentOffsetY})`);
      setText(label, "当前实体：");
      content.setAttribute("transform", `translate(101.29 ${561.92 + detailHeader.contentOffsetY})`);
      wrapText(
        content,
        `${notice.title}在${notice.year}年未确认存续，未生成虚假节点；已返回该年份可确认的最小层级结构。`,
        DETAIL_CHARS_PER_LINE,
        18,
        Infinity,
      );
    }
    hiddenFields.forEach((field) => {
      svg.querySelector(`[data-detail-section-label='${field.key}']`)?.style.setProperty("display", "none");
      svg.querySelector(`[data-detail-section-content='${field.key}']`)?.style.setProperty("display", "none");
    });
    DETAIL_PANEL_EXTRA_KEYS.forEach((key) => {
      svg.querySelector(`[data-detail-section-label='${key}']`)?.style.setProperty("display", "none");
      svg.querySelector(`[data-detail-section-content='${key}']`)?.style.setProperty("display", "none");
    });
    const scrollContent = svg.querySelector(".detail-panel-scroll-content");
    if (scrollContent) scrollContent.dataset.contentBottom = String(650 + detailHeader.contentOffsetY);
    detailPanelScrollOffset = 0;
    svg.querySelector(".detail-panel-group")?.__updateDetailScroll?.();
    return;
  }
  const entity = selectedEntity();
  if (!entity) {
    const detailHeader = layoutDetailHeader(svg, selectedCategory.value, selectedRangeLabel());
    const contentOffsetY = detailHeader.contentOffsetY;
    const [firstField, ...hiddenFields] = INLINE_DETAIL_FIELDS;
    const label = svg.querySelector(`[data-detail-section-label='${firstField.key}']`);
    const content = svg.querySelector(`[data-detail-section-content='${firstField.key}']`);
    if (label && content) {
      label.style.display = "";
      content.style.display = "";
      label.setAttribute("transform", `translate(100.33 ${DETAIL_PANEL_FIRST_LABEL_Y + contentOffsetY})`);
      content.setAttribute("transform", `translate(101.29 ${561.92 + contentOffsetY})`);
      setText(label, "当前截面：");
      wrapText(
        content,
        "所选年份没有可展示的非统称根机构。统称实体仍按规则排除；可切换年份或取消时间选择查看。",
        DETAIL_CHARS_PER_LINE,
        18,
        Infinity
      );
    }
    hiddenFields.forEach((field) => {
      const hiddenLabel = svg.querySelector(`[data-detail-section-label='${field.key}']`);
      const hiddenContent = svg.querySelector(`[data-detail-section-content='${field.key}']`);
      if (hiddenLabel) hiddenLabel.style.display = "none";
      if (hiddenContent) hiddenContent.style.display = "none";
    });
    DETAIL_PANEL_EXTRA_KEYS.forEach((key) => {
      const extraLabel = svg.querySelector(`[data-detail-section-label='${key}']`);
      const extraContent = svg.querySelector(`[data-detail-section-content='${key}']`);
      if (extraLabel) extraLabel.style.display = "none";
      if (extraContent) extraContent.style.display = "none";
    });
    const scrollContent = svg.querySelector(".detail-panel-scroll-content");
    if (scrollContent) scrollContent.dataset.contentBottom = String(650 + contentOffsetY);
    detailPanelScrollOffset = 0;
    svg.querySelector(".detail-panel-group")?.__updateDetailScroll?.();
    return;
  }
  const focusedEntities = sansiActive.value
    ? (sansiViewStates.value[sansiCase.value.rootId]?.focusIds || []).map(id => entityMap.get(Number(id))).filter(Boolean)
    : [];
  const detailEntities = focusedEntities.length > 1 ? focusedEntities : [entity];
  const multiDetail = detailEntities.length > 1;
  // 首屏不含辞典正文。“尚未加载”不能先被画成“原文未载”，再整块换成正文。
  const detailStatus = props.data.entityDetailStatus?.[entity.id];
  if (!multiDetail && props.data.entityDetailStatus && detailStatus !== "loaded") {
    const slots = layoutDetailHeader(svg, entity.title, selectedRangeLabel(), { entity });
    svg.querySelectorAll("[data-detail-section-label], [data-detail-section-content]")
      .forEach((node) => { node.style.display = "none"; });
    svg.querySelectorAll(".detail-panel-sections .detail-evidence-action").forEach((node) => node.remove());
    const label = svg.querySelector("[data-detail-section-label='origin']");
    if (label) {
      label.style.display = "";
      label.setAttribute("transform", `translate(100.33 ${DETAIL_PANEL_FIRST_LABEL_Y + slots.contentOffsetY})`);
      setText(label, detailStatus === "error" ? "详情加载失败，请重新选择词条" : "");
    }
    const content = svg.querySelector(".detail-panel-scroll-content");
    if (content) content.dataset.contentBottom = String(DETAIL_PANEL_FIRST_LABEL_Y + 25);
    detailPanelScrollOffset = 0;
    svg.querySelector(".detail-panel-group")?.__updateDetailScroll?.();
    return;
  }
  let nameTerms = entityNameHighlightTerms(entity);
  const staff = displayStaffFor(entity.id);
  const detailSlots = layoutDetailHeader(svg, multiDetail ? `已聚焦 · ${detailEntities.length} 个机构` : entity.title, selectedRangeLabel(), multiDetail ? {} : { entity });
  const resolved = entityDictionary(entity);
  const scanEntries = detailEntities.flatMap(item => {
    const source = entityDictionary(item);
    return source.via ? source.sourceEntries : [source.entry].filter(Boolean);
  });
  appendDictionaryScanAction(svg.querySelector(".detail-panel-group"), DETAIL_HEADING_BASE, {
    title: scanEntries.map((entry) => entry.title).filter(Boolean).join("、"),
    imagePages: [...new Set(scanEntries.flatMap((entry) => entry.imagePages || []))],
  });
  let cursorY = DETAIL_PANEL_FIRST_LABEL_Y + detailSlots.contentOffsetY;
  const labelTemplate = svg.querySelector("[data-detail-section-label='origin']");
  const contentTemplate = svg.querySelector("[data-detail-section-content='origin']");
  svg.querySelectorAll("[data-detail-section-label], [data-detail-section-content]")
    .forEach((node) => { node.style.display = "none"; });
  svg.querySelectorAll(".detail-panel-sections .detail-evidence-action").forEach((node) => node.remove());
  // 左侧详情保留词条原文；结构化关系列在右栏任官记录之后。
  const appendOriginalBlock = (block) => {
    if (!labelTemplate || !contentTemplate) return;
    if (block.label) {
      const label = labelTemplate.cloneNode(false);
      label.removeAttribute("data-detail-section-label");
      label.classList.add("detail-original-block");
      label.style.display = "";
      label.style.fill = "#351704";
      label.setAttribute("transform", `translate(100.33 ${cursorY})`);
      setText(label, `${block.label}：`);
      labelTemplate.parentNode.appendChild(label);
      cursorY += 25;
    }
    if (!block.text) return;
    const content = contentTemplate.cloneNode(false);
    content.removeAttribute("data-detail-section-content");
    content.classList.add("detail-original-block");
    content.style.display = "";
    content.style.fill = "#351704";
    content.setAttribute("transform", `translate(101.29 ${cursorY})`);
    contentTemplate.parentNode.appendChild(content);
    const lines = block.source
      ? wrapText(content, block.text, DETAIL_CHARS_PER_LINE, 18, Infinity)
      : wrapEvidenceText(content, block.text, nameTerms, DETAIL_CHARS_PER_LINE, 18, ENTITY_NAME_HIGHLIGHT);
    cursorY += Math.max(1, lines) * 18 + 13;
  };
  for (const detailEntity of detailEntities) {
    nameTerms = entityNameHighlightTerms(detailEntity);
    if (multiDetail) appendOriginalBlock({ label: detailEntity.title, text: "", source: true });
    const status = props.data.entityDetailStatus?.[detailEntity.id];
    if (props.data.entityDetailStatus && status !== "loaded") {
      appendOriginalBlock({ text: status === "error" ? "详情加载失败，请重新选择词条。" : "正在读取词条原文…", source: true });
      continue;
    }
    const resolvedOriginal = entityDictionary(detailEntity);
    const originalBlocks = entityOriginalSections(resolvedOriginal, detailEntity.title);
    originalBlocks.forEach(appendOriginalBlock);
    // 原文写“参‘某’条”“见‘某’条”“据‘某’条”（本实体无独立词条、摘自他条时详情也写“据‘某’条”），
    // 把被参词条的全文接在后面（只展开一层；摘句仍保留，全文不代替摘句）
    const referencedTitles = crossReferencedTitles([
      ...originalBlocks.filter((block) => !block.source).map((block) => block.text),
      ...(resolvedOriginal.via ? (resolvedOriginal.sourceEntries || []).map((entry) => `据“${entry.title}”条`) : []),
    ], detailEntity.title);
    for (const title of referencedTitles) {
      const state = referencedDictionaryEntry(title);
      if (state.status !== "loaded") {
        appendOriginalBlock({ label: `“${title}”条原文`, text: state.status === "missing" ? "辞典中没有该词条。" : "正在读取该词条原文…", source: true });
        continue;
      }
      entityOriginalSections({ entry: state.entry }, title).forEach((block, index) => appendOriginalBlock(
        index === 0 ? { ...block, label: block.label ? `“${title}”条原文·${block.label}` : `“${title}”条原文` } : block,
      ));
    }
  }
  cursorY += 2;
  const scrollContent = svg.querySelector(".detail-panel-scroll-content");
  if (scrollContent) scrollContent.dataset.contentBottom = String(cursorY);
  const updateScroll = svg.querySelector(".detail-panel-group")?.__updateDetailScroll;
  pendingDetailSectionKey = null;
  updateScroll?.();

  // 第一画板顶部浮动卡：仍使用原有框、竖排槽位和官职条，只替换内容。
  if (viewMode.value === "hierarchy") {
    setText(findTextAt(svg, 763.56, 196.11), entity.title);
    const officialSlots = [...svg.querySelectorAll("text")]
      .filter((element) => {
        const point = position(element);
        return point && point.x >= 790 && point.x <= 1080 && point.y >= 180 && point.y <= 240 && titleMap.has(normalizeText(element));
      })
      .sort((a, b) => position(a).x - position(b).x);
    officialSlots.forEach((slot, index) => {
      const edge = staff[index];
      slot.style.display = edge ? "" : "none";
      if (!edge) return;
      setText(slot, titleOf(edge.official));
      slot.dataset.entityId = String(edge.official);
      d3.select(slot).on("click", (event) => {
        event.stopPropagation();
        detailPanelScrollOffset = 0;
        selectedId.value = edge.official;
        refreshTemplate();
      });
      const slotPoint = position(slot);
      const quotaSlot = [...svg.querySelectorAll("text")].find((candidate) => {
        const point = position(candidate);
        return point && Math.abs(point.x - (slotPoint.x - 7.5)) < 4 && Math.abs(point.y - 269.7) < 2;
      });
      if (quotaSlot) setText(quotaSlot, edge.staff_quota ? `（${edge.staff_quota}）` : "（未载）");
    });
  }
}

function simplifyLeftSettingsControl(control, index, text) {
  if (!headerLayout().compact) return;
  const width = settingsButtonWidth() / headerLayout().settingsScale;
  control.setAttribute("transform", `translate(${settingsButtonX(index)} ${settingsControlY()}) scale(${headerLayout().settingsScale})`);
  for (const part of control.querySelectorAll("[data-control-part]")) {
    if (part.dataset.controlPart === "outline") part.setAttribute("width", String(width));
    else part.style.display = "none";
  }
  const label = control.querySelector("text");
  label.textContent = text;
  label.setAttribute("x", String(width / 2));
  label.setAttribute("text-anchor", "middle");
}

function bindSpaceAwareExpansionControl(svg) {
  let control = svg.querySelector(".space-aware-expansion-control");
  if (!control) {
    const ns = "http://www.w3.org/2000/svg";
    control = document.createElementNS(ns, "g");
    control.classList.add("space-aware-expansion-control");
    control.setAttribute(
      "transform",
      `translate(${headerLayout().spaceControlX} ${settingsControlY()}) scale(${headerLayout().settingsScale})`,
    );
    control.setAttribute("role", "switch");
    control.setAttribute("tabindex", "0");
    control.style.cursor = "pointer";

    const outline = document.createElementNS(ns, "rect");
    outline.dataset.controlPart = "outline";
    outline.setAttribute("x", "0");
    outline.setAttribute("y", "0");
    outline.setAttribute("width", String(headerLayout().controlWidth));
    outline.setAttribute("height", String(headerLayout().settingsHeight));
    outline.setAttribute("fill", "#563905");
    outline.setAttribute("stroke", "#563905");

    const backPage = document.createElementNS(ns, "rect");
    backPage.dataset.controlPart = "back-page";
    backPage.setAttribute("x", "12");
    backPage.setAttribute("y", "9");
    backPage.setAttribute("width", "11");
    backPage.setAttribute("height", "16");
    backPage.setAttribute("fill", "none");
    backPage.setAttribute("stroke", "#563905");
    backPage.setAttribute("stroke-width", "0.9");

    const frontPage = backPage.cloneNode(false);
    frontPage.dataset.controlPart = "front-page";
    frontPage.setAttribute("x", "18");
    frontPage.setAttribute("y", "12");

    const label = document.createElementNS(ns, "text");
    label.setAttribute("class", "cls-49");
    label.setAttribute("x", "38");
    label.setAttribute("y", "18");
    label.setAttribute("dominant-baseline", "central");
    label.textContent = "空间展开";
    label.style.fontSize = `${headerLayout().settingsFontSize}px`;

    const title = document.createElementNS(ns, "title");
    control.append(outline, backPage, frontPage, label, title);
    svg.appendChild(control);
  }

  simplifyLeftSettingsControl(control, 0, "展开");

  const sync = () => {
    const enabled = spaceAwareExpansion.value;
    const outline = control.querySelector("[data-control-part='outline']");
    const frontPage = control.querySelector("[data-control-part='front-page']");
    control.style.display = viewMode.value === "hierarchy" ? "" : "none";
    control.setAttribute("aria-checked", String(enabled));
    control.setAttribute(
      "aria-label",
      enabled
        ? "关闭空间展开，恢复单节点展开"
        : "开启空间展开，保留所有已展开机构，空间不足时使用底部滚动条"
    );
    outline.setAttribute("fill-opacity", enabled ? "0.12" : "0");
    outline.setAttribute("stroke-width", enabled ? "1.35" : "0.8");
    frontPage.setAttribute("fill", enabled ? "#563905" : "none");
    frontPage.setAttribute("fill-opacity", enabled ? "0.16" : "0");
    control.querySelector("title").textContent = enabled
      ? "空间展开已开启：保留所有已展开机构，空间不足时使用底部滚动条"
      : "空间展开已关闭：点击新节点时收起旧分支";
  };

  const toggle = (event) => {
    event.preventDefault();
    event.stopPropagation();
    spaceAwareExpansion.value = !spaceAwareExpansion.value;
    if (!spaceAwareExpansion.value) {
      expandedInstitutionGroupIds = collapseInstitutionGroups(
        expandedInstitutionGroupIds,
        lastExpandedInstitutionGroupId
      );
      expandedSubordinateGroupIds = collapseInstitutionGroups(
        expandedSubordinateGroupIds,
        lastExpandedSubordinateGroupId
      );
    }
    if (!spaceAwareExpansion.value && expandedHierarchyPath.length > 1) {
      const focusId = lastExpandedHierarchyId ?? expandedHierarchyPath.at(-1);
      expandedHierarchyPath = focusId == null
        ? []
        : resolveHierarchyContext(focusId, hierarchyEdgesForView(), entityMap).path;
    }
    hierarchyPanX = 0;
    hierarchyPanY = 0;
    sync();
    refreshTemplate();
  };
  d3.select(control)
    .on("click.space-aware-expansion", toggle)
    .on("keydown.space-aware-expansion", (event) => {
      if (event.key === "Enter" || event.key === " ") toggle(event);
    })
    .on("mouseenter.space-aware-expansion", () => {
      control.querySelector("[data-control-part='outline']")?.setAttribute("stroke-width", "1.35");
    })
    .on("mouseleave.space-aware-expansion", sync);
  svg.__syncSpaceAwareExpansionControl = sync;
  sync();
}

function bindHierarchyAnimationControl(svg) {
  let control = svg.querySelector(".hierarchy-animation-control");
  if (!control) {
    const ns = "http://www.w3.org/2000/svg";
    control = document.createElementNS(ns, "g");
    control.classList.add("hierarchy-animation-control");
    control.setAttribute(
      "transform",
      `translate(${headerLayout().animationControlX} ${settingsControlY()}) scale(${headerLayout().settingsScale})`,
    );
    control.setAttribute("role", "switch");
    control.setAttribute("tabindex", "0");
    control.style.cursor = "pointer";

    const outline = document.createElementNS(ns, "rect");
    outline.dataset.controlPart = "outline";
    outline.setAttribute("x", "0");
    outline.setAttribute("y", "0");
    outline.setAttribute("width", String(headerLayout().controlWidth));
    outline.setAttribute("height", String(headerLayout().settingsHeight));
    outline.setAttribute("fill", "#563905");
    outline.setAttribute("stroke", "#563905");

    const track = document.createElementNS(ns, "rect");
    track.dataset.controlPart = "track";
    track.setAttribute("x", "12");
    track.setAttribute("y", "11.5");
    track.setAttribute("width", "30");
    track.setAttribute("height", "13");
    track.setAttribute("rx", "6.5");
    track.setAttribute("fill", "none");
    track.setAttribute("stroke", "#563905");
    track.setAttribute("stroke-width", "0.9");

    const thumb = document.createElementNS(ns, "circle");
    thumb.dataset.controlPart = "thumb";
    thumb.setAttribute("cy", "18");
    thumb.setAttribute("r", "4.5");
    thumb.setAttribute("fill", "#563905");

    const label = document.createElementNS(ns, "text");
    label.setAttribute("class", "cls-49");
    label.setAttribute("x", "51");
    label.setAttribute("y", "18");
    label.setAttribute("dominant-baseline", "central");
    label.textContent = "层级动画";
    label.style.fontSize = `${headerLayout().settingsFontSize}px`;

    const title = document.createElementNS(ns, "title");
    control.append(outline, track, thumb, label, title);
    svg.appendChild(control);
  }

  simplifyLeftSettingsControl(control, 1, "动画");

  const sync = () => {
    const reduceMotion = Boolean(reduceMotionQuery?.matches);
    const enabled = hierarchyAnimationEnabled.value && !reduceMotion;
    const outline = control.querySelector("[data-control-part='outline']");
    const track = control.querySelector("[data-control-part='track']");
    const thumb = control.querySelector("[data-control-part='thumb']");
    control.style.display = viewMode.value === "hierarchy" ? "" : "none";
    control.style.cursor = reduceMotion ? "not-allowed" : "pointer";
    control.setAttribute("tabindex", reduceMotion ? "-1" : "0");
    control.setAttribute("aria-disabled", String(reduceMotion));
    control.setAttribute("aria-checked", String(enabled));
    control.setAttribute(
      "aria-label",
      reduceMotion
        ? "系统已开启减少动态，层级动画不可用"
        : (enabled ? "关闭层级动画，时间切换立即完成" : "开启层级动画，展示机构退出、移动和新增")
    );
    outline.setAttribute("fill-opacity", enabled ? "0.12" : "0");
    outline.setAttribute("stroke-width", enabled ? "1.35" : "0.8");
    track.setAttribute("fill", enabled ? "#563905" : "none");
    track.setAttribute("fill-opacity", enabled ? "0.16" : "0");
    thumb.setAttribute("cx", enabled ? "35.5" : "18.5");
    thumb.setAttribute("fill-opacity", reduceMotion ? "0.38" : "1");
    control.querySelector("title").textContent = reduceMotion
      ? "系统减少动态已开启：年份切换将直接完成"
      : (enabled
        ? "层级动画已开启：依次展示退出、平移和新增"
        : "层级动画已关闭：年份切换直接完成");
  };

  const toggle = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (reduceMotionQuery?.matches) return;
    hierarchyAnimationEnabled.value = !hierarchyAnimationEnabled.value;
    if (!hierarchyAnimationEnabled.value) {
      cancelHierarchyTransition(svg);
      refreshTemplate();
    }
    sync();
  };
  d3.select(control)
    .on("click.hierarchy-animation", toggle)
    .on("keydown.hierarchy-animation", (event) => {
      if (event.key === "Enter" || event.key === " ") toggle(event);
    })
    .on("mouseenter.hierarchy-animation", () => {
      if (!reduceMotionQuery?.matches) {
        control.querySelector("[data-control-part='outline']")?.setAttribute("stroke-width", "1.35");
      }
    })
    .on("mouseleave.hierarchy-animation", sync);
  svg.__syncHierarchyAnimationControl = sync;
  sync();
}

function bindVirtualNodeVisibilityControl(svg) {
  let control = svg.querySelector(".virtual-node-visibility-control");
  if (!control) {
    const ns = "http://www.w3.org/2000/svg";
    control = document.createElementNS(ns, "g");
    control.classList.add("virtual-node-visibility-control");
    control.setAttribute(
      "transform",
      `translate(${headerLayout().virtualNodeControlX} ${settingsControlY()}) scale(${headerLayout().settingsScale})`,
    );
    control.setAttribute("role", "switch");
    control.setAttribute("tabindex", "0");
    control.style.cursor = "pointer";

    const outline = document.createElementNS(ns, "rect");
    outline.dataset.controlPart = "outline";
    outline.setAttribute("x", "0");
    outline.setAttribute("y", "0");
    outline.setAttribute("width", String(headerLayout().controlWidth));
    outline.setAttribute("height", String(headerLayout().settingsHeight));
    outline.setAttribute("fill", "#563905");
    outline.setAttribute("stroke", "#563905");

    // 沿用层级动画开关已有的轨道和滑块样式，避免为同类设置另造图标。
    const track = document.createElementNS(ns, "rect");
    track.dataset.controlPart = "track";
    track.setAttribute("x", "12");
    track.setAttribute("y", "11.5");
    track.setAttribute("width", "30");
    track.setAttribute("height", "13");
    track.setAttribute("rx", "6.5");
    track.setAttribute("fill", "none");
    track.setAttribute("stroke", "#563905");
    track.setAttribute("stroke-width", "0.9");

    const thumb = document.createElementNS(ns, "circle");
    thumb.dataset.controlPart = "thumb";
    thumb.setAttribute("cy", "18");
    thumb.setAttribute("r", "4.5");
    thumb.setAttribute("fill", "#563905");

    const label = document.createElementNS(ns, "text");
    label.setAttribute("class", "cls-49");
    label.setAttribute("x", "51");
    label.setAttribute("y", "18");
    label.setAttribute("dominant-baseline", "central");
    label.textContent = "虚拟节点";
    label.style.fontSize = `${headerLayout().settingsFontSize}px`;

    const title = document.createElementNS(ns, "title");
    control.append(outline, track, thumb, label, title);
    svg.appendChild(control);
  }

  simplifyLeftSettingsControl(control, 2, "虚拟节点");

  const sync = () => {
    const enabled = showVirtualNodes.value;
    const outline = control.querySelector("[data-control-part='outline']");
    const track = control.querySelector("[data-control-part='track']");
    const thumb = control.querySelector("[data-control-part='thumb']");
    control.style.display = viewMode.value === "hierarchy" ? "" : "none";
    control.setAttribute("aria-checked", String(enabled));
    control.setAttribute(
      "aria-label",
      enabled ? "隐藏虚拟节点，保留真实机构和上下级关系" : "显示虚拟节点",
    );
    outline.setAttribute("fill-opacity", enabled ? "0.12" : "0");
    outline.setAttribute("stroke-width", enabled ? "1.35" : "0.8");
    track.setAttribute("fill", enabled ? "#563905" : "none");
    track.setAttribute("fill-opacity", enabled ? "0.16" : "0");
    thumb.setAttribute("cx", enabled ? "35.5" : "18.5");
    control.querySelector("title").textContent = enabled
      ? "虚拟节点已显示：包括类别、制度组和下属分组"
      : "虚拟节点已隐藏：只显示真实机构及其历史上下级关系";
  };

  const toggle = (event) => {
    event.preventDefault();
    event.stopPropagation();
    showVirtualNodes.value = !showVirtualNodes.value;
    if (!showVirtualNodes.value) {
      // 隐藏的制度组和下属分组不能继续充当真实机构树的布局锚点。
      expandedInstitutionGroupIds = [];
      expandedSubordinateGroupIds = [];
      lastExpandedInstitutionGroupId = null;
      lastExpandedSubordinateGroupId = null;
      collapsedHierarchyIds.clear();
    }
    hierarchyPanFocusId = selectedId.value;
    sync();
    refreshTemplate();
  };
  d3.select(control)
    .on("click.virtual-node-visibility", toggle)
    .on("keydown.virtual-node-visibility", (event) => {
      if (event.key === "Enter" || event.key === " ") toggle(event);
    })
    .on("mouseenter.virtual-node-visibility", () => {
      control.querySelector("[data-control-part='outline']")?.setAttribute("stroke-width", "1.35");
    })
    .on("mouseleave.virtual-node-visibility", sync);
  svg.__syncVirtualNodeVisibilityControl = sync;
  sync();
}

function enterEvolutionView({ entityId = null, sourceView = viewMode.value } = {}) {
  if (viewModeLocked.value) return;
  const focus = evolutionEntryEntity(entityId);
  if (!focus) { evolutionEntryNotice.value = "请先在层级图或搜索结果中选择一个机构，再查看沿革。"; return; }
  evolutionEntryNotice.value = "";
  if (focus?.type === "机构") {
    enterSansiView(focus.id, sourceView);
    return;
  }
  if (focus) {
    selectedId.value = focus.id;
    evolutionEntityIds.value = [focus.id];
  }
  setEvolutionEntryContext(focus?.id ?? null, sourceView);
  hierarchyReturnNotice.value = null;
  evolutionMode.value = "single";
  selectedEvolutionItem.value = null;
  evolutionLanePage.value = 1;
  evolutionSearchOpen.value = false;
  detailPanelScrollOffset = 0;
  viewMode.value = "evolution";
}

function evolutionSelectedYear() {
  const selectedItem = selectedEvolutionItem.value;
  if (selectedItem?.kind === "timepoint") {
    const year = evolutionSelectionComparison(
      selectedItem,
      evolutionEntryContext.value?.entryYear,
    )?.year;
    if (year != null) return year;
  }
  if (compositeSelectedEvent.value) {
    const year = compositeSelectedEvent.value.year
      ?? compositeSelectedEvent.value.yearStart;
    if (year != null) return Math.round(Number(year));
  }
  return currentCanvasYear();
}

function evolutionReturnEntityId() {
  const selectedItem = selectedEvolutionItem.value;
  if (selectedItem?.kind === "timepoint" && selectedItem.item?.entityId != null) {
    return selectedItem.item.entityId;
  }
  if (compositeSelectedEvent.value) {
    const entityId = compositeSelectedEvent.value.subject?.entityId
      ?? compositeSelectedEvent.value.entityId;
    if (entityId != null) return entityId;
  }
  return selectedId.value ?? evolutionEntryContext.value?.entryEntityId ?? null;
}

function evolutionHierarchyResolution() {
  const selectedItem = selectedEvolutionItem.value
    || (compositeSelectedEvent.value ? compositeEventSelection(compositeSelectedEvent.value) : null);
  let year;
  let requestedId;
  if (selectedItem && selectedItem.kind !== "relation") {
    year = evolutionSelectionComparison(
      selectedItem,
      evolutionEntryContext.value?.entryYear,
    )?.year;
    requestedId = selectedItem.kind === "composite-event"
      ? (selectedItem.item?.subject?.entityId ?? selectedItem.item?.entityId ?? selectedId.value)
      : selectedItem.item?.entityId;
  } else {
    year = currentCanvasYear();
    requestedId = selectedId.value ?? evolutionEntryContext.value?.entryEntityId;
  }
  if (year == null) {
    return { targets: [], message: "该时间点年份未定，无法定位编制机构" };
  }

  const requested = entityMap.get(requestedId);
  if (!requested) return { targets: [], message: `${year}年没有明确编制机构` };
  const snapshot = yearSnapshot(year);
  const snapshotStaffEdges = requested.type === "官职"
    ? staffEdgesForEvolutionTimepoint({
      officialId: requested.id,
      timepointId: selectedItem?.item?.id,
      staffEdges: props.data.staffEdges || [],
      snapshotStaffEdges: snapshot.staffEdges,
    })
    : snapshot.staffEdges;
  const contexts = resolveHierarchyReturnContexts({
    entityId: requested.id,
    entities: props.data.entities,
    hierarchyEdges: snapshot.hierarchyEdges,
    staffEdges: snapshotStaffEdges,
    activeEntityIds: snapshot.entityIds,
  });
  if (requested.type === "官职" && !contexts.length) {
    return { targets: [], message: `${year}年没有明确编制机构` };
  }
  return {
    targets: contexts.map((context) => ({
      entityId: context.institutionId,
      title: context.institutionTitle,
      year,
    })),
  };
}

function openHierarchyFromEvolution({ entityId = null, year = null, reason = "entry" } = {}) {
  if (viewModeLocked.value) return;
  const requestedId = entityId ?? evolutionReturnEntityId();
  const requested = entityMap.get(requestedId);
  if (!requested) return;
  const targetYear = Number.isFinite(Number(year))
    ? Math.round(Number(year))
    : evolutionSelectedYear();
  const targetSnapshot = yearSnapshot(targetYear);
  const context = resolveHierarchyReturnContext({
    entityId: requested.id,
    entities: props.data.entities,
    hierarchyEdges: targetSnapshot.hierarchyEdges,
    staffEdges: targetSnapshot.staffEdges,
    activeEntityIds: targetSnapshot.entityIds,
  });
  if (!context) return;

  const institution = entityMap.get(context.institutionId);
  if (!institution) return;
  if (targetYear !== currentCanvasYear()) {
    commitTimelineRange([targetYear, targetYear]);
  }
  selectedId.value = institution.id;
  selectedEvolutionItem.value = null;
  compositeSelectedEvent.value = null;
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

// 演变视图（CoarseTimelineCanvas）一键跳转层级：画布重新挂载时读取一次性的
// initialState.hierarchyJump，按目标年份截面把官职换成所属机构，展开上级路径
// 与该机构自身的下属分支，并把画布移到该机构。
function applyHierarchyJump(jump) {
  if (!jump || viewMode.value !== "hierarchy") return;
  const requested = entityMap.get(jump.entityId)
    || entityMap.get(Number(jump.entityId))
    || entityMap.get(String(jump.entityId));
  if (!requested) return;
  const rawYear = Number.isFinite(Number(jump.year)) ? Math.round(Number(jump.year)) : currentCanvasYear();
  const targetYear = Math.max(YEAR_MIN, Math.min(YEAR_MAX, rawYear));
  selectedRange.value = [targetYear, targetYear];
  pendingRange.value = [targetYear, targetYear];
  timelineSelectionActive.value = true;

  const snapshot = yearSnapshot(targetYear);
  const resolveWith = (staffEdges) => resolveHierarchyReturnContexts({
    entityId: requested.id,
    entities: props.data.entities,
    hierarchyEdges: snapshot.hierarchyEdges,
    staffEdges,
    activeEntityIds: snapshot.entityIds,
  });
  // 官职当年没有编制记录时退回全时段编制，至少定位到它曾隶属的机构并给出提示。
  let contexts = resolveWith(snapshot.staffEdges);
  if (!contexts.length && requested.type !== "机构") contexts = resolveWith(props.data.staffEdges || []);
  // 从某条编制关系跳来时优先落到这条关系的机构。
  const hinted = jump.institutionId == null
    ? null
    : contexts.find((item) => String(item.institutionId) === String(jump.institutionId));
  const context = hinted || contexts.find((item) => item.active) || contexts[0];
  const institution = context ? entityMap.get(context.institutionId) : null;
  if (!institution) return;
  const isOfficial = requested.type !== "机构";

  selectedId.value = institution.id;
  selectedEvolutionItem.value = null;
  jumpHighlightId.value = institution.id;
  jumpHighlightOfficialId.value = isOfficial ? requested.id : null;
  jumpHighlightStartedAt = performance.now();
  // 机构：展开到它自身及其下属；官职：只展开到所属机构，再就地展开编制并选中该官职。
  focusHierarchyContext(institution, true, { expandSelf: !isOfficial });
  if (isOfficial) {
    detailPanelScrollOffset = 0;
    inlineDetailField.value = "duty";
    inlineCompositionScrollOffset = 0;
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

// 底部 ◀ ▶ 控制平移；＋/− 步进。键盘 ←/→ 跳变化，Shift＋←/→ 平移。
const HIERARCHY_KEY_PAN_STEP = 160;
function currentHierarchySvg() {
  if (viewMode.value !== "hierarchy") return null;
  return svgMountRef.value?.querySelector("svg.live-design-svg") || null;
}
// 年份（或选中的年份区间）整体前后移一年；到达边界时不动。
// ＋/− 先在年内分段间逐段走，到头再跨年；跨入的年份若也有分段，
// 前进时从“年初”开始，后退时停在年末（即最后一段）。
function stepHierarchyStage(step) {
  const year = singleSelectedYear();
  if (year == null || viewMode.value !== "hierarchy") return false;
  const stages = currentIntraYearStages();
  if (stages.length) {
    const index = stages.indexOf(stageContaining(stages, activeIntraYearMoment() ?? Infinity));
    const target = index + step;
    if (target >= 0 && target < stages.length) {
      selectIntraYearStage(stages[target].moment, target === stages.length - 1);
      return true;
    }
  }
  if (step > 0 && year < YEAR_MAX) {
    const reveal = prepareStepReveal();
    const nextStages = intraYearStagesFor(year + 1);
    intraYearMoment.value = nextStages.length ? nextStages[0].moment : null;
    commitTimelineRange([year + 1, year + 1], { beforeRender: reveal });
    prefetchStepNeighbors(year + 1);
    return true;
  }
  return false;
}

// 任意两截面比较：以当前画面为前一截面，跳到指定年份的某月末（或年初/年末），
// 差异与 ＋/− 步进同样展开和标记。
const comparePicker = ref(null); // { left, top }
const compareYearInput = ref("");
const compareYear = computed(() => {
  const year = Number(String(compareYearInput.value).trim());
  return Number.isInteger(year) && year >= YEAR_MIN && year <= YEAR_MAX ? year : null;
});
const compareOptions = computed(() => {
  const year = compareYear.value;
  if (year == null || comparePicker.value == null) return [];
  return compareStageOptions(year, intraYearStagesFor(year));
});
const compareCurrentText = computed(() => {
  if (comparePicker.value == null) return "";
  const year = singleSelectedYear();
  if (year == null) return "";
  const stages = currentIntraYearStages();
  if (!stages.length) return `${year}年`; // 无年内变化：年初即年末
  const moment = activeIntraYearMoment();
  const stage = moment == null ? null : stageContaining(stages, moment);
  return momentText(year, moment, stage?.label);
});

function openComparePicker(anchorElement) {
  const host = hostRef.value?.getBoundingClientRect();
  const box = anchorElement?.getBoundingClientRect();
  if (!host || !box) return;
  const year = singleSelectedYear();
  if (!compareYearInput.value && year != null) compareYearInput.value = String(Math.min(YEAR_MAX, year + 1));
  comparePicker.value = {
    left: Math.max(8, Math.min(host.width - 220, box.left - host.left)),
    top: box.bottom - host.top + 6,
  };
  nextTick(() => {
    const input = hostRef.value?.querySelector(".compare-picker input");
    input?.focus();
    input?.select();
  });
}

function closeComparePicker() {
  comparePicker.value = null;
}

function onSvgMountPointerDown(event) {
  if (comparePicker.value && !event.target?.closest?.(".intra-year-compare")) closeComparePicker();
  startHierarchyReparent(event);
}

function compareToMoment(option) {
  const year = compareYear.value;
  if (year == null || viewMode.value !== "hierarchy") return;
  const target = option.key === "year" ? `${year}年` : momentText(year, option.moment, option.label);
  const reveal = prepareStepReveal(`较${compareCurrentText.value}（比较至${target}）`);
  closeComparePicker();
  if (singleSelectedYear() === year) {
    intraYearMoment.value = option.moment;
    reveal();
    refreshTemplate();
    return;
  }
  intraYearMoment.value = option.moment;
  commitTimelineRange([year, year], { beforeRender: reveal });
  prefetchStepNeighbors(year);
}

function stepHierarchyYear(step) {
  if (stepHierarchyStage(step)) return true;
  const year = currentCanvasYear();
  const [start, end] = timelineSelectionActive.value ? selectedRange.value : [year, year];
  if ((step < 0 && start <= YEAR_MIN) || (step > 0 && end >= YEAR_MAX)) return false;
  const reveal = prepareStepReveal();
  commitTimelineRange([start + step, end + step], { beforeRender: reveal });
  if (start === end) prefetchStepNeighbors(start + step);
  return true;
}

// 趁浏览器空闲预先算好前后两年的年内分段与下一年截面，下次 ＋/− 直接命中缓存。
let stepPrefetchHandle = null;
function prefetchStepNeighbors(year) {
  const idle = window.requestIdleCallback || ((callback) => window.setTimeout(callback, 60));
  const cancel = window.cancelIdleCallback || window.clearTimeout;
  if (stepPrefetchHandle != null) cancel(stepPrefetchHandle);
  const tasks = [
    () => year < YEAR_MAX && yearSnapshot(year + 1),
    () => year < YEAR_MAX && intraYearStagesFor(year + 1),
    () => year > YEAR_MIN && intraYearStagesFor(year - 1),
  ];
  const runNext = () => {
    stepPrefetchHandle = null;
    const task = tasks.shift();
    if (!task) return;
    task();
    if (tasks.length) stepPrefetchHandle = idle(runNext);
  };
  stepPrefetchHandle = idle(runNext);
}
// direction：-1 查看左侧内容，1 查看右侧内容（与横向滚轮方向一致）。
function panHierarchyHorizontally(direction, multiplier = 1) {
  const svg = currentHierarchySvg();
  if (!svg?.__panHierarchyBy) return false;
  svg.__panHierarchyBy(-direction * HIERARCHY_KEY_PAN_STEP * multiplier);
  return true;
}

function isTypingTarget(target) {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']"));
}
function jumpObservedChange(direction) {
  const id = intraYearAnchorId.value;
  if (id == null) return false;
  const summary = nodeStructuralChangeSummary({ data: { id } });
  const target = summary?.[direction < 0 ? "past" : "future"];
  // 未计算完或此方向没有变化时不跳转，尤其不能退回另一个方向。
  if (!target) return false;
  jumpToNodeChange({ id, title: titleOf(id) }, target);
  return true;
}
function onHierarchyKeydown(event) {
  if (!currentHierarchySvg() || event.defaultPrevented || event.isComposing) return;
  if (event.ctrlKey || event.metaKey || event.altKey || isTypingTarget(event.target)) return;
  // 同时识别 key 与 code：中文输入法或非美式布局下 key 可能不是 +/-，物理键位仍可用。
  const yearStep = ["+", "="].includes(event.key) || ["Equal", "NumpadAdd"].includes(event.code)
    ? 1
    : ["-", "_"].includes(event.key) || ["Minus", "NumpadSubtract"].includes(event.code)
      ? -1
      : 0;
  if (yearStep) {
    event.preventDefault();
    stepHierarchyYear(yearStep);
    return;
  }
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    const direction = event.key === "ArrowLeft" ? -1 : 1;
    if (event.shiftKey) panHierarchyHorizontally(direction, 3);
    else if (!event.repeat) jumpObservedChange(direction);
  }
}

// 设计稿中时间线右上方的四个静态图形（◀ ▶ ＋ −）上方叠透明点击区，不改原稿图形。
// ---------------- 节点变化点（时间轴刻度上的“珠子”） ----------------
// 选中机构后，在年份刻度轴上标出它自身新设/撤销、改隶、下级增减的年份；
// 悬停预览、点击跳转并保持说明卡片。变化由后台线程逐年比较层级截面得到。
// 时间轴下方的结构变化点（及其说明、图例）暂时隐藏；改为 true 即恢复。
const NODE_CHANGE_MARKS_VISIBLE = false;
const NODE_CHANGE_AXIS_Y = 1024;
const NODE_CHANGE_CARD_BOTTOM = 903;
const NODE_CHANGE_CARD_MAX_X = 1722; // 右侧留给 ◀ ▶ ＋ − 控件
const NODE_CHANGE_PAPER = "#fbf8f1";
const NODE_CHANGE_STYLE = {
  appear: { fill: NODE_CHANGE_PAPER, stroke: "#563905" },
  disappear: { fill: "#a23a26", stroke: "#a23a26" },
  reparent: { fill: "#563905", stroke: "#563905" },
  childAdded: { fill: "#8c6d3f", stroke: "#8c6d3f" },
  childRemoved: { fill: "#8c6d3f", stroke: "#8c6d3f" },
};
const NODE_CHANGE_LEGEND = [
  ["appear", "新设"],
  ["disappear", "撤销"],
  ["reparent", "改隶"],
  ["childAdded", "下级增"],
  ["childRemoved", "下级减"],
];
const NODE_CHANGE_GROUP_LEGEND = [
  ["appear", "出现"],
  ["disappear", "消失"],
  ["childAdded", "成员增"],
  ["childRemoved", "成员减"],
];
let nodeChangeWorker = null;
let nodeChangeToken = 0;
let nodeChangeTimeline = null;
let nodeChangeRestartTimer = null;
const nodeChangeProgress = ref(null);
const pinnedNodeChange = ref(null);
const focusNavigationStatus = ref("");
let focusNavigationWorker = null;
let focusNavigationData = null;
let focusNavigationToken = 0;
let focusNavigationCurrentKey = null;
const focusNavigationCache = new Map();
const focusNavigationPending = new Map();
const navigationStep = ref(null);

// 精确前后变化在独立线程核查；未就绪时不显示可能跳过变化的年度近似目标。
function observedMomentSummary(entityId, moment) {
  const data = navigationDataIdentity(toRaw(props.data));
  if (focusNavigationData !== data) {
    focusNavigationWorker?.terminate();
    focusNavigationWorker = null;
    focusNavigationData = data;
    focusNavigationCache.clear();
    focusNavigationPending.clear();
  }
  const key = `${entityId}:${moment}`;
  focusNavigationCurrentKey = key;
  if (focusNavigationCache.has(key)) {
    const summary = focusNavigationCache.get(key);
    focusNavigationStatus.value = summary ? "前后变化核查完成" : "变化核查失败，请重新载入页面后重试";
    return summary;
  }
  if (focusNavigationPending.has(key)) return null;
  if (typeof Worker === "undefined") {
    focusNavigationStatus.value = "此浏览器不支持后台变化核查，请使用年内分段与年份步进";
    return null;
  }
  if (!focusNavigationWorker) {
    const worker = new Worker(new URL("../workers/focus_changes.worker.js", import.meta.url), { type: "module" });
    focusNavigationWorker = worker;
    worker.postMessage({ type: "init", payload: JSON.stringify(nodeChangePayload(data)) });
    worker.onmessage = ({ data: message }) => {
      if (worker !== focusNavigationWorker) return;
      const pendingKey = [...focusNavigationPending].find(([, token]) => token === message.token)?.[0];
      if (!pendingKey) return;
      focusNavigationPending.delete(pendingKey);
      if (message.cancelled) return;
      focusNavigationCache.set(pendingKey, message.error ? null : message.summary);
      if (focusNavigationCache.size > 128) focusNavigationCache.delete(focusNavigationCache.keys().next().value);
      if (pendingKey !== focusNavigationCurrentKey) return;
      focusNavigationStatus.value = message.error ? "变化核查失败，请重新载入页面后重试" : "前后变化核查完成";
      // 圆圈结果不改变结构；局部补画，不等待动画，更不能刷新整树打断展开/平移。
      updateObservedNodeChangeIndicators();
    };
    worker.onerror = () => {
      if (worker !== focusNavigationWorker) return;
      worker.terminate();
      focusNavigationWorker = null;
      for (const key of focusNavigationPending.keys()) focusNavigationCache.set(key, null);
      focusNavigationPending.clear();
      focusNavigationStatus.value = "变化核查失败，请重新载入页面后重试";
    };
  }
  const token = ++focusNavigationToken;
  // The worker keeps only the latest request. Remove superseded keys now so
  // A → B → A can resubmit A before its asynchronous cancellation arrives.
  focusNavigationPending.clear();
  focusNavigationPending.set(key, token);
  focusNavigationStatus.value = "正在核查观察对象前后所有结构变化";
  focusNavigationWorker.postMessage({ type: "query", token, focusId: entityId, moment, yearMin: YEAR_MIN, yearMax: YEAR_MAX });
  return null;
}
// 点击虚拟节点（分组）后，时间轴改为标出该分组的变化点；选中真实机构时清除。
const nodeChangeGroupFocus = ref(null);
let nodeChangeInitialState = null;

const NODE_CHANGE_CACHE_KEY = "song-bureaucracy:node-change-timeline";

function readNodeChangeCache(signature) {
  try {
    const cached = JSON.parse(window.localStorage.getItem(NODE_CHANGE_CACHE_KEY) || "null");
    return cached?.signature === signature && Array.isArray(cached.changes) ? cached.changes : null;
  } catch {
    return null;
  }
}

function writeNodeChangeCache(signature, changes) {
  try {
    window.localStorage.setItem(NODE_CHANGE_CACHE_KEY, JSON.stringify({ signature, changes }));
  } catch {
    // 存储不可用或空间不足时，下次打开重新推算即可。
  }
}

function startNodeChangeWorker(data) {
  nodeChangeWorker?.terminate();
  nodeChangeWorker = null;
  nodeChangeTimeline = null;
  nodeChangeInitialState = null;
  // 逐年变化表也供机构节点上的“最近变化”圆圈使用，标点隐藏时照常推算。
  if (!data?.entities) return;
  const redraw = () => renderNodeChangeMarks(svgMountRef.value?.querySelector("svg.live-design-svg"));
  // 页面数据里嵌有 Vue 响应式代理，不能直接结构化克隆；序列化成 JSON 文本再传，
  // 同时用它的指纹判断能否复用上次推算的结果。
  let payload;
  try {
    payload = JSON.stringify(nodeChangePayload(toRaw(data)));
  } catch (error) {
    console.warn("节点变化点数据准备失败：", error);
    return;
  }
  const signature = `v${NODE_CHANGE_ALGORITHM_VERSION}:${YEAR_MIN}-${YEAR_MAX}:${hashText(payload)}`;
  const cached = readNodeChangeCache(signature);
  if (cached) {
    nodeChangeTimeline = new Map(cached);
    nodeChangeProgress.value = null;
    onNodeChangeTimelineReady();
    return;
  }
  if (typeof Worker === "undefined") return;
  const token = ++nodeChangeToken;
  const worker = new Worker(
    new URL("../workers/node_changes.worker.js", import.meta.url),
    { type: "module" },
  );
  nodeChangeWorker = worker;
  nodeChangeProgress.value = 0;
  worker.onmessage = (event) => {
    const message = event.data || {};
    if (message.token !== token) return;
    if (message.done || message.error) {
      if (message.done) {
        nodeChangeTimeline = new Map(message.changes);
        writeNodeChangeCache(signature, message.changes);
        onNodeChangeTimelineReady();
        return;
      } else {
        console.warn("节点变化点推算失败：", message.error);
      }
      nodeChangeProgress.value = null;
      worker.terminate();
      if (nodeChangeWorker === worker) nodeChangeWorker = null;
    } else if (message.progress != null) {
      nodeChangeProgress.value = message.progress;
    }
    redraw();
  };
  worker.postMessage({ token, payload, yearMin: YEAR_MIN, yearMax: YEAR_MAX });
}

// 点节点圆圈：把该节点设为观察对象，跳到它变化的那一年并按步进方式揭示变化。
// 该年有年内分段时，停在第一个有变化的分段上（其后可用 ＋ 继续看）。
function jumpToNodeChange(nodeData, target) {
  observationCleared.value = false;
  const year = typeof target === "number" ? target : target.year;
  if (stepRevealBase) restoreExpansionKeepingPan(stepRevealBase);
  settleStepReveal();
  navigationStep.value = null;
  pinnedNodeChange.value = null;
  if (nodeData.isVirtual) {
    focusNodeChangeGroup(nodeData);
    intraYearMoment.value = null;
  } else {
    nodeChangeGroupFocus.value = null;
    intraYearAnchorId.value = nodeData.id;
    if (Number.isFinite(target?.moment)) {
      intraYearMoment.value = target.moment;
      navigationStep.value = { ...target, entityId: nodeData.id };
    } else {
      const stages = intraYearStagesFor(year);
      const firstChanged = stages.findIndex((stage) => hasFocusChanges(stage.changes));
      intraYearMoment.value = firstChanged >= 0 ? stages[firstChanged].moment : null;
    }
  }
  if (singleSelectedYear() === year) {
    applyStepReveal();
    refreshTemplate();
    return;
  }
  commitTimelineRange([year, year], { beforeRender: applyStepReveal });
  prefetchStepNeighbors(year);
}

// 逐年变化表就绪：重绘层级图，节点圆圈由结构变化索引切换为逐年变化表。
function onNodeChangeTimelineReady() {
  groupChangeTimelineCache.clear();
  if (nodeChangeWorker) {
    nodeChangeWorker.terminate();
    nodeChangeWorker = null;
  }
  if (svgMountRef.value?.querySelector("svg.live-design-svg")) refreshTemplate();
}

function scheduleNodeChangeRestart(data) {
  window.clearTimeout(nodeChangeRestartTimer);
  nodeChangeRestartTimer = window.setTimeout(() => startNodeChangeWorker(data), 800);
}

function nodeChangeGlyph(kind, x, y, scale = 1) {
  const style = NODE_CHANGE_STYLE[kind] || NODE_CHANGE_STYLE.reparent;
  const common = { fill: style.fill, stroke: style.stroke, "stroke-width": 1.1, "pointer-events": "none" };
  const r = 3.4 * scale;
  if (kind === "appear") return svgElement("circle", { ...common, cx: x, cy: y, r });
  if (kind === "disappear") {
    return svgElement("rect", { ...common, x: x - r * 0.9, y: y - r * 0.9, width: r * 1.8, height: r * 1.8 });
  }
  if (kind === "reparent") {
    return svgElement("polygon", {
      ...common,
      points: `${x},${y - r * 1.25} ${x + r},${y} ${x},${y + r * 1.25} ${x - r},${y}`,
    });
  }
  const h = r * 1.15;
  return svgElement("polygon", {
    ...common,
    points: kind === "childAdded"
      ? `${x},${y - h} ${x + r},${y + h * 0.75} ${x - r},${y + h * 0.75}`
      : `${x},${y + h} ${x + r},${y - h * 0.75} ${x - r},${y - h * 0.75}`,
  });
}

function nodeChangeNames(ids = [], limit = 4) {
  const names = ids.map((id) => titleOf(id));
  if (names.length <= limit) return names.join("、");
  return `${names.slice(0, limit).join("、")}等${names.length}个`;
}

function groupChangeLines(change) {
  return change.kinds.map((kind) => {
    let text = "";
    if (kind === "appear") text = `出现：此年起有成员（${nodeChangeNames(change.childrenAdded)}）`;
    else if (kind === "disappear") text = `消失：此年起无成员（原有${nodeChangeNames(change.childrenRemoved)}）`;
    else if (kind === "childAdded") text = `成员新增：${nodeChangeNames(change.childrenAdded)}`;
    else if (kind === "childRemoved") text = `成员移出：${nodeChangeNames(change.childrenRemoved)}`;
    return { kind, text };
  }).filter((line) => line.text);
}

function nodeChangeLines(change, subject = null) {
  if (subject?.isGroup) return groupChangeLines(change);
  const lines = [];
  for (const kind of change.kinds) {
    let text = "";
    if (kind === "appear") {
      text = change.parentsTo?.length
        ? `新设：此年起出现，隶${nodeChangeNames(change.parentsTo)}`
        : "新设：此年起出现";
    } else if (kind === "disappear") {
      text = change.parentsFrom?.length
        ? `撤销：此年起不再出现（原隶${nodeChangeNames(change.parentsFrom)}）`
        : "撤销：此年起不再出现";
    } else if (kind === "reparent") {
      const from = change.parentsFrom?.length ? nodeChangeNames(change.parentsFrom) : "无上级";
      const to = change.parentsTo?.length ? nodeChangeNames(change.parentsTo) : "无上级";
      text = `改隶：${from} → ${to}`;
    } else if (kind === "childAdded") {
      text = `下级新增：${nodeChangeNames(change.childrenAdded)}`;
    } else if (kind === "childRemoved") {
      text = `下级移出：${nodeChangeNames(change.childrenRemoved)}`;
    }
    if (text) lines.push({ kind, text });
  }
  return lines;
}

// 原文依据：结构变化索引中该机构当年的记载（新设、撤销、改隶等）。
function nodeChangeEvidence(entityId, year) {
  const recorded = changesForEntity(structuralChangeIndex, entityId)
    .find((item) => item.eventYear === year && item.eventText);
  if (!recorded) return "";
  const text = String(recorded.eventText).replace(/\s+/g, "");
  return text.length > 30 ? `${text.slice(0, 29)}…` : text;
}

function appendNodeChangeText(parent, {
  x, y, text, size = 10, fill = "#563905", anchor = "start",
}) {
  const label = svgElement("text", {
    class: "cls-39",
    x,
    y,
    "text-anchor": anchor,
    "dominant-baseline": "central",
    "pointer-events": "none",
  });
  label.style.fontSize = `${size}px`;
  label.style.fill = fill;
  label.textContent = text;
  parent.appendChild(label);
  return label;
}

function textRight(text, fallback) {
  try {
    return Number(text.getAttribute("x")) + text.getComputedTextLength();
  } catch {
    return fallback;
  }
}

function renderNodeChangeCard(layer, subject, change, { pinned }) {
  layer.querySelector(".node-change-card")?.remove();
  layer.querySelector(".node-change-guide")?.remove();
  if (!change) return;
  const kind = primaryChangeKind(change);
  const markerX = yearScale(change.year);
  layer.insertBefore(svgElement("line", {
    class: "node-change-guide",
    x1: markerX,
    x2: markerX,
    y1: NODE_CHANGE_AXIS_Y - 8,
    y2: NODE_CHANGE_CARD_BOTTOM,
    stroke: NODE_CHANGE_STYLE[kind].stroke,
    "stroke-width": 0.8,
    "stroke-dasharray": "2 2",
    "stroke-opacity": 0.75,
    "pointer-events": "none",
  }), layer.firstChild);

  const card = svgElement("g", { class: "node-change-card" });
  const shadow = svgElement("rect", { rx: 3, fill: "#351704", "fill-opacity": 0.07, "pointer-events": "none" });
  const panel = svgElement("rect", {
    rx: 3,
    fill: NODE_CHANGE_PAPER,
    stroke: "#563905",
    "stroke-opacity": 0.55,
    "stroke-width": 0.8,
  });
  const content = svgElement("g", { class: "node-change-card-content" });
  card.append(shadow, panel, content);
  layer.appendChild(card);

  const padX = 10;
  const lineGap = 15;
  const header = formatTimelineSelectionHeader({
    selectionActive: true,
    range: [change.year, change.year],
    rangeLabel: `${change.year}年`,
    eras: props.data.meta?.eras,
    reigns: props.data.meta?.emperorReigns,
  });
  const texts = [];
  let y = 0;
  texts.push(appendNodeChangeText(content, {
    x: padX, y, text: `${subject.title} · ${header}`, size: 11.5, fill: "#351704",
  }));
  y += lineGap + 1;
  for (const line of nodeChangeLines(change, subject)) {
    content.appendChild(nodeChangeGlyph(line.kind, padX + 3.5, y, 0.85));
    texts.push(appendNodeChangeText(content, { x: padX + 12, y, text: line.text }));
    y += lineGap;
  }
  // 分组没有自己的原文，取当年进出成员中第一条有记载的作依据。
  const evidenceSource = subject.isGroup
    ? [...(change.childrenAdded || []), ...(change.childrenRemoved || [])]
      .map((id) => ({ id, text: nodeChangeEvidence(id, change.year) }))
      .find((item) => item.text)
    : { id: subject.entityId, text: nodeChangeEvidence(subject.entityId, change.year) };
  if (evidenceSource?.text) {
    const label = subject.isGroup ? `依据（${titleOf(evidenceSource.id)}）：` : "依据：";
    texts.push(appendNodeChangeText(content, {
      x: padX, y, text: `${label}${evidenceSource.text}`, size: 9, fill: "#7a6a55",
    }));
    y += lineGap - 1;
  }
  if (!pinned) {
    texts.push(appendNodeChangeText(content, { x: padX, y, text: "点击跳转到该年", size: 9, fill: "#918069" }));
    y += lineGap - 1;
  }
  const width = Math.max(150, Math.max(...texts.map((text) => textRight(text, 200))) + padX + (pinned ? 14 : 0));
  // 文字以首行中线为 0：面板上沿留 9，下沿在末行中线下 7。
  const top = -9;
  const height = y - lineGap + 7 - top;
  const left = Math.max(TIMELINE_X_MIN, Math.min(NODE_CHANGE_CARD_MAX_X - width, markerX - width / 2));
  card.setAttribute("transform", `translate(${left} ${NODE_CHANGE_CARD_BOTTOM - height - top})`);
  for (const rect of [panel, shadow]) {
    rect.setAttribute("x", "0");
    rect.setAttribute("y", String(top));
    rect.setAttribute("width", String(width));
    rect.setAttribute("height", String(height));
  }
  shadow.setAttribute("transform", "translate(1.6 1.6)");

  if (pinned) {
    const close = svgElement("g", {
      class: "node-change-close", role: "button", tabindex: 0, "aria-label": "关闭变化说明",
    });
    close.append(svgElement("rect", { x: width - 17, y: -8, width: 14, height: 14, fill: "transparent" }));
    appendNodeChangeText(close, { x: width - 10, y: -1, text: "×", size: 12, fill: "#7a6a55", anchor: "middle" });
    close.style.cursor = "pointer";
    const dismiss = (event) => {
      event.preventDefault();
      event.stopPropagation();
      pinnedNodeChange.value = null;
      renderNodeChangeMarks(layer.ownerSVGElement);
    };
    d3.select(close)
      .on("mousedown", (event) => event.preventDefault())
      .on("click", dismiss)
      .on("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") dismiss(event);
      });
    card.appendChild(close);
  }
}

function renderNodeChangeCaption(layer, subject, changes) {
  const x = 94;
  const y = 1064;
  if (!changes) {
    const progress = nodeChangeProgress.value;
    if (progress != null) {
      appendNodeChangeText(layer, {
        x, y, text: `正在推算${subject.title}的变化点… ${Math.round(progress * 100)}%`, size: 9.5, fill: "#918069",
      });
    }
    return;
  }
  layer.appendChild(nodeChangeGlyph("reparent", x + 3, y, 0.8));
  const caption = appendNodeChangeText(layer, {
    x: x + 10,
    y,
    text: changes.length
      ? `${subject.title}${subject.isGroup ? "（分组）" : ""} · ${changes.length} 处${subject.isGroup ? "成员" : "结构"}变化`
      : `${subject.title} · 各年无结构变化`,
  });
  if (!changes.length) return;
  let legendX = textRight(caption, x + 130) + 14;
  for (const [kind, label] of subject.isGroup ? NODE_CHANGE_GROUP_LEGEND : NODE_CHANGE_LEGEND) {
    layer.appendChild(nodeChangeGlyph(kind, legendX + 3, y, 0.75));
    const legend = appendNodeChangeText(layer, { x: legendX + 9, y, text: label, size: 9, fill: "#7a6a55" });
    legendX = textRight(legend, legendX + 40) + 10;
  }
}

// 虚拟节点的成员规则：候选机构（按分组规则可能属于该组）与“给定上级时是否在组内”。
function nodeChangeGroupRule(nodeData) {
  const [, scope] = String(nodeData.id).split(":");
  if (nodeData.isSubordinateGroup) {
    const parentId = Number(scope);
    const parentTitle = entityMap.get(parentId)?.title;
    return {
      candidate: (entity) => subordinateGroupFor(parentTitle, entity.title) === nodeData.title,
      belongs: (parents) => parents.includes(parentId),
    };
  }
  // 制度分组与大类根都挂在层级顶端：成员是该大类中没有上级的机构。
  const category = nodeData.isInstitutionGroup ? scope : nodeData.title;
  return {
    candidate: (entity) => entityCategory(entity) === category
      && (!nodeData.isInstitutionGroup || entityInstitutionGroup(entity, category) === nodeData.title),
    belongs: (parents) => parents.length === 0,
  };
}

function focusNodeChangeGroup(nodeData) {
  nodeChangeGroupFocus.value = { id: nodeData.id, title: nodeData.title, rule: nodeChangeGroupRule(nodeData), changes: null };
}

const NODE_DOUBLE_CLICK_MS = 260;
let pendingNodeClick = null;

// 另一处点击到来时，先把尚在等待的单击立即执行掉，避免被吞。
function flushPendingNodeClick() {
  if (!pendingNodeClick) return;
  window.clearTimeout(pendingNodeClick.timer);
  const { run } = pendingNodeClick;
  pendingNodeClick = null;
  run();
}

// 双击节点：设为观察对象。机构记为观察机构；虚拟分组改为观察该组成员变化。
function queueGhostNodeClick(nodeData, inspect) {
  if (pendingNodeClick?.id === nodeData.id) {
    window.clearTimeout(pendingNodeClick.timer);
    pendingNodeClick = null;
    setObservedNode(nodeData);
    return;
  }
  flushPendingNodeClick();
  pendingNodeClick = {
    id: nodeData.id,
    run: inspect,
    timer: window.setTimeout(() => {
      pendingNodeClick = null;
      inspect();
    }, NODE_DOUBLE_CLICK_MS),
  };
}

function setObservedNode(nodeData) {
  const entityId = nodeData.isGhost ? nodeData.ghostOf : nodeData.id;
  const cancelObservation = nodeData.isVirtual
    ? observedNodeId() === nodeData.id
    : observedEntityId() === entityId || (!nodeData.isGhost && isRenamedObserved(entityId));
  settleStepReveal();
  if (cancelObservation) {
    observationCleared.value = true;
    intraYearAnchorId.value = null;
    nodeChangeGroupFocus.value = null;
    pinnedNodeChange.value = null;
    refreshTemplate();
    return;
  }
  observationCleared.value = false;
  if (nodeData.isVirtual) {
    focusNodeChangeGroup(nodeData);
  } else {
    nodeChangeGroupFocus.value = null;
    intraYearAnchorId.value = nodeData.isGhost ? nodeData.ghostOf : nodeData.id;
    selectedId.value = intraYearAnchorId.value;
    // 换了观察对象，原先的年内时刻未必还有意义，回到该年年末。
    if (!nodeData.isGhost) intraYearMoment.value = null;
    else {
      // 在被撤的原时刻观察，不跳到年末，也不回退到其它存续机构。
      selectedId.value = nodeData.ghostOf;
      ghostDetailSelection.value = { id: nodeData.ghostOf, moment: currentSnapshot.value?.moment };
      revealObservedGhost();
    }
  }
  pinnedNodeChange.value = null;
  refreshTemplate();
}

// 观察对象：时间轴变化点、年内分段与编制高亮共同围绕的对象。点过的虚拟分组优先；
// 否则为明确设为观察的机构（变化点跳转等）——该机构某时不存在、选中被自动改到别处时仍保持不变。
// 单击只是选中看详情，不进入观察（比较）模式，不再以 selectedId 兜底。
function observedEntityId() {
  return observationCleared.value || nodeChangeGroupFocus.value ? null : (intraYearAnchorId.value ?? null);
}

function observedNodeId() {
  return nodeChangeGroupFocus.value?.id ?? observedEntityId();
}

// 观察的机构此刻已改名：新名节点就是它（同一机构），代它显示观察框与年度圆圈。
function isRenamedObserved(entityId) {
  const observedId = observedEntityId();
  return observedId != null && currentSnapshot.value?.renamedFrom?.get(entityId) === observedId;
}

// 虚拟分组各年的成员变化（按分组 id 缓存，逐年变化表更新时清空）。
const groupChangeTimelineCache = new Map();
function groupChangesFor(nodeData, rule = nodeChangeGroupRule(nodeData)) {
  if (!nodeChangeTimeline) return null;
  if (groupChangeTimelineCache.has(nodeData.id)) return groupChangeTimelineCache.get(nodeData.id);
  nodeChangeInitialState ??= nodeStateForYear(toRaw(props.data), YEAR_MIN);
  const candidateIds = toRaw(props.data).entities
    .filter((entity) => entity.type === "机构" && rule.candidate(entity))
    .map((entity) => entity.id);
  const changes = groupChangeTimeline({
    candidateIds,
    belongs: rule.belongs,
    initialState: nodeChangeInitialState,
    entityChanges: nodeChangeTimeline,
  });
  groupChangeTimelineCache.set(nodeData.id, changes);
  return changes;
}

// 由逐年变化表得出节点“最近过去/当年/最近未来”的变化，结构与 changeSummaryForEntities 相同。
function summaryFromYearChanges(changes, year) {
  if (!changes?.length) return { past: null, current: null, future: null, total: 0 };
  let past = null;
  let current = null;
  let future = null;
  for (const change of changes) {
    if (change.year < year && (!past || change.year > past.year)) past = change;
    else if (change.year === year) current = change;
    else if (change.year > year && (!future || change.year < future.year)) future = change;
  }
  const item = (change) => change && {
    year: change.year,
    distance: Math.abs(year - change.year),
    count: change.kinds.length,
  };
  return { past: item(past), current: item(current), future: item(future), total: changes.length };
}

// 当前要在时间轴上标出变化点的对象：点过的虚拟分组，否则为观察中的机构。
function nodeChangeSubject() {
  const focus = nodeChangeGroupFocus.value;
  if (focus) {
    if (!focus.changes && nodeChangeTimeline) focus.changes = groupChangesFor(focus, focus.rule);
    return { key: focus.id, title: focus.title, isGroup: true, changes: nodeChangeTimeline ? focus.changes : null };
  }
  const entity = entityMap.get(observedEntityId());
  if (!entity || entity.type !== "机构" || seatEntityIds.has(entity.id)
    || collectiveEntityIds.has(entity.id)) return null;
  return {
    key: `entity:${entity.id}`,
    title: entity.title,
    entityId: entity.id,
    isGroup: false,
    changes: nodeChangeTimeline ? nodeChangeTimeline.get(entity.id) || [] : null,
  };
}

function renderNodeChangeMarks(svg) {
  if (!svg) return;
  svg.querySelector(".timeline-node-changes")?.remove();
  if (!NODE_CHANGE_MARKS_VISIBLE || viewMode.value !== "hierarchy") return;
  const subject = nodeChangeSubject();
  if (!subject) return;

  const layer = svgElement("g", { class: "timeline-node-changes", "aria-label": `${subject.title}的结构变化点` });
  svg.appendChild(layer);
  const changes = subject.changes
    ? subject.changes.filter((change) => change.year >= YEAR_MIN && change.year <= YEAR_MAX)
    : null;
  renderNodeChangeCaption(layer, subject, changes);
  if (!changes?.length) return;

  const singleYear = timelineSelectionActive.value && selectedRange.value[0] === selectedRange.value[1]
    ? selectedRange.value[0]
    : null;
  const pinned = pinnedNodeChange.value?.key === subject.key && pinnedNodeChange.value.year === singleYear
    ? changes.find((change) => change.year === singleYear) || null
    : null;
  const marks = svgElement("g", { class: "node-change-marks" });
  layer.appendChild(marks);
  const pixelsPerYear = Math.abs(yearScale(YEAR_MIN + 1) - yearScale(YEAR_MIN));
  const hitWidth = Math.max(4, Math.min(10, pixelsPerYear));
  for (const change of changes) {
    const x = yearScale(change.year);
    const group = svgElement("g", {
      class: "node-change-mark",
      role: "button",
      tabindex: 0,
      "aria-label": `${change.year}年：${nodeChangeLines(change, subject).map((line) => line.text).join("；")}`,
    });
    if (change.year === singleYear) {
      group.appendChild(svgElement("circle", {
        cx: x,
        cy: NODE_CHANGE_AXIS_Y,
        r: 6.6,
        fill: "none",
        stroke: "#563905",
        "stroke-width": 0.9,
        "pointer-events": "none",
      }));
    }
    group.appendChild(nodeChangeGlyph(primaryChangeKind(change), x, NODE_CHANGE_AXIS_Y));
    // 命中区按一年的宽度切分，相邻年份的点也能分别悬停。
    group.appendChild(svgElement("rect", {
      x: x - hitWidth / 2, y: NODE_CHANGE_AXIS_Y - 8, width: hitWidth, height: 16, fill: "transparent",
    }));
    group.style.cursor = "pointer";
    const activate = (event) => {
      event.preventDefault();
      event.stopPropagation();
      pinnedNodeChange.value = { key: subject.key, year: change.year };
      commitTimelineRange([change.year, change.year]);
    };
    d3.select(group)
      .on("mousedown", (event) => {
        event.preventDefault();
        event.stopPropagation();
      })
      .on("mouseenter", () => renderNodeChangeCard(layer, subject, change, { pinned: false }))
      .on("mouseleave", () => renderNodeChangeCard(layer, subject, pinned, { pinned: true }))
      .on("click", activate)
      .on("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") activate(event);
      });
    marks.appendChild(group);
  }
  renderNodeChangeCard(layer, subject, pinned, { pinned: true });
}

const INTRA_YEAR_STAGE_Y = 110;

// 当前时刻所在的分段：换了分段依据的机构后，原时刻未必恰是某段起点，取不晚于它的最后一段。
function stageContaining(stages, moment) {
  let found = null;
  for (const stage of stages) if (stage.moment <= moment) found = stage;
  return found;
}

function selectIntraYearStage(moment, isLast) {
  const reveal = prepareStepReveal();
  // 最后一段与年末截面相同，统一记为年末，避免同一画面两种状态。
  intraYearMoment.value = isLast ? null : moment;
  reveal();
  refreshTemplate();
}

// ── 步进揭示：每走一步（切年内分段、＋/− 跨年），只把这一步真正变化的部分临时展开并标出。
// 每一步只重建焦点和变化路径；无变化时仅保留焦点路径。
// 用户手动展开/收起后退出变化过滤，恢复正常浏览。
let stepRevealBase = null;
let stepVisibleEntityIds = null;
let currentGhostPlan = null;
const stepReveal = ref(null); // { changes, prefix }
const ghostDetailSelection = ref(null); // 明确点击的历史对象，不回退到当前存续机构。
const stepDetailsOpen = ref(false);
const stepDetailLines = computed(() => intraYearChangeLines((stepReveal.value || currentStageChangeInfo())?.changes));

function hasFocusChanges(changes) {
  return Boolean(changes) && Object.values(changes).some((list) => list.length);
}

function observedFactsAt(snapshot, entityId) {
  return focusFacts(snapshot, entityId, focusLineage(toRaw(props.data), entityId));
}

// 保留完整差异；附带于设撤的下级和编制仍需供展开和明细核对，不能从模型中清空。
function essentialStepChanges(changes) {
  return changes;
}

// 当前所在年内分段相对上一段（首段相对上年末）的变化；该年无分段时为空。
// 本步区间 (上一时刻, 本时刻]：年内分段取前一段起点，首段取上年末。用于找变化的原文依据。
function stageInterval(stages, stage, year) {
  const index = stages.indexOf(stage);
  const from = index > 0 ? stages[index - 1].moment : year - 1 + YEAR_END_FRACTION;
  return { fromMoment: from, toMoment: currentSnapshot.value?.moment ?? stage.moment };
}

function currentStageChangeInfo() {
  const step = navigationStep.value;
  const stages = currentIntraYearStages();
  if (step?.entityId === observedEntityId() && step.moment === activeIntraYearMoment()) {
    const stage = stages.find((item) => item.moment === step.moment);
    return {
      changes: step.changes, prefix: `${step.year}年${step.label} · 较上一时刻`,
      ...(stage ? stageInterval(stages, stage, step.year) : {}),
    };
  }
  const stage = stageContaining(stages, activeIntraYearMoment() ?? Infinity);
  return stage?.changes
    ? {
      changes: essentialStepChanges(stage.changes), prefix: stage.isYearStart ? "较上年末" : "较上一段",
      ...stageInterval(stages, stage, singleSelectedYear()),
    }
    : null;
}

// 当前画面相对“时间上的前一状态”的变化：有年内分段用分段结果，否则比上一年年末。
function currentStepChangeInfo() {
  const entityId = observedEntityId();
  const year = singleSelectedYear();
  if (entityId == null || year == null || viewMode.value !== "hierarchy") return null;
  const stageInfo = currentStageChangeInfo();
  if (stageInfo) return stageInfo;
  if (year <= YEAR_MIN) return null;
  return {
    changes: essentialStepChanges(
      diffFocusFacts(observedFactsAt(yearSnapshot(year - 1), entityId), observedFactsAt(yearSnapshot(year), entityId)),
    ),
    prefix: "较上一年",
    fromMoment: year - 1 + YEAR_END_FRACTION,
    toMoment: year + YEAR_END_FRACTION,
  };
}

function restoreExpansionKeepingPan(saved) {
  const pan = { x: hierarchyPanX, y: hierarchyPanY };
  applyHierarchyExpansion(saved);
  hierarchyPanX = pan.x;
  hierarchyPanY = pan.y;
}

// 必须在改动年份/月日前捕获基准。后退也按刚离开的画面计算，
// 不能复用目标分段相对其历史前一段的差异。
function prepareStepReveal(prefix = "较上一步") {
  const entityId = observedEntityId();
  const snapshot = currentSnapshot.value;
  const previousFacts = snapshot && entityId != null ? observedFactsAt(snapshot, entityId) : null;
  navigationStep.value = null;
  return () => {
    const next = currentSnapshot.value;
    const info = previousFacts && next ? {
      changes: diffFocusFacts(previousFacts, observedFactsAt(next, entityId)),
      prefix,
      fromMoment: snapshot.moment,
      toMoment: next.moment,
    } : null;
    applyStepReveal(info);
  };
}

function applyStepReveal(info = currentStepChangeInfo()) {
  ghostDetailSelection.value = null;
  focusedMoveLayoutId = null;
  if (!stepRevealBase) stepRevealBase = captureHierarchyExpansion();
  // 每一步只展示变化及其连接路径，不能把用户原先展开的
  // 无变化分支或上一步的自动展开混入本步。原展开态仅留作退出步进时恢复。
  expandedHierarchyPath = [];
  expandedInstitutionGroupIds = [];
  expandedSubordinateGroupIds = [];
  expandedDetailId.value = null;
  inlineDetailOfficialId.value = null;
  lastExpandedHierarchyId = null;
  lastExpandedInstitutionGroupId = null;
  lastExpandedSubordinateGroupId = null;
  // 空差异也保留，避免详情/编制标记回退到目标分段的旧变化。
  stepReveal.value = info;
  stepDetailsOpen.value = false;
  if (info) revealStepChanges(info.changes);
  revealObservedGhost();
  const changes = info?.changes;
  stepVisibleEntityIds = new Set([
    observedEntityId(), ...expandedHierarchyPath,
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

// 观察机构此时不存在：展开到它虚影所在的位置（上级机构或原制度分组），保证虚影与其圆圈可见。
function revealObservedGhost() {
  const placement = observedGhostPlacement(currentSnapshot.value);
  if (!placement) return;
  const entity = entityMap.get(placement.id);
  const parent = entityMap.get(placement.parent);
  const previousPath = expandedHierarchyPath;
  const previousGroups = expandedInstitutionGroupIds;
  const previousSubgroups = expandedSubordinateGroupIds;
  if (parent) {
    focusHierarchyContext(parent, true);
    expandedHierarchyPath = [...new Set([...expandedHierarchyPath, parent.id])];
    const group = subordinateGroupFor(parent.title, entity?.title);
    if (group) expandedSubordinateGroupIds.push(subordinateGroupId(parent.id, group));
  } else if (entity) {
    focusHierarchyContext(entity, true);
  }
  expandedHierarchyPath = [...new Set([...previousPath, ...expandedHierarchyPath])];
  expandedInstitutionGroupIds = [...new Set([...previousGroups, ...expandedInstitutionGroupIds])];
  expandedSubordinateGroupIds = [...new Set([...previousSubgroups, ...expandedSubordinateGroupIds])];
  collapsedHierarchyIds.delete(`category:${selectedCategory.value}`);
  hierarchyPanFocusId = `ghost:${placement.id}`;
}

// 手动操作后不再恢复到揭示前的状态，也撤掉本步标记。
function settleStepReveal() {
  ghostDetailSelection.value = null;
  focusedMoveLayoutId = null;
  stepRevealBase = null;
  stepVisibleEntityIds = null;
  stepReveal.value = null;
}

// 本步新出现、新增为下级或改隶的机构：层级图上以朱红虚线框标出。
function stepRevealMarks() {
  const marks = new Map();
  const changes = stepReveal.value?.changes;
  if (!changes) return marks;
  for (const id of changes.appeared) marks.set(id, "新出现");
  for (const { from, to } of changes.renamed || []) marks.set(to, `改名：${titleOf(from)} → ${titleOf(to)}`);
  for (const id of changes.childrenAdded) marks.set(id, "新增下级");
  for (const item of changes.reparented) marks.set(item.id, item.to.length ? "改隶" : "独立");
  for (const item of changes.descendantChanges || []) {
    if (item.inScopeAfter !== false && item.to.length) marks.set(item.id, item.from.length ? "改隶" : "新增下属");
  }
  for (const item of changes.descendantStaffChanges || []) {
    if (!marks.has(item.org)) marks.set(item.org, "编制变化");
  }
  for (const item of changes.relationChanges || []) {
    const label = `${item.relationType}：${titleOf(item.source)} → ${titleOf(item.target)}`;
    for (const id of [item.source, item.target]) {
      marks.set(id, [marks.get(id), label].filter(Boolean).join('；'));
    }
  }
  return marks;
}

// 本步撤去/移出的机构在原位置留下的虚影：
// childGhosts: 上级 id → [{ id, tag }]；rootGhosts: id → tag（消失前为根机构）。
function stepGhostPlan() {
  const plan = { childGhosts: new Map(), rootGhosts: new Map() };
  const changes = stepReveal.value?.changes;
  const snapshot = currentSnapshot.value;
  if (!changes || !snapshot) return plan;
  const add = (parentId, id, tag) => {
    if (!plan.childGhosts.has(parentId)) plan.childGhosts.set(parentId, []);
    if (!plan.childGhosts.get(parentId).some((item) => item.id === id)) plan.childGhosts.get(parentId).push({ id, tag });
  };
  // 观察的机构本步改名：它的下级虚影留在新名之下。
  const anchorId = (changes.renamed || []).find((item) => item.from === observedEntityId())?.to
    ?? observedEntityId();
  for (const item of changes.descendantChanges || []) {
    for (const parent of item.from.filter((id) => item.inScopeAfter === false || !item.to.includes(id))) {
      add(parent, item.id, item.existsAfter ? "移出" : "撤");
    }
  }
  for (const id of changes.childrenRemoved) {
    add(anchorId, id, snapshot.entityIds.has(id) ? "移出" : "撤");
  }
  for (const { id, from } of changes.disappearedFrom || []) {
    const parents = from.filter((parentId) => snapshot.entityIds.has(parentId));
    if (parents.length) for (const parent of parents) add(parent, id, "撤");
    else if (!plan.childGhosts.get(anchorId)?.some((item) => item.id === id)) plan.rootGhosts.set(id, "撤");
  }
  return plan;
}

// 以真实年内快照定位虚影，不依赖会漏掉同年设撤的年度变化表。
function observedGhostPlacement(snapshot) {
  const anchorId = observedEntityId();
  if (anchorId == null || !snapshot || snapshot.entityIds.has(anchorId)) return null;
  return observedGhostPlacementForMoment(toRaw(props.data), anchorId, snapshot.moment, {
    currentSnapshot: snapshot,
  });
}

function addObservedAbsentGhost(plan, snapshot) {
  // 观察的旧名此刻已改名：同一机构以新名在图中，不再另留旧名虚影。
  const renamedFrom = snapshot?.renamedFrom;
  if (renamedFrom?.size && [...renamedFrom.values()].includes(observedEntityId())) return;
  const placement = observedGhostPlacement(snapshot);
  if (!placement) return;
  const { id: anchorId, parent } = placement;
  const tag = stepReveal.value?.changes.disappeared.includes(anchorId) ? "撤" : placement.tag;
  if (plan.rootGhosts.has(anchorId)) return;
  for (const items of plan.childGhosts.values()) if (items.some((item) => item.id === anchorId)) return;
  if (parent != null) {
    if (!plan.childGhosts.has(parent)) plan.childGhosts.set(parent, []);
    plan.childGhosts.get(parent).push({ id: anchorId, tag });
  } else {
    plan.rootGhosts.set(anchorId, tag);
  }
}

function ghostTreeNode(entityId, tag, visiting = new Set()) {
  const seen = new Set([...visiting, entityId]);
  const children = (currentGhostPlan?.childGhosts.get(entityId) || [])
    .filter((item) => !seen.has(item.id))
    .map((item) => ghostTreeNode(item.id, item.tag, seen));
  return {
    id: `ghost:${entityId}`,
    ghostOf: entityId,
    ghostTag: tag,
    isGhost: true,
    title: entityMap.get(entityId)?.title || String(entityId),
    childCount: 0,
    hiddenCount: 0,
    children,
  };
}

// 只展开变化所在的位置：观察机构在则展开到它；新增下级只展开其所在分组；
// 编制变化打开编制书脊；观察机构此时不在，则展开到改隶或新出现的前身/后继。
function revealStepChanges(changes) {
  const snapshot = currentSnapshot.value;
  if (!snapshot) return;
  // 关系端点也可能是官职、统称、治所或已撤实体，不能将它们当作
  // 当前根机构定位而打开无关制度组。官职由所属机构定位，缺席实体由虚影揭示。
  const canRevealInstitution = (id) => entityMap.get(id)?.type === "机构"
    && snapshot.entityIds.has(id)
    && !collectiveEntityIds.has(id)
    && !seatEntityIds.has(id);
  // 观察的机构此刻已改名：展开、定位都落到新名（同一机构）上。
  const observed = entityMap.get(observedEntityId());
  const renamedTo = observed && !snapshot.entityIds.has(observed.id)
    ? [...(snapshot.renamedFrom || [])].find(([, from]) => from === observed.id)?.[0]
    : null;
  const anchor = renamedTo != null ? entityMap.get(renamedTo) : observed;
  const anchorPresent = anchor && snapshot.entityIds.has(anchor.id);
  const staffChanged = changes.staffAdded.length || changes.staffRemoved.length || changes.staffChanged.length;
  // 每个变化对象都累积展开路径，不只取第一个后继。跨类别仍由完整明细保留。
  const category = selectedCategory.value;
  const paths = new Set(expandedHierarchyPath);
  const groups = new Set(expandedInstitutionGroupIds);
  const subgroups = new Set(expandedSubordinateGroupIds);
  const targets = new Set([
    ...(anchorPresent ? [anchor.id] : []), ...changes.appeared,
    ...(changes.renamed || []).map((item) => item.to),
    ...changes.reparented.flatMap((item) => [item.id, ...item.from, ...item.to]),
    ...changes.childrenAdded, ...changes.childrenRemoved,
    ...changes.disappearedFrom.flatMap((item) => item.from.length ? item.from : [item.id]),
    ...(changes.descendantChanges || []).flatMap((item) => [item.id, ...item.from, ...item.to]),
    ...(changes.descendantStaffChanges || []).map((item) => item.org),
    ...(changes.relationChanges || []).flatMap((item) => [item.source, item.target]),
    ...stepRelationInstitutions(changes),
  ]);
  for (const id of targets) {
    const entity = entityMap.get(id);
    if (!canRevealInstitution(id)) continue;
    const context = resolveHierarchyContext(id, hierarchyEdgesForView(), entityMap);
    if (entityCategory(context.root || entity) !== category) continue;
    focusHierarchyContext(entity, true);
    expandedHierarchyPath.forEach((item) => paths.add(item));
    expandedInstitutionGroupIds.forEach((item) => groups.add(item));
    expandedSubordinateGroupIds.forEach((item) => subgroups.add(item));
  }
  expandedHierarchyPath = [...paths];
  expandedInstitutionGroupIds = [...groups];
  expandedSubordinateGroupIds = [...subgroups];
  collapsedHierarchyIds.delete(`category:${category}`);
  for (const { id, from } of [...changes.disappearedFrom, ...(changes.descendantChanges || [])]) {
    for (const parentId of from.filter(canRevealInstitution)) {
      const parent = entityMap.get(parentId);
      const child = entityMap.get(id);
      expandedHierarchyPath = [...new Set([...expandedHierarchyPath, parentId])];
      const group = subordinateGroupFor(parent?.title, child?.title);
      if (group) expandedSubordinateGroupIds = [...new Set([...expandedSubordinateGroupIds, subordinateGroupId(parentId, group)])];
    }
  }
  // 需要露出的下级：新增的下级、改隶到观察机构名下的机构，以及撤去/移出的下级（以虚影显示）。
  const addedChildren = [
    ...changes.childrenAdded,
    ...changes.reparented.filter((item) => item.to.includes(anchor?.id)).map((item) => item.id),
    ...changes.childrenRemoved,
  ]
    .map((id) => entityMap.get(id))
    .filter(Boolean);
  if (anchorPresent) {
    hierarchyPanFocusId = anchor.id;
    if (addedChildren.length) {
      expandedHierarchyPath = [...new Set([...expandedHierarchyPath, anchor.id])];
      const groups = addedChildren
        .map((child) => subordinateGroupFor(anchor.title, child.title))
        .filter(Boolean)
        .map((group) => subordinateGroupId(anchor.id, group));
      expandedSubordinateGroupIds = [...new Set([...expandedSubordinateGroupIds, ...groups])];
    }
    if (staffChanged) {
      expandedDetailId.value = anchor.id;
      inlineDetailField.value = "duty";
      inlineDetailOfficialId.value = null;
      // 书脊多时卡片可横向滚动：滚到第一根有变化的书脊（新增、员额变化或撤去虚影），前留一根作参照。
      const changedOfficials = new Set([
        ...changes.staffAdded.map((item) => item.official),
        ...changes.staffChanged.map((item) => item.official),
        ...changes.staffRemoved.map((item) => item.official),
      ]);
      const firstChanged = displayStaffFor(anchor.id).findIndex((edge) => changedOfficials.has(edge.official));
      inlineCompositionScrollOffset = Math.max(0, (firstChanged - 1) * INLINE_COMPOSITION.barPitch);
    } else if (expandedDetailId.value === anchor.id) {
      expandedDetailId.value = null;
    }
    return;
  }
  if (expandedDetailId.value === anchor?.id) expandedDetailId.value = null;
}

// 本步撤去/移出的机构虚影：外形淡化，外加淡朱红虚线框，下方标“撤”/“移出”。
function styleGhostNode(nodeGroup, bounds, nodeData) {
  for (const child of [...nodeGroup.children]) child.style.opacity = "0.35";
  nodeGroup.style.pointerEvents = "none";
  nodeGroup.removeAttribute("role");
  nodeGroup.removeAttribute("tabindex");
  nodeGroup.classList.add("step-ghost-node");
  nodeGroup.setAttribute("aria-label", `${nodeData.title}（${nodeData.ghostTag}）`);
  if (!bounds) return;
  const gap = 4;
  nodeGroup.appendChild(svgElement("rect", {
    class: "step-ghost-frame",
    x: bounds.x - gap,
    y: bounds.y - gap,
    width: bounds.width + gap * 2,
    height: bounds.height + gap * 2,
    rx: 3,
    fill: "none",
    stroke: "#a23a26",
    "stroke-opacity": 0.55,
    "stroke-width": 1.2,
    "stroke-dasharray": "2 2.5",
  }));
  // 标注放在节点下方，避开上方的前后变化圆圈。
  const tag = svgElement("text", {
    class: "cls-39",
    x: bounds.x + bounds.width / 2,
    y: bounds.y + bounds.height + gap + 10,
    "text-anchor": "middle",
  });
  tag.style.fontSize = "9px";
  tag.style.fontWeight = "600";
  tag.style.fill = "#a23a26";
  tag.textContent = nodeData.ghostTag;
  nodeGroup.appendChild(tag);
  if (nodeData.ghostTag !== "移出") return;
  // 移出：虚影本身淡化后不易察觉，标签改为朱红底白字。去向优先由移出箭头表达：
  // 有箭头时只写“移出”，避免并排标签相互重叠；画不出箭头（新位置不在画布）
  // 时才在下方补一行去向。完整去向见悬停提示。
  const tip = svgElement("title");
  tip.textContent = `${nodeData.title}：移出至${ghostDestinationText(nodeData.ghostOf, Infinity)}`;
  nodeGroup.appendChild(tip);
  if (!ghostIdsWithMoveArrow.has(nodeData.id)) {
    const line = svgElement("text", {
      class: "cls-39",
      x: bounds.x + bounds.width / 2,
      y: bounds.y + bounds.height + gap + 21,
      "text-anchor": "middle",
    });
    line.style.fontSize = "8px";
    line.style.fill = "#a23a26";
    line.textContent = `→${ghostDestinationText(nodeData.ghostOf, 3)}`;
    nodeGroup.appendChild(line);
  }
  tag.style.fill = NODE_CHANGE_PAPER;
  tag.style.opacity = "1";
  nodeGroup.appendChild(tag);
  const box = tag.getBBox?.();
  const width = box?.width ? box.width + 8 : tag.textContent.length * 9 + 8;
  const pill = svgElement("rect", {
    class: "step-ghost-move-tag",
    x: bounds.x + bounds.width / 2 - width / 2,
    y: bounds.y + bounds.height + gap + 2,
    width,
    height: 11,
    rx: 2,
    fill: "#a23a26",
  });
  nodeGroup.insertBefore(pill, tag);
  const frame = nodeGroup.querySelector(".step-ghost-frame");
  frame?.setAttribute("stroke-opacity", "0.9");
  frame?.setAttribute("stroke-width", "1.4");
}

// 没有上级的机构在下方注明原因，二者要区分：
// - 独立：由上级拆分而出、原文明确独立（如 983 年三司分出的盐铁、度支、户部）；
// - 上级未载：自身存续有明确起止，但原上级已不存在、辞典未载此期隶属（如 983–986 年的三司勾院）。
const PARENT_STATUS_MARKS = {
  independent: {
    text: "独立",
    tip: (title) => `${title}：由原上级拆分而出，原文明确此时独立`,
  },
  unparented: {
    text: "上级未载",
    tip: (title) => `${title}：自身设撤记载表明此时仍存续，但原上级已不存在，辞典未载此期隶属`,
  },
};
// 小字基线距节点底边。节点底边线宽 2（外扩 1）；底边到下一层连线横段约 11.6，
// 8px 字配 2px 描边：字顶离开底边线，字底不碰连线。
const PARENT_STATUS_MARK_OFFSET = 9.5;
const PARENT_STATUS_MARK_CLEARANCE = 13; // 指向该节点的箭头终点须落在小字之下

function parentStatusMark(entityId) {
  const snapshot = currentSnapshot.value;
  if (snapshot?.independentIds?.has(entityId)) return "independent";
  if (snapshot?.unparentedIds?.has(entityId)) return "unparented";
  return null;
}

function appendParentStatusMark(nodeGroup, bounds, nodeData, kind) {
  const spec = PARENT_STATUS_MARKS[kind];
  const mark = svgElement("text", {
    class: `cls-39 parent-status-mark ${kind === "unparented" ? "unparented-mark" : "independent-mark"}`,
    x: bounds.x + bounds.width / 2,
    // 紧贴节点底部，落在节点与下一层总线之间的空隙内。
    y: bounds.y + bounds.height + PARENT_STATUS_MARK_OFFSET,
    "text-anchor": "middle",
  });
  mark.style.fontSize = "8px";
  mark.style.fill = "#918069";
  mark.style.visibility = "visible";
  // 小字会压在变化虚线框（底边外 4）上；以纸色描边留白盖住字下的虚线，不挪动布局。
  mark.style.stroke = "#f5f3ec";
  mark.style.strokeWidth = "2px";
  mark.style.strokeLinejoin = "round";
  mark.style.paintOrder = "stroke";
  mark.textContent = spec.text;
  const tip = svgElement("title");
  tip.textContent = spec.tip(nodeData.title);
  mark.appendChild(tip);
  nodeGroup.appendChild(mark);
}

// 本步由改名而来的机构：返回旧名实体 id。
function stepRenamedFrom(entityId) {
  return (stepReveal.value?.changes?.renamed || []).find((item) => item.to === entityId)?.from ?? null;
}

// 改名：同一机构换了名称，不留旧名虚影、不画下级移出线，只在新名节点底边注出旧名。
// 注记压在变化框底边与下行连线上，垫一块纸色底衬盖住线条，免得小字被穿过。
function appendRenameMark(nodeGroup, bounds, nodeData, fromId, line = 0) {
  const fromTitle = titleOf(fromId);
  const shown = fromTitle;
  const group = svgElement("g", { class: "rename-mark" });
  group.style.visibility = "visible";
  const centerX = bounds.x + bounds.width / 2;
  // 底衬中线对齐变化框底边（节点底边外 4）；与“上级未载”同时出现时顺延一行。
  const centerY = bounds.y + bounds.height + 4 + line * 11;
  const text = svgElement("text", {
    class: "cls-39",
    x: centerX,
    y: centerY,
    "text-anchor": "middle",
    "dominant-baseline": "central",
  });
  text.style.fontSize = "8px";
  const oldName = svgElement("tspan");
  oldName.style.fill = "#6f5a44";
  oldName.textContent = `原${shown}`;
  const tag = svgElement("tspan", { dx: "2" });
  tag.style.fill = "#a0432e";
  tag.textContent = "改名";
  text.append(oldName, tag);
  const backing = svgElement("rect", { rx: 2, ry: 2 });
  backing.style.fill = "#f5f3ec";
  backing.style.stroke = "#a0432e";
  backing.style.strokeWidth = "0.6px";
  const tip = svgElement("title");
  tip.textContent = `${nodeData.title}：由${fromTitle}改名而来，为同一机构；原下级随之留在本机构下`;
  group.append(backing, text, tip);
  nodeGroup.appendChild(group);
  // 字宽随字体而定，挂进文档后按实际大小铺底衬；取不到尺寸时按每字 8 估算。
  let width = (shown.length + 3) * 8;
  try {
    const box = text.getBBox();
    if (box.width) width = box.width;
  } catch { /* 未渲染时用估算值 */ }
  backing.setAttribute("x", String(centerX - width / 2 - 2.5));
  backing.setAttribute("y", String(centerY - 6));
  backing.setAttribute("width", String(width + 5));
  backing.setAttribute("height", "12");
}

// 移出机构的去向：当前截面中的上级；没有上级即成为独立机构。
function ghostDestinationText(entityId, maxLength = 6) {
  const parents = (currentSnapshot.value?.hierarchyEdges || [])
    .filter((edge) => edge.child === entityId)
    .map((edge) => titleOf(edge.parent))
    .filter(Boolean);
  if (!parents.length) return "独立";
  const text = parents.join("、");
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

// 移出机构：从原位置虚影画朱红虚线箭头指向它的新位置。
function appendGhostMoveArrows(layer, hierarchyNodes, nodeLayout) {
  const liveById = new Map();
  for (const node of hierarchyNodes) {
    if (!node.data.isGhost && !node.data.isVirtual) liveById.set(node.data.id, node);
  }
  const arrows = [];
  for (const node of hierarchyNodes) {
    if (!node.data.isGhost || node.data.ghostTag !== "移出") continue;
    const live = liveById.get(node.data.ghostOf);
    const from = nodeLayout.get(node);
    const to = live && nodeLayout.get(live);
    if (from && to) arrows.push({ node, live, from, to });
  }
  // 同一目标有多条入边时，终点沿目标边按起点左右次序错开，避免箭头叠成一点。
  const inbound = new Map();
  for (const arrow of arrows) inbound.set(arrow.live, [...(inbound.get(arrow.live) || []), arrow]);
  for (const items of inbound.values()) {
    items.sort((a, b) => a.from.x - b.from.x);
    const spread = Math.min(4, 24 / Math.max(1, items.length - 1));
    items.forEach((item, index) => { item.endX = item.to.x + (index - (items.length - 1) / 2) * spread; });
  }
  for (const { node, live, from, to, endX } of arrows) {
    // 一律从虚影底部出发：目标在上层时连到其底部，同层或下层连到其顶部。
    // 曲线纵向跨过整行节点而呈斜向，不会贴在层间总线上与层级连线混在一起。
    const startY = from.bottom;
    // 目标在上层时连到其底部；底部若有“独立/上级未载”小字，终点落到小字之下，不压字。
    const endY = to.y < from.y
      ? to.bottom + (parentStatusMark(live.data.id) ? PARENT_STATUS_MARK_CLEARANCE : 3)
      : to.top - 3;
    const midY = (startY + endY) / 2;
    const d = `M${from.x},${startY} C${from.x},${midY} ${endX},${midY} ${endX},${endY}`;
    const group = svgElement("g", {
      class: "step-ghost-move",
      role: "button",
      tabindex: 0,
      "data-ghost-layout-id": String(node.data.id),
      "data-live-layout-id": String(live.data.id),
      "aria-label": `${node.data.title}：移出至${ghostDestinationText(node.data.ghostOf, Infinity)}`,
    });
    group.appendChild(svgElement("path", {
      class: "step-ghost-move-arrow",
      d,
      fill: "none",
      stroke: "#a23a26",
      "stroke-width": 1.2,
      "stroke-dasharray": "4 3",
      "stroke-opacity": 0.75,
      "marker-end": "url(#step-ghost-move-arrowhead)",
    }));
    // 虚线很细，另加一条透明宽线作为悬停与点击的命中区域。
    group.appendChild(svgElement("path", {
      class: "step-ghost-move-hit",
      d,
      fill: "none",
      stroke: "transparent",
      "stroke-width": 10,
      "pointer-events": "stroke",
    }));
    const title = svgElement("title");
    title.textContent = `${node.data.title}：移出至${ghostDestinationText(node.data.ghostOf, Infinity)}（点击突出显示，再次点击取消）`;
    group.appendChild(title);
    const toggle = (event) => {
      event.preventDefault();
      event.stopPropagation();
      focusedMoveLayoutId = focusedMoveLayoutId === String(node.data.id) ? null : String(node.data.id);
      applyMoveArrowFocus(layer);
    };
    d3.select(group)
      .on("pointerdown.move-arrow", (event) => event.stopPropagation())
      .on("mousedown.move-arrow", (event) => event.preventDefault())
      .on("click.move-arrow", toggle)
      .on("dblclick.move-arrow", (event) => {
        event.preventDefault();
        event.stopPropagation();
      })
      .on("keydown.move-arrow", (event) => {
        if (event.key === "Enter" || event.key === " ") toggle(event);
      });
    layer.appendChild(group);
  }
  applyMoveArrowFocus(layer);
}

let ghostIdsWithMoveArrow = new Set(); // 本次绘制中有移出箭头的虚影（布局 id）

// 选中的移出箭头（虚影的布局 id）：只保留该箭头、虚影与新位置，其余淡化。
let focusedMoveLayoutId = null;
function applyMoveArrowFocus(layer) {
  for (const element of layer.querySelectorAll(".is-move-focus")) element.classList.remove("is-move-focus");
  const group = focusedMoveLayoutId == null
    ? null
    : [...layer.querySelectorAll(".step-ghost-move")].find((item) => item.dataset.ghostLayoutId === focusedMoveLayoutId);
  if (!group) {
    focusedMoveLayoutId = null;
    layer.classList.remove("has-focused-move");
    return;
  }
  const keep = new Set([group.dataset.ghostLayoutId, group.dataset.liveLayoutId]);
  group.classList.add("is-move-focus");
  for (const element of layer.children) {
    if (keep.has(element.dataset?.layoutId)) element.classList.add("is-move-focus");
  }
  layer.classList.add("has-focused-move");
}

function ensureGhostMoveArrowhead(svg) {
  if (svg.querySelector("#step-ghost-move-arrowhead")) return;
  let defs = svg.querySelector("defs");
  if (!defs) {
    defs = svgElement("defs");
    svg.insertBefore(defs, svg.firstChild);
  }
  const marker = svgElement("marker", {
    id: "step-ghost-move-arrowhead",
    viewBox: "0 0 8 8",
    refX: 6,
    refY: 4,
    markerWidth: 6,
    markerHeight: 6,
    orient: "auto-start-reverse",
  });
  marker.appendChild(svgElement("path", { d: "M0,0 L8,4 L0,8 Z", fill: "#a23a26" }));
  defs.appendChild(marker);
}

// 本步变化的机构：朱红虚线框（观察对象为实线框）。
function appendStepChangeFrame(nodeGroup, bounds, label) {
  const gap = 4;
  const frame = svgElement("rect", {
    style: "visibility: visible",
    class: "step-change-frame",
    x: bounds.x - gap,
    y: bounds.y - gap,
    width: bounds.width + gap * 2,
    height: bounds.height + gap * 2,
    rx: 3,
    fill: "none",
    stroke: "#a23a26",
    "stroke-width": 1.6,
    "stroke-dasharray": "4 2.5",
    "pointer-events": "none",
  });
  const title = svgElement("title");
  title.textContent = `本步变化：${label}`;
  frame.appendChild(title);
  nodeGroup.appendChild(frame);
}

// 当前一步里，观察机构新增或员额变化的编制：official → { short, text }。
function intraYearStaffMarks(orgId) {
  const marks = new Map();
  const info = stepReveal.value || currentStageChangeInfo();
  if (!info?.changes) return marks;
  const when = info.prefix;
  for (const item of orgId === observedEntityId() ? info.changes.staffAdded : []) {
    marks.set(item.official, { short: "新", text: `${when}新增编制` });
  }
  for (const item of orgId === observedEntityId() ? info.changes.staffChanged : []) {
    marks.set(item.official, {
      short: "改",
      text: `${when}${staffChangeDescription(item)}`,
    });
  }
  for (const item of info.changes.descendantStaffChanges || []) {
    if (item.org !== orgId) continue;
    const short = item.kind === 'added' ? '新' : item.kind === 'removed' ? '撤' : '改';
    const text = item.kind === 'added' ? `新增编制：${item.to ?? '未载'}人`
      : item.kind === 'removed' ? `撤去编制：${item.from ?? '未载'}人`
      : staffChangeDescription(item);
    marks.set(item.official, {short, text: `${when}${text}`});
  }
  for (const edge of currentSnapshot.value?.staffEdges || []) {
    if (edge.org !== orgId || marks.has(edge.official)) continue;
    const relations = (info.changes.relationChanges || []).filter(item => item.source === edge.official || item.target === edge.official);
    if (relations.length) marks.set(edge.official, {short: '改', text: relations.map(item => `${item.relationType}：${titleOf(item.source)} → ${titleOf(item.target)}`).join('；')});
  }
  return marks;
}

// 当前段相对上一段（首段相对上年末）的变化，写在分段按钮右侧，
// 编制增减在层级图上看不出，靠这行说明体现。
function intraYearChangeText(changes) {
  return intraYearChangeLines(changes).join("；");
}

function staffChangeDescription(item) {
  const parts = [];
  if (item.from !== item.to) parts.push(`员额${item.from ?? '未载'}→${item.to ?? '未载'}${item.to != null ? '人' : ''}`);
  for (const [before, after, label] of [
    ['fromType', 'toType', '编制类型'], ['fromGrade', 'toGrade', '品级'],
    ['fromOfficerType', 'toOfficerType', '官职类型'],
  ]) {
    if (item[before] !== item[after]) parts.push(`${label}${item[before] || '未载'}→${item[after] || '未载'}`);
  }
  return parts.join('；');
}

function intraYearChangeLines(changes) {
  if (!changes) return [];
  const quota = (value) => (value == null || value === "" ? "" : `（${value}人）`);
  const names = (ids) => nodeChangeNames(ids, Infinity);
  const parts = [];
  for (const { from, to } of changes.renamed || []) parts.push(`改名：${titleOf(from)} → ${titleOf(to)}`);
  if (changes.appeared.length) parts.push(`出现：${names(changes.appeared)}`);
  if (changes.disappeared.length) parts.push(`消失：${names(changes.disappeared)}`);
  for (const { id, from, to } of changes.reparented) {
    parts.push(`${titleOf(id)}：${from.length ? names(from) : "无上级"} → ${to.length ? names(to) : "独立"}`);
  }
  if (changes.childrenAdded.length) parts.push(`下级增：${names(changes.childrenAdded)}`);
  if (changes.childrenRemoved.length) parts.push(`下级减：${names(changes.childrenRemoved)}`);
  for (const item of changes.descendantChanges || []) {
    const action = item.inScopeAfter === false || !item.to.length ? (item.existsAfter ? "移出" : "撤销") : item.inScopeBefore === false || !item.from.length ? "新增下属" : "改隶";
    parts.push(`${titleOf(item.id)}${action}：${item.from.length ? names(item.from) : "不在观察子树中"} → ${item.to.length ? names(item.to) : "不在观察子树中"}`);
  }
  for (const item of changes.descendantStaffChanges || []) {
    const action = item.kind === "added" ? `编制增${quota(item.to)}`
      : item.kind === "removed" ? `编制减${quota(item.from)}`
      : staffChangeDescription(item);
    parts.push(`${titleOf(item.org)} · ${titleOf(item.official)}：${action}`);
  }
  for (const item of changes.relationChanges || []) {
    parts.push(`${item.relationType}：${titleOf(item.source)} → ${titleOf(item.target)}（${item.kind === 'removed' ? '回到关系发生前' : '本步发生'}）`);
  }
  if (changes.staffAdded.length) {
    parts.push(`编制增：${changes.staffAdded.map((item) => `${titleOf(item.official)}${quota(item.quota)}`).join("、")}`);
  }
  if (changes.staffRemoved.length) {
    parts.push(`编制减：${changes.staffRemoved.map((item) => `${titleOf(item.official)}${quota(item.quota)}`).join("、")}`);
  }
  for (const item of changes.staffChanged) {
    parts.push(`${titleOf(item.official)}${staffChangeDescription(item)}`);
  }
  return parts;
}

const INTRA_YEAR_CHANGE_MAX_X = 1385; // 右侧为“空间展开”等控件
const INTRA_YEAR_ROW_MIN_X = 560; // 左侧为标题与简介

// 标题下方的一排年内分段：年初 · 五月二十一日 · 十月 …，当前段实心，右侧写出该段变化。
function renderIntraYearStages(svg) {
  if (!svg) return;
  svg.querySelector(".intra-year-stages")?.remove();
  const stages = currentIntraYearStages();
  // 没有年内分段的年份，若按 ＋/− 走到这里且观察机构有变化，也只显示“较上一年”说明。
  const changeInfo = stepReveal.value || currentStageChangeInfo();
  const canCompare = singleSelectedYear() != null && entityMap.get(observedEntityId())?.type === "机构";
  if (!stages.length && !changeInfo && !canCompare) return;
  const activeStage = stageContaining(stages, activeIntraYearMoment() ?? Infinity);
  const active = activeStage?.moment;
  const layer = svgElement("g", { class: "intra-year-stages", role: "group", "aria-label": "年内分段" });
  svg.appendChild(layer);
  let x = 0;
  if (canCompare) {
    const chip = svgElement("g", {
      class: "intra-year-compare",
      role: "button",
      tabindex: 0,
      "aria-haspopup": "dialog",
      "aria-label": "与指定年份月份的截面比较",
    });
    const surface = svgElement("rect", {
      x: 0, y: INTRA_YEAR_STAGE_Y - 7.5, height: 15, rx: 7.5,
      fill: NODE_CHANGE_PAPER, stroke: "#563905", "stroke-opacity": 0.45, "stroke-width": 0.8,
    });
    chip.appendChild(surface);
    const label = appendNodeChangeText(chip, {
      x: 8, y: INTRA_YEAR_STAGE_Y + 0.5, text: "比较…", size: 10, fill: "#563905",
    });
    layer.appendChild(chip);
    const right = textRight(label, 40) + 8;
    surface.setAttribute("width", String(right));
    chip.style.cursor = "pointer";
    const title = svgElement("title");
    title.textContent = "以当前画面为前一截面，选择年份和月份比较";
    chip.appendChild(title);
    const open = (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (comparePicker.value) closeComparePicker();
      else openComparePicker(chip);
    };
    d3.select(chip)
      .on("mousedown", (event) => event.preventDefault())
      .on("click", open)
      .on("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") open(event);
      });
    x = right + 10;
  }
  if (stages.length) {
    const hint = appendNodeChangeText(layer, { x, y: INTRA_YEAR_STAGE_Y, text: "年内", size: 10, fill: "#918069" });
    x = textRight(hint, x + 22) + 8;
  }
  const chips = [];
  stages.forEach((stage, index) => {
    const isActive = stage.moment === active;
    const isLast = index === stages.length - 1;
    const chip = svgElement("g", {
      class: "intra-year-stage",
      role: "button",
      tabindex: 0,
      "aria-pressed": String(isActive),
      "aria-label": `查看${stage.label}的截面`,
    });
    const surface = svgElement("rect", {
      y: INTRA_YEAR_STAGE_Y - 7.5,
      height: 15,
      rx: 7.5,
      fill: isActive ? "#563905" : NODE_CHANGE_PAPER,
      stroke: "#563905",
      "stroke-opacity": isActive ? 1 : 0.45,
      "stroke-width": 0.8,
    });
    chip.appendChild(surface);
    const label = appendNodeChangeText(chip, {
      x: x + 8,
      y: INTRA_YEAR_STAGE_Y + 0.5,
      text: stage.label,
      size: 10,
      fill: isActive ? NODE_CHANGE_PAPER : "#563905",
    });
    layer.appendChild(chip);
    const right = textRight(label, x + 60) + 8;
    surface.setAttribute("x", String(x));
    surface.setAttribute("width", String(right - x));
    chip.style.cursor = isActive ? "default" : "pointer";
    const activate = (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!isActive) selectIntraYearStage(stage.moment, isLast);
    };
    d3.select(chip)
      .on("mousedown", (event) => event.preventDefault())
      .on("click", activate)
      .on("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") activate(event);
      });
    chips.push(chip);
    x = right + 6;
  });
  // 按钮与右侧变化说明整体居中于标题（x = 960）下方；左不越过标题区，
  // 右不越过控件区，放不下时截断说明（悬停可看全文）。
  const chipsWidth = x - 6;
  const changeText = intraYearChangeText(changeInfo?.changes);
  let note = null;
  let full = "";
  if (changeText) {
    full = `查看全部变化 · ${changeInfo.prefix}　${changeText}`;
    note = appendNodeChangeText(layer, {
      x: x + 6,
      y: INTRA_YEAR_STAGE_Y + 0.5,
      text: `查看全部变化 · ${changeText.slice(0, 90)}${changeText.length > 90 ? "…" : ""}`,
      size: 10,
      fill: "#7a6a55",
    });
  }
  const totalWidth = note ? textRight(note, x + 6) : chipsWidth;
  // 细长标题栏：年内分段与年份同一行，紧接年份右侧，右边界为设置控件。
  const compact = headerLayout().compact;
  const yearBox = compact ? svg.querySelector(".hierarchy-year-marker text")?.getBBox() : null;
  // 设置控件已移到左栏，右边界改为视图标签
  const rowMaxX = compact ? headerLayout().undoX - 16 : INTRA_YEAR_CHANGE_MAX_X;
  // 编制画板没有年份标题，紧接品牌标题（“宋朝”）右侧。
  const brandRight = () => {
    const brand = [...svg.querySelectorAll("text")].find((text) => normalizeText(text) === "宋朝");
    const box = brand?.getBoundingClientRect();
    const inverse = svg.getScreenCTM()?.inverse();
    return box && inverse ? new DOMPoint(box.right, box.top).matrixTransform(inverse).x + 40 : 420;
  };
  const offset = compact
    ? (yearBox && yearBox.width ? yearBox.x + yearBox.width + 18 : brandRight())
    : Math.max(INTRA_YEAR_ROW_MIN_X, Math.min(INTRA_YEAR_CHANGE_MAX_X - totalWidth, 960 - totalWidth / 2));
  layer.setAttribute("transform", `translate(${offset} ${compact ? headerLayout().centerY - INTRA_YEAR_STAGE_Y : 0})`);
  if (note) {
    const limit = rowMaxX - offset;
    let shown = note.textContent;
    while (shown.length > 6 && textRight(note, 0) > limit) {
      shown = shown.slice(0, -1);
      note.textContent = `${shown}…`;
    }
    // 细长标题栏放不下说明时整条省去，不能压住右侧的设置控件。
    if (compact && textRight(note, 0) > limit) {
      note.remove();
      return;
    }
    note.setAttribute("class", `${note.getAttribute("class")} intra-year-change`);
    note.setAttribute("pointer-events", "auto");
    note.setAttribute("role", "button");
    note.setAttribute("tabindex", "0");
    note.setAttribute("aria-label", "查看本步完整变化");
    note.style.cursor = "pointer";
    const openDetails = (event) => {
      event.preventDefault();
      event.stopPropagation();
      stepDetailsOpen.value = true;
    };
    d3.select(note).on("click", openDetails).on("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") openDetails(event);
    });
    const title = svgElement("title");
    title.textContent = full;
    note.appendChild(title);
  }
}

// 细长标题栏下，时间轴上方那一行（取消选择、◀ ▶ ＋ −）挪到时间轴底线（y=1024）之下，
// 省出的高度给层级树与编制区（下界 850 → TREE_AREA_BOTTOM_COMPACT）。
const TIMELINE_CONTROL_DROP = 144;
const timelineControlDrop = () => (headerLayout().compact ? TIMELINE_CONTROL_DROP : 0);
const TREE_AREA_BOTTOM_COMPACT = 895;
// 原稿里 ◀ ▶ ＋ − 四个图标（x>1730，y 885–908）随之下移
function dropTimelineControlIcons(svg) {
  const dy = timelineControlDrop();
  const dx = TIMELINE_FRAME_RIGHT - 1813.32;
  const inverse = svg.getCTM()?.inverse();
  if (!inverse) return;
  for (const element of svg.querySelectorAll("path, rect, line, polygon, polyline")) {
    if (element.closest("defs, .hierarchy-step-controls, .timeline-cancel-selection")) continue;
    let box;
    try {
      const bounds = element.getBBox();
      const matrix = inverse.multiply(element.getCTM());
      const a = new DOMPoint(bounds.x, bounds.y).matrixTransform(matrix);
      const b = new DOMPoint(bounds.x + bounds.width, bounds.y + bounds.height).matrixTransform(matrix);
      box = { left: a.x, top: a.y, bottom: b.y };
    } catch {
      continue;
    }
    if (box.left > 1730 && box.top > 885 && box.bottom < 908) {
      element.setAttribute("transform", `translate(${dx} ${dy}) ${element.getAttribute("transform") || ""}`.trim());
    }
  }
}

const HIERARCHY_STEP_CONTROLS = [
  { key: "pan-left", x: 1737, width: 17, label: "画布向左移动", run: () => panHierarchyHorizontally(-1) },
  { key: "pan-right", x: 1761, width: 17, label: "画布向右移动", run: () => panHierarchyHorizontally(1) },
  { key: "year-plus", x: 1781.87, width: 13.99, label: "向后：年内下一段，没有则下一年", run: () => stepHierarchyYear(1) },
  { key: "year-minus", x: 1799.32, width: 13.99, label: "向前：年内上一段，没有则上一年", run: () => stepHierarchyYear(-1) },
];
function ensureHierarchyStepControls(svg) {
  let layer = svg.querySelector(".hierarchy-step-controls");
  if (!layer) {
    layer = svgElement("g", { class: "hierarchy-step-controls" });
    for (const control of HIERARCHY_STEP_CONTROLS) {
      const hit = svgElement("rect", {
        class: "hierarchy-step-control",
        x: control.x - 1.5,
        y: 887.5 + timelineControlDrop(),
        width: control.width + 3,
        height: 18.5,
        rx: 2.5,
        role: "button",
        tabindex: 0,
        "aria-label": control.label,
        "data-control": control.key,
      });
      const title = svgElement("title");
      title.textContent = control.label;
      hit.appendChild(title);
      const activate = (event) => {
        event.preventDefault();
        event.stopPropagation();
        control.run();
      };
      d3.select(hit)
        // 连续快速点击时，浏览器在 mousedown 阶段把第二、三下识别为双击/三击，
        // 会选中整页 SVG 文字；在此拦截，双击也不再冒泡到画布。
        .on("mousedown.hierarchy-step", (event) => event.preventDefault())
        .on("dblclick.hierarchy-step", (event) => {
          event.preventDefault();
          event.stopPropagation();
        })
        .on("click.hierarchy-step", activate)
        .on("keydown.hierarchy-step", (event) => {
          if (event.key === "Enter" || event.key === " ") activate(event);
        });
      layer.appendChild(hit);
    }
  }
  layer.setAttribute("transform", `translate(${TIMELINE_FRAME_RIGHT - 1813.32} 0)`);
  layer.style.display = viewMode.value === "hierarchy" ? "" : "none";
  // 放到最上层，避免被时间线刷选层或动态图层遮住。
  svg.appendChild(layer);
}

function restoreHierarchyFocus() {
  openHierarchyFromEvolution({ reason: "top-entry" });
}

function ensureTimetreeViewControl(svg) {
  let control = svg.querySelector(".timetree-view-control");
  if (!control) {
    control = svgElement("g", { class: "timetree-view-control" });
    // 演变视图按钮在 1248.5，空间展开控件在 1392（层级视图内显示）；
    // 时间线树放在演变视图左侧，避开两者。
    const surface = svgElement("rect", {
      x: 1110.5,
      y: 80,
      width: 125.8,
      height: 26,
      rx: 2.7,
      fill: "#a5a68d",
      "fill-opacity": 0,
      stroke: "#563905",
      "stroke-width": 0.78,
      "stroke-opacity": 0.42,
    });
    const template = findTextAt(svg, 1570.42, 98.84, 2);
    const label = template?.cloneNode(true) || svgElement("text", { class: "cls-49" });
    label.setAttribute("transform", "translate(1173.4 98.84)");
    label.setAttribute("text-anchor", "middle");
    setText(label, "时间线树");
    control.append(surface, label);
    svg.appendChild(control);
  }
  const active = viewMode.value === "timetree";
  if (viewModeLocked.value) {
    control.style.display = "none";
    return;
  }
  control.style.display = "";
  const surface = control.querySelector("rect");
  const label = control.querySelector("text");
  surface?.setAttribute("fill-opacity", active ? "0.30" : "0");
  surface?.setAttribute("stroke-opacity", active ? "0.8" : "0.42");
  if (label) label.style.fontWeight = active ? "700" : "400";
  const activate = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (active) return;
    selectedEvolutionItem.value = null;
    viewMode.value = "timetree";
  };
  control.setAttribute("role", "button");
  control.setAttribute("tabindex", active ? "-1" : "0");
  control.setAttribute("aria-label", active ? "当前为时间线树视图" : "打开时间线树视图");
  control.style.cursor = active ? "default" : "pointer";
  d3.select(control)
    .on("click.timetree-view", active ? null : activate)
    .on("keydown.timetree-view", active ? null : (event) => {
      if (event.key === "Enter" || event.key === " ") activate(event);
    });
}

function ensureEvolutionViewControl(svg) {
  // 三个视图始终等距排列；层级设置独立放在上一行，不再挤占视图位置。
  const layout = {
    surfaceX: headerLayout().evolutionViewX,
    labelX: headerLayout().evolutionViewLabelX,
  };
  let control = svg.querySelector(".evolution-view-control");
  if (!control) {
    control = svgElement("g", { class: "evolution-view-control" });
    const surface = svgElement("rect", {
      x: layout.surfaceX,
      y: headerLayout().viewRowY,
      width: headerLayout().viewWidth,
      height: headerLayout().viewHeight,
      rx: 2.7,
      fill: "#a5a68d",
      "fill-opacity": 0,
      stroke: "#563905",
      "stroke-width": 0.78,
      "stroke-opacity": 0.42,
    });
    const template = findTextAt(svg, 1570.42, 98.84, 2);
    const label = template?.cloneNode(true) || svgElement("text", { class: "cls-49" });
    label.setAttribute("transform", `translate(${layout.labelX} ${headerLayout().viewLabelY})`);
    label.setAttribute("text-anchor", "middle");
    if (headerLayout().viewFontSize) label.style.fontSize = `${headerLayout().viewFontSize}px`;
    setText(label, "演变视图");
    control.append(surface, label);
    svg.appendChild(control);
  }
  const active = viewMode.value === "evolution" || sansiActive.value;
  if (viewModeLocked.value) {
    control.style.display = "none";
    return;
  }
  control.style.display = "";
  const surface = control.querySelector("rect");
  const label = control.querySelector("text");
  surface?.setAttribute("x", String(layout.surfaceX));
  label?.setAttribute("transform", `translate(${layout.labelX} ${headerLayout().viewLabelY})`);
  surface?.setAttribute("fill-opacity", active ? "0.30" : "0");
  surface?.setAttribute("stroke-opacity", active ? "0.8" : "0.42");
  if (label) label.style.fontWeight = active ? "700" : "400";
  if (headerLayout().compact) {
    // 细长标题栏：与其余视图标签同一格式，无外框，未选中为浅墨字
    surface?.setAttribute("height", String(headerLayout().viewHeight));
    surface?.setAttribute("y", String(headerLayout().viewRowY));
    surface?.setAttribute("stroke-opacity", "0");
    if (label) label.style.fill = "#918069";
    // 三司图（顶栏“演变视图”）为当前视图：与其余当前标签同样深底浅字
    if (sansiActive.value) {
      surface?.setAttribute("fill", "#563905");
      surface?.setAttribute("fill-opacity", "0.86");
      if (label) label.style.fill = "#fbf8f1";
    } else surface?.setAttribute("fill", "#a5a68d");
  }
  makeEvolutionControlInteractive(control, active);
}

function ensureComparisonViewControl(svg) {
  let control = svg.querySelector(".comparison-view-control");
  if (!control) {
    control = svgElement("g", { class: "comparison-view-control" });
    // 与时间线树、演变视图放在同一行；保留较宽按钮容纳完整名称，
    // 右侧与时间线树保持和同组控件一致的 12.2px 间距。
    const surface = svgElement("rect", {
      x: 960.5,
      y: 80,
      width: 137.8,
      height: 26,
      rx: 2.7,
      fill: "#a5a68d",
      "fill-opacity": 0,
      stroke: "#563905",
      "stroke-width": 0.78,
      "stroke-opacity": 0.42,
    });
    const template = findTextAt(svg, 1570.42, 98.84, 2);
    const label = template?.cloneNode(true) || svgElement("text", { class: "cls-49" });
    label.setAttribute("transform", "translate(1029.4 98.84)");
    label.setAttribute("text-anchor", "middle");
    setText(label, "层级·演变对照");
    control.append(surface, label);
    svg.appendChild(control);
  }
  const active = viewMode.value === "comparison";
  const surface = control.querySelector("rect");
  const label = control.querySelector("text");
  surface?.setAttribute("fill-opacity", active ? "0.30" : "0");
  surface?.setAttribute("stroke-opacity", active ? "0.8" : "0.42");
  if (label) label.style.fontWeight = active ? "700" : "400";
  control.setAttribute("role", "button");
  control.setAttribute("tabindex", active ? "-1" : "0");
  control.setAttribute("aria-label", active ? "当前为层级与演变对照视图" : "打开层级与演变对照视图");
  control.style.cursor = active ? "default" : "pointer";
  const activate = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!active && !viewModeLocked.value) emit("open-comparison");
  };
  d3.select(control)
    .on("click.comparison-view", active || viewModeLocked.value ? null : activate)
    .on("keydown.comparison-view", active || viewModeLocked.value ? null : (event) => {
      if (event.key === "Enter" || event.key === " ") activate(event);
    });
}

function makeEvolutionControlInteractive(control, active) {
  const activate = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!active) enterSansiView();
  };
  control.setAttribute("role", "button");
  control.setAttribute("tabindex", active ? "-1" : "0");
  control.setAttribute("aria-label", active ? "当前为演变视图" : "查看选中机构的沿革");
  control.style.cursor = active ? "default" : "pointer";
  d3.select(control)
    .on("click.evolution-view", active ? null : activate)
    .on("keydown.evolution-view", active ? null : (event) => {
      if (event.key === "Enter" || event.key === " ") activate(event);
    });
}

// 细长标题栏：移除徽标，文字标题与左栏边线对齐，栏底线移到 ruleY。
function compactHeaderChrome(svg) {
  const layout = headerLayout();
  if (!layout.compact || svg.dataset.compactHeader) return;
  svg.dataset.compactHeader = "1";
  // 原稿朝代名比项目标题高 3.35；缩放之前统一文字基线，层级与编制共用。
  const headerTexts = [...svg.querySelectorAll("text")];
  const projectTitle = headerTexts.find((element) => normalizeText(element) === "中国古代职官体系");
  const dynasty = headerTexts.find((element) => normalizeText(element) === "宋朝");
  const titlePoint = projectTitle ? position(projectTitle) : null;
  const dynastyPoint = dynasty ? position(dynasty) : null;
  if (titlePoint && dynastyPoint) {
    dynasty.setAttribute("transform", `translate(${dynastyPoint.x} ${titlePoint.y})`);
  }
  const toDesign = svg.getScreenCTM()?.inverse();
  if (!toDesign) return;
  // 0.72：标题字约 31px，仍是全页最大的文字，高约 39px 落在栏内。
  const brandTransform = `translate(${LEFT_FRAME_LEFT} ${layout.centerY}) scale(0.72) translate(${- (titlePoint?.x ?? 184.7)} -78)`;
  const updates = [];
  for (const element of svg.querySelectorAll("text, line, rect, polygon, polyline, path, circle, image")) {
    if (element.closest("defs")) continue;
    if (element.tagName.toLowerCase() === "line"
      && Math.abs(Number(element.getAttribute("y1")) - 122.52) < 0.1
      && Math.abs(Number(element.getAttribute("y2")) - 122.52) < 0.1) {
      updates.push(() => {
        element.setAttribute("y1", layout.ruleY);
        element.setAttribute("y2", layout.ruleY);
      });
      continue;
    }
    const rect = element.getBoundingClientRect();
    if (!rect.width && !rect.height) continue;
    const a = new DOMPoint(rect.left, rect.top).matrixTransform(toDesign);
    const b = new DOMPoint(rect.right, rect.bottom).matrixTransform(toDesign);
    if (a.x < 70 || b.x > 700 || a.y < 40 || b.y > 112) continue;
    // 原稿徽标由标题左侧四条 path 组成；不改动原始设计素材。
    if (element.tagName.toLowerCase() === "path" && b.x < (titlePoint?.x ?? 184.7)) {
      updates.push(() => element.remove());
      continue;
    }
    const transform = `${brandTransform} ${element.getAttribute("transform") || ""}`.trim();
    updates.push(() => element.setAttribute("transform", transform));
  }
  // 完成整图测量后再写入，避免每改一个图元就强制重新布局。
  updates.forEach((update) => update());
}

// 细长标题栏的视图标签：三个等宽相接的分段标签，当前视图深底浅字（参照 Calli-VA）。
function styleCompactViewTabs(svg) {
  const layout = headerLayout();
  if (!layout.compact) return;
  const tabs = [
    { mode: "hierarchy", x: layout.hierarchyViewX, designX: 1543.53 },
    { mode: "composition", x: layout.compositionViewX, designX: 1688.53 },
  ];
  for (const rect of svg.querySelectorAll("rect")) {
    const tab = rect.dataset.viewTab
      ? tabs.find((item) => item.mode === rect.dataset.viewTab)
      : tabs.find((item) => Math.abs(Number(rect.getAttribute("x")) - item.designX) < 0.1
        && Math.abs(Number(rect.getAttribute("y")) - 79.99) < 0.1);
    if (!tab) continue;
    rect.dataset.viewTab = tab.mode;
    const active = tab.mode === viewMode.value && !sansiActive.value;
    rect.setAttribute("x", tab.x);
    rect.setAttribute("y", layout.viewRowY);
    rect.setAttribute("width", layout.viewWidth);
    rect.setAttribute("height", layout.viewHeight);
    rect.setAttribute("rx", 0);
    rect.setAttribute("ry", 0);
    rect.style.fill = active ? "#563905" : "transparent";
    rect.style.fillOpacity = active ? "0.86" : "0";
    rect.style.stroke = "none";
  }
  // 标签之间的短竖分隔线（不画外框）
  svg.querySelector(".compact-view-tab-dividers")?.remove();
  const dividers = svgElement("g", { class: "compact-view-tab-dividers", "pointer-events": "none" });
  for (const x of [layout.hierarchyViewX, layout.compositionViewX]) {
    dividers.appendChild(svgElement("line", { x1: x, x2: x, y1: 27, y2: 45, stroke: "#563905", "stroke-opacity": 0.3, "stroke-width": 0.8 }));
  }
  svg.appendChild(dividers);
  svg.querySelector(".evolution-view-control rect")?.setAttribute("rx", 0);
}

// 细长标题栏视图标签的悬停：可切换的标签悬停时铺浅底、字转深墨。
// 每个标签上盖一块透明感应区，点击转给标签文字（层级/编制）或演变视图控件原有的点击处理。
function bindCompactViewTabHover(svg) {
  svg.querySelector(".compact-view-tab-hover")?.remove();
  svg.querySelectorAll(".compact-view-tab-shade").forEach((shade) => shade.remove());
  const layout = headerLayout();
  if (!layout.compact) return;
  const layer = svgElement("g", { class: "compact-view-tab-hover" });
  const labelFor = (mode) => (mode === "evolution"
    ? svg.querySelector(".evolution-view-control text")
    : [...svg.querySelectorAll("text")].find((text) => {
      if (text.closest(".evolution-view-control, .dynamic-tree-layer")) return false;
      const value = normalizeText(text);
      return mode === "hierarchy" ? value === "层级视图" || value.startsWith("返回层级") : value === "编制视图";
    }));
  const tabs = [
    { mode: "evolution", x: layout.evolutionViewX },
    { mode: "hierarchy", x: layout.hierarchyViewX },
    { mode: "composition", x: layout.compositionViewX },
  ];
  for (const tab of tabs) {
    const label = labelFor(tab.mode);
    const current = sansiActive.value ? tab.mode === "evolution" : tab.mode === viewMode.value;
    const clickable = !current && label
      && (tab.mode === "evolution" ? !viewModeLocked.value : label.style.cursor === "pointer");
    if (!clickable) continue;
    const shade = svgElement("rect", { class: "compact-view-tab-shade", x: tab.x, y: layout.viewRowY, width: layout.viewWidth, height: layout.viewHeight,
      fill: "#563905", "fill-opacity": 0, "pointer-events": "none" });
    const sensor = svgElement("rect", { x: tab.x, y: layout.viewRowY, width: layout.viewWidth, height: layout.viewHeight,
      fill: "transparent", cursor: "pointer" });
    const restingFill = label.style.fill;
    sensor.addEventListener("mouseenter", () => {
      shade.setAttribute("fill-opacity", "0.1");
      label.style.fill = "#563905";
    });
    sensor.addEventListener("mouseleave", () => {
      shade.setAttribute("fill-opacity", "0");
      label.style.fill = restingFill;
    });
    sensor.addEventListener("click", (event) => {
      event.stopPropagation();
      const target = tab.mode === "evolution" ? svg.querySelector(".evolution-view-control") : label;
      target?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    // 浅底压在标签文字之下，感应区在最上
    label.parentNode?.insertBefore(shade, label);
    layer.appendChild(sensor);
  }
  svg.appendChild(layer);
}

// 编制视图的对象：当前选中的机构；选中的是官职则取其当前所属机构；都没有则不可进入
function compositionEntryEntity() {
  const entity = entityMap.get(selectedId.value);
  if (!entity) return null;
  if (entity.type === "机构") return entity;
  const affiliation = staffEdgesForView().find((edge) => edge.official === entity.id);
  return affiliation ? entityMap.get(affiliation.org) || null : null;
}

function enterCompositionView(entity) {
  if (!entity || viewModeLocked.value) return;
  detailPanelScrollOffset = 0;
  inlineDetailField.value = "duty";
  inlineCompositionScrollOffset = 0;
  expandedDetailId.value = null;
  inlineDetailOfficialId.value = null;
  selectedId.value = entity.id;
  compositionFocusId.value = entity.id;
  viewMode.value = "composition";
}

function bindTemplateControls(svg) {
  svg.querySelectorAll(".view-mode-hit-area").forEach((element) => element.remove());
  ensureEvolutionViewControl(svg);
  ensureGlobalUndoControl(svg);
  bindVirtualNodeVisibilityControl(svg);
  svg.querySelector(".timetree-view-control")?.remove();
  svg.querySelector(".comparison-view-control")?.remove();
  styleCompactViewTabs(svg);
  const categoryItems = templateCategoryItems(svg);
  const selectionTemplate = categoryItems
    .map(({ group }) => [...group.children].find(
      (child) => child.tagName.toLowerCase() === "g"
        && (
          child.classList.contains("cls-81")
          || child.classList.contains("cls-59")
          || child.classList.contains("shared-category-selection")
        )
    ))
    .find(Boolean)?.cloneNode(true);

  for (const { group } of categoryItems) {
    [...group.children]
      .filter((child) => child.tagName.toLowerCase() === "g"
        && (
          child.classList.contains("cls-81")
          || child.classList.contains("cls-59")
          || child.classList.contains("shared-category-selection")
        ))
      .forEach((child) => child.remove());
  }

  const selectedItem = categoryItems.find(
    ({ category }) => category === templateSelectionCategory()
  );
  const selectedOutline = selectedItem
    ? [...selectedItem.group.children].find((child) => child.tagName.toLowerCase() === "polygon")
    : null;
  if (selectionTemplate && selectedItem && selectedOutline) {
    const selectionPolygon = selectionTemplate.querySelector("polygon");
    selectionPolygon?.setAttribute("points", selectedOutline.getAttribute("points") || "");
    selectedItem.group.insertBefore(selectionTemplate, selectedItem.group.firstChild);
  }

  d3.select(svg)
    .selectAll("text")
    .each(function () {
      if (this.closest(".dynamic-tree-layer, .dynamic-evolution-layer, .evolution-view-control")) return;
      const text = normalizeText(this);
      if (text === "层级视图" || text === "编制视图") {
        const targetMode = text === "层级视图" ? "hierarchy" : "composition";
        const viewLabelCenter = targetMode === "hierarchy"
          ? headerLayout().hierarchyViewLabelX
          : headerLayout().compositionViewLabelX;
        this.setAttribute("text-anchor", "middle");
        this.setAttribute("transform", `translate(${viewLabelCenter} ${headerLayout().viewLabelY})`);
        if (headerLayout().compact) {
          // 原稿的未选中标签容器带 .6 透明度；颜色已由视图状态统一控制，不能再次淡化。
          const tabGroup = this.parentElement;
          if (tabGroup?.tagName.toLowerCase() === "g"
            && [...tabGroup.querySelectorAll("text")].every(label => ["层级视图", "编制视图"].includes(normalizeText(label)))) {
            tabGroup.style.opacity = "1";
          }
          this.style.fontSize = `${headerLayout().viewFontSize}px`;
          this.style.fill = targetMode === viewMode.value && !sansiActive.value ? "#fbf8f1" : "#918069";
        }
        const returningFromEvolution = targetMode === "hierarchy"
          && viewMode.value === "evolution";
        const returnYear = evolutionSelectedYear();
        const returnLabel = returningFromEvolution ? `返回层级（${returnYear}年）` : "层级视图";
        // 顶栏“编制视图”：在层级视图里以当前选中的机构（选中官职则取其所属机构）进入编制视图；
        // “层级视图”：从编制或演变视图返回。
        // 选中对象会在不重绑顶栏的情况下变化，故点击时再取编制对象
        const compositionTarget = targetMode === "composition" ? compositionEntryEntity() : null;
        const canActivate = !viewModeLocked.value && (targetMode === "hierarchy"
          ? viewMode.value === "composition" || viewMode.value === "evolution" || sansiActive.value
          : viewMode.value === "hierarchy");
        const activateView = (event) => {
          event.stopPropagation();
          if (!canActivate) return;
          if (targetMode === "hierarchy" && sansiActive.value) { leaveSansiView(); return; }
          if (targetMode === "composition") {
            enterCompositionView(compositionEntryEntity());
            return;
          }
          if (viewMode.value === "evolution") {
            openHierarchyFromEvolution({ reason: "top-entry" });
          } else if (compositionFocusId.value != null) {
            const focus = entityMap.get(compositionFocusId.value);
            if (focus) {
              selectedId.value = focus.id;
              focusHierarchyContext(focus, true, { expandSelf: true });
            }
          }
          if (!viewModeLocked.value) viewMode.value = "hierarchy";
        };
        if (targetMode === "hierarchy") setText(this, returnLabel);
        this.style.cursor = canActivate ? "pointer" : "default";
        this.style.fontWeight = targetMode === viewMode.value && !sansiActive.value ? "700" : "400";
        this.setAttribute(
          "aria-label",
          targetMode === "composition"
            ? (compositionTarget ? `进入${compositionTarget.title}的编制视图` : "编制视图：进入当前选中机构的编制")
            : returningFromEvolution
              ? `返回层级（${returnYear}年）`
              : "层级视图",
        );
        d3.select(this).on("click.view-mode", canActivate ? activateView : null);
        const bounds = elementBounds(this);
        if (canActivate && bounds && this.parentNode) {
          const hitArea = document.createElementNS("http://www.w3.org/2000/svg", "rect");
          hitArea.classList.add("view-mode-hit-area");
          hitArea.setAttribute("x", String(bounds.x - 12));
          hitArea.setAttribute("y", String(bounds.y - 8));
          hitArea.setAttribute("width", String(bounds.width + 24));
          hitArea.setAttribute("height", String(bounds.height + 16));
          hitArea.setAttribute("fill", "transparent");
          hitArea.setAttribute("pointer-events", "all");
          hitArea.style.cursor = "pointer";
          const transform = this.getAttribute("transform");
          if (transform) hitArea.setAttribute("transform", transform);
          this.parentNode.insertBefore(hitArea, this);
          d3.select(hitArea).on("click.view-mode", activateView);
        }
      }

      if (CATEGORY_NAMES.includes(text)
        && !this.closest(".detail-panel-group, .left-panel-summary, .dynamic-tree-viewport")) {
        const category = text;
        const group = this.parentElement;
        const categoryInteractive = viewMode.value === "hierarchy" && !sansiActive.value;
        if (!categoryInteractive) {
          this.style.cursor = "default";
          d3.select(this).on("click.category", null);
          if (group?.tagName.toLowerCase() === "g") {
            group.style.cursor = "default";
            group.style.pointerEvents = "none";
            d3.select(group).on("click.category", null);
          }
          return;
        }
        const activate = (event) => {
          event.stopPropagation();
          detailPanelScrollOffset = 0;
          collapsedHierarchyIds.clear();
          expandedHierarchyPath = [];
          lastExpandedHierarchyId = null;
          hierarchyPanX = 0;
          hierarchyPanY = 0;
          selectedCategory.value = category;
          selectedId.value = null;
          expandedDetailId.value = null;
          inlineDetailOfficialId.value = null;
          const focus = categoryFocus(category);
          lastExpandedInstitutionGroupId = focus
            ? institutionGroupId(category, entityInstitutionGroup(focus, category))
            : null;
          expandedInstitutionGroupIds = lastExpandedInstitutionGroupId
            ? [lastExpandedInstitutionGroupId]
            : [];
          refreshTemplate({ rebindControls: true });
        };
        this.style.cursor = "pointer";
        d3.select(this).on("click.category", activate);
        if (group?.tagName.toLowerCase() === "g") {
          group.style.cursor = "pointer";
          group.style.pointerEvents = "bounding-box";
          d3.select(group).on("click.category", activate);
        }
      }
    });

  bindSpaceAwareExpansionControl(svg);
  bindHierarchyAnimationControl(svg);

}

function matrixTransformValue(matrix) {
  return `matrix(${matrix.a} ${matrix.b} ${matrix.c} ${matrix.d} ${matrix.e} ${matrix.f})`;
}

function transformedCenter(node, matrix) {
  const shape = node.querySelector("polygon, rect:not(.dynamic-tree-node-hit-area)");
  const bounds = elementBounds(shape || node);
  if (!bounds) return { x: matrix.e, y: matrix.f };
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  return {
    x: matrix.a * x + matrix.c * y + matrix.e,
    y: matrix.b * x + matrix.d * y + matrix.f,
  };
}

function captureHierarchyFrame(svg, { cloneNodes = false } = {}) {
  const nodes = new Map();
  const rootMatrix = svg.getCTM?.();
  svg.querySelectorAll(".dynamic-tree-node[data-entity-id]").forEach((node) => {
    const entityId = Number(node.dataset.entityId);
    const matrix = relativeAffineMatrix(rootMatrix, node.getCTM?.());
    if (!Number.isFinite(entityId) || !matrix) return;
    nodes.set(entityId, {
      entityId,
      node,
      matrix,
      center: transformedCenter(node, matrix),
      cloneSource: cloneNodes ? node : null,
    });
  });
  const links = cloneNodes
    ? [...svg.querySelectorAll(".dynamic-tree-link[data-source-entity-id]")].map((link) => {
      const matrix = relativeAffineMatrix(rootMatrix, link.getCTM?.());
      return matrix ? {
        cloneSource: link,
        matrix,
        sourceId: Number(link.dataset.sourceEntityId),
        targetId: Number(link.dataset.targetEntityId),
      } : null;
    }).filter(Boolean)
    : [];
  return { nodes, links };
}

function cloneHierarchyTransitionNode(item) {
  const clone = item?.cloneSource?.cloneNode(true);
  if (!clone) return null;
  clone.querySelectorAll(
    ".node-change-indicator, .composition-detail-button, .dynamic-tree-node-hit-area, title",
  ).forEach((element) => element.remove());
  clone.removeAttribute("role");
  clone.removeAttribute("tabindex");
  clone.removeAttribute("aria-label");
  clone.style.pointerEvents = "none";
  clone.style.visibility = "visible";
  return clone;
}

function cloneHierarchyTransitionLink(item) {
  const clone = item?.cloneSource?.cloneNode(false);
  if (!clone) return null;
  clone.classList.add("hierarchy-transition-old-link");
  clone.setAttribute("transform", matrixTransformValue(item.matrix));
  clone.style.pointerEvents = "none";
  return clone;
}

function hierarchyMatrixChanged(previous, next, threshold = 0.35) {
  return ["a", "b", "c", "d", "e", "f"]
    .some((key) => Math.abs(previous[key] - next[key]) > threshold);
}

function transitionLinePoints(parent, child) {
  const middleY = (parent.y + child.y) / 2;
  return `${parent.x},${parent.y} ${parent.x},${middleY} ${child.x},${middleY} ${child.x},${child.y}`;
}

function cancelHierarchyTransition(svg) {
  activeTransitionAnimation += 1;
  if (activeTransitionCleanupFrame != null) {
    window.cancelAnimationFrame(activeTransitionCleanupFrame);
    activeTransitionCleanupFrame = null;
  }
  d3.select(svg)
    .selectAll(".dynamic-tree-node, .dynamic-tree-link")
    .interrupt("hierarchy-time");
  const previousOverlay = svg.querySelector(".hierarchy-transition-layer");
  if (previousOverlay) {
    d3.select(previousOverlay).selectAll("*").interrupt("hierarchy-time");
    previousOverlay.remove();
  }
}

function playHierarchyTransition(svg, oldFrame, changes) {
  cancelHierarchyTransition(svg);
  const revision = ++activeTransitionAnimation;
  const newFrame = captureHierarchyFrame(svg);
  // 使用捕获几何时的同一个 DOM；编制卡与隐藏基础节点可能共享实体编号。
  if (!oldFrame?.nodes?.size || reduceMotionQuery?.matches) {
    return;
  }

  // 三阶段过渡：退出 → 直接平移 → 新内容出现。
  // hierarchyPanTransitionOverride 保证平移不会叠加一次额外的整体上移。
  const exitDuration = 1400;
  const moveDelay = exitDuration + 260;
  const moveDuration = 1600;
  const moveEnd = moveDelay + moveDuration;
  const enterDelay = moveDelay + moveDuration + 260;
  const enterDuration = 1400;
  const easing = d3.easeCubicOut;
  const transitionPromises = [];
  const trackTransition = (transition) => {
    transitionPromises.push(transition.end());
    return transition;
  };
  const overlay = svgElement("g", {
    class: "hierarchy-transition-layer",
    "pointer-events": "none",
  });
  svg.appendChild(overlay);

  const commonIds = [...oldFrame.nodes.keys()].filter((id) => newFrame.nodes.has(id));
  const movedCommonIds = commonIds.filter((entityId) => hierarchyMatrixChanged(
    oldFrame.nodes.get(entityId).matrix,
    newFrame.nodes.get(entityId).matrix,
  ));
  const removedIds = [...oldFrame.nodes.keys()].filter((id) => !newFrame.nodes.has(id));
  const createdIds = [...newFrame.nodes.keys()].filter((id) => !oldFrame.nodes.has(id));
  const removedIdSet = new Set(removedIds);
  const createdIdSet = new Set(createdIds);
  const phaseTwoIdSet = new Set(movedCommonIds);
  for (const change of changes || []) {
    if (change.type !== "reparent") continue;
    const entityId = change.targetIds[0] ?? change.sourceIds[0];
    if (entityId != null) phaseTwoIdSet.add(entityId);
  }
  const linkTouches = (link, ids) => ids.has(link.sourceId) || ids.has(link.targetId);
  const newLinks = [...svg.querySelectorAll(".dynamic-tree-link[data-source-entity-id]")]
    .map((link) => ({
      node: link,
      sourceId: Number(link.dataset.sourceEntityId),
      targetId: Number(link.dataset.targetEntityId),
    }))
    .filter((link) => linkTouches(link, createdIdSet) || linkTouches(link, phaseTwoIdSet));
  for (const link of newLinks) link.node.style.opacity = "0";
  for (const entityId of [...movedCommonIds, ...createdIds]) {
    const node = newFrame.nodes.get(entityId)?.node;
    if (node) node.style.opacity = "0";
  }

  for (const oldLink of oldFrame.links || []) {
    const exits = linkTouches(oldLink, removedIdSet);
    const moves = linkTouches(oldLink, phaseTwoIdSet);
    if (!exits && !moves) continue;
    const clone = cloneHierarchyTransitionLink(oldLink);
    if (!clone) continue;
    overlay.appendChild(clone);
    const transition = d3.select(clone).transition("hierarchy-time");
    trackTransition(transition
      .duration(exitDuration)
      .ease(easing)
      .style("opacity", 0));
  }

  for (const entityId of movedCommonIds) {
    const oldItem = oldFrame.nodes.get(entityId);
    const newItem = newFrame.nodes.get(entityId);
    const clone = cloneHierarchyTransitionNode(oldItem);
    if (!clone) continue;
    clone.setAttribute("transform", matrixTransformValue(oldItem.matrix));
    clone.style.opacity = "1";
    overlay.appendChild(clone);
    // 直接从旧坐标插值到新坐标；不再先做一个额外的向上位移。
    trackTransition(d3.select(clone)
      .transition("hierarchy-time")
      .delay(moveDelay)
      .duration(moveDuration)
      .ease(easing)
      .attr("transform", matrixTransformValue(newItem.matrix))
      .on("end.handoff", function () {
        this.style.opacity = "0";
      }));
  }

  // 平移副本到位后与正式节点做同帧交接；第三阶段只负责真正的新设节点。
  for (const entityId of movedCommonIds) {
    const node = newFrame.nodes.get(entityId)?.node;
    if (!node) continue;
    trackTransition(d3.select(node)
      .transition("hierarchy-time")
      .delay(moveEnd)
      .duration(0)
      .style("opacity", 1));
  }

  for (const entityId of removedIds) {
    const oldItem = oldFrame.nodes.get(entityId);
    const clone = cloneHierarchyTransitionNode(oldItem);
    if (!clone) continue;
    clone.setAttribute("transform", matrixTransformValue(oldItem.matrix));
    clone.style.opacity = "1";
    overlay.appendChild(clone);
    trackTransition(d3.select(clone)
      .transition("hierarchy-time")
      .duration(exitDuration)
      .ease(easing)
      .style("opacity", 0));
  }

  for (const entityId of createdIds) {
    const node = newFrame.nodes.get(entityId)?.node;
    if (!node) continue;
    trackTransition(d3.select(node)
      .transition("hierarchy-time")
      .delay(enterDelay)
      .duration(enterDuration)
      .ease(easing)
      .style("opacity", 1));
  }

  for (const link of newLinks) {
    trackTransition(d3.select(link.node)
      .transition("hierarchy-time")
      .delay(enterDelay)
      .duration(enterDuration)
      .ease(easing)
      .style("opacity", 1));
  }

  for (const change of changes || []) {
    if (change.type === "reparent") {
      const entityId = change.targetIds[0] ?? change.sourceIds[0];
      const oldChild = oldFrame.nodes.get(entityId)?.center;
      const newChild = newFrame.nodes.get(entityId)?.center;
      const oldParent = oldFrame.nodes.get(change.previousParentId)?.center;
      const newParent = newFrame.nodes.get(change.nextParentId)?.center;
      if (!oldChild || !newChild || !oldParent || !newParent) continue;
      const line = svgElement("polyline", {
        class: "hierarchy-transition-link",
        points: transitionLinePoints(oldParent, oldChild),
      });
      overlay.insertBefore(line, overlay.firstChild);
      trackTransition(d3.select(line)
        .transition("hierarchy-time")
        .delay(moveDelay)
        .duration(moveDuration)
        .ease(easing)
        .attr("points", transitionLinePoints(newParent, newChild))
        .on("end.handoff", function () {
          this.style.opacity = "0";
        }));
    }
    if (["evolve", "unclassified"].includes(change.type)
      && change.sourceIds.length === 1
      && change.targetIds.length === 1) {
      const source = oldFrame.nodes.get(change.sourceIds[0])?.center;
      const target = newFrame.nodes.get(change.targetIds[0])?.center;
      if (!source || !target) continue;
      const line = svgElement("line", {
        class: "hierarchy-transition-evolution-link",
        x1: source.x,
        y1: source.y,
        x2: source.x,
        y2: source.y,
      });
      overlay.insertBefore(line, overlay.firstChild);
      trackTransition(d3.select(line)
        .transition("hierarchy-time")
        .delay(moveDelay)
        .duration(moveDuration)
        .ease(easing)
        .attr("x2", target.x)
        .attr("y2", target.y)
        .on("end.handoff", function () {
          this.style.opacity = "0";
        }));
    }
  }

  Promise.allSettled(transitionPromises).then(() => {
    if (revision !== activeTransitionAnimation) return;
    activeTransitionCleanupFrame = window.requestAnimationFrame(() => {
      if (revision !== activeTransitionAnimation) return;
      activeTransitionCleanupFrame = null;
      newFrame.nodes.forEach(({ node }) => {
        if (node) node.style.opacity = "1";
      });
      newLinks.forEach((link) => link.node.style.removeProperty("opacity"));
      overlay.remove();
    });
  });
}

function commitTimelineRange(nextRange, { focusedChange = null, beforeRender = null } = {}) {
  const normalized = [
    Math.max(YEAR_MIN, Math.min(YEAR_MAX, Math.round(nextRange[0]))),
    Math.max(YEAR_MIN, Math.min(YEAR_MAX, Math.round(nextRange[1] ?? nextRange[0]))),
  ].sort((a, b) => a - b);
  const oldRange = [...selectedRange.value];
  const oldYear = oldRange[0];
  const nextYear = normalized[0];
  if (intraYearMoment.value != null
    && (normalized[0] !== normalized[1] || Math.floor(intraYearMoment.value) !== nextYear)) {
    intraYearMoment.value = null;
  }
  pendingRange.value = [...normalized];
  timelineSelectionActive.value = true;
  if (isEvolutionCanvasMode() && evolutionEntryContext.value) {
    evolutionEntryContext.value = {
      ...evolutionEntryContext.value,
      currentYear: nextYear,
    };
  }
  hierarchyReturnNotice.value = null;
  if (oldRange[0] === normalized[0] && oldRange[1] === normalized[1]) {
    focusedTransition.value = focusedChange;
    const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
    if (svg) updateDetails(svg);
    return;
  }

  const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
  const animateHierarchy = hierarchyAnimationShouldRun({
    enabled: hierarchyAnimationEnabled.value,
    viewMode: viewMode.value,
    hasSvg: Boolean(svg),
    reduceMotion: Boolean(reduceMotionQuery?.matches),
  });
  const oldFrame = animateHierarchy
    ? captureHierarchyFrame(svg, { cloneNodes: true })
    : null;
  const fromSnapshot = yearSnapshot(oldYear);
  const toSnapshot = yearSnapshot(nextYear);
  const currentEntityId = selectedId.value;
  const changes = buildSnapshotTransition({
    data: props.data,
    index: structuralChangeIndex,
    fromSnapshot,
    toSnapshot,
    fromYear: oldYear,
    toYear: nextYear,
    focusEntityId: currentEntityId,
  });
  const selection = resolveTransitionSelection({
    changes,
    currentEntityId,
    targetSnapshot: toSnapshot,
    fromYear: oldYear,
    toYear: nextYear,
  });

  selectedRange.value = [...normalized];
  focusedTransition.value = focusedChange || selection.change;
  if (selection.entityId != null) selectedId.value = selection.entityId;
  if (selection.reason === "one-to-one-evolution") {
    if (changeTrackEntityId.value != null) changeTrackEntityId.value = selection.entityId;
    const target = entityMap.get(selection.entityId);
    if (target?.type === "机构") focusHierarchyContext(target, true);
  } else if (selection.reason === "context-only" && currentEntityId != null) {
    changeTrackEntityId.value = currentEntityId;
  }
  // 调用方要在同一次重绘里做的调整（如步进揭示），放在重绘与层级动画之前，避免二次重绘打断动画。
  beforeRender?.();
  if (oldFrame && svg) {
    hierarchyPanTransitionOverride = { x: hierarchyPanX, y: hierarchyPanY };
    try {
      refreshTemplate();
    } finally {
      hierarchyPanTransitionOverride = null;
    }
  } else {
    refreshTemplate();
  }
  if (oldFrame && svg) playHierarchyTransition(svg, oldFrame, changes);
}

// 原稿时间轴的静态部分：去掉左侧“重大事件 / 朝代 / 年份”行名与右侧编码信息框，
// 框线改为与层级区域同宽，仍可见的原稿刻度线换算到新坐标。运行数据层不在此处理。
function arrangeTimelineFrame(svg) {
  const runtimeLayers = ".hierarchy-step-controls, .timeline-year-ticks, [data-year-tick], .timeline-major-events, .timeline-data-labels, .timeline-range-control, .detail-panel-group, .left-panel-summary, defs";
  // 原稿文字的位置写在自身 transform 上，getBBox 不含它；统一按屏幕框换回画板坐标。
  const toDesign = svg.getScreenCTM()?.inverse();
  if (!toDesign) return;
  const designBounds = (element) => {
    const rect = element.getBoundingClientRect();
    const a = new DOMPoint(rect.left, rect.top).matrixTransform(toDesign);
    const b = new DOMPoint(rect.right, rect.bottom).matrixTransform(toDesign);
    return { x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y };
  };
  const updates = [];
  for (const element of svg.querySelectorAll("text, line, rect, polygon, polyline, path, circle")) {
    if (element.closest(runtimeLayers)) continue;
    if (getComputedStyle(element).display === "none") continue;
    const bounds = designBounds(element);
    if (!bounds.width && !bounds.height) continue;
    // 上沿 896：右上角 ◀ ▶ 控件（y≈889–903）不属于编码信息框，须保留。
    if (bounds.y < 896 || bounds.y + bounds.height > 1032) continue;
    if (bounds.x + bounds.width <= 190 || bounds.x >= 1590) {
      updates.push(() => { element.style.display = "none"; });
      continue;
    }
    if (element.tagName.toLowerCase() !== "line") continue;
    const x1 = Number(element.getAttribute("x1")), x2 = Number(element.getAttribute("x2"));
    if (Math.abs(x1 - x2) < 0.01) {
      updates.push(() => {
        element.setAttribute("x1", designTimelineX(x1));
        element.setAttribute("x2", designTimelineX(x2));
      });
    } else if (Math.abs(x1 - 191.96) < 0.5) {
      updates.push(() => {
        element.setAttribute("x1", TIMELINE_FRAME_LEFT);
        element.setAttribute("x2", TIMELINE_FRAME_RIGHT);
      });
    }
  }
  updates.forEach((update) => update());
}

function bindTimelineRange(svg) {
  const templates = bindHierarchyHistory(svg, sansiActive.value
    ? {meta: props.data?.meta, yearScale, YEAR_MIN: sansiYearRange.value[0], YEAR_MAX: sansiYearRange.value[1] - 1, TIMELINE_SCALE_END: sansiYearRange.value[1], preserveDesignAxis: true}
    : {meta: props.data?.meta, yearScale, YEAR_MIN, YEAR_MAX, TIMELINE_SCALE_END, preserveDesignAxis: true});
  if (!templates) return;
  const {originalTriangle, originalYear} = templates;
  const timelineLayer = document.createElementNS("http://www.w3.org/2000/svg", "g");
  timelineLayer.classList.add("timeline-range-control");
  svg.appendChild(timelineLayer);

  const brush = d3.brushX()
    .extent([[TIMELINE_X_MIN, 909.73], [TIMELINE_X_MAX, 1042]])
    .handleSize(18);
  const brushLayer = d3.select(timelineLayer)
    .append("g")
    .attr("class", "timeline-range-brush")
    .call(brush);
  brushLayer.select(".overlay")
    .attr("fill", "transparent")
    .attr("cursor", "crosshair");
  brushLayer.select(".selection")
    .attr("fill", "transparent")
    .attr("stroke", "none")
    .attr("cursor", "grab");
  brushLayer.selectAll(".handle")
    .attr("fill", "transparent")
    .attr("stroke", "none")
    .attr("cursor", "ew-resize");

  const rangeLine = document.createElementNS("http://www.w3.org/2000/svg", "line");
  rangeLine.classList.add("timeline-selected-range");
  rangeLine.setAttribute("y1", "1024");
  rangeLine.setAttribute("y2", "1024");
  rangeLine.setAttribute("stroke", "#563905");
  rangeLine.setAttribute("stroke-width", "3");
  rangeLine.setAttribute("pointer-events", "none");
  timelineLayer.appendChild(rangeLine);

  const handleGroups = [0, 1].map((index) => {
    const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
    group.classList.add("timeline-range-handle");
    group.setAttribute("pointer-events", "none");

    const guide = document.createElementNS("http://www.w3.org/2000/svg", "line");
    guide.setAttribute("y1", "909.73");
    guide.setAttribute("y2", "1024");
    guide.setAttribute("stroke", "#351704");
    guide.setAttribute("stroke-width", "0.81");
    guide.setAttribute("stroke-dasharray", "2.1 2.1");
    guide.setAttribute("pointer-events", "none");

    const triangle = originalTriangle.cloneNode(true);
    triangle.style.removeProperty("display");
    triangle.setAttribute("pointer-events", "none");

    const label = originalYear.cloneNode(true);
    label.style.removeProperty("display");
    label.setAttribute("pointer-events", "none");

    const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
    title.textContent = index === 0 ? "所选时段起始年份" : "所选时段结束年份";

    group.append(guide, triangle, label, title);
    timelineLayer.appendChild(group);
    return { group, guide, triangle, label, title, index };
  });

  const cancelControl = document.createElementNS("http://www.w3.org/2000/svg", "g");
  cancelControl.classList.add("timeline-cancel-selection");
  cancelControl.style.cursor = "pointer";
  cancelControl.setAttribute("role", "button");
  cancelControl.setAttribute("aria-label", "取消当前时间选择，恢复显示全宋");
  cancelControl.setAttribute("tabindex", "0");
  const cancelHitArea = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  // 紧凑布局中年份独占上行，取消按钮下移到下一行，避免与左端年份重叠。
  const cancelY = headerLayout().compact ? 1050 : 884;
  cancelHitArea.setAttribute("x", String(TIMELINE_FRAME_LEFT));
  cancelHitArea.setAttribute("y", String(cancelY));
  cancelHitArea.setAttribute("width", "82");
  cancelHitArea.setAttribute("height", "23");
  cancelHitArea.setAttribute("fill", "none");
  cancelHitArea.setAttribute("pointer-events", "all");
  cancelHitArea.setAttribute("stroke", "#563905");
  cancelHitArea.setAttribute("stroke-width", "0.8");
  cancelHitArea.setAttribute("stroke-opacity", "0.72");
  const cancelLabel = document.createElementNS("http://www.w3.org/2000/svg", "text");
  cancelLabel.setAttribute("class", "cls-39");
  cancelLabel.setAttribute("x", String(TIMELINE_FRAME_LEFT + 41));
  cancelLabel.setAttribute("y", String(cancelY + 12));
  cancelLabel.setAttribute("text-anchor", "middle");
  cancelLabel.setAttribute("dominant-baseline", "central");
  cancelLabel.textContent = "× 取消选择";
  const cancelTitle = document.createElementNS("http://www.w3.org/2000/svg", "title");
  cancelTitle.textContent = "取消当前时间选择，恢复显示全宋";
  cancelControl.append(cancelHitArea, cancelLabel, cancelTitle);
  timelineLayer.appendChild(cancelControl);

  const renderRange = (range) => {
    const selectionVisible = timelineSelectionActive.value;
    cancelControl.style.display = selectionVisible ? "" : "none";
    rangeLine.style.display = selectionVisible ? "" : "none";
    handleGroups.forEach((handle) => {
      handle.group.style.display = selectionVisible ? "" : "none";
    });
    if (!selectionVisible) return;
    const [start, end] = range;
    const years = [start, end];
    rangeLine.setAttribute("x1", String(yearScale(start)));
    rangeLine.setAttribute("x2", String(yearScale(end)));
    rangeLine.style.display = start === end ? "none" : "";
    for (const handle of handleGroups) {
      const year = years[handle.index];
      const x = yearScale(year);
      const isDuplicate = handle.index === 1 && start === end;
      handle.group.style.display = isDuplicate ? "none" : "";
      handle.guide.setAttribute("x1", String(x));
      handle.guide.setAttribute("x2", String(x));
      handle.triangle.setAttribute("transform", `translate(${x - 837.69} 0)`);
      handle.label.setAttribute("transform", `translate(${x + 7} 1035.22)`);
      handle.label.replaceChildren(document.createTextNode(`${year}年`));
      handle.title.textContent = `${handle.index === 0 ? "所选时段起始" : "所选时段结束"}：${year}年`;
    }
  };

  const rangeFromPointer = (event) => {
    const x = d3.pointer(event.sourceEvent, timelineLayer)[0];
    const year = Math.max(YEAR_MIN, Math.min(YEAR_MAX, Math.round(yearScale.invert(x))));
    return [year, year];
  };

  const moveBrush = (range) => {
    if (range[0] === range[1]) {
      const center = yearScale(range[0]);
      brushLayer.call(brush.move, [
        Math.max(TIMELINE_X_MIN, center - TIMELINE_YEAR_WIDTH / 2),
        Math.min(TIMELINE_X_MAX, center + TIMELINE_YEAR_WIDTH / 2),
      ]);
      return;
    }
    brushLayer.call(brush.move, [yearScale(range[0]), yearScale(range[1])]);
  };

  brush.on("brush", (event) => {
    if (!event.sourceEvent || !event.selection) return;
    const nextRange = rangeFromPointer(event);
    timelineSelectionActive.value = true;
    pendingRange.value = nextRange;
    renderRange(nextRange);
  });
  brush.on("end", (event) => {
    if (!event.sourceEvent) return;
    const nextRange = rangeFromPointer(event);
    pendingRange.value = nextRange;
    moveBrush(nextRange);
    commitTimelineRange(nextRange);
  });

  const cancelSelection = (event) => {
    event.preventDefault();
    event.stopPropagation();
    timelineSelectionActive.value = false;
    selectedRange.value = [YEAR_MIN, YEAR_MAX];
    pendingRange.value = [YEAR_MIN, YEAR_MAX];
    focusedTransition.value = null;
    if (isEvolutionCanvasMode()) selectedEvolutionItem.value = null;
    brushLayer.call(brush.move, null);
    renderRange(selectedRange.value);
    flushTimelineRefresh();
  };
  d3.select(cancelControl)
    .on("click.cancel-selection", cancelSelection)
    .on("keydown.cancel-selection", (event) => {
      if (event.key === "Enter" || event.key === " ") cancelSelection(event);
    });

  svg.__syncTimelineSelectionStyle = () => renderRange(pendingRange.value);
  svg.__moveTimelineSelection = () => {
    if (timelineSelectionActive.value) moveBrush(pendingRange.value);
    else brushLayer.call(brush.move, null);
  };
  renderRange(pendingRange.value);
  if (timelineSelectionActive.value) moveBrush(pendingRange.value);
}

function installDesignFonts() {
  if (document.getElementById("ch1t12-design-fonts")) return;
  const style = document.createElement("style");
  style.id = "ch1t12-design-fonts";
  style.textContent = `
    @font-face { font-family: FZQINGKBYSS-M--GB1-0; src: url('${versionedDesignAsset("/api/design/fzqing.ttf")}') format('truetype'); font-display: swap; }
    @font-face { font-family: FZQINGKBYSS-R--GB1-0; src: url('${versionedDesignAsset("/api/design/fzqing.ttf")}') format('truetype'); font-display: swap; }
    @font-face { font-family: FZQingKeBenYueSongS; src: url('${versionedDesignAsset("/api/design/fzqing.ttf")}') format('truetype'); font-display: swap; }
    @font-face { font-family: AdobeSongStd-Light-GBpc-EUC-H; src: local('Songti SC'), local('STSong'), url('${versionedDesignAsset("/api/design/adobe-song.otf")}') format('opentype'); font-display: swap; }
  `;
  document.head.appendChild(style);
}

function softenCanvasBackground(svg) {
  const viewBox = (svg.getAttribute("viewBox") || "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  if (viewBox.length !== 4 || !viewBox.every(Number.isFinite)) return;
  const [, , viewWidth, viewHeight] = viewBox;
  const backgroundImage = [...svg.querySelectorAll("image")].find((image) => (
    Math.abs(Number(image.getAttribute("width")) - viewWidth) < 0.5
    && Math.abs(Number(image.getAttribute("height")) - viewHeight) < 0.5
  ));
  if (!backgroundImage) return;
  svg.style.backgroundColor = "#fbfaf7";
  backgroundImage.setAttribute("opacity", "0.35");
}

async function loadSvgTemplate(url) {
  if (svgCache.has(url)) return;
  const response = await fetch(url, { cache: "force-cache" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const source = await response.text();
  const parsed = new DOMParser().parseFromString(source, "image/svg+xml");
  const parsedSvg = parsed.documentElement;
  if (parsedSvg.localName !== "svg" || parsed.querySelector("parsererror")) {
    throw new Error("原 SVG 无法解析");
  }
  softenCanvasBackground(parsedSvg);
  svgCache.set(url, document.importNode(parsedSvg, true));
}

async function renderTemplate() {
  cancelSectionResize?.();
  const requestedMode = viewMode.value;
  const revision = ++renderRevision;
  const url = DESIGN_URL_BY_MODE[requestedMode] || HIERARCHY_DESIGN_URL;
  const requiredUrls = requestedMode === "composition"
    ? [url, HIERARCHY_DESIGN_URL]
    : [url];
  const needsLoad = requiredUrls.some((requiredUrl) => !svgCache.has(requiredUrl));
  if (needsLoad) { loading.value = true; emit("ready-change", false); }
  error.value = "";
  try {
    await Promise.all(requiredUrls.map(loadSvgTemplate));
    if (revision !== renderRevision || requestedMode !== viewMode.value) return;
    const svg = svgCache.get(url).cloneNode(true);
    applyLeftColumnWidth();
    applyTimelineFrame();
    if (requestedMode === "composition") {
      alignCompositionHeader(svg);
      alignCompositionCategoryNavigation(svg);
    }
    svgMountRef.value.replaceChildren(svg);
    svg.removeAttribute("width");
    svg.removeAttribute("height");
    svg.setAttribute("viewBox", DESIGN_VIEW_BOX);
    svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    svg.classList.add("live-design-svg");
    compactHeaderChrome(svg);
    selectedEntity();
    populateCenter(svg);
    bindEntityTexts(svg);
    bindTemplateControls(svg);
    bindCompactViewTabHover(svg);
    renderLeftPanelSummary(svg);
    ensureHierarchyStepControls(svg);
    bindTimelineRange(svg);
    arrangeTimelineFrame(svg);
    dropTimelineControlIcons(svg);
    setupDetailPanel(svg);
    updateDetails(svg);
    renderNodeChangeMarks(svg);
    renderIntraYearStages(svg);
    syncPersistedHierarchyExpansion();
    renderLeftColumnFold(svg);
    // Keep the mounted reader when replacing an SVG; only its native viewport moves.
    if (!sourceSidebarViewport) {
      sourceSidebarViewport = svgElement("foreignObject", { class: "source-sidebar-viewport" });
      const mount = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
      mount.style.cssText = "width:100%;height:100%;";
      sourceSidebarViewport.appendChild(mount);
    }
    const bounds = sourceSidebarBounds(!props.sourcePanelOpen, false, props.sourcePanelWidth);
    for (const [key, value] of Object.entries(bounds)) sourceSidebarViewport.setAttribute(key, String(value));
    svg.appendChild(sourceSidebarViewport);
    sourceSidebarTarget.value = sourceSidebarViewport.firstChild;
    markSansiWarp(svg);
    positionSansiFrame();
  } catch (reason) {
    if (revision !== renderRevision) return;
    error.value = `SVG 设计稿加载失败：${reason.message}`;
  } finally {
    if (revision === renderRevision) { loading.value = false; emit("ready-change", !error.value); }
  }
}

function refreshTemplate({ rebindStatic = false, rebindControls = false } = {}) {
  cancelReparentDrag?.();
  cancelReparentLayoutMotion?.(); cancelReparentLayoutMotion = null;
  emit("hierarchy-drag-state", false);
  const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
  if (!svg) {
    renderTemplate();
    return;
  }

  if (viewMode.value === "hierarchy") {
    cancelHierarchyTransition(svg);
    svg.querySelector(".dynamic-tree-viewport")?.remove();
    svg.querySelectorAll(
      "clipPath[id^='dynamic-tree-'], clipPath[id^='inline-composition-'], [data-tree-fade-def]"
    ).forEach((clipPath) => clipPath.remove());
  }
  if (viewMode.value === "evolution") {
    svg.querySelector(".dynamic-evolution-layer")?.remove();
    svg.querySelectorAll("[data-evolution-def]").forEach((element) => element.remove());
  }

  selectedEntity();
  populateCenter(svg);
  // 编制画板的动态机构列由 renderDynamicComposition 生成并自带 data-entity-id，
  // 需要整图扫描绑定悬停与点击；层级画板的动态节点在 populateCenter 内自行绑定。
  if (rebindStatic || viewMode.value === "composition") {
    bindEntityTexts(svg);
  }
  if (rebindControls) bindTemplateControls(svg);
  bindCompactViewTabHover(svg);
  renderLeftPanelSummary(svg);
  updateDetails(svg);
  svg.__syncTimelineSelectionStyle?.();
  svg.__moveTimelineSelection?.();
  svg.__syncSpaceAwareExpansionControl?.();
  svg.__syncHierarchyAnimationControl?.();
  svg.__syncVirtualNodeVisibilityControl?.();
  ensureHierarchyStepControls(svg);
  renderNodeChangeMarks(svg);
  renderIntraYearStages(svg);
  syncPersistedHierarchyExpansion();
}

function scheduleTimelineRefresh({ rebindStatic = false } = {}) {
  timelineRefreshNeedsStatic ||= rebindStatic;
  if (timelineRefreshFrame != null) return;
  timelineRefreshFrame = window.requestAnimationFrame(() => {
    const needsStatic = timelineRefreshNeedsStatic;
    timelineRefreshFrame = null;
    timelineRefreshNeedsStatic = false;
    refreshTemplate({ rebindStatic: needsStatic });
  });
}

function flushTimelineRefresh(rebindStatic = false) {
  if (timelineRefreshFrame != null) {
    window.cancelAnimationFrame(timelineRefreshFrame);
    timelineRefreshFrame = null;
  }
  timelineRefreshNeedsStatic = false;
  refreshTemplate({ rebindStatic });
}

watch(() => [props.sourcePanelOpen, props.sourcePanelWidth], () => renderTemplate());
watch(viewMode, () => { cancelReparentDrag?.(); renderTemplate(); });
watch(() => props.hierarchyReparentEnabled, () => cancelReparentDrag?.());
watch(() => props.hierarchyReparentProposal, (proposal) => {
  if (!proposal) clearReparentLayout();
  else if (reparentProposalKey(proposal) !== reparentProposalKey(reparentLayoutProposal.value)) applyReparentLayout(proposal);
});
watch(() => props.globalUndoAvailable, () => {
  const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
  if (svg) ensureGlobalUndoControl(svg);
});
onMounted(async () => {
  window.addEventListener("message", onSansiMessage);
  window.addEventListener("resize", positionSansiFrame);
  reduceMotionQuery = window.matchMedia?.("(prefers-reduced-motion: reduce)") || null;
  installDesignFonts();
  // font-display: swap：先用回退字体呈现画板，字体下载/解析不阻塞首屏。
  // 字体晚到时重算文字布局，沿用当前选择与展开状态，不替换整张 SVG。
  void document.fonts?.load('17.14px "FZQINGKBYSS-M--GB1-0"').then(() => {
    if (svgMountRef.value?.querySelector("svg.live-design-svg")) scheduleTimelineRefresh();
  }).catch(() => { /* 字体加载失败时继续使用回退字体。 */ });
  window.addEventListener("keydown", onHierarchyKeydown);
  applyHierarchyJump(initialState.hierarchyJump);
  await renderTemplate();
  await nextTick();
  replaceHistoryOnSync = false;
  startNodeChangeWorker(props.data);
});
onUnmounted(() => {
  cancelSansiSelectionTimer();
  window.removeEventListener("message", onSansiMessage);
  window.removeEventListener("resize", positionSansiFrame);
  cancelSectionResize?.();
  cancelReparentLayoutMotion?.();
  cancelReparentDrag?.();
  window.removeEventListener("keydown", onHierarchyKeydown);
  nodeChangeWorker?.terminate();
  focusNavigationWorker?.terminate();
  focusNavigationWorker = null;
  window.clearTimeout(nodeChangeRestartTimer);
  evidenceReviewController?.abort();
  const svg = svgMountRef.value?.querySelector("svg.live-design-svg");
  if (svg) cancelHierarchyTransition(svg);
  else {
    activeTransitionAnimation += 1;
    if (activeTransitionCleanupFrame != null) {
      window.cancelAnimationFrame(activeTransitionCleanupFrame);
    }
  }
  if (timelineRefreshFrame != null) window.cancelAnimationFrame(timelineRefreshFrame);
});
</script>

<style scoped>
.sansi-frame { position: fixed; z-index: 5; border: 0; background: transparent; }
.design-template :deep(.source-citation-link) { fill: #795325; text-decoration: underline; cursor: pointer; }
.design-template :deep(.source-citation-link:focus-visible) { outline: 2px solid #795325; }

.svg-mount :deep(.entity-search-list) {
  background: #f5f3ec url('../assets/latest-timeline/paper.png') center/cover;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: #918069 transparent;
}

.svg-mount :deep(.entity-search-input::-webkit-search-cancel-button),
.svg-mount :deep(.entity-search-input::-webkit-search-decoration) {
  -webkit-appearance: none;
}

.svg-mount :deep(.entity-search-input::placeholder) {
  color: #756156;
  opacity: 1;
}

.svg-mount :deep(.entity-search-clear) {
  position: absolute;
  top: 1px;
  right: 1px;
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: #563905;
  cursor: pointer;
}

.svg-mount :deep(.entity-search-clear[hidden]) {
  display: none;
}

.svg-mount :deep(.entity-search-clear:hover) {
  background: #a5a68d33;
}

.svg-mount :deep(.entity-search-clear:focus-visible) {
  outline: .8px solid #563905;
  outline-offset: -2px;
}

.hierarchy-drag-label { position: fixed; z-index: 100; pointer-events: none; max-width: 260px; padding: 6px 10px; background: #fbf8f1; color: #563905; border: 1px solid #9e8962; font: 13px/1.5 "Songti SC", SimSun, serif; }
.svg-mount :deep(.hierarchy-drop-target) { outline: 2px solid #a23a26; outline-offset: 5px; filter: drop-shadow(0 2px 3px #56390533); }
.svg-mount :deep(.hierarchy-drop-invalid) { outline: 1px dashed #9e8962; outline-offset: 5px; }
.svg-mount :deep(.hierarchy-drag-avatar) { pointer-events: none; filter: drop-shadow(0 4px 5px #56390540); }
.svg-mount :deep(.hierarchy-drop-preview) { outline: 1px dashed #a23a26; outline-offset: 3px; }
.focus-navigation-status {
  position: absolute;
  inset-block-start: 14%;
  inset-inline-end: 2%;
  max-width: 45%;
  padding: 4px 8px;
  background: #fbf8f1;
  color: #563905;
  font-size: 14px;
  pointer-events: none;
}
.step-change-details {
  position: absolute;
  z-index: 12;
  inset-block-start: 14%;
  inset-inline-end: 2%;
  width: min(30rem, 88%);
  max-height: 65%;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 16px;
  box-sizing: border-box;
  border: 1px solid #8c6d3f;
  background: #fbf8f1;
  color: #563905;
  font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif;
  font-size: 16px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.step-change-details header { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.step-change-details button { font: inherit; color: inherit; background: transparent; border: 1px solid currentColor; cursor: pointer; padding: 4px 12px; }
.step-change-details button:focus-visible { outline: 2px solid #a23a26; outline-offset: 3px; }
.step-change-details ul { padding-inline-start: 24px; }
.step-change-details li + li { margin-block-start: 8px; }
.svg-mount :deep(.step-ghost-move) { cursor: pointer; outline: none; }
.svg-mount :deep(.step-ghost-move-arrow) { transition: stroke-width .12s, stroke-opacity .12s; }
.svg-mount :deep(.step-ghost-move:is(:hover, :focus-visible, .is-move-focus) .step-ghost-move-arrow) {
  stroke-width: 2.2;
  stroke-opacity: 1;
}
.svg-mount :deep(.dynamic-tree-layer.has-focused-move > :not(.is-move-focus)) {
  opacity: .16;
  transition: opacity .15s;
}
.compare-picker {
  position: absolute;
  z-index: 13;
  width: 212px;
  padding: 6px 8px 8px;
  box-sizing: border-box;
  border: .8px solid #563905;
  background: #f5f3ec url('../assets/latest-timeline/paper.png') center/cover;
  color: #563905;
  font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS, serif;
  font-size: 11px;
  font-weight: 400;
  line-height: 1.5;
}
.compare-picker header { display: flex; align-items: center; gap: 3px; white-space: nowrap; }
.compare-picker :is(button, input) { font: inherit; color: inherit; border: .8px solid #56390573; border-radius: 0; background: transparent; }
.compare-picker input { width: 3.4em; padding: 0 3px; -moz-appearance: textfield; }
.compare-picker input::-webkit-inner-spin-button, .compare-picker input::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
.compare-picker .compare-close { margin-inline-start: auto; border: none; padding: 0 2px; cursor: pointer; }
.compare-hint { margin: 4px 0 0; color: #918069; }
.compare-months { display: flex; flex-wrap: wrap; gap: 3px; margin-top: 6px; }
.compare-months button { height: 18px; padding: 0 5px; cursor: pointer; white-space: nowrap; }
.compare-months button:hover { background: #a5a68d33; }
.compare-picker :is(button, input):focus-visible { outline: 1px solid #a23a26; outline-offset: 0; }
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.svg-mount :deep(.detail-evidence-action) {
  cursor: pointer;
}

.svg-mount :deep(.detail-evidence-action[aria-disabled="true"]) {
  cursor: default;
  opacity: 0.48;
}

.svg-mount :deep(.detail-evidence-action-hit) {
  fill: transparent;
  pointer-events: all;
}

.svg-mount :deep(.detail-evidence-action-surface) {
  stroke: #918069;
  stroke-width: 0.65px;
  stroke-dasharray: 0 1.61;
  stroke-linecap: round;
}

.svg-mount :deep(.detail-evidence-action-text) {
  writing-mode: horizontal-tb;
  text-orientation: mixed;
  fill: #563905;
  font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS;
  font-size: 12px;
  font-weight: 400;
  pointer-events: none;
}

.svg-mount :deep(.detail-evidence-action:not([aria-disabled="true"]):hover .detail-evidence-action-text) {
  fill: #351704;
}

.svg-mount :deep(.detail-evidence-action:not([aria-disabled="true"]):hover .detail-evidence-action-surface) {
  stroke: #563905;
  stroke-dasharray: none;
  stroke-width: 0.8px;
}

.svg-mount :deep(.detail-evidence-action:focus) {
  outline: none;
}

.svg-mount :deep(.detail-evidence-action:focus-visible .detail-evidence-action-surface) {
  stroke: #351704;
  stroke-width: 1px;
  stroke-dasharray: 2 2;
}

.design-template {
  width: 100%;
  height: 100%;
  position: relative;
  overflow: hidden;
  background: #f5f3ec;
}

.svg-mount {
  width: 100%;
  height: 100%;
}

.svg-mount :deep(.live-design-svg) {
  display: block;
  width: 100%;
  height: 100%;
}

.design-template.revision-panel-active .svg-mount :deep(.evolution-selector-layer) {
  visibility: hidden;
  pointer-events: none;
}

.design-template.revision-panel-active .svg-mount :deep(.evolution-intro-copy) {
  display: none;
}

.design-template.edit-mode .svg-mount :deep(.evolution-composite-browser-panel) {
  display: none;
  pointer-events: none;
}

.svg-mount :deep(.shared-category-label) {
  fill: #351704;
  font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS;
  font-size: 19.34px;
  glyph-orientation-vertical: 0deg;
  text-orientation: upright;
  writing-mode: tb;
}

.svg-mount :deep(.shared-category-outline) {
  fill: none;
  stroke: #563905;
  stroke-miterlimit: 10;
}

.svg-mount :deep(.shared-category-selection) {
  opacity: 0.4;
}

.svg-mount :deep(.shared-category-selection-shape) {
  fill: #351704;
  stroke: #563905;
  stroke-miterlimit: 10;
  stroke-width: 0.75px;
}

.svg-mount :deep(.hierarchy-step-control) {
  user-select: none;
  -webkit-user-select: none;
  fill: #563905;
  fill-opacity: 0;
  cursor: pointer;
  pointer-events: all;
  outline: none;
}

.svg-mount :deep(.hierarchy-step-control:hover),
.svg-mount :deep(.hierarchy-step-control:focus-visible) {
  fill-opacity: 0.14;
}

.svg-mount :deep(.hierarchy-step-control:active) {
  fill-opacity: 0.26;
}

.svg-mount :deep(.jump-highlight-ring) {
  fill: none;
  stroke: #a0432e;
  stroke-width: 3.2px;
  pointer-events: none;
}

.svg-mount :deep(.jump-highlight-halo) {
  fill: none;
  stroke: #a0432e;
  stroke-width: 6px;
  stroke-opacity: 0.28;
  pointer-events: none;
}

.svg-mount :deep(.jump-highlight-halo.pulsing) {
  animation: jump-highlight-pulse 0.8s ease-in-out 3;
}

@keyframes jump-highlight-pulse {
  0%, 100% { stroke-width: 6px; stroke-opacity: 0.28; }
  50% { stroke-width: 14px; stroke-opacity: 0.5; }
}

@media (prefers-reduced-motion: reduce) {
  .svg-mount :deep(.jump-highlight-halo.pulsing) {
    animation: none;
  }
}

.svg-mount :deep(.dynamic-tree-node:focus) {
  outline: none;
}

.svg-mount :deep(.dynamic-tree-node:focus-visible .dynamic-tree-node-hit-area) {
  stroke: #563905;
  stroke-width: 1.2;
  stroke-dasharray: 3 2;
}

.svg-mount :deep(.node-change-indicator) {
  pointer-events: all;
}

.svg-mount :deep(.node-change-indicator:focus) {
  outline: none;
}

.svg-mount :deep(.node-change-indicator-surface) {
  fill: #f5f3ec;
  stroke: #866d6d;
  stroke-width: 1px;
}

.svg-mount :deep(.node-change-indicator .is-past .node-change-indicator-surface) {
  fill: #918069;
  fill-opacity: 0.92;
  stroke: #563905;
}

.svg-mount :deep(.node-change-indicator text) {
  fill: #351704;
  font-family: Arial, Helvetica, sans-serif;
  font-size: 12px;
  font-weight: 800;
  font-variant-numeric: tabular-nums lining-nums;
  letter-spacing: 0;
  pointer-events: none;
}

.svg-mount :deep(.node-change-indicator .is-past text) {
  fill: #fffdf8;
}

.svg-mount :deep(.node-change-indicator:hover .node-change-indicator-surface),
.svg-mount :deep(.node-change-indicator:focus-visible .node-change-indicator-surface) {
  stroke-width: 1.35px;
}

.svg-mount :deep(.transition-track-type) {
  fill: #866d6d;
  font-weight: 700;
}

.svg-mount :deep(.transition-track-action) {
  fill: #866d6d;
  text-decoration: underline;
}

.svg-mount :deep(.transition-track-action:focus) {
  outline: none;
  fill: #563905;
}

.svg-mount :deep(.transition-track-endpoints) {
  fill: #6f6253;
}

.svg-mount :deep(.transition-track-evidence) {
  fill: #625545;
}

.svg-mount :deep(.is-focused) {
  fill: #563905;
  font-weight: 700;
}

.svg-mount :deep(.hierarchy-transition-layer) {
  isolation: isolate;
}

.svg-mount :deep(.hierarchy-transition-link) {
  fill: none;
  stroke: #866d6d;
  stroke-width: 1.3px;
  stroke-dasharray: 4 2;
}

.svg-mount :deep(.hierarchy-transition-evolution-link) {
  stroke: #866d6d;
  stroke-width: 1.6px;
  stroke-dasharray: 5 3;
}

.svg-mount :deep(.composition-detail-button:focus) {
  outline: none;
}

.svg-mount :deep(.composition-detail-button:focus-visible .composition-detail-button-surface) {
  fill-opacity: 0.08;
  stroke: #563905;
  stroke-width: 0.8;
  stroke-dasharray: 1.5 1;
}

.svg-mount :deep(.composition-item-hit-area) {
  fill: transparent;
  stroke: none;
  pointer-events: all;
}

.svg-mount :deep(.composition-institution-border) {
  fill: none;
  stroke: #918069;
  stroke-opacity: 0.6;
}

.svg-mount :deep(.composition-level-1) {
  stroke-width: 1.15px;
}

.svg-mount :deep(.composition-level-2) {
  stroke-width: 1.15px;
}

.svg-mount :deep(.composition-level-3) {
  stroke-width: 1.15px;
}

.svg-mount :deep(.composition-level-4) {
  stroke-width: 0.51px;
}

.svg-mount :deep(.space-aware-expansion-control:focus) {
  outline: none;
}

.svg-mount :deep(.hierarchy-animation-control:focus) {
  outline: none;
}

.svg-mount :deep(.space-aware-expansion-control:focus-visible [data-control-part="outline"]),
.svg-mount :deep(.hierarchy-animation-control:focus-visible [data-control-part="outline"]) {
  stroke-width: 1.35;
  stroke-dasharray: 3 2;
}

.svg-mount :deep(.svg-entity-hover) {
  filter: drop-shadow(0 0 2px rgba(53, 23, 4, 0.75));
  text-decoration: underline;
}

/* —— 时间线树视图 —— */
.svg-mount :deep(.timetree-axis-label) {
  fill: #918069;
  font-size: 11px;
  letter-spacing: 1px;
}

.svg-mount :deep(.timetree-header-control) {
  fill: #563905;
  font-size: 11px;
  letter-spacing: 1px;
}

.svg-mount :deep(.timetree-header-control:hover) {
  text-decoration: underline;
}

.svg-mount :deep(.timetree-tree-node) {
  cursor: pointer;
}

.svg-mount :deep(.timetree-tree-node:focus) {
  outline: none;
}

.svg-mount :deep(.timetree-offaxis-badge) {
  fill: #918069;
  font-size: 9px;
  letter-spacing: 0.5px;
}

.svg-mount :deep(.timetree-empty-hint) {
  fill: #918069;
  font-size: 14px;
  letter-spacing: 3px;
}

.svg-mount :deep(.timetree-scrollbar-thumb:hover) {
  fill-opacity: 0.5;
}

.svg-mount :deep(.dynamic-comparison-layer) {
  pointer-events: none;
}

.svg-mount :deep(.comparison-pane-viewport) {
  overflow: visible;
  pointer-events: auto;
}

.svg-mount :deep(.comparison-pane-group) {
  pointer-events: auto;
}

.svg-mount :deep(.comparison-pane-scroll) {
  width: 100%;
  height: 100%;
  overflow: auto;
  pointer-events: auto;
  scrollbar-color: rgba(86, 57, 5, 0.56) rgba(86, 57, 5, 0.08);
  scrollbar-width: thin;
}

.svg-mount :deep(.comparison-pane-stage) {
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 100%;
  min-height: 100%;
}

.svg-mount :deep(.comparison-child-svg) {
  overflow: visible;
  display: block;
}

.svg-mount :deep(.comparison-pane-drag-handle) {
  pointer-events: all;
  cursor: grab;
  touch-action: none;
}

.svg-mount :deep(.comparison-pane-drag-handle.is-dragging) {
  cursor: grabbing;
}

.svg-mount :deep(.comparison-pane-drag-surface) {
  fill: rgba(245, 243, 236, 0.86);
  stroke: rgba(86, 57, 5, 0.42);
  stroke-width: 0.8px;
}

.svg-mount :deep(.comparison-pane-drag-handle:hover .comparison-pane-drag-surface),
.svg-mount :deep(.comparison-pane-drag-handle:focus-visible .comparison-pane-drag-surface),
.svg-mount :deep(.comparison-pane-drag-handle.is-dragging .comparison-pane-drag-surface) {
  fill: rgba(145, 128, 105, 0.18);
  stroke-opacity: 0.82;
}

.svg-mount :deep(.comparison-pane-drag-handle:focus) {
  outline: none;
}

.svg-mount :deep(.comparison-child-svg .dynamic-tree-viewport),
.svg-mount :deep(.comparison-child-svg .dynamic-evolution-layer) {
  pointer-events: all;
}

.svg-mount :deep(.comparison-pane-heading) {
  fill: #563905;
  font-family: FZQINGKBYSS-M--GB1-0, FZQingKeBenYueSongS;
  font-size: 16px;
  letter-spacing: 2px;
  pointer-events: none;
}

.svg-mount :deep(.comparison-pane-divider) {
  stroke: #563905;
  stroke-opacity: 0.34;
  stroke-width: 0.8px;
  stroke-dasharray: 2 3;
  pointer-events: none;
}

.template-message {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  z-index: 5;
  color: #563905;
  background: #f5f3ec;
  letter-spacing: 3px;
}

/* Fold the detail content without removing the shared left-column frame. */
.svg-mount :deep(.detail-panel-group.is-section-collapsed > :not(.detail-panel-frame):not(.left-column-top-border):not(.left-column-divider)) {
  display: none !important;
}
</style>
