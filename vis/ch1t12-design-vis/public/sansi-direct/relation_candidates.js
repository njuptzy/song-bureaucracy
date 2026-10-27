// Entity scope belongs to the full graph model, not the viewport or selection.
const uniqueIds = values => [...new Map(values.filter(id => id != null && id !== '').map(id => [String(id), id])).values()];
export function institutionRelationCandidates(data) {
  return uniqueIds([...(data?.orgs || []).map(org => org.displayOf ?? org.id),
    ...(data?.staff || []).map(post => post.official)]);
}
export function timelineRelationCandidates(model) {
  return uniqueIds([model?.focus?.id,
    ...(model?.lanes || []).flatMap(lane => (lane.rows || []).map(row => row.entityId)),
    ...(model?.records || []).flatMap(record => [record.entityId, record.counterpartId, record.source?.id,
      record.target?.id, record.inheritedFrom?.id, record.contract?.entity_id,
      record.contract?.source_entity_id, record.contract?.target_entity_id])]);
}
