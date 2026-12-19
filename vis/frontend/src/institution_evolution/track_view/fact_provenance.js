/**
 * 纯 V3 沿革图全图元溯源载荷构造器（严格精确 ID 直通，零模糊匹配、零年份容差、零反向回退）。
 *
 * 所有 7 类图元统一经 `makeFact()` 返回完全相同的键集合，供中栏锁定高亮、左栏详情卡片与右栏辞典扫描页同步。
 */
import { AXIS_LABELS, CitationScope, formatRelationKey, isDutyTransferId } from "../../../../shared/v3_enums.js";
import { isDutyCode } from "../evolution_rules.js";

/**
 * @typedef {Object} FactCitation
 * @property {number|string|null} id
 * @property {number|null} dictEntryId
 * @property {string} citation
 * @property {string} quotation
 * @property {string} entryTitle
 * @property {number|null} page
 * @property {"own"|"event"|""} scope
 */

/**
 * @typedef {Object} FactInspectPayload
 * @property {string} factKey
 * @property {"rule_mark"|"staff"|"duty"|"rename"|"ribbon"|"hierarchy_ramp"|"undated_staff"} factKind
 * @property {string} title
 * @property {string} subtitle
 * @property {string} subtypeCode
 * @property {string} subtypeLabel
 * @property {number|null} primaryEntityId
 * @property {number|null} focusEntityId
 * @property {Array<{id:number,title:string,role:string}>} entities
 * @property {number|null} year
 * @property {string} rawTime
 * @property {string} eraTime
 * @property {string} timeType
 * @property {number|null} yearStart
 * @property {number|null} yearEnd
 * @property {Array<number|string>} relationIds
 * @property {number[]} stateIds
 * @property {number[]} dutyAssignmentIds
 * @property {number[]} atomicOpIds
 * @property {number[]} eventIds
 * @property {FactCitation[]} citations
 * @property {string} quotaText
 * @property {string[]} metaTags
 * @property {string[]} officeDutyNames
 * @property {string[]} recordIds
 * @property {string} summary
 */

