import { readJSON, writeJSON, navigationDataIdentity } from "./persistence.js";
import { normalizeWindow } from "../layout/timeline_layout.js";
import { ref, computed, watch } from "vue";
import { buildDataIndexes, createYearSnapshotCache, intraYearStages } from "../domain/transition_model.js";
import { buildMomentSnapshot, buildYearSnapshot, augmentSnapshotWithUndated } from "../domain/snapshot.js";

/**
 * 画布浏览状态本地持久化消毒与读写工具：清洗视图模式、年份范围、选中实体及层级展开路径，防止脏缓存破坏状态契约。
 */
export const CANVAS_STATE_STORAGE_KEY = "song-bureaucracy:canvas-state:v1";

const CANVAS_STATE_VERSION = 1;
const VIEW_MODES = new Set(["hierarchy", "composition"]);

/**
 * 校验并返回有限数值，非法值返回 `null`。
 * @param {any} value 待校验值
 * @returns {number|null} 有限数值或 `null`
 */
function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * 校验并返回合法的数值型实体/关系 ID。
 * @param {any} value 待校验值
 * @returns {number|null} 数值 ID 或 `null`
 */
function finiteId(value) {
  const number = finiteNumber(value);
  return number == null ? null : number;
}

// 层级树节点既有实体 id（数字），也有虚拟分类/分组 id（字符串）。
/**
 * 规范化层级树节点 ID（支持长度受限的虚拟节点字符串 ID 或数值实体 ID）。
 * @param {any} value 原始节点标识
 * @returns {string|number|null} 合法节点 ID 或 `null`
 */
function nodeId(value) {
  if (typeof value === "string") {
    const text = value.trim();
    return text && text.length <= 200 ? text : null;
  }
  return finiteId(value);
}

/**
 * 去重、过滤并截断节点 ID 数组。
 * @param {any} value 原始数组
 * @param {number} [limit=500] 最大保留元素数
 * @returns {Array<string|number>} 清洗后的节点 ID 列表
 */
function nodeIdList(value, limit = 500) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(nodeId).filter((id) => id != null))].slice(0, limit);
}

const HIERARCHY_ID_LIST_KEYS = [
  "expandedHierarchyPath",
  "collapsedHierarchyIds",
  "expandedInstitutionGroupIds",
  "expandedSubordinateGroupIds",
];
const HIERARCHY_ID_KEYS = [
  "lastExpandedHierarchyId",
  "lastExpandedInstitutionGroupId",
  "lastExpandedSubordinateGroupId",
  "expandedDetailId",
  "inlineDetailOfficialId",
];

/**
 * 清洗并白名单校验层级视图展开状态子对象。
 * @param {any} value 原始展开状态
 * @returns {object|null} 合法的展开状态对象或 `null`
 */
export function sanitizeHierarchyExpansion(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const state = {};
  for (const key of HIERARCHY_ID_LIST_KEYS) state[key] = nodeIdList(value[key]);
  for (const key of HIERARCHY_ID_KEYS) state[key] = nodeId(value[key]);
  return state;
}

/**
 * 清洗画布整体持久化状态（将已退役的 `'evolution'` 模式安全归一为 `'hierarchy'`）。
 * @param {any} value 原始持久化状态对象
 * @returns {object|null} 清洗后的画布状态对象
 */
