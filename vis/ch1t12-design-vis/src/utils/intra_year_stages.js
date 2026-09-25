// 年内分段：同一年里选中机构发生多次（有月日的）变化时，把该年拆成若干阶段，
// 每段对应一个截面。看选中机构本身是否存在、上级、下级与编制，以及它的前身、
// 后继（前后演变关系）是否存在、隶属何处——这样选中总计司也能切到三司尚存的阶段。
// 每段附带相对上一段（首段相对上年末）的变化，点击后据此说明变了什么。
// 只知年份的记载算在年初。

import { YEAR_END_FRACTION, buildMomentSnapshot, timepointMoment } from "./snapshot.js";

const EDGE_ENDPOINTS = [
  ["hierarchyEdges", "parent", "child"],
  ["staffEdges", "org", "official"],
  ["evolutionEdges", "source", "target"],
  ["collectiveInstanceEdges", "collective", "instance"],
];

// 与焦点机构直接相连的实体：它们的时间点决定了焦点周边关系的生效时刻。
export function focusNeighborhood(data, focusId) {
  const ids = new Set([focusId]);
  for (const [key, a, b] of EDGE_ENDPOINTS) {
    for (const edge of data?.[key] || []) {
      if (edge[a] === focusId) ids.add(edge[b]);
      if (edge[b] === focusId) ids.add(edge[a]);
    }
  }
  return ids;
}

// 前身与后继：与焦点机构直接有前后演变关系的实体。
export function focusLineage(data, focusId) {
  const ids = new Set();
  for (const edge of data?.evolutionEdges || []) {
    if (edge.source === focusId && edge.target !== focusId) ids.add(edge.target);
    if (edge.target === focusId && edge.source !== focusId) ids.add(edge.source);
  }
  return ids;
}

// 焦点周边的可比较事实：焦点与前身、后继各自是否存在、隶属何处；焦点的下级与编制。
export function focusFacts(snapshot, focusId, lineageIds = []) {
  const parentsOf = (id) => snapshot.hierarchyEdges
    .filter((edge) => edge.child === id).map((edge) => edge.parent).sort((a, b) => a - b);
  const presence = new Map();
  for (const id of [focusId, ...[...lineageIds].sort((a, b) => a - b)]) {
    presence.set(id, snapshot.entityIds.has(id) ? parentsOf(id) : null);
  }
  const children = snapshot.hierarchyEdges
    .filter((edge) => edge.parent === focusId).map((edge) => edge.child).sort((a, b) => a - b);
  const staff = new Map();
  for (const edge of snapshot.staffEdges.filter((item) => item.org === focusId)) {
    staff.set(edge.official, edge.staff_quota ?? null);
  }
  return { presence, children, staff };
}

export function focusSignature(snapshot, focusId, lineageIds = []) {
  const facts = focusFacts(snapshot, focusId, lineageIds);
  return JSON.stringify([
    [...facts.presence],
    facts.children,
    [...facts.staff].sort((a, b) => a[0] - b[0]),
  ]);
}

/**
 * 两段之间的变化，供点击后说明“这一段变了什么”。
 * @returns {{appeared:number[], disappeared:number[], disappearedFrom:Array<{id, from}>,
 *   reparented:Array<{id, from, to}>,
 *   childrenAdded:number[], childrenRemoved:number[],
 *   staffAdded:Array<{official, quota}>, staffRemoved:Array<{official, quota}>, staffChanged:Array<{official, from, to}>}}
 */
export function diffFocusFacts(previous, next) {
  const result = {
    appeared: [], disappeared: [], disappearedFrom: [], reparented: [],
    childrenAdded: [], childrenRemoved: [],
    staffAdded: [], staffRemoved: [], staffChanged: [],
  };
  for (const [id, parents] of next.presence) {
    const before = previous.presence.get(id) ?? null;
    if (before == null && parents != null) result.appeared.push(id);
    else if (before != null && parents == null) {
      // 记下消失前的上级，供视图在原位置留下虚影。
      result.disappeared.push(id);
      result.disappearedFrom.push({ id, from: before });
    }
    else if (before != null && String(before) !== String(parents)) result.reparented.push({ id, from: before, to: parents });
  }
  const beforeChildren = new Set(previous.children);
  const afterChildren = new Set(next.children);
  result.childrenAdded = next.children.filter((id) => !beforeChildren.has(id));
  result.childrenRemoved = previous.children.filter((id) => !afterChildren.has(id));
  for (const [official, quota] of next.staff) {
    if (!previous.staff.has(official)) result.staffAdded.push({ official, quota });
    else if (previous.staff.get(official) !== quota) {
      result.staffChanged.push({ official, from: previous.staff.get(official), to: quota });
    }
  }
  for (const [official, quota] of previous.staff) {
    if (!next.staff.has(official)) result.staffRemoved.push({ official, quota });
  }
  return result;
}

const RELATION_KEYS = [
  ["hierarchyEdges", "parent", "child"],
  ["staffEdges", "org", "official"],
  ["evolutionEdges", "source", "target"],
  ["collectiveInstanceEdges", "collective", "instance"],
];

