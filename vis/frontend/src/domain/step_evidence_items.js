/**
 * 分步变化揭示区间证据归集工具：提取两次时刻截面之间实际触发变动的底层时间点与关系记录。
 */
// 本步变化的原文依据：在 (fromMoment, toMoment] 内生效、且涉及本步变化机构的
// 时间点与关系，就是这一步画面变化的来由。只挑出记载，不判断因果；原文与出处
// 由调用方按记载键（T时间点编号 / R关系编号）从详情接口取回。

import { timepointMoment } from "./snapshot.js";

const RELATION_COLLECTIONS = [
  ["hierarchyEdges", "parent", "child", "上下级"],
  ["staffEdges", "org", "official", "编制"],
  ["evolutionEdges", "source", "target", "前后演变"],
];

/**
 * 判断事件时刻是否落在左开右闭变化步进区间 `(low, high]` 内。
 * @param {number|null} moment 事件浮点时刻
 * @param {number} low 起始时刻（不含）
 * @param {number} high 终止时刻（含）
 * @returns {boolean} 是否落在步进区间内
 */
function inInterval(moment, low, high) {
  return moment != null && moment > low && moment <= high;
}

/**
 * @param data 画布数据（entities、timepoints、各类关系边）
 * @param entityIds 本步变化涉及的实体
 * @param fromMoment 上一画面时刻；toMoment 本画面时刻（后退时两者对调后取区间）
 * @returns 按时刻排序的记载：{ key, kind, moment, time, entityIds, label, event }
 */
export function stepEvidenceItems(data, entityIds, fromMoment, toMoment) {
  if (!Number.isFinite(fromMoment) || !Number.isFinite(toMoment) || fromMoment === toMoment) return [];
  const low = Math.min(fromMoment, toMoment);
  const high = Math.max(fromMoment, toMoment);
  const involved = new Set(entityIds || []);
  const titles = new Map((data?.entities || []).map((entity) => [entity.id, entity.title]));
  const officials = new Set((data?.entities || []).filter((entity) => entity.type === "官职").map((entity) => entity.id));
  const timepointById = new Map();
  for (const [entityId, timepoints] of Object.entries(data?.timepoints || {})) {
    for (const timepoint of timepoints) timepointById.set(timepoint.id, { ...timepoint, entity_id: Number(entityId) });
  }
  const items = [];
  const relationEndpointIds = new Set();
  for (const [collection, fromKey, toKey, kindLabel] of RELATION_COLLECTIONS) {
    for (const edge of data?.[collection] || []) {
      if (!involved.has(edge[fromKey]) && !involved.has(edge[toKey])) continue;
      for (const state of edge.states || []) {
        const endpoints = [state.subject_timepoint_id, state.object_timepoint_id].map((id) => timepointById.get(id));
        const moments = endpoints.map(timepointMoment).filter((moment) => moment != null);
        const moment = moments.length ? Math.max(...moments) : null;
        if (!inInterval(moment, low, high)) continue;
        endpoints.forEach((point) => point && relationEndpointIds.add(point.id));
        const later = endpoints.find((point) => timepointMoment(point) === moment) || endpoints[1] || endpoints[0];
        items.push({
          key: `R${state.id ?? edge.id}`,
          kind: "relation",
          moment,
          time: later?.time || "",
          entityIds: [edge[fromKey], edge[toKey]],
          label: `${titles.get(edge[fromKey]) || edge[fromKey]} → ${titles.get(edge[toKey]) || edge[toKey]}（${kindLabel}）`,
          event: "",
          // 编制关系讲的是官员配置，与官职记载一同殿后。
          officialOnly: collection === "staffEdges" || (officials.has(edge[toKey]) && officials.has(edge[fromKey])),
        });
      }
    }
  }
  for (const entityId of involved) {
    for (const timepoint of data?.timepoints?.[String(entityId)] || []) {
      const moment = timepointMoment(timepoint);
      if (!inInterval(moment, low, high)) continue;
      items.push({
        key: `T${timepoint.id}`,
        kind: "timepoint",
        moment,
        time: timepoint.time || "",
        entityIds: [entityId],
        label: titles.get(entityId) || String(entityId),
        event: timepoint.event || "",
        isRelationEndpoint: relationEndpointIds.has(timepoint.id),
        officialOnly: officials.has(entityId),
      });
    }
  }
  // 机构记载在前、官职记载殿后；同刻先列机构自身的记载（设撤、改名），再列关系。
  return items.sort((a, b) => Number(a.officialOnly) - Number(b.officialOnly)
    || a.moment - b.moment
    || (a.kind === b.kind ? 0 : a.kind === "timepoint" ? -1 : 1)
    || a.key.localeCompare(b.key));
}

