/**
 * 沿革图色带与连线悬停意图防抖状态机：平滑处理指针快速掠过空白间隙时的延迟恢复，避免全图高频闪烁。
 */
// 布局动画也会产生 enter/leave；只有屏幕坐标真的改变，才更新悬停对象。
// 机构聚焦和局部详情分开：同机构的官职全文仍可逐格切换。
/**
 * 创建带退出防抖延迟与版本令牌保护的悬停焦点状态机。
 * @param {object} options 聚焦回调、恢复回调、延迟毫秒数与初始焦点 ID
 * @returns {object} 包含 `move`、`exit`、`destroy` 等方法的状态机实例
 */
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

/**
 * 在目标 SVG 画布表面绑定指针移动、离开与窗口失焦事件以驱动悬停意图状态机。
 * @param {Element} surface 目标交互 DOM/SVG 容器
 * @param {object} options 目标解析函数与 `createHoverIntent` 配置项
 * @returns {() => void} 解绑并销毁监听器的清理函数
 */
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
