import { t } from "../text/dict.js";
import { ref, shallowRef, toRaw } from "vue";
import { inheritNavigationDataIdentity } from "../state/persistence.js";
import { filterSongData } from "../domain/snapshot.js";
import { applyRevisionPreview, applyEvidencePatch } from "../domain/revision_patch.js";
import { revisionRequest } from "../state/services.js";

/**
 * 应用级官制核心数据、按需词条/关系详情补全与修订草稿叠加态管理组合式函数。
 */

/** Resolve URL intent only after data identifies the entity type. */
export function resolveInitialEvolutionState(state, route, entities) {
  const focusId = route.entityId > 0 ? route.entityId : state?.selectedId;
  if (route.view !== 'evolution' || !entities.some(entity => Number(entity.id) === Number(focusId) && entity.type === '官职')) return state;
  const next = { ...state, viewMode: 'hierarchy', institutionEvolutionView: false,
    selectedId: Number(focusId) };
  if ('sansiView' in next) next.sansiView = false;
  return next;
}

/** Versioned core and lazy evidence loading. Draft preview always wins over core. */
export function useApplicationData({revisionState, revisionPreview, revisionError, canvasState, route, activeDetailEntityId}) {
const baseData = shallowRef(null);
const data = shallowRef(null);
const dataVersion = ref('');
const loadError = ref('');
const loadedDetailEntityIds = new Set();
const pendingDetailRequests = new Map();
const loadedDetailRelationIds = new Set();
const pendingRelationDetailRequests = new Map();
let disposed = false;
let dataRequestGeneration = 0;
let revisionGeneration = 0;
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

// 人工与史官追加操作可能乱序返回。只认当前生效的组（撤销后可能另有可重做的组）。
function extendsDraft(previous, next) {
  const count = previous.draft.group_count;
  const active = previous.draft.groups?.slice(0, count) ?? [];
  return previous.head === next.head && next.draft.group_count > count &&
    active.length === count && active.every((group, i) =>
      group.group_id != null && group.group_id === next.draft.groups?.[i]?.group_id);
}

// 无参仅按当前补丁重算；显式传入的预览须完整，不能把缺失的写入结果误认成成功。
function applyPreview(preview, { fromRefresh = false } = {}) {
  if (disposed) return;
  if (arguments.length) {
    const count = preview?.state?.draft?.group_count;
    if (!Number.isInteger(count) || count < 0) throw new Error("Missing revision preview state");
    if (count && (!preview.patch || typeof preview.patch !== "object" || Array.isArray(preview.patch))) {
      throw new Error("Missing revision preview patch");
    }
    if (!fromRefresh && revisionState.value && !extendsDraft(revisionState.value, preview.state)) {
      return refreshRevision();
    }
  }
  const current = toRaw(preview ?? revisionPreview.value);
  const projected = current?.state?.draft?.group_count
    ? applyRevisionPreview(baseData.value, current)
    : baseData.value;
  if (preview) {
    revisionGeneration++;
    revisionPreview.value = preview;
    revisionState.value = preview.state;
  }
  data.value = projected;
}

// 迟到的详情只改变证据。沿用此刻生效的草稿结构，按正式库证据重新叠加当前引文补丁。
function publishDetails() {
  const base = baseData.value;
  const preview = toRaw(revisionPreview.value);
  if (!preview?.state?.draft?.group_count) {
    data.value = base;
    return;
  }
  if (!data.value?.revisionPreview) return applyPreview();
  data.value = inheritNavigationDataIdentity(data.value, {
    ...data.value,
    detailUpdateEntityId: base.detailUpdateEntityId,
    entityDetailStatus: base.entityDetailStatus,
    dictionary: base.dictionary,
    entityDictionarySources: base.entityDictionarySources,
    entityProfiles: base.entityProfiles,
    ...applyEvidencePatch(base, preview),
  });
}

function mergeEntityDetails(target, details) {
  const entityId = String(details.entityId);
  return inheritNavigationDataIdentity(toRaw(target), {
    ...target,
    detailUpdateEntityId: Number(details.entityId),
    entityDetailStatus: { ...(target.entityDetailStatus || {}), [entityId]: "loaded" },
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
  if (disposed || !baseData.value || !Number.isFinite(numericId) || loadedDetailEntityIds.has(numericId)) return;
  if (pendingDetailRequests.has(numericId)) return pendingDetailRequests.get(numericId);
  const requestVersion = dataVersion.value;
  const request = (async () => {
    try {
      const url = `/api/details/entity/${numericId}?v=${encodeURIComponent(requestVersion)}`;
      const details = await fetchJson(url, "no-store");
      if (disposed || !baseData.value || requestVersion !== dataVersion.value) return;
      baseData.value = mergeEntityDetails(baseData.value, details);
      loadedDetailEntityIds.add(numericId);
      publishDetails();
    } catch (reason) {
      if (disposed || requestVersion !== dataVersion.value) return;
      revisionError.value = t('host.errors.entry', {error:reason.message});
      if (baseData.value && requestVersion === dataVersion.value) {
        baseData.value = inheritNavigationDataIdentity(toRaw(baseData.value), {
          ...baseData.value,
          detailUpdateEntityId: numericId,
          entityDetailStatus: { ...(baseData.value.entityDetailStatus || {}), [numericId]: "error" },
        });
        publishDetails();
      }
    } finally {
      if (pendingDetailRequests.get(numericId) === request) pendingDetailRequests.delete(numericId);
    }
  })();
  pendingDetailRequests.set(numericId, request);
  return request;
}

async function loadRelationDetails(relationId) {
  const numericId = Number(relationId);
  if (disposed || !baseData.value || !Number.isFinite(numericId) || loadedDetailRelationIds.has(numericId)) return;
  if (pendingRelationDetailRequests.has(numericId)) return pendingRelationDetailRequests.get(numericId);
  const requestVersion = dataVersion.value;
  const request = (async () => {
    try {
      const url = `/api/details/relation/${numericId}?v=${encodeURIComponent(requestVersion)}`;
      const details = await fetchJson(url, "no-store");
      if (disposed || !baseData.value || requestVersion !== dataVersion.value) return;
      baseData.value = mergeRelationDetails(baseData.value, details);
      loadedDetailRelationIds.add(numericId);
      publishDetails();
    } catch (reason) {
      if (disposed || requestVersion !== dataVersion.value) return;
      revisionError.value = t('host.errors.relation', {error:reason.message});
    } finally {
      if (pendingRelationDetailRequests.get(numericId) === request) pendingRelationDetailRequests.delete(numericId);
    }
  })();
  pendingRelationDetailRequests.set(numericId, request);
  return request;
}

async function refreshRevision() {
  if (disposed) return;
  const generation = ++revisionGeneration;
  const stale = () => disposed || generation !== revisionGeneration;
  try {
    const preview = await revisionRequest("/api/revisions/draft/preview");
    if (!stale()) applyPreview(preview, { fromRefresh: true });
  } catch (reason) {
    if (!stale()) throw reason;
  }
}

async function refreshData(force = false, { beforeFirstPaint = null } = {}) {
  if (disposed) return;
  const generation = ++dataRequestGeneration;
  const stale = () => disposed || generation !== dataRequestGeneration;
  try {
    const { version } = await fetchJson("/api/version", "no-store");
    if (stale()) return;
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
    if (stale()) return;
    // 数据加载后才能区分官职 timeline 与机构沿革，保留机构既有入口。
    if (!baseData.value) canvasState.value = resolveInitialEvolutionState(canvasState.value, route, loaded.entities);
    baseData.value = { ...loaded, entityDetailStatus: {} };
    dataVersion.value = version;
    loadedDetailEntityIds.clear();
    pendingDetailRequests.clear();
    loadedDetailRelationIds.clear();
    pendingRelationDetailRequests.clear();
    loadError.value = "";
    applyPreview();
    if (activeDetailEntityId.value != null) void loadEntityDetails(activeDetailEntityId.value);
  } catch (reason) {
    if (stale()) return;
    loadError.value = t('host.errors.data', {error:reason.message});
  }
}


function dispose() {
  disposed = true;
  dataRequestGeneration++;
  pendingDetailRequests.clear();
  pendingRelationDetailRequests.clear();
}

return { dispose, baseData, data, dataVersion, loadError, applyPreview, refreshRevision, refreshData, loadEntityDetails, loadRelationDetails };
}

/** The shell owns routing. Views never import their sibling views. */
const bureaucracyCanvas = () => import('../components/BureaucracyCanvas.vue');
export const VIEW_REGISTRY = Object.freeze({
  hierarchy: { family: 'design', load: bureaucracyCanvas },
  composition: { family: 'design', load: bureaucracyCanvas },
  'institution-evolution': { family: 'design', load: bureaucracyCanvas },
  sansi: { family: 'design', load: bureaucracyCanvas },
  timetree: { family: 'design', load: bureaucracyCanvas },
  comparison: { family: 'design', load: bureaucracyCanvas },
});

/**
 * 按视图模式名解析已注册视图配置，未知或退役模式安全回退至 `hierarchy`。
 * @param {string} mode 视图模式标识
 * @param {Record<string, object>} [registry=VIEW_REGISTRY] 视图注册表
 * @returns {object} 匹配的视图描述项
 */
export function registeredView(mode, registry = VIEW_REGISTRY) {
  return registry[mode] || registry.hierarchy;
}

/** Reuse a component for modes sharing a renderer; switching tabs keeps its instance. */
export function createViewComponents(defineComponent, registry = VIEW_REGISTRY) {
  const loaders = new Map();
  return Object.fromEntries(Object.entries(registry).map(([name, route]) => {
    if (!loaders.has(route.load)) loaders.set(route.load, defineComponent(route.load));
    return [name, loaders.get(route.load)];
  }));
}
