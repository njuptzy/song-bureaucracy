/**
 * 层级节点特殊状态徽章与文字标记绘制模块：渲染“独立”“上级未载”、存废不确定虚线编码及分步变更简字标识。
 */
import { svgElement } from '../../design/svg.js';
import { svgLocalBounds } from '../../stage/svg_geometry.js';
const PARENT_STATUS_MARKS = {
  independent: {
    text: "独立",
    tip: (title) => `${title}：由原上级拆分而出，原文明确此时独立`,
  },
  unparented: {
    text: "上级未载",
    tip: (title) => `${title}：有存续记录，但当前没有可确定的有效上级关系`,
  },
};
// 小字基线距节点底边。节点底边线宽 2（外扩 1）；底边到下一层连线横段约 11.6，
// 8px 字配 2px 描边：字顶离开底边线，字底不碰连线。
const PARENT_STATUS_MARK_OFFSET = 9.5;
const PARENT_STATUS_MARK_CLEARANCE = 13; // 指向该节点的箭头终点须落在小字之下

/** Decoration only: the model supplies historical labels and destinations. */
export function createNodeMarks({ ghostDestinationText, hasMoveArrow, titleOf, paper }) {
const NODE_CHANGE_PAPER = paper;
function styleGhostNode(nodeGroup, bounds, nodeData) {
  for (const child of [...nodeGroup.children]) child.style.opacity = "0.35";
  nodeGroup.style.pointerEvents = "none";
  nodeGroup.removeAttribute("role");
  nodeGroup.removeAttribute("tabindex");
  nodeGroup.classList.add("step-ghost-node");
  nodeGroup.setAttribute("aria-label", `${nodeData.title}（${nodeData.ghostTag}）`);
  if (!bounds) return;
  const gap = 4;
  nodeGroup.appendChild(svgElement("rect", {
    class: "step-ghost-frame",
    x: bounds.x - gap,
    y: bounds.y - gap,
    width: bounds.width + gap * 2,
    height: bounds.height + gap * 2,
    rx: 3,
    fill: "none",
    stroke: "#a23a26",
    "stroke-opacity": 0.55,
    "stroke-width": 1.2,
    "stroke-dasharray": "2 2.5",
  }));
  // 标注放在节点下方，避开上方的前后变化圆圈。
  const tag = svgElement("text", {
    class: "cls-39",
    x: bounds.x + bounds.width / 2,
    y: bounds.y + bounds.height + gap + 10,
    "text-anchor": "middle",
  });
  tag.style.fontSize = "9px";
  tag.style.fontWeight = "600";
  tag.style.fill = "#a23a26";
  tag.textContent = nodeData.ghostTag;
  nodeGroup.appendChild(tag);
  if (nodeData.ghostTag !== "移出") return;
  // 移出：虚影本身淡化后不易察觉，标签改为朱红底白字。去向优先由移出箭头表达：
  // 有箭头时只写“移出”，避免并排标签相互重叠；画不出箭头（新位置不在画布）
  // 时才在下方补一行去向。完整去向见悬停提示。
  const tip = svgElement("title");
  tip.textContent = `${nodeData.title}：移出至${ghostDestinationText(nodeData.ghostOf, Infinity)}`;
  nodeGroup.appendChild(tip);
  if (!hasMoveArrow(nodeData.id)) {
    const line = svgElement("text", {
      class: "cls-39",
      x: bounds.x + bounds.width / 2,
      y: bounds.y + bounds.height + gap + 21,
      "text-anchor": "middle",
    });
    line.style.fontSize = "8px";
    line.style.fill = "#a23a26";
    line.textContent = `→${ghostDestinationText(nodeData.ghostOf, 3)}`;
    nodeGroup.appendChild(line);
  }
  tag.style.fill = NODE_CHANGE_PAPER;
  tag.style.opacity = "1";
  nodeGroup.appendChild(tag);
  const box = svgLocalBounds(tag);
  const width = box?.width ? box.width + 8 : tag.textContent.length * 9 + 8;
  const pill = svgElement("rect", {
    class: "step-ghost-move-tag",
    x: bounds.x + bounds.width / 2 - width / 2,
    y: bounds.y + bounds.height + gap + 2,
    width,
    height: 11,
    rx: 2,
    fill: "#a23a26",
  });
  nodeGroup.insertBefore(pill, tag);
  const frame = nodeGroup.querySelector(".step-ghost-frame");
  frame?.setAttribute("stroke-opacity", "0.9");
  frame?.setAttribute("stroke-width", "1.4");
}

function appendParentStatusMark(nodeGroup, bounds, nodeData, kind) {
  const spec = PARENT_STATUS_MARKS[kind];
  const mark = svgElement("text", {
    class: `cls-39 parent-status-mark ${kind === "unparented" ? "unparented-mark" : "independent-mark"}`,
    x: bounds.x + bounds.width / 2,
    // 紧贴节点底部，落在节点与下一层总线之间的空隙内。
    y: bounds.y + bounds.height + PARENT_STATUS_MARK_OFFSET,
    "text-anchor": "middle",
  });
  mark.style.fontSize = "8px";
  mark.style.fill = "#918069";
  mark.style.visibility = "visible";
  // 小字会压在变化虚线框（底边外 4）上；以纸色描边留白盖住字下的虚线，不挪动布局。
  mark.style.stroke = "#f5f3ec";
  mark.style.strokeWidth = "2px";
  mark.style.strokeLinejoin = "round";
  mark.style.paintOrder = "stroke";
  mark.textContent = spec.text;
  const tip = svgElement("title");
  tip.textContent = spec.tip(nodeData.title);
  mark.appendChild(tip);
  nodeGroup.appendChild(mark);
}

function appendRenameMark(nodeGroup, bounds, nodeData, fromId, line = 0) {
  const fromTitle = titleOf(fromId);
  const shown = fromTitle;
  const group = svgElement("g", { class: "rename-mark" });
  group.style.visibility = "visible";
  const centerX = bounds.x + bounds.width / 2;
  // 底衬中线对齐变化框底边（节点底边外 4）；与“上级未载”同时出现时顺延一行。
  const centerY = bounds.y + bounds.height + 4 + line * 11;
  const text = svgElement("text", {
    class: "cls-39",
    x: centerX,
    y: centerY,
    "text-anchor": "middle",
    "dominant-baseline": "central",
  });
  text.style.fontSize = "8px";
  const oldName = svgElement("tspan");
  oldName.style.fill = "#6f5a44";
  oldName.textContent = `原${shown}`;
  const tag = svgElement("tspan", { dx: "2" });
  tag.style.fill = "#a0432e";
  tag.textContent = "改名";
  text.append(oldName, tag);
  const backing = svgElement("rect", { rx: 2, ry: 2 });
  backing.style.fill = "#f5f3ec";
  backing.style.stroke = "#a0432e";
  backing.style.strokeWidth = "0.6px";
  const tip = svgElement("title");
  tip.textContent = `${nodeData.title}：由${fromTitle}改名而来，为同一机构；原下级随之留在本机构下`;
  group.append(backing, text, tip);
  nodeGroup.appendChild(group);
  // 字宽随字体而定，挂进文档后按实际大小铺底衬；取不到尺寸时按每字 8 估算。
  let width = (shown.length + 3) * 8;
  try {
    const box = svgLocalBounds(text);
    if (box?.width) width = box.width;
  } catch { /* 未渲染时用估算值 */ }
  backing.setAttribute("x", String(centerX - width / 2 - 2.5));
  backing.setAttribute("y", String(centerY - 6));
  backing.setAttribute("width", String(width + 5));
  backing.setAttribute("height", "12");
}

function appendStepChangeFrame(nodeGroup, bounds, label) {
  const gap = 4;
  const frame = svgElement("rect", {
    style: "visibility: visible",
    class: "step-change-frame",
    x: bounds.x - gap,
    y: bounds.y - gap,
    width: bounds.width + gap * 2,
    height: bounds.height + gap * 2,
    rx: 3,
    fill: "none",
    stroke: "#a23a26",
    "stroke-width": 1.6,
    "stroke-dasharray": "4 2.5",
    "pointer-events": "none",
  });
  nodeGroup.appendChild(frame);
}
return { styleGhostNode, appendParentStatusMark, appendRenameMark, appendStepChangeFrame };
}
