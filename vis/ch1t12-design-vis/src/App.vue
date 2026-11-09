<template>
  <main ref="applicationShellRef" class="application-shell">
    <CoarseTimelineCanvas
      v-if="data && isEvolutionView"
      ref="canvasRef"
      :data="data"
      :initial-state="canvasState"
      :edit-mode="editMode"
      :source-panel-open="!sourceSidebarCollapsed"
      :source-panel-width="sourceSidebarWidth"
      :drawer="revisionDrawer"
      :global-undo-available="Boolean(!revisionBusy && navigationHistory.length)"
      @state-change="handleCanvasStateChange"
      @relation-entity-ids="relationEntityIds = $event"
      @selection-change="handleSelectionChange"
      @details-request="(request) => request.entityIds.forEach((id) => void loadEntityDetails(id))"
      @detail-entity-change="handleDetailEntityChange"
      @global-undo="undoCanvasNavigation"
      @layout-change="updateResizablePanel"
      @edit-field="editTimelineField"
      @toggle-edit="toggleEditMode"
      @toggle-drawer="toggleDrawer"
    >
      <template #source-sidebar><SourceEvidenceSidebar :model-context="isEvolutionView ? null : modelContext" @model-result="modelResult = $event" :request="sourceRequest" :cbdb-entity-ids="sidebarEntityIds" :focus-entities="sansiFocusEntities" :focused-id="sansiFocusedId" @focus-entity="showFocusedEntity" :revision-state="revisionState" :revision-busy="revisionBusy" :revision-error="revisionError" :revision-commits="commits" @entity-delete="addOperation" @relation-save="addRelationOperation" @relation-workspace="workspaceAction" @relation-remove="removeGroup" @relation-commit="commitRelationDraft" @relation-history="loadRelationHistory" @relation-restore="restoreVersion" :relation-data="data" :relation-entity-ids="relationEntityIds" :width="sourceSidebarWidth" @width-change="sourceSidebarWidth = $event" @collapse-change="sourceSidebarCollapsed = $event" /></template>
    </CoarseTimelineCanvas>
    <DesignTemplateCanvas
      v-else-if="data"
      ref="canvasRef"
      :data="data"
      :data-version="dataVersion"
      :draft-version="draftVersion"
      :model-result="modelResult"
      @model-context="modelContext = $event"
      :initial-state="canvasState"
      :revision-panel-active="revisionPanelVisible || editMode"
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
      <template #source-sidebar><SourceEvidenceSidebar :model-context="isEvolutionView ? null : modelContext" @model-result="modelResult = $event" :request="sourceRequest" :cbdb-entity-ids="sidebarEntityIds" :focus-entities="sansiFocusEntities" :focused-id="sansiFocusedId" @focus-entity="showFocusedEntity" :revision-state="revisionState" :revision-busy="revisionBusy" :revision-error="revisionError" :revision-commits="commits" @entity-delete="addOperation" @relation-save="addRelationOperation" @relation-workspace="workspaceAction" @relation-remove="removeGroup" @relation-commit="commitRelationDraft" @relation-history="loadRelationHistory" @relation-restore="restoreVersion" :relation-data="data" :relation-entity-ids="relationEntityIds" :width="sourceSidebarWidth" @width-change="sourceSidebarWidth = $event" @collapse-change="sourceSidebarCollapsed = $event" /></template>
    </DesignTemplateCanvas>
    <div v-else class="loading">{{ loadError || "正在读取职官数据…" }}</div>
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
    <RevisionWorkspace
      v-if="baseData && isEvolutionView"
      :edit-mode="editMode"
      :drawer="revisionDrawer"
      :state="revisionState"
      :commits="commits"
      :selection="selectedFact"
      :data="data"
      :busy="revisionBusy"
      :error="revisionError"
      :connection-mode="connectionMode"
      :connect-source="connectSource"
      :connect-target="connectTarget"
      :panel-style="revisionPanelStyle"
      :hide-toolbar="true"
      :focus-field="revisionFocus"
      @toggle-edit="toggleEditMode"
      @toggle-drawer="toggleDrawer"
      @clear-selection="selectedFact = null"
      @add-operation="addOperation"
      @locate-timepoint="locateTimepoint"
      @workspace-action="workspaceAction"
      @remove-group="removeGroup"
      @commit="commitDraft"
      @restore="restoreVersion"
      @delete-commit="deleteCommit"
      @toggle-connect="toggleConnectionMode"
      @cancel-connect="cancelConnection"
      @add-connection="addConnection"
    />
  </main>
