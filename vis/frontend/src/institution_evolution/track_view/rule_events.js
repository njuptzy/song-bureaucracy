// Preserve the source and target roles of each atomic operation, including
// duties whose numeric IDs occupy a different namespace from entity IDs.
import { resolveEvolutionRule } from "../evolution_rules.js";

export function collectRuleEvents(raw, range) {
  const rows = [...(raw.atomicOperations || [])];
  const seen = new Set(rows.map(row => row.id).filter(id => id != null));
  for (const link of raw.allLinks || raw.links || []) {
    for (const row of link.atomicOperations || []) {
      if (row.id != null && seen.has(row.id)) continue;
      rows.push({ ...row, moment: row.moment ?? link.moment });
      seen.add(row.id);
    }
  }
  const groups = new Map();
  for (const [index, row] of rows.entries()) {
    const rule = resolveEvolutionRule(row);
    if (!rule || !Number.isFinite(row.moment) || row.moment < range[0] || row.moment > range[1]) continue;
    const key = JSON.stringify([row.eventId ?? ('atomic:' + (row.id ?? index)), rule.code, rule.variant, [20,22].includes(rule.code) ? row.targetIds : null]);
    if (!groups.has(key)) groups.set(key, { key, rule, code: rule.code, rows: [], moment: row.moment, eventId: row.eventId });
    groups.get(key).rows.push(row);
  }
  return [...groups.values()];
}

export function dutyRole(row, side) {
  return row.payload?.domain === "duty" || [9, 14].includes(Number(row.subtypeCode)) ||
    ((row.edgeKind === "E_D" || [19, 20, 21, 22].includes(Number(row.subtypeCode))) && side === "target");
}

export function hostIdsForEvent(event, raw) {
  const ids = new Set();
  const staff = raw.staff || [];
  for (const row of event.rows) {
    const participants = [row.entityId];
    if (!dutyRole(row,"source")) participants.push(...(row.sourceIds || []));
    if (!dutyRole(row,"target")) participants.push(...(row.targetIds || []));
    for (const id of participants) {
      if (id == null) continue;
      ids.add(id);
      for (const item of staff) if (item.official === id && item.intervals?.some(s => s.start <= row.moment && s.end >= row.moment)) ids.add(item.org);
    }
  }
  return ids;
}
