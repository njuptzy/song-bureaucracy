/**
 * 层级改隶预览与撤回时的平滑三次缓动 FLIP 几何插值工具。
 */
const MATRIX_KEYS = ["a", "b", "c", "d", "e", "f"];
const SIBLING_DURATION = 240;
const CHILD_DURATION = 260;
const LINK_DURATION = 180;

/**
 * 生成层级连线在动画前后帧配对用的唯一标识键。
 * @param {Element} link 连线 SVG 元素
 * @returns {string} 连线匹配键
 */
function linkKey(link) {
  return `${link.dataset.sourceEntityId || ""}>${link.dataset.targetEntityId || ""}:${link.getAttribute("points") || link.getAttribute("d") || ""}`;
}

/**
 * 沿祖先链检查节点是否未被 `display: none` 或 `visibility: hidden` 隐藏。
 * @param {Element|null} node 待检查节点
 * @returns {boolean} 是否可见
 */
function visible(node) {
  for (let current = node; current; current = current.parentNode) {
    if (current.style?.visibility === "hidden" || current.style?.display === "none") return false;
  }
  return true;
}

/** Screen matrices survive the complete tree redraw, including its new pan. */
export function captureReparentLayout(svg) {
  const frame = new Map();
  for (const node of svg.querySelectorAll(".dynamic-tree-node")) {
    if (node.closest?.(".hierarchy-drag-avatar")) continue;
    const id = node.dataset.layoutId || node.dataset.entityId;
    if (!id || !visible(node)) continue;
    const matrix = node.getScreenCTM?.();
    if (matrix) frame.set(String(id), { node, matrix });
  }
  frame.links = new Set([...svg.querySelectorAll(".dynamic-tree-link")].map(linkKey));
  return frame;
}

/**
 * 按线性插值进度计算起止仿射矩阵之间的中间 `matrix(...)` 字符串。
 * @param {object} from 起始矩阵
 * @param {object} to 目标矩阵
 * @param {number} progress `[0, 1]` 缓动进度
 * @returns {string} SVG `matrix(...)` 字符串
 */
function matrixValue(from, to, progress) {
  return `matrix(${MATRIX_KEYS.map((key) => from[key] + (to[key] - from[key]) * progress).join(" ")})`;
}

/**
 * 计算带延迟的三次缓出（ease-out cubic）归一化动画进度。
 * @param {number} elapsed 已流逝毫秒数
 * @param {number} delay 起始延迟毫秒数
 * @param {number} duration 持续毫秒数
 * @returns {number} `[0, 1]` 缓动进度值
 */
function progressAt(elapsed, delay, duration) {
  const t = Math.max(0, Math.min(1, (elapsed - delay) / duration));
  return 1 - (1 - t) ** 3;
}

/**
 * 记录节点行内 CSS 属性及优先级，返回动画结束后精确还原原样式的清理闭包。
 * @param {HTMLElement|SVGElement} node 目标元素
 * @param {string} property CSS 属性名
 * @returns {() => void} 样式恢复函数
 */
function rememberStyle(node, property) {
  const value = node.style.getPropertyValue(property);
  const priority = node.style.getPropertyPriority(property);
  return () => {
    if (value) node.style.setProperty(property, value, priority);
    else node.style.removeProperty(property);
  };
}