// 可能改变焦点画面的时间点（每个数据集、每个焦点只算一次）：
// 焦点及其前身、后继的全部时间点；与它们直接相连的关系两端；
// 其余相关实体只取设立/撤销类时间点与其隶属、演变、统称关系两端。其他记载（如下级自身的职掌）
// 不会改变焦点的存在、上下级与编制，不必逐一试算截面。
const relevantTimepointCache = new WeakMap();
function relevantTimepoints(data, focusId, lineage) {
  if (!relevantTimepointCache.has(data)) relevantTimepointCache.set(data, new Map());
  const byFocus = relevantTimepointCache.get(data);
  if (byFocus.has(focusId)) return byFocus.get(focusId);
  const core = new Set([focusId, ...lineage]);
  const neighborhood = new Set(core);
  for (const id of core) for (const neighbor of focusNeighborhood(data, id)) neighborhood.add(neighbor);
  const ids = new Set();
  for (const [key, a, b] of RELATION_KEYS) {
    for (const edge of data?.[key] || []) {
      const touchesCore = core.has(edge[a]) || core.has(edge[b]);
      // 相关实体的改隶（如下级拨入别处）、演变与统称归属也会改变焦点画面；编制则只看焦点自身。
      const structuralOfNeighbor = key !== "staffEdges" && (neighborhood.has(edge[a]) || neighborhood.has(edge[b]));
      if (!touchesCore && !structuralOfNeighbor) continue;
      for (const state of edge.states || []) {
        if (state.subject_timepoint_id != null) ids.add(state.subject_timepoint_id);
        if (state.object_timepoint_id != null) ids.add(state.object_timepoint_id);
      }
    }
  }
  const result = [];
  for (const entityId of neighborhood) {
    for (const timepoint of data?.timepoints?.[entityId] || []) {
      const lifecycle = timepoint.lifecycle_effect === "activate" || timepoint.lifecycle_effect === "deactivate";
      if (core.has(entityId) || lifecycle || ids.has(timepoint.id)) result.push(timepoint);
    }
  }
  byFocus.set(focusId, result);
  return result;
}

// 可能出现年内分段的年份（焦点相关记载里有月日的年份），升序。
export function intraYearCandidateYears(data, focusId) {
  if (focusId == null) return [];
  const years = new Set();
  for (const timepoint of relevantTimepoints(data, focusId, focusLineage(data, focusId))) {
    const moment = timepointMoment(timepoint);
    if (moment != null && moment !== Math.floor(moment)) years.add(Math.floor(moment));
  }
  return [...years].sort((a, b) => a - b);
}

// 年末差异会漏掉年内先设后撤等净零变化。只对观察对象补查更近的候选年份，
// 每个方向找到首个确有分段的年份即停止，不把有月日的普通记载当作变化。
export function supplementIntraYearSummary(data, focusId, year, summary, {
  stagesForYear = (candidate) => intraYearStages(data, candidate, focusId),
  yearMin = -Infinity,
  yearMax = Infinity,
} = {}) {
  const result = { past: null, current: null, future: null, total: 0, ...summary };
  const candidates = intraYearCandidateYears(data, focusId)
    .filter((candidate) => candidate >= yearMin && candidate <= yearMax);
  for (const direction of ["past", "future"]) {
    const years = direction === "past"
      ? candidates.filter((candidate) => candidate < year).reverse()
      : candidates.filter((candidate) => candidate > year);
    for (const candidate of years) {
      const distance = Math.abs(candidate - year);
      if (result[direction] && distance >= Math.abs(result[direction].year - year)) break;
      const stages = stagesForYear(candidate);
      if (stages.length < 2) continue;
      result[direction] = { year: candidate, distance, count: stages.length - 1 };
      result.total += 1;
      break;
    }
  }
  return result;
}

// 标签取该时刻的月日原文，如“五月二十一日”“闰十月二十五日”。
function momentLabel(timepoint) {
  return `${timepoint.month_text || ""}${timepoint.day_text || ""}` || "月日不详";
}

/**
 * @returns {Array<{moment:number, label:string, isYearStart:boolean, changes:object}>}
 *   少于两段时返回空数组（该年对该机构无需分段）。
 */
export function intraYearStages(data, year, focusId, { buildSnapshot = buildMomentSnapshot } = {}) {
  if (focusId == null) return [];
  const lineage = focusLineage(data, focusId);
  const labels = new Map();
  for (const timepoint of relevantTimepoints(data, focusId, lineage)) {
    const moment = timepointMoment(timepoint);
    if (moment == null || Math.floor(moment) !== year || moment === year) continue;
    if (!labels.has(moment)) labels.set(moment, momentLabel(timepoint));
  }
  if (!labels.size) return [];
  const stages = [];
  let previousFacts = focusFacts(buildSnapshot(data, year - 1 + YEAR_END_FRACTION), focusId, lineage);
  let previousSignature = null;
  for (const moment of [year, ...[...labels.keys()].sort((a, b) => a - b)]) {
    const snapshot = buildSnapshot(data, moment);
    const signature = focusSignature(snapshot, focusId, lineage);
    if (signature === previousSignature) continue;
    const facts = focusFacts(snapshot, focusId, lineage);
    stages.push({
      moment,
      label: moment === year ? "年初" : labels.get(moment),
      isYearStart: moment === year,
      changes: diffFocusFacts(previousFacts, facts),
    });
    previousFacts = facts;
    previousSignature = signature;
  }
  return stages.length > 1 ? stages : [];
}
