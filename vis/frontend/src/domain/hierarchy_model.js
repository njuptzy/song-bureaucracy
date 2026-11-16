import { hierarchyEdgesWithoutCollectives, hierarchyEdgesWithoutSeats, intraYearFraction, timepointMoment, buildMomentSnapshot } from "./snapshot.js";
import { buildHierarchyEdgeIndex } from "../layout/hierarchy_layout.js";
import { createChangeText } from "./change_analysis.js";
import { rowYearChanges } from "../layout/hierarchy_motion.js";

/**
 * 顶层分类下制度分组（如三省六部、台谏、寺监等虚拟布局容器）聚合与节点构建工具。
 */
export const CENTRAL_GROUP_NAMES = [
  "宰辅与决策中枢",
  "三省六部与馆阁",
  "礼仪宗室与宫廷事务",
  "财赋农政与马政",
  "五监与工程教育",
  "司法监察",
  "寺监制度统称",
];

/**
 * 生成指定顶层分类下未归入具名制度组机构的兜底分组名。
 * @param {string} category 顶层机构分类名
 * @returns {string} 兜底分组名称（如 `'其他中央机构'`）
 */
export function otherInstitutionGroup(category) {
  return `其他${category}`;
}

/**
 * 构造制度分组虚拟节点的全局唯一稳定 ID。
 * @param {string} category 顶层机构分类名
 * @param {string} group 制度组名称
 * @returns {string} 虚拟分组节点 ID
 */
export function institutionGroupId(category, group) {
  return `institution-group:${category}:${group}`;
}

/**
 * 解析单个机构实体在给定分类下所属的制度组名称。
 * @param {object|null} entity 机构实体对象
 * @param {string} category 顶层机构分类名
 * @returns {string} 制度分组名称
 */
export function entityInstitutionGroup(entity, category) {
  return entity?.institution_group
    || (category === "中央机构" ? entity?.central_group : "")
    || otherInstitutionGroup(category);
}

/**
 * 将顶层根机构 ID 按制度组归类并按预设组序排列。
 * @param {number[]} rootIds 根机构实体 ID 列表
 * @param {Map<number, object>} entityMap 实体映射表
 * @param {string} category 顶层机构分类名
 * @param {string[]} [groupNames=[]] 预设制度组排序列表
 * @returns {Array<{ group: string, rootIds: number[] }>} 分组结果数组
 */
export function groupInstitutionRootIds(rootIds, entityMap, category, groupNames = []) {
  const grouped = new Map();
  for (const entityId of rootIds) {
    const group = entityInstitutionGroup(entityMap.get(entityId), category);
    if (!grouped.has(group)) grouped.set(group, []);
    grouped.get(group).push(entityId);
  }
  const known = groupNames.filter((group) => grouped.has(group));
  const extra = [...grouped.keys()]
    .filter((group) => !groupNames.includes(group))
    .sort((a, b) => a.localeCompare(b, "zh"));
  return [...known, ...extra].map((group) => ({ group, rootIds: grouped.get(group) }));
}

/**
 * 构建包含展开/收起状态与子树成员的制度分组虚拟树节点列表。
 * @param {object} options 根机构、实体映射、展开组 ID 集合与子树构造函数
 * @returns {Array<object>} 制度分组虚拟节点数组
 */
export function buildInstitutionGroupNodes({
  rootIds,
  entityMap,
  category,
  groupNames,
  expandedGroupId,
  expandedGroupIds,
  treeForRoot,
}) {
  const expandedIds = new Set(expandedGroupIds ?? (expandedGroupId ? [expandedGroupId] : []));
  return groupInstitutionRootIds(rootIds, entityMap, category, groupNames)
    .map(({ group, rootIds: groupedRootIds }) => {
      const id = institutionGroupId(category, group);
      const expanded = expandedIds.has(id);
      return {
        id,
        title: group,
        childCount: groupedRootIds.length,
        hiddenCount: expanded ? 0 : groupedRootIds.length,
        memberEntityIds: [...groupedRootIds],
        isVirtual: true,
        isInstitutionGroup: true,
        children: expanded ? groupedRootIds.map(treeForRoot).filter(Boolean) : [],
      };
    });
}

/**
 * 读取实体有效的正整数 `source_order` 字段值。
 * @param {object|null} entity 实体对象
 * @returns {number|null} 正整数次序或 `null`
 */
/**
 * 机构同级排序规则工具：严格优先遵循辞典/史料原始编排次序（`source_order`），缺省时以实体 ID 兜底。
 */
function validSourceOrder(entity) {
  const value = Number(entity?.source_order);
  return Number.isInteger(value) && value > 0 ? value : null;
}

/**
 * 对数值型或字符串型实体 ID 执行稳定升序比较。
 * @param {number|string} firstId 实体 ID A
 * @param {number|string} secondId 实体 ID B
 * @returns {number} 比较差值
 */
