/**
 * 机构层级视图领域树构建器：融合当前年份存续截面、制度分组虚拟容器、手动展开路径、同级折叠与改隶虚影计划。
 */
import { CATEGORY_NAMES } from '../../design/tokens.js';
import { groupInstitutionRootIds, institutionGroupId } from '../../domain/central_groups.js';
import { rowYearChanges } from '../../layout/row_collapse.js';
import { createHierarchyQueries } from '../../domain/hierarchy_queries.js';
import { createHierarchyForest } from '../../domain/hierarchy_forest.js';
import { createHierarchyRows } from './row_model.js';

/** Owns expansion and folding state, independently of DOM, pan and evidence panels. */
export function createHierarchyModel({ getData, getIndex, getSnapshot, getEdges, getSelection,
  getChangeTimeline, getGhostPlan, ghostTreeNode, onYearExpanded }) {
  const expansion = { expandedHierarchyPath: [], expandedInstitutionGroupIds: [],
    lastExpandedHierarchyId: null, lastExpandedInstitutionGroupId: null,
    collapsedHierarchyIds: new Set(), pendingYearExpansion: null };
  const queries = createHierarchyQueries({ getData, getIndex, getSnapshot, getEdges });
  const { hierarchyRootEntities, hierarchyEdgesForView } = queries;
  const rows = createHierarchyRows({ queries, expansion, getSelection, getSnapshot, getIndex, getChangeTimeline });
  const forest = createHierarchyForest({ queries, expansion, getIndex, getSelection, getGhostPlan,
    ghostTreeNode, collapseRowChildren: rows.collapseRowChildren });
  function expandAllChangedBranches(year) {
    const category = getSelection().category;
    const snapshot = getSnapshot();
    if (!snapshot || !category || !CATEGORY_NAMES.includes(category)) return false;
    const rootIds = hierarchyRootEntities(category).map((entity) => entity.id);
    expansion.collapsedHierarchyIds.delete(`category:${category}`);
    expansion.expandedInstitutionGroupIds = groupInstitutionRootIds(rootIds, getIndex().entityMap, category, getIndex().institutionGroupNames[category] || [])
      .map(({ group }) => institutionGroupId(category, group));
    expansion.lastExpandedInstitutionGroupId = expansion.expandedInstitutionGroupIds[0] ?? null;
    if (!getChangeTimeline()) {
      expansion.pendingYearExpansion = year;
      return false;
    }
    expansion.pendingYearExpansion = null;
    const parents = new Map();
    for (const edge of hierarchyEdgesForView()) {
      if (!parents.has(edge.child)) parents.set(edge.child, []);
      parents.get(edge.child).push(edge.parent);
    }
    const { chars } = rowYearChanges(getChangeTimeline(), year, {
      renamedFrom: snapshot.renamedFrom || new Map(),
      parentsOf: (id) => parents.get(id) || [],
    });
    expansion.expandedHierarchyPath = [...chars]
      .filter(([id, list]) => list.includes("下") && snapshot.entityIds.has(id) && getIndex().entityMap.get(id)?.type === "机构")
      .map(([id]) => id);
    expansion.lastExpandedInstitutionGroupId = expansion.expandedInstitutionGroupIds[0] ?? null;
    expansion.lastExpandedHierarchyId = expansion.expandedHierarchyPath.at(-1) ?? null;
    onYearExpanded();
    return true;
  }
  function categoryForestData(category) {
    const result = forest.categoryForestData(category);
    Object.assign(expansion, result.expansion);
    return result.forest;
  }
  return { expansion, rows, queries, hierarchyTreeData: forest.hierarchyTreeData,
    categoryForestData, expandAllChangedBranches };
}
