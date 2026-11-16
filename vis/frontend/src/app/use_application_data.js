/**
 * 应用级官制核心数据、按需词条/关系详情补全与修订草稿叠加态管理组合式函数。
 */
import { ref, toRaw } from 'vue';
import { inheritNavigationDataIdentity } from '../state/navigation_data_identity.js';
import { filterSongData } from '../domain/song_scope.js';
import { applyRevisionPreview } from '../domain/revision_patch.js';
import { revisionRequest } from '../state/revision_api.js';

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
const baseData = ref(null);
const data = ref(null);
const dataVersion = ref('');
const loadError = ref('');
const loadedDetailEntityIds = new Set();
const pendingDetailRequests = new Map();
const loadedDetailRelationIds = new Set();
const pendingRelationDetailRequests = new Map();
let disposed = false;
let dataRequestGeneration = 0;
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
      applyPreview();
    } catch (reason) {
      if (disposed || requestVersion !== dataVersion.value) return;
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
      applyPreview();
    } catch (reason) {
      if (disposed || requestVersion !== dataVersion.value) return;
      revisionError.value = `关系来源原文加载失败：${reason.message}`;
    } finally {
      if (pendingRelationDetailRequests.get(numericId) === request) pendingRelationDetailRequests.delete(numericId);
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
    if (revisionState.value?.draft?.group_count) applyPreview();
    else data.value = baseData.value;
    if (activeDetailEntityId.value != null) void loadEntityDetails(activeDetailEntityId.value);
  } catch (reason) {
    if (stale()) return;
    loadError.value = `数据加载失败：${reason.message}`;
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
