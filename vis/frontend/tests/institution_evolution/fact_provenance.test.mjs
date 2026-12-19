import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDutyVeinFact,
  buildHierarchyRampFact,
  buildRenameSeamFact,
  buildRibbonFact,
  buildRuleMarkFact,
  buildStaffCapsuleFact,
  buildUndatedStaffFact,
} from "../../src/institution_evolution/track_view/fact_provenance.js";
import { quotationSources } from "../../src/domain/quote_locate.js";
import { extractFocusClaimIds, matchActiveContext } from "../../src/dictionary_verify/verify_model.js";
import { EVOLUTION_MESSAGES, createEvolutionChannel, sanitizeFact } from "../../src/views/evolution_host/use_evolution_host.js";
import { buildV3TimelineEvents } from "../../src/domain/timeline_v3.js";

const mockTm = {
  primaryRootId: 1,
  titleOf: (id) => ({ 1: "三司", 2: "总计司", 10: "三司推官", 11: "三司使", 12: "盐铁" }[Number(id)] || `#${id}`),
  labelOf: (t) => String(Math.floor(t)),
  evidence: {
    relationEvidence: {
      R62: {
        id: 62,
        source: 1,
        target: 2,
        sourceTime: { raw_time: "淳化四年十月" },
        citations: [{ id: 101, dict_entry_id: 982, citation: "《中国历代官制大辞典·宋代卷》#982《总计司》(p.126)", quotation: "淳化四年十月改三司为总计司", entryTitle: "总计司", page: 126, scope: "own" }],
      },
      R453: {
        id: 453,
        source: 1,
        target: 10,
        sourceTime: { raw_time: "太平兴国三年" },
        citations: [{ id: 102, dict_entry_id: 990, citation: "《中国历代官制大辞典·宋代卷》#990《三司推官》(p.127)", quotation: "太平兴国三年置三司推官五员", entryTitle: "三司推官", page: 127, scope: "own" }],
      },
      "DT:287:9:9:10": {
        id: "DT:287:9:9:10",
        source: 1,
        target: 12,
        citations: [{ id: 103, dict_entry_id: 978, citation: "《中国历代官制大辞典·宋代卷》#978《三司》(p.125)", quotation: "移交盐铁职掌", entryTitle: "三司", page: 125, scope: "event" }],
      },
    },
    citations: {
      DA1: [{ id: 201, dict_entry_id: 978, citation: "《中国历代官制大辞典·宋代卷》#978《三司》(p.125)", quotation: "掌全国财政收支大计", entryTitle: "三司", page: 125, scope: "own" }],
      "DT:287:9:9:10": [{ id: 103, dict_entry_id: 978, citation: "《中国历代官制大辞典·宋代卷》#978《三司》(p.125)", quotation: "移交盐铁职掌", entryTitle: "三司", page: 125, scope: "event" }],
    },
    atomicOperations: [
      {
        id: 315,
        relationId: 453,
        entityId: 1,
        sourceIds: [1],
        targetIds: [10],
        subtypeCode: "24b",
        subtypeLabel: "立定额",
        rawTime: "太平兴国三年(978)",
        timeType: "exact",
        yearStart: 978,
        yearEnd: 978,
        citations: [{ id: 102, dict_entry_id: 990, citation: "《中国历代官制大辞典·宋代卷》#990《三司推官》(p.127)", quotation: "太平兴国三年置三司推官五员", entryTitle: "三司推官", page: 127, scope: "own" }],
      },
    ],
  },
};

