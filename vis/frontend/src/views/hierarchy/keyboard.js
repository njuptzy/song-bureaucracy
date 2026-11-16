/**
 * 判断事件目标是否位于文本输入框、下拉框或可编辑富文本容器内，避免抢占用户输入按键。
 * @param {EventTarget|null} target 事件目标对象
 * @returns {boolean} 是否处于文本输入焦点内
 */
/**
 * 层级视图键盘交互控制器：处理左右方向键水平平移画布及输入控件焦点避让。
 */
export function defaultTypingTarget(target) {
  return typeof Element !== 'undefined' && target instanceof Element
    && Boolean(target.closest("input, textarea, select, [contenteditable=''], [contenteditable='true']"));
}

/** Keyboard navigation uses the same change targets as visible node controls. */
export function createHierarchyKeyboard({getSvg,getAnchorId,getSummary,titleOf,jumpTo,stepYear,
  panStep=160,isTypingTarget=defaultTypingTarget,pan:customPan}) {
  const pan=(...args)=>customPan ? customPan(...args) : panHierarchyHorizontally(...args);
  function panHierarchyHorizontally(direction, multiplier = 1) {
    const svg = getSvg();
    if (!svg?.__panHierarchyBy) return false;
    svg.__panHierarchyBy(-direction * panStep * multiplier);
    return true;
  }

  function jumpObservedChange(direction) {
    const id = getAnchorId();
    if (id == null) return false;
    const summary = getSummary({ data: { id } });
    const target = summary?.[direction < 0 ? "past" : "future"];
    // 未计算完或此方向没有变化时不跳转，尤其不能退回另一个方向。
    if (!target) return false;
    jumpTo({ id, title: titleOf(id) }, target);
    return true;
  }

  function onHierarchyKeydown(event) {
    if (!getSvg() || event.defaultPrevented || event.isComposing) return;
    if (event.ctrlKey || event.metaKey || event.altKey || isTypingTarget(event.target)) return;
    // 同时识别 key 与 code：中文输入法或非美式布局下 key 可能不是 +/-，物理键位仍可用。
    const yearStep = ["+", "="].includes(event.key) || ["Equal", "NumpadAdd"].includes(event.code)
      ? 1
      : ["-", "_"].includes(event.key) || ["Minus", "NumpadSubtract"].includes(event.code)
        ? -1
        : 0;
    if (yearStep) {
      event.preventDefault();
      stepYear(yearStep);
      return;
    }
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const direction = event.key === "ArrowLeft" ? -1 : 1;
      if (event.shiftKey) pan(direction, 3);
      else if (!event.repeat) jumpObservedChange(direction);
    }
  }
  return {panHierarchyHorizontally,jumpObservedChange,onHierarchyKeydown};
}
