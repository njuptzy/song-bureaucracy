<template>
  <main ref="applicationShellRef" class="application-shell">
    <ApplicationBoundary>
    <component :is="activeCanvas"
      v-if="data"
      ref="canvasRef"
      :data="data"
      :data-version="dataVersion"
      :draft-version="draftVersion"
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
      @details-request="(request) => request.entityIds.forEach((id) => void loadEntityDetails(id))"
      @detail-entity-change="handleDetailEntityChange"
      @global-undo="undoCanvasNavigation"
    >
      <template #source-sidebar><SourceEvidenceSidebar :model-context="modelContext" @model-result="modelResult = $event" :request="sourceRequest" :cbdb-entity-ids="sidebarEntityIds" :focus-entities="evolutionFocusEntities" :focused-id="evolutionFocusedId" @focus-entity="showFocusedEntity" :revision-state="revisionState" :revision-busy="revisionBusy" :revision-error="revisionError" :revision-commits="commits" @entity-delete="addOperation" @relation-save="addRelationOperation" @relation-workspace="workspaceAction" @relation-remove="removeGroup" @relation-commit="commitRelationDraft" @relation-history="loadRelationHistory" @relation-restore="restoreVersion" :relation-data="data" :relation-entity-ids="relationEntityIds" :width="sourceSidebarWidth" @width-change="sourceSidebarWidth = $event" @collapse-change="sourceSidebarCollapsed = $event" /></template>
    </component>
    <div v-else class="loading">{{ loadError || "正在读取职官数据…" }}</div>
    </ApplicationBoundary>
    <HierarchyRelationEditor v-if="data && canvasReady && (canvasState?.viewMode || 'hierarchy') === 'hierarchy' && leftSettings.visible"
      :style="hierarchyEditorStyle"
      :enabled="hierarchyReparentEnabled" :proposal="hierarchyProposal" :dragging="hierarchyDragging"
      :error="hierarchyReparentError || revisionError" :busy="revisionBusy"
      :entity-options="hierarchyParentOptions" :candidates="hierarchyCandidates"
      :state="revisionState" :commits="commits"
      @toggle="toggleHierarchyReparent" @choose-parent="chooseHierarchyParent"
      @choose-relation="chooseHierarchyRelation" @preview="previewHierarchyReparent"
      @cancel="clearHierarchyProposal" @commit="commitDraft" @restore="restoreVersion"
      @workspace-action="workspaceAction" @remove-group="removeGroup" @history="loadHierarchyHistory"
    />
  </main>
</template>

<script setup>
/**
 * 顶层应用壳层组件：统筹核心官制数据加载、人工修订草稿工作区、层级拖拽改隶预览、原文检索侧栏与主设计画布协同。
 */
import ApplicationBoundary from "./app/ApplicationBoundary.vue";
import { fitDesignCanvas } from "./layout/design_canvas.js";
import { COMPACT_HEADER_LAYOUT } from "./layout/hierarchy_animation.js";
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from "vue";
import { useApplicationData } from "./app/use_application_data.js";
import { useRevisionWorkspace } from "./app/use_revision_workspace.js";
import { createNavigationStore } from "./state/navigation_store.js";
import { readCanvasRoute, initialCanvasRouteState } from "./state/route.js";
import { readSourceSidebarWidth, writeSourceSidebarWidth } from "./state/preferences.js";
import SourceEvidenceSidebar from "./components/SourceEvidenceSidebar.vue";
import { focusIdsFromCanvas } from "./layout/multi_focus_panels.js";
import { createViewComponents } from "./app/view_registry.js";
import HierarchyRelationEditor from "./components/HierarchyRelationEditor.vue";
import { readCanvasState } from "./state/canvas_state.js";
import { revisionRequest } from "./state/revision_api.js";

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
const sidebarEntityIds = computed(() => evolutionFocusIds.value ?? cbdbEntityIds.value);
const evolutionFocusedId = computed(
  () =>
    (canvasState.value?.evolutionViewState ?? canvasState.value?.sansiViewState)?.focusedId ??
    canvasState.value?.selectedId ??
    null,
);
const evolutionFocusEntities = computed(() => {
  const titles = new Map((data.value?.entities || []).map((entity) => [Number(entity.id), entity.title]));
  return (evolutionFocusIds.value || []).map((id) => ({ id, title: titles.get(id) || `机构 ${id}` }));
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
  const relationIds = [
    ...new Set(
      [
        ...(selection?.kind === "relation" ? [selection.id] : []),
        ...(selection?.item?.evidenceKeys || []).map((key) => /^R(\d+)$/.exec(String(key))?.[1]),
      ].filter(Boolean),
    ),
  ];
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
  const revisionReady = revisionRequest("/api/revisions/draft/preview")
    .then((preview) => {
      revisionPreview.value = preview;
      revisionState.value = preview.state;
    })
    .catch((reason) => {
      revisionError.value = `版本工作区加载失败：${reason.message}`;
    });
  await refreshData(true, { beforeFirstPaint: revisionReady });
  try {
    await loadCommits();
  } catch (reason) {
    revisionError.value = `版本工作区加载失败：${reason.message}`;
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
.application-shell { position: relative; width: 100%; height: 100%; overflow: hidden; }
.loading { width: 100%; height: 100%; display: grid; place-items: center; color: var(--ink-2); letter-spacing: 4px; }
</style>