test("全部 7 类图元载荷拥有完全一致的键集合（统一 makeFact 契约）", () => {
  const fRule = buildRuleMarkFact(mockTm, { key: "24:978", code: 24, moment: 978, rule: { label: "员额变更" }, anchors: [{ id: 10, host: 1, domain: "staff" }], rows: mockTm.evidence.atomicOperations });
  const fStaff = buildStaffCapsuleFact(mockTm, { host: { id: 1 }, item: { org: 1, official: 10, title: "三司推官", evidenceRelationIds: [453] }, span: { start: 978, end: 1082, quota: "5", evidenceRelationIds: [453] } });
  const fDuty = buildDutyVeinFact(mockTm, { entityId: 1, lineageId: 1, start: 960, end: 1082, duty: { label: "掌全国财政收支大计", dutyAssignmentId: 1, dutyAssignmentIds: [1], citations: mockTm.evidence.citations.DA1 } });
  const fRename = buildRenameSeamFact(mockTm, { entityIdBefore: 1, entityIdAfter: 2, fromTitle: "三司", toTitle: "总计司", t: 993.8, label: "993.10", relationIds: [62] });
  const fRibbon = buildRibbonFact(mockTm, { tr: { sourceEntity: 1, targetEntity: 12, shape: "duty", linkIds: ["DT:287:9:9:10"], moment: 1003, label: "1003" } });
  const fRamp = buildHierarchyRampFact(mockTm, { lin: { id: 12, members: [12] }, fromParent: null, toParent: { id: 1, members: [1] }, joint: { a: { seg: { entityId: 12 } }, b: { t0: 993.38, seg: { entityId: 12, label: "盐铁" } }, rampEvidence: { relationIds: [62], atomicOpIds: [], stateIds: [], eventIds: [] } } });
  const fUndated = buildUndatedStaffFact(mockTm, { org: 1, orgTitle: "三司", official: 10, title: "三司推官", evidenceRelationIds: [453] });

  const keys = Object.keys(fRule).sort();
  for (const f of [fStaff, fDuty, fRename, fRibbon, fRamp, fUndated]) {
    assert.deepEqual(Object.keys(f).sort(), keys, `键集合必须一致: ${f.factKind}`);
  }
});

test("buildRuleMarkFact extracts V3 relationIds, atomicOpIds, and verbatim citations", () => {
  const fact = buildRuleMarkFact(mockTm, {
    key: "24:978",
    code: 24,
    moment: 978,
    rule: { label: "员额变更" },
    anchors: [{ id: 10, host: 1, domain: "staff" }],
    rows: mockTm.evidence.atomicOperations,
  });
  assert.equal(fact.factKind, "rule_mark");
  assert.equal(fact.subtypeCode, "24b");
  assert.deepEqual(fact.relationIds, [453]);
  assert.deepEqual(fact.atomicOpIds, [315]);
  assert.equal(fact.citations.length, 1);
  assert.equal(fact.citations[0].dictEntryId, 990);
});

test("buildDutyVeinFact carries dutyAssignmentId and verbatim duty citations (static & dynamic #14)", () => {
  const fact = buildDutyVeinFact(mockTm, {
    entityId: 1,
    lineageId: 1,
    start: 960,
    end: 1082,
    duty: { label: "掌全国财政收支大计", dutyAssignmentId: 1, dutyAssignmentIds: [1, 2], citations: mockTm.evidence.citations.DA1 },
  });
  assert.equal(fact.factKind, "duty");
  assert.deepEqual(fact.dutyAssignmentIds, [1, 2]);
  assert.deepEqual(fact.recordIds, ["DA1", "DA2"]);
  assert.equal(fact.citations[0].quotation, "掌全国财政收支大计");

  const dynTm = {
    ...mockTm,
    ruleEvents: [{
      key: "rk:14:975",
      rows: [{
        id: 501,
        dutyAssignmentId: 9,
        subtypeCode: "14",
        rawTime: "开宝八年(975)",
        citations: [{ id: 301, dict_entry_id: 978, citation: "《中国历代官制大辞典·宋代卷》#978《三司》(p.125)", quotation: "置三司推勘官掌理三司狱案" }],
      }],
    }],
  };
  const dynFact = buildDutyVeinFact(dynTm, {
    entityId: 1,
    lineageId: 1,
    label: "掌理三司狱案",
    ruleKeys: ["rk:14:975"],
    duty: null,
  });
  assert.deepEqual(dynFact.dutyAssignmentIds, [9]);
  assert.equal(dynFact.citations[0].quotation, "置三司推勘官掌理三司狱案");
});

