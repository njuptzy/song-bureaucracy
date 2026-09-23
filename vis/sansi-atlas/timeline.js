/** Independent atlas adapter for the project's existing annual snapshot semantics. */
import { buildYearSnapshot } from '../ch1t12-design-vis/src/utils/snapshot.js';

export const SONG_START = 960;
export const SONG_END = 1279;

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
    staffEdges: [...atlas.staffing, ...(context.staffing || [])].map(row => snapshotEdge(row, 'staffing')),
    evolutionEdges: transitions.filter(row => row.relation_type === '前后演变').map(row => snapshotEdge(row, 'evolution')),
    collectiveInstanceEdges: transitions.filter(row => row.relation_type === '统称与实例').map(row => snapshotEdge(row, 'collective')),
    collectiveEntityIds: [...new Set(transitions.filter(row => row.relation_type === '统称与实例').map(row => row.source_entity_id))],
  };
}

export function makeTimelineModel(atlas) {
  const prepared = prepareSnapshotData(atlas);
  const snapshots = new Map();
  function snapshot(year) {
    const normalized = Math.max(SONG_START, Math.min(SONG_END, Math.round(Number(year))));
    if (!snapshots.has(normalized)) snapshots.set(normalized, buildYearSnapshot(prepared, normalized));
    return snapshots.get(normalized);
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
  return { prepared, snapshot, edgeFor, segments };
}
