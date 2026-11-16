import test from "node:test";
import assert from "node:assert/strict";

import {
  uniqueEvidenceCitations,
  evidenceReviewButtonLabel,
  evidenceReviewDictionaryHighlights,
  evidenceReviewKey,
  evidenceReviewQuotationHighlights,
  evidenceReviewSections,
  requestCachedEvidenceReview,
  requestEvidenceReview,
} from "../../src/domain/evidence_review.js";

test("review key separates citation rows on one timepoint", () => {
  assert.notEqual(evidenceReviewKey(2, 3), evidenceReviewKey(2, 4));
});

test("supported result keeps each verbatim excerpt separate", () => {
  const sections = evidenceReviewSections({
    verdict: "supported",
    concise_quotations: ["甲", "乙"],
    reason: "两段共同支持。",
    suggestion: "无需修改。",
    checks: {
      event_type: { verdict: "supported", concise_quotations: ["置"], reason: "事件类型明确。", suggestion: "无需修改。" },
      time_type: { verdict: "supported", concise_quotations: ["年"], reason: "时间明确。", suggestion: "无需修改。" },
      lifecycle_effect: { verdict: "supported", concise_quotations: ["置"], reason: "存续明确。", suggestion: "无需修改。" },
    },
  });
  assert.deepEqual(sections.map((item) => item.label), [
    "核验结论：", "支持片段：", "支持片段：", "事件判断理由：", "事件修改建议：",
    "事件类型核验：", "事件类型相关片段：", "事件类型判断理由：", "事件类型修改建议：",
    "时间类型核验：", "时间类型相关片段：", "时间类型判断理由：", "时间类型修改建议：",
    "机构状态核验：", "机构状态相关片段：", "机构状态判断理由：", "机构状态修改建议：",
  ]);
  assert.equal(sections[0].reviewTone, "green");
  assert.equal(sections[1].reviewTone, "green");
});

test("all related verdicts highlight only exact excerpts inside the original quotation", () => {
  const result = {
    verdict: "supported",
    concise_quotations: ["甲司改隶乙司", "不在原文", "甲司改隶乙司"],
    checks: {
      event_type: { verdict: "supported", concise_quotations: ["改隶"] },
      time_type: { verdict: "supported", concise_quotations: ["某年"] },
      lifecycle_effect: { verdict: "supported", concise_quotations: ["改隶"] },
    },
  };
  assert.deepEqual(
    evidenceReviewQuotationHighlights(result, "某年，甲司改隶乙司。"),
    ["甲司改隶乙司", "改隶", "某年"],
  );
  assert.deepEqual(
    evidenceReviewQuotationHighlights({ ...result, verdict: "not_supported" }, "某年，甲司改隶乙司。"),
    ["甲司改隶乙司", "改隶", "某年"],
  );
  assert.deepEqual(
    evidenceReviewQuotationHighlights({ ...result, verdict: "contradicted" }, "某年，甲司改隶乙司。"),
    ["甲司改隶乙司", "改隶", "某年"],
  );
  assert.deepEqual(
    evidenceReviewQuotationHighlights({ ...result, verdict: "irrelevant" }, "某年，甲司改隶乙司。"),
    ["改隶", "某年"],
  );
});

test("dictionary highlights use model-selected semantic matches from dictionary original", () => {
  const original = "职源与沿革：南宋继续设置太常寺，但建炎三年至绍兴十年间不设主簿。";
  const result = {
    verdict: "supported",
    concise_quotations: ["南宋沿置，仅建炎三年至绍兴十年间省太常寺主簿不置"],
    dictionary_quotations: ["南宋继续设置太常寺，但建炎三年至绍兴十年间不设主簿", "不存在的片段"],
  };
  assert.deepEqual(
    evidenceReviewDictionaryHighlights(result, original),
    ["南宋继续设置太常寺，但建炎三年至绍兴十年间不设主簿"],
  );
});

test("evidence verdicts expose distinct severity and excerpt labels", () => {
  const insufficient = evidenceReviewSections({
    verdict: "not_supported", concise_quotations: ["只记甲司"], reason: "缺少改隶对象。", suggestion: "改为一般记载。",
  });
  assert.equal(insufficient[0].reviewTone, "amber");
  assert.equal(insufficient[1].label, "相关片段：");

  const contradicted = evidenceReviewSections({
    verdict: "contradicted", concise_quotations: ["仍隶甲司"], reason: "与改隶乙司冲突。", suggestion: "改为隶属变化。",
  });
  assert.equal(contradicted[0].reviewTone, "red");
  assert.equal(contradicted[1].label, "冲突片段：");

  const irrelevant = evidenceReviewSections({
    verdict: "irrelevant", concise_quotations: [], reason: "没有相关内容。", suggestion: "人工复核。",
  });
  assert.equal(irrelevant[0].reviewTone, "critical");
  assert.equal(irrelevant.length, 3);
});

