import { computed, reactive, ref, shallowRef, toRef, watch, nextTick } from "vue";
import { readCanvasRoute, replaceCanvasRoute, sanitizeEvolutionViewState } from "../../state/canvas_state.js";
import { browserStorage, readJSON, writeJSON } from "../../state/persistence.js";
import { searchNavigationYear } from "../../domain/entity_detail.js";
import { svgElement } from "../../design/tokens.js";
import { t } from "../../text/dict.js";
import { isDutyTransferId } from "../../../../shared/v3_enums.js";

function toPosIntOrNull(raw) {
  if (raw == null || raw === '' || typeof raw === 'boolean') return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function sanitizeRelationIdList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    if (raw == null || raw === '' || typeof raw === 'boolean') continue;
    if (isDutyTransferId(raw)) {
      if (!seen.has(raw)) { seen.add(raw); out.push(raw); }
      continue;
    }
    const n = toPosIntOrNull(raw);
    if (n != null && !seen.has(n)) { seen.add(n); out.push(n); }
  }
  return out;
}

function sanitizeIntIdList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const n = toPosIntOrNull(raw);
    if (n != null && !seen.has(n)) { seen.add(n); out.push(n); }
  }
  return out;
}

const VALID_FACT_KINDS = new Set(['rule_mark', 'staff', 'duty', 'rename', 'ribbon', 'hierarchy_ramp', 'undated_staff']);
const VALID_CIT_SCOPES = new Set(['own', 'event', '']);

/**
 * 严格白名单净化 iframe 上报的 `evolution:inspect-fact` 载荷，
 * 拒绝非法键、非正整数 ID 与越界引用；允许正整数及 `DT:...` 稳定键。
 */
export function sanitizeFact(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const factKey = typeof raw.factKey === 'string' ? raw.factKey.trim().slice(0, 200) : '';
  const factKind = VALID_FACT_KINDS.has(raw.factKind) ? raw.factKind : '';
  if (!factKey || !factKind) return null;
  const entities = Array.isArray(raw.entities)
    ? raw.entities
      .map((e) => {
        const id = toPosIntOrNull(e?.id);
        if (id == null) return null;
        return { id, title: String(e.title || '').slice(0, 120), role: String(e.role || '').slice(0, 40) };
      })
      .filter(Boolean)
      .slice(0, 24)
    : [];
  const citations = Array.isArray(raw.citations)
    ? raw.citations
      .map((c) => {
        if (!c || typeof c !== 'object') return null;
        const quotation = String(c.quotation || '').trim().slice(0, 4000);
        const citation = String(c.citation || '').trim().slice(0, 500);
        const dictEntryId = toPosIntOrNull(c.dictEntryId);
        const entryTitle = String(c.entryTitle || '').trim().slice(0, 160);
        const page = toPosIntOrNull(c.page);
        const scope = VALID_CIT_SCOPES.has(c.scope) ? c.scope : '';
        if (!quotation && !citation && dictEntryId == null) return null;
        return { id: c.id ?? null, dictEntryId, citation, quotation, entryTitle, page, scope };
      })
      .filter(Boolean)
      .slice(0, 60)
    : [];
  const strList = (arr, max = 32) => Array.isArray(arr) ? arr.map((v) => String(v ?? '').trim()).filter(Boolean).slice(0, max) : [];
  return {
    factKey,
    factKind,
    title: String(raw.title || '').slice(0, 300),
    subtitle: String(raw.subtitle || '').slice(0, 300),
    subtypeCode: String(raw.subtypeCode ?? '').slice(0, 16),
    subtypeLabel: String(raw.subtypeLabel || '').slice(0, 80),
    primaryEntityId: toPosIntOrNull(raw.primaryEntityId),
    focusEntityId: toPosIntOrNull(raw.focusEntityId),
    entities,
    year: Number.isFinite(raw.year) ? Math.floor(raw.year) : null,
    rawTime: String(raw.rawTime || '').slice(0, 120),
    eraTime: String(raw.eraTime || '').slice(0, 160),
    timeType: String(raw.timeType || '').slice(0, 32),
    yearStart: Number.isFinite(raw.yearStart) ? Math.floor(raw.yearStart) : null,
    yearEnd: Number.isFinite(raw.yearEnd) ? Math.floor(raw.yearEnd) : null,
    relationIds: sanitizeRelationIdList(raw.relationIds),
    stateIds: sanitizeIntIdList(raw.stateIds),
    dutyAssignmentIds: sanitizeIntIdList(raw.dutyAssignmentIds),
    atomicOpIds: sanitizeIntIdList(raw.atomicOpIds),
    eventIds: sanitizeIntIdList(raw.eventIds),
    citations,
    quotaText: String(raw.quotaText || '').slice(0, 60),
    metaTags: strList(raw.metaTags, 16),
    officeDutyNames: strList(raw.officeDutyNames, 32),
    recordIds: strList(raw.recordIds, 64),
    summary: String(raw.summary || '').slice(0, 1000),
  };
}

/** 同标签页刷新缓存键（写入 sessionStorage，刷新后无损恢复当前聚焦机构、下钻抽屉与职事/编制通道，关闭标签页自动清理）。 */
export const EVOLUTION_REFRESH_CACHE_KEY = 'song-bureaucracy:evolution-refresh-cache:v1';
const EVOLUTION_REFRESH_CACHE_VERSION = 1;

function sanitizeBreadcrumbTrail(trail) {
  if (!Array.isArray(trail)) return [];
  return trail
    .map((item) => {
      const entityId = Number(item?.entityId);
      const title = typeof item?.title === 'string' ? item.title.trim() : '';
      if (!Number.isSafeInteger(entityId) || entityId <= 0 || !title) return null;
      return {
        entityId,
        title,
        directCount: Number.isSafeInteger(Number(item?.directCount)) ? Number(item.directCount) : null,
        expandedClusterKey: typeof item?.expandedClusterKey === 'string' && item.expandedClusterKey ? item.expandedClusterKey : null,
        expandedClusterLabel: typeof item?.expandedClusterLabel === 'string' && item.expandedClusterLabel ? item.expandedClusterLabel : null,
      };
    })
    .filter(Boolean)
    .slice(0, 12);
}