test("buildRenameSeamFact 仅使用精确 ID，无证据时标记 timeType=inferred 且零反向回退", () => {
  const exact = buildRenameSeamFact(mockTm, {
    entityIdBefore: 1,
    entityIdAfter: 2,
    fromTitle: "三司",
    toTitle: "总计司",
    t: 993.8,
    label: "993.10",
    relationIds: [62],
  });
  assert.equal(exact.subtypeCode, "22");
  assert.equal(exact.timeType, "exact");
  assert.deepEqual(exact.relationIds, [62]);
  assert.equal(exact.citations[0].dictEntryId, 982);

  // 无显式 relationIds / atomicOpIds 时绝不反查relationEvidence猜测，直接标为 inferred
  const inferred = buildRenameSeamFact(mockTm, {
    entityIdBefore: 2,
    entityIdAfter: 1,
    fromTitle: "总计司",
    toTitle: "三司",
    t: 994.2,
    label: "994",
  });
  assert.equal(inferred.timeType, "inferred");
  assert.deepEqual(inferred.relationIds, []);
  assert.equal(inferred.citations.length, 0);
});

test("buildRibbonFact 支持稳定 DT: 键并保留 scope=event 引文标注", () => {
  const fact = buildRibbonFact(mockTm, {
    tr: {
      sourceEntity: 1,
      targetEntity: 12,
      shape: "duty",
      linkIds: ["DT:287:9:9:10"],
      moment: 1003,
      label: "1003",
    },
  });
  assert.deepEqual(fact.relationIds, ["DT:287:9:9:10"]);
  assert.deepEqual(fact.recordIds, ["DT:287:9:9:10"]);
  assert.equal(fact.citations[0].scope, "event");
  assert.equal(fact.citations[0].entryTitle, "三司");
  assert.equal(fact.citations[0].page, 125);
});

test("buildStaffCapsuleFact & buildUndatedStaffFact 严格使用传入 ID，零跨段模糊串证", () => {
  const capFact = buildStaffCapsuleFact(mockTm, {
    host: { id: 1 },
    item: { org: 1, official: 10, title: "三司推官", evidenceRelationIds: [453] },
    span: { start: 978, end: 1082, quota: "5", evidenceRelationIds: [453] },
    entryEvidenceIds: [453],
    entryAtomicOpIds: [315],
  });
  assert.deepEqual(capFact.relationIds, [453]);
  assert.deepEqual(capFact.atomicOpIds, [315]);
  assert.equal(capFact.citations.length, 1);

  const undatedWithId = buildUndatedStaffFact(mockTm, { org: 1, orgTitle: "三司", official: 10, title: "三司推官", evidenceRelationIds: [453] });
  assert.equal(undatedWithId.timeType, "undated");
  assert.deepEqual(undatedWithId.relationIds, [453]);

  const undatedWithoutId = buildUndatedStaffFact(mockTm, { org: 1, orgTitle: "三司", official: 10, title: "三司推官" });
  assert.deepEqual(undatedWithoutId.relationIds, []);
  assert.equal(undatedWithoutId.citations.length, 0);
});

test("buildHierarchyRampFact 仅消费 joint.rampEvidence 精确 ID", () => {
  const rampTm = {
    primaryRootId: 1,
    titleOf: (id) => ({ 1: "三司", 11: "盐铁" }[Number(id)] || `#${id}`),
    labelOf: () => "993.5",
    evidence: {
      relationEvidence: {
        R59: { id: 59, source: 1, target: 11, sourceTime: { raw_time: "淳化四年五月二十一日" }, citations: [{ id: 1, dict_entry_id: 978, citation: "#978《三司》(p.125)", quotation: "三部又合并为三司。" }] },
      },
      atomicOperations: [{ id: 4, subtypeCode: 10, relationId: 59 }],
      citations: {},
    },
  };
  const attachFact = buildHierarchyRampFact(rampTm, {
    lin: { id: 11, members: [11] },
    fromParent: null,
    toParent: { id: 1, members: [1] },
    joint: { a: { seg: { entityId: 11, label: "盐铁" } }, b: { t0: 993.38, seg: { entityId: 11, label: "盐铁" } }, rampEvidence: { relationIds: [59], atomicOpIds: [4], stateIds: [], eventIds: [] } },
  });
  assert.equal(attachFact.factKind, "hierarchy_ramp");
  assert.equal(attachFact.subtypeCode, "10");
  assert.deepEqual(attachFact.relationIds, [59]);
  assert.equal(attachFact.citations[0].quotation, "三部又合并为三司。");
});

