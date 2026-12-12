import test from "node:test";
import assert from "node:assert/strict";
import { checkEvolutionData } from "../../src/institution_evolution/data_checker.js";
import { EVOLUTION_MESSAGES } from "../../src/views/evolution_host/use_evolution_host.js";

test("结案绑定包括同刻的其他罢废记录、未在标题列出的存续证据及关系两端时间", () => {
  const end = {id: 10, moment: 1075, effect: "deactivate"};
  const more = Array.from({length: 5}, (_, i) => ({id: 20+i, moment: 1080+i, effect: "preserve"}));
  const key = events => checkEvolutionData({orgs: [{id: 10, events}]}).items
    .find(it => it.ruleCode === "R11").adjudicationKey;
  const events = [end, ...more];
  assert.notEqual(key(events), key(events.slice(0, -1)));
  const extra = {...end, id: 11};
  assert.notEqual(key(events), key([...events, extra]));
  assert.equal(key([extra, ...events]), key([...events, extra]));
  const skew = sourceMoment => checkEvolutionData({links: [{
    id: 50, source: 10, target: 20, kind: "rename", moment: 1100, sourceMoment, targetMoment: 1100,
  }]}).items.find(it => it.ruleCode === "R4").adjudicationKey;
  assert.notEqual(skew(1010), skew(1020));
});

test("同刻设废按参与事实和证据版本结案，不依赖返回顺序", () => {
  const start = { id: 11, moment: 1075, effect: "activate", factVersion: "来源甲" };
  const end = { id: 12, moment: 1075, effect: "deactivate" };
  const issue = events => checkEvolutionData({ orgs: [{ id: 10, events }] })
    .items.find(it => it.ruleCode === "R13");
  const before = issue([start, end]);
  assert.notEqual(before.adjudicationKey, before.id);
  assert.equal(issue([end, start]).adjudicationKey, before.adjudicationKey);
  for (const events of [
    [{ ...start, id: 21 }, end], [start, { ...end, id: 22 }], [start, end, { ...end, id: 23 }],
    [{ ...start, factVersion: "来源乙" }, end], [{ ...start, effect: end.effect }, { ...end, effect: start.effect }],
  ]) {
    assert.equal(issue(events).id, before.id);
    assert.notEqual(issue(events).adjudicationKey, before.adjudicationKey);
  }
});

test("checkEvolutionData 检出 R1 终止边与后续存续冲突、R2 隶属拆合重言、R3 跨前代错挂与 R5 无存续区间", () => {
  const raw = {
    roots: [1860],
    meta: { range: [960, 1211], case: { rootIds: [1860], rootIdentityIds: [1860] } },
    orgs: [
      {
        id: 1860,
        title: "左藏库",
        scopeRole: "root",
        intervals: [{ start: 960, end: 992.85, parents: [] }],
        events: [
          { id: 26572, moment: 1076, month: 0, type: "reorganize", effect: "preserve" },
          { id: 26566, moment: 1162.56, month: 7, type: "rename", effect: "preserve" },
        ],
      },
      {
        id: 5166,
        title: "左藏钱库",
        scopeRole: "descendant",
        intervals: [{
          start: 977.08,
          end: 992.85,
          parents: [1860],
          exit: { semanticKind: "scope_exit", evidenceIds: ["R8066"] },
          affiliationRecords: [{ relationId: 8066, parent: 1860, child: 5166 }],
        }],
        events: [{ id: 26554, moment: 1009, type: "affiliation_change", effect: "preserve" }],
      },
      {
        id: 5186,
        title: "左藏西上库",
        scopeRole: "related",
        intervals: [{
          start: 1185.09,
          end: 1190.77,
          parents: [184],
          affiliationRecords: [{
            relationId: 8113,
            parent: 184,
            child: 5186,
            sourceTime: { raw_time: "唐贞元四年", year_start: 788, year_end: 788, time_type: "pre_song" },
            targetTime: { raw_time: "淳熙十二年", year_start: 1185, year_end: 1185, time_type: "exact" },
          }],
        }],
        events: [],
      },
      {
        id: 9912,
        title: "左藏南库(北宋)",
        scopeRole: "related",
        intervals: [{ start: 1015.95, end: 1116, parents: [] }],
        events: [],
      },
      {
        id: 3005,
        title: "左藏南库(南宋)",
        scopeRole: "descendant",
        intervals: [],
        events: [{ id: 26568, moment: 1162.56, month: 7, type: "rename", effect: "activate" }],
      },
    ],
    externalParents: [
      { id: 184, title: "户部(三司分部)", intervals: [{ start: 960, end: 1082, parents: [] }] },
    ],
    allLinks: [
      { id: 8082, source: 1860, target: 5166, moment: 977.08, semanticKind: "split", targetTime: { month: 1 } },
      { id: 8091, source: 1860, target: 9912, moment: 1015.95, semanticKind: "merge", targetTime: { month: 12 } },
      { id: 8114, source: 3005, target: 5186, moment: 1185.09, semanticKind: "rename", targetTime: { month: 1 } },
    ],
  };

  const report = checkEvolutionData(raw);
  assert.ok(report.summary.errors >= 2);
  const rules = new Set(report.items.map((it) => it.rule));
  assert.ok(rules.has("R1_TERMINAL_VS_LATER_PRESERVE"));
  assert.ok(rules.has("R2_REDUNDANT_HIERARCHY_AND_FLOW"));
  assert.ok(rules.has("R3_AFFILIATION_ERA_MISMATCH"));
  assert.ok(rules.has("R5_TRANSITION_WITHOUT_LIFESPAN"));
  assert.ok(rules.has("R6_SCOPE_EXIT_BEFORE_OWN_EVENTS"));

  const r1 = report.items.find((it) => it.rule === "R1_TERMINAL_VS_LATER_PRESERVE");
  assert.deepEqual(r1.relationIds, [8091]);
  assert.ok(r1.timepointIds.includes(26572));
  assert.equal(r1.suggestion, undefined);
});