function compareEntityIds(firstId, secondId) {
  const firstNumber = Number(firstId);
  const secondNumber = Number(secondId);
  if (Number.isFinite(firstNumber) && Number.isFinite(secondNumber)) {
    return firstNumber - secondNumber;
  }
  return String(firstId ?? "").localeCompare(String(secondId ?? ""), "zh", { numeric: true });
}

/**
 * 按 `source_order` 升序比较两个机构对象（无 `source_order` 者排后并按 ID 兜底）。
 * @param {object|null} first 机构 A
 * @param {object|null} second 机构 B
 * @returns {number} 比较差值
 */
export function compareInstitutionsBySourceOrder(first, second) {
  const firstOrder = validSourceOrder(first);
  const secondOrder = validSourceOrder(second);
  if (firstOrder !== null || secondOrder !== null) {
    if (firstOrder === null) return 1;
    if (secondOrder === null) return -1;
    if (firstOrder !== secondOrder) return firstOrder - secondOrder;
  }

  const titleOrder = String(first?.title || "").localeCompare(
    String(second?.title || ""),
    "zh",
  );
  return titleOrder || compareEntityIds(first?.id, second?.id);
}

/**
 * 通过实体映射表按史料出现次序比较两个机构 ID。
 * @param {Map<number, object>} entityMap 实体映射表
 * @param {number} firstId 机构 ID A
 * @param {number} secondId 机构 ID B
 * @returns {number} 比较差值
 */
export function compareInstitutionIdsBySourceOrder(entityMap, firstId, secondId) {
  return compareInstitutionsBySourceOrder(entityMap.get(firstId), entityMap.get(secondId));
}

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

/**
 * 合并现有展开节点集合与新点击分支路径（非空间感知模式下直接替换为新路径）。
 * @param {Array<number|string>} currentIds 当前已展开 ID 列表
 * @param {Array<number|string>} nextPath 新目标路径 ID 列表
 * @param {boolean} spaceAware 是否开启空间感知多分支并存
 * @returns {Array<number|string>} 合并后的展开 ID 列表
 */
/**
 * 机构层级树与制度分组展开/收起路径纯函数状态机：支持空间感知多分支并存模式与单主干聚焦模式。
 */
export function mergeExpansionPaths(currentIds, nextPath, spaceAware) {
  if (!spaceAware) return [...nextPath];
  return [...new Set([...currentIds, ...nextPath])];
}

/**
 * 收起某个父节点时一并移除其子树下所有已展开的后代节点 ID。
 * @param {Array<number|string>} currentIds 当前已展开 ID 列表
 * @param {Iterable<number|string>} subtreeIds 待收起子树节点 ID 集合
 * @returns {Array<number|string>} 清理后的展开 ID 列表
 */
export function removeExpandedSubtree(currentIds, subtreeIds) {
  const removed = new Set(subtreeIds);
  return currentIds.filter((id) => !removed.has(id));
}

/**
 * 将经视口宽度预算裁剪后的可见候选展开节点列表固化为新展开态。
 * @param {{ candidateIds: Iterable<number|string> }} params 裁剪后的候选 ID
 * @returns {Array<number|string>} 新展开 ID 数组
 */
export function expansionAfterLayout({
  candidateIds,
}) {
  return [...candidateIds];
}

/**
 * 解析单主干聚焦模式下的主锚点节点 ID。
 * @param {Array<number|string>} expandedIds 已展开 ID 列表
 * @param {boolean} spaceAware 是否开启空间感知模式
 * @returns {number|string|null} 锚点节点 ID 或 `null`
 */
export function expansionAnchorId(expandedIds, spaceAware) {
  return spaceAware ? null : expandedIds[0] ?? null;
}

/**
 * 切换顶层制度分组虚拟节点的展开或收起状态。
 * @param {string[]} currentIds 当前已展开制度组 ID 列表
 * @param {string} clickedId 被点击的制度组 ID
 * @param {boolean} spaceAware 是否允许多制度组同时展开
 * @returns {string[]} 更新后的制度组展开列表
 */
export function toggleInstitutionGroupIds(currentIds, clickedId, spaceAware) {
  if (currentIds.includes(clickedId)) {
    return currentIds.filter((id) => id !== clickedId);
  }
  return spaceAware ? [...currentIds, clickedId] : [clickedId];
}

/**
 * 固化布局宽度核查后保留展开的制度分组 ID 列表。
 * @param {{ candidateIds: Iterable<string> }} params 候选制度组 ID
 * @returns {string[]} 保留展开的制度组列表
 */
export function institutionGroupsAfterLayout({
  candidateIds,
}) {
  return [...candidateIds];
}

