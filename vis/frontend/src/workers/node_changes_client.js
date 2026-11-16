import { NODE_CHANGE_ALGORITHM_VERSION, hashText, nodeChangePayload } from '../domain/node_change_timeline.js';
import { readNodeChangeCache, writeNodeChangeCache } from '../state/preferences.js';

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
