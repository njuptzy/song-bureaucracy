import { computed, ref } from 'vue';
import { writeCanvasState } from './canvas_state.js';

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
