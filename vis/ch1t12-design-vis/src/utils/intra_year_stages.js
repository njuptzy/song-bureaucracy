// 年内分段：同一年里选中机构发生多次（有月日的）变化时，把该年拆成若干阶段，
// 每段对应一个截面。看选中机构本身是否存在、上级、下级与编制，以及它的前身、
// 后继（前后演变关系）是否存在、隶属何处——这样选中总计司也能切到三司尚存的阶段。
// 只保留让这些内容真正变化的时刻；只知年份的记载算在年初。

import { buildMomentSnapshot, timepointMoment } from "./snapshot.js";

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

export function focusSignature(snapshot, focusId, lineageIds = []) {
  const lineage = [...lineageIds].sort((a, b) => a - b).map((id) => {
    if (!snapshot.entityIds.has(id)) return `${id}:-`;
    const parents = snapshot.hierarchyEdges.filter((edge) => edge.child === id).map((edge) => edge.parent).sort();
    return `${id}:${parents}`;
  });
  const present = snapshot.entityIds.has(focusId);
  const parents = snapshot.hierarchyEdges.filter((edge) => edge.child === focusId).map((edge) => edge.parent).sort();
  const children = snapshot.hierarchyEdges.filter((edge) => edge.parent === focusId).map((edge) => edge.child).sort();
  const staff = snapshot.staffEdges.filter((edge) => edge.org === focusId)
    .map((edge) => `${edge.official}:${edge.staff_quota ?? ""}`).sort();
  return `${present}|${parents}|${children}|${staff}|${lineage}`;
}

// 标签取该时刻的月日原文，如“五月二十一日”“闰十月二十五日”。
function momentLabel(timepoint) {
  return `${timepoint.month_text || ""}${timepoint.day_text || ""}` || "月日不详";
}

/**
 * @returns {Array<{moment:number, label:string, isYearStart:boolean}>}
 *   少于两段时返回空数组（该年对该机构无需分段）。
 */
export function intraYearStages(data, year, focusId, { buildSnapshot = buildMomentSnapshot } = {}) {
  if (focusId == null) return [];
  const lineage = focusLineage(data, focusId);
  const labels = new Map();
  const candidates = new Set([...focusNeighborhood(data, focusId), ...lineage]);
  for (const lineageId of lineage) for (const id of focusNeighborhood(data, lineageId)) candidates.add(id);
  for (const entityId of candidates) {
    for (const timepoint of data?.timepoints?.[entityId] || []) {
      const moment = timepointMoment(timepoint);
      if (moment == null || Math.floor(moment) !== year || moment === year) continue;
      if (!labels.has(moment)) labels.set(moment, momentLabel(timepoint));
    }
  }
  if (!labels.size) return [];
  const stages = [];
  let previous = null;
  for (const moment of [year, ...[...labels.keys()].sort((a, b) => a - b)]) {
    const signature = focusSignature(buildSnapshot(data, moment), focusId, lineage);
    if (signature === previous) continue;
    stages.push({ moment, label: moment === year ? "年初" : labels.get(moment), isYearStart: moment === year });
    previous = signature;
  }
  return stages.length > 1 ? stages : [];
}
