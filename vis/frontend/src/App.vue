<template>
  <main ref="applicationShellRef" class="application-shell">
    <select class="language-select" :value="locale" :aria-label="t('app.language')" :title="t('app.language')" @change="setLocale($event.target.value)">
      <option value="zh-CN" lang="zh-CN">中文</option>
      <option value="en" lang="en">English</option>
    </select>
    <ApplicationBoundary>
    <component :is="activeCanvas"
      v-if="data"
      ref="canvasRef"
      :data="data"
      :data-version="dataVersion"
      :draft-version="effectiveDraftVersion"
      :model-result="modelResult"
      @model-context="modelContext = $event"
      :initial-state="canvasState"
      :revision-panel-active="editMode"
      :edit-mode="editMode"
      :source-panel-open="!sourceSidebarCollapsed"
      :source-panel-width="sourceSidebarWidth"
      :hierarchy-reparent-enabled="hierarchyReparentEnabled && !revisionBusy"
      :hierarchy-reparent-proposal="hierarchyProposal"
      @hierarchy-reparent="handleHierarchyReparent"
      @hierarchy-drag-state="hierarchyDragging = $event"
      @left-settings-layout="leftSettings = $event"
      :global-undo-available="Boolean(!revisionBusy && navigationHistory.length)"
      @ready-change="canvasReady = $event"
      @source-reference="openSourceReference"
      @state-change="handleCanvasStateChange"
      @relation-entity-ids="relationEntityIds = $event"
      @selection-change="handleSelectionChange"
      @timepoint-edit="handleTimepointEdit"
      :timepoint-edit-locked="Boolean(revisionBusy || revisionState?.edit_locked)"
      @event-focus-change="handleEventFocusChange"
      @inspect-issue="handleInspectIssue"
      @timeline-agent-context="handleTimelineAgentContext"
      @details-request="(request) => request.entityIds.forEach((id) => void loadEntityDetails(id))"
      @detail-entity-change="handleDetailEntityChange"
      @global-undo="undoCanvasNavigation"
    >
      <template #source-sidebar><SourceEvidenceSidebar :revision-key="JSON.stringify([dataVersion, effectiveDraftVersion])" :view-mode="activeViewMode" :canvas-year="activeCanvasYear" :get-view-snapshot="getActiveViewSnapshot" :agent-goal-seed="agentGoalSeed" :model-context="modelContext" @model-result="modelResult = $event" :request="sourceRequest" :cbdb-entity-ids="sidebarEntityIds" :relation-filter="sidebarRelationFilter" :active-focus="sidebarChartFocus" :focus-entities="evolutionFocusEntities" :focused-id="evolutionFocusedId" @focus-entity="showFocusedEntity" :revision-state="revisionState" :revision-busy="revisionBusy" :revision-error="revisionError" :revision-commits="commits" @agent-executed="handleAgentExecuted" @relation-workspace="workspaceAction" @relation-commit="commitRelationDraft" @relation-history="loadRelationHistory" @relation-restore="restoreVersion" @inspect-relation="handleInspectRelation" :relation-data="data" :relation-entity-ids="relationEntityIds" :width="sourceSidebarWidth" @width-change="sourceSidebarWidth = $event" @collapse-change="sourceSidebarCollapsed = $event" /></template>
    </component>
    <div v-else class="loading">{{ loadError || t('app.loading') }}</div>
    </ApplicationBoundary>
  </main>
</template>

<script setup>
/**
 * 顶层应用壳层组件：统筹核心官制数据加载、人工修订草稿工作区、层级拖拽改隶预览、原文检索侧栏与主设计画布协同。
 */
import ApplicationBoundary from "./app/ApplicationBoundary.vue";
import { fitDesignCanvas, focusIdsFromCanvas } from "./layout/panel_layout.js";
import { isDutyTransferId, formatRelationKey } from "../../shared/v3_enums.js";
import { selectionRelationIds } from "./domain/relation.js";
import { COMPACT_HEADER_LAYOUT } from "./layout/hierarchy_motion.js";
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from "vue";
import { useApplicationData, createViewComponents } from "./app/use_application_data.js";
import { useRevisionWorkspace } from "./app/use_revision_workspace.js";
import { createNavigationStore, readCanvasRoute, initialCanvasRouteState } from "./state/canvas_state.js";
import { readSourceSidebarWidth, writeSourceSidebarWidth } from "./state/persistence.js";
import SourceEvidenceSidebar from "./components/SourceEvidenceSidebar.vue";
import { readCanvasState } from "./state/canvas_state.js";
import { locale, setLocale, t } from "./text/dict.js";

