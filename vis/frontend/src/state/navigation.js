import { computed, ref } from "vue";
import { writeCanvasState } from "./canvas_state.js";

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
