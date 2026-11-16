/**
 * 机构沿革焦点谱系追踪、展开多选状态与悬停意图状态机模块
 * 收拢：evolution_focus + evolution_expansion + focus_selection + hover_intent
 */

// ---------------------------------------------------------------------------
// 1. 前后向演变谱系追踪与焦点子图集合求解（原 evolution_focus）
// ---------------------------------------------------------------------------

const SAME_MOMENT = 0.05;

export function traceLineage(links, seeds) {
  const ids = new Set(seeds);
  const onChain = new Set();
  const usable = links.filter((link) => link.source !== link.target && Number.isFinite(link.moment));
  for (const forward of [true, false]) {
    const arrived = new Map(seeds.map((id) => [id, forward ? -Infinity : Infinity]));
    const queue = [...seeds];
    while (queue.length) {
      const id = queue.shift();
      const at = arrived.get(id);
      for (const link of usable) {
        if ((forward ? link.source : link.target) !== id) continue;
        if (forward ? link.moment < at - SAME_MOMENT : link.moment > at + SAME_MOMENT) continue;
        const next = forward ? link.target : link.source;
        onChain.add(link);
        ids.add(next);
        for (const peer of usable) {
          if (Math.abs(peer.moment - link.moment) >= SAME_MOMENT) continue;
          if (forward ? peer.target === link.target : peer.source === link.source) {
            onChain.add(peer);
            ids.add(forward ? peer.source : peer.target);
          }
        }
        const previous = arrived.get(next);
        if (previous === undefined || (forward ? link.moment < previous : link.moment > previous)) {
          arrived.set(next, link.moment);
          queue.push(next);
        }
      }
    }
  }
  return { ids, links: onChain };
}

export function buildDirectFocus({ orgs, links, selectedId, selectedIds, parentOf, visibleIds = [] }) {
  const orgById = new Map(orgs.map((org) => [org.id, org]));
  const candidates = selectedIds == null ? [selectedId]
    : Array.isArray(selectedIds) || selectedIds instanceof Set ? [...selectedIds] : [];
  const seeds = [...new Set(candidates.filter(id => orgById.has(id)))];
  if (!seeds.length) return null;

  const parentById = new Map();
  for (const org of orgById.values()) {
    const parent = parentOf(org);
    if (parent && orgById.has(parent.id)) parentById.set(org.id, parent.id);
  }

  const adjacency = new Map();
  for (const { source, target } of links) {
    if (!orgById.has(source) || !orgById.has(target)) continue;
    if (!adjacency.has(source)) adjacency.set(source, new Set());
    if (!adjacency.has(target)) adjacency.set(target, new Set());
    adjacency.get(source).add(target);
    adjacency.get(target).add(source);
  }
  const relationIds = new Set(seeds);
  let frontier = [...seeds];
  for (let depth = 0; depth < 3 && frontier.length; depth += 1) {
    const next = [];
    for (const id of frontier) {
      for (const neighbor of adjacency.get(id) || []) {
        if (relationIds.has(neighbor)) continue;
        relationIds.add(neighbor);
        next.push(neighbor);
      }
    }
    frontier = next;
  }
  for (const id of traceLineage(links.filter((link) => orgById.has(link.source) && orgById.has(link.target)), seeds).ids) relationIds.add(id);
  const ids = new Set(relationIds);
  for (const id of visibleIds) {
    if (!orgById.has(id)) continue;
    const seen = new Set([id]);
    for (let parent = parentById.get(id); parent != null && !seen.has(parent); parent = parentById.get(parent)) {
      if (relationIds.has(parent)) {
        ids.add(id);
        break;
      }
      seen.add(parent);
    }
  }

  const expandableIds = new Set(ids);
  for (const id of [...ids]) {
    const seen = new Set([id]);
    for (let parent = parentById.get(id); parent != null && !seen.has(parent); parent = parentById.get(parent)) {
      ids.add(parent);
      seen.add(parent);
    }
  }
  return { ids, relationIds, expandableIds };
}

// ---------------------------------------------------------------------------
// 2. 下属分组展开与多机构联合聚焦选择状态（原 evolution_expansion + focus_selection）
// ---------------------------------------------------------------------------