/** 本步变化涉及的实体：各类变化条目的主体、原上级与新上级。 */
export function stepChangeEntityIds(changes, observedId = null) {
  if (!changes) return [];
  return [...new Set([
    observedId,
    ...(changes.appeared || []), ...(changes.disappeared || []),
    ...(changes.childrenAdded || []), ...(changes.childrenRemoved || []),
    ...(changes.reparented || []).flatMap(({ id, from, to }) => [id, ...from, ...to]),
    ...(changes.disappearedFrom || []).flatMap(({ id, from }) => [id, ...from]),
    ...(changes.descendantChanges || []).flatMap(({ id, from, to }) => [id, ...from, ...to]),
    ...(changes.descendantStaffChanges || []).flatMap(({ org, official }) => [org, official]),
    ...(changes.staffAdded || []).map(({ official }) => official),
    ...(changes.staffRemoved || []).map(({ official }) => official),
    ...(changes.staffChanged || []).map(({ official }) => official),
    ...(changes.relationChanges || []).flatMap(({ source, target }) => [source, target]),
    ...(changes.renamed || []).flatMap(({ from, to }) => [from, to]),
  ].filter((id) => id != null))];
}

/**
 * 本步增减的编制中，关系本身记载早于本步的（如三司宋初即有的吏员，随三司改名总计司而不再列）：
 * 列出该编制关系的原始记载，并注明它是随所属机构变化而增减。
 * @param existingKeys 已由 stepEvidenceItems 列出的记载键，避免重复
 */
export function stepCarriedStaffItems(data, changes, focusId, fromMoment, toMoment, existingKeys = new Set()) {
  if (!changes) return [];
  const high = Math.max(fromMoment, toMoment);
  const titles = new Map((data?.entities || []).map((entity) => [entity.id, entity.title]));
  const timepointById = new Map();
  for (const timepoints of Object.values(data?.timepoints || {})) {
    for (const timepoint of timepoints) timepointById.set(timepoint.id, timepoint);
  }
  // 改名两端视为同一机构：总计司下“不再列”的编制，记载挂在三司名下。
  const aliases = (org) => {
    const ids = new Set([org]);
    for (const { from, to } of changes.renamed || []) {
      if (from === org) ids.add(to);
      if (to === org) ids.add(from);
    }
    return ids;
  };
  const verb = { added: "本步列入", removed: "本步不再列", changed: "本步员额变化" };
  const staffChanges = [
    ...(changes.staffAdded || []).map(({ official }) => ({ org: focusId, official, kind: "added" })),
    ...(changes.staffRemoved || []).map(({ official }) => ({ org: focusId, official, kind: "removed" })),
    ...(changes.staffChanged || []).map(({ official }) => ({ org: focusId, official, kind: "changed" })),
    ...(changes.descendantStaffChanges || []).map(({ org, official, kind }) => ({ org, official, kind })),
  ];
  const items = [];
  const seen = new Set();
  for (const { org, official, kind } of staffChanges) {
    if (org == null || official == null) continue;
    const orgIds = aliases(org);
    const edges = (data?.staffEdges || []).filter((edge) => edge.official === official && orgIds.has(edge.org));
    if (edges.some((edge) => (edge.states || []).some((state) => existingKeys.has(`R${state.id ?? edge.id}`)))) continue;
    const candidates = edges.flatMap((edge) => (edge.states || []).map((state) => {
      const moments = [state.subject_timepoint_id, state.object_timepoint_id]
        .map((id) => timepointMoment(timepointById.get(id))).filter((moment) => moment != null);
      return { edge, state, moment: moments.length ? Math.max(...moments) : -Infinity };
    }));
    if (!candidates.length) continue;
    // 取本步时刻前最近的一条记载；都晚于本步时取最早的。
    const before = candidates.filter((candidate) => candidate.moment <= high).sort((a, b) => b.moment - a.moment);
    const { edge, state } = before[0] || candidates.sort((a, b) => a.moment - b.moment)[0];
    const key = `R${state.id ?? edge.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const point = timepointById.get(state.object_timepoint_id) || timepointById.get(state.subject_timepoint_id);
    items.push({
      key,
      kind: "relation",
      moment: null,
      time: point?.time || "",
      entityIds: [edge.org, edge.official],
      label: `${titles.get(edge.org) || edge.org} → ${titles.get(edge.official) || edge.official}（编制）`,
      event: verb[kind] || "",
      carried: true,
    });
  }
  return items;
}
