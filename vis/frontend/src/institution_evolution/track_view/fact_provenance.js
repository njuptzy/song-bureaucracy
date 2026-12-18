/**
 * 纯 V3 沿革图全图元溯源载荷构造器：
 * 将画布上每一类可点击图元（编制胶囊、职事脉线、规则微标、改名缝、分合流带、续连虚线、年代未载区胶囊）
 * 统一归一化为可序列化 `factInspect` 载荷，供中栏锁定高亮、左栏时间线/详情聚焦与右栏辞典扫描页同步。
 */

function dedupCitations(list = []) {
  const out = [];
  const seen = new Set();
  for (const item of list || []) {
    if (!item) continue;
    const quotation = String(item.quotation || item.quote || "").trim();
    const citation = String(item.citation || item.source || "").trim();
    const dictEntryId = item.dictEntryId ?? item.dict_entry_id ?? null;
    if (!quotation && !citation && dictEntryId == null) continue;
    const key = `${dictEntryId ?? ""}|${citation}|${quotation}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      id: item.id ?? null,
      dictEntryId: dictEntryId != null && Number.isFinite(Number(dictEntryId)) ? Number(dictEntryId) : null,
      citation,
      quotation,
    });
  }
  return out;
}

function uniqIds(list = []) {
  const out = [];
  const seen = new Set();
  for (const raw of list || []) {
    if (raw == null || raw === "") continue;
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n <= 0 || seen.has(n)) continue;
    seen.add(n);
    out.push(n);
  }
  return out;
}

function entityChip(tm, id, role = "") {
  const n = Number(id);
  if (!Number.isSafeInteger(n)) return null;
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

function citationsForRelationIds(tm, relIds = []) {
  const ev = tm?.evidence || {};
  const list = [];
  for (const rid of uniqIds(relIds)) {
    const re = ev.relationEvidence?.[`R${rid}`] || ev.relationEvidence?.[String(rid)];
    if (re?.citations?.length) list.push(...re.citations);
    if (ev.citations?.[`R${rid}`]?.length) list.push(...ev.citations[`R${rid}`]);
  }
  return dedupCitations(list);
}

function citationsForDutyAssignmentIds(tm, daIds = []) {
  const ev = tm?.evidence || {};
  const list = [];
  for (const daid of uniqIds(daIds)) {
    if (ev.citations?.[`DA${daid}`]?.length) list.push(...ev.citations[`DA${daid}`]);
  }
  return dedupCitations(list);
}

function citationsForStateIds(tm, stateIds = []) {
  const ev = tm?.evidence || {};
  const list = [];
  for (const sid of uniqIds(stateIds)) {
    if (ev.citations?.[`T${sid}`]?.length) list.push(...ev.citations[`T${sid}`]);
  }
  return dedupCitations(list);
}

function formatYearSpan(start, end, fallback = "") {
  const fmt = (v) => (Number.isFinite(v) ? String(Math.floor(v)) : "");
  const a = fmt(start);
  const b = fmt(end);
  if (a && b && a !== b) return `${a}–${b}`;
  return a || b || fallback;
}

/** 构造规则微标（#16 官职职事、#24 员额、#25 品级、#13b/#20 兼管、#15 职事移交、#6/#9/#21/#23）溯源载荷。 */
export function buildRuleMarkFact(tm, mark) {
  if (!mark) return null;
  const rows = Array.isArray(mark.rows) ? mark.rows : [];
  const relIds = uniqIds(rows.map((r) => r.relationId));
  const stateIds = uniqIds(rows.map((r) => r.stateId ?? r.timepointId));
  const daIds = uniqIds(rows.map((r) => r.dutyAssignmentId));
  const atomicOpIds = uniqIds(rows.map((r) => r.id));
  const eventIds = uniqIds([mark.eventId, ...rows.map((r) => r.eventId)]);

  const citations = dedupCitations([
    ...rows.flatMap((r) => r.citations || []),
    ...citationsForDutyAssignmentIds(tm, daIds),
    ...citationsForRelationIds(tm, relIds),
    ...citationsForStateIds(tm, stateIds),
  ]);

  const isDutyRule = [14, 15, 16, 17].includes(Number(mark.code));
  const entityIds = uniqIds([
    ...rows.flatMap((r) => {
      const rowIsDuty = isDutyRule || r.edgeKind === "E_D" || [14, 15, 16, 17].includes(Number(r.subtypeCode));
      return [r.entityId, ...(r.sourceIds || []), ...(rowIsDuty ? [] : (r.targetIds || []))];
    }),
    ...(mark.anchors || []).flatMap((a) => (a.domain === "duty" ? [a.host] : [a.host, a.id])),
  ]);
  const entities = dedupEntities(entityIds.map((id) => entityChip(tm, id)));
  const primaryHost = mark.anchors?.find((a) => a.host != null)?.host ?? entities[0]?.id ?? tm?.primaryRootId ?? null;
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
  const axisLabelMap = { A: "A轴·实体演替", B: "B轴·层级变动", C: "C轴·权责配置", D: "D轴·属性变更" };
  const metaTags = [];
  if (firstRow.axis && axisLabelMap[firstRow.axis]) metaTags.push(axisLabelMap[firstRow.axis]);
  if (timeType === "exact") metaTags.push("精确纪年");
  else if (timeType === "bounded") metaTags.push("区间模糊");
  if (eventIds.length) {
    const coOps = (tm?.evidence?.atomicOperations || []).filter((o) => eventIds.includes(Number(o.eventId)));
    if (coOps.length > rows.length) metaTags.push(`同次变革共 ${coOps.length} 项`);
  }
  const recordIds = [
    ...daIds.slice(0, 2).map((id) => `DA${id}`),
    ...relIds.slice(0, 2).map((id) => `R${id}`),
    ...atomicOpIds.slice(0, 1).map((id) => `AO${id}`),
  ];

  return {
    factKey: `rule:${mark.key || `${subtypeCode}:${Math.round((mark.moment || 0) * 100)}:${atomicOpIds[0] || ""}`}`,
    factKind: "rule_mark",
    title: entities.map((e) => e.title).slice(0, 3).join(" → ") || subtypeLabel,
    subtitle: summary,
    subtypeCode,
    subtypeLabel,
    primaryEntityId: primaryHost != null ? Number(primaryHost) : null,
    focusEntityId: focusEntityId != null ? Number(focusEntityId) : null,
    entities,
    year: Number.isFinite(mark.moment) ? Math.floor(mark.moment) : yearStart,
    rawTime,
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
    recordIds,
    summary,
  };
}

/** 构造编制胶囊（本体 / #18 起帽 / #19 罢帽）溯源载荷。 */
export function buildStaffCapsuleFact(tm, capsule, { part = "body" } = {}) {
  if (!capsule?.item) return null;
  const item = capsule.item;
  const span = capsule.span || {};
  const orgId = Number(item.org ?? capsule.host?.id);
  const offId = Number(item.official);

  const spanStart = Number.isFinite(span.start) ? Number(span.start) : -Infinity;
  const spanEnd = Number.isFinite(span.end) ? Number(span.end) : Infinity;
  const hasSpanWindow = Number.isFinite(span.start) && Number.isFinite(span.end);
  const overlapsSpan = (y0, y1, momentVal = null) => {
    if (!hasSpanWindow) return true;
    // 对精确时刻优先按左闭右开 [start, end) 判定，避免右端变额节点（如 978 →5员、993.5 5↘3）串入前一段胶囊
    if (Number.isFinite(momentVal)) {
      if (spanEnd > spanStart + 0.05) {
        return momentVal >= spanStart - 0.08 && momentVal < spanEnd - 0.05;
      }
      return Math.abs(momentVal - spanStart) <= 0.15;
    }
    const a = Number.isFinite(y0) ? y0 : y1;
    const b = Number.isFinite(y1) ? y1 : y0;
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    if (spanEnd > spanStart + 0.5) {
      return b >= Math.floor(spanStart) && a < Math.floor(spanEnd);
    }
    return b >= Math.floor(spanStart) && a <= Math.ceil(spanEnd);
  };
  const relOverlapsSpan = (re) => {
    const st = re?.sourceTime || re?.targetTime || {};
    const m = Number(re?.timeBasis?.sourceMoment);
    const y0 = Number.isFinite(Number(st.year_start)) ? Number(st.year_start) : m;
    const y1 = Number.isFinite(Number(st.year_end)) ? Number(st.year_end) : y0;
    return overlapsSpan(y0, y1, Number.isFinite(m) ? m : null);
  };
  const opOverlapsSpan = (op) => {
    const m = Number(op?.moment);
    const y0 = Number.isFinite(Number(op?.yearStart)) ? Number(op.yearStart) : m;
    const y1 = Number.isFinite(Number(op?.yearEnd)) ? Number(op.yearEnd) : y0;
    return overlapsSpan(y0, y1, Number.isFinite(m) ? m : null);
  };

  // Match atomic operations touching this org + official within this capsule's span
  const allOps = tm?.evidence?.atomicOperations || [];
  const allPairOps = allOps.filter((op) => {
    const ids = new Set([...(op.sourceIds || []), ...(op.targetIds || []), op.entityId].map(Number));
    if (!ids.has(offId)) return false;
    if (Number.isSafeInteger(orgId) && ids.size > 1 && !ids.has(orgId) && op.entityId !== orgId) return false;
    if (part === "start") return String(op.subtypeCode || "") === "18" || op.op === "Assign";
    if (part === "end") return String(op.subtypeCode || "") === "19" || op.op === "Revoke";
    return true;
  });
  const spanOps = allPairOps.filter(opOverlapsSpan);
  const matchingOps = spanOps.length ? spanOps : (hasSpanWindow ? [] : allPairOps);

  const allRelEvMatches = Object.values(tm?.evidence?.relationEvidence || {}).filter(
    (re) => Number(re.source) === orgId && Number(re.target) === offId,
  );
  const spanRelEvMatches = allRelEvMatches.filter(relOverlapsSpan);
  const relEvMatches = spanRelEvMatches.length ? spanRelEvMatches : allRelEvMatches;
  const scopedRelIds = uniqIds([
    ...(span.relationIds || []),
    ...relEvMatches.map((r) => r.id),
    ...matchingOps.map((o) => o.relationId),
  ]);
  const relIds = scopedRelIds.length ? scopedRelIds : uniqIds(item.evidenceRelationIds || []);
  const stateIds = uniqIds([
    ...(span.timepointIds || []),
    ...matchingOps.map((o) => o.stateId ?? o.timepointId),
  ]);
  const atomicOpIds = uniqIds(matchingOps.map((o) => o.id));
  const citations = dedupCitations([
    ...relEvMatches.flatMap((r) => r.citations || []),
    ...matchingOps.flatMap((o) => o.citations || []),
    ...citationsForRelationIds(tm, relIds),
    ...citationsForStateIds(tm, stateIds),
  ]);

  const entities = dedupEntities([
    entityChip(tm, orgId, "机构"),
    entityChip(tm, offId, item.isClerk ? "吏" : "官职"),
  ]);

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
  const metaTags = [item.isClerk ? "吏员" : "官职"];
  if (quotaText) metaTags.push(`定额 ${quotaText}`);
  const quotaSeq = [...new Set((item.spans || []).map((s) => String(s?.quota ?? "").trim()).filter(Boolean))];
  if (quotaSeq.length > 1) metaTags.push(`员额演变 ${quotaSeq.join("→")}员`);
  const officeDuties = (tm?.evidence?.atomicOperations || []).filter(
    (o) => Number(o.subtypeCode) === 16
      && (o.sourceIds || []).map(Number).includes(offId)
      && opOverlapsSpan(o),
  );
  const officeDutyNames = [...new Set(
    officeDuties.flatMap((o) => [
      o.payload?.duty,
      ...(o.targetIds || []).map((id) => tm?.dutyNames?.[id]),
    ]).map((s) => String(s || "").trim()).filter(Boolean),
  )];
  const recordIds = [
    ...relIds.slice(0, 2).map((id) => `R${id}`),
    ...atomicOpIds.slice(0, 1).map((id) => `AO${id}`),
  ];

  const spanKey = Number.isFinite(span.start) ? Math.floor(span.start) : "base";
  return {
    factKey: `staff:${orgId}:${offId}:${part}:${relIds[0] ?? "base"}:${spanKey}`,
    factKind: "staff",
    title: `${tm?.titleOf?.(orgId) || "机构"} → ${item.title || tm?.titleOf?.(offId) || "官职"}${quotaStr}`,
    subtitle: `${subtypeLabel} · ${rawTime}`,
    subtypeCode,
    subtypeLabel,
    primaryEntityId: Number.isSafeInteger(orgId) ? orgId : null,
    focusEntityId: Number.isSafeInteger(offId) ? offId : null,
    entities,
    year: yearStart,
    rawTime,
    eraTime,
    timeType,
    yearStart,
    yearEnd,
    relationIds: relIds,
    stateIds,
    dutyAssignmentIds: [],
    atomicOpIds,
    eventIds: uniqIds(matchingOps.map((o) => o.eventId)),
    citations,
    quotaText,
    metaTags,
    officeDutyNames,
    recordIds,
    summary: "",
  };
}

/** 构造机构职事脉线溯源载荷（同时兼容静态 orgDuties 与动态 #14 ruleEvents 职事脉线）。 */
export function buildDutyVeinFact(tm, vein) {
  if (!vein) return null;
  const duty = vein.duty || {};
  const orgId = Number(vein.entityId ?? duty.entityId ?? vein.lineageId);
  const label = String(vein.label || duty.label || "").trim();
  const ruleKeySet = new Set(vein.ruleKeys || []);
  const matchedRuleRows = (tm?.ruleEvents || [])
    .filter((ev) => ruleKeySet.has(ev.key))
    .flatMap((ev) => ev.rows || []);
  const matchedOps = matchedRuleRows.length
    ? matchedRuleRows
    : (tm?.evidence?.atomicOperations || []).filter((op) => {
      const code = Number(op.subtypeCode);
      if (![14, 15, 16, 17].includes(code)) return false;
      const opDutyNames = [
        op.payload?.duty,
        ...(op.targetIds || []).map((id) => tm?.dutyNames?.[id]),
      ].filter(Boolean);
      return label && opDutyNames.includes(label);
    });
  const daIds = uniqIds([duty.dutyAssignmentId, ...matchedOps.map((o) => o.dutyAssignmentId)]);
  const relIds = uniqIds(matchedOps.map((o) => o.relationId));
  const atomicOpIds = uniqIds(matchedOps.map((o) => o.id));
  const eventIds = uniqIds([duty.eventId, ...matchedOps.map((o) => o.eventId)]);
  const citations = dedupCitations([
    ...(duty.citations || []),
    ...matchedOps.flatMap((o) => o.citations || []),
    ...citationsForDutyAssignmentIds(tm, daIds),
    ...citationsForRelationIds(tm, relIds),
  ]);
  const entities = dedupEntities([entityChip(tm, orgId, "机构")]);
  const firstOp = matchedOps[0] || {};
  const yearStart = Number.isFinite(duty.yearStart) ? Number(duty.yearStart)
    : (Number.isFinite(firstOp.yearStart) ? Number(firstOp.yearStart)
      : (Number.isFinite(vein.t0 ?? vein.start) ? Math.floor(vein.t0 ?? vein.start) : null));
  const yearEnd = Number.isFinite(duty.yearEnd) ? Number(duty.yearEnd)
    : (Number.isFinite(firstOp.yearEnd) ? Number(firstOp.yearEnd)
      : (Number.isFinite(vein.t1 ?? vein.end) ? Math.floor(vein.t1 ?? vein.end) : yearStart));
  const rawTime = String(duty.rawTime || firstOp.rawTime || firstOp.time || vein.rawTime || formatYearSpan(vein.t0 ?? vein.start, vein.t1 ?? vein.end, "起止未载"));
  const timeType = String(duty.timeType || firstOp.timeType || (vein.startBounded || vein.endBounded ? "bounded" : ""));
  const metaTags = [];
  if (duty.category) metaTags.push(duty.category);
  metaTags.push(duty.isShared ? "共掌" : "独掌");
  if (timeType === "exact") metaTags.push("精确纪年");
  else if (timeType === "bounded") metaTags.push("区间模糊");
  else if (timeType === "undated") metaTags.push("起止未载");
  const dutyFlows = (tm?.transitions || []).filter(
    (tr) => (tr.shape === "duty" || tr.shape === "duty_shared") && tr.dutyName === label,
  );
  if (dutyFlows.length) {
    const f0 = dutyFlows[0];
    metaTags.push(`流转：${tm?.titleOf?.(f0.sourceEntity) || ""}→${tm?.titleOf?.(f0.targetEntity) || ""}`);
  }
  const recordIds = [
    ...daIds.slice(0, 2).map((id) => `DA${id}`),
    ...atomicOpIds.slice(0, 1).map((id) => `AO${id}`),
  ];

  return {
    factKey: `duty:${orgId}:${daIds[0] ?? label}`,
    factKind: "duty",
    title: `${tm?.titleOf?.(orgId) || "机构"} · 职事`,
    subtitle: label,
    subtypeCode: "14",
    subtypeLabel: "机构职事",
    primaryEntityId: Number.isSafeInteger(orgId) ? orgId : null,
    focusEntityId: Number.isSafeInteger(orgId) ? orgId : null,
    entities,
    year: yearStart,
    rawTime,
    eraTime: String(duty.rawTime || firstOp.rawTime || firstOp.time || ""),
    timeType,
    yearStart,
    yearEnd,
    relationIds: relIds,
    stateIds: [],
    dutyAssignmentIds: daIds,
    atomicOpIds,
    eventIds,
    citations,
    metaTags,
    recordIds,
    summary: duty.summary || firstOp.summary || label,
  };
}

/** 构造改名缝（#22 改名）溯源载荷。 */
export function buildRenameSeamFact(tm, seam) {
  if (!seam) return null;
  const fromId = Number(seam.fromEntityId ?? seam.entityIdBefore);
  const toId = Number(seam.toEntityId ?? seam.entityIdAfter);
  const momentVal = seam.moment ?? seam.t;
  const ev = tm?.evidence || {};
  const targetYear = Number.isFinite(momentVal) ? Math.floor(momentVal) : null;
  const allPairRels = Object.values(ev.relationEvidence || {}).filter((re) => {
    const s = Number(re.source);
    const t = Number(re.target);
    return (s === fromId && t === toId) || (s === toId && t === fromId);
  });
  const dirYearRels = allPairRels.filter((re) => {
    const s = Number(re.source);
    const t = Number(re.target);
    const dirOk = (s === fromId && t === toId);
    const y0 = Number(re?.sourceTime?.year_start ?? re?.timeBasis?.sourceMoment);
    const yOk = targetYear == null || !Number.isFinite(y0) || Math.floor(y0) === targetYear;
    return dirOk && yOk;
  });
  const matchedRels = dirYearRels.length ? dirYearRels : allPairRels;
  const allPairOps = (ev.atomicOperations || []).filter((op) => {
    const code = String(op.subtypeCode || "");
    if (code !== "22" && code !== "3") return false;
    const ids = new Set([...(op.sourceIds || []), ...(op.targetIds || []), op.entityId].map(Number));
    return (Number.isSafeInteger(fromId) && ids.has(fromId)) || (Number.isSafeInteger(toId) && ids.has(toId));
  });
  const matchedRelSet = new Set(matchedRels.map((r) => Number(r.id)));
  const yearOps = allPairOps.filter((op) => {
    if (op.relationId != null && matchedRelSet.size && matchedRelSet.has(Number(op.relationId))) return true;
    const y0 = Number(op.yearStart ?? op.moment);
    return targetYear != null && Number.isFinite(y0) && Math.floor(y0) === targetYear;
  });
  const matchedOps = yearOps.length ? yearOps : allPairOps;
  const relIds = uniqIds([...matchedRels.map((r) => r.id), ...matchedOps.map((o) => o.relationId)]);
  const stateIds = uniqIds(matchedOps.map((o) => o.stateId ?? o.timepointId));
  const atomicOpIds = uniqIds(matchedOps.map((o) => o.id));
  const citations = dedupCitations([
    ...matchedRels.flatMap((r) => r.citations || []),
    ...matchedOps.flatMap((o) => o.citations || []),
    ...citationsForRelationIds(tm, relIds),
    ...citationsForStateIds(tm, stateIds),
  ]);
  const entities = dedupEntities([
    entityChip(tm, fromId, "前称"),
    entityChip(tm, toId, "新称"),
  ]);
  const year = Number.isFinite(momentVal) ? Math.floor(momentVal) : null;
  return {
    factKey: `rename:${fromId}:${toId}:${Math.round((momentVal || 0) * 100)}`,
    factKind: "rename",
    title: `${seam.fromTitle || tm?.titleOf?.(fromId) || ""} → ${seam.toTitle || tm?.titleOf?.(toId) || ""}`,
    subtitle: `${seam.label || ""} 改名`,
    subtypeCode: "22",
    subtypeLabel: "机构改名",
    primaryEntityId: Number.isSafeInteger(fromId) ? fromId : (Number.isSafeInteger(toId) ? toId : null),
    focusEntityId: Number.isSafeInteger(toId) ? toId : null,
    entities,
    year,
    rawTime: String(seam.label || ""),
    timeType: "exact",
    yearStart: year,
    yearEnd: year,
    relationIds: relIds,
    stateIds,
    dutyAssignmentIds: [],
    atomicOpIds,
    eventIds: uniqIds(matchedOps.map((o) => o.eventId)),
    citations,
    summary: `${seam.label || ""}：${seam.fromTitle || ""}改名为${seam.toTitle || ""}`,
  };
}

/** 构造跨带流带（#3/#4/#5/#7/#8/#15 改置/分出/并入/职事移交）溯源载荷。 */
export function buildRibbonFact(tm, rb) {
  const tr = rb?.tr || rb;
  if (!tr) return null;
  const srcId = Number(tr.sourceEntity ?? tr.source);
  const tgtId = Number(tr.targetEntity ?? tr.target);
  const relIds = uniqIds([tr.relationId, ...(tr.relationIds || []), tr.id]);
  const ev = tm?.evidence || {};
  const matchedRels = relIds.length
    ? relIds.map((rid) => ev.relationEvidence?.[`R${rid}`]).filter(Boolean)
    : Object.values(ev.relationEvidence || {}).filter((re) => Number(re.source) === srcId && Number(re.target) === tgtId);
  const allRelIds = uniqIds([...relIds, ...matchedRels.map((r) => r.id)]);
  const matchedOps = (ev.atomicOperations || []).filter((op) => {
    if (tr.eventId != null && Number(op.eventId) === Number(tr.eventId)) return true;
    const srcs = (op.sourceIds || []).map(Number);
    const tgts = (op.targetIds || []).map(Number);
    return (Number.isSafeInteger(srcId) && srcs.includes(srcId) && Number.isSafeInteger(tgtId) && tgts.includes(tgtId));
  });
  const citations = dedupCitations([
    ...(tr.citations || []),
    ...matchedRels.flatMap((r) => r.citations || []),
    ...matchedOps.flatMap((o) => o.citations || []),
    ...citationsForRelationIds(tm, allRelIds),
  ]);
  const entities = dedupEntities([
    entityChip(tm, srcId, "来源"),
    entityChip(tm, tgtId, "去向"),
  ]);
  const year = Number.isFinite(tr.moment) ? Math.floor(tr.moment) : null;
  const isDuty = tr.shape === "duty" || tr.shape === "duty_shared";
  const subtypeLabel = isDuty
    ? (tr.shape === "duty_shared" ? "职事共掌" : "职事移交")
    : (tr.kind === "merge" || tr.kind === "incorporate" ? "并入/合并"
      : tr.kind === "split" ? "分出/整拆" : "机构改置");
  return {
    factKey: `ribbon:${srcId}:${tgtId}:${tr.kind || tr.shape || "flow"}:${Math.round((tr.moment || 0) * 100)}`,
    factKind: "ribbon",
    title: `${tm?.titleOf?.(srcId) || ""} → ${tm?.titleOf?.(tgtId) || ""}`,
    subtitle: tr.text || `${tr.label || ""} ${subtypeLabel}`,
    subtypeCode: isDuty ? "15" : "",
    subtypeLabel,
    primaryEntityId: Number.isSafeInteger(srcId) ? srcId : (Number.isSafeInteger(tgtId) ? tgtId : null),
    focusEntityId: Number.isSafeInteger(tgtId) ? tgtId : null,
    entities,
    year,
    rawTime: String(tr.label || ""),
    timeType: "exact",
    yearStart: year,
    yearEnd: year,
    relationIds: allRelIds,
    stateIds: [],
    dutyAssignmentIds: [],
    atomicOpIds: [],
    eventIds: [],
    citations,
    summary: tr.text || `${tr.label || ""} ${tm?.titleOf?.(srcId) || ""} → ${tm?.titleOf?.(tgtId) || ""}`,
  };
}

/** 构造下属机构进出上级斜坡/弧线（#10 划为下属 / #11 转为独立 / #12 改隶）溯源载荷。 */
export function buildHierarchyRampFact(tm, { lin, joint, fromParent = null, toParent = null } = {}) {
  if (!lin || !joint) return null;
  const childId = Number(joint.b?.seg?.entityId ?? joint.a?.seg?.entityId ?? lin.id);
  const childMembers = new Set((lin.members || [childId]).map(Number));
  const fromMembers = new Set((fromParent?.members || (fromParent?.id != null ? [fromParent.id] : [])).map(Number));
  const toMembers = new Set((toParent?.members || (toParent?.id != null ? [toParent.id] : [])).map(Number));
  const parentMembers = new Set([...fromMembers, ...toMembers]);
  const momentVal = Number(joint.b?.t0);
  const targetYear = Number.isFinite(momentVal) ? Math.floor(momentVal) : null;

  const isDetachOnly = Boolean(fromParent && !toParent);
  const isAttachOnly = Boolean(!fromParent && toParent);
  const isReparent = Boolean(fromParent && toParent && fromParent.id !== toParent.id);
  const subtypeCode = isReparent ? "12" : isDetachOnly ? "11" : "10";
  const subtypeLabel = isReparent ? "改隶" : isDetachOnly ? "转为独立" : "划为下属";
  const wantAction = isDetachOnly ? "detach" : isAttachOnly ? "attach" : null;

  const ev = tm?.evidence || {};
  const yearMatches = (y0, y1) => {
    if (targetYear == null) return true;
    const a = Number.isFinite(Number(y0)) ? Number(y0) : Number(y1);
    const b = Number.isFinite(Number(y1)) ? Number(y1) : a;
    if (!Number.isFinite(a)) return false;
    return targetYear >= a && targetYear <= b;
  };
  const momentClose = (m) => Number.isFinite(Number(m)) && Number.isFinite(momentVal) && Math.abs(Number(m) - momentVal) <= 0.35;

  const allHierRels = Object.values(ev.relationEvidence || {}).filter((re) => {
    if (re.relationType !== "上下级机构") return false;
    const s = Number(re.source);
    const t = Number(re.target);
    if (!childMembers.has(t)) return false;
    if (parentMembers.size && !parentMembers.has(s)) return false;
    if (wantAction && re.edgeAction && re.edgeAction !== wantAction) return false;
    return true;
  });
  const exactMomentRels = allHierRels.filter((re) => momentClose(re?.timeBasis?.sourceMoment));
  const yearMatchedRels = allHierRels.filter((re) => {
    const st = re?.sourceTime || re?.targetTime || {};
    return yearMatches(st.year_start, st.year_end);
  });
  const matchedRels = exactMomentRels.length ? exactMomentRels : yearMatchedRels;
  const relIds = uniqIds(matchedRels.map((r) => r.id));

  const matchedOps = (ev.atomicOperations || []).filter((op) => {
    const code = Number(op.subtypeCode);
    if (![10, 11, 12].includes(code)) return false;
    if (wantAction === "detach" && code === 10) return false;
    if (wantAction === "attach" && code === 11) return false;
    if (relIds.length && op.relationId != null && relIds.includes(Number(op.relationId))) return true;
    const ids = new Set([...(op.sourceIds || []), ...(op.targetIds || []), op.entityId].map(Number));
    if (![...childMembers].some((cid) => ids.has(cid))) return false;
    if (parentMembers.size && ![...parentMembers].some((pid) => ids.has(pid))) return false;
    return yearMatches(op.yearStart, op.yearEnd);
  });

  const allRelIds = uniqIds([...relIds, ...matchedOps.map((o) => o.relationId)]);
  const stateIds = uniqIds(matchedOps.map((o) => o.stateId ?? o.timepointId));
  const atomicOpIds = uniqIds(matchedOps.map((o) => o.id));
  const eventIds = uniqIds(matchedOps.map((o) => o.eventId));
  const citations = dedupCitations([
    ...matchedRels.flatMap((r) => r.citations || []),
    ...matchedOps.flatMap((o) => o.citations || []),
    ...citationsForRelationIds(tm, allRelIds),
    ...citationsForStateIds(tm, stateIds),
  ]);

  const childTitle = joint.b?.seg?.label || tm?.titleOf?.(childId) || `#${childId}`;
  const fromTitle = fromParent ? (tm?.titleOf?.(fromParent.id) || fromParent.label || "") : "";
  const toTitle = toParent ? (tm?.titleOf?.(toParent.id) || toParent.label || "") : "";
  const entities = dedupEntities([
    ...(fromParent ? [entityChip(tm, fromParent.id, isReparent ? "原上级" : "原隶属")] : []),
    ...(toParent ? [entityChip(tm, toParent.id, "新上级")] : []),
    entityChip(tm, childId, "下属机构"),
  ]);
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
  const metaTags = ["B轴·层级变动", "精确纪年"];
  const recordIds = [
    ...allRelIds.slice(0, 2).map((id) => `R${id}`),
    ...atomicOpIds.slice(0, 1).map((id) => `AO${id}`),
  ];

  return {
    factKey: `ramp:${lin.id}:${fromParent?.id ?? "none"}:${toParent?.id ?? "none"}:${Math.round((momentVal || 0) * 100)}`,
    factKind: "hierarchy_ramp",
    title,
    subtitle: `${subtypeLabel} · ${labelTime}`,
    subtypeCode,
    subtypeLabel,
    primaryEntityId: Number.isSafeInteger(toParent?.id ?? fromParent?.id) ? Number(toParent?.id ?? fromParent?.id) : childId,
    focusEntityId: Number.isSafeInteger(childId) ? childId : null,
    entities,
    year: targetYear,
    rawTime: labelTime,
    eraTime,
    timeType: "exact",
    yearStart: targetYear,
    yearEnd: targetYear,
    relationIds: allRelIds,
    stateIds,
    dutyAssignmentIds: [],
    atomicOpIds,
    eventIds,
    citations,
    metaTags,
    recordIds,
    summary,
  };
}

/** 构造年代未载官职胶囊溯源载荷。 */
export function buildUndatedStaffFact(tm, item) {
  if (!item) return null;
  const orgId = Number(item.org);
  const offId = Number(item.official);
  const ev = tm?.evidence || {};
  const matchedRels = Object.values(ev.relationEvidence || {}).filter(
    (re) => Number(re.source) === orgId && Number(re.target) === offId,
  );
  const relIds = uniqIds(matchedRels.map((r) => r.id));
  const citations = dedupCitations([
    ...matchedRels.flatMap((r) => r.citations || []),
    ...citationsForRelationIds(tm, relIds),
  ]);
  const entities = dedupEntities([
    entityChip(tm, orgId, "机构"),
    entityChip(tm, offId, "官职"),
  ]);
  const quotaStr = item.quota ? `（${item.quota}）` : "";
  return {
    factKey: `undated-staff:${orgId}:${offId}`,
    factKind: "undated_staff",
    title: `${item.orgTitle || tm?.titleOf?.(orgId) || "本司"} → ${item.title || tm?.titleOf?.(offId) || "官职"}${quotaStr}`,
    subtitle: "编制隶属 · 年代未载",
    subtypeCode: "",
    subtypeLabel: "编制隶属",
    primaryEntityId: Number.isSafeInteger(orgId) ? orgId : null,
    focusEntityId: Number.isSafeInteger(offId) ? offId : null,
    entities,
    year: null,
    rawTime: "年代未载",
    timeType: "undated",
    yearStart: null,
    yearEnd: null,
    relationIds: relIds,
    stateIds: [],
    dutyAssignmentIds: [],
    atomicOpIds: [],
    eventIds: [],
    citations,
    summary: `${item.orgTitle || ""}：${item.title || ""}${quotaStr}（任职起止年份原文未载）`,
  };
}
