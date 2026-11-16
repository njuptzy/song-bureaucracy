import { svgElement } from '../../design/svg.js';
/**
 * 安全设置 SVG 节点的纯文本内容。
 * @param {Node|null} node 目标节点
 * @param {string|number|null|undefined} text 文本值
 */
const setText = (node, text) => { if (node) node.textContent = String(text ?? ''); };

/** Draw only the node shell; historical state and interactions stay in the host. */
export function createHierarchyNodeShell(layer, node, layout, {
  templateGroup, emperorRect, emperorText, templatePolygonBounds,
}, { selectedId, previewId, titleColor }) {
  const nodeGroup = node.data.isVirtual
    ? layer.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "g")
    : templateGroup.cloneNode(true);
  nodeGroup.classList.add("dynamic-tree-node");
  nodeGroup.dataset.layoutId = String(node.data.id);
  if (previewId === node.data.id) nodeGroup.classList.add("hierarchy-drop-preview");
  nodeGroup.setAttribute("role", "button");
  nodeGroup.setAttribute("tabindex", "0");
  if (!node.data.isVirtual && !node.data.isGhost && !node.data.isRun) nodeGroup.dataset.entityId = String(node.data.id);
  if (node.data.isVirtual) {
    nodeGroup.dataset.virtualRole = node.data.isInstitutionGroup ? "institution-group" : "category-root";
    nodeGroup.setAttribute("aria-label", `${node.data.title}，${node.data.childCount}项`);
    const rootRect = emperorRect.cloneNode(true);
    rootRect.style.removeProperty("display");
    rootRect.setAttribute("x", String(-layout.width / 2));
    rootRect.setAttribute("y", String(-layout.height / 2));
    rootRect.setAttribute("width", String(layout.width));
    rootRect.setAttribute("height", String(layout.height));
    rootRect.removeAttribute("opacity");
    rootRect.style.removeProperty("opacity");
    const rootLabel = emperorText.cloneNode(true);
    rootLabel.style.removeProperty("display");
    rootLabel.removeAttribute("opacity");
    rootLabel.style.removeProperty("opacity");
    rootLabel.removeAttribute("transform");
    rootLabel.setAttribute("x", "0");
    rootLabel.setAttribute("y", "0");
    rootLabel.setAttribute("text-anchor", "middle");
    rootLabel.setAttribute("dominant-baseline", "central");
    setText(rootLabel, node.data.title);
    if (node.data.isInstitutionGroup || node.data.isCategoryTitle) {
      // 分组标题：墨色，与机构名同一字体、常规字重。方正清刻只有一个字重，设 700 会由浏览器
      // 人工加粗，Safari 与新开的 Chrome 加得很重，与原稿不符，故固定为 400。
      nodeGroup.classList.add("virtual-title-node");
      rootLabel.style.fill = titleColor;
      rootLabel.style.fontWeight = "400";
      nodeGroup.append(rootLabel);
    } else {
      nodeGroup.append(rootRect, rootLabel);
    }
    nodeGroup.setAttribute("transform", `translate(${layout.x} ${layout.y})`);
  } else {
    nodeGroup.setAttribute("transform", `translate(${layout.x - 763.56} ${layout.y - 196.11})`);
  }
  const label = nodeGroup.querySelector("text");
  if (!node.data.isVirtual) setText(label, node.data.title);
  if (label && !node.data.isVirtual && !node.data.isGhost && !node.data.isRun) label.dataset.entityId = String(node.data.id);
  // 深色填充只留给选中的机构；展开与否由下面挂着的一行表明，不再另行加深。
  if (!node.data.isVirtual && node.data.id !== selectedId) {
    nodeGroup.querySelector("g.cls-81")?.remove();
  }
  layer.appendChild(nodeGroup);

  const polygonBounds = node.data.isVirtual ? null : templatePolygonBounds;
  const hitBounds = node.data.isRunClose ? null : node.data.isVirtual
    ? { x: -layout.width / 2, y: -layout.height / 2, width: layout.width, height: layout.height }
    : polygonBounds;
  if (hitBounds) {
    const hitArea = layer.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "rect");
    hitArea.classList.add("dynamic-tree-node-hit-area");
    hitArea.setAttribute("x", String(hitBounds.x));
    hitArea.setAttribute("y", String(hitBounds.y));
    hitArea.setAttribute("width", String(hitBounds.width));
    hitArea.setAttribute("height", String(hitBounds.height));
    hitArea.setAttribute("fill", "transparent");
    hitArea.setAttribute("pointer-events", "all");
    hitArea.setAttribute("aria-hidden", "true");
    nodeGroup.insertBefore(hitArea, nodeGroup.firstChild);

  }

  return { nodeGroup, label, polygonBounds, hitBounds };
}

/**
 * 使用指定 `clipPath` 包裹机构竖排标题节点以防溢出书脊边框。
 * @param {SVGElement|null} label 标题文本节点
 * @param {string} clipId `clipPath` 元素 ID
 */
export function clipHierarchyNodeLabel(label, clipId) {
  if (!label?.parentNode) return;
  const group = svgElement('g', { 'clip-path': `url(#${clipId})` }, label.ownerDocument);
  label.parentNode.insertBefore(group, label); group.appendChild(label);
}

/**
 * 在收起下属分支的机构节点底部绘制对数刻度堆叠横条，提示隐藏子机构数量级。
 * @param {SVGGElement} group 机构节点 `<g>`
 * @param {{ x: number, y: number, width: number, height: number }} bounds 节点包围盒
 * @param {number} hiddenCount 隐藏的下属机构数量
 */
export function appendHiddenChildBars(group, bounds, hiddenCount) {
  const count = Math.min(5, Math.max(1, Math.ceil(Math.log2(hiddenCount + 1))));
  for (let i = 0; i < count; i += 1) group.appendChild(svgElement('rect', {
    x: bounds.x + 1, y: bounds.y + bounds.height - 4 - i * 3,
    width: bounds.width - 2, height: 1.8, fill: '#563905', opacity: '.55',
  }, group.ownerDocument));
}

/**
 * 为搜索定位或变化跳转命中的机构节点绘制双层脉冲高亮光环。
 * @param {SVGGElement} group 机构节点 `<g>`
 * @param {{ x: number, y: number, width: number, height: number }} bounds 节点包围盒
 * @param {boolean} pulsing 是否启用脉冲动画类名
 */
export function appendJumpHighlight(group, bounds, pulsing) {
  for (const [className,inset] of [['jump-highlight-halo',7],['jump-highlight-ring',3.5]]) {
    group.appendChild(svgElement('rect', {
      class: className + (pulsing ? ' pulsing' : ''),
      x: bounds.x-inset, y: bounds.y-inset, width: bounds.width+inset*2,
      height: bounds.height+inset*2, rx: inset, 'aria-hidden': 'true',
    }, group.ownerDocument));
  }
}
