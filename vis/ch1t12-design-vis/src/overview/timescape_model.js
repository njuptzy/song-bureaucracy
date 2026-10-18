import { buildMomentSnapshot, timepointMoment } from "../utils/snapshot.js";
import { calibrateTimescapePriorities } from "./timescape_priority.js";

const CHANGE_KINDS = new Set(["establish", "restore", "abolish", "rename", "reorganize", "merge", "split", "incorporate", "duty_transfer", "affiliation_change", "staffing_change"]);
const LABELS = { establish: "设置", restore: "复设", abolish: "撤销", rename: "改名", reorganize: "改置", merge: "合并", split: "分拆", incorporate: "并入", duty_transfer: "职责移交", affiliation_change: "改隶", staffing_change: "编制变化" };
const EPSILON = 1e-7;
const finite = value => value != null && value !== "" && Number.isFinite(Number(value));
const unique = values => [...new Set(values.filter(value => value != null))];
const officeKey = (org, official) => `s:${org}:${official}`;
const institutionKey = id => `i:${id}`;

function categoryFor(kind, entity) {
  if (kind === "duty_transfer") return "duty";
  if (kind === "rename") return "name";
  if (kind === "staffing_change" || entity?.type === "官职") return "staff";
  return "structure";
}

function normalizedMoment(point) {
  const moment = timepointMoment(point);
  return Number.isFinite(moment) ? moment : null;
}

function evidenceRole(texts, institutional = false) {
  // These are evidence phrases, never a list of favoured entity names. Keep the
  // matching quotation so the UI can explain an approximate display priority.
  const rules = institutional ? [
    ["head", 0.95, /(?:^|[。；])(?:本[司省寺监局院]?[，。]?|其)?(?:总领|总掌|统管|总辖|统领)(?:天下|全国|诸|各)/],
    ["specialist", 0.65, /(?:^|[。；])(?:本[司省寺监局院]?[，。]?|其)?(?:专掌|专管|专司)/],
  ] : [
    ["chief_clerk", 0.85, /吏人中地位最高|吏(?:员|人)之首|吏首|吏长/],
    ["deputy", 0.8, /副长官|副贰|佐贰|贰官/],
    ["head", 0.95, /^(?:最高|正)?长官$|(?:为|任|系|是)[^，。；]{0,12}(?:最高|正)?长官|(?:^|[，。；])(?:总领|总掌|统领|总辖)/],
    ["specialist", 0.65, /技术官|专掌|专管|专司/],
  ];
  for (const [role, score, pattern] of rules) {
    const evidence = texts.find(text => pattern.test(text));
    if (evidence) return { role, score, roleEvidence: evidence };
  }
  const clerk = texts.find(text => /(?:吏员|公吏|胥吏|人吏|书吏|吏额|^吏$)/.test(text));
  if (!institutional && clerk) return { role: "clerk", score: 0.5, roleEvidence: clerk };
  const officer = texts.find(text => /(?:职事官|差遣官|^官$)/.test(text));
  if (!institutional && officer) return { role: "officer", score: 0.5, roleEvidence: officer };
  return { role: "unknown", score: 0.5, roleEvidence: "" };
}

// Unknown is neutral, alongside an ordinary officer/clerk; no evidence of a
// title's authority is not evidence of low authority. Coverage only breaks
// ties inside a tier, and can never outrank an explicitly evidenced role.
const ROLE_TIERS = { head: 5, deputy: 4, chief_clerk: 4, specialist: 3, officer: 2, clerk: 2, unknown: 2 };

function compatibleRelationEvent(kind, eventType) {
  const explicit = new Map([["演变·改称", ["rename"]], ["演变·改置", ["reorganize"]], ["演变·分拆", ["split"]], ["演变·合并", ["merge"]], ["演变·并入", ["incorporate"]], ["职掌·移交", ["duty_transfer"]]]);
  if (explicit.has(kind)) return explicit.get(kind).includes(eventType);
  return kind === "前后演变" && ["rename", "reorganize", "merge", "split", "incorporate", "duty_transfer"].includes(eventType);
}

