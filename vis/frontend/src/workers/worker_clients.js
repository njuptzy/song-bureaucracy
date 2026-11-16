import { navigationDataIdentity, readNodeChangeCache, writeNodeChangeCache } from "../state/persistence.js";
import { nodeChangePayload, NODE_CHANGE_ALGORITHM_VERSION, hashText } from "../domain/change_analysis.js";

/**
 * 焦点变化核查 Worker 主线程客户端封装：管理数据集同步、过期查询令牌丢弃与降级状态提示。
 */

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

/**
 * Versioned annual-change worker. Requests contain JSON payload plus token and
 * year limits; replies carry that token with progress, done(changes), or error.
 * Cache keys include the algorithm and year domain. Replaced/disposed workers
 * cannot deliver a late ready callback, even if a queued message survives terminate().
 */
export function createNodeChangesClient({ yearMin, yearMax,
  onReset = () => {}, onProgress = () => {}, onReady = () => {}, onError = () => {},
  readCache = readNodeChangeCache, writeCache = writeNodeChangeCache,
  createWorker = () => typeof Worker === 'undefined' ? null
    : new Worker(new URL('./node_changes.worker.js', import.meta.url), {type:'module'}),
  setTimer = setTimeout, clearTimer = clearTimeout,
} = {}) {
  let worker = null, generation = 0, restartTimer = null, disposed = false;
  function stop() { worker?.terminate(); worker = null; }
  function cancelScheduled() { if (restartTimer != null) clearTimer(restartTimer); restartTimer = null; }
  function start(data) {
    if (disposed) return;
    cancelScheduled(); stop(); const token = ++generation;
    onReset();
    if (!data?.entities) return;
    let payload;
    try { payload = JSON.stringify(nodeChangePayload(data)); }
    catch (error) { onError(error); return; }
    const signature = `v${NODE_CHANGE_ALGORITHM_VERSION}:${yearMin}-${yearMax}:${hashText(payload)}`;
    const cached = readCache(signature);
    if (cached) { onProgress(null); onReady(new Map(cached)); return; }
    try { worker = createWorker(); }
    catch (error) { onProgress(null); onError(error); return; }
    if (!worker) return;
    const instance = worker;
    const current = () => !disposed && generation === token && instance === worker;
    const fail = error => {
      if (!current()) return;
      stop(); onProgress(null); onError(error);
    };
    onProgress(0);
    instance.onmessage = ({data: message = {}}) => {
      if (!current() || message.token !== token) return;
      if (message.done) {
        const changes = new Map(message.changes);
        writeCache(signature, message.changes);
        stop(); onReady(changes);
      } else if (message.error) fail(message.error);
      else if (message.progress != null) onProgress(message.progress);
    };
    instance.onerror = error => fail(error?.message || error);
    try { instance.postMessage({token, payload, yearMin, yearMax}); }
    catch (error) { fail(error); }
  }
  function schedule(data, delay = 800) {
    if (disposed) return;
    cancelScheduled();
    restartTimer = setTimer(() => { restartTimer = null; start(data); }, delay);
  }
  function dispose() { disposed = true; generation++; cancelScheduled(); stop(); }
  return { start, schedule, dispose };
}

/** Bounded idle queue; navigation or a structural data replacement cancels stale work. */
export function createIdlePrewarmer({getIdentity = () => null,
  scheduleIdle = callback => globalThis.requestIdleCallback ? globalThis.requestIdleCallback(callback) : setTimeout(callback,60),
  cancelIdle = handle => globalThis.cancelIdleCallback ? globalThis.cancelIdleCallback(handle) : clearTimeout(handle),
} = {}) {
  let handle = null, generation = 0, disposed = false;
  function cancel() { generation++; if (handle != null) cancelIdle(handle); handle = null; }
  function schedule(tasks) {
    if (disposed) return;
    cancel(); const token = generation, identity = getIdentity(), queue = [...tasks];
    const runNext = () => {
      if (disposed || generation !== token) return;
      handle = null;
      if (getIdentity() !== identity) return;
      const task = queue.shift();
      if (!task) return;
      task();
      if (queue.length && !disposed && generation === token) handle = scheduleIdle(runNext);
    };
    handle = scheduleIdle(runNext);
  }
  return { schedule, cancel, dispose() { disposed = true; cancel(); } };
}