/**
 * 切换顶层制度组后决定是否保留已展开的下层机构路径。
 * @param {Array<number|string>} currentIds 当前已展开机构 ID 列表
 * @param {boolean} spaceAware 是否开启空间感知模式
 * @returns {Array<number|string>} 更新后的机构展开路径
 */
export function hierarchyPathAfterInstitutionGroupToggle(currentIds, spaceAware) {
  return spaceAware ? [...currentIds] : [];
}

/**
 * 将多组展开的制度组收敛为仅保留最近操作的那一组。
 * @param {string[]} expandedIds 当前展开的制度组 ID 列表
 * @param {string|null} lastExpandedId 最近一次展开的制度组 ID
 * @returns {string[]} 收敛后的单元素或空数组
 */
export function collapseInstitutionGroups(expandedIds, lastExpandedId) {
  const focusId = expandedIds.includes(lastExpandedId)
    ? lastExpandedId
    : expandedIds.at(-1);
  return focusId ? [focusId] : [];
}

/**
 * 判断层级机构节点角落的“展开内嵌编制卡”按钮是否应当显示。
 * @param {{ isVirtual?: boolean, isExpanded?: boolean, isSelected?: boolean, isDetailOpen?: boolean }} state 节点状态
 * @returns {boolean} 按钮是否可见
 */
export function compositionDetailButtonVisible({
  isVirtual,
  isExpanded,
  isSelected,
  isDetailOpen,
}) {
  return !isVirtual && !isDetailOpen && (isExpanded || isSelected);
}

/**
 * 判断层级机构节点进入独立编制视图的快捷入口按钮是否可见。
 * @param {{ isVirtual?: boolean, isSelected?: boolean }} state 节点状态
 * @returns {boolean} 按钮是否可见
 */
export function compositionViewButtonVisible({
  isVirtual,
  isSelected,
}) {
  return !isVirtual && isSelected;
}

/**
 * 层级连线时间确定性视觉编码工具：区分精确纪年、`bounded` 区间未定边界与跨统称间接派生边，生成实线/末端虚线编码。
 */

// 隶属关系的模糊端点从区间起点生效（与截面计算一致），到区间终点才确定。
/**
 * 提取关系端点用于发生期判定的起始时刻（`bounded` 取区间下界）。
 * @param {object|null} row 时间点记录
 * @returns {number|null} 关系起始时刻
 */
const relationMomentOf = row => row?.time_type === 'bounded' ? row.year_start : timepointMoment(row);
/**
 * 计算时间点不确定区间完全落定（`settled`）的年份上界。
 * @param {object|null} row 时间点记录
 * @returns {number|null} 确定落定年份
 */
const settleYearOf = row => row?.time_type !== 'bounded' ? relationMomentOf(row)
  : (row.year_end ?? row.year_start) > row.year_start ? row.year_end : Infinity;

/**
 * 综合直连端点与统称派生来源关系计算整条层级边的时间精度等级与落定年份。
 * @param {object} edge 层级边对象
 * @param {Map<any, object>} points 时间点查找表
 * @param {Map<any, object>} relations 原始关系查找表
 * @returns {{ precision: string, settleYear: number }} 时间精度与落定年份
 */
function effectiveTiming(edge, points, relations) {
  const lookup = id => points.get(id) ?? points.get(Number(id)) ?? points.get(String(id));
  let ids = [edge?.subject_timepoint_id, edge?.object_timepoint_id];
  let momentOf = relationMomentOf;
  if (edge?.viaCollective != null) {
    // 与统称展开一致：上级→统称两端和实例端参与计算，成员关系的统称端不参与。
    const sourceId = edge.sourceRelationIds?.[0];
    const source = relations.get(String(sourceId)) ?? relations.get(sourceId);
    if (!source) return { precision: 'unknown', settleYear: Infinity };
    ids = [source.subject_id, source.object_id, edge.object_timepoint_id];
    momentOf = row => row?.year_start;
  }
  const contributors = ids.filter(id => id != null).map(lookup)
    .filter(row => row && ['exact', 'range', 'bounded'].includes(row.time_type))
    .map(row => ({ row, moment: momentOf(row) })).filter(item => Number.isFinite(item.moment));
  // 一端没有可用年份时，关系年份全部借自另一端的事件，与机构框一致按“可能”处理。
  if (edge?.viaCollective == null && contributors.length && contributors.length < ids.filter(id => id != null).length) {
    return { precision: 'borrowed', settleYear: Infinity };
  }
  const effective = edge?.effective_moment ?? edge?.effective_year;
  const target = Number.isFinite(effective) ? effective : Math.max(...contributors.map(item => item.moment));
  const controlling = contributors.filter(item => item.moment === target);
  if (!controlling.length) return { precision: 'unknown', settleYear: Infinity };
  const settleYear = Math.max(...controlling.map(({ row }) => settleYearOf(row)));
  if (controlling.some(({ row }) => row.time_type === 'bounded')) return { precision: 'bounded', settleYear };
  if (controlling.some(({ row }) => row.time_type === 'range' && row.year_end !== row.year_start)) return { precision: 'range', settleYear };
  return { precision: 'exact', settleYear };
}

