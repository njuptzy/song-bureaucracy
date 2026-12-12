/**
 * 左栏时间线点击条目（本机构时间点记载、关系子行、全案变化条目）转右侧 ScribeAgent 核查上下文的结构化构造器。
 * 统一抽取实体、时间点、规范年份、分类/存废标签、挂接关系端点及类型、逐字引文，避免前端仅传入单一实体 ID。
 */
import { recordQuotations } from "./quote_locate.js";

function toValidInt(value) {
  if (value === null || value === undefined || value === "") return null;
  const num = Number(value);
  return Number.isSafeInteger(num) ? num : null;
}

function roundFiniteYear(value) {
  if (value === null || value === undefined || value === "") return null;
  const num = Number(value);
  return Number.isFinite(num) ? Math.round(num) : null;
}

function uniqueValidIds(values = []) {
  const seen = new Set();
  const out = [];
  for (const val of values) {
    const id = toValidInt(val);
    if (id != null && id > 0 && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function truncateBadge(text, maxLen = 30) {
  const clean = String(text || "").trim().replace(/\s+/g, " ");
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(4, maxLen - 1))}…`;
}

function resolveEntity(entityMap, id) {
  const eid = toValidInt(id);
  if (eid == null) return null;
  if (entityMap instanceof Map) {
    return entityMap.get(eid) || entityMap.get(String(eid)) || null;
  }
  if (entityMap && typeof entityMap === "object") {
    return entityMap[eid] || entityMap[String(eid)] || null;
  }
  return null;
}

function formatEntityLabel(entityMap, id, fallbackTitle = "") {
  const eid = toValidInt(id);
  const ent = eid != null ? resolveEntity(entityMap, eid) : null;
  const title = String(ent?.title || fallbackTitle || (eid != null ? `实体#${eid}` : "未知实体")).trim();
  const type = String(ent?.type || "").trim() || "未知类型";
  return eid != null ? `${title} (#${eid}, ${type})` : `${title} (${type})`;
}

function findTimepointById(data, tpId) {
  const target = toValidInt(tpId);
  if (target == null || !data?.timepoints) return null;
  for (const rows of Object.values(data.timepoints)) {
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      if (toValidInt(row?.id) === target && row?._revision_status !== "deleted" && row?._revision_status !== "before") {
        return row;
      }
    }
  }
  return null;
}

function formatTimeSpan(item = {}, overrideYear = null) {
  const raw = String(item?.raw_time || item?.time || "").trim();
  const ys = roundFiniteYear(item?.year_start ?? item?.year);
  const ye = roundFiniteYear(item?.year_end);
  const parts = [];
  if (raw) parts.push(`原文纪年「${raw}」`);
  if (ys != null && ye != null && ys !== ye) parts.push(`规范区间 ${ys}–${ye} 年`);
  else if (ys != null) parts.push(`规范年份 ${ys} 年`);
  else if (overrideYear != null) parts.push(`定位年份 ${overrideYear} 年`);
  else parts.push("无纪年");
  if (item?.month != null && item.month !== "") parts.push(`${item.month}月`);
  if (item?.time_type) parts.push(`time_type=${item.time_type}`);
  return parts.join("；");
}

function collectKeyCitations(data, key, fallbackQuotation = "", extraQuotes = []) {
  const entries = Array.isArray(data?.citations?.[key]) ? data.citations[key] : [];
  const lines = [];
  const seen = new Set();
  for (const cit of entries) {
    const quotation = String(cit?.quotation || "").trim();
    const locator = String(cit?.citation || "").trim();
    if (!quotation && !locator) continue;
    const formatted = locator && quotation
      ? `${locator}：「${quotation}」`
      : quotation ? `「${quotation}」` : locator;
    if (!seen.has(formatted)) {
      seen.add(formatted);
      lines.push(formatted);
    }
  }
  for (const text of recordQuotations(data, [key], fallbackQuotation, extraQuotes)) {
    const clean = String(text || "").trim();
    if (!clean) continue;
    const alreadyCovered = entries.some((c) => String(c?.quotation || "").trim() === clean);
    if (!alreadyCovered) {
      const formatted = `「${clean}」`;
      if (!seen.has(formatted)) {
        seen.add(formatted);
        lines.push(formatted);
      }
    }
  }
  return lines;
}

