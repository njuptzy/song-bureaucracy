import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDutyVeinFact,
  buildHierarchyRampFact,
  buildRenameSeamFact,
  buildRuleMarkFact,
  buildStaffCapsuleFact,
  buildUndatedStaffFact,
} from "../../src/institution_evolution/track_view/fact_provenance.js";
import { quotationSources } from "../../src/domain/quote_locate.js";
import { extractFocusClaimIds, matchActiveContext } from "../../src/dictionary_verify/verify_model.js";
import { EVOLUTION_MESSAGES, createEvolutionChannel } from "../../src/views/evolution_host/use_evolution_host.js";

const mockTm = {
  primaryRootId: 1,
  titleOf: (id) => ({ 1: "三司", 2: "总计司", 10: "三司推官", 11: "三司使" }[Number(id)] || `#${id}`),
  labelOf: (t) => String(Math.floor(t)),
  evidence: {
    relationEvidence: {
      R62: {
        id: 62,
        source: 1,
        target: 2,
        citations: [{ id: 101, dict_entry_id: 982, citation: "《中国历代官制大辞典·宋代卷》#982《总计司》(p.126)", quotation: "淳化四年十月改三司为总计司" }],
      },
      R453: {
        id: 453,
        source: 1,
        target: 10,
        citations: [{ id: 102, dict_entry_id: 990, citation: "《中国历代官制大辞典·宋代卷》#990《三司推官》(p.127)", quotation: "太平兴国三年置三司推官五员" }],
      },
    },
    citations: {
      DA1: [{ id: 201, dict_entry_id: 978, citation: "《中国历代官制大辞典·宋代卷》#978《三司》(p.125)", quotation: "掌全国财政收支大计" }],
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
        citations: [{ id: 102, dict_entry_id: 990, citation: "《中国历代官制大辞典·宋代卷》#990《三司推官》(p.127)", quotation: "太平兴国三年置三司推官五员" }],
      },
    ],
  },
};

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
    duty: { label: "掌全国财政收支大计", dutyAssignmentId: 1, citations: mockTm.evidence.citations.DA1 },
  });
  assert.equal(fact.factKind, "duty");
  assert.deepEqual(fact.dutyAssignmentIds, [1]);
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

test("buildRenameSeamFact resolves #22 rename relation and citations", () => {
  const fact = buildRenameSeamFact(mockTm, {
    entityIdBefore: 1,
    entityIdAfter: 2,
    fromTitle: "三司",
    toTitle: "总计司",
    t: 993.8,
    label: "993.10",
  });
  assert.equal(fact.subtypeCode, "22");
  assert.deepEqual(fact.relationIds, [62]);
  assert.equal(fact.citations[0].dictEntryId, 982);
});

test("buildStaffCapsuleFact & buildUndatedStaffFact preserve relation provenance", () => {
  const capFact = buildStaffCapsuleFact(mockTm, {
    host: { id: 1 },
    item: { org: 1, official: 10, title: "三司推官", evidenceRelationIds: [453] },
    span: { start: 978, end: 1082, quota: "5" },
  });
  assert.deepEqual(capFact.relationIds, [453]);
  assert.equal(capFact.citations.length, 1);

  const undatedFact = buildUndatedStaffFact(mockTm, { org: 1, orgTitle: "三司", official: 10, title: "三司推官" });
  assert.equal(undatedFact.timeType, "undated");
  assert.deepEqual(undatedFact.relationIds, [453]);
});

test("buildHierarchyRampFact disambiguates same-year attach vs detach ramps", () => {
  const rampTm = {
    primaryRootId: 1,
    titleOf: (id) => ({ 1: "三司", 11: "盐铁" }[Number(id)] || `#${id}`),
    labelOf: (t) => (Math.abs(t - 993.38) < 0.1 ? "993.5" : "993.10"),
    evidence: {
      relationEvidence: {
        R59: {
          id: 59,
          source: 1,
          target: 11,
          relationType: "上下级机构",
          edgeAction: "attach",
          sourceTime: { raw_time: "淳化四年五月二十一日", year_start: 993, year_end: 993 },
          timeBasis: { sourceMoment: 993.38 },
          citations: [{ id: 1, dict_entry_id: 978, citation: "《中国历代官制大辞典·宋代卷》#978《三司》(p.125)", quotation: "淳化四年五月二十一日，三部又合并为三司。" }],
        },
        R63: {
          id: 63,
          source: 1,
          target: 11,
          relationType: "上下级机构",
          edgeAction: "detach",
          sourceTime: { raw_time: "淳化四年十月十六日", year_start: 993, year_end: 993 },
          timeBasis: { sourceMoment: 993.77 },
          citations: [{ id: 2, dict_entry_id: 978, citation: "《中国历代官制大辞典·宋代卷》#978《三司》(p.125)", quotation: "十月，三司改为总计度司。" }],
        },
      },
      atomicOperations: [
        { id: 4, subtypeCode: 10, relationId: 59, sourceIds: [1], targetIds: [11], yearStart: 993, yearEnd: 993 },
        { id: 8, subtypeCode: 11, relationId: 63, sourceIds: [1], targetIds: [11], yearStart: 993, yearEnd: 993 },
      ],
      citations: {},
    },
  };
  const attachFact = buildHierarchyRampFact(rampTm, {
    lin: { id: 11, members: [11] },
    fromParent: null,
    toParent: { id: 1, members: [1] },
    joint: { a: { seg: { entityId: 11, label: "盐铁" } }, b: { t0: 993.38, seg: { entityId: 11, label: "盐铁" } } },
  });
  assert.equal(attachFact.factKind, "hierarchy_ramp");
  assert.equal(attachFact.subtypeCode, "10");
  assert.deepEqual(attachFact.relationIds, [59]);
  assert.equal(attachFact.citations[0].quotation, "淳化四年五月二十一日，三部又合并为三司。");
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
  assert.equal(ch.receive({ source: fakeWin, origin: "http://127.0.0.1:8160", data: { type: "evolution:inspect-fact", fact: { factKey: "staff:1:11" } } }), true);
  assert.equal(received.length, 1);
  assert.equal(ch.post({ type: "evolution:clear-fact" }), true);
  assert.equal(posted.length, 1);
});
