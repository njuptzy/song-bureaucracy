import { buildYearSnapshot } from "./snapshot.js";
import { governanceSeatEntityIds, hierarchyEdgesWithoutSeats } from "./governance_seats.js";
import { diffYearStates, yearState } from "./node_change_marks.js";

// 截面计算需要的字段；其余大字段（辞典、引文）不必传给后台线程。
export const NODE_CHANGE_PAYLOAD_KEYS = [
  "entities",
  "timepoints",
  "hierarchyEdges",
  "staffEdges",
  "evolutionEdges",
  "collectiveEntityIds",
  "collectiveInstanceEdges",
];

// 变化点算法版本；算法改动时递增，使浏览器中缓存的旧结果失效。
export const NODE_CHANGE_ALGORITHM_VERSION = 8; // 5：有界存续不连带隐去；6：始置前的关系证据不作数；7：上级缺席期间设立者不连带隐去；8：下级随上级改名转挂

// 数据指纹（FNV-1a 32 位 + 长度），用于判断缓存的变化点是否仍对应当前数据。
export function hashText(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${hash.toString(16)}-${text.length}`;
}

export function nodeChangePayload(data) {
  return Object.fromEntries(NODE_CHANGE_PAYLOAD_KEYS.map((key) => [key, data?.[key]]));
}

// 追踪范围与层级视图一致：机构类实体，排除统称与治所。
export function nodeChangeTracking(data) {
  const collective = new Set(data?.collectiveEntityIds || []);
  const seats = governanceSeatEntityIds(data?.timepoints);
  const tracked = new Set((data?.entities || [])
    .filter((entity) => entity.type === "机构" && !collective.has(entity.id) && !seats.has(entity.id))
    .map((entity) => entity.id));
  return { tracked, seats };
}

// 某一年的层级截面状态（可见机构及其上下级）。
export function nodeStateForYear(data, year, tracking = nodeChangeTracking(data)) {
  const snapshot = buildYearSnapshot(data, year);
  return yearState({
    entityIds: snapshot.entityIds,
    hierarchyEdges: hierarchyEdgesWithoutSeats(snapshot.hierarchyEdges, tracking.seats),
    staffEdges: snapshot.staffEdges,
  }, tracking.tracked);
}

/**
 * 逐年计算层级截面并比较相邻两年，返回 [[entityId, 变化列表], ...]。
 */
export function computeNodeChangeTimeline(data, { yearMin, yearMax, onProgress } = {}) {
  const tracking = nodeChangeTracking(data);
  const changes = new Map();
  let previous = null;
  for (let year = yearMin; year <= yearMax; year += 1) {
    const state = nodeStateForYear(data, year, tracking);
    if (previous) diffYearStates(previous, state, year, changes);
    previous = state;
    if (onProgress && (year - yearMin) % 16 === 0) {
      onProgress((year - yearMin) / Math.max(1, yearMax - yearMin));
    }
  }
  return [...changes];
}
