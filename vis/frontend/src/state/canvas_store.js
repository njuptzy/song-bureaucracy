import { ref } from 'vue';

/** One session owns selection, observation, expansion and comparison intent.
 * DOM nodes, timers, workers and caches belong to their controllers, not this store.
 * Ref identities are stable; consumers receive explicit signals rather than copies.
 */
export function createCanvasStore(initialState = {}) {
const evidenceReviewAnnouncement = ref("");
const hierarchySelectedLink = ref(null);
const stripSelectedRelation = ref(null);
const selectedRange = ref(Array.isArray(initialState.selectedRange)
  ? initialState.selectedRange.slice(0, 2)
  : [1080, 1080]);
const pendingRange = ref([...selectedRange.value]);
const timelineSelectionActive = ref(initialState.timelineSelectionActive ?? true);
const selectedId = ref(initialState.selectedId ?? null);
const jumpHighlightId = ref(null);
const jumpHighlightOfficialId = ref(null);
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
const persistedHierarchyExpansion = ref(null);
const rowCollapseEnabled = ref(initialState.rowCollapseEnabled !== false);
const showVirtualNodes = ref(initialState.showVirtualNodes !== false);
const hierarchyAnimationEnabled = ref(false);
const intraYearMoment = ref(initialState.intraYearMoment ?? null);
const intraYearAnchorId = ref(initialState.observedId ?? null);
const observationCleared = ref(initialState.observationCleared === true);
const comparePicker = ref(null);
const monthPicker = ref(null);
const compareYearInput = ref("");
const pinnedNodeChange = ref(null);
const navigationStep = ref(null);
const nodeChangeGroupFocus = ref(null);
const stepReveal = ref(null);
const ghostDetailSelection = ref(null);
const stepDetailsOpen = ref(false);
return {
  evidenceReviewAnnouncement,
  hierarchySelectedLink,
  stripSelectedRelation,
  selectedRange,
  pendingRange,
  timelineSelectionActive,
  selectedId,
  jumpHighlightId,
  jumpHighlightOfficialId,
  evolutionEntryContext,
  hierarchyReturnNotice,
  changeTrackEntityId,
  changeTrackGroup,
  focusedTransition,
  compositionFocusId,
  selectedCategory,
  expandedDetailId,
  inlineDetailField,
  inlineDetailOfficialId,
  persistedHierarchyExpansion,
  rowCollapseEnabled,
  showVirtualNodes,
  hierarchyAnimationEnabled,
  intraYearMoment,
  intraYearAnchorId,
  observationCleared,
  comparePicker,
  monthPicker,
  compareYearInput,
  pinnedNodeChange,
  navigationStep,
  nodeChangeGroupFocus,
  stepReveal,
  ghostDetailSelection,
  stepDetailsOpen
};
}
