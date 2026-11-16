/**
 * 关系新建与校订面板的图内相关候选实体收集工具。
 */
// Entity scope belongs to the full graph model, not the viewport or selection.
/**
 * 按字符串化键去重并保留原始有效实体 ID 列表。
 * @param {Array<number|string|null|undefined>} values 原始 ID 列表
 * @returns {Array<number|string>} 去重后的有效 ID 数组
 */
const uniqueIds = values => [...new Map(values.filter(id => id != null && id !== '').map(id => [String(id), id])).values()];
/**
 * 提取机构沿革图内所有可见机构（还原 `displayOf` 本尊 ID）及在编官职 ID 作为关系编辑候选集。
 * @param {object|null} data 机构沿革数据对象
 * @returns {Array<number|string>} 候选实体 ID 列表
 */
export function institutionRelationCandidates(data) {
  return uniqueIds([...(data?.orgs || []).map(org => org.displayOf ?? org.id),
    ...(data?.staff || []).map(post => post.official)]);
}
/**
 * 提取时间线模型中焦点实体、各轨行实体及关联对手方实体 ID 作为关系编辑候选集。
 * @param {object|null} model 时间线模型对象
 * @returns {Array<number|string>} 候选实体 ID 列表
 */
export function timelineRelationCandidates(model) {
  return uniqueIds([model?.focus?.id,
    ...(model?.lanes || []).flatMap(lane => (lane.rows || []).map(row => row.entityId)),
    ...(model?.records || []).flatMap(record => [record.entityId, record.counterpartId, record.source?.id,
      record.target?.id, record.inheritedFrom?.id, record.contract?.entity_id,
      record.contract?.source_entity_id, record.contract?.target_entity_id])]);
}