// 使用本年截面选中的关系状态，不用聚合边其他年代的 periods 给本年贴标签。
// atMoment：当前查看的时刻。模糊端点的关系在区间终点之前画虚线，之后与确切记载一样画实线；不传时按未确定处理。
/**
 * 生成层级边完整的时间确定性编码描述（含虚线 dasharray、透明度与原因标签）。
 * @param {object} edge 层级边对象
 * @param {Map<any, object>} points 时间点查找表
 * @param {Map<any, object>} [relations=new Map()] 关系查找表
 * @param {Map<any, object>} [entities=new Map()] 实体查找表
 * @param {number|null} [atMoment=null] 当前观察时刻
 * @returns {object} 连线视觉编码对象
 */
export function hierarchyTimeEncoding(edge, points, relations = new Map(), entities = new Map(), atMoment = null) {
  const ids = new Set([edge?.subject_timepoint_id, edge?.object_timepoint_id].filter(id => id != null));
  let missingSource = false;
  // 统称展开还依赖中间来源的时间，不能只看派生边的新两端。
  for (const id of edge?.sourceRelationIds || []) {
    const relation = relations.get(String(id));
    if (!relation) missingSource = true;
    for (const key of ['subject_id', 'object_id']) if (relation?.[key] != null) ids.add(relation[key]);
  }
  const rows = [...ids].map(id => points.get(id) ?? points.get(Number(id)) ?? points.get(String(id)));
  const types = rows.map(row => row?.time_type);
  const bounded = types.includes('bounded');
  const incomplete = missingSource || !rows.length || types.some(type => !['exact', 'range', 'bounded'].includes(type));
  const label = bounded ? '含模糊纪年' : types.includes('range') ? '含区间纪年' : incomplete ? '纪年依据不完整' : '纪年明确';
  const endpoints = [
    { id: edge?.subject_timepoint_id, entityId: edge?.carriedFrom ?? edge?.parent, role: '上级端' },
    { id: edge?.object_timepoint_id, entityId: edge?.child, role: '下级端' },
  ].filter(endpoint => endpoint.id != null).map(endpoint => {
    const row = points.get(endpoint.id) ?? points.get(Number(endpoint.id)) ?? points.get(String(endpoint.id));
    const ownerId = row?.entity_id ?? endpoint.entityId;
    const entity = entities.get(ownerId) ?? entities.get(Number(ownerId)) ?? entities.get(String(ownerId));
    return { row, owner: entity?.title ? `“${entity.title}”的` : `${endpoint.role}的` };
  });
  const endpointRows = endpoints.map(endpoint => endpoint.row);
  const calculable = row => ['exact', 'range', 'bounded'].includes(row?.time_type) && Number.isFinite(row?.year_start);
  const yearOf = row => row.year_start;
  const inputs = endpoints.map(({ row, owner }) => {
    if (!row) return `${owner}时间记录未加载`;
    const raw = `${owner}“${row.time || '纪年未载'}”`;
    if (!calculable(row)) return `${raw}未定年，不参与计算`;
    const year = yearOf(row);
    if (row.time_type === 'bounded') {
      return row.year_end != null && row.year_end !== row.year_start
        ? `${raw}按${row.year_start}—${row.year_end}年解析，自${year}年起可能、${row.year_end}年起确定`
        : `${raw}按规则取${year}年`;
    }
    return row.time_type === 'range' && row.year_end !== row.year_start
      ? `${raw}为${row.year_start}—${row.year_end}年，取起点${year}年`
      : `${raw}对应${year}年`;
  });
  const years = endpointRows.filter(calculable).map(yearOf);
  const effective = edge?.effective_year;
  let result = '';
  if (Number.isFinite(effective)) {
    result = edge?.viaCollective != null
      ? `统称展开取来源关系与实例纪年中较晚者，为${effective}年`
      : years.length && Math.max(...years) === effective
        ? `${years.length > 1 ? '取两端较晚年份' : '取可定年的一端'}，为${effective}年`
        : `该关系采用${effective}年`;
  }
  const { precision: effectivePrecision, settleYear } = effectiveTiming(edge, points, relations);
  // 与机构框一致：确切年和原文明示的起止区间都算确定；模糊时期到区间终点之前画虚线，之后确定。
  const settled = effectivePrecision === 'bounded' && Number.isFinite(atMoment) && atMoment >= settleYear;
  const uncertain = !['exact', 'range'].includes(effectivePrecision) && !settled;
  return { bounded, label, incomplete, effectivePrecision, uncertain, dash: uncertain ? '2 1.5' : '',
    description: [...inputs, result].filter(Boolean).join('；') + (inputs.length || result ? '。' : '') };

}

