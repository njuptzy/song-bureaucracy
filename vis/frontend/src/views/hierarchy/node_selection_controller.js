import { select } from 'd3';
import { toggleInstitutionGroupIds, hierarchyPathAfterInstitutionGroupToggle, removeExpandedSubtree, mergeExpansionPaths } from '../../domain/hierarchy_expansion.js';

/** Owns node input dispatch and expansion transitions; application selections use named actions. */
export function createNodeSelectionController({ expansion, getOpenRuns, subtreeIds, actions }) {
function bindNode(nodeGroup, node) {
    const toggleVirtualNode = (event) => {
      event.preventDefault();
      event.stopPropagation();
      expansion.pendingYearExpansion = null;
      actions.prepareVirtual(node.data);
      if (node.data.isInstitutionGroup) {
        const wasExpanded = expansion.expandedInstitutionGroupIds.includes(node.data.id);
        expansion.expandedInstitutionGroupIds = toggleInstitutionGroupIds(
          expansion.expandedInstitutionGroupIds,
          node.data.id,
          true
        );
        if (!wasExpanded) expansion.lastExpandedInstitutionGroupId = node.data.id;
        expansion.expandedHierarchyPath = hierarchyPathAfterInstitutionGroupToggle(
          expansion.expandedHierarchyPath,
          true,
        );
        if (wasExpanded) {
          const members = new Set(node.data.memberEntityIds || []);
          expansion.expandedHierarchyPath = expansion.expandedHierarchyPath.filter((id) => !members.has(id));
          if (members.has(expansion.lastExpandedHierarchyId)) expansion.lastExpandedHierarchyId = expansion.expandedHierarchyPath.at(-1) ?? null;
          const rowKeys = new Set([String(node.data.id), ...[...members].map(String)]);
          for (const key of getOpenRuns()) if (rowKeys.has(key.split("|")[0])) getOpenRuns().delete(key);
        }
        if (!wasExpanded) {
          actions.revealBranch(node.data);
          actions.renderGroupCandidate();
          return;
        }
      } else if (expansion.collapsedHierarchyIds.has(node.data.id)) {
        actions.revealBranch(node.data);
        expansion.collapsedHierarchyIds.delete(node.data.id);
      } else {
        expansion.collapsedHierarchyIds.add(node.data.id);
        expansion.expandedHierarchyPath = [];
        expansion.lastExpandedHierarchyId = null;
      }
      actions.refresh();
    };
    const nodeSelection = select(nodeGroup)
      .on("dblclick.dynamic-tree", (event) => {
        // 双击由下方 click 自行识别；这里只阻止浏览器选中页面文字。
        event.preventDefault();
        event.stopPropagation();
      })
      .on("click.dynamic-tree", (event) => {
        event.preventDefault();
        event.stopPropagation();
        // 双击设观察对象暂时停用：单击立即执行，不再等 NODE_DOUBLE_CLICK_MS 的双击判定。
        actions.flushPending();
        const run = () => {
          // 阅读详情或手动展开不结束本步变化；只解除旧展开态的自动恢复。
          actions.prepareClick();
          if (node.data.isVirtual) {
            toggleVirtualNode(event);
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          actions.selectEntity(node.data);
          expansion.pendingYearExpansion = null;
          if (node.data.childCount) {
            const expandedIndex = expansion.expandedHierarchyPath.indexOf(node.data.id);
            if (expandedIndex >= 0) {
              expansion.expandedHierarchyPath = removeExpandedSubtree(
                expansion.expandedHierarchyPath,
                subtreeIds(node.data.id)
              );
              expansion.lastExpandedHierarchyId = expansion.expandedHierarchyPath.at(-1) ?? null;
            } else {
              actions.revealBranch(node.data);
              const fallbackPath = node.ancestors().reverse().filter(ancestor => !ancestor.data.isVirtual).map(ancestor => ancestor.data.id);
              expansion.expandedHierarchyPath = mergeExpansionPaths(
                expansion.expandedHierarchyPath,
                fallbackPath,
                true
              );
              expansion.lastExpandedHierarchyId = node.data.id;
              actions.renderExpansionCandidate();
              return;
            }
          }
          actions.refresh();
        };
        run();
      });
    nodeSelection.on("keydown.dynamic-tree", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (node.data.isVirtual) {
        toggleVirtualNode(event);
      } else {
        event.preventDefault();
        event.stopPropagation();
        nodeGroup.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      }
    });
}

function bindGhost(nodeGroup, node) {
      const inspectGhost = (event) => {
        event.preventDefault();
        event.stopPropagation();
        actions.inspectGhost(node.data);
      };
      select(nodeGroup).on("click.ghost-detail", (event) => {
        event.preventDefault();
        event.stopPropagation();
        actions.queueGhost(node.data, () => inspectGhost(event));
      }).on("dblclick.ghost-detail", (event) => {
        event.preventDefault();
        event.stopPropagation();
      })
        .on("keydown.ghost-detail", (event) => {
          if (event.key === "Enter" || event.key === " ") inspectGhost(event);
        });
}
return { bindNode, bindGhost };
}
