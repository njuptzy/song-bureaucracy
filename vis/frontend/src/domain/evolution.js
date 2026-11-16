import { resolveHierarchyContext } from "./hierarchy_queries.js";
import { evidenceLinesForKeys } from "./relation.js";
import { timepointOwner } from "../views/evolution_host/navigation.js";
import { CONTRACT_EVENT_LABELS } from "./timeline.js";

/**
 * 沿革视图与层级/编制画布之间的往返上下文解析工具：计算距入口年份偏移、时间点关联编制边及返回层级时的目标机构定位。
 */

/**
 * 将输入值解析并四舍五入为有限整数公元年份。
 * @param {any} value 原始年份值
 * @returns {number|null} 整数年份或 `null`
 */
function finiteYear(value) {
  if (value === null || value === undefined || value === "") return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.round(numeric) : null;
}

/**
 * 将数字字符串或数值规整为统一实体/时间点 ID。
 * @param {any} value 原始 ID
 * @returns {number|string|null} 规整后的 ID
 */
function normalizeId(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : value ?? null;
}

/**
 * 按优先级从事件或时间点对象的多个候选年份字段中提取发生年份。
 * @param {object|null} event 事件或时间点对象
 * @returns {number|null} 公元年份或 `null`
 */
function eventYear(event) {
  return finiteYear(
    event?.effectiveYear
      ?? event?.effective_year
      ?? event?.eventYear
      ?? event?.year
      ?? event?.yearStart
      ?? event?.year_start,
  );
}

/**
 * 格式化事件年份相对于进入沿革前基准年份的前后年数差文案。
 * @param {number|null} entryYear 入口基准年份
 * @param {number|null} eventYearValue 事件发生年份
 * @returns {string} 如 `'同年'`、`'+5年'` 或 `'-12年'` 的偏移描述
 */
export function formatYearOffset(entryYear, eventYearValue) {
  const entry = finiteYear(entryYear);
  const event = finiteYear(eventYearValue);
  if (entry == null || event == null) return "距入口年份未定";
  const offset = event - entry;
  if (offset === 0) return "同年";
  return `${offset > 0 ? "+" : ""}${offset}年`;
}

/**
 * 计算事件年份与入口基准年份的整数差值。
 * @param {number|null} entryYear 入口基准年份
 * @param {number|null} eventYearValue 事件发生年份
 * @returns {number|null} 年份差值或 `null`
 */
export function yearOffset(entryYear, eventYearValue) {
  const entry = finiteYear(entryYear);
  const event = finiteYear(eventYearValue);
  return entry == null || event == null ? null : event - entry;
}

/**
 * 构造沿革视图当前选中事件或区间相对于入口年份的比较摘要。
 * @param {object|null} selectedItem 选中的沿革项
 * @param {number|null} entryYear 入口基准年份
 * @returns {object|null} 年份比较信息对象
 */
export function evolutionSelectionComparison(selectedItem, entryYear) {
  if (!selectedItem?.item) return null;
  if (selectedItem.kind === "timepoint" || selectedItem.kind === "composite-event") {
    const year = eventYear(selectedItem.item);
    return {
      kind: "timepoint",
      year,
      offset: yearOffset(entryYear, year),
      label: formatYearOffset(entryYear, year),
    };
  }
  if (selectedItem.kind !== "relation") return null;
  const endpoints = [
    ...(selectedItem.item.sourcePoints || []).map((point) => ({ ...point, role: "source" })),
    ...(selectedItem.item.targetPoints || []).map((point) => ({ ...point, role: "target" })),
  ].map((point) => {
    const year = eventYear(point);
    return {
      role: point.role,
      entityId: normalizeId(point.entityId),
      timepointId: normalizeId(point.timepointId),
      year,
      offset: yearOffset(entryYear, year),
      label: formatYearOffset(entryYear, year),
    };
  });
  return { kind: "relation", endpoints };
}

/**
 * 筛选与指定官职及演变时间点关联的编制归属边列表。
 * @param {{ officialId: number|string, timepointId?: number|string, staffEdges?: Array<object>, snapshotStaffEdges?: Array<object> }} options 查询条件与边集
 * @returns {Array<object>} 匹配的编制边数组
 */