test("checkEvolutionData 对存在明确复置（罢而复置）的机构不误报 R1，且宿主桥接注册 evolution:inspect-issue", () => {
  const raw = {
    roots: [1758],
    meta: { range: [960, 1080], case: { rootIds: [1758], rootIdentityIds: [1758] } },
    orgs: [
      {
        id: 1758,
        title: "户部勾院",
        scopeRole: "root",
        intervals: [
          { start: 960, end: 972.9, parents: [] },
          { start: 986.6, end: 992.5, parents: [], restored: true },
        ],
        events: [
          { id: 101, moment: 986.6, type: "restore", effect: "activate" },
          { id: 102, moment: 990.0, type: "record", effect: "preserve" },
        ],
      },
      {
        id: 1760,
        title: "三司勾院",
        scopeRole: "related",
        intervals: [{ start: 972.9, end: 986.6, parents: [] }],
        events: [],
      },
    ],
    externalParents: [],
    allLinks: [
      { id: 501, source: 1758, target: 1760, moment: 972.9, semanticKind: "merge_synth" },
    ],
  };

  const report = checkEvolutionData(raw);
  assert.equal(report.summary.total, 0);
  assert.equal(EVOLUTION_MESSAGES["evolution:inspect-issue"]?.direction, "frame-to-host");
});

test("checkEvolutionData ignores orthogonal duty_transfer paired with rename and strips synthetic >=9M/8M ids", () => {
  const raw = {
    rootId: 3005,
    rootTitle: "左藏南库(南宋)",
    yearRange: [1160, 1200],
    orgs: [
      { id: 3005, title: "左藏南库(南宋)", intervals: [{ start: 1162, end: 1185.08 }], events: [{ id: "T8003005", moment: 1162, type: "record", effect: "preserve" }] },
      { id: 5186, title: "左藏西上库", intervals: [], events: [{ id: "T26629", moment: 1185.08, type: "rename", effect: "preserve" }] },
    ],
    allLinks: [
      { id: 8114, source: 3005, target: 5186, moment: 1185.08, semanticKind: "rename" },
      { id: 53556800, source: 3005, target: 5186, moment: 1185.08, semanticKind: "duty_transfer" },
    ],
  };
  const report = checkEvolutionData(raw);
  assert.equal(report.items.some((it) => it.rule === "R7_CONFLICTING_PAIR_RELATIONS"), false);
  const r5 = report.items.find((it) => it.rule === "R5_TRANSITION_WITHOUT_LIFESPAN");
  assert.ok(r5);
  assert.deepEqual(r5.relationIds, [8114]);
});