export function sanitizeCanvasState(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;

  const state = {};
  if (VIEW_MODES.has(value.viewMode)) state.viewMode = value.viewMode;
  if (value.viewMode === "evolution") state.viewMode = "hierarchy";

  if (Array.isArray(value.selectedRange) && value.selectedRange.length >= 2) {
    const start = finiteNumber(value.selectedRange[0]);
    const end = finiteNumber(value.selectedRange[1]);
    if (start != null && end != null) {
      state.selectedRange = [Math.min(start, end), Math.max(start, end)];
    }
  }

  // 月内时刻只属于单年快照，不能跨年或从字符串猜测。
  if (value.intraYearMoment === null) {
    state.intraYearMoment = null;
  } else {
    const moment = finiteNumber(value.intraYearMoment);
    if (moment != null
      && state.selectedRange?.[0] === state.selectedRange?.[1]
      && Math.floor(moment) === state.selectedRange?.[0]) {
      state.intraYearMoment = moment;
    }
  }

  if (Array.isArray(value.timelineWindow) && value.timelineWindow.length===2 && value.timelineWindow.every(Number.isFinite)) {
    state.timelineWindow=normalizeWindow(value.timelineWindow);
  }
  if (value.timelineVisibility && typeof value.timelineVisibility==='object') {
    state.timelineVisibility={};
    for(const key of ['evolution','affiliation','staff','duty','undated']) {
      if(typeof value.timelineVisibility[key]==='boolean')state.timelineVisibility[key]=value.timelineVisibility[key];
    }
    if(['evolution','affiliation','staff','duty'].every(key=>state.timelineVisibility[key]===false))state.timelineVisibility.evolution=true;
  }
  if (typeof value.timelineSelectionActive === "boolean") {
    state.timelineSelectionActive = value.timelineSelectionActive;
  }
  // 右栏面板是“当前页面”的一部分：刷新后保持在依据/待归类页。
  for (const key of ["recordDetailsOpen", "pendingOpen"]) {
    if (typeof value[key] === "boolean") state[key] = value[key];
  }

  for (const key of ["selectedId", "compositionFocusId", "observedId"]) {
    if (value[key] === null) {
      state[key] = null;
      continue;
    }
    const id = finiteId(value[key]);
    if (id != null) state[key] = id;
  }

  if (typeof value.selectedCategory === "string" && value.selectedCategory.trim()) {
    state.selectedCategory = value.selectedCategory.trim();
  }
  if (typeof value.spaceAwareExpansion === "boolean") {
    state.spaceAwareExpansion = value.spaceAwareExpansion;
  }
  if (typeof value.rowCollapseEnabled === "boolean") {
    state.rowCollapseEnabled = value.rowCollapseEnabled;
  }
  if (typeof value.showVirtualNodes === "boolean") {
    state.showVirtualNodes = value.showVirtualNodes;
  }
  if (typeof value.hideUndatedNodes === "boolean") {
    state.hideUndatedNodes = value.hideUndatedNodes;
  }
  const hierarchyExpansion = sanitizeHierarchyExpansion(value.hierarchyExpansion);
  if (hierarchyExpansion) state.hierarchyExpansion = hierarchyExpansion;
  return Object.keys(state).length ? state : null;
}

/**
 * 从存储后端读取当前版本号匹配的画布持久化状态。
 * @param {Storage} [storage] 存储接口
 * @returns {object|null} 恢复的状态对象或 `null`
 */
export function readCanvasState(storage) {
  const payload = readJSON(CANVAS_STATE_STORAGE_KEY, null, storage);
  return payload?.version === CANVAS_STATE_VERSION ? sanitizeCanvasState(payload.state) : null;
}

/**
 * 清洗并将当前画布导航状态写入存储后端。
 * @param {object} value 待保存的画布状态
 * @param {Storage} [storage] 存储接口
 * @returns {boolean} 是否成功保存
 */
export function writeCanvasState(value, storage) {
  const state = sanitizeCanvasState(value);
  return Boolean(state) && writeJSON(CANVAS_STATE_STORAGE_KEY, { version: CANVAS_STATE_VERSION, state }, storage);
}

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
const hideUndatedNodes = ref(initialState.hideUndatedNodes === true);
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
  hideUndatedNodes,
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

/**
 * 机构沿革视图会话状态（展开/收起组、多聚焦机构 ID、时间视窗、无纪年抽屉开关）消毒规整工具。
 */
// Navigation-only state. Do not persist this session context to localStorage.
/**
 * 清洗并去重排序沿革子页面上报的视图交互状态对象。
 * @param {any} value 原始视图状态载荷
 * @returns {object} 结构合法的沿革视图状态
 */