/**
 * 轻量判定层级边在指定观察时刻是否仍处于时间未落定（`uncertain`）状态（供高频截面计算复用）。
 * @param {object} edge 层级边对象
 * @param {Map<any, object>} points 时间点查找表
 * @param {Map<any, object>} [relations=new Map()] 关系查找表
 * @param {number|null} [atMoment=null] 当前观察时刻
 * @returns {{ precision: string, settled: boolean, uncertain: boolean }} 确定性布尔状态
 */
export function hierarchyTimeState(edge, points, relations = new Map(), atMoment = null) {
  const { precision: effectivePrecision, settleYear } = effectiveTiming(edge, points, relations);
  const settled = effectivePrecision === 'bounded' && Number.isFinite(atMoment) && atMoment >= settleYear;
  const uncertain = !['exact', 'range'].includes(effectivePrecision) && !settled;
  if (!uncertain) return 'certain';
  return effectivePrecision === 'borrowed' ? 'presumed' : 'possible';
}

// 只编码下级端的独占线段，父端竖线及兄弟共享横线保持原样。
/**
 * 将折线顶点序列切分为实线段与末端不确定虚线段。
 * @param {Array<[number, number]>} points 折线坐标点序列
 * @param {boolean} uncertain 是否处于时间不确定状态
 * @returns {Array<{ points: Array<[number, number]>, dashed: boolean }>} 实虚分段数组
 */
export function hierarchyTimeSegments(points, uncertain) {
  if (!uncertain || points.length < 2) return [{ points, dashed: false }];
  return [
    ...(points.length > 2 ? [{ points: points.slice(0, -1), dashed: false }] : []),
    { points: points.slice(-2), dashed: true },
  ];
}

/**
 * 机构层级关系查询领域模块：过滤统称群体与治所节点，按史料出现次序提供父子边索引与祖先链查询。
 */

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

/**
 * 沿当前截面上下级边向上回溯目标机构的无环根路径（从顶层根到目标实体）。
 * @param {number} entityId 目标机构 ID
 * @param {Array<{ parent: number, child: number }>} hierarchyEdges 当前层级边数组
 * @param {Map<number, object>} entityMap 实体映射表
 * @returns {number[]} 从根到目标机构的有序实体 ID 数组
 */
/**
 * 机构层级祖先路径解析与分类切换选中回退工具。
 */
export function resolveHierarchyContext(entityId, hierarchyEdges, entityMap) {
  const path = [entityId];
  const visited = new Set(path);
  let currentId = entityId;
  while (true) {
    const parentEdge = hierarchyEdges
      .filter((edge) => edge.child === currentId && entityMap.has(edge.parent))
      .sort((a, b) => (a.id ?? Number.MAX_SAFE_INTEGER) - (b.id ?? Number.MAX_SAFE_INTEGER))[0];
    if (!parentEdge || visited.has(parentEdge.parent)) break;
    currentId = parentEdge.parent;
    visited.add(currentId);
    path.push(currentId);
  }
  path.reverse();
  return {
    root: entityMap.get(path[0]) || entityMap.get(entityId) || null,
    path,
  };
}

/**
 * 判断当前选中实体在活跃集合中是否可见，不可见时回退至分类默认实体。
 * @param {object|null} selected 当前选中实体
 * @param {Set<number>|null} activeEntityIds 当前活跃实体 ID 集合
 * @param {object|null} categoryFallback 分类兜底实体
 * @returns {object|null} 有效选中实体
 */
export function resolveVisibleSelection(selected, activeEntityIds, categoryFallback) {
  if (!selected) return null;
  if (selected && (!activeEntityIds || activeEntityIds.has(selected.id))) return selected;
  return categoryFallback || null;
}

/**
 * 层级视图节点悬停变化提示领域模型：汇总当年或分步揭示下的上下级变动、编制增减与改名说明。
 */

/**
 * 为指定层级节点构建当前年份或步进焦点下的变化悬停卡片内容载荷。
 * @param {object} nodeData 层级树节点数据
 * @param {object} context 年份、步进揭示、观察实体、截面快照与标题查询上下文
 * @returns {object|null} 无变化或年份无效时返回 `null`，否则返回悬停展示载荷
 */