</template>

<script setup>
import {fitDesignCanvas} from './utils/design_canvas.js';
import { COMPACT_HEADER_LAYOUT } from './utils/hierarchy_animation.js';
import { computed, onBeforeUnmount, onMounted, provide, ref, shallowRef, toRaw, watch } from "vue";
import { inheritNavigationDataIdentity } from "./utils/navigation_data_identity.js";
import SourceEvidenceSidebar from './components/SourceEvidenceSidebar.vue';
import { focusIdsFromCanvas } from "./utils/multi_focus_panels.js";
import { clampSourceSidebarWidth, SOURCE_SIDEBAR_DEFAULT_WIDTH } from './utils/source_sidebar_layout.js';
const sourceSidebarWidth = ref((() => {
  try { const saved = localStorage.getItem('song-source-sidebar-width-v1'); return saved === null ? SOURCE_SIDEBAR_DEFAULT_WIDTH : clampSourceSidebarWidth(Number(saved)); }
  catch { return SOURCE_SIDEBAR_DEFAULT_WIDTH; }
})());
watch(sourceSidebarWidth, width => { try { localStorage.setItem('song-source-sidebar-width-v1', String(width)); } catch {} });
const sourceRequest = shallowRef(null);
const modelContext = shallowRef(null);
const modelResult = shallowRef(null);
// 右栏 CBDB 任官记录对应的实体：选中机构/官职时为它；选中关系时为关系两端
const cbdbEntityIds = shallowRef([]);
const sourceSidebarCollapsed = ref(true);
const canvasReady = ref(false);
function openSourceReference(request) { sourceRequest.value = request; }
provide('open-source-reference', openSourceReference);
import DesignTemplateCanvas from "./components/DesignTemplateCanvas.vue";
import CoarseTimelineCanvas from "./components/CoarseTimelineCanvas.vue";
import RevisionWorkspace from "./components/RevisionWorkspace.vue";
import HierarchyRelationEditor from "./components/HierarchyRelationEditor.vue";
import { readCanvasState, writeCanvasState } from "./utils/canvas_state";
import { filterSongData } from "./utils/song_scope";
import { applyRevisionPreview } from "./utils/revision_patch";
import { revisionDelete, revisionPost, revisionRequest } from "./utils/revision_api";

const baseData = ref(null);
const data = ref(null);
const relationEntityIds = ref([]);
const dataVersion = ref("");
const loadError = ref("");
const initialCanvasState = readCanvasState();
const routeQuery = new URLSearchParams(window.location.search);
const routeEntity = Number(routeQuery.get("entity"));
// ?view=sansi：三司图视图，借层级视图的画板与左栏，主区盖三司沿革图（见 DesignTemplateCanvas）
const routeView = routeQuery.get("view");
const canvasState = ref(["evolution", "sansi"].includes(routeView)
  ? { ...initialCanvasState, viewMode: "hierarchy", ...(routeEntity > 0 ? { selectedId: routeEntity } : {}) }
  : initialCanvasState);
