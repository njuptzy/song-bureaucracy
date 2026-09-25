// 年内分段：同一年里选中机构发生多次（有月日的）变化时，把该年拆成若干阶段，
// 每段对应一个截面。只看选中机构本身是否存在、上级、下级与编制，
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

export function focusSignature(snapshot, focusId) {
  const present = snapshot.entityIds.has(focusId);
  const parents = snapshot.hierarchyEdges.filter((edge) => edge.child === focusId).map((edge) => edge.parent).sort();
  const children = snapshot.hierarchyEdges.filter((edge) => edge.parent === focusId).map((edge) => edge.child).sort();
  const staff = snapshot.staffEdges.filter((edge) => edge.org === focusId)
    .map((edge) => `${edge.official}:${edge.staff_quota ?? ""}`).sort();
  return `${present}|${parents}|${children}|${staff}`;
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
  const labels = new Map();
  for (const entityId of focusNeighborhood(data, focusId)) {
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
    const signature = focusSignature(buildSnapshot(data, moment), focusId);
    if (signature === previous) continue;
    stages.push({ moment, label: moment === year ? "年初" : labels.get(moment), isYearStart: moment === year });
    previous = signature;
  }
  return stages.length > 1 ? stages : [];
}
