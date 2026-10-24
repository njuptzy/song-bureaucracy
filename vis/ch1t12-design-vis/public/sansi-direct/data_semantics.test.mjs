import test from "node:test";
import assert from "node:assert/strict";
import { classifyRelationEvidence, relationKind, relationLabel, isMerge, isSplit, isIdentity, temporalMoment, relationTemporalBasis, intervalTimeLabel, intervalExitLabel } from "./data_semantics.js";
import { correctDirectData } from "../../scripts/build_sansi_direct_semantics.mjs";

const point = (id, entity, year, time, event, type = "record", effect = "preserve") => ({ id, entity_id: entity, time, raw_time: time, event, event_type: type, lifecycle_effect: effect, time_type: year == null ? "undated" : "exact", year_start: year, year_end: year, month: null, day: null, quotation: "原始证据" });
const relation = (sourcePoint, targetPoint, quotation) => ({ id: 1, sourcePoint, targetPoint, quotation, citations: [], sourceTitle: "甲院", targetTitle: "乙院" });

test("关系按当次原文分类，record/restore 端点仍能表达并入或复分", () => {
  const incorporated = classifyRelationEvidence(relation(point(1, 1, 1001, "北宋咸平四年", "并入修造案", "incorporate", "deactivate"), point(2, 2, 1001, "北宋咸平四年", "兼并竹木案"), "咸平四年，竹木案并入修造案。"));
  assert.equal(incorporated.kind, "incorporate");
  const split = classifyRelationEvidence(relation(point(1, 1, 989, "北宋端拱后", "废罢，复分为马军、步军粮料院", "split", "deactivate"), point(2, 2, 989, "北宋端拱后", "由马步军粮料院复分", "restore", "activate"), "太平兴国八年合为一院。端拱后又一分为二院。"));
  assert.equal(split.kind, "split");
});

test("同条长引文的其他年份合并不能覆盖当次分拆", () => {
  const result = classifyRelationEvidence(relation(point(1, 1, 980, "北宋太平兴国五年", "一分为诸司、马军、步军三院", "split"), point(2, 2, 980, "北宋太平兴国五年", "由粮料院分出"), "太平兴国五年粮料院一分为三院。太平兴国八年合马军、步军粮料院为马步军粮料院。"));
  assert.equal(result.kind, "split");
  assert.equal(result.passages.length, 1);
  assert.match(result.passages[0], /五年/);
  const otherYearOnly = classifyRelationEvidence(relation(point(1, 1, 1001, "北宋咸平四年", "合并为乙院", "merge"), point(2, 2, 1001, "北宋咸平四年", "接收甲院"), "太平兴国八年合甲院、丙院为乙院。"));
  assert.equal(otherYearOnly.kind, "unclassified");
});

test("后继 event_type 不能单独分类；任官记录不能证明制度分拆", () => {
  const a = point(1, 1, 1016, "北宋大中祥符九年", "三部勾院复分（据 CBDB 任官记录定在大中祥符九年前后）", "split", "deactivate");
  const b = point(2, 2, 1016, "北宋大中祥符九年", a.event, "split", "activate");
  assert.equal(classifyRelationEvidence(relation(a, b, "CBDB 任官记录：甲某1014–1015，乙某1016。" )).kind, "unclassified");
  assert.equal(relationTemporalBasis(a, b).status, "inferred");
  assert.equal(relationKind({ kind: "split" }), "unclassified");
});

test("改置接收机构不会因第三方并入而误判为合并", () => {
  const a = point(1, 1, 1072, "北宋熙宁五年七月五日", "榷货务并入后改为东务上界", "incorporate");
  const b = point(2, 2, 1072, "北宋熙宁五年七月五日", "由在京市易务改置", "reorganize");
  const result = classifyRelationEvidence(relation(a, b, "熙宁五年七月五日，榷货务并入在京市易务，于是以市易务为上界、榷货务为下界。"));
  assert.equal(result.kind, "reorganize");
});

test("两端时间分别保留，模糊锚点不能标为同步精确事件", () => {
  const a = point(1, 1, 960, "宋初", "原始记载");
  const b = point(2, 2, 977, "太平兴国二年", "一分为二");
  assert.equal(relationTemporalBasis(a, b).status, "asynchronous");
  a.time_type = "range";
  assert.equal(relationTemporalBasis(a, b).status, "anchored");
  a.year_start = null;
  assert.equal(temporalMoment(a), null);
  assert.equal(relationTemporalBasis(a, b).sameTime, false);
});

