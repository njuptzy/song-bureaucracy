import { computed, reactive, ref, shallowRef, toRef, watch, nextTick } from "vue";
import { readCanvasRoute, replaceCanvasRoute } from "../../state/navigation.js";
import { sanitizeEvolutionViewState } from "../../state/canvas_state.js";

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
  'evolution:undated-state': { direction: 'frame-to-host', fields: 'rootId:number,available:boolean,shown:boolean', meaning: '时间未载按钮状态' },
  'evolution:event': { direction: 'frame-to-host', fields: 'EventPayload', meaning: '点击事件的原时间点及关系证据' },
  'evolution:view-state': { direction: 'frame-to-host', fields: 'rootId:number,state:FocusState,initial?:boolean', meaning: '聚焦/展开状态同步，用于撤回恢复' },
  'evolution:warp': { direction: 'frame-to-host', fields: 'warp:AxisWarp|null', meaning: '时间轴分段映射，不能作为历史时间证据' },
  'evolution:external-relation': { direction: 'frame-to-host', fields: 'id:number,source:number,target:number', meaning: '关系详情的两端及记录编号' },
  'evolution:selected': { direction: 'frame-to-host', fields: 'id:number|null', meaning: '动画后的详情目标；null 取消待执行选择' },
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
  const initialEntity = descriptorFor(route.entityId || savedEntityId);
  const state = reactive({
    entity:initialEntity, caseKey:initialEntity?.key || '', on:isInstitutionEvolutionRoute(route.view) || savedActive===true,
    prewarm:null, range:[initialEntity?.start ?? yearMin,initialEntity?.end ?? 1280], modelStatus:null,
    warp:null, ready:false, pendingCase:null, lastSent:undefined, lastReceived:undefined,
    viewStates:{}, restoredSelection:null, replaceInitialState:false, replaceDetailState:false, eventFocus:null,
    undated:{rootId:null,available:false,shown:false},
  });
  if(savedViewState && Number.isSafeInteger(Number(savedEntityId))) {
    state.viewStates[Number(savedEntityId)] = sanitizeEvolutionViewState(savedViewState);
  }
  const currentCase = computed(() => (state.entity?.key === state.caseKey ? state.entity : null) || emptyCase);
  const active = computed(() => state.on && selection.viewMode.value === 'hierarchy' && currentCase.value.rootId != null);
  const frameCase = computed(() => active.value ? currentCase.value : state.prewarm);
  const frameKey = computed(() => frameCase.value ? `${frameCase.value.key}:${versions.data()}:${versions.draft()}` : null);
  const frameSrc = computed(() => frameCase.value ? `./institution-evolution/evolution.html?embed=1&ui=destination-paper-2&entity=${frameCase.value.rootId}` : 'about:blank');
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
      if(state.restoredSelection?.rootId===Number(rootId)){
        selection.selectedId.value=state.restoredSelection.selectedId;state.restoredSelection=null;postSelection(true,true);details.refresh();
      }else{state.lastSent=Number(rootId);state.lastReceived=Number(rootId);selection.selectLinked(Number(rootId));}
      postViewState();
    }
    if(shouldRender && active.value && (rangeChanged || firstReady)){timeline.refreshWarp();postAxis();}else postAxis();
  }
  function receive(message) {
    if(message.type==='evolution:case')state.pendingCase=message;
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
      if(JSON.stringify(next)===JSON.stringify(previous)){if(!state.viewStates[rootId])state.viewStates[rootId]=next;return;}
      state.replaceInitialState=message.initial===true;state.viewStates[rootId]=next;details.refresh({refreshTimeline:false});return;
    }
    if(message.type==='evolution:case'){applyCase(message);return;}
    if(!state.ready)return;
    if(message.type==='evolution:warp'){state.warp=message.warp||null;if(active.value)timeline.refreshWarp();return;}
    if(message.type==='evolution:external-relation'){details.onExternalRelation(message);return;}
    if(message.type==='evolution:selected'){
      const id=message.id??null;state.lastReceived=id;state.lastSent=id;selectionScheduler.schedule(id);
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
      prewarmScheduler.cancel();if(value)return;
      state.prewarm=currentCase.value;selectionScheduler.cancel();state.ready=false;state.lastSent=undefined;state.lastReceived=undefined;
    }));
    stops.push(watch(()=>selection.selectedId.value ?? (selection.viewMode.value==='composition' ? selection.compositionFocusId?.value : null),
      id=>prewarmScheduler.schedule(id),{immediate:true}));
    stops.push(watch(frameKey,()=>{
      if(active.value)onRelationIds([]);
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
    bindFrame:element=>{frameRef.value=element;},isConnected:()=>connected,connect,start:channel.start,dispose,position,post,postAxis,postViewState,postSelection,
    focusEntity,applyCase,receiveEvent:channel.receive,syncRoute,
    cancelSelection:selectionScheduler.cancel,scheduleSelection:selectionScheduler.schedule,
    toggleUndated:()=>post({type:'evolution:toggle-undated'}),
  };
}