// 官职 timeline 的进入、内部换对象、返回及撤回都同步 URL，避免刷新回到旧机构。
watch(canvasState, (state, previous) => {
  if (state?.viewMode !== "evolution" && previous?.viewMode !== "evolution") return;
  const url = new URL(window.location.href);
  url.searchParams.set("view", state.sansiView ? "sansi" : state.viewMode);
  const id = state.sansiView ? state.sansiEntityId : state.selectedId;
  if (id != null) url.searchParams.set("entity", String(id));
  else url.searchParams.delete("entity");
  url.searchParams.delete("case");
  url.searchParams.delete("org");
  window.history.replaceState(window.history.state, "", url);
});
const sansiFocusIds = computed(() => focusIdsFromCanvas(canvasState.value));
const sidebarEntityIds = computed(() => sansiFocusIds.value ?? cbdbEntityIds.value);
const sansiFocusedId = computed(() => canvasState.value?.sansiViewState?.focusedId ?? canvasState.value?.selectedId ?? null);
const sansiFocusEntities = computed(() => {
  const titles = new Map((data.value?.entities || []).map(entity => [Number(entity.id), entity.title]));
  return (sansiFocusIds.value || []).map(id => ({ id, title: titles.get(id) || `机构 ${id}` }));
});
function showFocusedEntity(id) {
  if (!sansiFocusIds.value?.includes(Number(id))) return;
  sourceRequest.value = null; // Do not leave another institution's source open after switching details.
  canvasRef.value?.focusSansiEntity?.(Number(id), { preserve: true });
}
const revisionState = ref(null);
// 草稿的版本（含撤回、重做位置）：变了就让沿革图重新取“正式库 + 草稿”的预览数据
const draftVersion = computed(() => {
  const draft = revisionState.value?.draft;
  return draft?.group_count ? `${draft.cursor}:${(draft.groups || []).map(group => group.group_id).join(",")}` : "";
});
const revisionPreview = ref(null);
const revisionDrawer = ref("");
const revisionFocus=ref(null);
function editTimelineField(field){editMode.value=true;revisionDrawer.value='';revisionFocus.value={field,nonce:Date.now()};}
const revisionError = ref("");
const revisionBusy = ref(false);
const editMode = ref(false);
const selectedFact = ref(null);
const commits = ref([]);
const hierarchyReparentEnabled = ref(false);
const hierarchyDragging = ref(false);
// “调整上下级”按钮在左栏“设置”块内：位置随机构分类折叠变化，左栏或设置块折起时隐藏（由画布告知）
const leftSettings = ref({ visible: true, y: COMPACT_HEADER_LAYOUT.settingsY });
const hierarchyProposal = ref(null);
const hierarchyCandidates = ref([]);
const hierarchyReparentError = ref("");
let hierarchyPendingDrop = null;
const hierarchyParentOptions = computed(() => (data.value?.entities || [])
  .filter(entity => entity.type === "机构" && entity.id !== canvasState.value?.selectedId)
  .map(({ id, title }) => ({ id, title })));
function clearHierarchyProposal() {
  hierarchyProposal.value = null; hierarchyCandidates.value = [];
  hierarchyReparentError.value = ""; hierarchyPendingDrop = null;
}
async function loadHierarchyHistory() {
  try { await loadCommits(); } catch (error) { revisionError.value = error.message; }
}
async function toggleHierarchyReparent() {
  hierarchyReparentEnabled.value = !hierarchyReparentEnabled.value;
  clearHierarchyProposal();
  if (hierarchyReparentEnabled.value) {
    try { await refreshRevision(); await loadCommits(); }
    catch (error) { revisionError.value = error.message; }
  }
}
function handleHierarchyReparent(result) {
  hierarchyProposal.value = result.proposal || null;
  hierarchyCandidates.value = (result.candidates || []).map(candidate => ({ ...candidate,
    oldParentTitle: data.value.entities.find(entity => entity.id === candidate.oldParentId)?.title || candidate.oldParentId,
  }));
  hierarchyReparentError.value = result.error || "";
  hierarchyPendingDrop = result.error ? result : null;
}
function chooseHierarchyParent(id) { canvasRef.value?.proposeHierarchyReparent?.(Number(id)); }
function chooseHierarchyRelation(id) {
  const pending = hierarchyPendingDrop;
  if (pending) canvasRef.value?.proposeHierarchyReparent?.(pending.parentId, Number(id), pending.childId);
}
async function previewHierarchyReparent({ reason, quotation, citation }) {
  const proposal = hierarchyProposal.value;
  if (!proposal || revisionBusy.value) return;
  // 提交前重新检查当前截面，避免面板打开后切换年份造成过期操作。
  const fresh = canvasRef.value?.proposeHierarchyReparent?.(proposal.parentId, proposal.relationId, proposal.childId);
  if (!fresh) return;
  if (JSON.stringify(fresh) !== JSON.stringify(proposal)) {
    hierarchyReparentError.value = "截面或关系已变化，请重新确认预览。"; return;
  }
  try {
    await runRevisionAction(async () => {
      await loadEntityDetails(proposal.childId);
      const existing = data.value.citations?.[`R${proposal.relationId}`] || [];
      const evidence = quotation?.trim() || citation?.trim()
        ? [{ mode: "new", quotation: quotation?.trim() || "", citation: citation?.trim() || "" }]
        : existing.filter(row => row.id != null).map(row => ({ mode: "existing", citation_id: row.id }));
      const result = await revisionPost("/api/revisions/draft/operations", {
        label: `${proposal.childTitle}：${proposal.oldParentTitle} → ${proposal.parentTitle}`,
        reason: reason?.trim() || "", operations: [{ action: "update", target_table: "Relationships",
          target_id: proposal.relationId, after: { subject_id: proposal.subjectTimepointId }, evidence }],
      });
      revisionPreview.value = result.preview;
      revisionState.value = result.preview.state;
      applyPreview(result.preview);
      clearHierarchyProposal();
    });
  } catch { /* 显示修订错误，保留表单供核对。 */ }
}
watch(() => JSON.stringify([canvasState.value?.viewMode, canvasState.value?.selectedRange,
  canvasState.value?.intraYearMoment]), clearHierarchyProposal);