export function hierarchyChangeHoverPayload(nodeData, {year, step, marks, observedId, snapshot, timeline, edges, titleOf}) {
  const { staffChangeDescription, intraYearChangeLines } = createChangeText(titleOf);
  if (year == null) return null;
  const id = nodeData.id;
  const names = (ids) => (ids || []).map(titleOf).join("、");
  if (step) {
    const label = marks.get(id);
    const changes = step.changes;
    const lines = [];
    for (const item of changes.renamed || []) {
      if (item.to === id) lines.push(`改名：${titleOf(item.from)} → ${titleOf(item.to)}`);
    }
    for (const item of changes.reparented || []) {
      if (item.id === id) lines.push(`改隶：${names(item.from) || "无有效上级关系"} → ${names(item.to) || "无有效上级关系"}`);
    }
    for (const item of changes.descendantStaffChanges || []) {
      if (item.org === id) lines.push(`${titleOf(item.official)}：${item.kind === "added" ? "编制新增" : item.kind === "removed" ? "编制移除" : staffChangeDescription(item)}`);
    }
    if (id === observedId) lines.push(...intraYearChangeLines(changes));
    if (!lines.length && label) lines.push(label);
    return lines.length ? { when: step.prefix || `${year}年 · 本步变化`, title: nodeData.title, lines: [...new Set(lines)] } : null;
  }
  const lines = [];
  const renamedFrom = snapshot?.renamedFrom?.get(id);
  for (const change of timeline?.get(id) || []) {
    if (change.year !== year) continue;
    for (const kind of change.kinds) {
      if (kind === "appear") lines.push(renamedFrom != null
        ? `改名：${titleOf(renamedFrom)} → ${nodeData.title}` : "本年截面开始出现");
      if (kind === "disappear") lines.push("本年截面不再出现");
      if (kind === "reparent") lines.push(`改隶：${names(change.parentsFrom) || "无有效上级关系"} → ${names(change.parentsTo) || "无有效上级关系"}`);
      const labels = { childAdded: "下级新增", childRemoved: "下级移出", staffAdded: "编制新增", staffRemoved: "编制移除", staffChanged: "编制调整" };
      const field = { childAdded: "childrenAdded", childRemoved: "childrenRemoved" }[kind] || kind;
      if (labels[kind]) lines.push(`${labels[kind]}：${names(change[field])}`);
    }
  }
  if (!lines.length) {
    const parents = new Map();
    for (const edge of edges) {
      if (!parents.has(edge.child)) parents.set(edge.child, []);
      parents.get(edge.child).push(edge.parent);
    }
    const { chars } = rowYearChanges(timeline, year, {
      renamedFrom: snapshot?.renamedFrom || new Map(), parentsOf: child => parents.get(child) || [],
    });
    if (chars.get(id)?.includes("下")) lines.push("下属分支本年有变化，可展开查看相关机构");
  }
  return lines.length ? { when: `${year}年 · 年度变化`, title: nodeData.title, lines: [...new Set(lines)] } : null;
}

/**
 * 同年多月精细截面日历工具：构建含闰月的十二月选项、当月精确纪年事件汇总与时刻标签。
 */

const MONTH_NAMES = ['正月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'];
const MONTH_END_OFFSET = 0.5 / (26 * 32);

// 宋代原始月份的月末截面，不转换为公历日期。只在数据确有闰月时提供闰月选项。
/**
 * 生成指定公元年份包含史料实见闰月的有序月份下拉选项列表。
 * @param {object} data 核心数据集
 * @param {number} year 公元年份
 * @returns {Array<{ month: number, leap: boolean, label: string, moment: number }>} 月份与时刻选项列表
 */
export function hierarchyMonthOptions(data, year) {
  const leapMonths = new Set(Object.values(data.timepoints || {}).flat()
    .filter(point => point.time_type === 'exact' && point.year_start === year && point.is_leap_month)
    .map(point => Number(point.month)));
  const months = Array.from({ length: 12 }, (_, index) => index + 1)
    .flatMap(month => [false, ...(leapMonths.has(month) ? [true] : [])].map(leap => ({
      key: `${leap ? 'leap-' : ''}${month}`, month, leap,
      label: `${leap ? '闰' : ''}${MONTH_NAMES[month - 1]}末`,
      moment: year + intraYearFraction(month, leap, 31) + MONTH_END_OFFSET,
    })));
  return [{ key: 'start', label: '年初', moment: year }, ...months,
    { key: 'end', label: '年末', moment: null }];
}

/**
 * 收集指定年份与月份（区分平闰月）内全部精确纪年时间点事件。
 * @param {object} data 核心数据集
 * @param {number} year 公元年份
 * @param {number} month 月份数字（1–12）
 * @param {boolean} [leap=false] 是否为闰月
 * @returns {Array<object>} 当月精确事件列表
 */
export function hierarchyMonthEvents(data, year, month, leap = false) {
  const moments = new Map();
  for (const point of Object.values(data.timepoints || {}).flat()) {
    if (point.time_type !== 'exact' || point.year_start !== year
      || Number(point.month) !== month || Boolean(point.is_leap_month) !== leap) continue;
    const moment = timepointMoment(point);
    if (!Number.isFinite(moment)) continue;
    const label = point.day_text
      ? `${leap ? '闰' : ''}${MONTH_NAMES[month - 1]}${point.day_text}`
      : point.day ? `${leap ? '闰' : ''}${MONTH_NAMES[month - 1]}${point.day}日`
        : `${leap ? '闰' : ''}${MONTH_NAMES[month - 1]}`;
    if (!moments.has(moment)) moments.set(moment, { key: `event-${moment}`, label, moment, month, leap });
  }
  return [...moments.values()].sort((a, b) => a.moment - b.moment);
}

