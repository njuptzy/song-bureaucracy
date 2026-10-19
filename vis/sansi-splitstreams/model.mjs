/**
 * Snapshot adapter for the reviewed Sansi export, not the older SQLite state.
 * Intervals are half-open. Geometry and weights belong to the renderer.
 */
export const ROOT_ID = 406;
const CANONICAL_IDS = new Map([[410, ROOT_ID]]);
const CORE_IDS = new Set([406, 407, 408, 409, 410, 427, 428]);
const canonical = id => CANONICAL_IDS.get(Number(id)) ?? Number(id);
const clone = value => structuredClone(value);

export function buildModel(data, { scope = 'core', maxDepth = 9 } = {}) {
  if (!Array.isArray(data?.orgs)) throw new TypeError('需要包含 orgs 的三司整理快照');
  if (!['core', 'all'].includes(scope)) throw new TypeError('scope 必须为 core 或 all');
  const orgs = clone(data.orgs);
  const sourceById = new Map(orgs.map(org => [org.id, org]));
  const warnings = [];
  const warn = message => { if (!warnings.includes(message)) warnings.push(message); };
  const selected = new Set(orgs.filter(org => scope === 'all' || CORE_IDS.has(org.id) || /[勾钩]院/.test(org.title)).map(org => org.id));
  // Scope includes every known ancestor, but only the contemporaneous edge is
  // applied to each snapshot. Historical ancestry never implies current edges.
  for (const id of selected) {
    for (const interval of sourceById.get(id)?.intervals ?? []) {
      for (const parent of interval.parents ?? []) if (sourceById.has(parent)) selected.add(parent);
    }
  }
  const grouped = new Map();
  for (const org of orgs.filter(org => selected.has(org.id))) {
    const id = canonical(org.id);
    if (!grouped.has(id)) grouped.set(id, { id, title: org.title, sourceIds: [], intervals: [], events: [] });
    const node = grouped.get(id);
    node.sourceIds.push(org.id);
    node.intervals.push(...(org.intervals ?? []).map(interval => ({ ...interval, sourceId: org.id, title: org.title })));
    node.events.push(...(org.events ?? []).map(event => ({ ...event, entityId: id, sourceId: org.id, entityTitle: org.title })));
  }
  const nodes = [...grouped.values()];
  const root = grouped.get(ROOT_ID);
  if (!root?.intervals.length) throw new Error('快照缺少三司机构存续区间');
  root.title = '三司';
  root.identityNote = '三司与总计司按已校订改名关系表示同一机构，保留源实体 406 / 410';
  const start = Math.max(960, Math.min(...root.intervals.map(interval => interval.start)));
  const end = Math.max(...root.intervals.map(interval => interval.end));
  const beforeEnd = end - 0.000001;
  const afterEnd = end + 0.000001;
  const moments = new Set([start, beforeEnd, end, afterEnd]);
  const labels = new Map([[start, '宋初']]);
  const eventsByMoment = new Map();
  for (const node of nodes) {
    for (const interval of node.intervals) {
      for (const [moment, label] of [[interval.start, interval.startLabel], [interval.end, interval.endLabel]]) {
        if (moment >= start && moment <= end) {
          moments.add(moment);
          if (!labels.has(moment) && label) labels.set(moment, label);
        }
      }
    }
    for (const event of node.events) {
      if (!Number.isFinite(event.moment) || event.moment < start || event.moment > end) continue;
      if (!eventsByMoment.has(event.moment)) eventsByMoment.set(event.moment, []);
      const entry = event;
      if (event.id === 792 && event.sourceId === ROOT_ID) {
        entry.displayEvent = '罢三部使，复置三司使一员';
        entry.displayType = 'staffing_change';
        entry.interpretationNote = '据《三司分合建模依据》2026-09-28：此为长官体制变化。源 event/type/effect 原样保留，不驱动机构存废。';
        warn('1003 年 TP792 源字段仍为 merge / activate；图中依据校订记录表示长官变化，不作为三司机构重建。');
      }
      eventsByMoment.get(event.moment).push(entry);
    }
  }
  labels.set(beforeEnd, `${labels.get(end) || '元丰五年五月'} · 罢前`);
  labels.set(afterEnd, `${labels.get(end) || '元丰五年五月'} · 罢后`);

  const links = clone(data.links ?? []).map(link => ({
    ...link,
    sourceOriginal: link.source,
    targetOriginal: link.target,
    source: canonical(link.source),
    target: canonical(link.target),
    inScope: selected.has(link.source) && selected.has(link.target),
    continuity: link.kind === 'rename' && canonical(link.source) === canonical(link.target),
  }));
  // Include relation moments only when they concern the displayed scope.
  for (const link of links) if (link.inScope && link.moment >= start && link.moment <= end) {
    moments.add(link.moment);
    if (!labels.has(link.moment)) labels.set(link.moment, link.time);
  }

  const snapshot = moment => {
    const active = new Map();
    for (const node of nodes) {
      const intervals = node.intervals.filter(interval => interval.start <= moment && moment < interval.end);
      if (!intervals.length) continue;
      const interval = intervals.sort((a, b) => b.start - a.start)[0];
      if (intervals.length > 1) warn(`${node.title}在同一截面有重叠区间，展示最新起点并保留源区间。`);
      const parentIds = [...new Set((interval.parents ?? []).map(canonical))].filter(id => id !== node.id);
      active.set(node.id, {
        id: node.id, title: interval.title, sourceId: interval.sourceId,
        parentId: null, parentIds, secondaryParents: [], depth: 0,
        parentStatus: node.id === ROOT_ID ? 'root' : parentIds.length ? 'external' : 'unknown',
        interval: clone(interval),
      });
    }
    for (const node of active.values()) {
      const available = node.parentIds.filter(id => active.has(id));
      if (available.length) { node.parentId = available[0]; node.parentStatus = 'known'; }
      node.secondaryParents = node.parentIds.filter(id => id !== node.parentId);
      if (node.secondaryParents.length) warn('存在多重或图外上级：嵌套仅使用一个当时有效上级，其余关系保留在详情中。');
      if (node.parentStatus === 'external') warn('部分机构的当时上级不在可见截面；以独立区域显示，不能假挂到三司下。');
    }
    const depth = (node, path = new Set()) => {
      if (node.parentId === null) return 0;
      if (path.has(node.id)) {
        warn('发现循环隶属：断开循环的展示连接，源关系仍保留。');
        node.parentId = null; node.parentStatus = 'cycle'; return 0;
      }
      return 1 + depth(active.get(node.parentId), new Set([...path, node.id]));
    };
    for (const node of active.values()) node.depth = depth(node);
    return [...active.values()].filter(node => node.depth <= maxDepth).sort((a, b) => a.depth - b.depth || a.id - b.id);
  };
  let previousSignature = '';
  const columns = [];
  for (const moment of [...moments].sort((a, b) => a - b)) {
    // End boundary and immediately-after have the same half-open snapshot.
    // Keep a named after-state only, with the boundary's actual evidence.
    if (moment === end) continue;
    const current = snapshot(moment);
    const evidenceMoment = moment === afterEnd ? end : moment;
    const events = eventsByMoment.get(evidenceMoment) ?? [];
    const relationEvents = links.filter(link => link.inScope && link.moment === evidenceMoment);
    const signature = JSON.stringify(current.map(node => [node.id, node.title, node.parentIds]));
    const required = [start, beforeEnd, end, afterEnd].includes(moment) || relationEvents.length;
    if (signature === previousSignature && !required) continue;
    columns.push({ moment, year: Math.floor(moment), label: labels.get(moment) || `${Math.floor(moment)} 年`,
      nodes: current, events, relations: relationEvents, isBeforeEnd: moment === beforeEnd, isAfterEnd: moment === afterEnd });
    previousSignature = signature;
  }
  return {
    nodes, columns, links, rootId: ROOT_ID, warnings,
    scope, start, end,
    axisNote: '按结构变化截面等距排列，非线性年份轴；切口不是存续中断。',
    sourceCounts: { orgs: orgs.length, staff: (data.staff ?? []).length, links: links.length },
  };
}