test("runtime error is neutral rather than red evidence verdict", () => {
  const sections = evidenceReviewSections({ status: "error" });
  assert.equal(sections[0].reviewTone, "neutral");
  assert.match(sections[1].value, /重试/);
});

test("persistent review lookup restores a result without invoking model generation", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({
      verdict: "supported",
      concise_quotations: ["甲司改隶乙司"],
      reason: "支持。",
      suggestion: "无需修改。",
      checks: {
        event_type: { verdict: "supported", concise_quotations: ["改隶"], reason: "类型明确。", suggestion: "无需修改。" },
        time_type: { verdict: "supported", concise_quotations: ["某年"], reason: "明确。", suggestion: "无需修改。" },
        lifecycle_effect: { verdict: "supported", concise_quotations: ["改隶"], reason: "变化。", suggestion: "无需修改。" },
      },
      timepoint_id: 2,
      citation_row_id: 3,
      cached: true,
    }), { status: 200, headers: { "Content-Type": "application/json" } });
    const restored = await requestCachedEvidenceReview(2, 3);
    assert.equal(restored.cached, true);

    globalThis.fetch = async () => new Response("{}", { status: 404 });
    assert.equal(await requestCachedEvidenceReview(2, 4), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("旧版联合去重保留不同出处和不同校勘说明", () => {
  const rows = [
    {id:1,citation:"三司",quotation:"十月改名",note:""},
    {id:2,citation:"三司",quotation:"十月改名",note:""},
    {id:3,citation:"另一条",quotation:"十月改名",note:""},
    {id:4,citation:"三司",quotation:"十月改名",note:"存疑"},
  ];
  assert.deepEqual(uniqueEvidenceCitations(rows).map(row=>row.id),[1,3,4]);
});
test("共享核验按钮沿用旧版状态文案", () => {
  assert.equal(evidenceReviewButtonLabel(null),"引文核验");
  assert.equal(evidenceReviewButtonLabel({status:"loading"}),"核验中…");
  assert.equal(evidenceReviewButtonLabel({status:"error"}),"重试");
  assert.equal(evidenceReviewButtonLabel({verdict:"supported"}),"已核验");
});

test("关系引文先出现时去重仍保留时间点核验配对", () => {
  const rows = uniqueEvidenceCitations([
    {id:1842,citation:"三司",quotation:"十月改名",reviewTimepointId:null},
    {id:1816,citation:"三司",quotation:"十月改名",reviewTimepointId:791},
    {id:1840,citation:"三司",quotation:"十月改名",reviewTimepointId:806},
  ]);
  assert.equal(rows.length,1);
  assert.equal(rows[0].id,1816);
  assert.equal(rows[0].reviewTimepointId,791);
});

test("新事件核验请求使用独立接口和事件ID", async () => {
 const original=globalThis.fetch,calls=[];
 globalThis.fetch=async(url,options)=>{calls.push([url,options]);return {ok:true,status:200,json:async()=>({timeline_event_id:16397,citation_row_id:1842})};};
 try {
  await requestEvidenceReview(16397,1842,undefined,true);
  await requestCachedEvidenceReview(16397,1842,undefined,true);
  assert.equal(calls[0][0],'/api/timeline-evidence-review');
  assert.deepEqual(JSON.parse(calls[0][1].body),{timeline_event_id:16397,citation_row_id:1842});
  assert.match(calls[1][0],/timeline_event_id=16397/);
  assert.doesNotMatch(calls[1][0],/timepoint_id/);
 } finally {globalThis.fetch=original;}
});

test("字段改动后沿用旧结论时按钮提示重核改动字段", async () => {
  const { evidenceReviewButtonLabel } = await import("../../src/domain/evidence_review.js");
  assert.equal(evidenceReviewButtonLabel({ verdict: "supported" }), "已核验");
  assert.equal(evidenceReviewButtonLabel({ verdict: "supported", partial: true }), "核验改动字段");
  assert.equal(evidenceReviewButtonLabel({ status: "loading" }), "核验中…");
  assert.equal(evidenceReviewButtonLabel(null), "引文核验");
});