export function sanitizeEvolutionViewState(value) {
  const ids = values => [...new Set((Array.isArray(values) ? values : [])
    .filter(id => Number.isSafeInteger(id) && id > 0))].sort((a, b) => a - b);
  const collapsed = ids(value?.collapsed);
  const state = {
    expanded: ids(value?.expanded).filter(id => !collapsed.includes(id)),
    collapsed,
    showUndated: value?.showUndated === true,
    expandAll: value?.expandAll === true,
  };
  // Missing focus fields mean a legacy expansion-only snapshot. An explicit
  // empty collection is a real unfocused state, not an instruction to select root.
  if (Object.prototype.hasOwnProperty.call(value || {}, 'focusIds')) {
    state.focusIds = [...new Set((Array.isArray(value.focusIds) ? value.focusIds : [])
      .filter(id => Number.isSafeInteger(id) && id > 0))];
    state.focusedId = Object.prototype.hasOwnProperty.call(value, 'focusedId')
      ? (state.focusIds.includes(value.focusedId) ? value.focusedId : null)
      : state.focusIds.at(-1) ?? null;
  }
  if (Object.prototype.hasOwnProperty.call(value || {}, 'expandedClusterKey')) {
    const key = typeof value.expandedClusterKey === 'string' ? value.expandedClusterKey.trim() : '';
    if (key && key.length <= 200) state.expandedClusterKey = key;
  }
  if (Object.prototype.hasOwnProperty.call(value || {}, 'showSubordinates')) {
    state.showSubordinates = value.showSubordinates === true;
  }
  if (Object.prototype.hasOwnProperty.call(value || {}, 'focusedSubEntityId')) {
    const id = Number(value.focusedSubEntityId);
    state.focusedSubEntityId = Number.isSafeInteger(id) && id > 0 ? id : null;
  }
  if (Object.prototype.hasOwnProperty.call(value || {}, 'focusedSubShowSubs')) {
    state.focusedSubShowSubs = value.focusedSubShowSubs === true;
  }
  if (Object.prototype.hasOwnProperty.call(value || {}, 'focusMode')) {
    const mode = typeof value.focusMode === 'string' ? value.focusMode.trim() : '';
    if (['overview', 'drawer', 'peer', 'self'].includes(mode)) state.focusMode = mode;
  }
  if (Object.prototype.hasOwnProperty.call(value || {}, 'expandedDrawerIds')) {
    state.expandedDrawerIds = ids(value.expandedDrawerIds);
  }
  if (Object.prototype.hasOwnProperty.call(value || {}, 'drawerSubSeedId')) {
    const id = Number(value.drawerSubSeedId);
    state.drawerSubSeedId = Number.isSafeInteger(id) && id > 0 ? id : null;
  }
  if (Object.prototype.hasOwnProperty.call(value || {}, 'expandedOverviewClusterKey')) {
    const key = typeof value.expandedOverviewClusterKey === 'string' ? value.expandedOverviewClusterKey.trim() : '';
    if (key && key.length <= 200) state.expandedOverviewClusterKey = key;
  }
  if (Object.prototype.hasOwnProperty.call(value || {}, 'detailChannel')) {
    const ch = typeof value.detailChannel === 'string' ? value.detailChannel.trim() : '';
    if (['duty', 'staff', 'both'].includes(ch)) state.detailChannel = ch;
  }
  if (Object.prototype.hasOwnProperty.call(value || {}, 'staffOpen')) {
    state.staffOpen = value.staffOpen === true;
  }
  return state;
}