/**
 * 将浮点时刻转换为“年初 / 某月 / 年末”短标签。
 * @param {object} data 核心数据集
 * @param {number} year 公元年份
 * @param {number|null} moment 浮点时刻
 * @returns {string} 月份或年首年尾标签
 */
export function hierarchyMonthLabel(data, year, moment) {
  if (moment == null) return '年末';
  if (moment === year) return '年初';
  const monthLabel = hierarchyMonthOptions(data, year).find(option => option.moment === moment)?.label;
  if (monthLabel) return monthLabel;
  const point = Object.values(data.timepoints || {}).flat().find(point => point.time_type === 'exact'
    && point.year_start === year && timepointMoment(point) === moment);
  return point?.month ? `${point.is_leap_month ? '闰' : ''}${MONTH_NAMES[point.month - 1]}${point.day_text || (point.day ? `${point.day}日` : '')}` : '年内';
}

/**
 * 层级视图拖拽改隶业务校验与修订提案构建模块：拦截自环、祖先成环、虚拟/虚影节点与多父歧义，生成合规数据库变更草稿。
 */

/**
 * 层级拖拽改隶业务规则校验异常类（携带机器错误码与消歧候选关系列表）。
 */
export class HierarchyReparentError extends Error {
  constructor(code, message, candidates = []) {
    super(message);
    this.name = 'HierarchyReparentError';
    this.code = code;
    this.candidates = candidates;
  }
}

/**
 * 校验值是否为正安全整数数据库主键。
 * @param {any} value 待检验 ID
 * @returns {boolean} 是否为正整数 ID
 */
const positiveId = value => Number.isSafeInteger(value) && value > 0;
/**
 * 抛出带错误码与候选列表的 `HierarchyReparentError`。
 * @param {string} code 错误码
 * @param {string} message 中文错误说明
 * @param {Array<object>} [candidates] 可选的消歧候选关系
 * @returns {never}
 */
const fail = (code, message, candidates) => { throw new HierarchyReparentError(code, message, candidates); };

// 只准备对已有关系父端的修订，不写数据、不新造事件、不改变子端时间点。
/**
 * 校验在当前年份截面将子机构改隶至目标父机构的合法性，并组装对应的关系更新或新建提案。
 * @param {object} data 核心数据集
 * @param {object} snapshot 当前年份截面快照
 * @param {number} childId 被拖拽的子机构 ID
 * @param {number} parentId 目标新父机构 ID
 * @param {{ relationId?: number }} [options={}] 显式指定的现存上下级关系 ID
 * @returns {object} 校验通过的层级改隶提案对象
 */