function timing(point) {
  const timeType = point?.time_type || (finite(point?.year_start) ? "exact" : "undated");
  const unknown = ["undated", "unresolved", "pre_song", "unknown"].includes(timeType);
  return {
    year: unknown ? null : normalizedMoment(point),
    endYear: !unknown && finite(point?.year_end) && Number(point.year_end) !== Number(point.year_start) ? Number(point.year_end) : undefined,
    startYear: !unknown && finite(point?.year_start) ? Number(point.year_start) : undefined,
    timeType,
  };
}

function relationTiming(points, fallback) {
  const known = points.filter(point => normalizedMoment(point) != null);
  if (!known.length) return timing(fallback);
  const latest = known.reduce((a, b) => normalizedMoment(a) >= normalizedMoment(b) ? a : b);
  const result = timing(latest);
  if (known.some(point => point.time_type === "bounded" || point.time_type === "range")) {
    result.timeType = "bounded";
    result.startYear = Math.min(...known.map(point => point.year_start));
    result.endYear = Math.max(...known.map(point => point.year_end ?? point.year_start));
  }
  return result;
}

/**
 * Build an overview without changing the source data. Segment boundaries use
 * the same moment snapshots as hierarchy navigation, including intra-year
 * phases. Fractional years encode Chinese-calendar order, not Gregorian dates.
 * Returned values are structured-cloneable for the overview worker.
 */