/** Serializes/restores navigation intent and coordinates history notifications across views. */
export function createCanvasSession({selection, hierarchy, evolution, composition, institutionEvolution,
  viewModes, yearMin, yearMax, getFixedViewMode, initialHierarchyJump,
  renderTemplate, flushTimelineRefresh, onStateChange, onDetailEntityChange}) {
  const {viewMode, viewModeLocked, selectedRange, pendingRange, timelineSelectionActive,
    selectedId, intraYearAnchorId, intraYearMoment, observationCleared, selectedCategory} = selection;
  const {rowCollapseEnabled, showVirtualNodes, hideUndatedNodes, persistedHierarchyExpansion, hierarchyExpansion,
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
    hideUndatedNodes: Boolean(hideUndatedNodes?.value),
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
    if (hideUndatedNodes) hideUndatedNodes.value = state.hideUndatedNodes === true;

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

/**
 * 画布核心数据状态封装：连接实体/关系索引构建、年份截面快照缓存与同年分月阶段切片。
 */

/** Owns data indexes and bounded snapshot/stage caches for one canvas. */
export function createCanvasData({getData,selection,getObservedId,yearMin}) {
  let index=buildDataIndexes(getData());
  const datedYears=createYearSnapshotCache({build:(data,year)=>buildYearSnapshot(data,year)});
  const augmentedYears=createYearSnapshotCache({build:(data,year)=>augmentSnapshotWithUndated(data,datedYears.get(data,year))});
  const stages=new Map();
  function rebuild(data) {index=buildDataIndexes(data);}
  function yearSnapshot(year) {
    return selection.hideUndated?.value ? datedYears.get(getData(),year) : augmentedYears.get(getData(),year);
  }
  function singleSelectedYear() {
    return selection.active.value && selection.range.value[0]===selection.range.value[1]
      ? selection.range.value[0] : null;
  }
  function activeIntraYearMoment() {
    const moment=selection.moment.value;
    return moment!=null && Math.floor(moment)===singleSelectedYear() ? moment : null;
  }
  const currentSnapshot=computed(()=>{
    if (!selection.active.value) return null;
    const moment=activeIntraYearMoment();
    if (moment!=null) {
      const snap=buildMomentSnapshot(getData(),moment);
      return selection.hideUndated?.value ? snap : augmentSnapshotWithUndated(getData(),snap);
    }
    return yearSnapshot(selection.range.value[0]);
  });
  function intraYearStagesFor(year) {
    const anchor=index.entityMap.get(getObservedId());
    if (!anchor || anchor.type!=='机构') return [];
    const key=`${year}:${anchor.id}`;
    if (!stages.has(key)) {
      stages.set(key,intraYearStages(getData(),year,anchor.id));
      if (stages.size>64) stages.delete(stages.keys().next().value);
    }
    return stages.get(key);
  }
  function currentIntraYearStages() {
    const year=singleSelectedYear();
    return year==null || selection.mode.value!=='hierarchy' ? [] : intraYearStagesFor(year);
  }
  function currentCanvasYear() {
    return Number.isFinite(Number(selection.range.value[0])) ? Math.round(Number(selection.range.value[0])) : yearMin;
  }
  function invalidate(data) {
    stages.clear();
    const affectedYears=data?.revisionPreview?.affectedYears || [];
    if (!data?.revisionPreview) { datedYears.clear(); augmentedYears.clear(); }
    else if (affectedYears.length) {
      const minYear=Math.min(...affectedYears);
      datedYears.invalidateFrom(minYear);
      augmentedYears.invalidateFrom(minYear);
    }
  }
  return {get index(){return index;},rebuild,invalidate,currentSnapshot,yearSnapshot,
    singleSelectedYear,activeIntraYearMoment,intraYearStagesFor,currentIntraYearStages,currentCanvasYear};
}

/** Evidence hydration updates details only; structural replacement resets derived navigation. */
export function createCanvasDataObserver({getData,model,getDetailContext,getMount,
  resetReveal,scheduleChanges,updateDetails,refreshTemplate}) {
  function onData(data, previous) {
    // Vue 可能把结构变更与详情响应合并到同一次回调，必须比较前后结构身份。
    const sameStructure = previous && data && navigationDataIdentity(previous) === navigationDataIdentity(data);
    if (!sameStructure) model.rebuild(data);
    const detailOnly = sameStructure || (!previous && data?.detailUpdateEntityId!=null && !data?.revisionPreview);
    if (detailOnly) {
      const svg=getMount()?.querySelector('svg.live-design-svg');
      const detail=getDetailContext();
      const id=Number(data.detailUpdateEntityId);
      // 同一轮可能补齐多个实体，最后返回的未必是当前打开的那一个。
      const changed = key => key != null && (Number(key) === id ||
        previous?.entityDetailStatus?.[key] !== data.entityDetailStatus?.[key]);
      if (svg && (changed(detail.selectedId) || detail.focusIds.some(changed)
        || detail.relationSelected || detail.eventEntityIds.some(changed))) {
        updateDetails(svg,{refreshTimeline:false});
      }
      return;
    }
    resetReveal();
    scheduleChanges(data);
    model.invalidate(data);
    if (getMount()) refreshTemplate({rebindStatic:true,rebindControls:true});
  }
  function connect() {return watch(getData,onData,{flush:'post'});}
  return {onData,connect};
}

/** URL is navigation intent, never a source of institutional facts. */
export function readCanvasRoute(search = globalThis.window?.location?.search || '') {
  const query = new URLSearchParams(search);
  const value = Number(query.get('entity'));
  return { view: query.get('view'), entityId: value > 0 && Number.isFinite(value) ? value : null };
}

/**
 * 根据目标视图模式与聚焦实体 ID 生成规范化的画布深链 URL。
 * @param {string} href 基准页面 URL
 * @param {{ view: string, entityId?: number|null }} route 目标视图与实体参数
 * @returns {URL} 更新查询参数后的 URL 对象
 */
export function canvasRouteURL(href, { view, entityId }) {
  const url = new URL(href);
  url.searchParams.set('view', view);
  if (entityId != null) url.searchParams.set('entity', String(entityId));
  else url.searchParams.delete('entity');
  url.searchParams.delete('case');
  url.searchParams.delete('org');
  return url;
}

/**
 * 以 `history.replaceState` 无刷新同步浏览器地址栏中的视图与实体参数。
 * @param {{ view: string, entityId?: number|null }} route 目标路由描述
 * @param {Window} [browser=globalThis.window] 浏览器窗口对象
 * @returns {boolean} 是否同步成功
 */
export function replaceCanvasRoute(route, browser = globalThis.window) {
  if (!browser?.location || !browser?.history) return false;
  try {
    const url = canvasRouteURL(browser.location.href, route);
    browser.history.replaceState(browser.history.state, '', url);
    return true;
  } catch { return false; }
}

/**
 * 将 URL 深链参数合并至本地恢复的画布初始状态（沿革深链先落回对应实体的 `hierarchy` 基底态）。
 * @param {object} saved 本地存储恢复的状态
 * @param {{ view?: string, entityId?: number|null }} route 解析出的 URL 路由参数
 * @returns {object} 合并后的初始画布状态
 */
export function initialCanvasRouteState(saved, route) {
  return ['evolution', 'institution-evolution', 'sansi'].includes(route.view)
    ? { ...saved, viewMode: 'hierarchy', ...(route.entityId > 0 ? { selectedId: route.entityId } : {}) }
    : saved;
}

/**
 * The application owns one navigation snapshot. View-local hover, DOM handles,
 * fetch controllers and animation frames are not persisted or put in history.
 * The public refs remain writable for deferred, validated URL initialization.
 */
export function createNavigationStore(initialState, { persist = writeCanvasState, limit = 100 } = {}) {
  const state = ref(initialState);
  const history = ref([]);
  const canUndo = computed(() => history.value.length > 0);
  let eventSeen = false;
  let restoring = false;
  const clone = value => JSON.parse(JSON.stringify(value));
  function accept(nextState, { replace = false } = {}) {
    const next = nextState || {};
    if (restoring) {
      restoring = false;
    } else if (eventSeen && state.value && !replace
      && JSON.stringify(next) !== JSON.stringify(state.value)) {
      history.value = [...history.value, clone(state.value)].slice(-Math.max(1, limit));
    }
    eventSeen = true;
    state.value = next;
    persist(next);
  }
  function undo(restore) {
    if (!history.value.length || typeof restore !== 'function') return false;
    const previous = clone(history.value.at(-1));
    history.value = history.value.slice(0, -1);
    restoring = true;
    // restore may synchronously emit the first state-change: arm suppression first.
    restore(previous);
    state.value = previous;
    persist(previous);
    return true;
  }
  return { state, history, canUndo, accept, undo };
}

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
