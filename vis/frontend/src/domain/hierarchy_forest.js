import { buildInstitutionGroupNodes, entityInstitutionGroup, institutionGroupId } from './central_groups.js';

/** Builds display-only grouping nodes without altering institutional edges. */
export function createHierarchyForest({ queries, expansion, getIndex, getSelection, getGhostPlan,
  ghostTreeNode, collapseRowChildren }) {
  const { hierarchyRootEntities, compareInstitutionIds, entityCategory, childrenFor, hierarchySubtreeIds } = queries;
  function hierarchyTreeData(rootId, depth = 0, visiting = new Set()) {
    const entity = getIndex().entityMap.get(rootId);
    if (!entity || visiting.has(rootId)) return null;
    const nextVisiting = new Set(visiting).add(rootId);
    const allChildren = childrenFor(rootId)
      .map((edge) => edge.child)
      .filter((id) => !nextVisiting.has(id))
      .sort(compareInstitutionIds);
    const shouldExpand = expansion.expandedHierarchyPath.includes(rootId);
    // 本步撤去/移出的下级以虚影留在原分组中（只在该机构展开时显示）。
    const ghosts = (getGhostPlan()?.childGhosts.get(rootId) || [])
      .filter((ghost) => !allChildren.includes(ghost.id));
    const ghostTag = new Map(ghosts.map((ghost) => [ghost.id, ghost.tag]));
    const childIdsWithGhosts = [...allChildren, ...ghosts.map((ghost) => ghost.id)].sort(compareInstitutionIds);
    const childTree = (id, childDepth) => getSelection().visibleEntityIds && !getSelection().visibleEntityIds.has(id) ? null : (ghostTag.has(id)
      ? ghostTreeNode(id, ghostTag.get(id))
      : hierarchyTreeData(id, childDepth, nextVisiting));
    const shownChildren = shouldExpand ? childIdsWithGhosts : [];
    return {
      id: rootId,
      title: entity.title,
      childCount: allChildren.length,
      hiddenCount: shouldExpand ? 0 : allChildren.length,
      children: collapseRowChildren(rootId, shownChildren
        .map((id) => childTree(id, depth + 1))
        .filter(Boolean), rootId),
    };
  }

  function categoryForestData(category) {
    const nextExpansion = { ...expansion };
    const roots = hierarchyRootEntities(category).map((entity) => entity.id);
    const orderedRoots = roots.sort(compareInstitutionIds);
    // 虚影也占据制度组；仅剩观察虚影时不能把该组当作空组折叠。
    const ghostRoots = [...(getGhostPlan()?.rootGhosts || new Map())]
      .filter(([id]) => !orderedRoots.includes(id) && getIndex().entityMap.get(id) && entityCategory(getIndex().entityMap.get(id)) === category);
    const ghostRootTag = new Map(ghostRoots);
    const rootsWithGhosts = [...orderedRoots, ...ghostRootTag.keys()].sort(compareInstitutionIds);
    const availableGroupIds = new Set(rootsWithGhosts.map((entityId) => {
      const entity = getIndex().entityMap.get(entityId);
      return institutionGroupId(category, entityInstitutionGroup(entity, category));
    }));
    const previousExpandedGroupIds = nextExpansion.expandedInstitutionGroupIds;
    nextExpansion.expandedInstitutionGroupIds = nextExpansion.expandedInstitutionGroupIds.filter((id) => availableGroupIds.has(id));
    if (!getSelection().stepReveal && previousExpandedGroupIds.length && !nextExpansion.expandedInstitutionGroupIds.length && orderedRoots.length) {
      const fallback = getIndex().entityMap.get(orderedRoots[0]);
      nextExpansion.lastExpandedInstitutionGroupId = institutionGroupId(
        category,
        entityInstitutionGroup(fallback, category)
      );
      nextExpansion.expandedInstitutionGroupIds = [nextExpansion.lastExpandedInstitutionGroupId];
    }
    const virtualId = `category:${category}`;
    const showRoots = !nextExpansion.collapsedHierarchyIds.has(virtualId);
    const rootTree = (id, depth) => getSelection().visibleEntityIds && !getSelection().visibleEntityIds.has(id) ? null : (ghostRootTag.has(id)
      ? ghostTreeNode(id, ghostRootTag.get(id))
      : hierarchyTreeData(id, depth));
    // 两种显示模式共用同一组真实机构和折叠键，只在最后决定是否保留标题层。
    // 手动收起制度组也保留真实机构的合并格，隐藏标题后仍能点开这些机构。
    const groups = showRoots ? buildInstitutionGroupNodes({
        rootIds: rootsWithGhosts,
        entityMap: getIndex().entityMap,
        category,
        groupNames: getIndex().institutionGroupNames[category] || [],
        expandedGroupIds: [...availableGroupIds],
        treeForRoot: (id) => rootTree(id, 2),
      })
      : [];
    for (const group of groups) {
      group.memberEntityIds = [...new Set(group.memberEntityIds.flatMap(hierarchySubtreeIds))];
      group.children = collapseRowChildren(group.id, group.children, null, {
        // 步进揭示的可见集合已由变化筛选决定，不再把变化机构合进普通汇总。
        force: !getSelection().stepReveal && !getSelection().visibleEntityIds && !nextExpansion.expandedInstitutionGroupIds.includes(group.id),
      });
    }
    const visibleRoots = getSelection().showVirtualNodes ? groups : groups.flatMap((group) => group.children);
    const shownRootIds = new Set(groups.flatMap((group) => group.children.flatMap((node) =>
      node.isRunClose || node.isGhost ? [] : node.isRun ? node.memberEntityIds : [node.id])));
    return { expansion: nextExpansion, forest: {
      id: virtualId,
      title: category,
      childCount: orderedRoots.length,
      hiddenCount: orderedRoots.filter((id) => !shownRootIds.has(id)).length,
      isVirtual: true,
      // 大类根（中央机构、路级机构等）始终是可见导航节点；关闭开关时
      // 只把它作为真实机构的布局根，隐藏制度组和下属分组这些辅助节点。
      isLayoutRoot: false,
      memberEntityIds: orderedRoots.flatMap(hierarchySubtreeIds),
      children: visibleRoots,
    } };
  }
  return { hierarchyTreeData, categoryForestData };
}