// 全局撤回记录界面导航，不调用修订工作区的数据库撤回接口。
const navigationHistory = ref([]);
const canvasRef = ref(null);
let canvasStateEventSeen = false;
let pendingNavigationRestoreSignature = "";
const NAVIGATION_HISTORY_LIMIT = 100;
const connectionMode = ref(false);
const connectSource = ref(null);
const connectTarget = ref(null);
const applicationShellRef = ref(null);
const revisionPanelStyle = ref({});
const hierarchyEditorStyle = ref({});
let versionTimer = null;
let panelResizeObserver = null;
let activeDetailEntityId = null;
const loadedDetailEntityIds = new Set();
const pendingDetailRequests = new Map();
const loadedDetailRelationIds = new Set();
const pendingRelationDetailRequests = new Map();


let REVISION_PANEL_BOUNDS = { x: 1401, y: 521.485, width: 507, height: 300 };

function updateResizablePanel(bounds){REVISION_PANEL_BOUNDS=bounds;updateRevisionPanelGeometry();}
function updateRevisionPanelGeometry() {
  const shell = applicationShellRef.value;
  if (!shell) return;
  const width = shell.clientWidth;
  const height = shell.clientHeight;
  if (!width || !height) return;
  const {scale,offsetX,offsetY}=fitDesignCanvas(width,height);
  // 调整上下级只在层级视图出现，跟随层级画板的细长标题栏布局。
  const controls = COMPACT_HEADER_LAYOUT;
  const controlScale = scale * controls.settingsScale;
  const controlWidth = (leftSettings.value.width ?? controls.controlWidth * controls.settingsScale) * scale;
  hierarchyEditorStyle.value = {
    right: `${width - offsetX - (leftSettings.value.x ?? controls.reparentControlX) * scale - controlWidth}px`,
    top: `${offsetY + leftSettings.value.y * scale}px`,
    '--editor-control-width': `${controlWidth}px`,
    '--editor-control-height': `${controls.settingsHeight * controlScale}px`,
    '--editor-control-font': `${controls.settingsFontSize * controlScale}px`,
    // 面板展开在按钮正下方
    '--editor-panel-top': `${(controls.settingsHeight * controls.settingsScale + 6) * scale}px`,
    '--editor-panel-max-height': `${Math.max(120, height - offsetY - 116 * scale - 20)}px`,
  };
  revisionPanelStyle.value = {
    display: REVISION_PANEL_BOUNDS.collapsed ? "none" : undefined,
    "--revision-panel-left": `${offsetX + REVISION_PANEL_BOUNDS.x * scale}px`,
    "--revision-panel-top": `${offsetY + REVISION_PANEL_BOUNDS.y * scale}px`,
    "--revision-panel-width": `${REVISION_PANEL_BOUNDS.width}px`,
    "--revision-panel-height": `${REVISION_PANEL_BOUNDS.height}px`,
    "--revision-panel-scale": scale,
  };
}

watch(leftSettings, () => updateRevisionPanelGeometry());
watch([sourceSidebarCollapsed, () => canvasState.value?.viewMode], updateRevisionPanelGeometry);
const isEvolutionView = computed(() => canvasState.value?.viewMode === "evolution");
const revisionPanelVisible = computed(() => {
  if (!isEvolutionView.value) return false;
  if (revisionDrawer.value) return true;
  if (!editMode.value) return false;
  if (connectionMode.value) return Boolean(connectSource.value && connectTarget.value);
  return Boolean(selectedFact.value);
});

