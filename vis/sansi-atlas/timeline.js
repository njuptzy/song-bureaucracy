/** Independent atlas adapter for the project's existing annual snapshot semantics. */
import { buildYearSnapshot } from '../ch1t12-design-vis/src/utils/snapshot.js';

export const SONG_START = 960;
export const SONG_END = 1279;

export function staffQuotaWithoutDate(record) {
  if (record.relation_type !== '编制隶属' || record.staff_quota == null) return false;
  const kind = String(record.staff_type || '').trim();
  if (kind.length < 2) return false;
  const numerals = { 1: '一', 2: '二', 3: '三', 4: '四', 5: '五', 6: '六', 7: '七', 8: '八', 9: '九', 10: '十' };
  const quota = numerals[record.staff_quota];
  if (!quota) return false;
  const clauses = String(record.quotation || '').split(/[。；]/).filter(text => text.includes(kind) && text.includes(`${quota}人`));
  return clauses.length > 0 && clauses.every(text => !/(?:元|[一二三四五六七八九十廿卅〇零两\d]+)年/.test(text));
}

function snapshotEdge(row, kind) {
  const base = {
    id: row.id,
    states: [{ id: row.id, subject_timepoint_id: row.subject_id, object_timepoint_id: row.object_id }],
    periods: [],
  };
  if (kind === 'hierarchy') return { ...base, parent: row.source_entity_id, child: row.target_entity_id };
  if (kind === 'staffing') return { ...base, org: row.source_entity_id, official: row.target_entity_id, staff_quota: row.staff_quota, staff_type: row.staff_type };
  if (row.relation_type === '统称与实例') return { ...base, collective: row.source_entity_id, instance: row.target_entity_id };
  return { ...base, source: row.source_entity_id, target: row.target_entity_id };
}

export function prepareSnapshotData(atlas) {
  const context = atlas.snapshot_context || {};
  const points = {};
  for (const point of [...(atlas.timepoints || []), ...(context.timepoints || [])]) {
    const date = point.date || {};
    (points[point.entity_id] ||= []).push({
      ...point, year_start: date.start, year_end: date.end, time_type: date.type,
    });
  }
  const transitions = context.transitions || [];
  return {
    entities: [...atlas.entities, ...(context.entities || [])],
    timepoints: points,
    hierarchyEdges: [...atlas.hierarchy, ...(context.hierarchy || [])].map(row => snapshotEdge(row, 'hierarchy')),
    // A quota sentence without a date cannot inherit the year of an unrelated
    // endpoint sentence. Keep its raw record in the atlas, but omit its annual edge.
    staffEdges: [...atlas.staffing, ...(context.staffing || [])]
      .filter(row => !staffQuotaWithoutDate(row)).map(row => snapshotEdge(row, 'staffing')),
    evolutionEdges: transitions.filter(row => row.relation_type === '前后演变').map(row => snapshotEdge(row, 'evolution')),
    collectiveInstanceEdges: transitions.filter(row => row.relation_type === '统称与实例').map(row => snapshotEdge(row, 'collective')),
    collectiveEntityIds: [...new Set(transitions.filter(row => row.relation_type === '统称与实例').map(row => row.source_entity_id))],
  };
}

export function makeTimelineModel(atlas) {
  const prepared = prepareSnapshotData(atlas);
  const snapshots = new Map();
  const ownSnapshots = new Map();
  function snapshot(year) {
    const normalized = Math.max(SONG_START, Math.min(SONG_END, Math.round(Number(year))));
    if (!snapshots.has(normalized)) snapshots.set(normalized, buildYearSnapshot(prepared, normalized));
    return snapshots.get(normalized);
  }
  function ownSnapshot(year) {
    const normalized = Math.max(SONG_START, Math.min(SONG_END, Math.round(Number(year))));
    // Remove relation evidence for this separate question: did an entity's own
    // timepoints say it continued? A missing parent must not erase the child.
    if (!ownSnapshots.has(normalized)) ownSnapshots.set(normalized, buildYearSnapshot({
      ...prepared, hierarchyEdges: [], staffEdges: [], collectiveEntityIds: [],
    }, normalized));
    return ownSnapshots.get(normalized);
  }
  function edgeFor(kind, parentId, childId, year) {
    const current = snapshot(year);
    return kind === 'hierarchy'
      ? current.hierarchyEdges.find(edge => edge.parent === parentId && edge.child === childId)
      : current.staffEdges.find(edge => edge.org === parentId && edge.official === childId);
  }
  function segments(kind, parentId, childId, start, end) {
    const result = [];
    let open = null;
    for (let year = start; year <= end; year++) {
      const active = Boolean(edgeFor(kind, parentId, childId, year));
      if (active && open == null) open = year;
      if (!active && open != null) { result.push({ start: open, end: year - 1 }); open = null; }
    }
    if (open != null) result.push({ start: open, end });
    return result;
  }
  function presenceSegments(entityId, start, end) {
    const result = [];
    let open = null;
    for (let year = start; year <= end; year++) {
      const present = ownSnapshot(year).entityIds.has(entityId);
      if (present && open == null) open = year;
      if (!present && open != null) { result.push({ start: open, end: year - 1 }); open = null; }
    }
    if (open != null) result.push({ start: open, end });
    return result;
  }
  return { prepared, snapshot, ownSnapshot, edgeFor, segments, presenceSegments };
}