export function buildHierarchyReparentProposal(data, snapshot, childId, parentId, { relationId } = {}) {
  if (!positiveId(childId) || !positiveId(parentId) || (relationId != null && !positiveId(relationId))) {
    fail('INVALID_ID', '只允许修改已保存的真实实体和关系，临时、虚拟或虚影节点不可直接改隶。');
  }
  const entities = new Map((data?.entities || []).map(entity => [entity.id, entity]));
  const child = entities.get(childId), parent = entities.get(parentId);
  for (const entity of [child, parent]) {
    if (!entity || entity.type !== '机构' || entity.isVirtual || entity.isGhost) {
      fail('INVALID_ENTITY', '上下级调整只适用于真实机构。');
    }
    if (!snapshot?.entityIds?.has(entity.id)) fail('INACTIVE_ENTITY', '所选机构在当前截面未存续。');
  }
  if (!Number.isFinite(snapshot.year) || !Number.isFinite(snapshot.moment)) fail('INVALID_SNAPSHOT', '请选择有效年份截面。');
  if (childId === parentId) fail('CYCLE', '不能把机构挂到自身之下。');
  const edges = snapshot.hierarchyEdges || [];
  const descendants = new Set([childId]);
  const queue = [childId];
  for (let index = 0; index < queue.length; index += 1) {
    for (const edge of edges) {
      if (edge.parent !== queue[index] || descendants.has(edge.child)) continue;
      descendants.add(edge.child);
      queue.push(edge.child);
    }
  }
  if (descendants.has(parentId)) fail('CYCLE', '不能把机构挂到其下属机构之下，会形成循环。');

  const incoming = edges.filter(edge => edge.child === childId);
  if (!incoming.length) fail('NO_RELATION', '当前截面没有可修改的既有上下级关系。');
  const candidates = [...new Map(incoming.map(edge => [`${edge.id}:${edge.parent}`, {
    relationId: edge.id, oldParentId: edge.parent,
  }])).values()].map(candidate => {
    if (!positiveId(candidate.relationId)) fail('UNSAVED_RELATION', '当前关系尚未保存，不能提交上下级调整。');
    const matches = [];
    for (const edge of data.hierarchyEdges || []) {
      if (edge.parent !== candidate.oldParentId || edge.child !== childId) continue;
      for (const state of edge.states || []) if (state.id === candidate.relationId) matches.push(state);
    }
    const endpoints = new Map(matches.map(state => [`${state.subject_timepoint_id}:${state.object_timepoint_id}`, state]));
    if (endpoints.size !== 1) fail('UNRESOLVED_RELATION', '无法唯一核实原关系的两个时间点，请先核对原始关系。');
    const state = [...endpoints.values()][0];
    if (!positiveId(state.subject_timepoint_id) || !positiveId(state.object_timepoint_id)) {
      fail('INVALID_TIMEPOINT', '原关系缺少已保存的真实时间点。');
    }
    return {...candidate, subjectTimepointId: state.subject_timepoint_id, objectTimepointId: state.object_timepoint_id};
  });
  const selected = relationId == null
    ? (candidates.length === 1 ? candidates[0] : null)
    : candidates.find(candidate => candidate.relationId === relationId);
  if (!selected) {
    fail(relationId == null ? 'AMBIGUOUS_RELATION' : 'RELATION_NOT_ACTIVE',
      relationId == null ? '当前有多条上级关系，请先选择要修改的关系。' : '指定关系不属于当前截面的可修改上级关系。', candidates);
  }
  if (selected.oldParentId === parentId) fail('UNCHANGED_PARENT', '机构已属于所选上级。');
  const byId = new Map();
  for (const [entityKey, points] of Object.entries(data.timepoints || {})) {
    const entityId = Number(entityKey);
    for (const point of points) {
      if (point.entity_id != null && point.entity_id !== entityId) {
        fail('INVALID_TIMEPOINT', '时间点所属实体与分组不一致，请先核查数据。');
      }
      byId.set(point.id, {...point, entity_id: entityId});
    }
  }
  const originalParent = byId.get(selected.subjectTimepointId), originalChild = byId.get(selected.objectTimepointId);
  const endpointMoment = (a, b) => {
    const moments = [a, b].map(timepointMoment).filter(Number.isFinite);
    return moments.length ? Math.max(...moments) : null;
  };
  const originalMoment = endpointMoment(originalParent, originalChild);
  if (originalMoment == null) fail('UNKNOWN_RELATION_TIME', '原关系时间未明，请在原文校订中明确时间后调整。');
  const historicalSnapshot = buildMomentSnapshot(data, originalMoment);
  if (!historicalSnapshot.entityIds.has(parentId)) {
    fail('PARENT_NOT_HISTORICAL', '新上级在原关系生效时未存续，不能把当前上级时间点套用到历史关系，请使用原文校订。');
  }
  const newTimepoint = historicalSnapshot.currentTimepointByEntity.get(parentId);
  if (!positiveId(newTimepoint?.id) || newTimepoint.entity_id !== parentId) {
    fail('INVALID_TIMEPOINT', '新上级在当前截面没有可引用的已保存时间点。');
  }
  if (byId.get(selected.subjectTimepointId)?.entity_id !== selected.oldParentId
    || byId.get(selected.objectTimepointId)?.entity_id !== childId
    || byId.get(newTimepoint.id)?.entity_id !== parentId) {
    fail('INVALID_TIMEPOINT', '关系时间点与机构不匹配，请先核查数据。');
  }
  const periods = (...points) => JSON.stringify([...new Set(points
    .filter(point => point?.year_start != null && point?.year_end != null)
    .map(point => JSON.stringify([point.year_start, point.year_end, point.time_type || ''])))].sort());
  if (endpointMoment(newTimepoint, originalChild) !== originalMoment
    || periods(originalParent, originalChild) !== periods(newTimepoint, originalChild)) {
    fail('RELATION_TIME_CHANGED', '替换上级会改变原关系的起始时间或纪年区间，请使用原文校订明确处理时间。');
  }
  return {
    childId, parentId, oldParentId: selected.oldParentId, relationId: selected.relationId,
    subjectTimepointId: newTimepoint.id, objectTimepointId: selected.objectTimepointId,
    originalSubjectTimepointId: selected.subjectTimepointId,
    year: snapshot.year, moment: snapshot.moment,
    childTitle: child.title, parentTitle: parent.title,
    oldParentTitle: entities.get(selected.oldParentId)?.title || String(selected.oldParentId),
    originalTime: originalParent.time || '', newParentTime: newTimepoint.time || '',
  };
}
