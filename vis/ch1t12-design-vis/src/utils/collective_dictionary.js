// 只沿明确保存的统称与实例关系查词条，不按名称相似猜测。
export function collectiveDictionaryTitles(data, entityId) {
  const entities = new Map((data.entities || []).map(entity => [entity.id, entity]));
  return [...new Set((data.collectiveInstanceEdges || [])
    .filter(edge => edge.instance === entityId && edge.collective !== entityId)
    .map(edge => entities.get(edge.collective)?.title).filter(Boolean))];
}
