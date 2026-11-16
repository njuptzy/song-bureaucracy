/**
 * 机构沿革图跨作用域外部关联机构（改隶来源/去向、并入或分出至图外机构）端点聚合工具。
 */
// Non-temporal entry points to evidence outside the displayed institution scope.
// These records never add a subordinate, infer a date, or classify a succession.
/**
 * 将正整数值或数字字符串安全转换为正整数 ID，其余返回 `null`。
 * @param {any} value 原始 ID
 * @returns {number|null} 正整数 ID 或 `null`
 */
const numericId = value => value !== null && value !== undefined && value !== ''
  && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;

/**
 * 汇总图内机构与图外机构之间的进入/退出关系端点分组，供沿革边缘去向徽标绘制使用。
 * @param {object} data 机构沿革数据对象
 * @returns {Array<object>} 外部机构交互端点分组列表
 */
export function buildExternalEndpointGroups(data) {
  const visible = new Map((data.orgs || []).map(org => [numericId(org.id), org]).filter(([id]) => id !== null));
  const external = new Map((data.externalOrgs || []).map(org => [numericId(org.id), org]).filter(([id]) => id !== null));
  const groups = new Map(), seen = new Set();
  for (const relation of data.allLinks || data.links || []) {
    const id = numericId(relation.id), source = numericId(relation.source), target = numericId(relation.target);
    if (id === null || source === null || target === null) continue;
    const sourceVisible = visible.has(source), targetVisible = visible.has(target);
    if (sourceVisible === targetVisible) continue;
    const externalId = sourceVisible ? target : source;
    if (!external.has(externalId)) continue;
    // A relation may expose more than one branch. Remove repeated branches,
    // rather than losing all later endpoints sharing a relation identifier.
    const key = `${id}:${source}:${target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const ownerId = sourceVisible ? source : target;
    const sourceOrg = visible.get(source) || external.get(source);
    const targetOrg = visible.get(target) || external.get(target);
    const sourceTitle = sourceOrg?.title || relation.sourceTitle || '';
    const targetTitle = targetOrg?.title || relation.targetTitle || '';
    const entry = {
      id, source, target, sourceTitle, targetTitle,
      direction: sourceVisible ? 'outgoing' : 'incoming',
      externalId, externalTitle: sourceVisible ? targetTitle : sourceTitle,
      relation,
      evidence: data.relationEvidence?.[relation.evidenceKey || `R${id}`] || relation,
    };
    if (!groups.has(ownerId)) groups.set(ownerId, []);
    groups.get(ownerId).push(entry);
  }
  return groups;
}
