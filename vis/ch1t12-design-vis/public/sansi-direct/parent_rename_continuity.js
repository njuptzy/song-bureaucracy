const EPS = 1e-6;

// 仅识别上级改名造成的连续分段，不合并数据中的隶属记录。
// 返回边界后的 interval 索引；有断档、自身事件或其他父项变化时保留接缝。
export function parentRenameBoundaries(org, links) {
  const boundaries = new Set();
  const spans = org.intervals || [];
  for (let i = 1; i < spans.length; i += 1) {
    const before = spans[i - 1], after = spans[i];
    const at = after.start;
    if (Math.abs(before.end - at) > EPS || before.exit || org.undated) continue;
    if ((org.events || []).some((event) => Math.abs(event.moment - at) <= EPS
      && ((event.type && event.type !== "record") || ["activate", "deactivate"].includes(event.effect)))) continue;
    const oldParents = new Set(before.parents || []), newParents = new Set(after.parents || []);
    const removed = [...oldParents].filter((id) => !newParents.has(id));
    const added = [...newParents].filter((id) => !oldParents.has(id));
    if (!removed.length || removed.length !== added.length) continue;
    const renames = links.filter((link) => link.kind === "rename" && Math.abs(link.moment - at) <= EPS
      && removed.includes(link.source) && added.includes(link.target));
    // 忽略重复证据；只有唯一的一对一改名能解释所有变化的父项时，才取消接缝。
    if (removed.every((id) => new Set(renames.filter((link) => link.source === id).map((link) => link.target)).size === 1)
      && added.every((id) => new Set(renames.filter((link) => link.target === id).map((link) => link.source)).size === 1)) {
      boundaries.add(i);
    }
  }
  return boundaries;
}

// SVG 矩形从左上角起，依次描上、右、下、左边；只省去共享的竖边。
// 保留 rect 本体，使填充、命中检测、选择和动画仍使用原有几何。
export function continuousRectDash(width, height, openLeft, openRight) {
  // 不等高家族框只省去共享高度，较高框多出的外轮廓仍须保留。
  if (typeof openLeft === "number" || typeof openRight === "number") {
    const length = (value) => value === true ? height : Math.max(0, Math.min(height, Number(value) || 0));
    const left = length(openLeft), right = length(openRight);
    return left || right ? `${width} ${right} ${width + 2 * height - right - left} ${left}` : null;
  }
  if (openLeft && openRight) return `${width} ${height} ${width} ${height}`;
  if (openLeft) return `${2 * width + height} ${height}`;
  if (openRight) return `${width} ${height} ${width + height} 0`;
  return null;
}
