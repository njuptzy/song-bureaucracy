/**
 * 层级视图全量节点图层渲染模块：区分虚拟分组节点、折叠汇总格、改隶虚影节点与真实机构（含内嵌编制展开卡）完成挂载与事件绑定。
 */
import { createHierarchyNodeShell, clipHierarchyNodeLabel, appendHiddenChildBars, appendJumpHighlight } from './renderer_nodes.js';
import { bindNodeHoverZoom, appendObservedNodeFrame, appendSelectedNodeFrame, appendCompositionNodeButton } from './node_chrome.js';
import { compositionDetailButtonVisible } from '../../domain/hierarchy_expansion.js';
import { fitDynamicNodeLabel } from '../../text/vertical_label.js';
import { ROW_RUN_BRACKET_GAP } from './collapsed_rows.js';

/** Node rendering consumes presentation facts and bounded drawing/interaction ports. */
export function createHierarchyNodeLayerRenderer({ readState, readNode, runs, marks, selection, onOpenComposition }) {
function render(layer, { templates, hierarchyNodes, nodeLayout, compositionFor,
  indicatorGeometryByNode, nodeLabelClipId }) {
  const expandedDetailNodes = [];
  const state = readState();
  const maxRunCount = Math.max(1, ...hierarchyNodes.filter((node) => node.data.isRun)
    .map((node) => node.data.memberTitles.length));
  for (const node of hierarchyNodes) {
    if (node.data.isLayoutRoot) continue;
    // 大类根（如“中央机构”）不再画出：左侧机构分类已标明当前大类，画面直接从各制度组开始。
    const facts = readNode(node, state);
    if (facts.skip) continue;
    const layout = nodeLayout.get(node);
    const { nodeGroup, label, polygonBounds, hitBounds } = createHierarchyNodeShell(layer, node, layout,
      templates, { selectedId: state.selectedId, previewId: state.previewId, titleColor: state.titleColor });
    const hiddenCount = node.data.hiddenCount || 0;
    if (hitBounds && !node.data.isGhost) bindNodeHoverZoom(nodeGroup, hitBounds);
    if (node.data.isRunClose) {
      // 同级最小间距是一整格，括号若画在窄位正中会离这一段太远：改贴在第一个机构框左侧。
      const siblings = node.parent?.children || [];
      const nextLayout = nodeLayout.get(siblings[siblings.indexOf(node) + 1]);
      const bracketX = nextLayout ? (nextLayout.left ?? nextLayout.x - 17) - ROW_RUN_BRACKET_GAP : layout.x;
      node.data.bracketX = bracketX;
      runs.close(nodeGroup, node.data, polygonBounds, bracketX - layout.x);
      continue;
    }
    if (node.data.isRun) {
      runs.node(nodeGroup, node.data, polygonBounds, label, maxRunCount);
      if (label && polygonBounds) clipHierarchyNodeLabel(label, nodeLabelClipId);
      continue;
    }
    if (hitBounds && facts.observed) {
      appendObservedNodeFrame(nodeGroup, hitBounds);
    }
    else if (hitBounds && facts.stepMark != null) marks.step(nodeGroup, hitBounds, facts.stepMark);
    if (!node.data.isVirtual && !node.data.isGhost && hitBounds) {
      nodeGroup.setAttribute("aria-pressed", String(facts.selected));
      // 选着一条上下级连线时不再突出某个机构，免得把关系详情误读成该机构的详情
      if (facts.selected && !state.relationSelected) appendSelectedNodeFrame(nodeGroup, hitBounds, label);
      marks.possible(nodeGroup, node.data.id, label);
    }
    if (!node.data.isVirtual) fitDynamicNodeLabel(label, node.data.title, polygonBounds);
    if (compositionFor(node)) {
      expandedDetailNodes.push(node);
      // 详情 SVG 自带同一根书脊，隐藏基础节点以免两层描边和文字叠在一起。
      nodeGroup.style.visibility = "hidden";
    }
    if (label && polygonBounds) clipHierarchyNodeLabel(label, nodeLabelClipId);
    if (!node.data.isVirtual && polygonBounds && hiddenCount > 0) {
      appendHiddenChildBars(nodeGroup, polygonBounds, hiddenCount);
    }

    const parentStatus = facts.parentStatus;
    if (hitBounds && parentStatus) marks.parent(nodeGroup, hitBounds, node.data, parentStatus);
    const renamedFromId = facts.renamedFromId;
    if (hitBounds && renamedFromId != null) marks.rename(nodeGroup, hitBounds, node.data, renamedFromId, parentStatus ? 1 : 0);
    if (hitBounds && !node.data.isGhost && !node.data.isVirtual) marks.rowChanges(nodeGroup, hitBounds, node.data);
    if (node.data.isGhost) {
      // 撤去的对象仍可核对详情，不因此清除本步变化或伪造当前编制。
      marks.ghost(nodeGroup, hitBounds, node.data);
      nodeGroup.style.pointerEvents = "auto";
      nodeGroup.style.cursor = "pointer";
      nodeGroup.setAttribute("role", "button");
      nodeGroup.setAttribute("tabindex", "0");
      selection.bindGhost(nodeGroup, node);
      if (facts.ghostObserved) {
        appendObservedNodeFrame(nodeGroup, hitBounds);
        marks.indicator(nodeGroup, node, hitBounds, indicatorGeometryByNode.get(node));
      }
      continue;
    }
    marks.indicator(nodeGroup, node, hitBounds, indicatorGeometryByNode.get(node));
    // 点击其他节点时会同步重绘，早于 selectedId 的 watch 清除标记，所以这里同时校验当前选中。
    if (polygonBounds && facts.jumpPulsing != null) appendJumpHighlight(nodeGroup, polygonBounds, facts.jumpPulsing);

    nodeGroup.setAttribute("aria-label", node.data.title);

    nodeGroup.style.cursor = "pointer";

    if (facts.compositionAvailable && compositionDetailButtonVisible({ isVirtual: node.data.isVirtual, isExpanded: facts.isExpanded, isSelected: facts.selected, isDetailOpen: Boolean(compositionFor(node)) }) && polygonBounds) {
      const buttonSize = 11;
      const buttonX = polygonBounds.x + polygonBounds.width - buttonSize - 3;
      appendCompositionNodeButton(nodeGroup, {
        className: "inline-composition-button",
        x: buttonX,
        y: polygonBounds.y + 3,
        ariaLabel: `展开${node.data.title}的编制关系`,
        titleText: "就地展开编制关系",
        onActivate: (event) => {
          event.preventDefault();
          event.stopPropagation();
          onOpenComposition(node.data.id);
        },
      });
    }

    // “进入编制视图”不再放在机构上，改由顶栏“编制视图”标签进入（见 compositionEntryEntity）。

    selection.bindNode(nodeGroup, node);
  }

  return expandedDetailNodes;
}
return { render };
}
