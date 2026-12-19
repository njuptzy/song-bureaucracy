/**
 * 机构沿革绘前数据一致性检核器（Pre-render Data Checker）
 *
 * 在进入轨道建模（buildTrackModel）与画布绘制（draw）之前，对子图内的实体存续区间、
 * 生命周期事件（Timepoints）与演变/隶属关系（Relationships）执行确定性不变量检查，
 * 将抽取歧义、跨朝代同名异体错挂、终止边与存续记载打架、重复/冲突建边等问题
 * 转化为带精确证据编号（E/T/R）的人工校订清单。
 */

import eraRanges from "../../../shared/era_ranges.json" with { type: "json" };
import { isDutyTransferId, formatRelationKey } from "../../../shared/v3_enums.js";

const EPS_T = 0.02;
const SONG_START = eraRanges.songBounds?.start ?? 960;
const SONG_END_EXCL = (eraRanges.songBounds?.end ?? 1279) + 1;
const TERMINAL_FLOW_KINDS = new Set(["merge", "incorporate", "merge_synth", "split_whole", "reorganize"]);
const PEER_FLOW_KINDS = new Set(["split", "split_whole", "merge", "incorporate", "merge_synth"]);
const TRANSITION_KINDS = new Set([
  "rename", "split", "split_sub", "split_whole",
  "merge", "incorporate", "merge_synth", "merge_partial",
  "reorganize", "duty_transfer", "duty_shared",
  "office_duty_transfer", "office_duty_shared",
]);

function normKind(link) {
  const k = String(link?.semanticKind || link?.kind || "").trim();
  if (k === "incorporate") return "merge";
  return k;
}

function linkMoment(link) {
  for (const v of [link?.moment, link?.targetMoment, link?.sourceMoment]) {
    if (Number.isFinite(v)) return Number(v);
  }
  return null;
}

function createCheckerMomentLabeler(orgs = [], links = []) {
  const byKey = new Map();
  const put = (m, month) => {
    if (!Number.isFinite(m)) return;
    const key = Number(m).toFixed(3);
    if (byKey.has(key)) return;
    const y = Math.floor(Number(m) + 1e-6);
    byKey.set(key, Number.isFinite(month) && month > 0 ? `${y}.${month}` : null);
  };
  for (const org of orgs) {
    for (const ev of org?.events || []) put(ev.moment, Number(ev.month));
  }
  for (const link of links) {
    put(linkMoment(link), Number(link?.targetTime?.month ?? link?.sourceTime?.month));
  }
  return (m) => {
    if (!Number.isFinite(m)) return "时间未载";
    const known = byKey.get(Number(m).toFixed(3));
    if (known) return known;
    const y = Math.floor(Number(m) + 1e-6);
    const frac = Number(m) - y;
    if (frac > 0.04 && frac < 0.96) {
      const month = Math.max(1, Math.min(12, Math.floor(frac * 12) + 1));
      return `${y}.${month}`;
    }
    return `${y}`;
  };
}

const SYNTHETIC_TP_ID_BASE = 8_000_000;
const SYNTHETIC_DUTY_PAIR_ID_BASE = 9_000_000;