const sourceSidebarWidth = ref(readSourceSidebarWidth());
watch(sourceSidebarWidth, (width) => writeSourceSidebarWidth(width));
const sourceRequest = shallowRef(null);
const modelContext = shallowRef(null);
const modelResult = shallowRef(null);
const cbdbEntityIds = shallowRef([]);
const sourceSidebarCollapsed = ref(true);
const canvasReady = ref(false);
const canvasRef = ref(null);
const applicationShellRef = ref(null);
const hierarchyEditorStyle = ref({});

/**
 * 打开并定位指定的古籍原文检索请求。
 * @param {object|null} request 原文检索请求载荷
 */
function openSourceReference(request) {
  sourceRequest.value = request;
}
provide("open-source-reference", openSourceReference);
const viewComponents = createViewComponents(defineAsyncComponent);

const relationEntityIds = ref([]);
const route = readCanvasRoute();
const navigation = createNavigationStore(initialCanvasRouteState(readCanvasState(), route));
const canvasState = navigation.state;
const navigationHistory = navigation.history;
const activeDetailEntityId = ref(null);

let dataHooks = {};
const {
  revisionState,
  draftVersion,
  revisionPreview,
  revisionDrawer,
  revisionError,
  revisionBusy,
  editMode,
  selectedFact,
  commits,
  connectionMode,
  connectSource,
  connectTarget,
  hierarchyReparentEnabled,
  hierarchyDragging,
  leftSettings,
  hierarchyProposal,
  hierarchyCandidates,
  hierarchyReparentError,
  hierarchyParentOptions,
  loadCommits,
  clearHierarchyProposal,
  loadHierarchyHistory,
  toggleHierarchyReparent,
  handleHierarchyReparent,
  chooseHierarchyParent,
  chooseHierarchyRelation,
  previewHierarchyReparent,
  addOperation,
  addRelationOperation,
  loadRelationHistory,
  workspaceAction,
  removeGroup,
  commitDraft,
  commitRelationDraft,
  restoreVersion,
} = useRevisionWorkspace({
  canvasState,
  canvasRef,
  getData: () => data.value,
  getApplyPreview: () => dataHooks.applyPreview,
  getRefreshRevision: () => dataHooks.refreshRevision,
  getRefreshData: () => dataHooks.refreshData,
  getLoadEntityDetails: () => dataHooks.loadEntityDetails,
});

const {
  dispose: disposeData,
  baseData,
  data,
  dataVersion,
  loadError,
  applyPreview,
  refreshRevision,
  refreshData,
  loadEntityDetails,
  loadRelationDetails,
} = useApplicationData({
  revisionState,
  revisionPreview,
  revisionError,
  canvasState,
  route,
  activeDetailEntityId,
});
dataHooks = { applyPreview, refreshRevision, refreshData, loadEntityDetails };