function fixture({ unknown = false, terminal = false } = {}) {
  const child = point(11, 1, unknown ? null : 980, unknown ? "北宋（先隶甲司）" : "北宋太平兴国五年", "隶甲司");
  const parent = point(10, 10, unknown ? null : 980, child.time, "领子院");
  const laterChild = point(12, 1, null, "北宋（后隶乙司）", "改隶乙司", "affiliation_change");
  const laterParent = point(20, 20, null, laterChild.time, "领子院");
  const end = point(13, 1, 1082, "北宋元丰五年", "罢子院", "abolish", "deactivate");
  const allPoints = [child, parent, ...(unknown ? [laterChild, laterParent] : []), ...(terminal ? [end] : [])];
  const spans = unknown ? [
    { start: 960, end: 1073.77, startLabel: "宋初", endLabel: "熙宁六年十月二日", parents: [10], parentTitles: ["甲司"], attested: [child.time], exit: { kind: "移出", to: [{ id: 20, title: "乙司" }] } },
    { start: 1073.77, end: 1082, startLabel: "熙宁六年十月二日", endLabel: "元丰改制", parents: [20], parentTitles: ["乙司"], attested: [laterChild.time], exit: null },
  ] : [{ start: 980, end: 1082, startLabel: child.time, endLabel: "元丰五年", parents: [10], exit: { kind: "撤", to: [] } }];
  const core = { entities: [{ id: 1, title: "子院" }, { id: 10, title: "甲司" }, { id: 20, title: "乙司" }], timepoints: {} };
  for (const p of allPoints) (core.timepoints[p.entity_id] ||= []).push(p);
  const direct = { meta: { range: [960, 1083] }, roots: [10], orgs: [{ id: 1, title: "子院", ...(unknown ? { undated: true } : {}), intervals: spans, events: unknown ? [] : [{ id: 11, moment: 980 }], undatedEvents: unknown ? [{ id: 11, moment: null }, { id: 12, moment: null }] : [] }], staff: [], links: [] };
  const citations = Array.from({ length: 4 }, (_, i) => ({ id: 40 + i, target_table: "Timepoints", target_id: 11, quotation: `原文${i}`, citation: `出处${i}` }));
  const evidence = { timepoints: allPoints, relations: [{ id: 100, subject_id: 10, object_id: 11, relation_type: "上下级机构", quotation: "隶甲司" }, ...(unknown ? [{ id: 101, subject_id: 20, object_id: 12, relation_type: "上下级机构", quotation: "后隶乙司" }] : [])], citations: { T11: citations, R100: [{ id: 90, quotation: "关系原文", citation: "关系出处" }] }, buildRecords: {} };
  return { direct, core, evidence };
}

test("无自身 deactivate 的显示退出不是废止，引用不截断，重复构建稳定", () => {
  const { direct, core, evidence } = fixture();
  const out = correctDirectData(direct, core, evidence);
  assert.equal(out.orgs[0].intervals[0].exit.semanticKind, "scope_exit");
  assert.equal(out.orgs[0].events[0].quotes.length, 4);
  assert.equal(out.relationEvidence.R100.quotation, "隶甲司");
  assert.equal(out.relationEvidence.R100.citations[0].quotation, "关系原文");
  assert.deepEqual(correctDirectData(out, core, evidence), out);
  assert.equal(direct.orgs[0].intervals[0].exit.kind, "撤");
});

test("只有本机构自身废止记录能显示撤销", () => {
  const { direct, core, evidence } = fixture({ terminal: true });
  const out = correctDirectData(direct, core, evidence);
  assert.equal(out.orgs[0].intervals[0].exit.semanticKind, "abolish");
  assert.deepEqual(out.orgs[0].intervals[0].exit.evidenceIds, ["T13"]);
});

