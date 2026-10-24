// 几何只能消费已核定的语义，不能由入度、出度、屏幕坐标反推合并或分拆。
import { relationKind, isMerge, isSplit } from './data_semantics.js';

export const SAME_MOMENT_EPS = 1e-6;
export const sameMoment = (a, b) => Number.isFinite(a) && Number.isFinite(b)
  && Math.abs(a - b) <= SAME_MOMENT_EPS;

// 仅用于稳定行序；不作为某一年的隶属或可达性事实。
export function layoutParentOf(org, orgById) {
  const durations = new Map();
  for (const span of org?.intervals || []) for (const id of span.displayParents ?? span.parents ?? []) {
    if (id === org.id || !orgById.has(id)) continue;
    durations.set(id, (durations.get(id) || 0) + Math.max(0, span.end - span.start));
  }
  const [id] = [...durations].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0] || [];
  return orgById.get(id) || null;
}

export function parentIdsAt(org, moment) {
  return [...new Set((org?.intervals || []).filter((span) => span.start <= moment && moment < span.end)
    .flatMap((span) => span.parents || []))];
}

// 一整条机构只有在各时期始终归属同一部时，才能整体嵌入该部。
// 中间上级的隶属也随时间查询，不能把“曾经属于”或最长父链扩展至全时期。
export function createDepartmentResolver(orgById, departmentTitles, rootTitles) {
  const departments = new Set(departmentTitles), roots = new Set(rootTitles);
  const boundaries = [...new Set([...orgById.values()].flatMap((org) => (org.intervals || [])
    .flatMap((span) => [span.start, span.end])))].sort((a, b) => a - b);
  const resolved = new Map();
  const at = (org, moment, seen = new Set()) => {
    if (seen.has(org.id)) return new Set([null]);
    const active = (org.intervals || []).filter((span) => span.start <= moment && moment < span.end);
    if (!active.length) return new Set([null]);
    if (departments.has(org.title)) return new Set([org.title]);
    if (roots.has(org.title)) return new Set([null]);
    const parents = [...new Set(active.flatMap((span) => span.parents || []))]
      .map((id) => orgById.get(id)).filter(Boolean);
    if (!parents.length) return new Set([null]);
    const path = new Set([...seen, org.id]);
    return new Set(parents.flatMap((parent) => [...at(parent, moment, path)]));
  };
  return (org) => {
    if (resolved.has(org.id)) return resolved.get(org.id);
    const values = new Set();
    for (const span of org.intervals || []) {
      const cuts = [span.start, ...boundaries.filter((t) => t > span.start && t < span.end), span.end];
      for (let i = 1; i < cuts.length; i++) {
        if (cuts[i] <= cuts[i - 1]) continue;
        for (const value of at(org, (cuts[i - 1] + cuts[i]) / 2)) values.add(value);
        if (values.has(null) || values.size > 1) { resolved.set(org.id, null); return null; }
      }
    }
    const result = values.size === 1 ? [...values][0] : null;
    resolved.set(org.id, result);
    return result;
  };
}

export function canShareSuccessionRow(link, source, target) {
  if (!['rename', 'reorganize', 'merge', 'incorporate', 'split'].includes(relationKind(link))) return false;
  if (link.sameTime === false || (link.temporalStatus && link.temporalStatus !== 'exact')) return false;
  if (source.intervals.some((span) => span.displayOnly) || target.intervals.some((span) => span.displayOnly)) return false;
  const end = Math.max(...source.intervals.map((span) => span.end));
  const start = Math.min(...target.intervals.map((span) => span.start));
  if (!sameMoment(end, link.moment) || !sameMoment(start, link.moment)) return false;
  const before = parentIdsAt(source, end - SAME_MOMENT_EPS);
  const after = parentIdsAt(target, start + SAME_MOMENT_EPS);
  return before.length === after.length && before.every((id) => after.includes(id));
}

// 不同日期即使压缩到同一像素，也不能合为一次历史事件。
// 不确定类型、不同端点日期的关系各自绘制，保留原记录。
export function bundleRelations(links) {
  const buckets = new Map();
  for (const [index, link] of links.entries()) {
    const kind = relationKind(link);
    const synchronous = !Number.isFinite(link.sourceMoment) || !Number.isFinite(link.targetMoment)
      ? Number.isFinite(link.moment) : sameMoment(link.sourceMoment, link.targetMoment);
    const exact = !link.temporalStatus || link.temporalStatus === 'exact';
    const groupKind = exact && synchronous && isMerge(link) ? 'merge' : exact && synchronous && isSplit(link) ? 'split' : null;
    const key = groupKind
      ? `${kind}:${Number(link.moment).toPrecision(15)}:${groupKind === 'merge' ? link.target : link.source}`
      : `single:${index}`;
    if (!buckets.has(key)) buckets.set(key, { kind: groupKind || 'merge', x: link.x, links: [] });
    buckets.get(key).links.push(link);
  }
  return [...buckets.values()];
}