function handleCanvasStateChange(state, { replace = false } = {}) {
  const nextState = state || {};
  const nextSignature = JSON.stringify(nextState);
  const previousState = canvasState.value;
  const previousSignature = previousState ? JSON.stringify(previousState) : "";

  // 撤回直接恢复同一个画布实例；恢复后的第一次同步不能再次入栈。
  if (pendingNavigationRestoreSignature) {
    pendingNavigationRestoreSignature = "";
    canvasStateEventSeen = true;
    canvasState.value = nextState;
    writeCanvasState(nextState);
    updateRevisionPanelGeometry();
    return;
  }

  // 首次挂载只建立当前状态，不生成一条“撤回到空状态”的记录。
  if (!canvasStateEventSeen) {
    canvasStateEventSeen = true;
    canvasState.value = nextState;
    writeCanvasState(nextState);
    updateRevisionPanelGeometry();
    return;
  }

  if (previousState && nextSignature !== previousSignature && !replace) {
    navigationHistory.value = [
      ...navigationHistory.value,
      JSON.parse(JSON.stringify(previousState)),
    ].slice(-NAVIGATION_HISTORY_LIMIT);
  }
  canvasState.value = nextState;
  writeCanvasState(nextState);
  updateRevisionPanelGeometry();
}

function undoCanvasNavigation() {
  if (revisionBusy.value || !navigationHistory.value.length || !canvasRef.value) return;
  const previousState = navigationHistory.value.at(-1);
  navigationHistory.value = navigationHistory.value.slice(0, -1);
  pendingNavigationRestoreSignature = JSON.stringify(previousState);
  const restoredState = JSON.parse(JSON.stringify(previousState));
  canvasRef.value.restoreCanvasState(restoredState);
  canvasState.value = restoredState;
  writeCanvasState(restoredState);
}

