// Preserve the source and target roles of each atomic operation, including
// duties whose numeric IDs occupy a different namespace from entity IDs.
import { resolveEvolutionRule } from "../evolution_rules.js";

// 同一时刻可以有若干互不相关的改置，只有同一事件内的多对多转化才有共同束腰。
export function reorganizationBundles(transitions) {
  const groups = new Map();
  for (const tr of transitions) {
    if (tr.shape !== "reorganize" || tr.eventId == null) continue;
    const key = JSON.stringify([tr.eventId, tr.moment]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(tr);
  }
  return [...groups.values()].filter(group =>
    new Set(group.map(t => t.source)).size > 1 && new Set(group.map(t => t.target)).size > 1);
}

const compareId = (a, b) => a === b ? 0 : typeof a === "number" && typeof b === "number"
  ? a - b : typeof a + ":" + a < typeof b + ":" + b ? -1 : 1;
const order = (a, b) => (a.moment ?? Infinity) - (b.moment ?? Infinity)
  || compareId(a.eventId, b.eventId) || compareId(a.id, b.id)
  || compareId(JSON.stringify([a.source, a.target, a.sourceIds, a.targetIds, a.op, a.subtypeCode]),
    JSON.stringify([b.source, b.target, b.sourceIds, b.targetIds, b.op, b.subtypeCode]));

// 载荷中的同一条操作可能同时挂在机构、关系和原子表。去重依据是操作 ID，不是纪年。
function operationRows(raw) {
  const rows = new Map();
  const add = (row, parent) => {
    const copy = { ...row, moment: Object.hasOwn(row,"moment") ? row.moment : parent?.moment, eventId: row.eventId ?? parent?.eventId,
      sourceIds: [...(row.sourceIds || [])].sort(compareId), targetIds: [...(row.targetIds || [])].sort(compareId) };
    const key = copy.id ?? JSON.stringify(copy);
    const prior = rows.get(key);
    if (!prior) rows.set(key, copy);
    else {
      if (prior.moment === undefined) prior.moment = copy.moment;
      prior.eventId ??= copy.eventId;
    }
  };
  for (const row of raw.atomicOperations || []) add(row);
  for (const record of [...(raw.allLinks || []), ...(raw.links || []),
    ...(raw.orgs || []).flatMap(o => o.events || [])].sort(order)) {
    for (const row of record.atomicOperations || []) add(row, record);
  }
  return [...rows.values()].sort(order);
}

export function collectRuleEvents(raw, range, {undated = false} = {}) {
  const rows = raw.compiledOperations ?? operationRows(raw);
  const groups = new Map();
  for (const [index, row] of rows.entries()) {
    const rule = resolveEvolutionRule(row);
    if (!rule || (undated ? Number.isFinite(row.moment)
      : !Number.isFinite(row.moment) || row.moment < range[0] || row.moment > range[1])) continue;
    // 不把同次改制的多组官职调动、不同职事等错误地做笛卡尔积。
    const paired = [12, 13, 15, 17, 21].includes(rule.code);
    const operands = paired ? row.targetIds : [row.sourceIds, row.targetIds];
    const key = JSON.stringify([row.eventId ?? ("atomic:" + (row.id ?? index)), row.moment, rule.code, rule.variant, operands]);
    if (!groups.has(key)) groups.set(key, { key, rule, code: rule.code, rows: [], moment: row.moment, eventId: row.eventId });
    groups.get(key).rows.push(row);
  }
  return [...groups.values()];
}

// 在定序和求高之前统一编译，保留原始证据对象；相同时间的不同事件绝不互相补端点。
export function compileEvolutionInput(raw) {
  const compiledOperations = operationRows(raw);
  const materialized = raw.relationEvidence != null || raw.allOrgs != null || raw.allLinks != null;
  const links = [...(raw.allLinks ?? raw.links ?? [])].sort(order);
  const linkIndex = new Map();
  const pair = (source, target, moment, code) => JSON.stringify([source, target, moment, code]);
  for (const l of links) {
    const code = resolveEvolutionRule(l)?.code;
    const k = pair(l.source, l.target, l.moment, code);
    if (!linkIndex.has(k)) linkIndex.set(k, []);
    linkIndex.get(k).push(l);
  }
  const edits = new Map();
  const events = collectRuleEvents({compiledOperations}, [-Infinity, Infinity]);
  for (const ev of events) {
    const {code, eventId, moment, rows, rule} = ev;
    const emit = (source, target, row, dutyId) => {
      if (source === target || materialized) return;
      const matches = linkIndex.get(pair(source, target, moment, code)) || [];
      if (matches.some(l => (l.eventId === eventId || (row.relationId != null && l.id === row.relationId))
          && (dutyId == null || l.dutyId === dutyId))) return;
      links.push({ id: "atomic:" + ev.key, eventId, moment, source, target, subtypeCode: code,
        subtypeLabel: row.subtypeLabel, payload: row.payload, subVariant: row.subVariant,
        dutyId, dutyName: raw.dutyNames?.[dutyId] ?? row.payload?.duty, atomicOperations: rows });
    };
    if ([3,4,5,7,8,22].includes(code)) {
      for (const row of rows) for (const s of row.sourceIds) for (const t of row.targetIds) emit(s,t,row);
    } else if (code === 15 && rule.variant === "transfer" && eventId != null) {
      const from = rows.filter(r => r.op === "Revoke"), to = rows.filter(r => r.op === "Assign");
      if (from.length === 1 || to.length === 1) {
        for (const a of from) for (const b of to) for (const d of a.targetIds) emit(a.sourceIds[0],b.sourceIds[0],a,d);
      }
    } else if ([1,2,10,11,12].includes(code) || rule.kind === "dual_parent") {
      for (const row of rows) for (const id of code === 2 ? row.sourceIds : row.targetIds) {
        if (!edits.has(id)) edits.set(id, []);
        edits.get(id).push(row);
      }
    }
  }
  const byId = (a,b) => compareId(a.id,b.id);
  const sortedSpans = (spans=[]) => [...spans].sort((a,b) => a.start - b.start || a.end - b.end);
  const normalize = org => {
    let spans = sortedSpans(org.intervals).map(s => ({...s, parents: [...(s.parents || [])].sort(compareId)}));
    for (const row of edits.get(org.id) || []) {
      const t = row.moment;
      if (materialized) continue;
      // intervals 已按关系证据物化。不能再把投影操作当作指令重复执行：
      // 复合事项列出的参与者未必是父节点，反向回写会让既有父子形成环。
      if (row.op === "Add" || row.op === "Remove") {
        for (const s of spans) {
          if (row.op === "Add" && s.start === t) s.startAttested = true;
          if (row.op === "Remove" && s.end === t) s.exit = {...s.exit, semanticKind:"abolish"};
        }
        continue;
      }
      // 纯原子输入没有现成的分段隶属。只从显式操作展开，不跨越已有边界或空窗。
      if (row.op !== "Attach" && row.op !== "Detach") continue;
      const i = spans.findIndex(s => !s.displayOnly && s.start <= t && t < s.end);
      if (i < 0) continue;
      const s = spans[i], parents = new Set(s.parents);
      for (const p of row.sourceIds) {
        if (row.op === "Attach") parents.add(p);
        else parents.delete(p);
      }
      if (parents.size === s.parents.length) continue;
      const after = {...s, parents:[...parents].sort(compareId)};
      if (s.start === t) spans[i] = after;
      else spans.splice(i, 1, {...s, end:t, exit:null}, {...after, start:t, startAttested:false, restored:false});
    }
    return {...org, intervals:spans, events:[...(org.events || [])].sort(order)};
  };
  const orgs = list => list?.map(normalize).sort(byId);
  return {...raw, materialized, orgs:orgs(raw.orgs), allOrgs:orgs(raw.allOrgs), externalParents:orgs(raw.externalParents),
    allLinks:links.sort(order), compiledOperations, atomicOperations:compiledOperations,
    staff:(raw.staff || []).map(s => ({...s,intervals:sortedSpans(s.intervals)})).sort(byId)};
}

export function dutyRole(row, side) {
  return row.payload?.domain === "duty" ||
    ((row.edgeKind === "E_D" || [14, 15, 16, 17].includes(Number(row.subtypeCode))) && side === "target");
}

export function hostIdsForEvent(event, raw) {
  const ids = new Set();
  const staff = raw.staff || [];
  for (const row of event.rows) {
    const participants = [row.entityId];
    if (!dutyRole(row, "source")) participants.push(...(row.sourceIds || []));
    if (!dutyRole(row, "target")) participants.push(...(row.targetIds || []));
    for (const id of participants) {
      if (id == null) continue;
      ids.add(id);
      for (const item of staff) if (item.official === id && item.intervals?.some(s => s.start <= row.moment && s.end >= row.moment)) ids.add(item.org);
    }
  }
  return ids;
}