const evolutionFocusIds = computed(() => focusIdsFromCanvas(canvasState.value));
// 沿革图未聚焦任何机构（[]）时，右栏退回左栏详情或所选关系两端，不能整栏变空
const sidebarEntityIds = computed(() =>
  evolutionFocusIds.value?.length ? evolutionFocusIds.value : cbdbEntityIds.value,
);
// 左栏时间线点选关系或记载时，右栏关系栏只列对应关系；以最近一次点选为准
const sidebarRelationFilter = shallowRef(null);
// 沿革图点选事件或层级图点选关系/时间点时，透传给右栏辞典对读面板做实时置顶与句段高亮
const eventFocusContext = shallowRef(null);
const sidebarChartFocus = computed(() => {
  const sel = selectedFact.value;
  // 若用户最近显式点选了某条关系（如时间线下的关系子行或层级连线），辞典对读只聚焦该关系，不混入旧事件
  if (sel?.kind === "relation" && sidebarRelationFilter.value?.kind === "relation") {
    const relIds = [...new Set(selectionRelationIds(sel).map(String))];
    if (relIds.length) {
      return {
        entityId: sel.entityId ?? null,
        fromCaseChange: false,
        label: "",
        timepointIds: [],
        relationIds: relIds,
      };
    }
  }
  const timepointIds = [];
  const relationIds = [];
  if (eventFocusContext.value) {
    const evTps = eventFocusContext.value.evidenceTimepointIds ?? eventFocusContext.value.timepointIds ?? [];
    const evRels = eventFocusContext.value.evidenceRelationIds ?? eventFocusContext.value.relationIds ?? [];
    timepointIds.push(...evTps);
    relationIds.push(...evRels);
  }
  if (sel?.kind === "timepoint" && sel.id != null) {
    timepointIds.push(sel.id);
  }
  relationIds.push(...selectionRelationIds(sel));
  const uniqTimepoints = [...new Set(timepointIds.map(String))];
  const uniqRelations = [...new Set(relationIds.map(String))];
  if (!uniqTimepoints.length && !uniqRelations.length && !eventFocusContext.value?.fromCaseChange) {
    return null;
  }
  return {
    entityId: eventFocusContext.value?.entityId ?? sel?.entityId ?? null,
    fromCaseChange: Boolean(eventFocusContext.value?.fromCaseChange),
    label: eventFocusContext.value?.label || "",
    timepointIds: uniqTimepoints,
    relationIds: uniqRelations,
    quotes: [...(eventFocusContext.value?.quotes || [])],
  };
});

/**
 * 把左栏时间线记载的行内修改存为修订草稿，并把结果（错误信息或 null）回传给时间线。
 * @param {object} payload 时间点修改草稿载荷
 * @param {(error: string|null) => void} done 保存结束回调
 */
async function handleTimepointEdit(payload, done) {
  await addOperation(payload, { openDrawer: false });
  done?.(revisionError.value || null);
}

/**
 * 接收沿革事件焦点变更，令右栏关系栏只列该事件关联的关系；焦点取消时只撤销由事件产生的筛选。
 * @param {{ entityId?: number, timepointIds?: number[], relationIds: number[], fromCaseChange?: boolean, label?: string }|null} focus 事件焦点摘要
 */
function handleInspectRelation(payload) {
  if (!payload || typeof payload !== "object") return;
  const id = Number(payload.id);
  const source = Number(payload.source);
  const target = Number(payload.target);
  if (Number.isSafeInteger(id) && id > 0) void loadRelationDetails(id);
  if (Number.isSafeInteger(source) && source > 0) void loadEntityDetails(source);
  if (Number.isSafeInteger(target) && target > 0) void loadEntityDetails(target);
  canvasRef.value?.inspectRelation?.(id, {
    sourceId: Number.isSafeInteger(source) && source > 0 ? source : null,
    targetId: Number.isSafeInteger(target) && target > 0 ? target : null,
  });
}

const agentGoalSeed = ref(null);
const adjudicationTick = ref(0);
const effectiveDraftVersion = computed(() => (
  adjudicationTick.value ? `${draftVersion.value}@adj${adjudicationTick.value}` : draftVersion.value
));

async function handleAgentExecuted(preview) {
  if (!preview) return;
  if (preview.__adjudicationOnly) {
    adjudicationTick.value += 1;
    return;
  }
  try {
    await applyPreview(preview);
  } catch (reason) {
    revisionError.value = t('app.versionError', { error: reason.message });
    return;
  }
  if (activeDetailEntityId.value != null) {
    void loadEntityDetails(activeDetailEntityId.value);
  }
}

