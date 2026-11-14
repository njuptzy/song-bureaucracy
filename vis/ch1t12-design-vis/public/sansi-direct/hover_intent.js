// 布局动画也会产生 enter/leave；只有屏幕坐标真的改变，才更新悬停对象。
// 机构聚焦和局部详情分开：同机构的官职全文仍可逐格切换。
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
