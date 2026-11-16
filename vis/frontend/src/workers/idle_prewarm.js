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