export function readEvolutionRefreshCache(browser = globalThis.window) {
  const storage = browserStorage('session', browser);
  if (!storage) return null;
  const payload = readJSON(EVOLUTION_REFRESH_CACHE_KEY, null, storage);
  if (payload?.version !== EVOLUTION_REFRESH_CACHE_VERSION || !payload.state || typeof payload.state !== 'object') return null;
  const raw = payload.state;
  const rootId = Number(raw.rootId);
  const selectedId = Number(raw.selectedId);
  return {
    active: raw.active === true,
    rootId: Number.isSafeInteger(rootId) && rootId > 0 ? rootId : null,
    selectedId: Number.isSafeInteger(selectedId) && selectedId > 0 ? selectedId : null,
    viewState: raw.viewState && typeof raw.viewState === 'object' ? sanitizeEvolutionViewState(raw.viewState) : null,
    breadcrumbTrail: sanitizeBreadcrumbTrail(raw.breadcrumbTrail),
  };
}

export function writeEvolutionRefreshCache(state, browser = globalThis.window) {
  const storage = browserStorage('session', browser);
  if (!storage || !state || typeof state !== 'object') return false;
  const rootId = Number(state.rootId);
  const selectedId = Number(state.selectedId);
  const sanitized = {
    active: state.active === true,
    rootId: Number.isSafeInteger(rootId) && rootId > 0 ? rootId : null,
    selectedId: Number.isSafeInteger(selectedId) && selectedId > 0 ? selectedId : null,
    viewState: state.viewState && typeof state.viewState === 'object' ? sanitizeEvolutionViewState(state.viewState) : null,
    breadcrumbTrail: sanitizeBreadcrumbTrail(state.breadcrumbTrail),
  };
  return writeJSON(EVOLUTION_REFRESH_CACHE_KEY, { version: EVOLUTION_REFRESH_CACHE_VERSION, state: sanitized }, storage);
}

/** The iframe remains the owner of institution evolution geometry.
 * Messages carry evidence IDs and UI state, never database mutation commands.
 *
 * @typedef {{rootId:number, start:number, end:number, relationEntityIds?:number[], hasConfiguredPhases?:boolean}} CasePayload
 * @typedef {{entityId:number, year?:number|null, timepointIds?:Array<number|string>, relationIds?:Array<number|string>}} EventPayload
 * @typedef {{focusIds:number[], focusedId:number|null}} FocusState
 * @typedef {{years:number[], fr:number[]}} AxisWarp
 */
export const EVOLUTION_MESSAGES = Object.freeze({
  'evolution:axis': { direction: 'host-to-frame', fields: 'left:number,right:number', meaning: '设计舞台换算后的轴端点（iframe CSS 像素）' },
  'evolution:select': { direction: 'host-to-frame', fields: 'id:number|null,restoring:boolean,preserveFocus:boolean', meaning: '选择目标；恢复与保留多选分别显式指定' },
  'evolution:restore-view-state': { direction: 'host-to-frame', fields: 'rootId:number,state:FocusState', meaning: '完整恢复聚焦与展开状态，空聚焦集合也有效' },
  'evolution:toggle-undated': { direction: 'host-to-frame', fields: '', meaning: '切换未定年机构的显示' },
  'evolution:event-focus': { direction: 'host-to-frame', fields: 'timepointIds:ID[],relationIds:ID[],year?:number|null', meaning: '定位原记录或取消定位，不推导新的事件' },
  'evolution:event-hover': { direction: 'frame-to-host', fields: 'EventPayload', meaning: '临时事件详情；离开时证据编号集合为空' },
  'evolution:event-highlight': { direction: 'host-to-frame', fields: 'timepointIds:ID[],relationIds:ID[],year?:number|null', meaning: '侧栏悬停临时高亮，不改变焦点' },
  'evolution:phase-result': { direction: 'host-to-frame', fields: 'entityId:number,result:object', meaning: '用户主动请求得到的阶段结果同步，不触发新调用' },
  'evolution:case': { direction: 'frame-to-host', fields: 'CasePayload', meaning: '当前案例已就绪；隐藏预热时可先缓存' },
  'evolution:changes': { direction: 'frame-to-host', fields: 'rootId:number,rootTitle:string,items:object[]', meaning: '当前沿革案例的变化识别清单，合并展示到左栏时间线' },
  'evolution:undated-state': { direction: 'frame-to-host', fields: 'rootId:number,available:boolean,shown:boolean', meaning: '时间未载按钮状态' },
  'evolution:event': { direction: 'frame-to-host', fields: 'EventPayload', meaning: '点击事件的原时间点及关系证据' },
  'evolution:view-state': { direction: 'frame-to-host', fields: 'rootId:number,state:FocusState,initial?:boolean', meaning: '聚焦/展开状态同步，用于撤回恢复' },
  'evolution:warp': { direction: 'frame-to-host', fields: 'warp:AxisWarp|null', meaning: '时间轴分段映射，不能作为历史时间证据' },
  'evolution:external-relation': { direction: 'frame-to-host', fields: 'id:number,source:number,target:number', meaning: '关系详情的两端及记录编号' },
  'evolution:selected': { direction: 'frame-to-host', fields: 'id:number|null', meaning: '动画后的详情目标；null 取消待执行选择' },
  'evolution:navigate-root': { direction: 'frame-to-host', fields: 'action:drill|return,entityId:number,crumbIndex?:number,expandedClusterKey?:string|null,fromClusterKey?:string|null,fromClusterLabel?:string|null,fromDirectCount?:number|null', meaning: '三层视图钻取进入下级机构第 3 层详图或经面包屑返回上游机构第 1/2 层' },
  'evolution:inspect-issue': { direction: 'frame-to-host', fields: 'entityId:number,issueId?:string,relatedEntityIds?:number[],relationId?:number|string|null,relationIds?:Array<number|string>,timepointIds?:number[],year?:number|null', meaning: '绘前数据检核项一键定位并打开右侧关系或辞典人工校订面板' },
  'evolution:inspect-fact': { direction: 'frame-to-host', fields: 'fact:FactInspectPayload|null', meaning: '纯 V3 沿革图全图元点击溯源载荷（联动左栏时间线/详情与右栏静默同步）', check: (m) => m.fact === null || (m.fact && typeof m.fact === 'object') },
  'evolution:clear-fact': { direction: 'host-to-frame', fields: '', meaning: '宿主左栏取消当前图元选中，同步清除画布锁定框与标尺高亮' },
  'evolution:breadcrumb': { direction: 'host-to-frame', fields: 'trail:object[],initialExpandedClusterKey?:string|null', meaning: '向子页面同步当前面包屑祖先路径与返回后应恢复展开的簇' },
});

