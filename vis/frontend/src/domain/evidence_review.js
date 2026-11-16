/**
 * 引文证据模型核验客户端与结果解析工具：请求模型核验意见、提取引文/辞典高亮摘句并区分已核验与草稿改动待重核状态（核验仅为模型意见，不自动改库）。
 */
export const EVIDENCE_VERDICT_META = {
  supported: { marker: "green", symbol: "✓", label: "本条引文支持该事件", excerptLabel: "支持片段：" },
  not_supported: { marker: "amber", symbol: "!", label: "本条引文相关，但证据不足", excerptLabel: "相关片段：" },
  contradicted: { marker: "red", symbol: "×", label: "本条引文与该事件冲突", excerptLabel: "冲突片段：" },
  irrelevant: { marker: "critical", symbol: "×", label: "本条引文与该事件完全无关（高风险）", excerptLabel: "" },
};

/**
 * 结合时间点 ID、引用行 ID 与证据文本 FNV-1a 哈希生成核验状态唯一缓存键。
 * @param {number|string} timepointId 时间点或事件 ID
 * @param {number|string} citationRowId 引用表行 ID
 * @param {string} [evidenceText=''] 当前证据与字段签名文本
 * @returns {string} 核验缓存键
 */
export function evidenceReviewKey(timepointId, citationRowId, evidenceText = "") {
  let hash = 2166136261;
  for (const character of String(evidenceText)) {
    hash ^= character.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return `${Number(timepointId)}:${Number(citationRowId)}:${(hash >>> 0).toString(16)}`;
}

/**
 * 从模型核验结果中提取真实存在于逐字引文内的精简关键句列表。
 * @param {object|null} result 模型核验返回对象
 * @param {string} [quotation=''] 原始逐字引文
 * @returns {string[]} 可高亮的引文子串列表
 */
export function evidenceReviewQuotationHighlights(result, quotation = "") {
  if (!result) return [];
  const source = String(quotation || "");
  const spans = [
    ...(result.verdict === "irrelevant" ? [] : result.concise_quotations || []),
    ...Object.values(result.checks || {}).flatMap((check) => (
      check?.verdict === "irrelevant" ? [] : check?.concise_quotations || []
    )),
  ];
  return [...new Set(spans)]
    .map((span) => String(span || "").trim())
    .filter((span) => span && source.includes(span));
}

/**
 * 从模型核验结果中提取真实存在于辞典原文内的对应句段列表。
 * @param {object|null} result 模型核验返回对象
 * @param {string} [dictionaryOriginal=''] 辞典原文全文
 * @returns {string[]} 可高亮的辞典原文子串列表
 */
export function evidenceReviewDictionaryHighlights(result, dictionaryOriginal = "") {
  if (!result) return [];
  const source = String(dictionaryOriginal || "");
  return [...new Set(result.dictionary_quotations || [])]
    .map((span) => String(span || "").trim())
    .filter((span) => span && source.includes(span));
}

/**
 * 将模型核验结论、逐字段判定与修改建议转换为详情面板可渲染的结构化分节列表。
 * @param {object|null} result 模型核验状态或结论对象
 * @returns {Array<object>} 核验意见展示分节数组
 */
export function evidenceReviewSections(result) {
  if (!result) return [];
  if (result.status === "loading") {
    return [{ label: "核验状态：", value: "正在核验本条引文…", reviewTone: "neutral" }];
  }
  if (result.status === "error") {
    return [
      { label: "核验状态：", value: "核验未完成", reviewTone: "neutral" },
      { label: "提示：", value: "当前无法取得有效核验结果，请重试。" },
    ];
  }
  const meta = EVIDENCE_VERDICT_META[result.verdict];
  if (!meta) return [];
  const sections = [{
    label: "核验结论：",
    value: `${meta.symbol} ${meta.label}`,
    reviewTone: meta.marker,
  }];
  for (const quotation of result.concise_quotations || []) {
    sections.push({ label: meta.excerptLabel, value: quotation, reviewTone: meta.marker });
  }
  sections.push({ label: "事件判断理由：", value: result.reason });
  if (result.suggestion) {
    sections.push({ label: "事件修改建议：", value: result.suggestion, reviewTone: meta.marker });
  }
  const checkLabels = {
    event_type: "事件类型",
    time_type: "时间类型",
    lifecycle_effect: "机构状态",
  };
  for (const [key, check] of Object.entries(result.checks || {})) {
    const checkMeta = EVIDENCE_VERDICT_META[check?.verdict];
    if (!checkMeta) continue;
    sections.push({
      label: `${checkLabels[key] || key}核验：`,
      value: `${checkMeta.symbol} ${checkMeta.label}`,
      reviewTone: checkMeta.marker,
    });
    for (const quotation of check.concise_quotations || []) {
      sections.push({
        label: `${checkLabels[key] || key}相关片段：`,
        value: quotation,
        reviewTone: checkMeta.marker,
      });
    }
    sections.push({
      label: `${checkLabels[key] || key}判断理由：`,
      value: check.reason,
    });
    sections.push({
      label: `${checkLabels[key] || key}修改建议：`,
      value: check.suggestion,
      reviewTone: checkMeta.marker,
    });
  }
  return sections;
}

/**
 * 携带界面当前字段值（含未提交草稿）向后端发起单条引用证据模型核验请求。
 * @param {number|string} timepointId 时间点或时间线事件 ID
 * @param {number|string} citationRowId 引用记录 ID
 * @param {AbortSignal} [signal] 中断信号
 * @param {boolean} [timeline=false] 是否为 `TimelineEvents` 记录
 * @param {object|null} [fields=null] 当前界面字段覆盖值
 * @returns {Promise<object>} 核验结果对象
 */
export async function requestEvidenceReview(timepointId, citationRowId, signal, timeline = false, fields = null) {
  // 带上界面上的当前字段值（含未提交修订），服务端只允许它覆盖被核验字段，
  // 引文与词条原文仍从库里重读。
  const body = {
    [timeline ? "timeline_event_id" : "timepoint_id"]: Number(timepointId),
    citation_row_id: Number(citationRowId),
    ...(timeline && fields && typeof fields === "object" ? { fields } : {}),
  };
  const response = await fetch(timeline ? "/api/timeline-evidence-review" : "/api/evidence-review", {
    method: "POST",
    cache: "no-store",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    // 统一为用户可重试的中性错误，不泄露上游响应。
  }
  if (!response.ok) {
    const error = new Error(payload.error || "引文核验暂时无法完成");
    error.code = payload.code || "service_unavailable";
    error.retryable = payload.retryable !== false;
    throw error;
  }
  return payload;
}

/**
 * 只读查询后端已缓存的模型证据核验结果（绝不触发新模型调用）。
 * @param {number|string} timepointId 时间点或时间线事件 ID
 * @param {number|string} citationRowId 引用记录 ID
 * @param {AbortSignal} [signal] 中断信号
 * @param {boolean} [timeline=false] 是否为 `TimelineEvents` 记录
 * @param {object|null} [fields=null] 当前界面字段值（用于比对缓存是否过期）
 * @returns {Promise<object|null>} 命中的缓存核验结果或 `null`
 */
export async function requestCachedEvidenceReview(timepointId, citationRowId, signal, timeline = false, fields = null) {
  const query = new URLSearchParams({
    [timeline ? "timeline_event_id" : "timepoint_id"]: String(Number(timepointId)),
    citation_row_id: String(Number(citationRowId)),
  });
  // 带上界面当前字段值，否则未提交修订时读回的是正式库字段的旧结论，会被判成“不适用于当前记录”。
  if (timeline && fields && typeof fields === "object") {
    query.set("fields", JSON.stringify(fields));
  }
  const response = await fetch(`${timeline ? "/api/timeline-evidence-review" : "/api/evidence-review"}?${query}`, {
    method: "GET",
    cache: "no-store",
    signal,
  });
  if (response.status === 404) return null;
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    // 读取失败不触发模型，也不覆盖当前界面。
  }
  if (!response.ok) return null;
  return payload;
}

// 沿用原详情页的出处、引文、校勘说明联合去重规则。
/**
 * 按出处、引文与批注内容对引用记录数组去重并合并关联目标键。
 * @param {Array<object>} [citations=[]] 原始引用记录数组
 * @returns {Array<object>} 去重后的引用记录列表
 */
export function uniqueEvidenceCitations(citations = []) {
  const positions = new Map();
  const rows = [];
  for (const item of citations) {
    const identity = [item.citation, item.quotation, item.note].filter(Boolean).join(":") || item.id;
    if (!positions.has(identity)) {
      positions.set(identity, rows.length);
      rows.push(item);
    } else {
      const position = positions.get(identity);
      // 相同引文优先保留真实时间点引用，以保持核验接口的目标与引用配对。
      if (!rows[position].reviewTimepointId && item.reviewTimepointId) rows[position] = item;
    }
  }
  return rows;
}
/**
 * 根据核验加载态、错误态、字段改动部分失效态及结论返回核验按钮文案。
 * @param {object|null} state 当前核验状态对象
 * @returns {string} 按钮显示文案
 */
export function evidenceReviewButtonLabel(state) {
  if (state?.status === "loading") return "核验中…";
  if (state?.status === "error") return "重试";
  // 字段被改过后只沿用未改动字段的结论，改动字段仍需重核，按钮不能显示成“已核验”。
  if (state?.partial) return "核验改动字段";
  if (state?.verdict) return "已核验";
  return "引文核验";
}