function toPosInt(raw) {
  if (raw == null || raw === "" || typeof raw === "boolean") return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function uniqIds(list = []) {
  const out = [];
  const seen = new Set();
  for (const raw of list || []) {
    const n = toPosInt(raw);
    if (n == null || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out;
}

/** 关系 ID 支持正整数及稳定 `DT:` 职事移交字符串键。 */
function uniqRelationIds(list = []) {
  const out = [];
  const seen = new Set();
  for (const raw of list || []) {
    if (raw == null || raw === "" || typeof raw === "boolean") continue;
    if (isDutyTransferId(raw)) {
      if (!seen.has(raw)) {
        seen.add(raw);
        out.push(raw);
      }
      continue;
    }
    const n = toPosInt(raw);
    if (n == null || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out;
}

function normalizeCitation(item) {
  if (!item) return null;
  const quotation = String(item.quotation || item.quote || "").trim();
  const citation = String(item.citation || item.source || "").trim();
  const dictEntryId = toPosInt(item.dictEntryId ?? item.dict_entry_id);
  const entryTitle = String(item.entryTitle ?? item.entry_title ?? "").trim();
  const rawPage = item.page;
  const page = toPosInt(rawPage);
  const rawScope = String(item.scope || "").trim();
  const scope = rawScope === CitationScope.OWN || rawScope === CitationScope.EVENT ? rawScope : "";
  if (!quotation && !citation && dictEntryId == null) return null;
  return { id: item.id ?? null, dictEntryId, citation, quotation, entryTitle, page, scope };
}

function dedupCitations(list = []) {
  const out = [];
  const seen = new Set();
  for (const raw of list || []) {
    const item = normalizeCitation(raw);
    if (!item) continue;
    const key = `${item.dictEntryId ?? ""}|${item.citation}|${item.quotation}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

const indexCache = new WeakMap();

function getEvidenceIndex(tm) {
  if (!tm || typeof tm !== "object") {
    return { opsById: new Map(), opsByEventId: new Map(), opsByRuleKey: new Map(), relEv: {}, citMap: {} };
  }
  const cached = indexCache.get(tm);
  if (cached) return cached;
  const ev = tm.evidence || {};
  const opsById = new Map();
  const opsByEventId = new Map();
  for (const op of ev.atomicOperations || []) {
    const oid = toPosInt(op?.id);
    if (oid != null) opsById.set(oid, op);
    const eid = toPosInt(op?.eventId);
    if (eid != null) {
      if (!opsByEventId.has(eid)) opsByEventId.set(eid, []);
      opsByEventId.get(eid).push(op);
    }
  }
  const opsByRuleKey = new Map();
  for (const rev of tm.ruleEvents || []) {
    if (rev?.key) opsByRuleKey.set(rev.key, rev.rows || []);
  }
  const idx = {
    opsById,
    opsByEventId,
    opsByRuleKey,
    relEv: ev.relationEvidence || {},
    citMap: ev.citations || {},
  };
  indexCache.set(tm, idx);
  return idx;
}

function lookupRelationEvidence(idx, id) {
  if (isDutyTransferId(id)) return idx.relEv[id] || null;
  const key = formatRelationKey(id);
  return (key && idx.relEv[key]) || idx.relEv[String(id)] || null;
}

function citationsForRelationIds(idx, relIds = []) {
  const list = [];
  for (const rid of uniqRelationIds(relIds)) {
    const re = lookupRelationEvidence(idx, rid);
    if (re?.citations?.length) list.push(...re.citations);
    if (isDutyTransferId(rid)) {
      if (idx.citMap[rid]?.length) list.push(...idx.citMap[rid]);
    } else {
      const key = formatRelationKey(rid);
      if (key && idx.citMap[key]?.length) list.push(...idx.citMap[key]);
      if (idx.citMap[String(rid)]?.length) list.push(...idx.citMap[String(rid)]);
    }
  }
  return dedupCitations(list);
}

function citationsForDutyAssignmentIds(idx, daIds = []) {
  const list = [];
  for (const daid of uniqIds(daIds)) {
    if (idx.citMap[`DA${daid}`]?.length) list.push(...idx.citMap[`DA${daid}`]);
  }
  return dedupCitations(list);
}

function citationsForStateIds(idx, stateIds = []) {
  const list = [];
  for (const sid of uniqIds(stateIds)) {
    if (idx.citMap[`T${sid}`]?.length) list.push(...idx.citMap[`T${sid}`]);
  }
  return dedupCitations(list);
}

function entityChip(tm, id, role = "") {
  const n = toPosInt(id);
  if (n == null) return null;
  return { id: n, title: tm?.titleOf?.(n) || tm?.evidence?.entityTitles?.[String(n)] || `#${n}`, role };
}

function dedupEntities(chips = []) {
  const out = [];
  const seen = new Set();
  for (const ch of chips) {
    if (!ch || seen.has(ch.id)) continue;
    seen.add(ch.id);
    out.push(ch);
  }
  return out;
}

function formatYearSpan(start, end, fallback = "") {
  const fmt = (v) => (Number.isFinite(v) ? String(Math.floor(v)) : "");
  const a = fmt(start);
  const b = fmt(end);
  if (a && b && a !== b) return `${a}–${b}`;
  return a || b || fallback;
}

function buildRecordIds({ dutyAssignmentIds = [], relationIds = [], atomicOpIds = [], stateIds = [] }) {
  return [
    ...uniqIds(dutyAssignmentIds).map((id) => `DA${id}`),
    ...uniqRelationIds(relationIds).map((id) => formatRelationKey(id)),
    ...uniqIds(atomicOpIds).map((id) => `AO${id}`),
    ...uniqIds(stateIds).map((id) => `T${id}`),
  ];
}

/** 统一构造器：确保 7 类图元载荷拥有 100% 相同的键集合。 */
function makeFact(spec) {
  const relationIds = uniqRelationIds(spec.relationIds);
  const stateIds = uniqIds(spec.stateIds);
  const dutyAssignmentIds = uniqIds(spec.dutyAssignmentIds);
  const atomicOpIds = uniqIds(spec.atomicOpIds);
  const eventIds = uniqIds(spec.eventIds);
  return {
    factKey: String(spec.factKey || ""),
    factKind: String(spec.factKind || ""),
    title: String(spec.title || ""),
    subtitle: String(spec.subtitle || ""),
    subtypeCode: String(spec.subtypeCode ?? ""),
    subtypeLabel: String(spec.subtypeLabel || ""),
    primaryEntityId: toPosInt(spec.primaryEntityId),
    focusEntityId: toPosInt(spec.focusEntityId),
    entities: dedupEntities(spec.entities || []),
    year: Number.isFinite(spec.year) ? Math.floor(spec.year) : null,
    rawTime: String(spec.rawTime || ""),
    eraTime: String(spec.eraTime || ""),
    timeType: String(spec.timeType || ""),
    yearStart: Number.isFinite(spec.yearStart) ? Math.floor(spec.yearStart) : null,
    yearEnd: Number.isFinite(spec.yearEnd) ? Math.floor(spec.yearEnd) : null,
    relationIds,
    stateIds,
    dutyAssignmentIds,
    atomicOpIds,
    eventIds,
    citations: dedupCitations(spec.citations || []),
    quotaText: String(spec.quotaText || ""),
    metaTags: [...new Set((spec.metaTags || []).map((t) => String(t || "").trim()).filter(Boolean))],
    officeDutyNames: [...new Set((spec.officeDutyNames || []).map((t) => String(t || "").trim()).filter(Boolean))],
    recordIds: buildRecordIds({ dutyAssignmentIds, relationIds, atomicOpIds, stateIds }),
    summary: String(spec.summary || ""),
  };
}

/** 构造规则微标（#16 官职职事、#24 员额、#25 品级、#13b/#20 兼管、#15 职事移交、#6/#9/#21/#23）溯源载荷。 */
export function buildRuleMarkFact(tm, mark) {
  if (!mark) return null;
  const idx = getEvidenceIndex(tm);
  const rows = Array.isArray(mark.rows) ? mark.rows : [];
  const relIds = uniqRelationIds(rows.map((r) => r.relationId));
  const stateIds = uniqIds(rows.map((r) => r.stateId ?? r.timepointId));
  const daIds = uniqIds(rows.map((r) => r.dutyAssignmentId));
  const atomicOpIds = uniqIds(rows.map((r) => r.id));
  const eventIds = uniqIds([mark.eventId, ...rows.map((r) => r.eventId)]);

  const citations = [
    ...rows.flatMap((r) => r.citations || []),
    ...citationsForDutyAssignmentIds(idx, daIds),
    ...citationsForRelationIds(idx, relIds),
    ...citationsForStateIds(idx, stateIds),
  ];

  const markIsDuty = isDutyCode(mark.code);
  const entityIds = uniqIds([
    ...rows.flatMap((r) => {
      const rowIsDuty = markIsDuty || r.edgeKind === "E_D" || isDutyCode(r.subtypeCode);
      return [r.entityId, ...(r.sourceIds || []), ...(rowIsDuty ? [] : (r.targetIds || []))];
    }),
    ...(mark.anchors || []).flatMap((a) => (a.domain === "duty" ? [a.host] : [a.host, a.id])),
  ]);
  const entities = entityIds.map((id) => entityChip(tm, id));
  const primaryHost = mark.anchors?.find((a) => a.host != null)?.host ?? entityIds[0] ?? tm?.primaryRootId ?? null;
  const focusEntityId = mark.anchors?.find((a) => a.domain === "staff")?.id ?? primaryHost;

  const firstRow = rows[0] || {};
  const subtypeCode = String(firstRow.subtypeCode || mark.code || "");
  const subtypeLabel = String(firstRow.subtypeLabel || mark.rule?.label || "");
  const rawTime = String(firstRow.rawTime || firstRow.time || mark.rawTime || (Number.isFinite(mark.moment) ? tm?.labelOf?.(mark.moment) : "") || "");
  const timeType = String(firstRow.timeType || (mark.bounded ? "bounded" : Number.isFinite(mark.moment) ? "exact" : ""));
  const yearStart = Number.isFinite(firstRow.yearStart) ? Number(firstRow.yearStart)
    : (Number.isFinite(mark.bounded?.start) ? Math.floor(mark.bounded.start) : (Number.isFinite(mark.moment) ? Math.floor(mark.moment) : null));
  const yearEnd = Number.isFinite(firstRow.yearEnd) ? Number(firstRow.yearEnd)
    : (Number.isFinite(mark.bounded?.end) ? Math.floor(mark.bounded.end) : yearStart);
  const summary = rows.map((r) => r.summary || r.payload?.duty || "").filter(Boolean).join("；") || mark.rule?.label || "";
  const metaTags = [];
  if (firstRow.axis && AXIS_LABELS[firstRow.axis]) metaTags.push(AXIS_LABELS[firstRow.axis]);
  if (timeType === "exact") metaTags.push("精确纪年");
  else if (timeType === "bounded") metaTags.push("区间模糊");
  if (eventIds.length) {
    const coOps = eventIds.flatMap((eid) => idx.opsByEventId.get(eid) || []);
    if (coOps.length > rows.length) metaTags.push(`同次变革共 ${coOps.length} 项`);
  }
  const keyIds = atomicOpIds.length ? atomicOpIds.join(",") : (relIds.length ? relIds.join(",") : daIds.join(","));
  const factKey = mark.key ? `rule:${mark.key}` : `rule:${subtypeCode}:${keyIds || "none"}`;

  return makeFact({
    factKey,
    factKind: "rule_mark",
    title: dedupEntities(entities).map((e) => e.title).slice(0, 3).join(" → ") || subtypeLabel,
    subtitle: summary,
    subtypeCode,
    subtypeLabel,
    primaryEntityId: primaryHost,
    focusEntityId,
    entities,
    year: Number.isFinite(mark.moment) ? Math.floor(mark.moment) : yearStart,
    rawTime,
    eraTime: String(firstRow.rawTime || firstRow.time || ""),
    timeType,
    yearStart,
    yearEnd,
    relationIds: relIds,
    stateIds,
    dutyAssignmentIds: daIds,
    atomicOpIds,
    eventIds,
    citations,
    metaTags,
    summary,
  });
}

/** 构造编制胶囊（本体 / #18 起帽 / #19 罢帽）溯源载荷——仅用上游精确传入的关系/操作 ID。 */
export function buildStaffCapsuleFact(tm, capsule, { part = "body" } = {}) {
  if (!capsule?.item) return null;
  const idx = getEvidenceIndex(tm);
  const item = capsule.item;
  const span = capsule.span || {};
  const orgId = toPosInt(item.org ?? capsule.host?.id);
  const offId = toPosInt(item.official);

  const partRelIds = part === "start"
    ? uniqRelationIds(capsule.entryEvidenceIds)
    : part === "end"
      ? uniqRelationIds(capsule.exitEvidenceIds)
      : uniqRelationIds([
        ...(span.evidenceRelationIds || []),
        ...(capsule.entryEvidenceIds || []),
        ...(capsule.exitEvidenceIds || []),
      ]);
  const relIds = partRelIds.length ? partRelIds : uniqRelationIds(item.evidenceRelationIds || []);
  const atomicOpIds = part === "start"
    ? uniqIds(capsule.entryAtomicOpIds)
    : part === "end"
      ? uniqIds(capsule.exitAtomicOpIds)
      : uniqIds([...(capsule.entryAtomicOpIds || []), ...(capsule.exitAtomicOpIds || [])]);

  const matchingOps = atomicOpIds.map((oid) => idx.opsById.get(oid)).filter(Boolean);
  const relEvMatches = relIds.map((rid) => lookupRelationEvidence(idx, rid)).filter(Boolean);
  const stateIds = uniqIds(matchingOps.map((o) => o.stateId ?? o.timepointId));
  const citations = [
    ...relEvMatches.flatMap((r) => r.citations || []),
    ...matchingOps.flatMap((o) => o.citations || []),
    ...citationsForRelationIds(idx, relIds),
    ...citationsForStateIds(idx, stateIds),
  ];

  const entities = [
    entityChip(tm, orgId, "机构"),
    entityChip(tm, offId, capsule.isClerk || item.isClerk ? "吏" : "官职"),
  ];

  const subtypeCode = part === "start" ? "18" : part === "end" ? "19" : "";
  const subtypeLabel = part === "start" ? "增置职位" : part === "end" ? "省罢职位" : "编制隶属";
  const rawQuota = String(span.quota ?? "").trim();
  const quotaText = rawQuota ? (/[员人名]$/.test(rawQuota) ? rawQuota : `${rawQuota}员`) : "";
  const quotaStr = quotaText ? ` ${quotaText}` : "";
  const isBoundedStart = part === "start" && Boolean(span.startBounded);
  const isBoundedEnd = part === "end" && Boolean(span.endBounded);
  const yearStart = part === "end"
    ? (span.endBounded ? Math.floor(span.endBounded.start) : (Number.isFinite(span.end) ? Math.floor(span.end) : null))
    : (span.startBounded ? Math.floor(span.startBounded.start) : (Number.isFinite(span.start) ? Math.floor(span.start) : null));
  const yearEnd = part === "end"
    ? (span.endBounded ? Math.floor(span.endBounded.end) : yearStart)
    : (part === "start"
      ? (span.startBounded ? Math.floor(span.startBounded.end) : yearStart)
      : (Number.isFinite(span.end) ? Math.floor(span.end) : yearStart));
  const rawTime = part === "start"
    ? (span.startLabel || (Number.isFinite(span.start) ? tm?.labelOf?.(span.start) : "") || "")
    : part === "end"
      ? (span.endLabel || (Number.isFinite(span.end) ? tm?.labelOf?.(span.end) : "") || "")
      : formatYearSpan(span.start, span.end, "起止未载");
  const timeType = (isBoundedStart || isBoundedEnd)
    ? "bounded"
    : ((part === "body" && span.startUncertain && span.endUncertain) ? "undated" : "exact");

  const eraParts = [...new Set(relEvMatches.map((r) => String(r?.sourceTime?.raw_time || "").trim()).filter(Boolean))];
  const eraTime = eraParts.slice(0, 2).join(" → ");
  const metaTags = [capsule.isClerk || item.isClerk ? (capsule.staffRoleInferred ? "吏员(推断)" : "吏员") : "官职"];
  if (quotaText) metaTags.push(`定额 ${quotaText}`);
  const quotaSeq = [...new Set((item.spans || []).map((s) => String(s?.quota ?? "").trim()).filter(Boolean))];
  if (quotaSeq.length > 1) metaTags.push(`员额演变 ${quotaSeq.join("→")}员`);

  const officeDuties = uniqIds(capsule.officeDutyOpIds || []).map((oid) => idx.opsById.get(oid)).filter(Boolean);
  const officeDutyNames = [...new Set(
    officeDuties.flatMap((o) => [
      o.payload?.duty,
      ...(o.targetIds || []).map((id) => tm?.dutyNames?.[id]),
    ]).map((s) => String(s || "").trim()).filter(Boolean),
  )];
  const idPart = relIds[0] ?? atomicOpIds[0] ?? (Number.isFinite(span.start) ? Math.floor(span.start) : "base");

  return makeFact({
    factKey: `staff:${orgId ?? ""}:${offId ?? ""}:${part}:${idPart}`,
    factKind: "staff",
    title: `${tm?.titleOf?.(orgId) || "机构"} → ${item.title || tm?.titleOf?.(offId) || "官职"}${quotaStr}`,
    subtitle: `${subtypeLabel} · ${rawTime}`,
    subtypeCode,
    subtypeLabel,
    primaryEntityId: orgId,
    focusEntityId: offId,
    entities,
    year: yearStart,
    rawTime,
    eraTime,
    timeType,
    yearStart,
    yearEnd,
    relationIds: relIds,
    stateIds,
    atomicOpIds,
    eventIds: uniqIds(matchingOps.map((o) => o.eventId)),
    citations,
    quotaText,
    metaTags,
    officeDutyNames,
  });
}

/** 构造机构职事脉线溯源载荷——读取 vein.ruleKeys、duty 元数据与跨带 #15 transferTrs 精确 ID。 */
export function buildDutyVeinFact(tm, vein) {
  if (!vein) return null;
  const idx = getEvidenceIndex(tm);
  const duty = vein.duty || {};
  const orgId = toPosInt(vein.entityId ?? duty.entityId ?? vein.lineageId);
  const label = String(vein.label || duty.label || "").trim();
  const matchedRuleRows = (vein.ruleKeys || []).flatMap((key) => idx.opsByRuleKey.get(key) || []);
  const explicitOps = uniqIds(duty.atomicOpIds || []).map((oid) => idx.opsById.get(oid)).filter(Boolean);
  const matchedOps = matchedRuleRows.length ? matchedRuleRows : explicitOps;

  const transferTrs = Array.isArray(vein.transferTrs) ? vein.transferTrs.filter(Boolean) : [];
  const transferRelIds = uniqRelationIds(transferTrs.flatMap((tr) => [
    tr.key, tr.id, tr.evidenceKey, ...(tr.evidenceRelationIds || []),
  ]));
  const transferRelEvs = transferRelIds.map((rid) => lookupRelationEvidence(idx, rid)).filter(Boolean);
  const allTransferOps = [
    ...transferTrs.flatMap((tr) => tr.atomicOperations || []),
    ...transferRelEvs.flatMap((re) => re.atomicOperations || []),
    ...uniqIds(transferTrs.map((tr) => tr.eventId)).flatMap((eid) => idx.opsByEventId.get(eid) || []),
  ].filter((op) => {
    if (!op) return false;
    if (label && op.payload?.duty && String(op.payload.duty).trim() !== label) return false;
    return true;
  });
  const orgTransferOps = orgId != null
    ? allTransferOps.filter((op) => (
      toPosInt(op.entityId) === orgId
      || (op.sourceIds || []).map(toPosInt).includes(orgId)
      || (op.targetIds || []).map(toPosInt).includes(orgId)
    ))
    : [];
  const transferOps = orgTransferOps.length ? orgTransferOps : allTransferOps;

  const daIds = uniqIds([
    ...(duty.dutyAssignmentIds || []),
    duty.dutyAssignmentId,
    ...matchedOps.map((o) => o.dutyAssignmentId),
    ...transferOps.map((o) => o.dutyAssignmentId),
  ]);
  const relIds = uniqRelationIds([
    ...matchedOps.map((o) => o.relationId),
    ...transferRelIds,
    ...transferOps.map((o) => o.relationId),
  ]);
  const atomicOpIds = uniqIds([
    ...(duty.atomicOpIds || []),
    ...matchedOps.map((o) => o.id),
    ...transferOps.map((o) => o.id),
  ]);
  const eventIds = uniqIds([
    ...(duty.eventIds || []),
    duty.eventId,
    ...matchedOps.map((o) => o.eventId),
    ...transferTrs.map((tr) => tr.eventId),
    ...transferOps.map((o) => o.eventId),
  ]);
  const citations = [
    ...(duty.citations || []),
    ...matchedOps.flatMap((o) => o.citations || []),
    ...transferTrs.flatMap((tr) => tr.citations || tr.quotes || []),
    ...transferRelEvs.flatMap((re) => re.citations || re.quotes || []),
    ...transferOps.flatMap((o) => o.citations || []),
    ...citationsForDutyAssignmentIds(idx, daIds),
    ...citationsForRelationIds(idx, relIds),
  ];

  const firstOp = matchedOps[0] || transferOps[0] || {};
  const firstRelTime = transferRelEvs[0]?.sourceTime || transferTrs[0]?.sourceTime || {};
  const yearStart = Number.isFinite(duty.yearStart) ? Number(duty.yearStart)
    : (Number.isFinite(firstOp.yearStart) ? Number(firstOp.yearStart)
      : (Number.isFinite(firstRelTime.year_start) ? Number(firstRelTime.year_start)
        : (Number.isFinite(vein.t0 ?? vein.start) ? Math.floor(vein.t0 ?? vein.start) : null)));
  const yearEnd = Number.isFinite(duty.yearEnd) ? Number(duty.yearEnd)
    : (Number.isFinite(firstOp.yearEnd) ? Number(firstOp.yearEnd)
      : (Number.isFinite(firstRelTime.year_end) ? Number(firstRelTime.year_end)
        : (Number.isFinite(vein.t1 ?? vein.end) ? Math.floor(vein.t1 ?? vein.end) : yearStart)));
  const rawTime = String(duty.rawTime || firstOp.rawTime || firstOp.time || firstRelTime.raw_time || vein.rawTime || formatYearSpan(vein.t0 ?? vein.start, vein.t1 ?? vein.end, "起止未载"));
  const timeType = String(duty.timeType || firstOp.timeType || firstRelTime.time_type || (vein.startBounded || vein.endBounded ? "bounded" : ""));
  const category = String(duty.category || transferOps.find((o) => o.payload?.duty_category)?.payload?.duty_category || "");
  const isShared = Boolean(
    duty.isShared
    || transferTrs.some((t) => t.shape === "duty_shared" || t.kind === "duty_shared" || t.semanticKind === "duty_shared")
    || transferOps.some((o) => o.payload?.is_shared)
    || transferRelEvs.some((re) => re.subtypeLabel === "机构同期共掌" || re.kind === "duty_shared" || re.semanticKind === "duty_shared"),
  );
  const metaTags = [];
  if (category) metaTags.push(category);
  metaTags.push(isShared ? "共掌" : "独掌");
  if (timeType === "exact") metaTags.push("精确纪年");
  else if (timeType === "bounded") metaTags.push("区间模糊");
  else if (timeType === "undated") metaTags.push("起止未载");

  const dutyKey = daIds.length ? daIds.join(",") : (duty.dutyId != null ? `d${duty.dutyId}` : label);
  return makeFact({
    factKey: `duty:${orgId ?? ""}:${dutyKey}`,
    factKind: "duty",
    title: `${tm?.titleOf?.(orgId) || "机构"} · 职事`,
    subtitle: label,
    subtypeCode: transferTrs.length ? "15" : "14",
    subtypeLabel: transferTrs.length ? (isShared ? "机构同期共掌" : "机构职事移交") : "机构职事",
    primaryEntityId: orgId,
    focusEntityId: orgId,
    entities: [entityChip(tm, orgId, "机构")],
    year: yearStart,
    rawTime,
    eraTime: String(duty.rawTime || firstOp.rawTime || firstOp.time || firstRelTime.raw_time || ""),
    timeType,
    yearStart,
    yearEnd,
    relationIds: relIds,
    dutyAssignmentIds: daIds,
    atomicOpIds,
    eventIds,
    citations,
    metaTags,
    summary: duty.summary || firstOp.summary || transferOps[0]?.payload?.scope_note || label,
  });
}

/** 构造改名缝（#22 改名）溯源载荷——零反向匹配；无显式证据时标 timeType: "inferred"。 */
export function buildRenameSeamFact(tm, seam) {
  if (!seam) return null;
  const idx = getEvidenceIndex(tm);
  const fromId = toPosInt(seam.fromEntityId ?? seam.entityIdBefore);
  const toId = toPosInt(seam.toEntityId ?? seam.entityIdAfter);
  const momentVal = seam.moment ?? seam.t;
  const relIds = uniqRelationIds(seam.relationIds || []);
  const atomicOpIds = uniqIds(seam.atomicOpIds || []);
  const stateIds = uniqIds(seam.stateIds || []);
  const eventIds = uniqIds(seam.eventIds || []);

  const matchedRels = relIds.map((rid) => lookupRelationEvidence(idx, rid)).filter(Boolean);
  const matchedOps = atomicOpIds.map((oid) => idx.opsById.get(oid)).filter(Boolean);
  const citations = [
    ...matchedRels.flatMap((r) => r.citations || []),
    ...matchedOps.flatMap((o) => o.citations || []),
    ...citationsForRelationIds(idx, relIds),
    ...citationsForStateIds(idx, stateIds),
  ];

  const year = Number.isFinite(momentVal) ? Math.floor(momentVal) : null;
  const inferred = Boolean(seam.inferred) || (!relIds.length && !atomicOpIds.length);
  const idPart = relIds[0] ?? atomicOpIds[0] ?? (year ?? "na");
  return makeFact({
    factKey: `rename:${fromId ?? ""}:${toId ?? ""}:${idPart}`,
    factKind: "rename",
    title: `${seam.fromTitle || tm?.titleOf?.(fromId) || ""} → ${seam.toTitle || tm?.titleOf?.(toId) || ""}`,
    subtitle: `${seam.label || ""} 改名`,
    subtypeCode: "22",
    subtypeLabel: "机构改名",
    primaryEntityId: fromId ?? toId,
    focusEntityId: toId ?? fromId,
    entities: [entityChip(tm, fromId, "前称"), entityChip(tm, toId, "新称")],
    year,
    rawTime: String(seam.label || ""),
    eraTime: String(matchedRels[0]?.sourceTime?.raw_time || seam.label || ""),
    timeType: inferred ? "inferred" : "exact",
    yearStart: year,
    yearEnd: year,
    relationIds: relIds,
    stateIds,
    atomicOpIds,
    eventIds,
    citations,
    metaTags: [AXIS_LABELS.D, inferred ? "推断接缝" : "精确纪年"],
    summary: `${seam.label || ""}：${seam.fromTitle || ""}改名为${seam.toTitle || ""}`,
  });
}

/** 构造跨带流带（#3/#4/#5/#7/#8/#15）溯源载荷——读取 tr.linkIds / tr.atomicOpIds / tr.eventId。 */
export function buildRibbonFact(tm, rb) {
  const tr = rb?.tr || rb;
  if (!tr) return null;
  const idx = getEvidenceIndex(tm);
  const srcId = toPosInt(tr.sourceEntity ?? tr.source);
  const tgtId = toPosInt(tr.targetEntity ?? tr.target);
  const relIds = uniqRelationIds(tr.linkIds || []);
  const eventIds = uniqIds(tr.eventId != null ? [tr.eventId] : []);
  const eventOps = eventIds.flatMap((eid) => idx.opsByEventId.get(eid) || []);
  const explicitOps = uniqIds(tr.atomicOpIds || []).map((oid) => idx.opsById.get(oid)).filter(Boolean);
  const matchedOps = explicitOps.length ? explicitOps : eventOps;
  const matchedRels = relIds.map((rid) => lookupRelationEvidence(idx, rid)).filter(Boolean);
  const allRelIds = uniqRelationIds([...relIds, ...matchedOps.map((o) => o.relationId)]);
  const atomicOpIds = uniqIds(matchedOps.map((o) => o.id));
  const stateIds = uniqIds(matchedOps.map((o) => o.stateId ?? o.timepointId));
  const daIds = uniqIds(matchedOps.map((o) => o.dutyAssignmentId));

  const citations = [
    ...(tr.citations || []),
    ...matchedRels.flatMap((r) => r.citations || []),
    ...matchedOps.flatMap((o) => o.citations || []),
    ...citationsForRelationIds(idx, allRelIds),
    ...citationsForDutyAssignmentIds(idx, daIds),
    ...citationsForStateIds(idx, stateIds),
  ];

  const year = Number.isFinite(tr.moment) ? Math.floor(tr.moment) : null;
  const isDuty = tr.shape === "duty" || tr.shape === "duty_shared";
  const subtypeLabel = isDuty
    ? (tr.shape === "duty_shared" ? "职事共掌" : "职事移交")
    : (tr.kind === "merge" || tr.kind === "incorporate" ? "并入/合并"
      : tr.kind === "split" ? "分出/整拆" : "机构改置");
  const keyId = allRelIds[0] ?? atomicOpIds[0] ?? eventIds[0] ?? (year ?? "na");
  return makeFact({
    factKey: `ribbon:${srcId ?? ""}:${tgtId ?? ""}:${tr.kind || tr.shape || "flow"}:${keyId}`,
    factKind: "ribbon",
    title: `${tm?.titleOf?.(srcId) || ""} → ${tm?.titleOf?.(tgtId) || ""}`,
    subtitle: tr.text || `${tr.label || ""} ${subtypeLabel}`,
    subtypeCode: tr.subtypeCode != null ? String(tr.subtypeCode) : (isDuty ? "15" : ""),
    subtypeLabel,
    primaryEntityId: srcId ?? tgtId,
    focusEntityId: tgtId ?? srcId,
    entities: [entityChip(tm, srcId, "来源"), entityChip(tm, tgtId, "去向")],
    year,
    rawTime: String(tr.label || ""),
    eraTime: String(matchedRels[0]?.sourceTime?.raw_time || tr.label || ""),
    timeType: String(tr.timeBasis?.status || "exact"),
    yearStart: year,
    yearEnd: year,
    relationIds: allRelIds,
    stateIds,
    dutyAssignmentIds: daIds,
    atomicOpIds,
    eventIds,
    citations,
    metaTags: [isDuty ? AXIS_LABELS.C : AXIS_LABELS.A],
    summary: tr.text || `${tr.label || ""} ${tm?.titleOf?.(srcId) || ""} → ${tm?.titleOf?.(tgtId) || ""}`,
  });
}

/** 构造下属机构进出上级斜坡/弧线（#10/#11/#12）溯源载荷——仅消费 joint.rampEvidence 精确 ID。 */
export function buildHierarchyRampFact(tm, { lin, joint, fromParent = null, toParent = null } = {}) {
  if (!lin || !joint) return null;
  const idx = getEvidenceIndex(tm);
  const childId = toPosInt(joint.b?.seg?.entityId ?? joint.a?.seg?.entityId ?? lin.id);
  const momentVal = Number(joint.b?.t0);
  const targetYear = Number.isFinite(momentVal) ? Math.floor(momentVal) : null;

  const isDetachOnly = Boolean(fromParent && !toParent);
  const isReparent = Boolean(fromParent && toParent && fromParent.id !== toParent.id);
  const subtypeCode = isReparent ? "12" : isDetachOnly ? "11" : "10";
  const subtypeLabel = isReparent ? "改隶" : isDetachOnly ? "转为独立" : "划为下属";

  const ev = joint.rampEvidence || {};
  const relIds = uniqRelationIds(ev.relationIds || []);
  const atomicOpIds = uniqIds(ev.atomicOpIds || []);
  const stateIds = uniqIds(ev.stateIds || []);
  const eventIds = uniqIds(ev.eventIds || []);

  const matchedRels = relIds.map((rid) => lookupRelationEvidence(idx, rid)).filter(Boolean);
  const matchedOps = atomicOpIds.map((oid) => idx.opsById.get(oid)).filter(Boolean);
  const citations = [
    ...matchedRels.flatMap((r) => r.citations || []),
    ...matchedOps.flatMap((o) => o.citations || []),
    ...citationsForRelationIds(idx, relIds),
    ...citationsForStateIds(idx, stateIds),
  ];

  const childTitle = joint.b?.seg?.label || tm?.titleOf?.(childId) || `#${childId ?? ""}`;
  const fromTitle = fromParent ? (tm?.titleOf?.(fromParent.id) || fromParent.label || "") : "";
  const toTitle = toParent ? (tm?.titleOf?.(toParent.id) || toParent.label || "") : "";
  const eraTime = [...new Set(matchedRels.map((r) => String(r?.sourceTime?.raw_time || "").trim()).filter(Boolean))].slice(0, 2).join(" / ");
  const labelTime = Number.isFinite(momentVal) ? (tm?.labelOf?.(momentVal) || String(targetYear || "")) : "";
  const title = isReparent
    ? `${childTitle}：${fromTitle} → ${toTitle}`
    : isDetachOnly
      ? `${childTitle} 脱离 ${fromTitle}`
      : `${toTitle} → ${childTitle}`;
  const summary = isReparent
    ? `${labelTime} ${childTitle}由「${fromTitle}」改隶「${toTitle}」`
    : isDetachOnly
      ? `${labelTime} ${childTitle}脱离「${fromTitle}」转为独立`
      : `${labelTime} ${childTitle}划归「${toTitle}」下属`;
  const idPart = relIds[0] ?? atomicOpIds[0] ?? (targetYear ?? "na");

  return makeFact({
    factKey: `ramp:${lin.id}:${fromParent?.id ?? "none"}:${toParent?.id ?? "none"}:${idPart}`,
    factKind: "hierarchy_ramp",
    title,
    subtitle: `${subtypeLabel} · ${labelTime}`,
    subtypeCode,
    subtypeLabel,
    primaryEntityId: toPosInt(toParent?.id ?? fromParent?.id) ?? childId,
    focusEntityId: childId,
    entities: [
      ...(fromParent ? [entityChip(tm, fromParent.id, isReparent ? "原上级" : "原隶属")] : []),
      ...(toParent ? [entityChip(tm, toParent.id, "新上级")] : []),
      entityChip(tm, childId, "下属机构"),
    ],
    year: targetYear,
    rawTime: labelTime,
    eraTime,
    timeType: relIds.length || atomicOpIds.length ? "exact" : "inferred",
    yearStart: targetYear,
    yearEnd: targetYear,
    relationIds: relIds,
    stateIds,
    atomicOpIds,
    eventIds,
    citations,
    metaTags: [AXIS_LABELS.B, relIds.length || atomicOpIds.length ? "精确纪年" : "推断接缝"],
    summary,
  });
}

/** 构造年代未载官职胶囊溯源载荷——严格使用 item.evidenceRelationIds。 */
export function buildUndatedStaffFact(tm, item) {
  if (!item) return null;
  const idx = getEvidenceIndex(tm);
  const orgId = toPosInt(item.org);
  const offId = toPosInt(item.official ?? item.id);
  const relIds = uniqRelationIds(item.evidenceRelationIds || []);
  const matchedRels = relIds.map((rid) => lookupRelationEvidence(idx, rid)).filter(Boolean);
  const citations = [
    ...matchedRels.flatMap((r) => r.citations || []),
    ...citationsForRelationIds(idx, relIds),
  ];
  const quotaStr = item.quota ? `（${item.quota}）` : "";
  return makeFact({
    factKey: `undated-staff:${orgId ?? ""}:${offId ?? ""}:${relIds[0] ?? "base"}`,
    factKind: "undated_staff",
    title: `${item.orgTitle || tm?.titleOf?.(orgId) || "本司"} → ${item.title || tm?.titleOf?.(offId) || "官职"}${quotaStr}`,
    subtitle: "编制隶属 · 年代未载",
    subtypeCode: "",
    subtypeLabel: "编制隶属",
    primaryEntityId: orgId,
    focusEntityId: offId,
    entities: [entityChip(tm, orgId, "机构"), entityChip(tm, offId, "官职")],
    rawTime: "年代未载",
    timeType: "undated",
    relationIds: relIds,
    citations,
    quotaText: item.quota ? String(item.quota) : "",
    metaTags: ["年代未载"],
    summary: `${item.orgTitle || ""}：${item.title || ""}${quotaStr}（任职起止年份原文未载）`,
  });
}
