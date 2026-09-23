import { EVIDENCE_VERDICT_META } from "./evidence_review.js";

/** 核验字段的中文名与展示顺序，供单条引文与整条记录共用。 */
export const REVIEW_FIELD_LABELS = Object.freeze({
  entity_id: "事件主体",
  lane: "泳道",
  event_type: "事件类型",
  time_type: "时间类型",
  event_time: "时间值",
  relation_type: "关系类型",
  source_entity_id: "来源实体",
  target_entity_id: "目标实体",
  staff_type: "人员类型",
  staff_quota: "员额",
});

export function reviewFieldNames(timelineEvent) {
  if (!timelineEvent) return [];
  const fields = ["entity_id", "lane", "event_type", "time_type", "event_time"];
  if (timelineEvent.relation_type || timelineEvent.source_entity_id || timelineEvent.target_entity_id) {
    fields.push("relation_type", "source_entity_id", "target_entity_id");
  }
  if (timelineEvent.lane === "staff" || timelineEvent.staff_type != null || timelineEvent.staff_quota != null) {
    fields.push("staff_type", "staff_quota");
  }
  return fields;
}

// 冲突 > 支持 > 证据不足 > 无关：一条引文直接冲突就按冲突提示，否则以已有支持为准。
const VERDICT_RANK = Object.freeze({ contradicted: 4, supported: 3, not_supported: 2, irrelevant: 1 });
const VERDICT_STATUS = Object.freeze({ supported: "通过", not_supported: "证据不足", contradicted: "冲突", irrelevant: "无关" });

/**
 * 把同一记录的多条引文核验合并成一张矩阵：每个字段取结论最强的那条引文，
 * 其余引文的理由与片段一并保留，便于逐条追溯。
 */
export function mergeCitationChecks(fieldNames, entries) {
  const list = (entries || []).filter((entry) => entry && entry.state);
  const fields = {};
  for (const key of fieldNames || []) {
    const contributions = [];
    let failure = "";
    let loading = false;
    for (const entry of list) {
      const state = entry.state;
      if (state.status === "loading") loading = true;
      const result = state.checks?.[key];
      const error = state.field_errors?.[key];
      if (result?.verdict) {
        contributions.push({
          citationId: entry.citationId,
          citation: entry.citation?.citation || "",
          quotation: entry.citation?.quotation || "",
          verdict: result.verdict,
          reason: result.reason || "",
          suggestion: result.suggestion || "",
          quotations: result.concise_quotations || [],
        });
      } else if (error && !failure) {
        failure = error;
      } else if (!result && state.status === "error" && !failure) {
        failure = state.message || "引文核验失败";
      }
    }
    contributions.sort((first, second) => (VERDICT_RANK[second.verdict] || 0) - (VERDICT_RANK[first.verdict] || 0));
    const primary = contributions[0] || null;
    const meta = EVIDENCE_VERDICT_META[primary?.verdict];
    fields[key] = {
      key,
      label: REVIEW_FIELD_LABELS[key] || key,
      status: primary ? VERDICT_STATUS[primary.verdict] || primary.verdict : failure ? "核验失败" : loading ? "核验中" : "未核验",
      verdict: primary?.verdict || "",
      marker: meta?.marker || "",
      symbol: meta?.symbol || "·",
      primary,
      contributions,
      failure,
    };
  }
  const reviewed = list.filter((entry) => entry.state.status === "complete").length;
  return { fields, reviewed, total: list.length };
}
