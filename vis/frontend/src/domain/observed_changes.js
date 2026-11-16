import { entityInstitutionGroup } from './central_groups.js';
import { nodeStateForYear } from './node_change_timeline.js';
import { groupChangeTimeline } from './group_change_marks.js';

/** Annual observed-subject queries and their cache; never draws or navigates. */
export function createObservedChanges({ getData, getTimeline, getIndex, getObservation, categoryOf, yearMin }) {
  const cache = new Map();
  let initialState = null;
  function ruleFor(node) {
    const [, scope] = String(node.id).split(':');
    const category = node.isInstitutionGroup ? scope : node.title;
    return {
      candidate: entity => categoryOf(entity) === category
        && (!node.isInstitutionGroup || entityInstitutionGroup(entity, category) === node.title),
      belongs: parents => parents.length === 0,
    };
  }
  function groupChanges(node, rule = ruleFor(node)) {
    const timeline = getTimeline();
    if (!timeline) return null;
    if (cache.has(node.id)) return cache.get(node.id);
    const data = getData();
    initialState ??= nodeStateForYear(data, yearMin);
    const candidateIds = data.entities.filter(entity => entity.type === '机构' && rule.candidate(entity)).map(entity => entity.id);
    const changes = groupChangeTimeline({ candidateIds, belongs: rule.belongs, initialState, entityChanges: timeline });
    cache.set(node.id, changes); return changes;
  }
  function subject() {
    const { group, entityId } = getObservation();
    const timeline = getTimeline();
    if (group) {
      if (!group.changes && timeline) group.changes = groupChanges(group, group.rule);
      return { key: group.id, title: group.title, isGroup: true, changes: timeline ? group.changes : null };
    }
    const { entities, seats, collectives } = getIndex();
    const entity = entities.get(entityId);
    if (!entity || entity.type !== '机构' || seats.has(entity.id) || collectives.has(entity.id)) return null;
    return { key: `entity:${entity.id}`, title: entity.title, entityId: entity.id, isGroup: false,
      changes: timeline ? timeline.get(entity.id) || [] : null };
  }
  function reset() { initialState = null; cache.clear(); }
  return { cache, ruleFor, groupChanges, subject, reset };
}
