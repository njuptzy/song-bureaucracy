/**
 * 机构层级树纯几何布局引擎：基于 D3 树布局与真实几何包络执行制度组锚定、分支紧凑打包、空间避让与水平平移边界计算。
 */
import * as d3 from 'd3';
import { anchorBranchToGroup, fitRangeShift, hierarchyCardSeparation, hierarchyPackingBranches,
  hierarchyPanBounds, institutionGroupCenterX, nextHierarchyLayerY, pushOverlappingBranches,
  virtualBusRange, virtualBusY } from './hierarchy_layout.js';
import { expansionAnchorId } from '../domain/hierarchy_expansion.js';

/** Compute geometry only. Input nodes are a fresh d3 hierarchy; no DOM or reactive state is read.
 * Dimensions are supplied by the caller so the same algorithm works with every glyph.
 * The returned maps share these nodes, allowing rendering and hit targets to use one geometry.
 */
export function layoutHierarchy(root, {
  area, compositionGeometries, virtualSize, templatePolygonBounds, indicatorLayouts,
  expandedInstitutionGroupIds, expandedHierarchyPath, showVirtualNodes, contentShift,
  leftColumnFolded, INLINE_DETAIL_BOUNDS, INSTITUTION_BRANCH_GAP, ROW_RUN_CLOSE_WIDTH,
  NODE_VIEWPORT_OUTSET,
}) {
  // 变化气泡位于子节点上方；为真实层级之间预留独立空隙，
  // 避免第三层气泡侵入第二层节点的底部区域。
  const depthGap = 150;
  // 大类根不画出，制度组标题占其原位，下方各层随之上移。
  const categoryTitleY = area.top + 17.15;
  const institutionGroupY = categoryTitleY;
  const institutionDepthY = institutionGroupY + 66;
  const compositionFor = (node) => compositionGeometries.get(node.data.id);
  const virtualNodeWidth = (node) => Math.max(
    virtualSize.width,
    node.data.title.length * 17.14 + 24
  );
  const nodeLeftExtent = (node) => {
    if (node.data.isRunClose) return ROW_RUN_CLOSE_WIDTH / 2;
    if (node.data.isVirtual) return virtualNodeWidth(node) / 2;
    return compositionFor(node)
      ? Math.abs(compositionFor(node).left)
      : 17;
  };
  const nodeRightExtent = (node) => {
    if (node.data.isRunClose) return ROW_RUN_CLOSE_WIDTH / 2;
    if (node.data.isVirtual) return virtualNodeWidth(node) / 2;
    return compositionFor(node)
      ? Math.max(17, compositionFor(node).right)
      : 17;
  };
  d3.tree()
    .nodeSize([52, depthGap])
    .separation(hierarchyCardSeparation(root, nodeLeftExtent, nodeRightExtent))(root);
  // 同级严格排成一行，不错位分行（不再为省空间压缩排布）；放不下时靠左右平移查看。
  const hierarchyNodes = root.descendants();

  // 先按标题宽度分配各组的初始锚点；机构定位完成后，标题再对齐本组机构中心。
  // 随后的避让整组平移，保留标题与机构之间的对齐关系。
  const areaCenterX = (area.left + area.right) / 2;
  const institutionGroupNodes = (root.children || []).filter(
    (node) => node.data.isInstitutionGroup
  );
  const expandedInstitutionGroupIdSet = new Set(expandedInstitutionGroupIds);
  const expandedInstitutionGroupNodes = institutionGroupNodes.filter(
    (node) => expandedInstitutionGroupIdSet.has(node.data.id)
  );
  const institutionGroupRowX = new Map();
  if (institutionGroupNodes.length) {
    const nodeWidths = institutionGroupNodes.map(virtualNodeWidth);
    const availableGap = institutionGroupNodes.length > 1
      ? ((area.right - area.left) - d3.sum(nodeWidths)) / (institutionGroupNodes.length - 1)
      : 22;
    const groupGap = Math.max(12, Math.min(22, availableGap));
    const rowWidth = d3.sum(nodeWidths) + groupGap * (institutionGroupNodes.length - 1);
    let cursorX = areaCenterX - rowWidth / 2;
    for (const [index, node] of institutionGroupNodes.entries()) {
      const width = nodeWidths[index];
      institutionGroupRowX.set(node.data.id, cursorX + width / 2);
      cursorX += width + groupGap;
    }
  }

  // 空间展开保持制度组及各分支的原始相对位置；超宽内容只通过整体平移浏览。
  const expandedBranchCenterX = new Map();
  let focusedBranchNode = null;
  for (const expandedInstitutionGroupNode of institutionGroupNodes) {
    let branchCenterX = institutionGroupRowX.get(expandedInstitutionGroupNode.data.id)
      ?? areaCenterX;
    if (expandedInstitutionGroupNode.descendants().length <= 1) {
      expandedBranchCenterX.set(expandedInstitutionGroupNode.data.id, branchCenterX);
      continue;
    }
    const branchNodes = expandedInstitutionGroupNode.descendants().slice(1);
    // 已展开的分支始终全部保留，不再以单条展开路径为锚点。
    const anchorId = expansionAnchorId(expandedHierarchyPath, true);
    const branchFocus = branchNodes.find((node) => node.data.id === anchorId);
    if (branchFocus) focusedBranchNode = branchFocus;
    const minOffset = d3.min(
      branchNodes,
      (node) => node.x - expandedInstitutionGroupNode.x - nodeLeftExtent(node)
    );
    const maxOffset = d3.max(
      branchNodes,
      (node) => node.x - expandedInstitutionGroupNode.x + nodeRightExtent(node)
    );
    const branchWidth = maxOffset - minOffset;
    const viewportWidth = area.right - area.left;
    if (branchFocus) {
      // 展开大机构时让它仍位于所属制度组正下方；超宽的下级树交给视口拖动，
      // 不能为了塞满画布把父节点漂到相邻制度组下面。
      branchCenterX = anchorBranchToGroup(
        branchCenterX,
        expandedInstitutionGroupNode.x,
        branchFocus.x
      );
    } else if (institutionGroupNodes.length === 1) {
      branchCenterX = branchWidth <= viewportWidth
        ? Math.max(
          area.left - minOffset,
          Math.min(area.right - maxOffset, branchCenterX)
        )
        : areaCenterX - (minOffset + maxOffset) / 2;
    }
    expandedBranchCenterX.set(expandedInstitutionGroupNode.data.id, branchCenterX);
  }

  const nodeVerticalOffsets = (node) => {
    if (node.data.isVirtual) {
      const height = virtualSize.height;
      return { top: -height / 2, bottom: height / 2 };
    }
    return {
      top: compositionFor(node)
        ? INLINE_DETAIL_BOUNDS.top
        : templatePolygonBounds.y - 196.11,
      bottom: compositionFor(node)
        ? INLINE_DETAIL_BOUNDS.bottom
        : templatePolygonBounds.y + templatePolygonBounds.height - 196.11,
    };
  };
  const noVirtualNodeY = new Map();
  if (!showVirtualNodes) {
    for (const node of hierarchyNodes) {
      if (!node.parent) {
        noVirtualNodeY.set(node, (147.15 + contentShift));
        continue;
      }
      const parentY = noVirtualNodeY.get(node.parent) ?? (147.15 + contentShift);
      const parentOffsets = nodeVerticalOffsets(node.parent);
      const childOffsets = nodeVerticalOffsets(node);
      noVirtualNodeY.set(node, nextHierarchyLayerY(
        parentY,
        parentOffsets.bottom,
        childOffsets.top,
        24,
      ));
    }
  }

  // 制度组是新增的一层导航，不能再完整占用旧树的一层高度。
  // 一级机构贴近制度组，后续真实上下级仍沿用设计稿的层间距。
  // 下属虚拟分组只是矮横框：它与上级、与组内机构之间都按真实层级
  // 相同的净空紧贴排布，不再各占一整层层高。
  const layerYCache = new Map();
  const hierarchyLayerY = (node) => {
    if (layerYCache.has(node)) return layerYCache.get(node);
    let y;
    if (!showVirtualNodes) y = noVirtualNodeY.get(node) ?? (147.15 + contentShift);
    else if (node.depth === 0) y = categoryTitleY;
    else if (node.depth === 1) y = institutionGroupY;
    else if (node.depth === 2) y = institutionDepthY;
    else y = hierarchyLayerY(node.parent) + depthGap;
    layerYCache.set(node, y);
    return y;
  };

  const nodeLayout = new Map(hierarchyNodes.map((node) => {
    let x;
    if (node.depth === 0) {
      x = areaCenterX;
    } else if (node.data.isInstitutionGroup) {
      x = institutionGroupRowX.get(node.data.id) ?? areaCenterX;
    } else {
      const institutionGroupAncestor = node.ancestors().find(
        (ancestor) => ancestor.data.isInstitutionGroup
      );
      x = institutionGroupAncestor
        ? (expandedBranchCenterX.get(institutionGroupAncestor.data.id) ?? areaCenterX)
        + node.x - institutionGroupAncestor.x
        : areaCenterX + node.x - root.x;
    }
    const y = hierarchyLayerY(node);
    if (node.data.isVirtual) {
      const width = virtualNodeWidth(node);
      const height = virtualSize.height;
      return [node, { x, y, top: y - height / 2, bottom: y + height / 2, width, height }];
    }
    return [node, {
      x,
      y,
      left: x + (
        compositionFor(node)
          ? compositionFor(node).left
          : -17
      ),
      right: x + (
        compositionFor(node) ? compositionFor(node).right : 17
      ),
      top: y + (
        compositionFor(node)
          ? INLINE_DETAIL_BOUNDS.top
          : templatePolygonBounds.y - 196.11
      ),
      bottom: y + (
        compositionFor(node)
          ? INLINE_DETAIL_BOUNDS.bottom
          : templatePolygonBounds.y + templatePolygonBounds.height - 196.11
      ),
    }];
  }));

  // 标题和机构的初始坐标来源不同（折叠组仍会显示合并格），不能沿用标题行的位置。
  // 先居中再计算连线和碰撞，让标题宽度也参与整组避让，避免归属线向一侧伸出长尾。
  for (const node of institutionGroupNodes) {
    nodeLayout.get(node).x = institutionGroupCenterX(node, nodeLayout);
  }

  // 碰撞与绘制共用折线路由，防止只避让节点，却把另一组的线压进空隙。
  // 中央到各制度组的公共总线不属于单组占位；组内连线随整组一起移动。
  const linksFromNode = (node) => {
    if (!node.children?.length || node.data.isLayoutRoot) return [];
    // “收起”小牌是操作而非机构，不与上级连线。
    const linkChildren = node.children.filter((child) => !child.data.isRunClose);
    if (!linkChildren.length) return [];
    const source = nodeLayout.get(node);
    const targets = linkChildren.map((child) => nodeLayout.get(child));
    // 大类根与制度组只是分组标题，不是层级里的一级：大类根不与制度组连线；
    // 制度组以浅色归属线连接组内机构，与真实机构隶属线区分。
    if (Boolean(node?.data?.isVirtual && String(node.data.id).startsWith("category:"))) return [];
    if (node.data.isInstitutionGroup) {
      const busY = virtualBusY(source.bottom, Math.min(...targets.map((target) => target.top)), node.depth);
      const [left, right] = virtualBusRange(source.x, targets.map((target) => target.x));
      return [
        { points: [[source.x, source.bottom], [source.x, busY]], style: "group-bracket" },
        { points: [[left, busY], [right, busY]], style: "group-bracket" },
        ...targets.map((target) => ({
          points: [[target.x, busY], [target.x, target.top]], style: "group-bracket",
        })),
      ];
    }
    if (node.data.isVirtual) {
      const busY = virtualBusY(
        source.bottom, Math.min(...targets.map((target) => target.top)), node.depth,
      );
      const [left, right] = virtualBusRange(source.x, targets.map((target) => target.x));
      // 虚拟分组（如三司下的“勾院与帐籍审核”）不是真实上级：落到各下级的竖段按最近的真实祖先绑定关系，可点看依据
      let ancestor = node.parent;
      while (ancestor?.data.isVirtual) ancestor = ancestor.parent;
      const realParentId = ancestor && !ancestor.data.isLayoutRoot ? ancestor.data.id : null;
      return [
        { points: [[source.x, source.bottom], [source.x, busY]] },
        { points: [[left, busY], [right, busY]] },
        ...targets.map((target, index) => ({
          points: [[target.x, busY], [target.x, target.top]],
          relation: realParentId != null && !linkChildren[index].data.isRun
            ? { sourceId: realParentId, targetId: linkChildren[index].data.id } : null,
        })),
      ];
    }
    return targets.map((target, index) => {
      const middleY = (source.bottom + target.top) / 2;
      return {
        points: [
          [source.x, source.bottom], [source.x, middleY],
          [target.x, middleY], [target.x, target.top],
        ],
        // 合并格不是单个机构，连线不绑定上下级关系
        endpoints: linkChildren[index].data.isRun ? null : { sourceId: node.data.id, targetId: linkChildren[index].data.id },
      };
    });
  };


  // 虚拟节点开启时按制度组打包；关闭后则直接按真实根机构打包。
  // 两种模式都必须让整条分支一起平移，否则点击展开真实机构后，各根分支
  // 仍可能互相覆盖。占位按实际高度分段，不把最深层宽度扩成整高矩形。
  const packingBranchNodes = hierarchyPackingBranches(
    root.children,
    showVirtualNodes,
  );
  if (packingBranchNodes.length > 1) {
    const branches = packingBranchNodes
      .map((branchNode) => {
        const branchNodes = branchNode.descendants();
        const bounds = [];
        for (const node of branchNodes) {
          const layout = nodeLayout.get(node);
          bounds.push({
            left: layout.left ?? layout.x - (layout.width || 34) / 2,
            right: layout.right ?? layout.x + (layout.width || 34) / 2,
            top: layout.top,
            bottom: layout.bottom,
          });
          const indicator = indicatorLayouts.get(node.data.id);
          if (indicator) {
            const top = node.data.isVirtual
              ? layout.top
              : layout.y + templatePolygonBounds.y - 196.11;
            bounds.push({
              left: layout.x - indicator.width / 2,
              right: layout.x + indicator.width / 2,
              top: top - indicator.height - 2,
              bottom: top - 2,
            });
          }
          for (const { points } of linksFromNode(node)) {
            for (let index = 1; index < points.length; index += 1) {
              const [a, b] = [points[index - 1], points[index]];
              bounds.push({
                left: Math.min(a[0], b[0]), right: Math.max(a[0], b[0]),
                top: Math.min(a[1], b[1]), bottom: Math.max(a[1], b[1]),
              });
            }
          }
        }
        return { id: branchNode.data.id, bounds };
      });
    const packedBranches = pushOverlappingBranches(branches, INSTITUTION_BRANCH_GAP);
    // 推开时制度组标题随本组机构一起移动：标题若留在原位，被推开的机构就离开了自己的标题，
    // 几组的总线首尾相接连成一条，分不清各机构属于哪一组。
    const branchMovingNodes = (branchNode) => branchNode.descendants();
    const groupById = new Map(
      packingBranchNodes.map((node) => [node.data.id, node]),
    );
    const shiftLayout = (layout, delta) => {
      if (!layout || !delta) return;
      layout.x += delta;
      if (layout.left != null) layout.left += delta;
      if (layout.right != null) layout.right += delta;
    };
    for (const { id, offset: delta } of packedBranches) {
      const group = groupById.get(id);
      if (!group) continue;
      if (!delta) continue;
      branchMovingNodes(group).forEach((node) => {
        shiftLayout(nodeLayout.get(node), delta);
      });
    }
    // 推开后整体放得下却越出画布边缘（推开只向右）时，整体平移回画布内，免得一进来就要拖动。
    const packedLayouts = packingBranchNodes.flatMap(branchMovingNodes).map((node) => nodeLayout.get(node)).filter(Boolean);
    const packedLeft = d3.min(packedLayouts, (layout) => layout.left ?? layout.x - (layout.width || 34) / 2);
    const packedRight = d3.max(packedLayouts, (layout) => layout.right ?? layout.x + (layout.width || 34) / 2);
    if (packedRight - packedLeft <= area.right - area.left) {
      const inward = packedLeft < area.left ? area.left - packedLeft
        : packedRight > area.right ? area.right - packedRight : 0;
      if (inward) packedLayouts.forEach((layout) => shiftLayout(layout, inward));
    }
  }

  if (focusedBranchNode?.children?.length) {
    const descendantLayouts = focusedBranchNode.descendants()
      .slice(1)
      .map((node) => nodeLayout.get(node));
    const descendantLeft = d3.min(
      descendantLayouts,
      (layout) => layout.left ?? layout.x - (layout.width || 34) / 2
    );
    const descendantRight = d3.max(
      descendantLayouts,
      (layout) => layout.right ?? layout.x + (layout.width || 34) / 2
    );
    const descendantShift = fitRangeShift(
      descendantLeft,
      descendantRight,
      area.left + 18,
      area.right - 18
    );
    if (descendantShift) {
      descendantLayouts.forEach((layout) => {
        layout.x += descendantShift;
        if (layout.left != null) layout.left += descendantShift;
        if (layout.right != null) layout.right += descendantShift;
      });
    }
  }

  // 视口边缘按观察红框的真实外沿计算，并留 3px 间隙，避免与裁剪边界重合。
  const nodeStrokeOutset = NODE_VIEWPORT_OUTSET;
  const horizontalBounds = [...nodeLayout.values()].map((layout) => ({
    left: (layout.left ?? layout.x - (layout.width || 34) / 2) - nodeStrokeOutset,
    right: (layout.right ?? layout.x + (layout.width || 34) / 2) + nodeStrokeOutset,
  }));
  const contentLeft = d3.min(horizontalBounds, (bounds) => bounds.left) ?? area.left;
  const contentRight = d3.max(horizontalBounds, (bounds) => bounds.right) ?? area.right;
  const contentWidth = contentRight - contentLeft;
  const viewportWidth = area.right - area.left;
  let { minPan, maxPan } = hierarchyPanBounds(
    contentLeft, contentRight, area.left, area.right,
  );
  // 左栏折起后视口变宽：放得下的树在视口里居中，不再只做最小纠偏而贴在原位置
  if (leftColumnFolded && contentWidth <= viewportWidth) {
    minPan = maxPan = (area.left + area.right) / 2 - (contentLeft + contentRight) / 2;
  }
  const contentTop = (d3.min([...nodeLayout.values()], (layout) => layout.top) ?? area.top) - NODE_VIEWPORT_OUTSET;
  const contentBottom = (d3.max([...nodeLayout.values()], (layout) => layout.bottom) ?? area.bottom) + NODE_VIEWPORT_OUTSET;
  const contentHeight = contentBottom - contentTop;
  const viewportHeight = area.bottom - area.top;
  const { minPan: minPanY, maxPan: maxPanY } = hierarchyPanBounds(
    contentTop, contentBottom, area.top, area.bottom,
  );
  return { hierarchyNodes, nodeLayout, linksFromNode, compositionFor,
    contentLeft, contentRight, contentWidth, viewportWidth, contentHeight, viewportHeight,
    minPan, maxPan, minPanY, maxPanY };
}