test("checkEvolutionData 对两端均为 pre_song 的纯前代隶属边不误报 R3", () => {
  const raw = {
    rootId: 876,
    rootTitle: "尚药局",
    yearRange: [960, 1279],
    orgs: [
      {
        id: 876,
        title: "尚药局",
        scopeRole: "root",
        intervals: [{
          start: 1103.2,
          end: 1126,
          parents: [875],
          affiliationRecords: [
            {
              relationId: 1023,
              parent: 875,
              child: 876,
              sourceTime: { raw_time: "唐朝", year_start: 618, year_end: 907, time_type: "pre_song" },
              targetTime: { raw_time: "唐朝", year_start: 618, year_end: 907, time_type: "pre_song" },
            },
            {
              relationId: 5817,
              parent: 875,
              child: 876,
              sourceTime: { raw_time: "北宋崇宁二年二月", year_start: 1103, year_end: 1103, time_type: "exact" },
              targetTime: { raw_time: "北宋崇宁二年二月", year_start: 1103, year_end: 1103, time_type: "exact" },
            },
          ],
        }],
        events: [],
      },
      {
        id: 875,
        title: "殿中省",
        scopeRole: "related",
        intervals: [{ start: 1103.2, end: 1126, parents: [] }],
        events: [],
      },
    ],
    allLinks: [],
  };

  const report = checkEvolutionData(raw);
  assert.equal(report.items.some((it) => it.rule === "R3_AFFILIATION_ERA_MISMATCH"), false);
});

test("checkEvolutionData 覆盖全部可绘制不变量 R9-R15（粒度拆裂、未载误合并、罢废后存活、区间外演变、同刻设废互斥、套框环路与演变双向互指）", () => {
  const raw = {
    rootId: 10,
    rootTitle: "甲司",
    yearRange: [960, 1279],
    orgs: [
      {
        id: 10,
        title: "甲司",
        scopeRole: "root",
        intervals: [
          { start: 1000, end: 1126, parents: [20] },
          { start: 1126, end: 1126.08, parents: [30], affiliationRecords: [{ relationId: 901, parent: 30, child: 10 }] },
        ],
        affiliationRecords: [{ relationId: 902, parent: 20, child: 10 }],
        events: [
          { id: "T101", moment: 1050, effect: "activate" },
          { id: "T102", moment: 1050, effect: "deactivate" },
          { id: "T103", moment: 1080, effect: "preserve" },
          { id: "T104", moment: 1126, effect: "preserve" },
          { id: "T105", moment: 1126.08, effect: "preserve" },
        ],
      },
      {
        id: 20,
        title: "乙省",
        scopeRole: "related",
        intervals: [{ start: 1000, end: 1126, parents: [10] }],
        affiliationRecords: [{ relationId: 903, parent: 10, child: 20 }],
        events: [],
      },
      {
        id: 30,
        title: "丙院",
        scopeRole: "related",
        intervals: [{ start: 1126.08, end: 1200, parents: [] }],
        events: [],
      },
      {
        id: 40,
        title: "开拆司(其他未定)",
        scopeRole: "descendant",
        undated: true,
        intervals: [{ start: 960, end: 1279, displayOnly: true }],
        affiliationRecords: [
          { relationId: 904, parent: 10, child: 40 },
          { relationId: 905, parent: 30, child: 40 },
        ],
        events: [],
      },
    ],
    allLinks: [
      { id: 910, source: 10, target: 30, moment: 1126.08, semanticKind: "rename" },
      { id: 911, source: 30, target: 10, moment: 1126.08, semanticKind: "rename" },
      { id: 912, source: 20, target: 30, moment: 1150, semanticKind: "merge" },
      { id: 913, source: 10, target: 20, moment: 1080, semanticKind: "rename" },
    ],
  };

  const report = checkEvolutionData(raw);
  const rules = new Set(report.items.map((it) => it.rule));
  assert.ok(rules.has("R9_GRANULARITY_SPLIT_TRANSITION"));
  assert.ok(rules.has("R10_UNDATED_SUBORDINATE_MISMERGE"));
  assert.ok(rules.has("R11_ALIVE_AFTER_DEACTIVATE"));
  assert.ok(rules.has("R12_TRANSITION_OUTSIDE_LIFESPAN"));
  assert.ok(rules.has("R13_SAME_MOMENT_LIFECYCLE_CLASH"));
  assert.ok(rules.has("R14_HIERARCHY_CYCLE"));
  assert.ok(rules.has("R15_TRANSITION_CYCLE_OR_SELF"));
  assert.ok(rules.has("R16_RENAME_OVERLAPPING_LIFESPANS"));
});