/** Animate the actual new tree nodes, never a second copy of the child. */
export function animateReparentLayout(svg, before, { childId, movingIds = [], reducedMotion = false, onFinish } = {}) {
  const view = svg.ownerDocument?.defaultView || globalThis;
  if (reducedMotion || !before?.size || !view.requestAnimationFrame) {
    onFinish?.();
    return () => {};
  }
  const after = captureReparentLayout(svg);
  const moves = [];
  const entering = [];
  const restores = [];
  const childKey = String(childId);
  const movingKeys = new Set([childKey, ...Array.from(movingIds, String)]);
  const enteringKeys = new Set();
  const readOpacity = (node) => {
    const value = view.getComputedStyle?.(node).opacity || node.style.getPropertyValue("opacity");
    const opacity = value === "" || value == null ? 1 : Number(value);
    return Number.isFinite(opacity) ? opacity : 1;
  };

  // Measure every destination before changing any transform: nested nodes must
  // not see a parent's temporary FLIP transform while computing their target.
  for (const [id, item] of after) {
    const previous = before.get(id);
    if (!previous?.matrix) {
      entering.push({ node: item.node, opacity: readOpacity(item.node) });
      enteringKeys.add(id);
      if (item.node.dataset.entityId) enteringKeys.add(item.node.dataset.entityId);
      restores.push(rememberStyle(item.node, "opacity"));
      continue;
    }
    const parentMatrix = item.node.parentNode?.getScreenCTM?.();
    if (!parentMatrix) continue;
    let from;
    let to;
    try {
      const inverse = parentMatrix.inverse();
      from = inverse.multiply(previous.matrix);
      to = inverse.multiply(item.matrix);
    } catch {
      continue;
    }
    if (!MATRIX_KEYS.every((key) => Number.isFinite(from[key]) && Number.isFinite(to[key]))) continue;
    if (!MATRIX_KEYS.some((key) => Math.abs(from[key] - to[key]) > 0.01)) continue;
    const originalTransform = item.node.getAttribute("transform");
    restores.push(() => {
      if (originalTransform == null) item.node.removeAttribute("transform");
      else item.node.setAttribute("transform", originalTransform);
    });
    moves.push({ node: item.node, from, to, child: movingKeys.has(id) || movingKeys.has(item.node.dataset.entityId) });
  }
  const links = [];
  for (const node of svg.querySelectorAll(".dynamic-tree-link")) {
    if (!visible(node) || before.links?.has(linkKey(node))) continue;
    const child = [node.dataset.targetEntityId, node.dataset.sourceEntityId]
      .some((id) => movingKeys.has(id) || enteringKeys.has(id));
    let length = 0;
    try { length = node.getTotalLength?.() || 0; } catch { /* Detached/unsupported SVG geometry. */ }
    const opacity = readOpacity(node);
    restores.push(rememberStyle(node, "opacity"));
    restores.push(rememberStyle(node, "stroke-dasharray"));
    restores.push(rememberStyle(node, "stroke-dashoffset"));
    links.push({ node, length, opacity: Number.isFinite(opacity) ? opacity : 1, delay: child ? SIBLING_DURATION + CHILD_DURATION : SIBLING_DURATION });
  }
  for (const move of moves) move.node.setAttribute("transform", matrixValue(move.from, move.to, 0));
  for (const item of entering) item.node.style.setProperty("opacity", "0");
  for (const link of links) {
    link.node.style.setProperty("opacity", "0");
    if (link.length > 0) {
      link.node.style.setProperty("stroke-dasharray", `${link.length} ${link.length}`);
      link.node.style.setProperty("stroke-dashoffset", String(link.length));
    }
  }
  let frame = null;
  let started = null;
  let finished = false;
  const cleanup = () => {
    if (finished) return;
    finished = true;
    if (frame != null) view.cancelAnimationFrame(frame);
    for (const restore of restores) restore();
  };
  const tick = (timestamp) => {
    if (finished) return;
    if (started == null) started = timestamp;
    const elapsed = timestamp - started;
    for (const move of moves) {
      const progress = progressAt(elapsed, move.child ? SIBLING_DURATION : 0, move.child ? CHILD_DURATION : SIBLING_DURATION);
      move.node.setAttribute("transform", matrixValue(move.from, move.to, progress));
    }
    for (const link of links) {
      const progress = progressAt(elapsed, link.delay, LINK_DURATION);
      link.node.style.setProperty("opacity", String(link.opacity * progress));
      if (link.length > 0) link.node.style.setProperty("stroke-dashoffset", String(link.length * (1 - progress)));
    }
    for (const item of entering) {
      const progress = progressAt(elapsed, SIBLING_DURATION + CHILD_DURATION, LINK_DURATION);
      item.node.style.setProperty("opacity", String(item.opacity * progress));
    }
    if (elapsed >= SIBLING_DURATION + CHILD_DURATION + LINK_DURATION) {
      cleanup();
      onFinish?.();
    }
    else frame = view.requestAnimationFrame(tick);
  };
  frame = view.requestAnimationFrame(tick);
  return cleanup;
}