export async function buildTimescapeModel(core, { start = 960, end = 1279, onProgress = () => {}, yieldControl = () => new Promise(resolve => setTimeout(resolve, 0)) } = {}) {
  const endExclusive = end + 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) throw new RangeError("Invalid overview year range");
  const data = { ...core, entities: core.entities || [], timepoints: core.timepoints || {}, hierarchyEdges: core.hierarchyEdges || [], staffEdges: core.staffEdges || [], evolutionEdges: core.evolutionEdges || [], collectiveInstanceEdges: core.collectiveInstanceEdges || [] };
  const entities = new Map(data.entities.map(entity => [entity.id, entity]));
  const points = new Map();
  const pointsByEntity = new Map();
  for (const [entityIdText, items] of Object.entries(data.timepoints)) {
    const entityId = Number(entityIdText);
    const normalized = items.map(point => ({ ...point, entity_id: entityId }));
    pointsByEntity.set(entityId, normalized);
    normalized.forEach(point => points.set(point.id, point));
  }
  const objectsByKey = new Map();
  const collectiveIds = new Set(core.collectiveEntityIds || []);
  const pairPointIds = new Map();
  const keysByEntity = new Map();
  const roleScores = new Map();
  const addObject = (entity, org = null) => {
    const key = org ? officeKey(org.id, entity.id) : institutionKey(entity.id);
    if (objectsByKey.has(key)) return objectsByKey.get(key);
    const owner = org || entity;
    const summary = core.dictionaryDefinitions?.[entity.title]?.summary || "";
    const relevantPoints = (pointsByEntity.get(entity.id) || []).filter(point => {
      const moment = normalizedMoment(point);
      return moment == null || moment >= start && moment < endExclusive;
    });
    // A generic official entity may serve many institutions. Its other
    // institution-specific timepoints must not determine this pair's role.
    const role = evidenceRole([summary, ...(!org ? relevantPoints.map(point => point.event || "") : [])], !org);
    const object = { key, entityId: entity.id, ...(org ? { orgId: org.id, orgTitle: org.title } : {}), title: entity.title, displayTitle: org ? `${org.title} · ${entity.title}` : entity.title,
      type: org ? (role.role === "clerk" || role.role === "chief_clerk" ? "clerk" : role.role === "unknown" ? "unknown" : "office") : "institution",
      category: owner.category || "未分类", group: owner.institution_group || owner.central_group || "未分类", segments: [], events: [], priority: 0.5,
      role: role.role, roleEvidence: role.roleEvidence, roleStatus: role.role === "unknown" ? "unknown" : "candidate", roleTier: ROLE_TIERS[role.role], isCollective: false };
    objectsByKey.set(key, object);
    roleScores.set(key, role.score);
    if (!keysByEntity.has(entity.id)) keysByEntity.set(entity.id, []);
    keysByEntity.get(entity.id).push(key);
    return object;
  };
  for (const entity of entities.values()) if (entity.type === "机构" && !collectiveIds.has(entity.id)) addObject(entity);
  for (const edge of data.staffEdges) {
    const org = entities.get(edge.org), official = entities.get(edge.official);
    if (!org || !official || org.type !== "机构" || official.type !== "官职" || collectiveIds.has(org.id) || collectiveIds.has(official.id)) continue;
    const object = addObject(official, org);
    if (!pairPointIds.has(object.key)) pairPointIds.set(object.key, new Set());
    for (const state of edge.states || []) pairPointIds.get(object.key).add(state.object_timepoint_id);
    const endpointEvidence = (edge.states || []).map(state => points.get(state.object_timepoint_id)).filter(point => {
      const moment = normalizedMoment(point);
      return point && (moment == null || moment >= start && moment < endExclusive);
    }).map(point => point.event || "");
    const role = evidenceRole([edge.staff_type || "", object.roleEvidence, ...endpointEvidence]);
    if (role.role !== "unknown" && (object.role === "unknown" || role.score > roleScores.get(object.key))) {
      object.role = role.role; object.roleEvidence = role.roleEvidence; roleScores.set(object.key, role.score);
      object.roleStatus = "candidate";
      object.roleTier = ROLE_TIERS[role.role];
      object.type = ["clerk", "chief_clerk"].includes(role.role) ? "clerk" : "office";
    }
  }

  const candidates = new Set([start, endExclusive]);
  for (const point of points.values()) {
    const moment = normalizedMoment(point);
    if (moment != null && moment > start && moment < endExclusive) candidates.add(moment);
    // Temporary evidence intervals end at a calendar boundary.
    if (finite(point.year_end) && /临时|单次存在证据/.test(point.attr_category || "")) candidates.add(Number(point.year_end) + 1);
  }
  for (const collection of [data.hierarchyEdges, data.staffEdges, data.evolutionEdges, data.collectiveInstanceEdges]) for (const edge of collection) {
    for (const state of edge.states || []) if (finite(state.effective_year)) candidates.add(Number(state.effective_year));
    for (const period of edge.periods || []) if (finite(period.start)) candidates.add(Number(period.start));
  }
  const boundaries = [...candidates].filter(value => value >= start && value <= endExclusive).sort((a, b) => a - b);
  const structuralArea = new Map();
  const activeDuration = new Map();
  const membershipChanges = new Map();
  const membershipsOf = snapshot => {
    const memberships = new Map();
    for (const edge of snapshot.hierarchyEdges) memberships.set(`h:${edge.parent}:${edge.child}`, "present");
    const staff = new Map();
    for (const edge of snapshot.staffEdges) {
      const key = `s:${edge.org}:${edge.official}`;
      if (!staff.has(key)) staff.set(key, []);
      staff.get(key).push(`${edge.staff_quota ?? ""}:${edge.staff_type ?? ""}`);
    }
    for (const [key, values] of staff) memberships.set(key, unique(values).sort().join("|"));
    return memberships;
  };
  let previousMemberships = membershipsOf(buildMomentSnapshot(data, start - EPSILON));
  let previous = new Set();
  const extend = (key, a, b, snapshot) => {
    const object = objectsByKey.get(key);
    if (!object) return;
    const last = object.segments.at(-1);
    if (last && Math.abs(last.end - a) < EPSILON && previous.has(key)) last.end = b;
    else {
      const current = snapshot.currentTimepointByEntity.get(object.entityId);
      object.segments.push({ start: a, end: b,
        uncertainStart: !current || current.time_type !== "exact" || current.lifecycle_effect !== "activate" || normalizedMoment(current) !== a,
        uncertainEnd: true });
    }
    activeDuration.set(key, (activeDuration.get(key) || 0) + b - a);
  };
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const a = boundaries[index], b = boundaries[index + 1];
    const snapshot = buildMomentSnapshot(data, a);
    const currentMemberships = membershipsOf(snapshot);
    for (const key of new Set([...previousMemberships.keys(), ...currentMemberships.keys()])) {
      if (previousMemberships.get(key) === currentMemberships.get(key)) continue;
      if (!membershipChanges.has(key)) membershipChanges.set(key, new Set());
      membershipChanges.get(key).add(a);
    }
    previousMemberships = currentMemberships;
    const active = new Set();
    for (const id of snapshot.entityIds) if (entities.get(id)?.type === "机构") active.add(institutionKey(id));
    for (const edge of snapshot.staffEdges) active.add(officeKey(edge.org, edge.official));
    for (const key of previous) if (!active.has(key)) {
      const object = objectsByKey.get(key);
      if (!object?.segments.length) continue;
      const ids = object.orgId ? [object.entityId, object.orgId] : [object.entityId];
      const endEvidence = ids.flatMap(id => pointsByEntity.get(id) || []).filter(point => normalizedMoment(point) === a && point.lifecycle_effect === "deactivate");
      object.segments.at(-1).uncertainEnd = !endEvidence.some(point => point.time_type === "exact");
    }
    for (const key of active) extend(key, a, b, snapshot);
    const children = new Map();
    for (const edge of snapshot.hierarchyEdges) {
      if (!children.has(edge.parent)) children.set(edge.parent, new Set());
      children.get(edge.parent).add(edge.child);
    }
    // Active direct coverage plus a discounted second level, averaged over
    // observed duration. Avoid accumulating every subordinate ever recorded.
    for (const [id, direct] of children) {
      const second = new Set();
      for (const child of direct) for (const grandchild of children.get(child) || []) if (grandchild !== id && !direct.has(grandchild)) second.add(grandchild);
      const key = institutionKey(id);
      structuralArea.set(key, (structuralArea.get(key) || 0) + (direct.size + 0.5 * second.size) * (b - a));
    }
    previous = active;
    if (index % 24 === 0) { onProgress({ phase: "snapshots", progress: 0.8 * index / boundaries.length }); await yieldControl(); }
  }
  const structural = new Map([...structuralArea].map(([key, area]) => [key, Math.log1p(area / Math.max(EPSILON, activeDuration.get(key) || 0))]));
  const maxStructural = Math.max(1, ...structural.values());
  for (const object of objectsByKey.values()) if (object.type === "institution") {
    object.structuralCoverage = (structural.get(object.key) || 0) / maxStructural;
    object.priorityRaw = (object.structuralCoverage + 0.25 * (object.roleTier - 2) / 3) / 1.25;
  }
  for (const object of objectsByKey.values()) if (object.orgId != null) {
    object.structuralCoverage = (structural.get(institutionKey(object.orgId)) || 0) / maxStructural;
    object.priorityRaw = (object.roleTier + 0.25 * object.structuralCoverage) / 6;
  }

  const keysAt = (entityId, year, pointId = null) => (keysByEntity.get(entityId) || []).filter(key => {
    const object = objectsByKey.get(key);
    if (object.type === "institution") return true;
    // Endpoint ownership is direct evidence even for undated events. Otherwise
    // never attach an officer event to an institution first associated later.
    if (pointId != null && pairPointIds.get(key)?.has(pointId)) return true;
    return year != null && object.segments.some(segment => segment.start <= year + EPSILON && segment.end >= year - EPSILON);
  });
  const events = [], relations = [], consumed = new Set();
  const addEvent = event => {
    if (event.year != null && (event.year < start || event.year >= endExclusive)) return;
    event.entityIds = unique(event.entityIds); event.objectKeys = unique(event.objectKeys);
    event.timepointIds = unique(event.timepointIds); event.relationIds = unique(event.relationIds);
    events.push(event);
    for (const key of event.objectKeys) objectsByKey.get(key)?.events.push(event.id);
  };
  const rawRelations = new Map();
  for (const relation of [...(core.timelineRelations || []), ...(core.changeRelations || [])]) {
    const previousRelation = rawRelations.get(relation.id) || {};
    rawRelations.set(relation.id, { ...previousRelation, ...relation });
  }
  // Changes connected through the same timepoint belong to a shared relation
  // event only when their effective moments agree. Equal years/text alone do
  // not identify one historical event.
  const changes = [...rawRelations.values()].filter(relation => /前后演变|演变·|职掌·/.test(relation.relation_type || "")).map(relation => {
    const sourceId = relation.source_timepoint_id ?? relation.subject_id;
    const targetId = relation.target_timepoint_id ?? relation.object_id;
    const source = points.get(sourceId), target = points.get(targetId);
    const date = relationTiming([source, target].filter(Boolean), relation.source_time);
    return { relation, source, target, sourceId, targetId, date };
  });
  const parents = changes.map((_, index) => index);
  const find = index => parents[index] === index ? index : (parents[index] = find(parents[index]));
  const pointOwner = new Map();
  changes.forEach((change, index) => {
    for (const pointId of [change.sourceId, change.targetId]) {
      if (pointId == null) continue;
      const explicitGroup = change.relation.change_event_id ?? change.relation.relation_group_id;
      const key = explicitGroup != null ? `group:${explicitGroup}` : `${pointId}:${change.date.year ?? "unknown"}`;
      if (pointOwner.has(key)) parents[find(index)] = find(pointOwner.get(key));
      else pointOwner.set(key, index);
    }
  });
  const groups = new Map();
  changes.forEach((change, index) => { const root = find(index); if (!groups.has(root)) groups.set(root, []); groups.get(root).push(change); });
  for (const group of groups.values()) {
    const relationIds = unique(group.map(item => item.relation.id));
    const linkedPoints = unique(group.flatMap(item => [item.sourceId, item.targetId])).map(id => points.get(id)).filter(Boolean);
    const date = group[0].date;
    const entityIds = unique(group.flatMap(item => [item.source?.entity_id ?? item.relation.source, item.target?.entity_id ?? item.relation.target]));
    const kinds = unique(group.map(item => item.relation.relation_type));
    const kind = kinds.length === 1 ? kinds[0] : "前后演变";
    const category = /职掌|职责/.test(kind) ? "duty" : /改称|改名/.test(kind) ? "name" : entityIds.every(id => entities.get(id)?.type === "官职") ? "staff" : "structure";
    const branches = group.map(item => {
      const sourceYear = normalizedMoment(item.source);
      const targetYear = normalizedMoment(item.target);
      const sourceKeys = keysAt(item.source?.entity_id ?? item.relation.source, sourceYear, item.sourceId);
      const targetKeys = keysAt(item.target?.entity_id ?? item.relation.target, targetYear, item.targetId);
      return { relationId: item.relation.id, sourceYear, targetYear, sourceKeys, targetKeys,
        // A generic official-to-official record does not prove a Cartesian
        // set of transfers between every staffing instance of both titles.
        // Keep candidates for highlighting; the renderer must not draw these
        // ambiguous pairs as individually confirmed connections.
        ambiguousPairMapping: sourceKeys.length > 1 || targetKeys.length > 1 };
    });
    const sourceKeys = unique(branches.flatMap(branch => branch.sourceKeys));
    const targetKeys = unique(branches.flatMap(branch => branch.targetKeys));
    const quotation = unique(group.map(item => item.relation.quotation).filter(Boolean)).join("\n");
    const eventId = `r:${relationIds.join("+")}`;
    const texts = unique(linkedPoints.map(point => point.event).filter(Boolean));
    addEvent({ id: eventId, ...date, category, kind, title: kind === "前后演变" ? "前后演变（未细分）" : kind, text: texts.join("；"),
      time: unique(linkedPoints.map(point => point.time).filter(Boolean)).join(" / "), entityIds, objectKeys: [...sourceKeys, ...targetKeys], timepointIds: linkedPoints.map(point => point.id), relationIds, quotation });
    relations.push({ id: eventId, kind, label: kind === "前后演变" ? "前后演变（未细分）" : kind, sourceKeys, targetKeys, branches,
      sourceYear: branches.length === 1 ? branches[0].sourceYear : null, targetYear: branches.length === 1 ? branches[0].targetYear : null,
      ...date, eventId, relationIds, timepointIds: linkedPoints.map(point => point.id), quotation });
    for (const point of linkedPoints) {
      const moment = normalizedMoment(point);
      const meaningfulKinds = unique(linkedPoints.map(item => item.event_type).filter(type => compatibleRelationEvent("前后演变", type)));
      const semanticsAgree = kind !== "前后演变" || meaningfulKinds.length === 1;
      if (semanticsAgree && compatibleRelationEvent(kind, point.event_type) && moment != null && date.year != null && Math.abs(moment - date.year) < EPSILON) consumed.add(point.id);
    }
  }
  for (const point of points.values()) {
    if (!CHANGE_KINDS.has(point.event_type) || point.time_type === "pre_song" || consumed.has(point.id)) continue;
    const entity = entities.get(point.entity_id);
    const date = timing(point);
    const objectKeys = keysAt(point.entity_id, date.year, point.id);
    addEvent({ id: `t:${point.id}`, ...date, category: categoryFor(point.event_type, entity), kind: point.event_type, title: LABELS[point.event_type] || point.event_type,
      text: point.event || "", time: point.time || "", entityIds: [point.entity_id], objectKeys, timepointIds: [point.id], relationIds: [], quotation: point.quotation || "", citation: point.citation || "" });
  }
  // Explicit affiliation/staffing changes can live in relation endpoint records.
  // Keep relation geometry without counting every ordinary membership record as
  // a change, or inventing staffing removals when an institution disappears.
  for (const [edges, family] of [[data.hierarchyEdges, "hierarchy"], [data.staffEdges, "staff"]]) for (const edge of edges) for (const state of edge.states || []) {
    const source = points.get(state.subject_timepoint_id), target = points.get(state.object_timepoint_id);
    const date = relationTiming([source, target].filter(Boolean));
    const membershipKey = family === "staff" ? `s:${edge.org}:${edge.official}` : `h:${edge.parent}:${edge.child}`;
    const changes = membershipChanges.get(membershipKey);
    // A parent's staffing event must not turn every attached child into a
    // changed relation. Compare the actual pair state at that exact boundary.
    const triggers = [source, target].filter(point => point && ["affiliation_change", "staffing_change"].includes(point.event_type)
      && changes?.has(normalizedMoment(point)));
    if (!triggers.length) continue;
    const raw = rawRelations.get(state.id) || {};
    const sourceKeys = [institutionKey(edge.parent ?? edge.org)];
    const targetKeys = family === "staff" ? [officeKey(edge.org, edge.official)] : [institutionKey(edge.child)];
    if (![...sourceKeys, ...targetKeys].every(key => objectsByKey.has(key))) continue;
    const trigger = triggers.find(point => point === target) || triggers[0];
    const eventId = `t:${trigger.id}`;
    const event = events.find(item => item.id === eventId);
    if (event) { event.relationIds = unique([...event.relationIds, state.id]); event.objectKeys = unique([...event.objectKeys, ...sourceKeys, ...targetKeys]); }
    const sourceYear = normalizedMoment(source), targetYear = normalizedMoment(target);
    relations.push({ id: `membership:${state.id}`, kind: family === "staff" ? "编制隶属" : "上下级机构", label: trigger.event_type === "affiliation_change" ? "改隶事件" : "编制变化", sourceKeys, targetKeys, sourceYear, targetYear,
      branches: [{ relationId: state.id, sourceKeys, targetKeys, sourceYear, targetYear, ambiguousPairMapping: false }], ...date,
      eventId: event?.id || null, relationIds: [state.id], timepointIds: unique([source?.id, target?.id]), quotation: raw.quotation || "" });
  }
  // The same explicitly typed change may be stored on both ends of a staffing
  // or affiliation relation. Join those connected records, but never collapse
  // unrelated events simply because their years/quotations happen to match.
  const eventIndex = new Map(events.map((event, index) => [event.id, index]));
  const eventParent = events.map((_, index) => index);
  const eventRoot = index => eventParent[index] === index ? index : (eventParent[index] = eventRoot(eventParent[index]));
  for (const relation of relations) {
    if (!["上下级机构", "编制隶属"].includes(relation.kind)) continue;
    const indexes = relation.timepointIds.map(id => eventIndex.get(`t:${id}`)).filter(index => index != null);
    if (indexes.length < 2) continue;
    const first = events[indexes[0]];
    for (const index of indexes.slice(1)) {
      const next = events[index];
      if (first.kind === next.kind && first.year === next.year && first.category === next.category) eventParent[eventRoot(index)] = eventRoot(indexes[0]);
    }
  }
  const mergedEvents = new Map(), aliases = new Map();
  events.forEach((event, index) => {
    const root = eventRoot(index);
    if (!mergedEvents.has(root)) mergedEvents.set(root, { ...events[root], entityIds: [], objectKeys: [], timepointIds: [], relationIds: [], text: "", quotation: "" });
    const merged = mergedEvents.get(root);
    for (const field of ["entityIds", "objectKeys", "timepointIds", "relationIds"]) merged[field] = unique([...merged[field], ...event[field]]);
    merged.text = unique([merged.text, event.text].filter(Boolean)).join("；");
    merged.quotation = unique([merged.quotation, event.quotation].filter(Boolean)).join("\n");
    aliases.set(event.id, merged.id);
  });
  events.splice(0, events.length, ...mergedEvents.values());
  for (const relation of relations) if (aliases.has(relation.eventId)) relation.eventId = aliases.get(relation.eventId);
  // Rebuild memberships after relations augment endpoint keys.
  for (const object of objectsByKey.values()) object.events = [];
  for (const event of events) for (const key of event.objectKeys) objectsByKey.get(key)?.events.push(event.id);
  events.sort((a, b) => (a.year ?? Infinity) - (b.year ?? Infinity) || a.id.localeCompare(b.id));
  const objects = [...objectsByKey.values()];
  const datedKeys = new Set(objects.filter(object => object.segments.length).map(object => object.key));
  for (const event of events) if (event.timeType === 'exact' && finite(event.year)) {
    for (const key of event.objectKeys) datedKeys.add(key);
  }
  calibrateTimescapePriorities(objects, datedKeys);
  onProgress({ phase: "complete", progress: 1 });
  return { objects, events, relations, meta: { start, end, endExclusive, snapshotCount: boundaries.length - 1,
    objectCount: objects.length, datedObjectCount: objects.filter(object => object.segments.length).length,
    undatedEventCount: events.filter(event => event.year == null).length, unboundEventCount: events.filter(event => !event.objectKeys.length).length, eventCount: events.length,
    priorityBasis: "机构按有效下属覆盖及职责证据排序；官职按职责层级、所属机构覆盖排序。两类分别以可定年对象的加权中秩校准到0—1后比较；每个官职实体总权重为1，避免重复编制挤占。分数为展示优先级，不代表历史地位。",
    timeBasis: "年内小数仅用于原始纪年顺序，不代表公历日期；开口和模糊端点保留不确定标记。",
    eras: core.meta?.eras || [], emperorReigns: core.meta?.emperorReigns || [] } };
}
