/**
 * 统称群体（如“三司二十四案”“诸路转运司”）关联辞典词头反查工具。
 */
// 只沿明确保存的统称与实例关系查词条，不按名称相似猜测。
/**
 * 查询指定实例实体所属全部统称群体的去重辞典词条名称列表。
 * @param {object} data 核心数据集
 * @param {number} entityId 实例实体 ID
 * @returns {string[]} 关联的统称词条标题列表
 */
export function collectiveDictionaryTitles(data, entityId) {
  const entities = new Map((data.entities || []).map(entity => [entity.id, entity]));
  return [...new Set((data.collectiveInstanceEdges || [])
    .filter(edge => edge.instance === entityId && edge.collective !== entityId)
    .map(edge => entities.get(edge.collective)?.title).filter(Boolean))];
}
