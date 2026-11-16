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
