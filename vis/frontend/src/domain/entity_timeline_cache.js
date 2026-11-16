import { toRaw } from 'vue';
import { collectiveLifecycleTimepoints } from '../../../shared/collective_lifecycle.js';

/** Cache derived records by dataset identity, preserving draft identifiers. */
export function createEntityTimelineCache(getData) {
let stripInheritedCache = { data: null, map: new Map() };
let stripRelationCache = { data: null, index: new Map() };
function stripInheritedLifecycle() {
  const data = toRaw(getData());
  if (stripInheritedCache.data !== data) stripInheritedCache = { data, map: collectiveLifecycleTimepoints(data) };
  return stripInheritedCache.map;
}
function stripRelationIndex() {
  const data = toRaw(getData());
  if (stripRelationCache.data === data) return stripRelationCache.index;
  const index = new Map();
  const push = (timepointId, entry) => {
    if (timepointId == null) return;
    if (!index.has(timepointId)) index.set(timepointId, []);
    const list = index.get(timepointId);
    if (!list.some((item) => item.otherId === entry.otherId && item.outgoing === entry.outgoing)) list.push(entry);
  };
  for (const relation of data?.changeRelations || []) {
    const label = String(relation.display_relation_type || relation.relation_type || "关联").replace(/（[^）]*）|\([^)]*\)/g, "");
    push(relation.source_timepoint_id, { otherId: relation.target, outgoing: true, label, relation });
    push(relation.target_timepoint_id, { otherId: relation.source, outgoing: false, label, relation });
  }
  stripRelationCache = { data, index };
  return index;
}
return { inherited: stripInheritedLifecycle, relations: stripRelationIndex, dispose() { stripInheritedCache = {data:null,map:new Map()}; stripRelationCache = {data:null,index:new Map()}; } };
}
