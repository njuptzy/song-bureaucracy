import assert from "node:assert/strict";
import test from "node:test";

import { mergeCitationChecks, reviewFieldNames } from "./evidence_merge.js";

test("字段清单按事件内容给出", () => {
  assert.deepEqual(reviewFieldNames({ event_type: "record" }), ["entity_id", "lane", "event_type", "time_type", "event_time"]);
  assert.deepEqual(
    reviewFieldNames({ relation_type: "编制隶属", source_entity_id: 1, target_entity_id: 2, lane: "staff" }),
    ["entity_id", "lane", "event_type", "time_type", "event_time", "relation_type", "source_entity_id", "target_entity_id", "staff_type", "staff_quota"],
  );
  assert.deepEqual(reviewFieldNames(null), []);
});

test("多条引文合并成一张矩阵：冲突优先，其余理由与片段保留", () => {
  const entries = [
    {
      citationId: 11,
      citation: { citation: "第125页三司条" },
      state: {
        status: "complete",
        checks: {
          lane: { verdict: "contradicted", reason: "应归 evolution", suggestion: "改为 evolution", concise_quotations: ["分三司为三部"] },
          time_type: { verdict: "supported", reason: "有明确年份", suggestion: "无需修改", concise_quotations: ["太平兴国八年"] },
        },
      },
    },
    {
      citationId: 12,
      citation: { citation: "第139页三司推勘院条" },
      state: {
        status: "complete",
        checks: { lane: { verdict: "supported", reason: "隶三司", suggestion: "无需修改", concise_quotations: ["隶三司"] } },
      },
    },
  ];
  const merged = mergeCitationChecks(["lane", "time_type", "staff_quota"], entries);
  assert.equal(merged.fields.lane.verdict, "contradicted");
  assert.equal(merged.fields.lane.status, "冲突");
  assert.equal(merged.fields.lane.contributions.length, 2);
  assert.equal(merged.fields.lane.primary.reason, "应归 evolution");
  assert.equal(merged.fields.time_type.status, "通过");
  assert.equal(merged.fields.staff_quota.status, "未核验");
  assert.deepEqual([merged.reviewed, merged.total], [2, 2]);
});

test("某条引文某字段失败时，矩阵显示核验失败并保留原因", () => {
  const merged = mergeCitationChecks(["staff_quota"], [{
    citationId: 1,
    citation: {},
    state: { status: "complete", checks: {}, field_errors: { staff_quota: "staff_quota：需要 1–3 条逐字片段" } },
  }]);
  assert.equal(merged.fields.staff_quota.status, "核验失败");
  assert.match(merged.fields.staff_quota.failure, /逐字片段/);
});

test("未开始核验时显示未核验", () => {
  const merged = mergeCitationChecks(["lane"], [{ citationId: 1, citation: {}, state: null }]);
  assert.equal(merged.fields.lane.status, "未核验");
  assert.equal(merged.fields.lane.symbol, "·");
});
