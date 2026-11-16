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
