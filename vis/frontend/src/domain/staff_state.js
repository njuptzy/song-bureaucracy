/**
 * 机构编制状态历时聚合与快照索引缓存工具。
 */
// 编制（机构设某官）在截面中的确定程度，与机构框、演变图色带同一套四级状态：
// certain 确定、presumed 推定、possible 可能、weak 弱推定。
// 一格编制同时表示“机构存在、官职存在、此关系已成立、此关系仍在延续”，取四者中最弱的。
import { existenceStateOf, timepointMoment } from './snapshot.js';
import { hierarchyTimeState } from './hierarchy_time_encoding.js';

const STRENGTH = { certain: 3, presumed: 2, possible: 1, weak: 0 };
const STRONG_YEARS = 30;
const BREAKPOINTS = [1082, 1127];

/** 两个状态中较弱的一个；null 表示该项不参与。 */
export const weakerState = (a, b) => (a == null ? b : b == null ? a : STRENGTH[a] <= STRENGTH[b] ? a : b);

const indexCache = new WeakMap();
/**
 * 构建并按数据集 `WeakMap` 缓存全部时间点与原始关系的快速查找索引。
 * @param {object} data 核心数据集
 * @returns {{ points: Map<string, object>, owners: Map<string, string>, relations: Map<string, object> }} 编制状态依赖索引
 */
function staffIndex(data) {
  if (indexCache.has(data)) return indexCache.get(data);
  const points = new Map();
  for (const [owner, rows] of Object.entries(data.timepoints || {})) {
    for (const row of rows || []) if (row?.id != null) points.set(row.id, row.entity_id == null ? { ...row, entity_id: Number(owner) } : row);
  }
  const relations = new Map((data.timelineRelations || []).map((row) => [String(row.id), row]));
  const entities = new Map((data.entities || []).map((entity) => [entity.id, entity]));
  const orgsByOfficial = new Map();
  const evidenceByPair = new Map();
  // 模糊时期的记载自区间起点算作见存，与截面中隶属、编制关系的生效时刻一致。
  const momentOf = (row) => (row?.time_type === 'bounded' ? row.year_start : timepointMoment(row));
  for (const edge of data.staffEdges || []) {
    if (!orgsByOfficial.has(edge.official)) orgsByOfficial.set(edge.official, new Set());
    orgsByOfficial.get(edge.official).add(edge.org);
    const key = `${edge.org}:${edge.official}`;
    if (!evidenceByPair.has(key)) evidenceByPair.set(key, []);
    for (const state of edge.states || []) {
      const moments = [state.subject_timepoint_id, state.object_timepoint_id]
        .map((id) => momentOf(points.get(id))).filter(Number.isFinite);
      if (moments.length) evidenceByPair.get(key).push(Math.max(...moments));
    }
  }
  for (const list of evidenceByPair.values()) list.sort((a, b) => a - b);
  const index = { points, relations, entities, orgsByOfficial, evidenceByPair };
  indexCache.set(data, index);
  return index;
}

/** 本机构此官职自己的记载新旧：记载之间确定；最后一条之后推定，超过 30 年或跨过元丰改制、南渡为弱推定。 */
function recordAgeState(evidence, year) {
  let lo = 0, hi = evidence.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (evidence[mid] <= year) lo = mid + 1;
    else hi = mid;
  }
  if (lo === 0) return null;
  const last = evidence[lo - 1];
  if (year < Math.floor(last) + 1) return 'certain';
  let weakFrom = Math.floor(last) + STRONG_YEARS + 1;
  for (const breakpoint of BREAKPOINTS) if (breakpoint > last && breakpoint < weakFrom) weakFrom = breakpoint;
  return year >= weakFrom ? 'weak' : 'presumed';
}

/** 截面中一条编制关系的状态。 */
export function staffEdgeStateOf(data, snapshot, edge) {
  const { points, relations, orgsByOfficial, evidenceByPair } = staffIndex(data);
  const year = snapshot.moment ?? snapshot.year;
  const sourceOfficial = edge.carriedFrom ?? edge.official;
  // 关系时间：模糊时期未到终点为可能；一端年份借自对端为推定。
  const timing = hierarchyTimeState(edge, points, relations, year);
  // 只在本机构设置的官职，官职本身的存续即是这格编制的存续；通用官职（判官、推官等）要看本机构这条编制自己的记载。
  const exclusive = (orgsByOfficial.get(sourceOfficial)?.size ?? 0) <= 1;
  const age = exclusive ? null : recordAgeState(evidenceByPair.get(`${edge.org}:${sourceOfficial}`) || [], year);
  return [existenceStateOf(snapshot, edge.org), existenceStateOf(snapshot, edge.official), timing, age]
    .reduce(weakerState, null) ?? 'certain';
}