function handleInspectIssue(issue) {
  if (!issue || typeof issue !== "object") return;
  const entityId = Number(issue.entityId);
  const validEntityId = Number.isSafeInteger(entityId) && entityId > 0 ? entityId : null;
  const related = (issue.relatedEntityIds || []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
  const allEntities = [...new Set([validEntityId, ...related].filter((n) => Number.isSafeInteger(n) && n > 0))];
  for (const id of allEntities) void loadEntityDetails(id);
  const relIds = [...new Set([issue.relationId, ...(issue.relationIds || [])].map((v) => {
    if (isDutyTransferId(v)) return v;
    const n = Number(v);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }).filter((v) => v != null))];
  for (const rid of relIds) if (typeof rid === "number") void loadRelationDetails(rid);
  if (allEntities.length) cbdbEntityIds.value = allEntities;

  const tpIds = (issue.timepointIds || []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
  const targetEntityId = validEntityId ?? allEntities[0] ?? null;
  const resolvedEntityTitle = issue.entityTitle
    || (data.value?.entities || []).find((e) => Number(e.id) === Number(targetEntityId))?.title
    || "";

  eventFocusContext.value = {
    entityId: targetEntityId,
    year: issue.year ?? null,
    fromCaseChange: true,
    label: issue.title || "",
    timepointIds: tpIds,
    relationIds: relIds,
    evidenceTimepointIds: tpIds,
    evidenceRelationIds: relIds,
    quotes: [],
  };

  if (issue.mode === "focus") return;

  const targetRelId = isDutyTransferId(issue.relationId)
    ? issue.relationId
    : (Number.isSafeInteger(Number(issue.relationId)) && Number(issue.relationId) > 0 ? Number(issue.relationId) : null);
  const focusedRelIds = targetRelId != null ? [targetRelId] : relIds;
  const sevLabel = issue.severity === "error" ? "冲突" : issue.severity === "warning" ? "待核" : "检核";
  const ruleDisplay = issue.ruleCode && issue.ruleLabel
    ? `${issue.ruleCode} ${issue.ruleLabel}`
    : (issue.ruleCode || issue.ruleLabel || "");
  const badgeParts = [
    sevLabel,
    ruleDisplay,
    focusedRelIds.length ? focusedRelIds.map((r) => formatRelationKey(r)).join("/") : "",
  ].filter(Boolean);

  const lines = [
    issue.issueId ? `- 检核项 issue_id：${issue.issueId}` : "",
    issue.title ? `- 问题：${issue.title}` : "",
    ruleDisplay ? `- 规则：${ruleDisplay}${issue.timeLabel ? `（${issue.timeLabel}）` : ""}` : "",
    issue.detail ? `- 说明：${issue.detail}` : "",
    focusedRelIds.length ? `- 涉及关系：${focusedRelIds.map((r) => formatRelationKey(r)).join("、")}` : "",
    tpIds.length ? `- 涉及时间点：${tpIds.map((t) => `#${t}`).join("、")}` : "",
  ].filter(Boolean);

  agentGoalSeed.value = {
    stamp: Date.now(),
    source: "checker",
    kind: "issue",
    autoOpen: true,
    autoFocus: true,
    entityId: targetEntityId,
    entityTitle: resolvedEntityTitle,
    relatedEntityIds: allEntities,
    year: issue.year ?? null,
    issueId: issue.issueId || "",
    relationId: targetRelId,
    relationIds: focusedRelIds,
    timepointIds: tpIds,
    issueBadge: badgeParts.join(" · "),
    prompt: `【绘前检核问题背景（若核查确认史料缺载/粒度不足导致无法改库，必须调用 propose_adjudication 返回结构化状态卡；若确属可修数据或结构问题，查清关联实体后直接调用 propose_revision 提交待确认方案卡片）】\n${lines.join("\n")}`,
  };
}

const activeViewMode = computed(() => {
  if (canvasState.value?.institutionEvolutionOn) return "institution-evolution";
  return canvasState.value?.viewMode || "hierarchy";
});

const activeCanvasYear = computed(() => {
  const r = canvasState.value?.selectedRange;
  if (Array.isArray(r) && r.length && Number.isFinite(Number(r[0]))) {
    return r[0] === r[1] ? Math.round(Number(r[0])) : null;
  }
  return null;
});

function getActiveViewSnapshot(entityOverride = null, year = null) {
  return canvasRef.value?.getViewAgentSnapshot?.(entityOverride, year) || "";
}

function handleTimelineAgentContext(payload) {
  if (!payload || payload.clear) {
    if (agentGoalSeed.value?.source === "timeline") {
      agentGoalSeed.value = { clear: true, source: "timeline", stamp: Date.now() };
    }
    return;
  }
  const isDirectOpen = payload.source === "canvas_view" || payload.autoOpen === true;
  agentGoalSeed.value = {
    ...payload,
    source: payload.source || "timeline",
    autoOpen: isDirectOpen,
    autoFocus: Boolean(payload.autoFocus ?? isDirectOpen),
    stamp: Date.now(),
  };
}

function handleEventFocusChange(focus) {
  eventFocusContext.value = focus
    ? {
        entityId: focus.entityId,
        fromCaseChange: Boolean(focus.fromCaseChange),
        label: focus.label || "",
        timepointIds: [...(focus.timepointIds || [])],
        relationIds: [...(focus.relationIds || [])],
        evidenceTimepointIds: Array.isArray(focus.evidenceTimepointIds)
          ? [...focus.evidenceTimepointIds]
          : null,
        evidenceRelationIds: Array.isArray(focus.evidenceRelationIds)
          ? [...focus.evidenceRelationIds]
          : null,
        quotes: Array.isArray(focus.quotes) ? [...focus.quotes] : [],
      }
    : null;
  if (focus) {
    sidebarRelationFilter.value = { kind: "event", ids: focus.relationIds.map(String) };
    if (focus.fromCaseChange) {
      for (const id of new Set(focus.relationIds)) void loadRelationDetails(id);
    }
  } else if (sidebarRelationFilter.value?.kind === "event") sidebarRelationFilter.value = null;
}
const evolutionFocusedId = computed(
  () =>
    (canvasState.value?.evolutionViewState ?? canvasState.value?.sansiViewState)?.focusedId ??
    canvasState.value?.selectedId ??
    null,
);
const evolutionFocusEntities = computed(() => {
  const titles = new Map((data.value?.entities || []).map((entity) => [Number(entity.id), entity.title]));
  return (evolutionFocusIds.value || []).map((id) => ({ id, title: titles.get(id) || t('app.institution', { id }) }));
});

/**
 * 在机构沿革多选聚焦列表中切换当前展示详情的机构，并清理遗留的跨机构原文面板。
 * @param {number|string} id 目标机构实体 ID
 */
function showFocusedEntity(id) {
  if (!evolutionFocusIds.value?.includes(Number(id))) return;
  sourceRequest.value = null;
  canvasRef.value?.focusEvolutionEntity?.(Number(id), { preserve: true });
}

let versionTimer = null;
let applicationDisposed = false;
let panelResizeObserver = null;

/**
 * 按当前视口缩放比计算修订侧栏与画布舞台的对齐几何变量。
 */
function updateRevisionPanelGeometry() {
  const shell = applicationShellRef.value;
  if (!shell) return;
  const width = shell.clientWidth;
  const height = shell.clientHeight;
  if (!width || !height) return;
  const { scale, offsetX, offsetY } = fitDesignCanvas(width, height);
  const controls = COMPACT_HEADER_LAYOUT;
  const controlScale = scale * controls.settingsScale;
  const controlWidth = (leftSettings.value.width ?? controls.controlWidth * controls.settingsScale) * scale;
  hierarchyEditorStyle.value = {
    right: `${width - offsetX - (leftSettings.value.x ?? controls.reparentControlX) * scale - controlWidth}px`,
    top: `${offsetY + leftSettings.value.y * scale}px`,
    "--editor-control-width": `${controlWidth}px`,
    "--editor-control-height": `${controls.settingsHeight * controlScale}px`,
    "--editor-control-font": `${controls.settingsFontSize * controlScale}px`,
    "--editor-panel-top": `${(controls.settingsHeight * controls.settingsScale + 6) * scale}px`,
    "--editor-panel-max-height": `${Math.max(120, height - offsetY - 116 * scale - 20)}px`,
  };
}

watch(leftSettings, () => updateRevisionPanelGeometry());
watch([sourceSidebarCollapsed, () => canvasState.value?.viewMode], updateRevisionPanelGeometry);
const activeCanvas = computed(() => viewComponents[canvasState.value?.viewMode] || viewComponents.hierarchy);

/**
 * 接收主画布上报的导航状态快照并压入本地撤回栈，同时更新侧栏几何。
 * @param {object} state 画布导航状态快照
 * @param {object} [options] 历史记录合并选项
 */
function handleCanvasStateChange(state, options) {
  navigation.accept(state, options);
  updateRevisionPanelGeometry();
}

/**
 * 执行一步画布浏览状态撤回并驱动画布恢复至上一快照。
 */
function undoCanvasNavigation() {
  if (revisionBusy.value || !canvasRef.value) return;
  navigation.undo((state) => canvasRef.value.restoreCanvasState(state));
}

/**
 * 处理画布实体或关系选中变更，按需触发词条详情与关系详情异步补全。
 * @param {object|null} selection 当前选中事实描述对象
 */
function handleSelectionChange(selection) {
  selectedFact.value = selection;
  if (selection?.entityId != null) void loadEntityDetails(selection.entityId);
  (selection?.relatedEntityIds || []).forEach((entityId) => void loadEntityDetails(entityId));
  if (selection?.kind === "relation" && selection.entityId != null) {
    cbdbEntityIds.value = [...new Set([...(selection.relatedEntityIds || []), selection.entityId].map(Number))];
  } else if (!selection && activeDetailEntityId.value != null) {
    cbdbEntityIds.value = [activeDetailEntityId.value];
  }
  const relationIds = selectionRelationIds(selection);
  if (relationIds.length) sidebarRelationFilter.value = { kind: "relation", ids: relationIds };
  else if (sidebarRelationFilter.value?.kind === "relation") sidebarRelationFilter.value = null;
  relationIds.forEach((relationId) => {
    void loadRelationDetails(relationId);
    const relation = (baseData.value?.timelineRelations || []).find(
      (row) => String(row.id) === String(relationId),
    );
    const pointIds = new Set([relation?.subject_id, relation?.object_id].filter((id) => id != null).map(String));
    for (const bucket of [baseData.value?.timepoints, baseData.value?.preSongTimepoints]) {
      for (const [entityId, points] of Object.entries(bucket || {})) {
        if (points.some((point) => pointIds.has(String(point.id)))) void loadEntityDetails(entityId);
      }
    }
  });
  if (editMode.value && selection && !connectionMode.value) {
    revisionDrawer.value = "";
  }
  if (!editMode.value || !connectionMode.value || selection?.kind !== "timepoint") return;
  if (!connectSource.value) {
    connectSource.value = selection;
    connectTarget.value = null;
    return;
  }
  if (String(connectSource.value.id) === String(selection.id)) return;
  connectTarget.value = selection;
}

/**
 * 同步当前左栏详情区正在查看的实体 ID 并按需预取其词条详情。
 * @param {number|string|null} entityId 详情面板聚焦实体 ID
 */
function handleDetailEntityChange(entityId) {
  activeDetailEntityId.value =
    entityId !== null && entityId !== undefined && entityId !== "" && Number.isFinite(Number(entityId))
      ? Number(entityId)
      : null;
  if (activeDetailEntityId.value != null) void loadEntityDetails(activeDetailEntityId.value);
  cbdbEntityIds.value = activeDetailEntityId.value != null ? [activeDetailEntityId.value] : [];
}

watch(
  [evolutionFocusIds, dataVersion],
  ([ids]) => {
    if (ids) ids.forEach((id) => void loadEntityDetails(id));
  },
  { immediate: true },
);

onMounted(async () => {
  updateRevisionPanelGeometry();
  panelResizeObserver = new ResizeObserver(updateRevisionPanelGeometry);
  if (applicationShellRef.value) panelResizeObserver.observe(applicationShellRef.value);
  const revisionReady = refreshRevision().catch((reason) => {
    revisionError.value = t('app.versionError', { error: reason.message });
  });
  await refreshData(true, { beforeFirstPaint: revisionReady });
  if (applicationDisposed) return;
  try {
    await loadCommits();
  } catch (reason) {
    revisionError.value = t('app.versionError', { error: reason.message });
  }
  if (!applicationDisposed) versionTimer = window.setInterval(refreshData, 30000);
});

onBeforeUnmount(() => {
  applicationDisposed = true;
  disposeData();
  if (versionTimer != null) window.clearInterval(versionTimer);
  panelResizeObserver?.disconnect();
});
</script>

<style scoped>
.application-shell { position: relative; width: 100%; height: 100%; overflow: hidden; overflow: clip; }
.language-select { position: absolute; inset: 4px 4px auto auto; z-index: 12; max-width: 76px; padding: 2px 4px; border: 1px solid #c4b9a5; border-radius: 3px; color: var(--ink-2); background: var(--paper, #fbfaf7); font: inherit; font-size: 12px; line-height: 1.3; }
.loading { width: 100%; height: 100%; display: grid; place-items: center; color: var(--ink-2); letter-spacing: 4px; }
</style>