export function staffEdgesForEvolutionTimepoint({
  officialId,
  timepointId,
  staffEdges = [],
  snapshotStaffEdges = [],
}) {
  const normalizedOfficialId = normalizeId(officialId);
  const normalizedTimepointId = normalizeId(timepointId);
  const activeEdges = snapshotStaffEdges.filter((edge) => (
    normalizeId(edge.official ?? edge.official_id) === normalizedOfficialId
  ));
  const directInstitutionIds = new Set(
    staffEdges
      .filter((edge) => (
        normalizeId(edge.official ?? edge.official_id) === normalizedOfficialId
        && (edge.states || []).some((state) => (
          normalizeId(state.object_timepoint_id ?? state.objectTimepointId)
            === normalizedTimepointId
        ))
      ))
      .map((edge) => normalizeId(edge.org ?? edge.institution))
      .filter((id) => id != null),
  );
  if (!directInstitutionIds.size) return activeEdges;
  return activeEdges.filter((edge) => (
    directInstitutionIds.has(normalizeId(edge.org ?? edge.institution))
  ));
}

/**
 * 解析从官职或机构沿革上下文返回层级视图时的全部候选承载机构上下文。
 * @param {object} options 目标实体 ID、实体表、层级边、编制边与当前存续集合
 * @returns {Array<object>} 候选返回机构上下文列表
 */
export function resolveHierarchyReturnContexts({
  entityId,
  entities = [],
  hierarchyEdges = [],
  staffEdges = [],
  activeEntityIds = null,
}) {
  const entityMap = entities instanceof Map
    ? entities
    : new Map(entities.map((entity) => [normalizeId(entity.id), entity]));
  const requestedId = normalizeId(entityId);
  const requested = entityMap.get(requestedId) || null;
  if (!requested) return [];

  const institutions = requested.type === "机构"
    ? [requested]
    : staffEdges
      .filter((edge) => (
      normalizeId(edge.official) === requestedId
      || normalizeId(edge.official_id) === requestedId
      ))
      .map((edge) => entityMap.get(normalizeId(edge.org ?? edge.institution)) || null)
      .filter(Boolean);
  const uniqueInstitutions = [...new Map(
    institutions.map((institution) => [normalizeId(institution.id), institution]),
  ).values()];

  return uniqueInstitutions.map((institution) => {
    const context = resolveHierarchyContext(institution.id, hierarchyEdges, entityMap);
    const active = activeEntityIds == null
      ? true
      : activeEntityIds instanceof Set
        ? activeEntityIds.has(institution.id)
        : activeEntityIds.includes(institution.id);
    return {
      requestedEntityId: requested.id,
      institutionId: institution.id,
      institutionTitle: institution.title || "",
      rootId: context.root?.id ?? institution.id,
      path: context.path,
      active,
    };
  });
}

/**
 * 当唯一确定单个承载机构时返回该层级返回上下文，否则返回 `null`。
 * @param {object} options 同 `resolveHierarchyReturnContexts` 参数
 * @returns {object|null} 唯一返回上下文或 `null`
 */
export function resolveHierarchyReturnContext(options) {
  const contexts = resolveHierarchyReturnContexts(options);
  return contexts.length === 1 ? contexts[0] : null;
}

/**
 * 机构沿革图（`institution-evolution`）事件焦点详情提取模块：按原始纪年匹配相关引文分句并合并职官端与本机构端时间点记载。
 */

/**
 * 从词条长原文中优先截取包含目标年号纪年的分句，未命中时回退至全文。
 * @param {string} text 原始记载文本
 * @param {string} rawTime 原始帝号年号纪年字符串
 * @returns {string} 匹配的相关引文片段
 */
function relevantQuotation(text, rawTime) {
  const key = /([\u4e00-\u9fff]{2}(?:元|[〇一二三四五六七八九十]+)年)/.exec(String(rawTime || "").replace(/^[北南]宋/, ""))?.[1];
  const clauses = (String(text || "").match(/[^。；]+[。；]?/g) || []).map((item) => item.replace(/^[①-⑳\s]+/, "").trim()).filter(Boolean);
  const picked = key ? clauses.filter((item) => item.includes(key)) : [];
  const kept = picked.length ? picked : clauses;
  const bare = (item) => item.replace(/（[^）]*）|\([^)]*\)/g, "").replace(/[，。；、：“”\s]/g, "");
  // 另一句包含本句且更完整（正文更长，或正文相同而带出处），或与前面某句完全相同，本句即删
  const covers = (other, item) => bare(other).includes(bare(item))
    && (bare(other).length > bare(item).length || other.length > item.length);
  return kept.filter((item, index) => !kept.some((other, j) => j !== index && (covers(other, item) || (other === item && j < index))))
    .join("").replace(/；$/, "。");
}

