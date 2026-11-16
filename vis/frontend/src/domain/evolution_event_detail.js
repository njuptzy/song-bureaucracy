/**
 * 机构沿革图（`institution-evolution`）事件焦点详情提取模块：按原始纪年匹配相关引文分句并合并职官端与本机构端时间点记载。
 */
import { evidenceLinesForKeys } from './relation_evidence.js';
import { timepointOwner } from '../views/evolution/event_evidence.js';
import { CONTRACT_EVENT_LABELS } from './event_timeline.js';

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