test("sanitizeFact 白名单净化并保留 DT: 键与引文 scope", () => {
  const cleaned = sanitizeFact({
    factKey: "ribbon:1:12:duty:DT:287:9:9:10",
    factKind: "ribbon",
    title: "三司 → 盐铁",
    relationIds: ["DT:287:9:9:10", 62, 0, -1, "", null, "BAD"],
    atomicOpIds: [315, 0, null],
    citations: [{ quotation: "原文", citation: "出处", entryTitle: "三司", page: 125, scope: "event" }],
    injectedEvilField: "should-be-dropped",
  });
  assert.deepEqual(cleaned.relationIds, ["DT:287:9:9:10", 62]);
  assert.deepEqual(cleaned.atomicOpIds, [315]);
  assert.equal(cleaned.citations[0].scope, "event");
  assert.equal("injectedEvilField" in cleaned, false);
  assert.equal(sanitizeFact({ factKey: "", factKind: "ribbon" }), null);
  assert.equal(sanitizeFact({ factKey: "x", factKind: "unknown" }), null);
});

test("buildV3TimelineEvents 使用 V3 枚举并限定 dutyOwnerIds 作用域", () => {
  const dataset = {
    timelineRelations: [
      { id: 1, subject_entity_id: 1, object_entity_id: 10, relation_type: "编制隶属", time: { year_start: 978 } },
      { id: 2, subject_entity_id: 1, object_entity_id: 2, relation_type: "前后演变", evolve_kind: "rename", time: { year_start: 993 } },
      { id: "DT:287:9:9:10", subject_entity_id: 1, object_entity_id: 12, relation_type: "职掌·移交", time: { year_start: 1003 } },
      { id: 3, subject_entity_id: 99, object_entity_id: 100, relation_type: "编制隶属", time: { year_start: 990 } },
    ],
    dutyAssignments: [
      { id: 10, entity_id: 1, duty_name: "财政", action: "assign", time: { year_start: 960 } },
      { id: 11, entity_id: 10, duty_name: "推勘", action: "assign", time: { year_start: 978 } },
      { id: 12, entity_id: 100, duty_name: "无关职事", action: "assign", time: { year_start: 990 } },
    ],
  };
  const entityMap = new Map([
    [1, { id: 1, title: "三司", type: "机构" }],
    [2, { id: 2, title: "总计司", type: "机构" }],
    [10, { id: 10, title: "三司推官", type: "官职" }],
    [12, { id: 12, title: "盐铁", type: "机构" }],
    [100, { id: 100, title: "外司官", type: "官职" }],
  ]);
  const res = buildV3TimelineEvents({ dataset, entityMap, entityId: 1, includeRenames: true });
  assert.deepEqual([...res.lineageEntityIds].sort((a, b) => a - b), [1, 2]);
  assert.deepEqual(res.dutyEvents.map((e) => e.dutyAssignmentId).sort((a, b) => a - b), [10, 11]);
  const dtEv = res.relEvents.find((e) => e.relationId === "DT:287:9:9:10");
  assert.ok(dtEv, "DT 职事移交关系应保留字符串键");
  assert.equal(dtEv.id, "DT:287:9:9:10", "DT 键严禁拼接 R 前缀生成 RDT:");
  assert.equal(dtEv.item.id, "DT:287:9:9:10");
});

test("quotationSources parses pure-V3 citation format #id《title》(p.page)", () => {
  const map = quotationSources({}, [], [{
    quotation: "淳化四年十月改三司为总计司",
    citation: "《中国历代官制大辞典·宋代卷》#982《总计司》(p.126)",
  }]);
  assert.deepEqual(map.get("淳化四年十月改三司为总计司"), [{ title: "总计司", page: "126" }]);
});