function parseTpNum(key) {
  const m = String(key || "").match(/^[TS]?(\d+)$/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 && n < SYNTHETIC_TP_ID_BASE ? n : null;
}

function parseRelNum(key) {
  const m = String(key || "").match(/^R?(\d+)$/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 && n < SYNTHETIC_DUTY_PAIR_ID_BASE ? n : null;
}

function parseRelKey(key) {
  if (isDutyTransferId(key)) return key;
  return parseRelNum(key);
}

function normalizeRelIdList(values) {
  const out = [];
  const seen = new Set();
  for (const v of values || []) {
    if (isDutyTransferId(v)) {
      if (!seen.has(v)) { seen.add(v); out.push(v); }
      continue;
    }
    const n = Number(v);
    if (Number.isSafeInteger(n) && n > 0 && n < SYNTHETIC_DUTY_PAIR_ID_BASE && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

function compareMixedId(a, b) {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true });
}

function realIntervalsOf(org) {
  return (org?.intervals || []).filter((s) => !s.displayOnly && Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start + 1e-6);
}

function yearBoundsOf(tp, fallbackMoment = null) {
  if (!tp || typeof tp !== "object") {
    if (!Number.isFinite(fallbackMoment)) return null;
    const y = Math.floor(fallbackMoment + 1e-6);
    return [y, y];
  }
  const y0 = Number(tp.year_start);
  const y1 = Number(tp.year_end ?? tp.year_start);
  if (Number.isFinite(y0) && Number.isFinite(y1)) return [Math.min(y0, y1), Math.max(y0, y1)];
  if (Number.isFinite(fallbackMoment)) {
    const y = Math.floor(fallbackMoment + 1e-6);
    return [y, y];
  }
  return null;
}

/**
 * 对机构沿革数据包执行绘前一致性检核。
 * @param {object} raw 经 projectInstitutionScope / adaptRelationData 整理后的沿革数据包
 * @returns {{
 *   rootId: number|null,
 *   rootTitle: string,
 *   summary: { total: number, errors: number, warnings: number },
 *   items: Array<{
 *     id: string,
 *     rule: string,
 *     ruleLabel: string,
 *     severity: 'error'|'warning',
 *     moment: number|null,
 *     timeLabel: string,
 *     title: string,
 *     detail: string,
 *     entityId: number|null,
 *     relatedEntityIds: number[],
 *     relationIds: number[],
 *     timepointIds: number[],
 *   }>
 * }}
 */
export function checkEvolutionData(raw) {
  if (!raw || typeof raw !== "object") {
    return { rootId: null, rootTitle: "", summary: { total: 0, errors: 0, warnings: 0 }, items: [] };
  }

  const orgMap = new Map();
  for (const org of raw.orgs || []) if (org?.id != null) orgMap.set(Number(org.id), org);
  for (const org of raw.allOrgs || []) if (org?.id != null && !orgMap.has(Number(org.id))) orgMap.set(Number(org.id), org);
  const orgs = [...orgMap.values()];
  const extMap = new Map((raw.externalParents || []).filter((e) => e?.id != null).map((e) => [Number(e.id), e]));

  const titleOf = (id) => {
    const nid = Number(id);
    return orgMap.get(nid)?.title || extMap.get(nid)?.title || raw.entityTitles?.[nid] || raw.entityTitles?.[String(id)] || `#${id}`;
  };

  const caseMeta = raw.meta?.case || {};
  const rootIds = [...new Set([...(caseMeta.rootIds || []), ...(caseMeta.rootIdentityIds || []), ...(raw.roots || [])].map(Number).filter(Number.isFinite))];
  const rootId = rootIds[0] ?? orgs.find((o) => o.scopeRole === "root")?.id ?? null;
  const rootTitle = rootId != null ? titleOf(rootId) : "";
  const [r0, r1] = raw.meta?.range || [SONG_START, SONG_END_EXCL];

  // 去重汇总演化边（优先保留带结构化 semanticKind 的记录）
  const linkById = new Map();
  for (const link of [...(raw.allLinks || []), ...(raw.links || [])]) {
    if (!link) continue;
    const rawId = link.id;
    const isDt = typeof rawId === "string" && rawId.startsWith("DT:");
    const lid = !isDt && rawId != null ? Number(rawId) : null;
    const key = isDt ? `dt:${rawId}` : (lid != null && Number.isFinite(lid) ? `id:${lid}` : `${link.source}->${link.target}@${linkMoment(link)}:${normKind(link)}`);
    const prev = linkById.get(key);
    if (!prev || (!prev.semanticKind && link.semanticKind)) linkById.set(key, link);
  }
  const links = [...linkById.values()];
  const fmtMoment = createCheckerMomentLabeler(orgs, links);

  const items = [];
  const byIssue = new Map();
  const intervalOf = (item) => {
    const tt = String(item?.timeType || item?.sourceTime?.time_type || item?.timeBasis?.status || "").trim();
    const y0Raw = item?.yearStart ?? item?.sourceTime?.year_start ?? item?.year_start;
    const y1Raw = item?.yearEnd ?? item?.sourceTime?.year_end ?? item?.year_end;
    const y0 = y0Raw != null && y0Raw !== "" ? Number(y0Raw) : NaN;
    const y1 = y1Raw != null && y1Raw !== "" ? Number(y1Raw) : NaN;
    const hasExplicitMoment = item?.moment != null && item.moment !== "" && typeof item.moment !== "boolean" && Number.isFinite(Number(item.moment));
    const m = hasExplicitMoment ? Number(item.moment) : linkMoment(item);
    if ((tt === "bounded" || tt === "range") && Number.isFinite(y0)) {
      const hi = Number.isFinite(y1) && y1 >= y0 ? y1 : y0;
      const oneSided = tt === "bounded" && hi <= y0;
      return { lo: y0, hi, kind: tt, oneSided };
    }
    if (Number.isFinite(m)) {
      return { lo: m, hi: m, kind: tt || "exact", oneSided: false };
    }
    if (Number.isFinite(y0)) {
      const hi = Number.isFinite(y1) && y1 >= y0 ? y1 : y0;
      return { lo: y0, hi, kind: tt || "exact", oneSided: false };
    }
    return { lo: NaN, hi: NaN, kind: tt || "undated", oneSided: false };
  };
  const fmtEventTime = (e) => {
    const iv = intervalOf(e);
    if ((iv.kind === "bounded" || iv.kind === "range") && Number.isFinite(iv.lo) && Number.isFinite(iv.hi) && iv.hi > iv.lo) {
      return e?.time ? `${e.time}（${iv.lo}–${iv.hi}）` : `${iv.lo}–${iv.hi}`;
    }
    return fmtMoment(e?.moment);
  };
  const lifecycleConflictRecords = [];
  for (const dc of raw.dataConflicts || []) {
    if (String(dc?.conflict_type || dc?.conflictType || "") === "lifecycle_conflict") {
      lifecycleConflictRecords.push({
        entityId: dc?.entity_id != null ? Number(dc.entity_id) : null,
        stateId: (dc?.timepoint_id ?? dc?.state_id) != null ? Number(dc.timepoint_id ?? dc.state_id) : null,
        relationId: dc?.relation_id != null ? Number(dc.relation_id) : null,
        summary: String(dc.summary || "辞典原文存废缺载"),
      });
    }
  }
  const matchLifecycleConflicts = (entry) => {
    const tpSet = new Set((entry.timepointIds || []).map(Number).filter(Number.isFinite));
    const relSet = new Set((entry.relationIds || []).map(Number).filter(Number.isFinite));
    const eid = entry.entityId != null ? Number(entry.entityId) : null;
    const matched = [];
    for (const dc of lifecycleConflictRecords) {
      if (dc.stateId != null && tpSet.has(dc.stateId)) {
        matched.push(dc.summary);
      } else if (dc.relationId != null && relSet.has(dc.relationId)) {
        matched.push(dc.summary);
      } else if (dc.stateId == null && dc.relationId == null && eid != null && dc.entityId === eid) {
        // 仅当 DataConflicts 本身未绑定具体 state/relation ID 时才按实体级兜底
        matched.push(dc.summary);
      }
    }
    return matched;
  };
  const eventsById = new Map();
  for (const org of orgs) for (const ev of org.events || []) {
    const id = parseTpNum(ev.id ?? ev.evidenceKey);
    if (id) eventsById.set(id, [org.id, ev.effect, ev.moment, ev.eventId, ev.factVersion]);
  }
  const sorted = ids => [...ids].sort((a, b) => a - b);
  const pushItem = (entry) => {
    const existing = byIssue.get(entry.id);
    if (existing) {
      // 同一条检核提示可能由多组事实触发，结案必须覆盖全部参与者。
      for (const field of ["relatedEntityIds", "timepointIds"]) {
        existing[field] = [...new Set([...existing[field], ...(entry[field] || []).map(Number)
          .filter(n => Number.isSafeInteger(n) && n > 0)])];
      }
      existing.relationIds = normalizeRelIdList([...existing.relationIds, ...(entry.relationIds || [])]);
      return;
    }
    const codeMatch = String(entry.rule || "").match(/^(R\d+)/);
    const ruleCode = entry.ruleCode || (codeMatch ? codeMatch[1] : "");
    let severity = entry.severity;
    let detail = entry.detail;
    let documentedConflict = false;
    const matchedConflicts = (ruleCode === "R1" || ruleCode === "R11" || ruleCode === "R12")
      ? matchLifecycleConflicts(entry)
      : [];
    if (matchedConflicts.length) {
      if (severity === "error") severity = "warning";
      documentedConflict = true;
      detail = `${detail}（已登记辞典真缺口 DataConflicts/lifecycle_conflict：${matchedConflicts.join("；")}，待查一手古籍补考）`;
    }
    const item = {
      ...entry,
      severity,
      detail,
      ...(documentedConflict ? { documentedConflict: true } : {}),
      ruleCode,
      entityId: entry.entityId != null ? Number(entry.entityId) : null,
      relatedEntityIds: [...new Set((entry.relatedEntityIds || []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))],
      relationIds: normalizeRelIdList(entry.relationIds),
      timepointIds: [...new Set((entry.timepointIds || []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))],
    };
    byIssue.set(item.id, item);
    items.push(item);
  };
  const bindAdjudication = item => {
    // id 供人核对；结案仅对当时的事实有效。旧台账没有版本键，保留但不自动豁免。
    const points = sorted(item.timepointIds).map(id => [id, eventsById.get(id)]);
    const relations = [...item.relationIds].sort(compareMixedId).map(id => {
      const rel = raw.relationEvidence?.[formatRelationKey(id)] ?? linkById.get(isDutyTransferId(id) ? "dt:" + id : "id:" + id);
      return [id, rel?.source, rel?.target, rel?.subjectTimepointId, rel?.objectTimepointId,
        rel?.timeId, rel?.eventId, rel?.factVersion, rel?.sourceMoment, rel?.targetMoment,
        rel?.sourceTime?.raw_time, rel?.sourceTime?.year_start, rel?.sourceTime?.year_end,
        rel?.targetTime?.raw_time, rel?.targetTime?.year_start, rel?.targetTime?.year_end];
    });
    item.adjudicationKey = item.id + ":v2:" + JSON.stringify([
      item.rule, item.severity, item.entityId, item.moment, sorted(item.relatedEntityIds), points, relations,
    ]);
  };

  // ── R1: 终止性演化边与后续明确存续（preserve）实证冲突
  for (const org of orgs) {
    const spans = realIntervalsOf(org).sort((a, b) => a.start - b.start);
    const evs = [...(org.events || [])].filter((e) => Number.isFinite(e.moment)).sort((a, b) => a.moment - b.moment);
    const outTerminals = links.filter((l) => Number(l.source) === Number(org.id) && TERMINAL_FLOW_KINDS.has(normKind(l)) && Number.isFinite(linkMoment(l)));
    for (const link of outTerminals) {
      const m = linkMoment(link);
      if (m < r0 - 1e-6 || m > r1 + 1e-6) continue;
      // 若后续存在复置/重新启用区间或事件，则属于「罢而复置」，不构成矛盾
      const hasLaterRestoreSpan = spans.some((s) => s.start >= m - EPS_T && (s.restored || spans.some((prev) => prev.end <= m + 0.5)));
      // 确定冲突（lo > m + 0.15）报 error；宽模糊区间横跨终止年（lo <= m + 0.15 < hi）降级报 warning，不静默放过
      const definitePreserve = evs.filter((e) => (e.effect === "preserve" || e.effect === "attest") && intervalOf(e).lo > m + 0.15);
      const possiblePreserve = evs.filter((e) => {
        if (e.effect !== "preserve" && e.effect !== "attest") return false;
        const iv = intervalOf(e);
        return Number.isFinite(iv.lo) && Number.isFinite(iv.hi) && iv.hi > iv.lo && iv.lo <= m + 0.15 && iv.hi > m + 0.15;
      });
      const laterPreserve = definitePreserve.length ? definitePreserve : possiblePreserve;
      const isPossibleOnly = !definitePreserve.length && possiblePreserve.length > 0;
      const sameMomentPreserve = evs.filter((e) => e.effect === "preserve" && Math.abs(e.moment - m) <= EPS_T && normKind(link) === "merge");
      if (hasLaterRestoreSpan) continue;
      const maxPres = laterPreserve.length ? Math.max(...laterPreserve.map((e) => intervalOf(e).hi)) : m;
      const hasRestoreBetween = evs.some((e) => {
        if (e.type !== "restore" && e.effect !== "activate") return false;
        const iv = intervalOf(e);
        return Number.isFinite(iv.lo) && iv.lo > m + EPS_T && iv.lo <= maxPres + EPS_T;
      });
      if (hasRestoreBetween) continue;
      if (!laterPreserve.length && !sameMomentPreserve.length) continue;

      const conflictEvs = laterPreserve.length ? laterPreserve : sameMomentPreserve;
      const tpIds = conflictEvs.map((e) => parseTpNum(e.id ?? e.evidenceKey)).filter(Boolean);
      const relId = parseRelKey(link.id ?? link.evidenceKey);
      const tgtId = Number(link.target);
      const previewTimes = conflictEvs.slice(0, 4).map((e) => fmtEventTime(e)).join("、");
      const severity = isPossibleOnly ? "warning" : "error";
      const titlePrefix = isPossibleOnly ? "可能存在存续冲突" : "但后续仍有存续记载";
      pushItem({
        id: `R1:${org.id}:${relId || m.toFixed(3)}`,
        rule: "R1_TERMINAL_VS_LATER_PRESERVE",
        ruleLabel: isPossibleOnly ? "终止边与模糊区间存续可能冲突" : "终止边与存续实证冲突",
        severity,
        moment: m,
        timeLabel: fmtMoment(m),
        title: `「${titleOf(org.id)}」在 ${fmtMoment(m)} 存在终止性演化边 →「${titleOf(tgtId)}」，${titlePrefix}`,
        detail: `关系 ${relId ? formatRelationKey(relId) : ""} 标为「${normKind(link)}」（按规范源机构应在此终止），但「${titleOf(org.id)}」无复置事件却在 ${previewTimes}${conflictEvs.length > 4 ? ` 等 ${conflictEvs.length} 处` : ""} 仍有明确存续/见存记载${isPossibleOnly ? "（模糊区间横跨终止年，需核实确切年份）" : ""}。`,
        entityId: org.id,
        relatedEntityIds: [tgtId],
        relationIds: relId ? [relId] : [],
        timepointIds: tpIds,
      });
    }
  }

  // ── R2: 同一时刻既有「上下级内嵌隶属」又有「平级拆合流带」双重语义编码
  for (const link of links) {
    const kind = normKind(link);
    if (!PEER_FLOW_KINDS.has(kind)) continue;
    const m = linkMoment(link);
    if (!Number.isFinite(m) || m < r0 - 1e-6 || m > r1 + 1e-6) continue;
    const srcId = Number(link.source), tgtId = Number(link.target);
    const srcOrg = orgMap.get(srcId), tgtOrg = orgMap.get(tgtId);
    const relId = parseRelKey(link.id ?? link.evidenceKey);

    // 情形 A: split / merge 指向的 tgt 在 m⁺ 直接作为下属内嵌于 src 中
    const tgtSpanAfter = realIntervalsOf(tgtOrg).find((s) => s.start <= m + EPS_T && s.end > m + EPS_T);
    if (tgtSpanAfter && (tgtSpanAfter.parents || []).map(Number).includes(srcId)) {
      const affRels = (tgtSpanAfter.affiliationRecords || [])
        .filter((a) => Number(a.parent) === srcId)
        .map((a) => Number(a.relationId))
        .filter(Boolean);
      pushItem({
        id: `R2:child:${srcId}->${tgtId}@${m.toFixed(2)}`,
        rule: "R2_REDUNDANT_HIERARCHY_AND_FLOW",
        ruleLabel: "隶属内嵌与拆合流带重言",
        severity: "warning",
        moment: m,
        timeLabel: fmtMoment(m),
        title: `「${titleOf(srcId)} → ${titleOf(tgtId)}」同刻并存上下级隶属与平级「${kind}」演化边`,
        detail: `${fmtMoment(m)} 处「${titleOf(tgtId)}」已作为下属机构隶属于「${titleOf(srcId)}」内（${affRels.length ? affRels.map((r) => formatRelationKey(r)).join("、") : "隶属区间"}），同时又建有平级演化边 ${relId ? formatRelationKey(relId) : ""}（${kind}）。`,
        entityId: srcId,
        relatedEntityIds: [tgtId],
        relationIds: [...(relId ? [relId] : []), ...affRels],
        timepointIds: [],
      });
    }

    // 情形 B: src 在 m⁻ 本就是 tgt 的内嵌下属，m 处又建平级 merge 到外框 tgt
    const srcSpanBefore = realIntervalsOf(srcOrg).find((s) => s.start < m - 1e-4 && s.end >= m - EPS_T);
    const tgtSpanContinues = realIntervalsOf(tgtOrg).some((s) => s.start <= m + EPS_T && s.end > m + EPS_T);
    if (srcSpanBefore && tgtSpanContinues && (srcSpanBefore.parents || []).map(Number).includes(tgtId)) {
      const affRels = (srcSpanBefore.affiliationRecords || [])
        .filter((a) => Number(a.parent) === tgtId)
        .map((a) => Number(a.relationId))
        .filter(Boolean);
      pushItem({
        id: `R2:parent:${srcId}->${tgtId}@${m.toFixed(2)}`,
        rule: "R2_REDUNDANT_HIERARCHY_AND_FLOW",
        ruleLabel: "内嵌子机构并回宿主重言",
        severity: "warning",
        moment: m,
        timeLabel: fmtMoment(m),
        title: `内嵌下属「${titleOf(srcId)}」向其宿主上级「${titleOf(tgtId)}」重复建立平级并入边`,
        detail: `「${titleOf(srcId)}」在 ${fmtMoment(m)} 前已隶属于「${titleOf(tgtId)}」内部，同刻又有 ${relId ? formatRelationKey(relId) : ""}（${kind}）指向宿主本身。`,
        entityId: srcId,
        relatedEntityIds: [tgtId],
        relationIds: [...(relId ? [relId] : []), ...affRels],
        timepointIds: [],
      });
    }
  }

  // ── R3: 隶属关系跨朝代 / 挂入已废止上级（同名异体混淆高发区）
  for (const org of orgs) {
    for (const span of realIntervalsOf(org)) {
      for (const aff of span.affiliationRecords || []) {
        const parentId = Number(aff.parent);
        const relId = parseRelKey(aff.relationId ?? aff.evidenceKey);
        const srcPreSong = aff.sourceTime?.time_type === "pre_song";
        const tgtPreSong = aff.targetTime?.time_type === "pre_song";
        // 两端均为 pre_song（如纯唐代/五代史料 R1023）属于前代源流记载，不是跨朝代误链，跳过误报
        if (srcPreSong && tgtPreSong) continue;
        if ((srcPreSong !== tgtPreSong) && span.end > SONG_START + EPS_T) {
          const rawLabel = srcPreSong ? aff.sourceTime?.raw_time : aff.targetTime?.raw_time;
          pushItem({
            id: `R3:presong:${org.id}:${relId || parentId}`,
            rule: "R3_AFFILIATION_ERA_MISMATCH",
            ruleLabel: "隶属边误连五代唐前时间点",
            severity: "error",
            moment: span.start,
            timeLabel: fmtMoment(span.start),
            title: `「${titleOf(org.id)}」宋代隶属边误连五代/唐代时间点（${rawLabel || "前代"}）`,
            detail: `隶属关系 ${relId ? formatRelationKey(relId) : ""} 将「${titleOf(org.id)}」（${fmtMoment(span.start)}—${fmtMoment(span.end)}）关联至「${titleOf(parentId)}」的前代时间点「${rawLabel || "pre_song"}」，常见于同名机构跨朝代误链（如北宋三司户部 vs 南宋尚书省户部）。`,
            entityId: org.id,
            relatedEntityIds: [parentId],
            relationIds: relId ? [relId] : [],
            timepointIds: [],
          });
          continue;
        }

        const parentObj = orgMap.get(parentId) || extMap.get(parentId);
        const pSpans = realIntervalsOf(parentObj);
        if (parentObj && pSpans.length > 0) {
          const overlapsAny = pSpans.some((ps) => ps.start < span.end + 1.0 && span.start < ps.end + 1.0);
          if (!overlapsAny) {
            const pRangeStr = pSpans.map((ps) => `${fmtMoment(ps.start)}—${fmtMoment(ps.end)}`).join("、");
            pushItem({
              id: `R3:disjoint:${org.id}:${parentId}:${relId || span.start.toFixed(1)}`,
              rule: "R3_AFFILIATION_ERA_MISMATCH",
              ruleLabel: "上级机构在该时期不存续",
              severity: "error",
              moment: span.start,
              timeLabel: fmtMoment(span.start),
              title: `「${titleOf(org.id)}」隶属期（${fmtMoment(span.start)}—${fmtMoment(span.end)}）与上级「${titleOf(parentId)}」存续期不重叠`,
              detail: `上级「${titleOf(parentId)}」已知存续区间为 ${pRangeStr}，与下属存续期完全错开，极可能挂错了同名异代机构或上级漏录复置区间。`,
              entityId: org.id,
              relatedEntityIds: [parentId],
              relationIds: relId ? [relId] : [],
              timepointIds: [],
            });
          }
        }
      }
    }
  }

  // ── R4: 瞬时演变关系两端时间点跨年错位
  for (const link of links) {
    const kind = normKind(link);
    if (!TRANSITION_KINDS.has(kind)) continue;
    const relId = parseRelKey(link.id ?? link.evidenceKey);
    const srcId = Number(link.source), tgtId = Number(link.target);
    const srcPre = link.sourceTime?.time_type === "pre_song";
    const tgtPre = link.targetTime?.time_type === "pre_song";
    if (srcPre !== tgtPre && (Number.isFinite(link.sourceMoment) || Number.isFinite(link.targetMoment))) {
      const m = linkMoment(link);
      pushItem({
        id: `R4:presong:${relId || `${srcId}->${tgtId}`}`,
        rule: "R4_LINK_TIME_SKEW",
        ruleLabel: "演变边跨前代与宋代时间点",
        severity: "error",
        moment: m,
        timeLabel: fmtMoment(m),
        title: `演变边「${titleOf(srcId)} → ${titleOf(tgtId)}」一端误挂唐五代时间点`,
        detail: `${relId ? formatRelationKey(relId) : ""}（${kind}）源时间「${link.sourceTime?.raw_time || "?"}」与目标时间「${link.targetTime?.raw_time || "?"}」跨越宋前与宋代边界。`,
        entityId: srcId,
        relatedEntityIds: [tgtId],
        relationIds: relId ? [relId] : [],
        timepointIds: [],
      });
      continue;
    }
    const sb = yearBoundsOf(link.sourceTime, link.sourceMoment);
    const tb = yearBoundsOf(link.targetTime, link.targetMoment);
    if (sb && tb && (sb[1] < tb[0] - 1 || tb[1] < sb[0] - 1)) {
      const gap = sb[1] < tb[0] ? (tb[0] - sb[1]) : (sb[0] - tb[1]);
      const m = linkMoment(link);
      pushItem({
        id: `R4:skew:${relId || `${srcId}->${tgtId}@${m}`}`,
        rule: "R4_LINK_TIME_SKEW",
        ruleLabel: "瞬时演变边首尾年份脱节",
        severity: gap >= 5 ? "error" : "warning",
        moment: m,
        timeLabel: fmtMoment(m),
        title: `演变边「${titleOf(srcId)} → ${titleOf(tgtId)}」两端时间相差 ${gap} 年`,
        detail: `${relId ? formatRelationKey(relId) : ""}（${kind}）源端时间「${link.sourceTime?.raw_time || fmtMoment(link.sourceMoment)}」与目标端时间「${link.targetTime?.raw_time || fmtMoment(link.targetMoment)}」不重合（瞬时演化算子两端应处于同一事件时刻）。`,
        entityId: srcId,
        relatedEntityIds: [tgtId],
        relationIds: relId ? [relId] : [],
        timepointIds: [],
      });
    }
  }

  // ── R5: 子图内实体参与定年演变边但缺失有效存续区间（导致只能画虚线短桩或断尾）
  const rootIdSet = new Set((raw?.meta?.case?.rootIdentityIds || raw?.roots || []).map(Number).filter(Number.isFinite));
  const isNonRootDescendant = (org) => Boolean(org && !rootIdSet.has(Number(org.id)) && org.scopeRole !== "root");
  const earliestInScopeStartOfPeers = (peerIds) => {
    let minS = Infinity;
    for (const pid of peerIds) {
      const pSpans = realIntervalsOf(orgMap.get(pid));
      if (pSpans.length && pSpans[0].parents?.length) {
        minS = Math.min(minS, pSpans[0].start);
      }
    }
    return Number.isFinite(minS) ? minS : null;
  };
  for (const org of orgs) {
    if (org.scopeRole === "external") continue;
    if (realIntervalsOf(org).length > 0) continue;
    const touchedLinks = links.filter((l) => {
      if (!TRANSITION_KINDS.has(normKind(l))) return false;
      const m = linkMoment(l);
      if (!Number.isFinite(m) || m < r0 - 1e-6 || m > r1 + 1e-6) return false;
      return Number(l.source) === Number(org.id) || Number(l.target) === Number(org.id);
    });
    if (!touchedLinks.length) continue;
    const moments = touchedLinks.map(linkMoment).filter(Number.isFinite).sort((a, b) => a - b);
    const peers = touchedLinks.map((l) => (Number(l.source) === Number(org.id) ? Number(l.target) : Number(l.source)));
    // 非根下属若全部演变边均早于其关联对象进入当前父视图作用域的起点（scope_entry），属父视图作用域裁剪而非缺失存续区间
    if (isNonRootDescendant(org)) {
      const peerEntry = earliestInScopeStartOfPeers(peers);
      if (peerEntry != null && moments.length && moments.at(-1) < peerEntry - 1.0) continue;
    }
    const relIds = touchedLinks.map((l) => parseRelKey(l.id ?? l.evidenceKey)).filter(Boolean);
    const tpIds = (org.events || []).map((e) => parseTpNum(e.id ?? e.evidenceKey)).filter(Boolean);
    pushItem({
      id: `R5:${org.id}`,
      rule: "R5_TRANSITION_WITHOUT_LIFESPAN",
      ruleLabel: "有演变边但缺失存续区间",
      severity: "warning",
      moment: moments[0] ?? null,
      timeLabel: fmtMoment(moments[0]),
      title: `「${titleOf(org.id)}」参与 ${touchedLinks.length} 条定年演变关系，但无有效存续区间`,
      detail: `该机构在 ${moments.map(fmtMoment).filter((v, i, a) => a.indexOf(v) === i).join("、")} 有演变边（${relIds.map((r) => formatRelationKey(r)).join("、")}），但因缺少激活/存续起止推导区间，画布只能以虚线短桩或断尾回退表达。`,
      entityId: org.id,
      relatedEntityIds: peers,
      relationIds: relIds,
      timepointIds: tpIds,
    });
  }

  // ── R6: 下属/关联机构存续终点被旧截面提前截断（scope_exit），早于自身后续明确记载
  for (const org of orgs) {
    if (rootIds.includes(Number(org.id)) || org.scopeRole === "root") continue;
    const spans = realIntervalsOf(org).sort((a, b) => a.start - b.start);
    const last = spans.at(-1);
    if (!last || last.exit?.semanticKind !== "scope_exit") continue;
    const laterEvs = (org.events || []).filter((e) => {
      const iv = intervalOf(e);
      return Number.isFinite(iv.lo) && iv.lo > last.end + 0.25;
    });
    const laterLinks = links.filter((l) => {
      if (Number(l.source) !== Number(org.id) && Number(l.target) !== Number(org.id)) return false;
      const iv = intervalOf(l);
      return Number.isFinite(iv.lo) && iv.lo > last.end + 0.25;
    });
    if (!laterEvs.length && !laterLinks.length) continue;
    const relIds = [
      ...laterLinks.map((l) => parseRelKey(l.id ?? l.evidenceKey)),
      ...(last.exit?.evidenceIds || []).map(parseRelKey),
    ].filter(Boolean);
    const tpIds = laterEvs.map((e) => parseTpNum(e.id ?? e.evidenceKey)).filter(Boolean);
    const laterTimes = [...laterEvs.map((e) => e.moment), ...laterLinks.map(linkMoment)]
      .filter(Number.isFinite)
      .sort((a, b) => a - b)
      .map(fmtMoment)
      .filter((v, i, a) => a.indexOf(v) === i)
      .slice(0, 4)
      .join("、");
    pushItem({
      id: `R6:${org.id}:${last.end.toFixed(2)}`,
      rule: "R6_SCOPE_EXIT_BEFORE_OWN_EVENTS",
      ruleLabel: "存续终点早于后续自身记载",
      severity: "warning",
      moment: last.end,
      timeLabel: fmtMoment(last.end),
      title: `「${titleOf(org.id)}」区间在 ${fmtMoment(last.end)} 提前截断，但 ${laterTimes} 仍有自身记载`,
      detail: `当前存续段止于 ${fmtMoment(last.end)}（原因为上级截面移出而非自身省罢），导致其后 ${laterTimes} 的事件或演变边（${relIds.map((r) => formatRelationKey(r)).join("、") || "时间点记载"}）悬空失联。`,
      entityId: org.id,
      relatedEntityIds: last.parents || [],
      relationIds: relIds,
      timepointIds: tpIds,
    });
  }

  // ── R7: 同一对机构在相近时刻存在重复或语义冲突的多条演变关系
  const pairBuckets = new Map();
  for (const link of links) {
    const kind = normKind(link);
    if (!TRANSITION_KINDS.has(kind)) continue;
    const m = linkMoment(link);
    if (!Number.isFinite(m) || m < r0 - 1e-6 || m > r1 + 1e-6) continue;
    const key = `${link.source}->${link.target}`;
    if (!pairBuckets.has(key)) pairBuckets.set(key, []);
    pairBuckets.get(key).push({ link, kind, m, relId: parseRelKey(link.id ?? link.evidenceKey) });
  }
  for (const [, list] of pairBuckets) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.m - b.m);
    for (let i = 0; i < list.length - 1; i += 1) {
      const a = list[i], b = list[i + 1];
      if (a.relId && b.relId && a.relId === b.relId) continue;
      const dt = Math.abs(b.m - a.m);
      // 轴 C（职责流转 duty_*）与轴 A/D（机构存废拆合/改名）正交伴随，不构成同轴语义冲突
      if (a.kind.includes("duty") || b.kind.includes("duty")) continue;
      if (dt <= 1.5) {
        const srcId = Number(a.link.source), tgtId = Number(a.link.target);
        const sameKind = a.kind === b.kind;
        pushItem({
          id: `R7:${srcId}->${tgtId}:${a.relId || a.m.toFixed(2)}:${b.relId || b.m.toFixed(2)}`,
          rule: "R7_CONFLICTING_PAIR_RELATIONS",
          ruleLabel: sameKind ? "相近时刻重复演变关系" : "同对机构演变语义冲突",
          severity: sameKind && dt > 0.05 ? "warning" : (sameKind ? "warning" : "error"),
          moment: a.m,
          timeLabel: dt < 0.05 ? fmtMoment(a.m) : `${fmtMoment(a.m)} / ${fmtMoment(b.m)}`,
          title: sameKind
            ? `「${titleOf(srcId)} → ${titleOf(tgtId)}」在 ${fmtMoment(a.m)} 与 ${fmtMoment(b.m)} 存在重复「${a.kind}」关系`
            : `「${titleOf(srcId)} → ${titleOf(tgtId)}」同刻并存冲突类别「${a.kind}」与「${b.kind}」`,
          detail: `涉及关系 ${[a.relId, b.relId].filter(Boolean).map((r) => formatRelationKey(r)).join(" 与 ")}：${sameKind ? "同一对前身与后继在相隔不足两年内被重复抽取了两条同类演变边（常见于不同史料纪年异文各建一边）。" : "同一对机构在同一时刻被赋予互斥的演变算子。"}`,
          entityId: srcId,
          relatedEntityIds: [tgtId],
          relationIds: [a.relId, b.relId].filter(Boolean),
          timepointIds: [],
        });
      }
    }
  }

  // ── R8: 同一存续段并列存在多个直属上级机构（单容器套框布局仅取其一）
  for (const org of orgs) {
    for (const span of realIntervalsOf(org)) {
      const instParents = [...new Set((span.parents || []).map(Number).filter((pid) => orgMap.has(pid) || extMap.has(pid)))];
      if (instParents.length < 2) continue;
      const affRels = (span.affiliationRecords || [])
        .filter((a) => instParents.includes(Number(a.parent)))
        .map((a) => parseRelKey(a.relationId))
        .filter(Boolean);
      pushItem({
        id: `R8:${org.id}:${span.start.toFixed(1)}`,
        rule: "R8_CONCURRENT_MULTI_PARENTS",
        ruleLabel: "同段并列多个直属上级",
        severity: "warning",
        moment: span.start,
        timeLabel: `${fmtMoment(span.start)}—${fmtMoment(span.end)}`,
        title: `「${titleOf(org.id)}」在同一时期并列挂载 ${instParents.length} 个上级（${instParents.map(titleOf).join("、")}）`,
        detail: `单一套框布局在同一时间片只能内嵌于首要上级「${titleOf(instParents[0])}」内，其余并列上级（${instParents.slice(1).map(titleOf).join("、")}）无法同时作为外框包裹。`,
        entityId: org.id,
        relatedEntityIds: instParents,
        relationIds: affRels,
        timepointIds: [],
      });
    }
  }

  // ── R9: 同一年粗/细时间粒度（年 vs 月/日）将同一改隶与改名/演变撕裂为假过渡段
  for (const org of orgs) {
    const spans = realIntervalsOf(org).sort((a, b) => a.start - b.start);
    const evs = [...(org.events || [])].filter((e) => Number.isFinite(e.moment));
    for (let i = 0; i < spans.length; i += 1) {
      const s = spans[i];
      const dur = s.end - s.start;
      if (!(dur > EPS_T && dur < 0.5)) continue;
      const y0 = Math.floor(s.start + 1e-6);
      const y1 = Math.floor(s.end + 1e-6);
      if (y0 !== y1) continue;
      const startIsYearOnly = (s.start - y0) < 0.02;
      const endHasMonth = (s.end - y1) >= 0.02;
      if (!startIsYearOnly || !endHasMonth) continue;
      const endLinks = links.filter((l) =>
        (Number(l.source) === Number(org.id) || Number(l.target) === Number(org.id))
        && TRANSITION_KINDS.has(normKind(l))
        && Number.isFinite(linkMoment(l))
        && Math.abs(linkMoment(l) - s.end) <= EPS_T,
      );
      if (!endLinks.length) continue;
      const startEvs = evs.filter((e) => Math.abs(e.moment - s.start) <= EPS_T);
      const endEvs = evs.filter((e) => Math.abs(e.moment - s.end) <= EPS_T);
      const tpIds = [...startEvs, ...endEvs].map((e) => parseTpNum(e.id ?? e.evidenceKey)).filter(Boolean);
      const relIds = [
        ...endLinks.map((l) => parseRelKey(l.id ?? l.evidenceKey)),
        ...(s.affiliationRecords || []).map((a) => parseRelKey(a.relationId)),
      ].filter(Boolean);
      const peers = endLinks.map((l) => (Number(l.source) === Number(org.id) ? Number(l.target) : Number(l.source)));
      pushItem({
        id: `R9:${org.id}:${y0}`,
        rule: "R9_GRANULARITY_SPLIT_TRANSITION",
        ruleLabel: "同年粗细粒度撕裂同一变动",
        severity: "warning",
        moment: s.start,
        timeLabel: `${fmtMoment(s.start)} / ${fmtMoment(s.end)}`,
        title: `「${titleOf(org.id)}」在 ${y0} 年因年/月粒度不一被拆出 ${fmtMoment(s.start)}—${fmtMoment(s.end)} 假过渡段`,
        detail: `${fmtMoment(s.start)} 仅记到年（无月份）导致改隶/状态变动排在 ${fmtMoment(s.end)}（带月份的 ${endLinks.map(normKind).join("/")} 演变）之前，把同一年同一事件撕裂成两步。`,
        entityId: org.id,
        relatedEntityIds: peers,
        relationIds: relIds,
        timepointIds: tpIds,
      });
    }
  }

  // ── R10: 时间未载（undated）下属机构同时隶属多个不同上级（同名案司跨部门误合并，归属不唯一）
  for (const org of orgs) {
    if (!org.undated) continue;
    const affs = org.affiliationRecords || [];
    if (!affs.length) continue;
    const distinctParents = [...new Set(affs.map((a) => Number(a.parent)).filter((pid) => Number.isSafeInteger(pid) && pid > 0))];
    if (distinctParents.length < 2) continue;
    const allRelIds = affs.map((a) => parseRelKey(a.relationId)).filter(Boolean);
    const title = titleOf(org.id);
    pushItem({
      id: `R10:multi:${org.id}`,
      rule: "R10_UNDATED_SUBORDINATE_MISMERGE",
      ruleLabel: "未载下属多上级归属冲突",
      severity: "error",
      moment: null,
      timeLabel: "时间未载",
      title: `「${title}」同时隶属于 ${distinctParents.length} 个不同上级（${distinctParents.map(titleOf).join("、")}）`,
      detail: `时间未载机构「${title}」在库中同时存在多条隶属边（${allRelIds.map((r) => formatRelationKey(r)).join("、")}），常见于宋代不同官署下的同名办事机构（如开拆司、杂事案）被错合并为同一实体。`,
      entityId: org.id,
      relatedEntityIds: distinctParents,
      relationIds: allRelIds,
      timepointIds: [],
    });
  }

  // ── R11: 实体自身明确罢废（deactivate）后未复置却仍有后续存续记载
  for (const org of orgs) {
    const evs = [...(org.events || [])]
      .filter((e) => Number.isFinite(e.moment) && e.moment >= r0 - 1e-6 && e.moment <= r1 + 1e-6)
      .sort((a, b) => a.moment - b.moment);
    const deacts = evs.filter((e) => e.effect === "deactivate");
    for (const dEv of deacts) {
      const definiteAlive = evs.filter((e) =>
        (e.effect === "preserve" || e.effect === "attest")
        && intervalOf(e).lo > dEv.moment + 0.5,
      );
      const possibleAlive = evs.filter((e) => {
        if (e.effect !== "preserve" && e.effect !== "attest") return false;
        const iv = intervalOf(e);
        return Number.isFinite(iv.lo) && Number.isFinite(iv.hi) && iv.hi > iv.lo && iv.lo <= dEv.moment + 0.5 && iv.hi > dEv.moment + 0.5;
      });
      const laterAlive = definiteAlive.length ? definiteAlive : possibleAlive;
      const isPossibleOnly = !definiteAlive.length && possibleAlive.length > 0;
      if (!laterAlive.length) continue;
      const maxAlive = Math.max(...laterAlive.map((e) => intervalOf(e).hi));
      const hasRestore = evs.some((e) => {
        if (e.effect !== "activate" && e.type !== "restore") return false;
        const iv = intervalOf(e);
        return Number.isFinite(iv.lo) && iv.lo > dEv.moment + EPS_T && iv.lo <= maxAlive + EPS_T;
      });
      if (hasRestore) continue;
      const tpIds = [
        parseTpNum(dEv.id ?? dEv.evidenceKey),
        ...laterAlive.map((e) => parseTpNum(e.id ?? e.evidenceKey)),
      ].filter(Boolean);
      pushItem({
        id: `R11:${org.id}:${dEv.moment.toFixed(2)}`,
        rule: "R11_ALIVE_AFTER_DEACTIVATE",
        ruleLabel: isPossibleOnly ? "罢废后与模糊区间存续可能冲突" : "罢废后无复置却有存续记载",
        severity: isPossibleOnly ? "warning" : "error",
        moment: dEv.moment,
        timeLabel: fmtMoment(dEv.moment),
        title: `「${titleOf(org.id)}」在 ${fmtMoment(dEv.moment)} 标为罢废，但 ${laterAlive.slice(0, 3).map((e) => fmtEventTime(e)).join("、")} ${isPossibleOnly ? "模糊区间可能晚于罢废" : "仍有存续记载"}`,
        detail: `时间点 ${parseTpNum(dEv.id ?? dEv.evidenceKey) ? `T${parseTpNum(dEv.id ?? dEv.evidenceKey)}` : fmtMoment(dEv.moment)} 标为 deactivate（罢废），此后无复置/activate 记录，却仍有 ${laterAlive.length} 条后续存续/见存记载${isPossibleOnly ? "（模糊区间横跨罢废年，需核实确切年份）" : ""}。`,
        entityId: org.id,
        relatedEntityIds: [],
        relationIds: [],
        timepointIds: tpIds,
      });
    }
  }

  // ── R12: 定年演变边时刻落在源/目标实体的已知存续区间之外
  for (const link of links) {
    const kind = normKind(link);
    if (!TRANSITION_KINDS.has(kind)) continue;
    const m = linkMoment(link);
    if (!Number.isFinite(m) || m < r0 - 1e-6 || m > r1 + 1e-6) continue;
    const relId = parseRelKey(link.id ?? link.evidenceKey);
    const srcId = Number(link.source), tgtId = Number(link.target);
    for (const [eid, roleLabel] of [[srcId, "源机构"], [tgtId, "目标机构"]]) {
      const org = orgMap.get(eid);
      const spans = realIntervalsOf(org);
      if (!org || !spans.length) continue;
      const linkIv = intervalOf(link);
      const insideAny = spans.some((s) => linkIv.hi >= s.start - 1.0 && linkIv.lo <= s.end + 1.0);
      if (insideAny) continue;
      // 非根下属因隶属关系在某时刻才进入当前父视图作用域（scope_entry），其入域之前已发生的历史演变边不属存续期外错误
      if (isNonRootDescendant(org) && spans[0].parents?.length && m < spans[0].start - 1.0) continue;
      const rangeStr = spans.map((s) => `${fmtMoment(s.start)}—${fmtMoment(s.end)}`).join("、");
      pushItem({
        id: `R12:${relId || `${srcId}->${tgtId}`}:${eid}`,
        rule: "R12_TRANSITION_OUTSIDE_LIFESPAN",
        ruleLabel: "演变边时刻超出机构存续期",
        severity: "warning",
        moment: m,
        timeLabel: fmtMoment(m),
        title: `演变边「${titleOf(srcId)} → ${titleOf(tgtId)}」（${fmtMoment(m)}）落在${roleLabel}「${titleOf(eid)}」存续期之外`,
        detail: `关系 ${relId ? formatRelationKey(relId) : ""}（${kind}）发生于 ${fmtMoment(m)}，但${roleLabel}「${titleOf(eid)}」当前已知存续区间为 ${rangeStr}，两者相距超过一年。`,
        entityId: eid,
        relatedEntityIds: [eid === srcId ? tgtId : srcId],
        relationIds: relId ? [relId] : [],
        timepointIds: [],
      });
    }
  }

  // ── R13: 同一时刻 activate 与 deactivate 互斥 / 非法时间范围（year_start > year_end）
  for (const org of orgs) {
    const evs = [...(org.events || [])].filter((e) => Number.isFinite(e.moment));
    const acts = evs.filter((e) => e.effect === "activate" && e.moment >= r0 - 1e-6 && e.moment <= r1 + 1e-6);
    const deacts = evs.filter((e) => e.effect === "deactivate" && e.moment >= r0 - 1e-6 && e.moment <= r1 + 1e-6);
    for (const a of acts.sort((x, y) => x.moment - y.moment)) {
      const aIv = intervalOf(a);
      const clashes = deacts.filter((d) => {
        const dIv = intervalOf(d);
        if (Math.abs(d.moment - a.moment) > EPS_T) return false;
        // 两个不同的模糊区间即使右端点相同，也不视为同刻设废互斥
        if ((aIv.kind === "bounded" || dIv.kind === "bounded") && (aIv.lo !== dIv.lo || aIv.hi !== dIv.hi)) return false;
        return true;
      });
      if (!clashes.length) continue;
      const tpIds = sorted([a, ...clashes].map(e => parseTpNum(e.id ?? e.evidenceKey)).filter(Boolean));
      pushItem({
        id: `R13:clash:${org.id}:${a.moment.toFixed(2)}`,
        rule: "R13_SAME_MOMENT_LIFECYCLE_CLASH",
        ruleLabel: "同刻设废标记互斥",
        severity: "error",
        moment: a.moment,
        timeLabel: fmtMoment(a.moment),
        title: `「${titleOf(org.id)}」在 ${fmtMoment(a.moment)} 同时存在启用（activate）与罢废（deactivate）`,
        detail: `同一时刻对同一机构同时标注了启用与罢废（${tpIds.map((t) => `T${t}`).join("、") || fmtMoment(a.moment)}），存续条在该点无法同时开口与闭口。`,
        entityId: org.id,
        relatedEntityIds: [],
        relationIds: [],
        timepointIds: tpIds,
      });
    }
    for (const ev of org.events || []) {
      const y0 = Number(ev.sourceTime?.year_start ?? ev.year_start);
      const y1 = Number(ev.sourceTime?.year_end ?? ev.year_end);
      if (Number.isFinite(y0) && Number.isFinite(y1) && y0 > y1) {
        const tpId = parseTpNum(ev.id ?? ev.evidenceKey);
        pushItem({
          id: `R13:inv:${org.id}:${tpId || y0}`,
          rule: "R13_SAME_MOMENT_LIFECYCLE_CLASH",
          ruleLabel: "时间起止年份倒置",
          severity: "error",
          moment: Number.isFinite(ev.moment) ? ev.moment : y0,
          timeLabel: `${y0}—${y1}`,
          title: `「${titleOf(org.id)}」时间点起止年份倒置（${y0} > ${y1}）`,
          detail: `时间点 ${tpId ? `T${tpId}` : ""} 规范化年份起止倒置（year_start=${y0} > year_end=${y1}），无法在时间轴上绘制合法区间。`,
          entityId: org.id,
          relatedEntityIds: [],
          relationIds: [],
          timepointIds: tpId ? [tpId] : [],
        });
      }
    }
  }

  // ── R14: 隶属自环（A→A）或循环套框（A→B→A，容器树无法嵌套）
  const parentAdj = new Map();
  for (const org of orgs) {
    const cid = Number(org.id);
    for (const aff of org.affiliationRecords || []) {
      const pid = Number(aff.parent);
      const relId = parseRelKey(aff.relationId ?? aff.evidenceKey);
      if (!Number.isSafeInteger(pid) || pid <= 0) continue;
      if (pid === cid) {
        pushItem({
          id: `R14:self:${cid}:${relId || 0}`,
          rule: "R14_HIERARCHY_CYCLE",
          ruleLabel: "隶属关系自环",
          severity: "error",
          moment: null,
          timeLabel: "结构冲突",
          title: `「${titleOf(cid)}」存在指向自身的上下级隶属边`,
          detail: `隶属关系 ${relId ? formatRelationKey(relId) : ""} 将「${titleOf(cid)}」设为自己的上级，套框布局无法自我嵌套。`,
          entityId: cid,
          relatedEntityIds: [],
          relationIds: relId ? [relId] : [],
          timepointIds: [],
        });
        continue;
      }
      if (!parentAdj.has(cid)) parentAdj.set(cid, []);
      parentAdj.get(cid).push({ pid, relId });
    }
  }
  const color = new Map();
  const stack = [];
  const stackIdx = new Map();
  const seenCycles = new Set();
  const recordCycle = (cycleNodes, cycleEdges) => {
    const sortedNodes = [...new Set(cycleNodes)].sort((a, b) => a - b);
    const key = sortedNodes.join(":");
    if (seenCycles.has(key)) return;
    seenCycles.add(key);
    const relIds = normalizeRelIdList(cycleEdges.map((e) => e.relId).filter(Boolean));
    if (sortedNodes.length === 2) {
      const [lo, hi] = sortedNodes;
      pushItem({
        id: `R14:cycle:${lo}:${hi}`,
        rule: "R14_HIERARCHY_CYCLE",
        ruleLabel: "上下级循环套框",
        severity: "error",
        moment: null,
        timeLabel: "结构冲突",
        title: `「${titleOf(lo)}」与「${titleOf(hi)}」互为上下级，形成循环隶属`,
        detail: `关系 ${relIds.map((r) => formatRelationKey(r)).join(" 与 ")} 导致两机构互为父子，容器嵌套树无法绘制。`,
        entityId: lo,
        relatedEntityIds: [hi],
        relationIds: relIds,
        timepointIds: [],
      });
    } else {
      const chain = [...cycleNodes, cycleNodes[0]].map(titleOf).join(" → ");
      pushItem({
        id: `R14:cycle:${key}`,
        rule: "R14_HIERARCHY_CYCLE",
        ruleLabel: "上下级循环套框",
        severity: "error",
        moment: null,
        timeLabel: "结构冲突",
        title: `存在 ${sortedNodes.length} 机构循环隶属：${chain}`,
        detail: `关系 ${relIds.map((r) => formatRelationKey(r)).join("、") || "（未标编号）"} 构成有向隶属环路（${chain}），容器嵌套树无法绘制。`,
        entityId: sortedNodes[0],
        relatedEntityIds: sortedNodes.slice(1),
        relationIds: relIds,
        timepointIds: [],
      });
    }
  };
  const edgeStack = [];
  const dfsCycle = (u) => {
    color.set(u, 1);
    stackIdx.set(u, stack.length);
    stack.push(u);
    for (const edge of parentAdj.get(u) || []) {
      const v = edge.pid;
      const st = color.get(v) || 0;
      if (st === 1) {
        const start = stackIdx.get(v);
        recordCycle(stack.slice(start), [...edgeStack.slice(start), edge]);
      } else if (st === 0 && parentAdj.has(v)) {
        edgeStack.push(edge);
        dfsCycle(v);
        edgeStack.pop();
      }
    }
    stack.pop();
    stackIdx.delete(u);
    color.set(u, 2);
  };
  for (const node of [...parentAdj.keys()].sort((a, b) => a - b)) {
    if ((color.get(node) || 0) === 0) dfsCycle(node);
  }

  // ── R15: 演变边自环（A→A）或同刻双向互指（A→B 且 B→A）
  const transitionList = links
    .filter((l) => TRANSITION_KINDS.has(normKind(l)) && !normKind(l).includes("duty"))
    .map((l) => ({ link: l, kind: normKind(l), m: linkMoment(l), relId: parseRelKey(l.id ?? l.evidenceKey), src: Number(l.source), tgt: Number(l.target) }))
    .filter((x) => Number.isFinite(x.m) && x.m >= r0 - 1e-6 && x.m <= r1 + 1e-6);

  for (const x of transitionList) {
    if (x.src === x.tgt) {
      pushItem({
        id: `R15:self:${x.src}:${x.relId || x.m.toFixed(2)}`,
        rule: "R15_TRANSITION_CYCLE_OR_SELF",
        ruleLabel: "演变边自环",
        severity: "error",
        moment: x.m,
        timeLabel: fmtMoment(x.m),
        title: `「${titleOf(x.src)}」在 ${fmtMoment(x.m)} 存在指向自身的「${x.kind}」演变边`,
        detail: `演变关系 ${x.relId ? formatRelationKey(x.relId) : ""} 源与目标均为「${titleOf(x.src)}」，流带无法指向自身。`,
        entityId: x.src,
        relatedEntityIds: [],
        relationIds: x.relId ? [x.relId] : [],
        timepointIds: [],
      });
    }
  }
  for (let i = 0; i < transitionList.length; i += 1) {
    const a = transitionList[i];
    if (a.src === a.tgt) continue;
    for (let j = i + 1; j < transitionList.length; j += 1) {
      const b = transitionList[j];
      if (a.src === b.tgt && a.tgt === b.src && Math.abs(a.m - b.m) <= 0.5) {
        const lo = Math.min(a.src, a.tgt), hi = Math.max(a.src, a.tgt);
        const relIds = [a.relId, b.relId].filter(Boolean);
        pushItem({
          id: `R15:bidi:${lo}:${hi}:${Math.min(a.m, b.m).toFixed(2)}`,
          rule: "R15_TRANSITION_CYCLE_OR_SELF",
          ruleLabel: "同刻双向互指演变",
          severity: "error",
          moment: Math.min(a.m, b.m),
          timeLabel: fmtMoment(Math.min(a.m, b.m)),
          title: `「${titleOf(lo)}」与「${titleOf(hi)}」在 ${fmtMoment(a.m)} 双向互指演变（${a.kind} / ${b.kind}）`,
          detail: `关系 ${relIds.map((r) => formatRelationKey(r)).join(" 与 ")} 在同一时刻互为前身与后继，演化流带方向死锁。`,
          entityId: lo,
          relatedEntityIds: [hi],
          relationIds: relIds,
          timepointIds: [],
        });
      }
    }
  }

  // ── R16: 改名（rename）关系两端机构存续区间重叠（buildTrackModel 谱系并查集拒绝归并）
  for (const x of transitionList) {
    if (x.kind !== "rename" || x.src === x.tgt) continue;
    const srcOrg = orgMap.get(x.src);
    const tgtOrg = orgMap.get(x.tgt);
    const srcSpans = realIntervalsOf(srcOrg);
    const tgtSpans = realIntervalsOf(tgtOrg);
    if (!srcSpans.length || !tgtSpans.length) continue;
    const overlapSpan = srcSpans.find((sa) => tgtSpans.some((sb) => sa.start < sb.end - EPS_T && sb.start < sa.end - EPS_T));
    if (!overlapSpan) continue;
    const tgtMatch = tgtSpans.find((sb) => overlapSpan.start < sb.end - EPS_T && sb.start < overlapSpan.end - EPS_T);
    const ovStart = Math.max(overlapSpan.start, tgtMatch.start);
    const ovEnd = Math.min(overlapSpan.end, tgtMatch.end);

    const affRelSet = new Set();
    for (const sp of [...srcSpans, ...tgtSpans]) {
      for (const rec of sp.affiliationRecords || []) {
        const p = Number(rec.parent), c = Number(rec.child ?? (srcSpans.includes(sp) ? x.src : x.tgt));
        if ((p === Number(x.src) && c === Number(x.tgt)) || (p === Number(x.tgt) && c === Number(x.src))) {
          const rid = parseRelKey(rec.relationId ?? rec.evidenceKey);
          if (rid) affRelSet.add(formatRelationKey(rid));
        }
      }
    }
    const hasSharedChildren = orgs.some((o) => {
      if (Number(o.id) === Number(x.src) || Number(o.id) === Number(x.tgt)) return false;
      const ps = new Set(realIntervalsOf(o).flatMap((iv) => (iv.parents || []).map(Number)));
      return ps.has(Number(x.src)) && ps.has(Number(x.tgt));
    });
    const srcAtRename = (srcOrg?.events || [])
      .filter((e) => Number.isFinite(e.moment) && Math.abs(e.moment - x.m) <= 0.05 && e.effect !== "deactivate")
      .map((e) => parseTpNum(e.id ?? e.evidenceKey))
      .filter(Boolean)
      .slice(0, 3);
    const tgtPreEvs = (tgtOrg?.events || [])
      .filter((e) => Number.isFinite(e.moment) && e.moment < x.m - 0.05 && e.effect !== "ignore" && e.effect !== "deactivate")
      .map((e) => parseTpNum(e.id ?? e.evidenceKey))
      .filter(Boolean)
      .slice(0, 4);

    const clues = [];
    if (affRelSet.size) {
      clues.push(`两实体间同时存在上下级隶属边（${[...affRelSet].join("、")}）${hasSharedChildren ? "，且导致下属子机构在改名期跨轨深 V 跳变" : ""}，高度疑似「同名异体消歧混并」（同一实体既承载改名期称谓、又混装了另一时期同名下属子机构或合一期记录）`);
    } else if (hasSharedChildren) {
      clues.push("无法合轨导致下属子机构在改名期跨轨深 V 跳变");
    }
    if (srcAtRename.length || overlapSpan.end > x.m + 0.05) {
      clues.push(`源机构「${titleOf(x.src)}」在改名点未闭合存续段${srcAtRename.length ? `（${srcAtRename.map((t) => `T${t}`).join("、")} 仍为 preserve/attest，漏标 deactivate）` : ""}`);
    }
    if (tgtMatch.start < x.m - 0.05) {
      clues.push(`目标机构「${titleOf(x.tgt)}」在改名前（${fmtMoment(tgtMatch.start)} 起）已有存续段${tgtPreEvs.length ? `（早期时间点 ${tgtPreEvs.map((t) => `T${t}`).join("、")}）` : ""}`);
    }
    const clueText = clues.length
      ? ` 诊断线索：${clues.join("；")}。修复指引（仅改 canonical_entity_id 无法消除 R16）：①若属同名异体消歧混并，须新建独立实体拆分非改名期（如下属子机构）时间点并清理合一期错挂上下级边；②若改名旧名在改名期停用，须将改名时刻旧端时间点设为 deactivate（复归原名时刻设 activate）；③若两机构实为同期并存发生合并/改置而非改名，应改关系细类。`
      : "";

    pushItem({
      id: `R16:${x.relId || `${x.src}->${x.tgt}`}`,
      rule: "R16_RENAME_OVERLAPPING_LIFESPANS",
      ruleLabel: "改名两端存续期重叠",
      severity: "error",
      moment: x.m,
      timeLabel: fmtMoment(x.m),
      title: `改名关系「${titleOf(x.src)} → ${titleOf(x.tgt)}」两端存续期在 ${fmtMoment(ovStart)}—${fmtMoment(ovEnd)} 重叠`,
      detail: `关系 ${x.relId ? formatRelationKey(x.relId) : ""} 标为改名（rename），按渲染模型同一谱系内新旧机构存续期必须首尾相接互不重叠；当前重叠导致无法合并为单条延续谱系。${clueText}`,
      entityId: x.src,
      relatedEntityIds: [x.tgt],
      relationIds: x.relId ? [x.relId] : [],
      timepointIds: [],
    });
  }

  items.forEach(bindAdjudication);
  // 排序：error 优先于 warning，同级按时间升序
  items.sort((a, b) => {
    const sa = a.severity === "error" ? 0 : 1;
    const sb = b.severity === "error" ? 0 : 1;
    if (sa !== sb) return sa - sb;
    return (a.moment ?? 9999) - (b.moment ?? 9999);
  });

  const errors = items.filter((it) => it.severity === "error").length;
  const warnings = items.length - errors;
  return {
    rootId,
    rootTitle,
    summary: { total: items.length, errors, warnings },
    items,
  };
}