/**
 * 构建沿革图选中事件图标在宿主左栏详情区展示的时间点与引文列表载荷。
 * @param {{ data: object, focus: object, selectedId: number, entityMap: Map<number, object> }} params 数据集与事件焦点上下文
 * @returns {object|null} 事件详情展示载荷
 */
export function evolutionEventDetailPayload({ data, focus, selectedId, entityMap }) {
  if (!focus || selectedId !== focus.entityId) return null;
  const entity = entityMap.get(focus.entityId);
  // 职官一方的记载是图标本身所记的事，排在前面；本机构同日的记载随后
  const points = [
    ...(focus.others || []).map((item) => ({ ...(data.timepoints?.[String(item.owner)] || []).find((point) => String(point.id) === String(item.id)), owner: item.owner }))
      .filter((point) => point.id != null),
    ...(data.timepoints?.[String(focus.entityId)] || []).filter((point) => focus.ids.includes(Number(point.id))),
  ].filter((point) => !focus.primary?.length || focus.primary.includes(String(point.id)));
  if (!entity || !points.length) return null;
  const effects = { activate: "启用（存续开始）", deactivate: "罢废（存续结束）", preserve: "普通记载（延续）", ignore: "拟议未行" };
  // 几条记载常引同一段原文：已列过的不再重复
  const shown = new Set();
  const fresh = (text) => (shown.has(text) ? false : (shown.add(text), true));
  const sections = points.flatMap((point) => {
    const evidence = evidenceLinesForKeys(data, [`T${point.id}`], point.quotation || "");
    const quotation = evidence.quotation.startsWith("当前记录没有") ? evidence.quotation
      : relevantQuotation(evidence.quotation, point.raw_time || point.time);
    const evidenceFresh = fresh(quotation);
    // 草稿里新建的关系与时间点编号是“tmp:…”字符串，按字符串比对
    const relations = (data.timelineRelations || []).filter((row) => String(row.subject_id ?? row.source_timepoint_id) === String(point.id)
      || String(row.object_id ?? row.target_timepoint_id) === String(point.id));
    const relationText = relations.map((row) => {
      // 两端机构：演变关系自带两端；其余按端点时间点所属的机构查
      const change = (data.changeRelations || []).find((item) => String(item.id) === String(row.id));
      const ends = (change ? [change.source, change.target] : [timepointOwner(data, row.subject_id), timepointOwner(data, row.object_id)])
        .map((id) => entityMap.get(Number(id))?.title || "未载");
      const quota = row.staff_quota != null && row.staff_quota !== "" ? `（${row.staff_quota}员）` : "";
      const kind = row.relation_subtype || change?.relation_subtype || String(change?.display_relation_type || row.relation_type).replace(/（[^）]*）/g, "");
      return `${kind}：${ends.join(" → ")}${quota}`;
    }).join("；");
    return [
      { label: point.owner ? `${entityMap.get(point.owner)?.title || ""}记载：` : "记载：", value: `${point.raw_time || point.time || "年月未载"}　${String(point.event || "未载事件").trim()}` },
      { label: "类型：", value: `${CONTRACT_EVENT_LABELS[point.event_type] || "记载"}；${effects[point.lifecycle_effect] || "普通记载（延续）"}` },
      ...(relationText ? [{ label: "牵涉关系：", value: relationText }] : []),
      ...(evidenceFresh ? [{ label: "原文：", value: quotation }, { label: "出处：", value: evidence.source }]
        : [{ label: "原文：", value: "同上（见前条原文）" }]),
    ];
  });
  return { title: `${entity.title}的记载`, year: points.map((point) => point.raw_time || point.time).filter(Boolean).join("、") || "年月未载",
    yearBelowTitle: true, sections };
}