/** Strict source/origin boundary. Payload interpretation belongs to the store. */
export function createEvolutionChannel({ getWindow, origin, onMessage, eventTarget = window }) {
  let listening = false, disposed = false;
  function receive(event) {
    const frameWindow = getWindow();
    if (disposed || !frameWindow || event.source !== frameWindow || event.origin !== origin) return false;
    if (!event.data || typeof event.data !== 'object') return false;
    const spec = EVOLUTION_MESSAGES[event.data.type];
    if (!spec || spec.direction === 'host-to-frame') return false;
    if (typeof spec.check === 'function' && !spec.check(event.data)) return false;
    onMessage(event.data, event);
    return true;
  }
  return {
    receive,
    post(message) {
      if (disposed) return false;
      const target = getWindow();
      if (!target) return false;
      const spec = EVOLUTION_MESSAGES[message?.type];
      if (!spec || spec.direction === 'frame-to-host') return false;
      target.postMessage(message, origin);
      return true;
    },
    start() {
      if (disposed || listening) return;
      eventTarget.addEventListener('message', receive); listening = true;
    },
    dispose() {
      disposed = true;
      if (listening) eventTarget.removeEventListener('message', receive);
      listening = false;
    },
  };
}

/** Delay sidebar work until the iframe's focus animation finishes.
 * No global timers survive view unmount. A new selection invalidates all older
 * callbacks even when their timer has already entered the browser's task queue.
 */
