/**
 * @module node_change_timeline
 * 机构变化时间线批算与负载裁剪模块。
 * 负责裁剪传往后台 Worker 的最小结构字段、计算数据指纹，并逐年构建截面生成全时段节点变化序列。
 */

import { buildYearSnapshot } from "./snapshot.js";
import { governanceSeatEntityIds, hierarchyEdgesWithoutSeats } from "./governance_seats.js";
import { diffYearStates, yearState } from "./node_change_marks.js";

/**
 * 截面变化计算所需的最小画布数据字段名列表。
 * @type {string[]}
 */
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

/**
 * 节点变化点计算算法版本号，用于在规则升级时自动淘汰浏览器缓存。
 * @type {number}
 */
// 变化点算法版本；算法改动时递增，使浏览器中缓存的旧结果失效。
export const NODE_CHANGE_ALGORITHM_VERSION = 8; // 5：有界存续不连带隐去；6：始置前的关系证据不作数；7：上级缺席期间设立者不连带隐去；8：下级随上级改名转挂

/**
 * 计算文本的 32 位 FNV-1a 哈希与长度组合指纹，用于校验缓存有效性。
 * @param {string} text - 待计算指纹的字符串
 * @returns {string} 形如 `<hex>-<length>` 的文本指纹
 */
// 数据指纹（FNV-1a 32 位 + 长度），用于判断缓存的变化点是否仍对应当前数据。
export function hashText(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${hash.toString(16)}-${text.length}`;
}

/**
 * 从完整画布数据中提取后台变化点计算所需的最小结构负载对象。
 * @param {object} data - 完整画布数据
 * @returns {object} 仅包含 `NODE_CHANGE_PAYLOAD_KEYS` 字段的精简对象
 */
export function nodeChangePayload(data) {
  return Object.fromEntries(NODE_CHANGE_PAYLOAD_KEYS.map((key) => [key, data?.[key]]));
}

/**
 * 构建与层级视图一致的追踪机构集合（排除统称实体与治所实体）。
 * @param {object} data - 画布数据
 * @returns {{tracked: Set<number>, seats: Set<number>}} 需追踪的机构 ID 集合与治所实体 ID 集合
 */
// 追踪范围与层级视图一致：机构类实体，排除统称与治所。
export function nodeChangeTracking(data) {
  const collective = new Set(data?.collectiveEntityIds || []);
  const seats = governanceSeatEntityIds(data?.timepoints);
  const tracked = new Set((data?.entities || [])
    .filter((entity) => entity.type === "机构" && !collective.has(entity.id) && !seats.has(entity.id))
    .map((entity) => entity.id));
  return { tracked, seats };
}

/**
 * 计算指定年份的机构层级与编制截面压缩状态。
 * @param {object} data - 画布数据
 * @param {number} year - 公元年份
 * @param {{tracked: Set<number>, seats: Set<number>}} [tracking=nodeChangeTracking(data)] - 追踪范围配置
 * @returns {{ids: Set<number>, parentsOf: Map<number, number[]>, childrenOf: Map<number, Set<number>>, staffOf: Map<number, Map<number, any>>}} 该年的压缩状态
 */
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
 * 逐年计算层级截面并比较相邻两年，返回 `[[entityId, 变化列表], ...]`。
 * @param {object} data - 画布数据
 * @param {{yearMin?: number, yearMax?: number, onProgress?: (ratio: number) => void}} [options={}] - 起止年份与进度回调配置
 * @returns {Array<[number, Array<object>]>} 各机构的变化时间线键值对数组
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
