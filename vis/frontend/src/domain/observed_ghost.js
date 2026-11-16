/**
 * @module observed_ghost
 * 观察焦点机构缺席时的原位虚影（“未设”/“已撤”）定位模块。
 * 基于真实年内时刻截面查找被观察实体最近一次历史存续位置或未来首次设立位置。
 */

import { buildMomentSnapshot, timepointMoment } from "./snapshot.js";
import { focusLineage, focusNeighborhood } from "./intra_year_stages.js";

// Cache compact facts rather than retaining every complete historical snapshot.
// Data is replaced on revision; callers using a custom builder have isolated caches.
const datasetCache = new WeakMap();
const BEFORE_EVENT = 1e-7;

/**
 * 获取或构建指定焦点实体在当前数据集与快照构建器下的相关时刻列表与事实缓存。
 * @param {object} data - 画布数据
 * @param {number} focusId - 被观察焦点实体的 ID
 * @param {(data: object, moment: number) => object} buildSnapshot - 时刻截面构建函数
 * @returns {{moments: number[], facts: Map<number, number[]|null>}} 排序后的相关时刻与按需缓存的父节点事实映射
 */
function contextFor(data, focusId, buildSnapshot) {
  if (!datasetCache.has(data)) datasetCache.set(data, new WeakMap());
  const builders = datasetCache.get(data);
  if (!builders.has(buildSnapshot)) builders.set(buildSnapshot, new Map());
  const focuses = builders.get(buildSnapshot);
  if (focuses.has(focusId)) return focuses.get(focusId);
  const related = new Set([focusId, ...focusLineage(data, focusId)]);
  for (const id of [...related]) {
    for (const neighbor of focusNeighborhood(data, id)) related.add(neighbor);
  }
  const moments = new Set();
  for (const id of related) {
    for (const point of data.timepoints?.[id] || []) {
      const moment = timepointMoment(point);
      if (moment == null || !Number.isFinite(moment)) continue;
      moments.add(moment);
      // Temporary/single-evidence intervals can end at a year boundary without
      // an explicit abolition timepoint; let the snapshot decide the semantics.
      if (Number.isFinite(point.year_end)) moments.add(point.year_end + 1);
    }
  }
  const context = { moments: [...moments].sort((a, b) => a - b), facts: new Map() };
  focuses.set(focusId, context);
  return context;
}

/**
 * 基于真实年内时刻截面定位当前缺席的被观察实体虚影位置与状态标签。
 * 历史存续位置优先于未来复置位置（保留原位标“已撤”，从未出现过则按未来位置标“未设”）。
 * Locate an absent observed entity using actual intra-year snapshots.
 * A past existence wins over a future restoration: keep its former position.
 * The caller supplies the transient “撤” label for the current removal step.
 * @param {object} data - 画布数据
 * @param {number} focusId - 被观察实体的 ID
 * @param {number} moment - 当前查看时刻
 * @param {{buildSnapshot?: (data: object, moment: number) => object, currentSnapshot?: object|null}} [options={}] - 快照构建器与当前已算快照
 * @returns {{id: number, tag: string, parent: number|null}|null} 虚影挂载信息；若实体当前在场或参数无效则返回 `null`
 */
export function observedGhostPlacementForMoment(
  data, focusId, moment, { buildSnapshot = buildMomentSnapshot, currentSnapshot = null } = {},
) {
  if (!data || focusId == null || !Number.isFinite(moment)) return null;
  const context = contextFor(data, focusId, buildSnapshot);
  const current = currentSnapshot ?? buildSnapshot(data, moment);
  if (current.entityIds.has(focusId)) return null;
  const factsAt = (at) => {
    if (!context.facts.has(at)) {
      const snapshot = buildSnapshot(data, at);
      context.facts.set(at, snapshot.entityIds.has(focusId)
        ? snapshot.hierarchyEdges.filter((edge) => edge.child === focusId).map((edge) => edge.parent)
        : null);
    }
    return context.facts.get(at);
  };
  const placement = (parents, tag) => ({
    id: focusId,
    tag,
    parent: parents.find((id) => current.entityIds.has(id)) ?? null,
  });
  // Probe just before each relevant boundary as well as at it: a same-year
  // establishment and abolition must not disappear into a net-zero year-end diff.
  for (let index = context.moments.length - 1; index >= 0; index -= 1) {
    const at = context.moments[index];
    if (at > moment) continue;
    for (const probe of [at, at - BEFORE_EVENT]) {
      const parents = factsAt(probe);
      if (parents) return placement(parents, "已撤");
    }
  }
  for (const at of context.moments) {
    if (at <= moment) continue;
    const parents = factsAt(at);
    if (parents) return placement(parents, "未设");
  }
  return placement([], "未设");
}
