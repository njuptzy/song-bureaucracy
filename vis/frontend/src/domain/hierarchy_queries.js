/**
 * 机构层级关系查询领域模块：过滤统称群体与治所节点，按史料出现次序提供父子边索引与祖先链查询。
 */
import { buildHierarchyEdgeIndex } from '../layout/hierarchy_layout.js';
import { hierarchyEdgesWithoutCollectives } from './snapshot.js';
import { hierarchyEdgesWithoutSeats } from './governance_seats.js';
import { compareInstitutionIdsBySourceOrder, compareInstitutionsBySourceOrder } from './institution_order.js';

/** Structural queries read the current snapshot; cache keys include all filtering sets. */
export function createHierarchyQueries({ getData, getIndex, getSnapshot, getEdges }) {
  let hierarchyEdgeIndexCache = { sourceEdges: null, collectiveIds: null, index: buildHierarchyEdgeIndex() };
  function entityActive(entityId) {
    if (getSnapshot()) return getSnapshot().entityIds.has(entityId);
    const timepoints = getData().timepoints[String(entityId)] || [];
    return timepoints.length > 0;
  }

  function hierarchyEdgesForView() {
    return hierarchyEdgeIndexForView().edges;
  }

  function hierarchyEdgeIndexForView() {
    const sourceEdges = getEdges();
    if (
      hierarchyEdgeIndexCache.sourceEdges !== sourceEdges
      || hierarchyEdgeIndexCache.collectiveIds !== getIndex().collectiveEntityIds
      || hierarchyEdgeIndexCache.seatIds !== getIndex().seatEntityIds
    ) {
      hierarchyEdgeIndexCache = {
        sourceEdges,
        collectiveIds: getIndex().collectiveEntityIds,
        seatIds: getIndex().seatEntityIds,
        index: buildHierarchyEdgeIndex(
          hierarchyEdgesWithoutSeats(
            hierarchyEdgesWithoutCollectives(sourceEdges, getIndex().collectiveEntityIds),
            getIndex().seatEntityIds,
          ),
        ),
      };
    }
    return hierarchyEdgeIndexCache.index;
  }

  function childrenFor(entityId) {
    return hierarchyEdgeIndexForView().childrenFor(entityId);
  }

  function compareInstitutionIds(firstId, secondId) {
    return compareInstitutionIdsBySourceOrder(getIndex().entityMap, firstId, secondId);
  }

  function entityCategory(entity) {
    return entity.category || "中央机构";
  }

  function hierarchyRootEntities(category) {
    const hierarchyEdges = hierarchyEdgesForView();
    const childIds = new Set(hierarchyEdges.map((edge) => edge.child));
    return getData().entities.filter(
      (entity) => entity.type === "机构"
        && !getIndex().collectiveEntityIds.has(entity.id)
        && !getIndex().seatEntityIds.has(entity.id)
        && entityCategory(entity) === category
        && entityActive(entity.id)
        && !childIds.has(entity.id)
    );
  }

  function categoryFocus(category) {
    const roots = hierarchyRootEntities(category);
    return [...roots].sort(compareInstitutionsBySourceOrder)[0] || null;
  }

  function hierarchySubtreeIds(rootId) {
    return hierarchyEdgeIndexForView().subtreeIds(rootId);
  }
  return { entityActive, hierarchyEdgesForView, hierarchyEdgeIndexForView, childrenFor, compareInstitutionIds, entityCategory, hierarchyRootEntities, categoryFocus, hierarchySubtreeIds };
}
