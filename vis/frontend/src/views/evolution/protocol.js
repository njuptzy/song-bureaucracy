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
