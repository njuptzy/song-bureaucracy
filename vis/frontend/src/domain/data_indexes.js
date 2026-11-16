import { CENTRAL_GROUP_NAMES } from './central_groups.js';
import { governanceSeatEntityIds } from './governance_seats.js';
import { buildStructuralChangeIndex } from './transition_model.js';

/** Pure indexes over an unwrapped dataset. No proxy, DOM or component lifecycle. */
export function buildDataIndexes(data) {
  const entities = data?.entities || [];
  const entityMap = new Map(entities.map(entity => [entity.id, entity]));
  const titleMap = new Map();
  for (const entity of entities) {
    // Dictionary titles are not identifiers. Preserve the first match as before.
    if (!titleMap.has(entity.title)) titleMap.set(entity.title, entity);
  }
  const timepointRowById = new Map();
  for (const rows of Object.values(data?.timepoints || {})) {
    for (const row of rows || []) {
      if (row?.id != null) timepointRowById.set(row.id, row);
    }
  }
  return {
    entityMap, titleMap, timepointRowById,
    collectiveEntityIds: new Set(data?.collectiveEntityIds || []),
    seatEntityIds: governanceSeatEntityIds(data?.timepoints),
    institutionGroupNames: data?.meta?.institutionGroupNames || { 中央机构: CENTRAL_GROUP_NAMES },
    structuralChangeIndex: buildStructuralChangeIndex(data || {}),
  };
}