export function isDirectExpanded(state, id) {
  if (state.collapsed.has(id)) return false;
  return state.expanded.has(id) || state.autoExpanded.has(id);
}

export function toggleDirectExpansion(state, id) {
  if (isDirectExpanded(state, id)) {
    state.expanded.delete(id);
    state.collapsed.add(id);
  } else {
    revealDirectExpansion(state, id);
  }
}

export function revealDirectExpansion(state, id) {
  state.collapsed.delete(id);
  state.expanded.add(id);
}

export function updateFocusSelection(state, id, { toggle = false, preserve = false } = {}) {
  const valid = value => Number.isSafeInteger(value) && value > 0;
  const input = Array.isArray(state?.ids) || state?.ids instanceof Set ? [...state.ids] : [];
  const ids = [...new Set(input.filter(valid))];
  const activeId = ids.includes(state?.activeId) ? state.activeId : ids.at(-1) ?? null;
  if (id == null) return { ids: [], activeId: null };
  if (!valid(id)) return { ids, activeId };
  if (toggle) {
    if (!ids.includes(id)) return { ids: [...ids, id], activeId: id };
    const remaining = ids.filter(value => value !== id);
    return { ids: remaining, activeId: activeId === id ? remaining.at(-1) ?? null : activeId };
  }
  if (preserve) return { ids: ids.includes(id) ? ids : [...ids, id], activeId: id };
  return { ids: [id], activeId: id };
}

// ---------------------------------------------------------------------------
// 3. 悬停意图防抖状态机与 DOM 事件绑定（原 hover_intent）
// ---------------------------------------------------------------------------

export function createHoverIntent({
  focus, restore, delay = 100, setTimer = setTimeout, clearTimer = clearTimeout,
  initialId = null,
}) {
  let owner = initialId, detail = null, point = null, timer = null;
  let version = 0, destroyed = false;
  const cancelExit = () => {
    version += 1;
    if (timer != null) clearTimer(timer);
    timer = null;
  };
  const closeDetail = () => {
    const previous = detail;
    detail = null;
    previous?.leave?.();
  };
  const restoreOwner = () => {
    const hadOwner = owner != null;
    owner = null;
    closeDetail();
    if (hadOwner) restore();
  };
  return {
    move(event, target) {
      if (destroyed || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return;
      const moved = !point || point.x !== event.clientX || point.y !== event.clientY;
      point = { x: event.clientX, y: event.clientY };
      if (!moved || event.buttons || event.pointerType === 'touch') return;
      if (target?.keepCurrent) {
        cancelExit();
        closeDetail();
        return;
      }
      if (target?.id == null) {
        closeDetail();
        if (owner != null && timer == null) {
          const token = ++version;
          timer = setTimer(() => {
            if (destroyed || token !== version) return;
            timer = null;
            restoreOwner();
          }, delay);
        }
        return;
      }
      cancelExit();
      const nextDetail = target.detail || null;
      const changedOwner = owner !== target.id;
      if (changedOwner || detail !== nextDetail) closeDetail();
      if (changedOwner) {
        owner = target.id;
        focus(owner, { reorder: target.reorder !== false });
      }
      if (detail !== nextDetail) {
        detail = nextDetail;
        detail?.enter?.(event);
      } else detail?.move?.(event);
    },
    exit() {
      if (destroyed) return;
      cancelExit();
      point = null;
      restoreOwner();
    },
    destroy() {
      destroyed = true;
      cancelExit();
      closeDetail();
      owner = null;
      point = null;
    },
  };
}

export function bindHoverIntent(surface, { resolveTarget, ...options }) {
  const hover = createHoverIntent(options);
  const move = event => hover.move(event, resolveTarget(event.target));
  const exit = () => hover.exit();
  const viewport = surface.ownerDocument.defaultView;
  surface.addEventListener('pointermove', move);
  surface.addEventListener('pointerleave', exit);
  surface.addEventListener('pointercancel', exit);
  viewport.addEventListener('blur', exit);
  return () => {
    surface.removeEventListener('pointermove', move);
    surface.removeEventListener('pointerleave', exit);
    surface.removeEventListener('pointercancel', exit);
    viewport.removeEventListener('blur', exit);
    hover.destroy();
  };
}