test("verify_model matches V3 dutyAssignmentIds and dictEntryIds", () => {
  const ids = extractFocusClaimIds({ dutyAssignmentIds: [14], relationIds: [453] });
  assert.deepEqual(ids, ["R453", "DA14"]);
  const matched = matchActiveContext(
    [{ claimId: "DA14", linkedDocIds: ["三司使|126"] }],
    { dutyAssignmentIds: [14], dictEntryIds: [1004] },
    [{ docId: "三部|128", dictId: 1004 }],
  );
  assert.ok(matched.activeDocIds.has("三司使|126"));
  assert.ok(matched.activeDocIds.has("三部|128"));
});

test("EVOLUTION_MESSAGES allowlist accepts evolution:inspect-fact and evolution:clear-fact", () => {
  assert.equal(EVOLUTION_MESSAGES["evolution:inspect-fact"]?.direction, "frame-to-host");
  assert.equal(EVOLUTION_MESSAGES["evolution:clear-fact"]?.direction, "host-to-frame");
  const posted = [];
  const received = [];
  const fakeWin = { postMessage: (msg) => posted.push(msg) };
  const ch = createEvolutionChannel({
    getWindow: () => fakeWin,
    origin: "http://127.0.0.1:8160",
    onMessage: (data) => received.push(data),
    eventTarget: { addEventListener() {}, removeEventListener() {} },
  });
  assert.equal(ch.receive({ source: fakeWin, origin: "http://127.0.0.1:8160", data: { type: "evolution:inspect-fact", fact: { factKey: "staff:1:11", factKind: "staff" } } }), true);
  assert.equal(ch.receive({ source: fakeWin, origin: "http://127.0.0.1:8160", data: { type: "evolution:inspect-fact", fact: "bad-string" } }), false);
  assert.equal(received.length, 1);
  assert.equal(ch.post({ type: "evolution:clear-fact" }), true);
  assert.equal(posted.length, 1);
});

test("buildDutyVeinFact recovers citations, DT key, DA/AO ids, and 共掌 tag on cross-band #15 target vein", () => {
  const tm = {
    titleOf: (id) => (id === 4 ? "右计司" : id === 3 ? "左计司" : `#${id}`),
    ruleEvents: [],
    evidence: {
      atomicOperations: [],
      citations: {
        "DT:287:9:9:10": [{
          id: 2524,
          dictEntryId: 984,
          entryTitle: "右计司",
          page: 126,
          citation: "《中国历代官制大辞典·宋代卷》#984《右计司》(p.126)",
          quotation: "右计置司于西京（今河南洛阳），与左计分管十道财谷事。",
          scope: "event",
        }],
      },
      relationEvidence: {
        "DT:287:9:9:10": {
          id: "DT:287:9:9:10",
          kind: "duty_shared",
          subtypeLabel: "机构同期共掌",
          sourceTime: { raw_time: "淳化四年十月十六日", year_start: 993, year_end: 993, time_type: "exact" },
          atomicOperations: [
            { id: 498, eventId: 287, entityId: 3, dutyAssignmentId: 9, payload: { duty: "分掌十道财赋", duty_category: "财赋", is_shared: true } },
            { id: 499, eventId: 287, entityId: 4, dutyAssignmentId: 10, payload: { duty: "分掌十道财赋", duty_category: "财赋", is_shared: true } },
          ],
        },
      },
    },
  };
  const fact = buildDutyVeinFact(tm, {
    entityId: 4,
    lineageId: 4,
    label: "分掌十道财赋",
    duty: null,
    ruleKeys: [],
    transferTrs: [{ key: "DT:287:9:9:10", shape: "duty_shared", eventId: 287 }],
    t0: 993.78,
    t1: 994.95,
  });
  assert.equal(fact.subtypeCode, "15");
  assert.equal(fact.subtypeLabel, "机构同期共掌");
  assert.deepEqual(fact.relationIds, ["DT:287:9:9:10"]);
  assert.deepEqual(fact.dutyAssignmentIds, [10]);
  assert.deepEqual(fact.atomicOpIds, [499]);
  assert.ok(fact.metaTags.includes("共掌"));
  assert.ok(fact.metaTags.includes("财赋"));
  assert.equal(fact.citations.length, 1);
  assert.ok(fact.citations[0].quotation.includes("右计置司于西京"));
});