function handleSelectionChange(selection) {
  selectedFact.value = selection;
  if (selection?.entityId != null) void loadEntityDetails(selection.entityId);
  (selection?.relatedEntityIds || []).forEach((entityId) => void loadEntityDetails(entityId));
  if (selection?.kind === "relation" && selection.entityId != null) {
    cbdbEntityIds.value = [...new Set([...(selection.relatedEntityIds || []), selection.entityId].map(Number))];
  } else if (!selection && activeDetailEntityId != null) {
    cbdbEntityIds.value = [activeDetailEntityId];
  }
  const relationIds = [...new Set([
    ...(selection?.kind === "relation" ? [selection.id] : []),
    ...(selection?.item?.evidenceKeys || []).map((key) => /^R(\d+)$/.exec(String(key))?.[1]),
  ].filter(Boolean))];
  relationIds.forEach((relationId) => {
    void loadRelationDetails(relationId);
    const relation = (baseData.value?.timelineRelations || []).find(row => String(row.id) === String(relationId));
    const pointIds = new Set([relation?.subject_id, relation?.object_id].filter(id => id != null).map(String));
    for (const bucket of [baseData.value?.timepoints, baseData.value?.preSongTimepoints]) {
      for (const [entityId, points] of Object.entries(bucket || {})) {
        if (points.some(point => pointIds.has(String(point.id)))) void loadEntityDetails(entityId);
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

function handleDetailEntityChange(entityId) {
  activeDetailEntityId = entityId !== null
    && entityId !== undefined
    && entityId !== ""
    && Number.isFinite(Number(entityId))
    ? Number(entityId)
    : null;
  if (activeDetailEntityId != null) void loadEntityDetails(activeDetailEntityId);
  cbdbEntityIds.value = activeDetailEntityId != null ? [activeDetailEntityId] : [];
}

// Load every selected institution, so relationship/CBDB panels follow the set,
// not just the last institution whose details happen to be open.
watch([sansiFocusIds, dataVersion], ([ids]) => {
  if (ids) ids.forEach(id => void loadEntityDetails(id));
}, { immediate: true });

const DESIGN_ASSET_VERSION = encodeURIComponent(__APP_BUILD_ID__);

function versionedDesignAsset(path) {
  return `${path}?v=${DESIGN_ASSET_VERSION}`;
}

function warmInitialDesignAssets() {
  const urls = [
    versionedDesignAsset("/api/design/hierarchy.svg"),
    versionedDesignAsset("/api/design/fzqing.ttf"),
  ];
  return Promise.allSettled(urls.map(async (url) => {
    const response = await fetch(url, { cache: "force-cache" });
    if (response.ok) await response.arrayBuffer();
  }));
}

async function fetchJson(url, cache = "default") {
  const response = await fetch(url, { cache });
  if (!response.ok) {
    let detail = "";
    try {
      const body = await response.json();
      if (body?.error) detail = `：${body.error}`;
    } catch { /* non-JSON body */ }
    throw new Error(`HTTP ${response.status}${detail}`);
  }
  return response.json();
}

function applyPreview(preview = revisionPreview.value) {
  if (!baseData.value) return;
  data.value = preview?.state?.draft?.group_count
    ? applyRevisionPreview(baseData.value, preview)
    : baseData.value;
}

function mergeEntityDetails(target, details) {
  const entityId = String(details.entityId);
  const quotations = details.timepointQuotations || {};
  const timepoints = { ...(target.timepoints || {}) };
  if (timepoints[entityId]) {
    timepoints[entityId] = timepoints[entityId].map((item) => ({
      ...item,
      ...(Object.prototype.hasOwnProperty.call(quotations, item.id)
        ? { quotation: quotations[item.id] }
        : {}),
    }));
  }
  const relationQuotations = details.relationQuotations || {};
  const changeRelations = (target.changeRelations || []).map((relation) => ({
    ...relation,
    ...(Object.prototype.hasOwnProperty.call(relationQuotations, relation.id)
      ? { quotation: relationQuotations[relation.id] }
      : {}),
  }));
  const timelineRelations = (target.timelineRelations || []).map((relation) => ({
    ...relation,
    ...(Object.prototype.hasOwnProperty.call(relationQuotations, relation.id)
      ? { quotation: relationQuotations[relation.id] }
      : {}),
  }));
  return inheritNavigationDataIdentity(toRaw(target), {
    ...target,
    detailUpdateEntityId: Number(details.entityId),
    entityDetailStatus: { ...(target.entityDetailStatus || {}), [entityId]: "loaded" },
    timepoints,
    changeRelations,
    timelineRelations,
    citations: { ...(target.citations || {}), ...(details.citations || {}) },
    dictionary: { ...(target.dictionary || {}), ...(details.dictionary || {}) },
    entityDictionarySources: {
      ...(target.entityDictionarySources || {}),
      ...(details.entityDictionarySources || {}),
    },
    entityProfiles: { ...(target.entityProfiles || {}), ...(details.entityProfiles || {}) },
  });
}

function mergeRelationDetails(target, details) {
  return inheritNavigationDataIdentity(toRaw(target), {
    ...target,
    relationshipSources: {
      ...(target.relationshipSources || {}),
      ...(details.relationshipSources || {}),
    },
  });
}

async function loadEntityDetails(entityId) {
  const numericId = Number(entityId);
  if (!baseData.value || !Number.isFinite(numericId) || loadedDetailEntityIds.has(numericId)) return;
  if (pendingDetailRequests.has(numericId)) return pendingDetailRequests.get(numericId);
  const requestVersion = dataVersion.value;
  const request = (async () => {
    try {
      const url = `/api/details/entity/${numericId}?v=${encodeURIComponent(requestVersion)}`;
      const details = await fetchJson(url, "no-store");
      if (!baseData.value || requestVersion !== dataVersion.value) return;
      baseData.value = mergeEntityDetails(baseData.value, details);
      loadedDetailEntityIds.add(numericId);
      applyPreview();
    } catch (reason) {
      revisionError.value = `词条详情加载失败：${reason.message}`;
      if (baseData.value && requestVersion === dataVersion.value) {
        baseData.value = inheritNavigationDataIdentity(toRaw(baseData.value), {
          ...baseData.value,
          detailUpdateEntityId: numericId,
          entityDetailStatus: { ...(baseData.value.entityDetailStatus || {}), [numericId]: "error" },
        });
        applyPreview();
      }
    } finally {
      pendingDetailRequests.delete(numericId);
    }
  })();
  pendingDetailRequests.set(numericId, request);
  return request;
}

async function loadRelationDetails(relationId) {
  const numericId = Number(relationId);
  if (!baseData.value || !Number.isFinite(numericId) || loadedDetailRelationIds.has(numericId)) return;
  if (pendingRelationDetailRequests.has(numericId)) return pendingRelationDetailRequests.get(numericId);
  const requestVersion = dataVersion.value;
  const request = (async () => {
    try {
      const url = `/api/details/relation/${numericId}?v=${encodeURIComponent(requestVersion)}`;
      const details = await fetchJson(url, "no-store");
      if (!baseData.value || requestVersion !== dataVersion.value) return;
      baseData.value = mergeRelationDetails(baseData.value, details);
      loadedDetailRelationIds.add(numericId);
      applyPreview();
    } catch (reason) {
      revisionError.value = `关系来源原文加载失败：${reason.message}`;
    } finally {
      pendingRelationDetailRequests.delete(numericId);
    }
  })();
  pendingRelationDetailRequests.set(numericId, request);
  return request;
}

async function refreshRevision() {
  revisionState.value = await revisionRequest("/api/revisions/state");
  revisionPreview.value = await revisionRequest("/api/revisions/draft/preview");
  revisionState.value = revisionPreview.value.state || revisionState.value;
  applyPreview();
}

async function refreshData(force = false, { beforeFirstPaint = null } = {}) {
  try {
    const { version } = await fetchJson("/api/version", "no-store");
    if (!force && version === dataVersion.value) return;
    if (!force && revisionState.value?.draft?.group_count) {
      await refreshRevision();
      return;
    }
    const dataUrl = `/data/song-bureaucracy-core.json?v=${encodeURIComponent(version)}`;
    // 首屏数据是唯一数据源，服务端本身也是 no-store：这里绝不能走 force-cache，
    // 否则浏览器里一旦存在同一 URL 的坏缓存（例如旧响应被写成 HTML），页面会永远加载失败。
    const loaded = filterSongData(await fetchJson(dataUrl, "no-store"));
    // 首屏：等修订草稿预览一并就绪再赋值，画布只渲染一次，不会先画正式库再跳成草稿版。
    if (beforeFirstPaint) await beforeFirstPaint;
    // 数据加载后才能区分官职 timeline 与机构沿革，保留机构既有入口。
    if (!baseData.value && routeView === "evolution") {
      const focusId = routeEntity > 0 ? routeEntity : canvasState.value?.selectedId;
      if (loaded.entities.some(entity => Number(entity.id) === Number(focusId) && entity.type === "官职")) {
        canvasState.value = { ...canvasState.value, viewMode: "evolution", sansiView: false,
          selectedId: Number(focusId), evolutionEntityIds: [Number(focusId)] };
      }
    }
    baseData.value = { ...loaded, entityDetailStatus: {} };
    dataVersion.value = version;
    loadedDetailEntityIds.clear();
    pendingDetailRequests.clear();
    loadedDetailRelationIds.clear();
    pendingRelationDetailRequests.clear();
    loadError.value = "";
    if (revisionState.value?.draft?.group_count) applyPreview();
    else data.value = baseData.value;
    if (activeDetailEntityId != null) void loadEntityDetails(activeDetailEntityId);
  } catch (reason) {
    loadError.value = `数据加载失败：${reason.message}`;
  }
}

async function loadCommits() {
  const payload = await revisionRequest("/api/revisions/commits");
  commits.value = payload.commits || [];
}

/** 从校订面板跳到某条来源时间点记录：交给 timeline 画布用定位框那套逻辑选中它。 */
function locateTimepoint(id){ canvasRef.value?.locateTimepoint?.(id); }

function toggleEditMode() {
  if (revisionState.value?.edit_locked) return;
  editMode.value = !editMode.value;
  revisionError.value = "";
  if (!editMode.value) cancelConnection();
}

async function toggleDrawer(name) {
  const opening = revisionDrawer.value !== name;
  revisionDrawer.value = opening ? name : "";
  revisionError.value = "";
  if (opening) {
    selectedFact.value = null;
    cancelConnection();
  }
  if (revisionDrawer.value === "history") {
    try { await loadCommits(); } catch (reason) { revisionError.value = reason.message; }
  }
}

async function runRevisionAction(callback) {
  revisionBusy.value = true;
  revisionError.value = "";
  try {
    return await callback();
  } catch (reason) {
    revisionError.value = reason.message;
    throw reason;
  } finally {
    revisionBusy.value = false;
  }
}

async function addRelationOperation(payload) {
  await addOperation(payload, { openDrawer: false });
}

async function loadRelationHistory() {
  try { await loadCommits(); } catch (reason) { revisionError.value = reason.message; }
}

async function addOperation(payload, { openDrawer = true } = {}) {
  try {
    const result = await runRevisionAction(() => revisionPost("/api/revisions/draft/operations", payload));
    revisionPreview.value = result.preview;
    revisionState.value = result.preview.state;
    applyPreview(result.preview);
    if (openDrawer) revisionDrawer.value = "workspace";
    selectedFact.value = null;
  } catch { /* error is displayed by runRevisionAction */ }
}

async function workspaceAction(action) {
  if (action === "discard" && !window.confirm("放弃当前工作区的全部修改？")) return;
  try {
    await runRevisionAction(() => revisionPost(`/api/revisions/draft/${action}`));
    await refreshRevision();
  } catch { /* displayed */ }
}

async function removeGroup(groupId) {
  try {
    await runRevisionAction(() => revisionDelete(`/api/revisions/draft/operations/${groupId}`));
    await refreshRevision();
  } catch { /* displayed */ }
}

async function commitRelationDraft(summary) {
  await commitDraft(summary, { openDrawer: false });
}

async function commitDraft(summary, { openDrawer = true } = {}) {
  try {
    await runRevisionAction(() => revisionPost("/api/revisions/commit", { summary }));
    revisionPreview.value = null;
    await refreshData(true);
    await Promise.all([refreshRevision(), loadCommits()]);
    if (openDrawer) revisionDrawer.value = "history";
    editMode.value = false;
    selectedFact.value = null;
    cancelConnection();
  } catch { /* displayed */ }
}

async function restoreVersion(targetHash) {
  if (!window.confirm("恢复会创建一条新的反向提交，已有历史不会删除。继续？")) return;
  try {
    const preview = await runRevisionAction(() => revisionPost("/api/revisions/restore-preview", { target_hash: targetHash }));
    if (!window.confirm(`将生成 ${preview.operation_count} 项反向操作。确认恢复？`)) return;
    await runRevisionAction(() => revisionPost("/api/revisions/restore", { target_hash: targetHash }));
    await refreshData(true);
    await Promise.all([refreshRevision(), loadCommits()]);
  } catch { /* displayed */ }
}

async function deleteCommit(commit) {
  const operationCount = Number(commit?.operation_count || 0);
  const confirmed = window.confirm(
    `删除“${commit?.summary || commit?.hash?.slice(0, 8)}”将撤销其 ${operationCount} 项数据库操作，`
    + "并永久移除这条历史。此操作只能依靠 latest-rollback 应急备份恢复。继续？",
  );
  if (!confirmed) return;
  try {
    await runRevisionAction(() => revisionDelete(`/api/revisions/commits/${commit.hash}`));
    revisionPreview.value = null;
    await refreshData(true);
    await Promise.all([refreshRevision(), loadCommits()]);
    selectedFact.value = null;
    cancelConnection();
  } catch { /* displayed */ }
}

function toggleConnectionMode() {
  connectionMode.value = !connectionMode.value;
  revisionDrawer.value = "";
  connectSource.value = null;
  connectTarget.value = null;
  selectedFact.value = null;
}

function cancelConnection() {
  connectionMode.value = false;
  connectSource.value = null;
  connectTarget.value = null;
}

async function addConnection(payload) {
  await addOperation(payload);
  if (!revisionError.value) cancelConnection();
}

onMounted(async () => {
  updateRevisionPanelGeometry();
  panelResizeObserver = new ResizeObserver(updateRevisionPanelGeometry);
  if (applicationShellRef.value) panelResizeObserver.observe(applicationShellRef.value);
  void warmInitialDesignAssets();
  // 修订草稿与正式数据并行读取；草稿读取失败时照常显示正式库。
  // preview 已包含同一次读取的工作区状态，避免额外请求争用修订锁。
  const revisionReady = revisionRequest("/api/revisions/draft/preview").then((preview) => {
    revisionPreview.value = preview;
    revisionState.value = preview.state;
  }).catch((reason) => {
    revisionError.value = `版本工作区加载失败：${reason.message}`;
  });
  await refreshData(true, { beforeFirstPaint: revisionReady });
  try {
    await loadCommits();
  } catch (reason) {
    revisionError.value = `版本工作区加载失败：${reason.message}`;
  }
  versionTimer = window.setInterval(refreshData, 30000);
});

onBeforeUnmount(() => {
  if (versionTimer != null) window.clearInterval(versionTimer);
  panelResizeObserver?.disconnect();
});
</script>

<style scoped>
.application-shell { position: relative; width: 100%; height: 100%; overflow: hidden; }
.loading { width: 100%; height: 100%; display: grid; place-items: center; color: var(--ink-2); letter-spacing: 4px; }
</style>