test("deactivate 但未明确abolish的名称/设置终止不改称撤销", () => {
  const { direct, core, evidence } = fixture({ terminal: true });
  // core and DB share this fixture point, just as a fresh consistent snapshot would.
  const end = evidence.timepoints.find((entry) => entry.id === 13);
  end.event_type = "rename";
  end.event = "复为其他名称，承接关系尚待核对";
  const out = correctDirectData(direct, core, evidence);
  assert.equal(out.orgs[0].intervals[0].exit.semanticKind, "lifecycle_end");
  assert.doesNotMatch(intervalExitLabel(out.orgs[0].intervals[0]), /撤销/);
});

test("未知先后隶属合为无切缝显示段，不合并成同时分隶", () => {
  const { direct, core, evidence } = fixture({ unknown: true });
  const out = correctDirectData(direct, core, evidence);
  const org = out.orgs[0];
  assert.equal(org.intervals.length, 1);
  const span = org.intervals[0];
  assert.deepEqual(span.parents, []);
  assert.deepEqual(span.displayParents, [10, 20]);
  assert.equal(span.affiliationRecords.length, 2);
  assert.equal(span.exit, null);
  assert.equal(span.startAttested, false);
  assert.match(intervalTimeLabel(span), /年月未定/);
  assert.doesNotMatch(intervalTimeLabel(span), /1073|十月二日/);
  assert.equal(org.sourceDisplaySpans.length, 2);
});

test("同一机构不同终止方式的标签不混称撤销", () => {
  for (const kind of ["merge", "incorporate", "split", "duty_transfer", "lifecycle_end"]) assert.doesNotMatch(intervalExitLabel({ semanticKind: kind }), /撤销/);
  assert.equal(isMerge({ semanticKind: "incorporate" }), true);
  assert.equal(isSplit({ semanticKind: "split" }), true);
  assert.equal(isIdentity({ semanticKind: "reorganize" }), false);
  assert.equal(relationLabel({ semanticKind: "duty_transfer" }), "职掌移交");
});

test("core 与实际库证据不一致时拒绝生成", () => {
  const { direct, core, evidence } = fixture();
  const changed = structuredClone(evidence);
  changed.timepoints[0].event = "新记录";
  assert.throws(() => correctDirectData(direct, core, changed), /不一致/);
});

test("三部勾院 T15845–48 的1016推定边界不会因规范化exact变成史料确年", () => {
  // 当前主库这四条记录的实际 ID、纪年、事件及生命周期作用。
  const event = "三部勾院复分（复分时间辞典未载，据 CBDB 任官记录定在大中祥符九年前后）";
  const rows = [[15845, 543, "三司盐铁勾院", "activate"], [15846, 545, "三司度支勾院", "activate"], [15847, 547, "三司户部勾院", "activate"], [15848, 411, "三司勾院", "deactivate"]];
  const allPoints = rows.map(([id, entityId, , effect]) => point(id, entityId, 1016, "北宋大中祥符九年", event, "split", effect));
  const core = { entities: rows.map(([, id, title]) => ({ id, title })), timepoints: Object.fromEntries(allPoints.map((p) => [p.entity_id, [p]])) };
  const direct = { meta: { range: [960, 1083] }, roots: [], staff: [], links: [], orgs: rows.map(([id, entityId, title, effect]) => ({
    id: entityId, title, events: [{ id, moment: 1016 }], undatedEvents: [],
    intervals: [{ start: effect === "activate" ? 1016 : 1003, end: effect === "activate" ? 1074 : 1016,
      startLabel: effect === "activate" ? "大中祥符九年" : "咸平六年", endLabel: effect === "activate" ? "熙宁七年" : "大中祥符九年",
      parents: [], exit: effect === "deactivate" ? { kind: "撤", to: [] } : null }],
  })) };
  const out = correctDirectData(direct, core, { timepoints: allPoints, relations: [], citations: {}, buildRecords: {} });
  for (const id of [543, 545, 547]) {
    const span = out.orgs.find((org) => org.id === id).intervals[0];
    assert.equal(span.startTemporalStatus, "inferred");
    assert.equal(span.startAttested, false);
    assert.match(intervalTimeLabel(span), /大中祥符九年（推定）/);
  }
  const ending = out.orgs.find((org) => org.id === 411).intervals[0];
  assert.equal(ending.endTemporalStatus, "inferred");
  assert.equal(ending.endAttested, false);
  assert.match(intervalTimeLabel(ending), /大中祥符九年（推定）/);
  assert.match(intervalExitLabel(ending), /推定/);
  assert.equal(out.orgs.length, 4);
});