function mergeRelationRows(data, relId, seedRel = null) {
  const rid = toValidInt(relId ?? seedRel?.id);
  const raw = rid != null
    ? (data?.timelineRelations || []).find((row) => toValidInt(row?.id) === rid && row?._revision_status !== "deleted" && row?._revision_status !== "before")
    : null;
  const change = rid != null
    ? (data?.changeRelations || []).find((row) => toValidInt(row?.id) === rid)
    : null;
  if (!raw && !change && !seedRel) return null;
  return {
    ...(raw || {}),
    ...(change || {}),
    ...(seedRel || {}),
    id: rid ?? seedRel?.id,
  };
}

function collectRelationsAtTimepoint(data, tpId) {
  const target = toValidInt(tpId);
  if (target == null || !data) return [];
  const byId = new Map();
  for (const row of data.timelineRelations || []) {
    if (!row || row._revision_status === "deleted" || row._revision_status === "before") continue;
    const subTp = toValidInt(row.subject_tp_id ?? row.subject_id);
    const objTp = toValidInt(row.object_tp_id ?? row.object_id);
    if (subTp !== target && objTp !== target) continue;
    const rid = toValidInt(row.id);
    if (rid != null) byId.set(rid, mergeRelationRows(data, rid, row));
  }
  return [...byId.values()];
}

function formatRelationDetailLines(rel, { data = null, entityMap = new Map(), timepointOwner = null } = {}) {
  const rid = toValidInt(rel?.id);
  const subTp = toValidInt(rel?.subject_tp_id ?? rel?.subject_id);
  const objTp = toValidInt(rel?.object_tp_id ?? rel?.object_id);
  const subOwner = toValidInt((subTp != null ? timepointOwner?.(subTp) : null) ?? rel?.source);
  const objOwner = toValidInt((objTp != null ? timepointOwner?.(objTp) : null) ?? rel?.target);
  const subLabel = formatEntityLabel(entityMap, subOwner);
  const objLabel = formatEntityLabel(entityMap, objOwner);
  const relType = rel?.relation_type || rel?.display_relation_type || "未知关系";
  const edgeAction = rel?.edge_action || "—";
  const changeType = rel?.change_type || "—";
  const changeGroup = rel?.change_group || "—";
  const staffMeta = [
    rel?.staff_role ? `staff_role=${rel.staff_role}` : "",
    rel?.quota_text ? `员额「${rel.quota_text}」` : "",
  ].filter(Boolean).join("，");
  const tpPair = `${subTp != null ? `#T${subTp}` : "T?"} → ${objTp != null ? `#T${objTp}` : "T?"}`;
  const head = `- R${rid ?? "?"}：relation_type=${relType}（edge_action=${edgeAction}, change_group=${changeGroup}, change_type=${changeType}${staffMeta ? `, ${staffMeta}` : ""}）\n  端点方向：${subLabel} [${subTp != null ? `T${subTp}` : "T?"}] → ${objLabel} [${objTp != null ? `T${objTp}` : "T?"}]（时间点锚点 ${tpPair}）`;
  const cites = rid != null ? collectKeyCitations(data, `R${rid}`, rel?.quotation || "") : [];
  const citeText = cites.length ? `  关系自身引文：${cites.join(" | ")}` : "  关系自身引文：无独立引文";
  const reviewLine = rel?.change_review_status ? `  关系复核状态：${rel.change_review_status}` : "";
  return {
    text: [head, citeText, reviewLine].filter(Boolean).join("\n"),
    subOwner,
    objOwner,
    subTitle: resolveEntity(entityMap, subOwner)?.title || "",
    objTitle: resolveEntity(entityMap, objOwner)?.title || "",
  };
}

/**
 * 构造左栏「本机构时间点记载」点击后传入 ScribeAgent 的结构化核查上下文。
 */