export function createEvolutionSelectionScheduler({ getRootId, isActive, getSelectedId, apply,
  delay = 750, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let timer = null, generation = 0, disposed = false;
  function cancel() {
    if (timer != null) clearTimer(timer);
    timer = null; generation += 1;
  }
  return {
    cancel,
    schedule(id) {
      cancel();
      if (disposed || id == null) return;
      const token = generation, rootId = getRootId();
      timer = setTimer(() => {
        if (disposed || token !== generation || !isActive() || rootId !== getRootId()) return;
        timer = null;
        if (id !== getSelectedId()) apply(id, rootId);
      }, delay);
    },
    dispose() { disposed = true; cancel(); },
  };
}

/** Prewarm only the latest selection, while keeping the last loaded frame alive.
 * Scheduling must not generate phases or write revisions; the iframe's existing
 * embedded data loader remains responsible for its ordinary read-only requests.
 */
export function createEvolutionPrewarmScheduler({ isActive, resolveDescriptor, getCurrentKey, apply,
  delay = 120, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let timer = null, generation = 0, disposed = false;
  function cancel() {
    if (timer != null) clearTimer(timer);
    timer = null; generation += 1;
  }
  return {
    cancel,
    schedule(entityId) {
      cancel();
      if (disposed || isActive()) return;
      const token = generation;
      timer = setTimer(() => {
        if (disposed || token !== generation || isActive()) return;
        timer = null;
        const descriptor = resolveDescriptor(entityId);
        if (descriptor && descriptor.key !== getCurrentKey()) apply(descriptor);
      }, delay);
    },
    dispose() { disposed = true; cancel(); },
  };
}

/** Delayed detail delivery completes the existing focus-history action. */
export function isEvolutionDetailHistoryReplacement(state, id) {
  return Boolean(state && Array.isArray(state.focusIds) && state.focusedId === id);
}

/**
 * 机构沿革 `iframe` 宿主生命周期组合式函数：管理子页面通信通道、空闲预热、草稿/模型版本透传、多机构聚焦状态及变形时间轴同步。
 */

export const EVOLUTION_FRAME_BOTTOM = 905;
const isInstitutionEvolutionRoute = view => view === 'institution-evolution' || view === 'sansi';
/**
 * Host-only state and transport. The iframe owns layout; navigation chooses the
 * historical destination; detail/axis ports update their own panels. No port
 * writes facts, invokes a model, or substitutes formal data for a draft.
 *
 * connect() is explicit: the canvas constructs the host before its snapshot
 * computed is declared, then connects watchers once all data ports exist.
 */
export function useEvolutionHost({ initialState = {}, yearMin = 960, versions, selection, data,
  frame, timeline, details, render, onModelContext, onRelationIds,
  browser = globalThis.window }) {
  const route = readCanvasRoute(browser.location.search);
  const descriptorFor = id => {
    const entity = data.getEntity(Number(id));
    return entity?.type === '机构'
      ? {key:`entity-${entity.id}`,title:entity.title,rootId:entity.id,start:960,end:1280} : null;
  };
  const emptyCase = {key:'',title:'',rootId:null,start:yearMin,end:1280};
  const savedEntityId = initialState.institutionEvolutionEntityId ?? initialState.sansiEntityId;
  const savedViewState = initialState.evolutionViewState ?? initialState.sansiViewState;
  const savedActive = initialState.institutionEvolutionView ?? initialState.sansiView;
  const refreshCache = readEvolutionRefreshCache(browser);
  const routeTargetsEvolution = isInstitutionEvolutionRoute(route.view);
  const routeExplicitOtherView = Boolean(route.view && !routeTargetsEvolution);
  const cacheMatchesRoute = Boolean(
    refreshCache?.rootId
    && !routeExplicitOtherView
    && (
      (routeTargetsEvolution && (!route.entityId || route.entityId === refreshCache.rootId))
      || (!route.view && !route.entityId && refreshCache.active)
    ),
  );
  const resolvedRootId = route.entityId || savedEntityId || (cacheMatchesRoute ? refreshCache.rootId : null);
  const initialEntity = descriptorFor(resolvedRootId);
  const initialActive = routeTargetsEvolution || savedActive === true || (cacheMatchesRoute && refreshCache.active);
  const state = reactive({
    entity:initialEntity, caseKey:initialEntity?.key || '', on:initialActive,
    prewarm:null, range:[initialEntity?.start ?? yearMin,initialEntity?.end ?? 1280], modelStatus:null,
    warp:null, ready:false, pendingCase:null, lastSent:undefined, lastReceived:undefined,
    viewStates:{},
    restoredSelection: (cacheMatchesRoute && initialEntity && refreshCache.selectedId)
      ? { rootId: initialEntity.rootId, selectedId: refreshCache.selectedId }
      : null,
    replaceInitialState:false, replaceDetailState:false, eventFocus:null,
    undated:{rootId:null,available:false,shown:false},
    changesByRoot:{},
    breadcrumbTrail: cacheMatchesRoute ? refreshCache.breadcrumbTrail : [],
    pendingExpandedClusterKey:null,
  });
  if(savedViewState && Number.isSafeInteger(Number(savedEntityId))) {
    state.viewStates[Number(savedEntityId)] = sanitizeEvolutionViewState(savedViewState);
  } else if (cacheMatchesRoute && refreshCache?.viewState && initialEntity) {
    state.viewStates[initialEntity.rootId] = sanitizeEvolutionViewState(refreshCache.viewState);
  }
  const persistRefreshCache = (overrideActive = null) => {
    const isAct = overrideActive !== null ? overrideActive : active.value;
    const rid = currentCase.value.rootId;
    writeEvolutionRefreshCache({
      active: isAct,
      rootId: isAct ? rid : null,
      selectedId: isAct ? (selection.selectedId.value ?? rid) : null,
      viewState: isAct && rid != null ? (state.viewStates[rid] || null) : null,
      breadcrumbTrail: isAct ? state.breadcrumbTrail : [],
    }, browser);
  };
  const currentCase = computed(() => (state.entity?.key === state.caseKey ? state.entity : null) || emptyCase);
  const active = computed(() => state.on && selection.viewMode.value === 'hierarchy' && currentCase.value.rootId != null);
  const frameCase = computed(() => active.value ? currentCase.value : state.prewarm);
  const frameKey = computed(() => frameCase.value ? `${frameCase.value.key}:${versions.data()}:${versions.draft()}` : null);
  const frameSrc = computed(() => {
    if (!frameCase.value) return 'about:blank';
    const layoutParam = new URLSearchParams(browser.location?.search || '').get('layout');
    const layoutQuery = (layoutParam === 'v1' || layoutParam === 'v2') ? `&layout=${layoutParam}` : '';
    return `./institution-evolution/evolution.html?embed=1&ui=destination-paper-2&entity=${frameCase.value.rootId}${layoutQuery}`;
  });
  const frameRef = shallowRef(null), frameStyle = ref({display:'none'});
  let connected = false, disposed = false;
  const stops=[];
  const channel = createEvolutionChannel({getWindow:()=>frameRef.value?.contentWindow,
    origin:browser.location.origin,eventTarget:browser,onMessage:receive});
  const post = message => channel.post(message);
  const selectionScheduler = createEvolutionSelectionScheduler({
    getRootId:()=>currentCase.value.rootId,isActive:()=>active.value,getSelectedId:()=>selection.selectedId.value,
    apply(id,rootId){
      state.replaceDetailState = isEvolutionDetailHistoryReplacement(state.viewStates[rootId],id);
      selection.selectLinked(id);
    },
  });
  const prewarmScheduler = createEvolutionPrewarmScheduler({
    isActive:()=>active.value,resolveDescriptor:descriptorFor,getCurrentKey:()=>state.prewarm?.key,
    apply(descriptor){state.prewarm=descriptor;position();nextTick(position);},
  });
  function syncRoute(isActive) {
    const id = isActive ? currentCase.value.rootId : selection.selectedId.value;
    replaceCanvasRoute({view:isActive?'institution-evolution':selection.viewMode.value,entityId:data.getEntity(id)?id:null},browser);
  }
  function position() {
    if(disposed)return;
    const bounds=frame.getStage()?.designRectToClient(frame.getBounds());
    if(!frameCase.value || !bounds){frameStyle.value={display:'none'};return;}
    const hidden=active.value?{}:{visibility:'hidden',pointerEvents:'none'};
    frameStyle.value={left:`${bounds.x}px`,top:`${bounds.y}px`,width:`${bounds.width}px`,height:`${Math.max(0,bounds.height)}px`,...hidden};
    postAxis();
  }
  function postAxis() {
    const stage=frame.getStage();
    if(!active.value || !stage?.ready || !frameRef.value?.contentWindow)return;
    const left=parseFloat(frameStyle.value.left)||0;
    const first=stage.designToClient({x:timeline.yearX(state.range[0]),y:0});
    const last=stage.designToClient({x:timeline.yearX(state.range[1]),y:0});
    if(first && last)post({type:'evolution:axis',left:first.x-left,right:last.x-left});
  }
  function postViewState() {
    const saved=state.viewStates[currentCase.value.rootId];
    if(saved && active.value)post({type:'evolution:restore-view-state',rootId:currentCase.value.rootId,state:sanitizeEvolutionViewState(saved)});
  }
  function postBreadcrumb() {
    if(!active.value || !frameRef.value?.contentWindow)return;
    const payload = {
      type: 'evolution:breadcrumb',
      trail: state.breadcrumbTrail.map(item => ({ ...item })),
    };
    if (state.pendingExpandedClusterKey !== null) {
      payload.initialExpandedClusterKey = state.pendingExpandedClusterKey;
    }
    post(payload);
  }
  function navigateToRoot(message) {
    const targetId = Number(message?.entityId);
    const nextDescriptor = descriptorFor(targetId);
    if (!active.value || !nextDescriptor) return false;
    if (message.action === 'drill') {
      const current = currentCase.value;
      if (current.rootId != null && current.rootId !== targetId) {
        const existingIndex = state.breadcrumbTrail.findIndex(item => item.entityId === targetId);
        if (existingIndex >= 0) {
          state.breadcrumbTrail = state.breadcrumbTrail.slice(0, existingIndex);
        } else {
          state.breadcrumbTrail = [
            ...state.breadcrumbTrail,
            {
              entityId: current.rootId,
              title: current.title,
              directCount: Number.isSafeInteger(Number(message.fromDirectCount)) ? Number(message.fromDirectCount) : null,
              expandedClusterKey: typeof message.fromClusterKey === 'string' && message.fromClusterKey ? message.fromClusterKey : null,
              expandedClusterLabel: typeof message.fromClusterLabel === 'string' && message.fromClusterLabel ? message.fromClusterLabel : null,
            },
          ];
        }
      }
      state.pendingExpandedClusterKey = null;
    } else if (message.action === 'return') {
      const idx = Number.isSafeInteger(Number(message.crumbIndex)) ? Number(message.crumbIndex) : state.breadcrumbTrail.length - 1;
      state.breadcrumbTrail = idx >= 0 ? state.breadcrumbTrail.slice(0, idx) : [];
      state.pendingExpandedClusterKey = typeof message.expandedClusterKey === 'string' && message.expandedClusterKey
        ? message.expandedClusterKey
        : '';
    } else {
      return false;
    }
    // 切换根机构时同步清空旧焦点及下钻停驻状态并写入目标展开簇（用于返回第 2 层）
    const prevTarget = { ...(state.viewStates[nextDescriptor.rootId] || {}) };
    delete prevTarget.focusedSubEntityId;
    delete prevTarget.focusedSubShowSubs;
    delete prevTarget.focusMode;
    delete prevTarget.expandedDrawerIds;
    delete prevTarget.drawerSubSeedId;
    const targetViewState = sanitizeEvolutionViewState({
      ...prevTarget,
      focusIds: [],
      focusedId: null,
      ...(typeof state.pendingExpandedClusterKey === 'string' ? { expandedClusterKey: state.pendingExpandedClusterKey } : {}),
    });
    state.viewStates[nextDescriptor.rootId] = targetViewState;
    selectionScheduler.cancel();
    state.lastSent = nextDescriptor.rootId;
    state.lastReceived = nextDescriptor.rootId;
    selection.selectedId.value = nextDescriptor.rootId;
    state.entity = nextDescriptor;
    state.caseKey = nextDescriptor.key;
    syncRoute(true);
    persistRefreshCache(true);
    return true;
  }
  function postSelection(force=false,restoring=false) {
    const id=selection.selectedId.value ?? null;
    if(!frameRef.value?.contentWindow || !state.ready || (!force && (id===state.lastSent || id===state.lastReceived)))return;
    if(force && !restoring && Array.isArray(state.viewStates[currentCase.value.rootId]?.focusIds)){postViewState();return;}
    state.lastSent=id;
    post({type:'evolution:select',id,restoring,preserveFocus:false});
  }
  function focusEntity(id,{preserve=true}={}) {
    if(!active.value || !state.ready || !Number.isSafeInteger(id) || id<=0)return false;
    selectionScheduler.cancel();state.lastSent=id;state.lastReceived=id;
    if(selection.selectedId.value!==id)selection.selectLinked(id);
    post({type:'evolution:select',id,preserveFocus:preserve===true,restoring:false});return true;
  }
  function applyCase(message,{render:shouldRender=true}={}) {
    const {start,end,rootId}=message;
    if(Number(rootId)!==currentCase.value.rootId || !Number.isFinite(start) || !Number.isFinite(end) || end<=start)return;
    onRelationIds(Array.isArray(message.relationEntityIds)?message.relationEntityIds:[]);
    const rangeChanged=start!==state.range[0] || end!==state.range[1],firstReady=!state.ready;
    state.range=[start,end];if(rangeChanged || firstReady)state.warp=null;
    state.ready=true;state.modelStatus={entityId:Number(rootId),version:versions.data(),configured:message.hasConfiguredPhases===true};
    if(firstReady){
      const hasSavedViewState = Boolean(state.viewStates[Number(rootId)]);
      if(state.restoredSelection?.rootId===Number(rootId)){
        const restoredId = state.restoredSelection.selectedId;
        state.restoredSelection=null;
        selection.selectedId.value=restoredId;
        if (hasSavedViewState) {
          state.lastSent=restoredId;state.lastReceived=restoredId;details.refresh();
        } else {
          postSelection(true,true);details.refresh();
        }
      }else{state.lastSent=Number(rootId);state.lastReceived=Number(rootId);selection.selectLinked(Number(rootId));}
      postViewState();
      postBreadcrumb();
      state.pendingExpandedClusterKey = null;
    }
    if(shouldRender && active.value && (rangeChanged || firstReady)){timeline.refreshWarp();postAxis();}else postAxis();
  }
  function receive(message) {
    if(message.type==='evolution:case')state.pendingCase=message;
    if(message.type==='evolution:changes' && Number.isSafeInteger(Number(message.rootId))){
      const rid=Number(message.rootId);
      state.changesByRoot={...state.changesByRoot,[rid]:{
        rootId:rid, rootTitle:message.rootTitle||'',
        items:Array.isArray(message.items)?message.items:[],
        reviewedRelations:Number(message.reviewedRelations)||0,
        totalEvolutionRelations:Number(message.totalEvolutionRelations)||0,
      }};
      if(active.value && rid===currentCase.value.rootId)details.refresh({refreshTimeline:true});
      return;
    }
    if(!active.value)return;
    if(message.type==='evolution:undated-state'){
      if(Number(message.rootId)===currentCase.value.rootId)state.undated={rootId:Number(message.rootId),available:message.available===true,shown:message.shown===true};
      return;
    }
    if(message.type==='evolution:event' || message.type==='evolution:event-hover'){details.onEvent(message);return;}
    if(message.type==='evolution:view-state'){
      if(Number(message.rootId)!==currentCase.value.rootId)return;
      const rootId=currentCase.value.rootId;
      if(message.initial===true && state.viewStates[rootId]){postViewState();return;}
      const next=sanitizeEvolutionViewState(message.state),previous=state.viewStates[rootId]||sanitizeEvolutionViewState(null);
      if(JSON.stringify(next)===JSON.stringify(previous)){if(!state.viewStates[rootId])state.viewStates[rootId]=next;persistRefreshCache(true);return;}
      state.replaceInitialState=message.initial===true;state.viewStates[rootId]=next;persistRefreshCache(true);details.refresh({refreshTimeline:false});return;
    }
    if(message.type==='evolution:case'){applyCase(message);return;}
    if(!state.ready)return;
    if(message.type==='evolution:warp'){state.warp=message.warp||null;if(active.value)timeline.refreshWarp();return;}
    if(message.type==='evolution:external-relation'){details.onExternalRelation(message);return;}
    if(message.type==='evolution:inspect-issue'){details.onInspectIssue?.(message);return;}
    if(message.type==='evolution:inspect-fact'){details.onInspectFact?.(message.fact ? sanitizeFact(message.fact) : null);return;}
    if(message.type==='evolution:navigate-root'){navigateToRoot(message);return;}
    if(message.type==='evolution:selected'){
      const id=message.id??null;state.lastReceived=id;state.lastSent=id;selectionScheduler.schedule(id);
      if (active.value && currentCase.value.rootId != null) {
        writeEvolutionRefreshCache({
          active: true,
          rootId: currentCase.value.rootId,
          selectedId: id ?? currentCase.value.rootId,
          viewState: state.viewStates[currentCase.value.rootId] || null,
          breadcrumbTrail: state.breadcrumbTrail,
        }, browser);
      }
    }
  }
  function connect() {
    if(connected || disposed)return;connected=true;
    if(route.view==='evolution' || route.view==='sansi' || (route.view==='institution-evolution' && !initialEntity))syncRoute(active.value);
    stops.push(watch(()=>[active.value,state.caseKey,versions.data(),state.modelStatus],()=>{
      const status=state.modelStatus,ready=status?.entityId===currentCase.value.rootId && status?.version===versions.data();
      onModelContext(active.value?{entityId:currentCase.value.rootId,title:currentCase.value.title,version:versions.data(),ready,configured:ready&&status.configured}:null);
    },{immediate:true}));
    stops.push(watch(selection.viewMode,mode=>{if(mode!=='hierarchy'){state.on=false;state.warp=null;}}));
    stops.push(watch(data.getSnapshot,snapshot=>{if(!active.value)onRelationIds([...(snapshot?.entityIds||[])]);},{immediate:true}));
    stops.push(watch(active,value=>{
      if(value && !state.ready && Number(state.pendingCase?.rootId)===currentCase.value.rootId)applyCase(state.pendingCase,{render:false});
    },{flush:'sync'}));
    stops.push(watch(active,value=>{
      onRelationIds(value?(Number(state.pendingCase?.rootId)===currentCase.value.rootId?(state.pendingCase?.relationEntityIds||[]):[]):[...(data.getSnapshot()?.entityIds||[])]);
      persistRefreshCache(value);
      prewarmScheduler.cancel();if(value)return;
      state.prewarm=currentCase.value;selectionScheduler.cancel();state.ready=false;state.lastSent=undefined;state.lastReceived=undefined;
    }));
    stops.push(watch(()=>selection.selectedId.value ?? (selection.viewMode.value==='composition' ? selection.compositionFocusId?.value : null),
      id=>prewarmScheduler.schedule(id),{immediate:true}));
    stops.push(watch(frameKey,()=>{
      if(active.value)onRelationIds([]);
      state.changesByRoot={};
      state.pendingCase=null;selectionScheduler.cancel();state.ready=false;state.lastSent=undefined;state.lastReceived=undefined;state.warp=null;
      state.range=[currentCase.value.start,currentCase.value.end];
      if(active.value){syncRoute(true);render();}
    }));
    stops.push(watch(selection.selectedId,id=>{
      if(state.eventFocus && state.eventFocus.entityId!==id){state.eventFocus=null;post({type:'evolution:event-focus',timepointIds:[],relationIds:[]});}
      selectionScheduler.cancel();postSelection();
    }));
    stops.push(watch(versions.modelResult,payload=>{
      if(active.value && state.ready && Number(payload?.entityId)===currentCase.value.rootId)post({type:'evolution:phase-result',entityId:payload.entityId,result:payload.result});
    }));
  }
  function dispose(){disposed=true;stops.forEach(stop=>stop());channel.dispose();selectionScheduler.dispose();prewarmScheduler.dispose();}
  return {state,descriptorFor,currentCase,active,frameCase,frameKey,frameSrc,frameRef,frameStyle,
    refs:Object.fromEntries(['entity','caseKey','on','range','viewStates','undated'].map(key=>[key,toRef(state,key)])),
    bindFrame:element=>{frameRef.value=element;},isConnected:()=>connected,connect,start:channel.start,dispose,position,post,postAxis,postViewState,postBreadcrumb,postSelection,persistRefreshCache,
    focusEntity,applyCase,navigateToRoot,receiveEvent:channel.receive,syncRoute,
    cancelSelection:selectionScheduler.cancel,scheduleSelection:selectionScheduler.schedule,
    toggleUndated:()=>post({type:'evolution:toggle-undated'}),
  };
}

/** Pure evidence selection for iframe events; preserves existing source-date matching.
 * Callers validate the selected entity against their current index before applying. */
export function entityTimepointIds(dataset, entityId) {
  return new Set((dataset.timepoints?.[String(entityId)] || []).map((point) => Number(point.id)));
}
// 时间点属于哪个实体（草稿里新建的时间点编号是“tmp:…”字符串，按字符串比对）
/**
 * 在核心数据集 `timepoints` 映射中反查指定时间点所属的实体 ID 字符串。
 * @param {object} dataset 官制核心数据集
 * @param {number|string} timepointId 时间点 ID
 * @returns {string|undefined} 归属实体 ID 字符串
 */
export function timepointOwner(dataset, timepointId) {
  return Object.entries(dataset.timepoints || {})
    .find(([, list]) => list.some((item) => String(item.id) === String(timepointId)))?.[0];
}
/**
 * 筛选指定关系列表中归属于目标实体一侧的全部时间点 ID。
 * @param {object} dataset 官制核心数据集
 * @param {number|string} entityId 目标实体 ID
 * @param {Array<number|string>} [relationIds=[]] 关系 ID 数组
 * @returns {Array<number|string>} 匹配的本实体时间点 ID 列表
 */
export function timepointsOfRelations(dataset, entityId, relationIds = []) {
  const own = entityTimepointIds(dataset, entityId);
  const wanted = new Set(relationIds.map(Number));
  return (dataset.timelineRelations || []).filter((row) => wanted.has(Number(row.id)))
    .flatMap((row) => [row.subject_id ?? row.source_timepoint_id, row.object_id ?? row.target_timepoint_id])
    .map(Number).filter((id) => own.has(id));
}
/**
 * 查询以指定时间点为主体端或客体端的全部关系记录 ID。
 * @param {object} dataset 官制核心数据集
 * @param {number|string} timepointId 时间点 ID
 * @returns {number[]} 关联的关系 ID 列表
 */
export function relationIdsAtTimepoint(dataset, timepointId) {
  return (dataset.timelineRelations || []).filter((row) => Number(row.subject_id ?? row.source_timepoint_id) === Number(timepointId)
    || Number(row.object_id ?? row.target_timepoint_id) === Number(timepointId)).map((row) => Number(row.id));
}
// 详情要列各方原文：职官一方与关系另一端的引文按实体补载（补载后详情自动重画）
/**
 * 收集沿革事件焦点本身及其关联关系两端涉及的全部去重实体 ID。
 * @param {object} dataset 官制核心数据集
 * @param {object} focus 沿革事件焦点描述
 * @returns {number[]} 相关实体 ID 列表
 */
export function evolutionEventEntityIds(dataset, focus) {
  const hasExplicitRels = Array.isArray(focus.evidenceRelationIds) || focus.fromCaseChange;
  const pointIds = [...(focus.ids || []), ...(focus.others || []).map((item) => item.id)].map(String);
  const relIds = hasExplicitRels
    ? new Set((focus.evidenceRelationIds ?? focus.relationIds ?? []).map(String))
    : null;
  const relationEnds = (dataset.timelineRelations || [])
    .filter((row) => (relIds
      ? relIds.has(String(row.id))
      : (pointIds.includes(String(row.subject_id)) || pointIds.includes(String(row.object_id)))))
    .flatMap((row) => [row.subject_id, row.object_id]).map(id => timepointOwner(dataset, id));
  return [...new Set([focus.entityId, ...(focus.others || []).map((item) => item.owner), ...relationEnds]
    .map(Number).filter(Number.isFinite))];
}
/**
 * 解析沿革图上报的事件点击载荷，对齐本机构当年记载与职官端关联时间点。
 * @param {object} dataset 官制核心数据集
 * @param {object} data iframe 上报的原始事件消息
 * @returns {object} 归一化后的事件焦点对象
 */
export function resolveEvolutionEventFocus(dataset, data) {
  const entityId = Number(data.entityId);
  const own = entityTimepointIds(dataset, entityId);
  // 编制 ◆ 只带关系编号：关系在本机构一端的记载常被几条编制共用，取与图标同年的那条；
  // 都不同年时，取本机构当年的记载；当年没有记载才退回关系端点
  const yearOf = (id) => Number((dataset.timepoints?.[String(entityId)] || []).find((point) => Number(point.id) === id)?.year_start);
  const viaRelations = timepointsOfRelations(dataset, entityId, data.relationIds || []);
  const sameYear = data.year == null ? viaRelations : viaRelations.filter((id) => yearOf(id) === Number(data.year));
  // 图标自带职官一方的记载时（如编制 ■ 罢某使），本机构只取与它同一天的记载；同年别的月份是另一件事，不一并列出
  const dateOf = (point) => point?.raw_time || point?.time;
  const iconDates = new Set((data.timepointIds || []).filter((id) => !own.has(Number(id)))
    .map((id) => dateOf(dataset.timepoints?.[timepointOwner(dataset, id)]?.find((point) => String(point.id) === String(id)))).filter(Boolean));
  const sameDate = (id) => !iconDates.size
    || iconDates.has(dateOf((dataset.timepoints?.[String(entityId)] || []).find((point) => Number(point.id) === id)));
  const yearPoints = data.year == null ? [] : [...own].filter((id) => yearOf(id) === Number(data.year) && sameDate(id));
  // 当年本机构没有记载的（编制变化只记在职官一方），时间线不硬选别年的条目，详情改列职官一方那条记载
  // 图标自己记着本机构的哪条记载时就只取那条，不再按年份补别的记载
  const iconOwn = (data.timepointIds || []).some((id) => own.has(Number(id)));
  const related = iconOwn ? [] : sameYear.length ? sameYear : yearPoints;
  const ids = [...new Set([...(data.timepointIds || []).map(Number).filter((id) => own.has(id)), ...related])];
  // 职官一方的记载：图标自带的（编制 ◆ 记下职位自己的置、复置、罢），加上关系另一端与图标同年（相差一年内）的；
  // 详情把机构与职官两侧的记载一并列出
  const yearOfPoint = (item) => Number(dataset.timepoints?.[String(item.owner)]?.find((point) => String(point.id) === String(item.id))?.year_start);
  const near = (item) => data.year == null || Math.abs(yearOfPoint(item) - Number(data.year)) <= 1;
  const others = [...new Map([
    ...(data.timepointIds || []).filter((id) => !own.has(Number(id))).map((id) => ({ id, owner: Number(timepointOwner(dataset, id)) })),
    ...(dataset.timelineRelations || [])
      .filter((row) => (data.relationIds || []).map(Number).includes(Number(row.id)))
      .flatMap((row) => [row.subject_id, row.object_id]).filter((id) => !own.has(Number(id)))
      .map((id) => ({ id, owner: Number(timepointOwner(dataset, id)) })).filter(near),
  ].filter((item) => item.owner).map((item) => [String(item.id), item])).values()];
  if (!ids.length && !others.length) return null;
  // 详情只列图标本身所记的那条（左栏时间线仍可定位到本机构同日的记载）；
  // 编制图标只带关系时，所记的是职官一方的那条；evidence* 字段严格保留图标自身证据，供辞典对读精准核验
  const primary = (data.timepointIds?.length ? data.timepointIds : others.map((item) => item.id)).map(String);
  const evidenceTimepointIds = (data.timepointIds || []).map(Number).filter(Number.isSafeInteger);
  const evidenceRelationIds = (data.relationIds || []).map(Number).filter(Number.isSafeInteger);
  return { entityId, ids, others, primary, relationIds: evidenceRelationIds, evidenceTimepointIds, evidenceRelationIds };
}

/**
 * 机构沿革视图进出导航与跨视图消息路由控制器：处理入口机构判定、返回层级定位及沿革事件/外部关系联动。
 */

/**
 * 创建机构沿革视图导航协调器。
 * @param {{ host: object, data: object, selection: object, actions: object }} deps 宿主控制器、数据源、选中状态与画布动作依赖
 * @returns {object} 沿革视图进出与消息处理接口
 */
export function createEvolutionNavigation({ host, data, selection, actions }) {
function evolutionEntryEntity(entityId = null) {
  // 只使用明确选择；层级页面不能借用旧编制焦点或分类中的第一个机构。
  if (entityId != null) return data.entities().get(entityId) || null;
  return data.entities().get(selection.entity.value)
    || (selection.mode.value === "composition" ? data.entities().get(selection.compositionFocus.value) : null) || null;
}

function enterInstitutionEvolutionView(entityId = null, sourceView = selection.mode.value) {
  host.state.restoredSelection = null;
  if (selection.locked.value) return;
  const focus = evolutionEntryEntity(entityId);
  if (!focus) { selection.notice.value = t('app.selectInstitutionForEvolution'); return; }
  selection.notice.value = "";
  // 官职独立演变页已取消，不伪装成沿革图根机构。
  if (focus?.type === "官职") {
    actions.enterOfficer({ entityId: focus.id, sourceView });
    return;
  }
  const descriptor = host.descriptorFor(focus?.id);
  if (!descriptor) return;
  // 正常进入先看全貌；详情仍显示入口机构。撤回走独立的状态恢复路径。
  if (Array.isArray(host.state.breadcrumbTrail)) host.state.breadcrumbTrail = [];
  host.state.pendingExpandedClusterKey = null;
  const prevEntryState = { ...(host.state.viewStates[descriptor.rootId] || {}) };
  delete prevEntryState.focusedSubEntityId;
  delete prevEntryState.focusedSubShowSubs;
  delete prevEntryState.focusMode;
  delete prevEntryState.expandedDrawerIds;
  delete prevEntryState.drawerSubSeedId;
  host.state.viewStates[descriptor.rootId] = sanitizeEvolutionViewState({
    ...prevEntryState, focusIds: [], focusedId: null,
  });
  selection.entity.value = descriptor.rootId;
  actions.setEntry(descriptor.rootId, sourceView);
  const previousKey = host.frameKey?.value;
  host.state.entity = descriptor;
  host.state.caseKey = descriptor.key;
  host.state.on = true;
  host.syncRoute(true);
  host.persistRefreshCache?.(true);
  if (selection.mode.value !== "hierarchy") selection.mode.value = "hierarchy";
  else if (!host.isConnected?.() || host.frameKey?.value === previousKey) actions.render();
}

function leaveInstitutionEvolutionView() {
  const target = evolutionHierarchyTarget();
  host.state.on = false;
  host.state.warp = null;
  if (Array.isArray(host.state.breadcrumbTrail)) host.state.breadcrumbTrail = [];
  host.state.pendingExpandedClusterKey = null;
  host.syncRoute(false);
  host.persistRefreshCache?.(false);
  if (target) actions.returnHierarchy({ ...target, reason: "evolution-entry" });
  actions.render();
}

function evolutionHierarchyTarget() {
  const entity = data.entities().get(selection.entity.value) || data.entities().get(host.currentCase.value.rootId);
  if (!entity) return null;
  const visible = (year) => data.snapshot(year).entityIds.has(entity.id);
  const chosen = data.singleYear();
  const year = chosen != null && visible(chosen) ? chosen : searchNavigationYear({
    timepoints: data.get().timepoints[String(entity.id)] || [],
    minYear: data.yearMin, maxYear: data.yearMax, isVisible: visible,
  }) ?? chosen;
  return { entityId: entity.id, year };
}

function onEvolutionEventMessage(message) {
  const entityId = Number(message.entityId);
  if (!data.entities().has(entityId)) return;
  const focus = resolveEvolutionEventFocus(data.get(), message);
  if (!focus) return;
  const { ids } = focus;
  host.state.eventFocus = focus;
  actions.requestDetails(host.state.eventFocus);
  selection.relation.value = null;
  selection.link.value = null;
  actions.select?.(null);
  actions.resetScroll();
  host.state.lastReceived = entityId;
  host.state.lastSent = entityId;
  const year = Number.isFinite(Number(message.year)) && message.year != null ? Number(message.year) : null;
  // 时间轴跳到这个事件的年份（与点左栏时间线记载同一做法），左栏时间线随之定位到这几条
  actions.setStripFocus(year != null && ids.length ? { entityId, year, ids } : null);
  if (year != null) {
    host.cancelSelection();
    actions.commitRange([year, year], { beforeRender: () => { selection.entity.value = entityId; } });
  } else if (selection.entity.value === entityId) {
    const svg = actions.svg();
    if (svg) actions.updateDetails(svg);
  } else host.scheduleSelection(entityId);
}

function onEvolutionExternalRelation(message) {
    const id = Number(message.id), source = Number(message.source), target = Number(message.target);
    const relation = data.get().timelineRelations?.find(row => Number(row.id) === id);
    if (!host.active.value || !relation || !data.entities().has(source) || !data.entities().has(target)) return;
    host.cancelSelection();
    selection.link.value = null;
    selection.relation.value = { ...relation, id, source, target };
    actions.select( { kind: "relation", id, entityId: source,
      relatedEntityIds: [target], item: { evidenceKeys: [`R${id}`] } });
    actions.resetScroll();
    const svg = actions.svg();
    if (svg) actions.updateDetails(svg, { refreshTimeline: false });
}
const jump = computed(() => {
  const frame = host.frameStyle.value;
  if (!host.active.value || frame.display === "none" || frame.left == null) return null;
  const target = evolutionHierarchyTarget();
  const entity = target && data.entities().get(target.entityId);
  if (!entity || target.year == null) return null;
  const right = window.innerWidth - (parseFloat(frame.left) + parseFloat(frame.width));
  return {
    year: target.year, title: entity.title,
    tip: `切到层级图：${target.year}年截面，展开并选中「${entity.title}」`,
    style: { bottom: `${window.innerHeight - parseFloat(frame.top) - parseFloat(frame.height)}px`, left: `${parseFloat(frame.left) + 10}px`, right: `${right + 10}px` },
  };
});
return {evolutionEntryEntity,enterInstitutionEvolutionView,leaveInstitutionEvolutionView,evolutionHierarchyTarget,onEvolutionEventMessage,onEvolutionExternalRelation, jump};
}

/**
 * 机构沿革非线性变形时间轴（Warp Timeline）宿主桥接模块：在主画布底部时间轴上同步沿革图分期伸缩比例与密度色带。
 */

/**
 * 创建沿革变形时间轴同步控制器。
 * @param {object} deps SVG 访问器、变形比例尺与轴绑定回调
 * @returns {{ mark: (svg: SVGSVGElement) => void, refresh: () => void }} 变形色带标记与增量刷新接口
 */
export function createEvolutionTimeline({getSvg,getWarp,scale,bottom,render,applyFrame,bindAxis}) {
function markEvolutionWarp(svg) {
  svg.querySelector(".evolution-warp-bands")?.remove();
  const warp = getWarp();
  if (!warp) return;
  const base = (warp.fr.at(-1) - warp.fr[0]) / (warp.years.at(-1) - warp.years[0]);
  const layer = svgElement("g", { class: "evolution-warp-bands", "pointer-events": "none" });
  for (let i = 1; i < warp.years.length; i += 1) {
    const density = (warp.fr[i] - warp.fr[i - 1]) / (warp.years[i] - warp.years[i - 1]);
    if (density < base * 1.15) continue;
    const x0 = scale(warp.years[i - 1]), x1 = scale(warp.years[i]);
    layer.appendChild(svgElement("rect", { x: x0, y: bottom + 4, width: Math.max(0.5, x1 - x0), height: 1024 - bottom - 4,
      fill: "#918069", "fill-opacity": 0.14 }));
  }
  svg.appendChild(layer);
}
// Focus changes only the horizontal year mapping. Keep the mounted diagram,
// detail reader and controls; rebuilding the whole design here blocks the
// iframe's animation on the same main thread.
function refreshEvolutionWarpTimeline() {
  const svg = getSvg();
  if (!svg) { render(); return; }
  applyFrame();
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
  bindAxis(svg);
  tickTemplate?.remove();
  markEvolutionWarp(svg);
}

return {mark:markEvolutionWarp,refresh:refreshEvolutionWarpTimeline};
}
