/** Observation identity and delayed ghost clicks have one lifecycle owner. */
export function createObservationController({ observation, selection, getSnapshot, actions,
  setTimer = (fn, ms) => window.setTimeout(fn, ms), clearTimer = id => window.clearTimeout(id) }) {
  let pending = null;
  function entityId() {
    return observation.cleared.value || observation.group.value ? null : observation.anchor.value ?? null;
  }
  function nodeId() { return observation.group.value?.id ?? entityId(); }
  function isRenamed(id) { const observed = entityId(); return observed != null && getSnapshot()?.renamedFrom?.get(id) === observed; }
  function cancelPending() { if (pending) clearTimer(pending.timer); pending = null; }
  function flush() { const run = pending?.run; cancelPending(); run?.(); }
  function observe(node) {
    const id = node.isGhost ? node.ghostOf : node.id;
    const cancelling = node.isVirtual ? nodeId() === node.id : entityId() === id || (!node.isGhost && isRenamed(id));
    actions.settleStep();
    if (cancelling) {
      observation.cleared.value = true; observation.anchor.value = null;
      observation.group.value = null; observation.pinned.value = null;
      actions.refresh(); return;
    }
    observation.cleared.value = false;
    if (node.isVirtual) actions.focusGroup(node);
    else {
      observation.group.value = null; observation.anchor.value = id; selection.id.value = id;
      if (!node.isGhost) selection.moment.value = null;
      else { selection.ghost.value = { id, moment: getSnapshot()?.moment }; actions.revealGhost(); }
    }
    observation.pinned.value = null; actions.refresh();
  }
  function queueGhost(node, inspect) {
    if (pending?.id === node.id) { cancelPending(); observe(node); return; }
    flush();
    const token = { id: node.id, run: inspect, timer: null };
    token.timer = setTimer(() => { if (pending !== token) return; pending = null; inspect(); }, 260);
    pending = token;
  }
  return { entityId, nodeId, isRenamed, observe, queueGhost, flush, cancelPending, dispose: cancelPending };
}
