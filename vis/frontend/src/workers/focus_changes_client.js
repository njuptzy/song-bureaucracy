/**
 * 焦点变化核查 Worker 主线程客户端封装：管理数据集同步、过期查询令牌丢弃与降级状态提示。
 */
import { navigationDataIdentity } from '../state/navigation_data_identity.js';
import { nodeChangePayload } from '../domain/node_change_timeline.js';

const STATUS = Object.freeze({
  ready: '前后变化核查完成',
  failed: '变化核查失败，请重新载入页面后重试',
  unsupported: '此浏览器不支持后台变化核查，请使用年内分段与年份步进',
  pending: '正在核查观察对象前后所有结构变化',
});

/**
 * Latest-query client for focus_changes.worker.js.
 * Requests: init(payload), query(token, focusId, moment, yearMin, yearMax).
 * Replies: ready, cancelled(token), summary(token), error(token).
 * A detail-only data replacement inherits identity and keeps the worker/cache;
 * a draft/structural replacement terminates it. This client never redraws a tree.
 */
export function createFocusChangesClient({ yearMin, yearMax, onStatus = () => {}, onResult = () => {},
  createWorker = () => typeof Worker === 'undefined' ? null
    : new Worker(new URL('./focus_changes.worker.js', import.meta.url), {type:'module'}),
  serialize = data => JSON.stringify(nodeChangePayload(data)), cacheLimit = 128 } = {}) {
  let worker = null, identity = null, token = 0, currentKey = null, disposed = false;
  const cache = new Map(), pending = new Map();
  const status = summary => onStatus(summary ? STATUS.ready : STATUS.failed);

  function reset(nextIdentity) {
    worker?.terminate(); worker = null; identity = nextIdentity;
    cache.clear(); pending.clear(); currentKey = null;
  }
  function fail(instance) {
    if (instance !== worker || disposed) return;
    instance?.terminate(); worker = null;
    for (const key of pending.keys()) cache.set(key, null);
    pending.clear(); onStatus(STATUS.failed);
  }
  function query(data, entityId, moment) {
    if (disposed) return null;
    const nextIdentity = navigationDataIdentity(data);
    if (identity !== nextIdentity) reset(nextIdentity);
    const key = `${entityId}:${moment}`;
    currentKey = key;
    if (cache.has(key)) { const summary = cache.get(key); status(summary); return summary; }
    if (pending.has(key)) return null;
    if (!worker) {
      try { worker = createWorker(); } catch { onStatus(STATUS.failed); return null; }
      if (!worker) { onStatus(STATUS.unsupported); return null; }
      const instance = worker;
      instance.onmessage = ({data: message = {}}) => {
        if (disposed || instance !== worker) return;
        const key = [...pending].find(([, value]) => value === message.token)?.[0];
        if (!key) return;
        pending.delete(key);
        if (message.cancelled) return;
        cache.set(key, message.error ? null : message.summary);
        if (cache.size > cacheLimit) cache.delete(cache.keys().next().value);
        if (key !== currentKey) return;
        onStatus(message.error ? STATUS.failed : STATUS.ready);
        onResult();
      };
      instance.onerror = () => fail(instance);
      try { instance.postMessage({type:'init', payload:serialize(nextIdentity)}); }
      catch { fail(instance); return null; }
    }
    const requestToken = ++token;
    // A → B → A must resubmit A before the old cancellation arrives.
    pending.clear(); pending.set(key, requestToken); onStatus(STATUS.pending);
    try { worker.postMessage({type:'query', token:requestToken, focusId:entityId, moment, yearMin, yearMax}); }
    catch { fail(worker); }
    return null;
  }
  function dispose() { disposed = true; reset(null); }
  return { query, dispose };
}
