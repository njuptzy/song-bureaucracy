// 将原子记录关联到实际描画的节点。透明热区只负责交互，不作为图形证据。
import { formatRelationKey } from "../../../../shared/v3_enums.js";
import { ribbonEdges } from "./flow_geometry.js";
import { dutyRole } from "./rule_events.js";

const near = (a,b) => Math.abs(a-b) <= 1e-6;
const paints = node => node?.children?.some(paints) ||
  (node?.tag === "text" && Boolean(node.text)) ||
  [node?.attrs?.stroke,node?.attrs?.fill].some(c => c && c !== "none" && c !== "transparent");

export function traceOperations(tm, geo, scene, {channel, plotLeft, plotRight, textWidth, materialized, showFooterNotes = true}) {
  const {bands, labels, ribbons, callouts} = scene.layers;
  const marks = new Map(callouts.filter(n => n.attrs["data-rule-key"]).map(n => [n.attrs["data-rule-key"], n]));
  const anchors = new Map(geo.ruleMarks.map(m => [m.key, m.anchors]));
  const ofClass = name => labels.filter(n => n.attrs.class?.split(" ").includes(name));
  const veins = ofClass("tv-vein"), staff = ofClass("tv-staff"), renames = ofClass("tv-rename-chevron");
  const lineage = new Map([...tm.lineages.values()].flatMap(l => l.members.map(id => [id,l.id])));
  const bandFor = (id,t) => bands.find(b => b.meta?.pieces?.some(p => p.entityId === id && p.t0 <= t+1e-6 && p.t1 >= t-1e-6));
  const evidence = new Map();
  const attach = (node, event) => {
    if (!paints(node)) return false;
    if (!evidence.has(node)) evidence.set(node, new Set());
    evidence.get(node).add(event.key);
    return true;
  };
  const matchesEvent = (ev, record) => {
    const {key,code,moment:t,rows} = ev;
    // 仅设置无需来源、罢废无需目标。空端点不能借 every([]) 或单侧微标报为已画。
    if (!rows.length || rows.some(r => (code !== 1 && !r.sourceIds.length)
        || (code !== 2 && !r.targetIds.length))) return false;
    const complete = rows.every(row => ["source","target"].every(side =>
      row[side+"Ids"].every(id => anchors.get(key)?.some(a => a.id === id && a.role === side && a.row === row))));
    // 职事增减的单条脉线只投影一名持有者和一项职事。
    if (code === 14 && rows.some(r => r.sourceIds.length !== 1 || r.targetIds.length !== 1)) return false;
    if (complete && record(marks.get(key))) return true;
    if (code === 14) return geo.veins.some((v,i) => v.ruleKeys?.includes(key) && record(veins[i]));
    if (code === 18 || code === 19) return rows.every(r => r.sourceIds.every(org => r.targetIds.every(official =>
      geo.capsules.some((c,i) => c.item.org === org && c.item.official === official
        && c.ruleKeys?.includes(key) && record(staff[i])))));
    if (code === 22) return rows.every(r => r.sourceIds.every(source => r.targetIds.every(target =>
      geo.renameSeams.some((s,i) => near(s.t,t) && s.lineageId === lineage.get(source)
        && s.entityIdAfter === target && record(renames[i])))));
    if (code === 1 || code === 2) return rows.every(r => (code === 1 ? r.targetIds : r.sourceIds).every(id => {
      const b = bandFor(id,t);
      const boundary = code === 1 ? b?.meta.pieces[0]?.t0 : b?.meta.pieces.at(-1)?.t1;
      return near(boundary,t) && b.attrs[code === 1 ? "data-start" : "data-end"] && record(b);
    }));
    if ([10,11,12].includes(code)) return rows.every(r => r.targetIds.every(id => {
      const lin = tm.lineages.get(lineage.get(id));
      const side = r.op === "Detach" ? "end" : "start";
      const seg = lin?.segments.find(s => near(s[side],t) && s.entityId === id);
      return seg && r.sourceIds.every(p => seg.container === lineage.get(p)
        && record(bandFor(p,t)) && record(bandFor(id,t)));
    }));
    const kind = ({3:"reorganize",4:"split_out",5:"split_whole",7:"merge_into",8:"merge_synth",
      15:ev.rule.variant === "shared" ? "duty_shared" : "duty"})[code];
    if (!kind) return false;
    const matches = geo.ribbons.map((rb,i) => ({rb,i})).filter(({rb}) => near(rb.tr.moment,t)
      && rb.tr.shape === kind && (ev.eventId == null || rb.tr.eventId === ev.eventId));
    if (code === 15) return rows.every(r => r.sourceIds.every(holder => r.targetIds.every(duty =>
      matches.some(({rb,i}) => duty === rb.tr.dutyId &&
        (kind === "duty_shared" ? [rb.tr.sourceEntity,rb.tr.targetEntity].includes(holder)
          : holder === (r.op === "Revoke" ? rb.tr.sourceEntity : rb.tr.targetEntity)) && record(ribbons[i])))));
    return rows.every(r => r.sourceIds.some(a => r.targetIds.some(b => a !== b))
      && r.sourceIds.every(a => r.targetIds.every(b => a === b ||
      matches.some(({rb,i}) => ribbonEdges(rb).some(tr =>
        tr.sourceEntity === a && tr.targetEntity === b) && record(ribbons[i])))));
  };
  const represented = ev => {
    // 所有端点完整匹配后再挂证据，避免前一端成功、后一端失败时留下半条事件。
    const pending = new Set();
    const matched = matchesEvent(ev, node => {
      if (!paints(node)) return false;
      pending.add(node);
      return true;
    });
    if (!matched || !pending.size) return false;
    for (const node of pending) attach(node, ev);
    return true;
  };
  let bottom = geo.bottom;
  const details = tm.monthDetails.filter(d => !["duty","staff"].includes(d.channel) || channel === "both" || channel === d.channel);
  const nameOf = (id,host) => tm.staff.find(s => s.official === id && (host == null || s.org === host))?.title ||
    tm.monthDetails.find(d => d.record.official === id && (host == null || d.entityId === host))?.record.title || tm.titleOf(id);
  const describe = ev => {
    const parts = ev.rows.map(r => {
      const side = k => r[k+"Ids"].map(id => dutyRole(r,k) ? tm.dutyNames[id] || r.payload?.duty || id
        : nameOf(id, k === "target" && [18,19,21].includes(ev.code) ? r.sourceIds[0] : null)).join("、");
      const verb = {Assign:"赋予",Revoke:"撤回",Detach:"解除统属",Attach:"统属"}[r.op];
      return [side("source"),verb,side("target")].filter(Boolean).join(" · ");
    });
    const when = Number.isFinite(ev.moment) ? tm.labelOf(ev.moment) : ev.rows.find(r => r.time)?.time || "纪年未载";
    return [when, ev.rule.label, ...new Set(parts)].join("　");
  };
  const note = (text, attrs, meta) => {
    const lines = [""];
    for (const c of text) {
      if (textWidth(lines.at(-1)+c,11) > plotRight-plotLeft) lines.push("");
      lines[lines.length-1] += c;
    }
    const node = {tag:"g",attrs:{class:"tv-event-note",...attrs},meta:{tip:text,...meta},
      children:lines.map(line => ({tag:"text",attrs:{x:plotLeft,y:bottom+=16,fill:"#644233","font-size":11},text:line}))};
    callouts.push(node);
    return node;
  };
  const annotate = ev => (showFooterNotes ? attach(note(describe(ev),{"data-event-id":ev.eventId}),ev) : true);
  // 月内明细沿用机构详情入口；只保留该记录直接给出的证据，不沿月份或同名匹配。
  const noted = new Set();
  for (const d of details) {
    const {entityId, record:r} = d;
    if (!showFooterNotes) {
      if (r.rule) noted.add(r.key);
      continue;
    }
    const keys = [...new Set((r.rows || [r]).flatMap(row => [
      row.evidenceKey, ...(row.evidenceIds || []), ...(row.startEvidenceIds || []), ...(row.endEvidenceIds || []),
      ...(row.evidenceRelationIds || []).map((id) => formatRelationKey(id)),
      row.timepointId != null && "T" + row.timepointId, row.relationId != null && formatRelationKey(row.relationId),
    ]).filter(Boolean))];
    const text = (d.unordered ? "月内记录（先后未详）　" : "月内记录　") + (r.rule ? describe(r) : tm.labelOf(d.moment) + "　" + d.text);
    const quotes = (r.citations || r.quotes || []).map(q => q.quotation);
    const tip = [text, r.time, r.startLabel, r.endLabel, ...keys, ...quotes].filter(Boolean).join(" · ");
    const node = note(text, {class:"tv-event-note tv-month-detail", "data-entity-id":entityId,
      "data-event-id":r.eventId, "data-evidence-keys":JSON.stringify(keys)},
      {entityId, external:tm.lineages.get(lineage.get(entityId))?.isPureExternal, title:entityId == null ? "" : nameOf(entityId), tip, detail:d});
    if (r.rule && attach(node,r)) noted.add(r.key);
  }
  const coverage = [...tm.ruleEvents,...(tm.undatedRules || [])].map(ev => {
    const {key,eventId,code,moment,rule,rows} = ev;
    const filtered = channel !== "both" && ["duty","staff"].includes(rule.channel) && channel !== rule.channel;
    // 真实载荷已有原文注记与检核单。未能匹配的投影不能再作为独立史实追加在画布上。
    const status = filtered ? "filtered" : !Number.isFinite(moment) ? (materialized || annotate(ev) ? "undated" : "missing")
      : represented(ev) ? "visible" : noted.has(key) ? "annotated"
      : materialized ? "unmatched" : annotate(ev) ? "annotated" : "missing";
    return {key,eventId,code,moment,variant:rule.variant,operationIds:rows.map(r => r.id),status};
  });
  for (const [node,keys] of evidence) node.attrs["data-operation-keys"] = JSON.stringify([...keys]);
  return {coverage,bottom};
}