export function buildTimepointTimelineSeed({
  entity,
  event,
  year = null,
  data = null,
  entityMap = new Map(),
  timepointOwner = null,
} = {}) {
  if (!entity || !event) return null;
  const item = event.item && typeof event.item === "object" ? event.item : event;
  const tpId = toValidInt(event.id ?? item.id);
  const eid = toValidInt(entity.id);
  const effectiveYear = roundFiniteYear(year ?? event.year ?? item.year_start ?? item.year);
  const rawTime = String(item.raw_time || item.time || "").trim();
  const shortTime = rawTime || (effectiveYear != null ? `${effectiveYear}年` : "无纪年");

  const attachedRels = tpId != null ? collectRelationsAtTimepoint(data, tpId) : [];
  const relDetails = attachedRels.slice(0, 12).map((rel) =>
    formatRelationDetailLines(rel, { data, entityMap, timepointOwner }),
  );
  const relatedEntityIds = uniqueValidIds([
    eid,
    item.inheritedFrom?.collectiveId,
    ...attachedRels.flatMap((rel) => {
      const subTp = toValidInt(rel?.subject_tp_id ?? rel?.subject_id);
      const objTp = toValidInt(rel?.object_tp_id ?? rel?.object_id);
      return [
        subTp != null ? timepointOwner?.(subTp) : null,
        objTp != null ? timepointOwner?.(objTp) : null,
        rel?.source,
        rel?.target,
      ];
    }),
  ]);

  const tpCites = tpId != null ? collectKeyCitations(data, `T${tpId}`, item.quotation || "") : [];
  const badge = truncateBadge(`时间线记载 · ${shortTime}${tpId != null ? ` (#T${tpId})` : ""}`);

  const lines = [
    "【用户在左栏时间线点选的待核查记录（本机构时间点记载）】",
    `- 所属实体：${formatEntityLabel(entityMap, eid, entity.title)}`,
  ];
  if (item.inheritedFrom?.collectiveId != null) {
    lines.push(`- 来源说明：经统称词条继承自 ${formatEntityLabel(entityMap, item.inheritedFrom.collectiveId)}`);
  }
  lines.push(`- 时间点 ID：${tpId != null ? `#T${tpId}（Timepoints.id=${tpId}）` : "未知"}`);
  lines.push(`- 时间信息：${formatTimeSpan(item, effectiveYear)}`);
  lines.push(`- 事件摘要（event）：${String(item.event || "").trim() || "未载事件"}`);
  lines.push(
    `- 存废与事件标注：lifecycle_effect=${item.lifecycle_effect || "—"}，change_group=${item.change_group || "—"}，change_type=${item.change_type || "—"}，event_type=${item.event_type || "—"}，review_status=${item.change_review_status || "—"}${item.duty_state ? `，duty_state=${item.duty_state}` : ""}`,
  );
  if (tpCites.length) {
    lines.push(`- 本时间点逐字引文：${tpCites.join(" | ")}`);
  } else {
    lines.push("- 本时间点逐字引文：无单独引文记录");
  }
  if (attachedRels.length) {
    lines.push(`- 挂接在本时间点的关系（共 ${attachedRels.length} 条${attachedRels.length > 12 ? "，下仅列前 12 条" : ""}）：`);
    for (const d of relDetails) lines.push(d.text);
  } else {
    lines.push("- 挂接在本时间点的关系：无");
  }

  return {
    source: "timeline",
    kind: "timepoint",
    autoOpen: false,
    autoFocus: false,
    entityId: eid,
    entityTitle: String(entity.title || ""),
    relatedEntityIds,
    year: effectiveYear,
    timepointIds: tpId != null ? [tpId] : [],
    relationIds: uniqueValidIds(attachedRels.map((r) => r.id)),
    issueId: "",
    issueBadge: badge,
    defaultMessage: "请对照《宋代官制辞典》原文与系统架构，核查这条时间线记载是否准确、需不需要修改",
    prompt: lines.join("\n"),
  };
}

/**
 * 构造左栏时间线下「关系子行（→ / ← 对端实体）」点击后传入 ScribeAgent 的结构化核查上下文。
 */
export function buildRelationTimelineSeed({
  relation,
  year = null,
  selectedEntity = null,
  data = null,
  entityMap = new Map(),
  timepointOwner = null,
  canvasView = false,
} = {}) {
  if (!relation) return null;
  const merged = mergeRelationRows(data, relation.id, relation) || relation;
  const rid = toValidInt(merged.id);
  const relDetails = formatRelationDetailLines(merged, { data, entityMap, timepointOwner });
  const subTp = toValidInt(merged.subject_tp_id ?? merged.subject_id);
  const objTp = toValidInt(merged.object_tp_id ?? merged.object_id);
  const subRow = subTp != null ? findTimepointById(data, subTp) : null;
  const objRow = objTp != null ? findTimepointById(data, objTp) : null;

  const primaryEntityId = toValidInt(selectedEntity?.id) ?? relDetails.objOwner ?? relDetails.subOwner;
  const primaryEntity = primaryEntityId != null ? resolveEntity(entityMap, primaryEntityId) : selectedEntity;
  const effectiveYear = roundFiniteYear(year ?? objRow?.year_start ?? subRow?.year_start);
  const shortEnds = `${relDetails.subTitle || `#${relDetails.subOwner ?? "?"}`}→${relDetails.objTitle || `#${relDetails.objOwner ?? "?"}`}`;
  const badge = truncateBadge(`时间线关系 · ${rid != null ? `R${rid} ` : ""}${shortEnds}`);

  const lines = [
    canvasView ? "【用户在画布点选的待核查关系记录】" : "【用户在左栏时间线点选的待核查记录（关系子行）】",
    !canvasView && primaryEntityId != null ? `- 当前视角实体：${formatEntityLabel(entityMap, primaryEntityId, primaryEntity?.title)}` : "",
    relDetails.text,
  ].filter(Boolean);
  if (subRow) {
    lines.push(`- 源端时间点 #T${subTp}：${formatTimeSpan(subRow)}；事件：${String(subRow.event || "").trim() || "未载事件"}；lifecycle_effect=${subRow.lifecycle_effect || "—"}`);
  }
  if (objRow) {
    lines.push(`- 目标时间点 #T${objTp}：${formatTimeSpan(objRow)}；事件：${String(objRow.event || "").trim() || "未载事件"}；lifecycle_effect=${objRow.lifecycle_effect || "—"}`);
  }

  return {
    source: "timeline",
    kind: "relation",
    autoOpen: false,
    autoFocus: false,
    entityId: primaryEntityId,
    entityTitle: String(primaryEntity?.title || selectedEntity?.title || ""),
    relatedEntityIds: uniqueValidIds([primaryEntityId, relDetails.subOwner, relDetails.objOwner]),
    year: effectiveYear,
    timepointIds: uniqueValidIds([subTp, objTp]),
    relationId: rid,
    relationIds: rid != null ? [rid] : [],
    issueId: "",
    issueBadge: badge,
    defaultMessage: "请对照《宋代官制辞典》原文与系统架构，核查这条时间线关系（类型、方向、端点实体类型与存废动作）是否准确、需不需要修改",
    prompt: lines.join("\n"),
  };
}

/**
 * 构造左栏「全案变化」条目点击后传入 ScribeAgent 的结构化核查上下文。
 */
export function buildCaseChangeTimelineSeed({
  item,
  selectedEntityId = null,
  year = null,
  data = null,
  entityMap = new Map(),
  timepointOwner = null,
} = {}) {
  if (!item) return null;
  const tpIds = uniqueValidIds(item.timepointIds || []);
  const relIds = uniqueValidIds(item.relationIds || []);
  const entityIds = uniqueValidIds(item.entityIds || []);
  const targetEntityId = toValidInt(selectedEntityId) ?? entityIds[0] ?? null;
  const targetEntity = targetEntityId != null ? resolveEntity(entityMap, targetEntityId) : null;
  const effectiveYear = roundFiniteYear(year ?? item.year);
  const shortTime = String(item.time || item.yearText || "").trim() || (effectiveYear != null ? `${effectiveYear}年` : "无纪年");
  const kindLabel = String(item.type || item.group || "变化").trim();
  const badge = truncateBadge(`全案变化 · ${shortTime} ${kindLabel}`);

  const lines = [
    "【用户在左栏时间线点选的待核查记录（全案变化条目）】",
    targetEntityId != null ? `- 当前视角实体：${formatEntityLabel(entityMap, targetEntityId, targetEntity?.title)}` : "",
    `- 变化时间：${[item.yearText, item.time].filter(Boolean).join(" / ") || (effectiveYear != null ? `${effectiveYear} 年` : "无纪年")}`,
    `- 变化分类与状态：group=${item.group || "—"}，type=${item.type || "—"}，reviewState=${item.reviewState || "—"}${item.subjectText ? `，subject=${item.subjectText}` : ""}`,
    `- 变化描述：${String(item.description || item.title || "").trim() || "未载描述"}`,
    entityIds.length ? `- 涉及实体：${entityIds.map((id) => formatEntityLabel(entityMap, id)).join("、")}` : "",
    item.reason ? `- 原识别理由：${item.reason}` : "",
    Array.isArray(item.issues) && item.issues.length ? `- 现有告警/分歧：${item.issues.join("；")}` : "",
    Array.isArray(item.rawDetails) && item.rawDetails.length ? `- 原始库摘要：${item.rawDetails.join("；")}` : "",
  ].filter(Boolean);

  if (tpIds.length) {
    lines.push(`- 涉及时间点明细（共 ${tpIds.length} 条）：`);
    for (const tpId of tpIds.slice(0, 8)) {
      const row = findTimepointById(data, tpId);
      const ownerId = toValidInt(timepointOwner?.(tpId));
      const ownerText = ownerId != null ? formatEntityLabel(entityMap, ownerId) : "未知实体";
      const cites = collectKeyCitations(data, `T${tpId}`, row?.quotation || "");
      if (row) {
        lines.push(`  · #T${tpId}（${ownerText}）：${formatTimeSpan(row)}；事件：${String(row.event || "").trim() || "未载事件"}；lifecycle_effect=${row.lifecycle_effect || "—"}；change_group=${row.change_group || "—"}；change_type=${row.change_type || "—"}${cites.length ? `；引文：${cites.join(" | ")}` : ""}`);
      } else {
        lines.push(`  · #T${tpId}（${ownerText}）`);
      }
    }
  }

  if (relIds.length) {
    lines.push(`- 涉及关系明细（共 ${relIds.length} 条）：`);
    for (const rid of relIds.slice(0, 8)) {
      const merged = mergeRelationRows(data, rid) || { id: rid };
      lines.push(formatRelationDetailLines(merged, { data, entityMap, timepointOwner }).text);
    }
  }

  const extraQuotes = (Array.isArray(item.quotes) ? item.quotes : [])
    .map((q) => {
      const text = String(q?.text || q?.quotation || "").trim();
      const src = String(q?.source || q?.citation || "").trim();
      if (!text) return "";
      return src ? `${src}：「${text}」` : `「${text}」`;
    })
    .filter(Boolean);
  if (extraQuotes.length) {
    lines.push(`- 条目附带逐字引文：${extraQuotes.join(" | ")}`);
  }

  return {
    source: "timeline",
    kind: "case_change",
    autoOpen: false,
    autoFocus: false,
    entityId: targetEntityId,
    entityTitle: String(targetEntity?.title || ""),
    relatedEntityIds: uniqueValidIds([targetEntityId, ...entityIds]),
    year: effectiveYear,
    timepointIds: tpIds,
    relationId: relIds.length === 1 ? relIds[0] : null,
    relationIds: relIds,
    issueId: "",
    issueBadge: badge,
    defaultMessage: "请对照《宋代官制辞典》原文与系统架构，核查这条全案变化涉及的时间点与关系记录是否准确、需不需要修改",
    prompt: lines.join("\n"),
  };
}

const VIEW_MODE_LABELS = {
  hierarchy: "层级视图",
  composition: "编制视图",
  "institution-evolution": "机构沿革视图",
  evolution: "机构沿革视图",
  sansi: "机构沿革视图",
};

export function viewModeDisplayLabel(viewMode) {
  return VIEW_MODE_LABELS[String(viewMode || "").trim()] || "层级视图";
}

/**
 * 构造主画布（层级视图 / 编制视图）当前选中实体或连线的截面拓扑与编制快照文本，
 * 供用户一键唤起 ScribeAgent 或直接在右侧栏提问时自动附带当前屏幕可见截面事实。
 */
export function buildCanvasViewSnapshotSummary({
  viewMode = "hierarchy",
  entity = null,
  year = null,
  rangeLabel = "",
  hierarchyEdges = [],
  hierarchyTargetVisible = null,
  staffEdges = [],
  activeTimepoints = [],
  entityMap = null,
} = {}) {
  const eid = toValidInt(entity?.id);
  if (eid == null) return "";
  const mode = String(viewMode || "hierarchy");
  const modeLabel = viewModeDisplayLabel(mode);
  const yearText = String(rangeLabel || (year != null ? `${year}年` : "全时段")).trim();
  const entLabel = formatEntityLabel(entityMap, eid, entity?.title);

  const parentEdges = (Array.isArray(hierarchyEdges) ? hierarchyEdges : []).filter(
    (e) => toValidInt(e?.child) === eid,
  );
  const childEdges = (Array.isArray(hierarchyEdges) ? hierarchyEdges : []).filter(
    (e) => toValidInt(e?.parent) === eid,
  );
  const instStaff = (Array.isArray(staffEdges) ? staffEdges : []).filter(
    (e) => toValidInt(e?.org) === eid,
  );
  const officerAffiliations = (Array.isArray(staffEdges) ? staffEdges : []).filter(
    (e) => toValidInt(e?.official) === eid,
  );

  const lines = [
    `【用户在「${modeLabel}」当前观测的画布截面状态】`,
    `- 所在视图与截面时间：${modeLabel} · ${yearText}`,
    `- 当前焦点对象：${entLabel}`,
  ];

  if (entity?.type === "官职") {
    if (officerAffiliations.length) {
      const affText = officerAffiliations.slice(0, 12).map((edge) => {
        const orgLabel = formatEntityLabel(entityMap, edge.org);
        const rid = toValidInt(edge.id);
        const quota = edge.staff_quota || edge.quota_text || "员额未载";
        const role = edge.staff_role ? ` · ${edge.staff_role}` : "";
        return `${orgLabel}${rid ? ` [R${rid}，${quota}${role}]` : ` [${quota}${role}]`}`;
      }).join("；");
      lines.push(`- 当前截面所属机构与编制边（共 ${officerAffiliations.length} 项）：${affText}`);
    } else {
      lines.push("- 当前截面所属机构与编制边：无激活编制边（若史实该年应有编制归属，可能漏挂编制隶属、方向写反或时间锚点未落地）");
    }
  } else {
    if (mode === "hierarchy" && hierarchyTargetVisible === false) {
      lines.push("- 当前实体未出现在该画布截面，画布未提供直属上级观测。");
    } else if (parentEdges.length) {
      const pText = parentEdges.slice(0, 8).map((edge) => {
        const pLabel = formatEntityLabel(entityMap, edge.parent);
        const rids = uniqueValidIds(edge.sourceRelationIds?.length ? edge.sourceRelationIds : [edge.id]);
        const rTag = rids.length ? ` [${rids.map((id) => `R${id}`).join("/")}]` : "";
        const viaTag = edge.viaCollective != null ? `（经统称 ${formatEntityLabel(entityMap, edge.viaCollective)}）` : "";
        return `${pLabel}${rTag}${viaTag}`;
      }).join("；");
      lines.push(`- 当前截面直属上级机构（共 ${parentEdges.length} 项）：${pText}`);
    } else {
      lines.push(mode === "hierarchy"
        ? "- 当前截面直属上级机构：画布无可见历史上级"
        : "- 当前截面直属上级机构：无激活层级边");
    }

    if (childEdges.length && hierarchyTargetVisible !== false) {
      const cText = childEdges.slice(0, 12).map((edge) => formatEntityLabel(entityMap, edge.child)).join("、");
      const visibleLabel = mode === "hierarchy" ? "画布可见" : "当前截面";
      lines.push(`- ${visibleLabel}直属下级机构（共 ${childEdges.length} 个）：${cText}${childEdges.length > 12 ? "…" : ""}`);
    } else if (mode === "hierarchy" && hierarchyTargetVisible !== false) {
      lines.push("- 画布可见直属下级机构：0 个");
    }

    if (mode === "composition" || instStaff.length) {
      if (instStaff.length) {
        const sText = instStaff.slice(0, 15).map((edge) => {
          const offLabel = formatEntityLabel(entityMap, edge.official);
          const rid = toValidInt(edge.id);
          const quota = edge.staff_quota || edge.quota_text || "员额未载";
          const role = edge.staff_role ? `·${edge.staff_role}` : "";
          return `${offLabel}${rid ? `[R${rid},${quota}${role}]` : `[${quota}${role}]`}`;
        }).join("、");
        lines.push(`- 当前截面在编官职（共 ${instStaff.length} 项）：${sText}${instStaff.length > 15 ? "…" : ""}`);
      } else {
        lines.push("- 当前截面在编官职：0 项（若史实设有官属，可能存在官职被误抽为上下级机构、漏建编制隶属或时间区间未覆盖该年）");
      }
    }
  }

  const tps = (Array.isArray(activeTimepoints) ? activeTimepoints : []).filter((tp) => toValidInt(tp?.id) != null);
  if (tps.length) {
    const tpBrief = tps.slice(0, 4).map((tp) => {
      const ev = truncateBadge(tp.event || tp.summary || "未载事件", 36);
      return `#T${tp.id}（${formatTimeSpan(tp)} · ${ev} · lifecycle=${tp.lifecycle_effect || "—"}）`;
    }).join("；");
    lines.push(`- 当前截面生效时间点：${tpBrief}`);
  }

  return lines.join("\n");
}

/**
 * 构造从「层级视图」或「编制视图」左栏详情（实体、层级连线、编制关系）一键唤起右侧 ScribeAgent 的种子载荷。
 */
export function buildCanvasViewAgentSeed({
  viewMode = "hierarchy",
  kind = "entity",
  entity = null,
  hierarchyEdge = null,
  relation = null,
  year = null,
  rangeLabel = "",
  hierarchyEdges = [],
  hierarchyTargetVisible = null,
  staffEdges = [],
  activeTimepoints = [],
  data = null,
  entityMap = null,
  timepointOwner = null,
} = {}) {
  const mode = String(viewMode || "hierarchy");
  const modeLabel = viewModeDisplayLabel(mode);
  const effYear = roundFiniteYear(year);
  const yearText = String(rangeLabel || (effYear != null ? `${effYear}年` : "当前截面")).trim();

  function snapshotFor(focus, relationTimepointIds = []) {
    const hasFocusContext = focus?.id === entity?.id;
    return buildCanvasViewSnapshotSummary({
      viewMode: mode,
      entity: focus,
      year: effYear,
      rangeLabel: yearText,
      hierarchyEdges,
      hierarchyTargetVisible: hasFocusContext ? hierarchyTargetVisible : null,
      staffEdges,
      activeTimepoints: hasFocusContext ? activeTimepoints.filter((tp) => !relationTimepointIds.includes(tp.id)) : [],
      entityMap,
    });
  }

  if (kind === "hierarchy_link" && hierarchyEdge) {
    const parentId = toValidInt(hierarchyEdge.parent);
    const childId = toValidInt(hierarchyEdge.child);
    const parentEnt = resolveEntity(entityMap, parentId);
    const childEnt = resolveEntity(entityMap, childId);
    const relIds = uniqueValidIds(
      hierarchyEdge.sourceRelationIds?.length ? hierarchyEdge.sourceRelationIds : [hierarchyEdge.id],
    );
    const primaryRel = relIds.length ? (mergeRelationRows(data, relIds[0]) || { id: relIds[0] }) : null;
    if (primaryRel && parentId != null && childId != null) {
      const base = buildRelationTimelineSeed({
        relation: { ...primaryRel, id: relIds[0], source: parentId, target: childId },
        year: effYear,
        selectedEntity: childEnt || parentEnt,
        data,
        entityMap,
        timepointOwner,
        canvasView: true,
      });
      if (base) {
        return {
          ...base,
          source: "canvas_view",
          viewMode: mode,
          year: effYear,
          viewSnapshot: snapshotFor(childEnt || parentEnt, base.timepointIds),
          autoOpen: true,
          autoFocus: true,
          relationIds: relIds,
          issueBadge: `${modeLabel} · ${parentEnt?.title || `#${parentId}`} → ${childEnt?.title || `#${childId}`}`,
          defaultMessage: `请结合${modeLabel}（${yearText}）、《宋代官制辞典》，核查「${parentEnt?.title || parentId} → ${childEnt?.title || childId}」这条层级统属关系的类型、方向与时间锚点是否准确`,
        };
      }
    }
  }

  if (kind === "relation" && relation) {
    const base = buildRelationTimelineSeed({
      relation,
      year: effYear,
      selectedEntity: entity,
      data,
      entityMap,
      timepointOwner,
      canvasView: true,
    });
    if (base) {
      return {
        ...base,
        source: "canvas_view",
        viewMode: mode,
        year: effYear,
        viewSnapshot: snapshotFor(entity || resolveEntity(entityMap, base.entityId), base.timepointIds),
        autoOpen: true,
        autoFocus: true,
        issueBadge: `${modeLabel} · ${base.issueBadge}`,
      };
    }
  }

  const eid = toValidInt(entity?.id);
  if (eid == null) return null;
  const title = String(entity?.title || `实体#${eid}`).trim();
  const viewSnapshot = snapshotFor(entity);

  const relIds = [];
  if (entity?.type === "官职") {
    for (const e of (staffEdges || [])) {
      if (toValidInt(e?.official) === eid) relIds.push(e.id);
    }
  } else if (mode === "composition") {
    for (const e of (staffEdges || [])) {
      if (toValidInt(e?.org) === eid) relIds.push(e.id);
    }
  } else {
    for (const e of (hierarchyEdges || [])) {
      if (toValidInt(e?.child) === eid || toValidInt(e?.parent) === eid) {
        relIds.push(...(e.sourceRelationIds?.length ? e.sourceRelationIds : [e.id]));
      }
    }
  }
  const uniqRels = uniqueValidIds(relIds);
  const uniqTps = uniqueValidIds((activeTimepoints || []).map((tp) => tp?.id));

  const defaultMessage = mode === "composition"
    ? (entity?.type === "官职"
      ? `请对照《宋代官制辞典》，核查官职「${title}」在 ${yearText} 的所属机构编制、长贰角色与员额是否准确`
      : `请对照《宋代官制辞典》，核查「${title}」在 ${yearText} 的设官编制与员额是否完整准确（有无官职漏挂、误作机构或员额讹误）`)
    : `请结合当前层级视图截面（${yearText}）、《宋代官制辞典》，核查「${title}」在该时期的上下级统属与存续区间是否准确（有无漏挂上级、错挂或时间锚点残缺）`;

  return {
    source: "canvas_view",
    viewMode: mode,
    kind: "view_entity",
    autoOpen: true,
    autoFocus: true,
    entityId: eid,
    entityTitle: title,
    relatedEntityIds: [eid],
    year: effYear,
    timepointIds: uniqTps,
    relationId: uniqRels.length === 1 ? uniqRels[0] : null,
    relationIds: uniqRels,
    issueId: "",
    issueBadge: `${modeLabel} · ${title}（${yearText}）`,
    defaultMessage,
    prompt: viewSnapshot,
    viewSnapshot,
  };
}
