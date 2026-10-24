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
