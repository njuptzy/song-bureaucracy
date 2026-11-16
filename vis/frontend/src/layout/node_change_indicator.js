/**
 * @module node_change_indicator
 * 机构节点前后结构变化指示器（过去/未来最近变化徽标）的文案、几何布局与无障碍标签工具。
 */

/**
 * 节点变化指示器的固定几何尺寸配置（半径与间距）。
 * @type {Readonly<{gap: number, radius: number}>}
 */
export const NODE_CHANGE_INDICATOR_GEOMETRY = Object.freeze({
  gap: 4,
  radius: 9.5,
});

/**
 * 根据节点前后结构变化摘要生成过去/未来变化指示项列表。
 * @param {{past?: {year: number, distance: number, label?: string}, future?: {year: number, distance: number, label?: string}}|null|undefined} summary - 节点前后变化摘要
 * @returns {Array<{kind: string, label: string, title: string}>} 过滤空项后的指示器条目数组
 */
export function nodeChangeIndicatorItems(summary) {
  return [
    summary?.past ? {
      kind: "past",
      label: summary.past.distance === 0 ? "←" : `-${summary.past.distance}`,
      title: summary.past.distance === 0
        ? `同年上一次变化：${summary.past.year}年${summary.past.label || ""}；点击跳转到该时刻并展开变化`
        : `最近过去变化：${summary.past.year}年（距今${summary.past.distance}年）；点击跳转到该年并展开变化`,
    } : null,
    summary?.future ? {
      kind: "future",
      label: summary.future.distance === 0 ? "→" : `+${summary.future.distance}`,
      title: summary.future.distance === 0
        ? `同年下一次变化：${summary.future.year}年${summary.future.label || ""}；点击跳转到该时刻并展开变化`
        : `最近未来变化：${summary.future.year}年（${summary.future.distance}年后）；点击跳转到该年并展开变化`,
    } : null,
  ].filter(Boolean);
}

/**
 * 计算节点变化指示器各项的圆心坐标与整体包围盒尺寸。
 * @param {Array<{kind: string, label: string, title: string}>} items - 指示器条目数组
 * @returns {{width: number, height: number, centerY: number, items: Array<object>}} 布局尺寸与带坐标的条目列表
 */
export function nodeChangeIndicatorLayout(items) {
  const { gap, radius } = NODE_CHANGE_INDICATOR_GEOMETRY;
  const slotCenterX = {
    past: radius,
    future: radius * 2 + gap + radius,
  };
  const positionedItems = (items || []).map((item) => ({
    ...item,
    centerX: slotCenterX[item.kind] ?? radius,
    radius,
  }));
  return {
    width: positionedItems.length ? radius * 4 + gap : 0,
    height: radius * 2,
    centerY: radius,
    items: positionedItems.map((item) => ({
      ...item,
      centerY: radius,
    })),
  };
}

/**
 * 生成节点前后结构变化指示器的无障碍朗读标签（aria-label）。
 * @param {string} title - 节点或虚拟分组名称
 * @param {{past?: {year: number, distance: number}, future?: {year: number, distance: number}}|null|undefined} summary - 节点前后变化摘要
 * @param {boolean} [isVirtual=false] - 是否为虚拟分组节点
 * @returns {string} 无障碍描述文本
 */
export function nodeChangeIndicatorAriaLabel(title, summary, isVirtual = false) {
  const parts = [];
  if (summary?.past) {
    parts.push(`最近过去结构变化在${summary.past.year}年，相距${summary.past.distance}年`);
  }
  if (summary?.future) {
    parts.push(`最近未来结构变化在${summary.future.year}年，相距${summary.future.distance}年`);
  }
  return `${title}${isVirtual ? "组内" : ""}前后结构变化：${parts.join("；")}`;
}
