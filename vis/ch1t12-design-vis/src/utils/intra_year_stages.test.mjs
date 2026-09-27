import assert from "node:assert/strict";
import test from "node:test";

import { diffFocusFacts, focusFacts, focusSignature, intraYearCandidateYears, intraYearStages, supplementIntraYearSummary } from "./intra_year_stages.js";
import { buildMomentSnapshot, intraYearFraction, timepointMoment } from "./snapshot.js";

test('未来承接对象及其编制不进入当前范围，关系发生时再纳入且不误报新设', () => {
  const before = { entityIds: new Set([1, 2, 3, 4]),
    hierarchyEdges: [{parent: 2, child: 3}], staffEdges: [{org: 3, official: 4}], relationEvents: [] };
  const after = {...before, relationEvents: [{key: 'e1', source: 1, target: 2, relationType: '前后演变', effectiveMoment: 1082.4}]};
  const a = focusFacts(before, 1, new Set([2]));
  const b = focusFacts(after, 1, new Set([2]));
  assert.deepEqual([...a.scopeIds], [1]);
  assert.equal(a.descendantStaff.size, 0);
  assert.equal(b.scopeIds.has(2), true);
  assert.equal(b.scopeIds.has(4), true);
  const changes = diffFocusFacts(a, b);
  assert.deepEqual(changes.appeared, []);
  assert.deepEqual(changes.descendantChanges, []);
  assert.deepEqual(changes.descendantStaffChanges, []);
  assert.equal(changes.relationChanges[0].key, 'e1');
  assert.deepEqual([...focusFacts(before, 1, [2]).scopeIds], [1], '回到关系生效前重新移除未来范围');
});

test("年内位置：闰月排在同名月之后，只知年份的记载算在年初", () => {
  assert.ok(intraYearFraction(10, false, 16) < intraYearFraction(10, true, 25));
  assert.ok(intraYearFraction(5, false, 21) < intraYearFraction(10, false, null));
  assert.ok(intraYearFraction(12, true, 31) < 1);
  assert.equal(timepointMoment({ time_type: "exact", year_start: 993, year_end: 993 }), 993);
  assert.equal(timepointMoment({ time_type: "bounded", year_start: 1078, year_end: 1085, month: 3 }), 1085);
  assert.ok(timepointMoment({ time_type: "exact", year_start: 993, year_end: 993, month: 5, day: 21 }) > 993);
});

// 用假的截面函数：三司在五月二十一日出现、十月消失；八月的变化与三司无关。
const data = {
  timepoints: {
    1: [
      { time_type: "exact", year_start: 993, year_end: 993, month: 5, day: 21, month_text: "五月", day_text: "二十一日" },
      { time_type: "exact", year_start: 993, year_end: 993, month: 10, month_text: "十月" },
    ],
    2: [{ time_type: "exact", year_start: 993, year_end: 993, month: 8, month_text: "八月" }],
    9: [{ time_type: "exact", year_start: 993, year_end: 993, month: 3, month_text: "三月" }],
  },
  hierarchyEdges: [{ parent: 1, child: 2 }],
};
const snapshotAt = (_, moment) => {
  const present = moment >= timepointMoment(data.timepoints[1][0]) && moment < timepointMoment(data.timepoints[1][1]);
  return {
    entityIds: new Set(present ? [1, 2] : [2]),
    hierarchyEdges: present ? [{ parent: 1, child: 2 }] : [],
    staffEdges: [],
  };
};

test("只保留让选中机构截面变化的时刻，并以月日原文作标签", () => {
  const stages = intraYearStages(data, 993, 1, { buildSnapshot: snapshotAt });
  assert.deepEqual(stages.map((stage) => stage.label), ["年初", "五月二十一日", "十月"]);
  assert.equal(stages[0].isYearStart, true);
});

test("与选中机构无关的实体时间点不作为候选；无变化时不分段", () => {
  assert.deepEqual(intraYearStages(data, 993, 9, { buildSnapshot: snapshotAt }), []);
  assert.deepEqual(intraYearStages(data, 994, 1, { buildSnapshot: snapshotAt }), []);
  assert.equal(intraYearStages(data, 993, null).length, 0);
});

test("焦点签名只看选中机构的存在、上下级与编制，别处变化不算", () => {
  const base = { entityIds: new Set([1, 2]), hierarchyEdges: [{ parent: 1, child: 2 }], staffEdges: [] };
  const other = { ...base, hierarchyEdges: [...base.hierarchyEdges, { parent: 7, child: 8 }] };
  assert.equal(focusSignature(base, 1), focusSignature(other, 1));
  assert.notEqual(focusSignature(base, 1), focusSignature({ ...base, staffEdges: [{ org: 1, official: 5 }] }, 1));
  assert.notEqual(focusSignature(base, 1), focusSignature({ ...base, hierarchyEdges: [] }, 1));
});

test("两段之间的变化：出现、消失、改隶、下级与编制增减", () => {
  const before = focusFacts({
    entityIds: new Set([1, 2, 4]),
    hierarchyEdges: [{ parent: 1, child: 2 }, { parent: 1, child: 4 }],
    staffEdges: [{ org: 1, official: 5, staff_quota: 1 }, { org: 1, official: 6, staff_quota: 2 }],
  }, 1, [3, 4]);
  const after = focusFacts({
    entityIds: new Set([1, 3, 4]),
    hierarchyEdges: [{ parent: 3, child: 4 }],
    staffEdges: [{ org: 1, official: 5, staff_quota: 2 }, { org: 1, official: 7, staff_quota: null }],
  }, 1, [3, 4]);
  assert.deepEqual(diffFocusFacts(before, after), {
    appeared: [3],
    disappeared: [],
    disappearedFrom: [],
    reparented: [{ id: 4, from: [1], to: [3] }],
    childrenAdded: [],
    childrenRemoved: [2, 4],
    staffAdded: [{ official: 7, quota: null }],
    staffRemoved: [{ official: 6, quota: 2 }],
    staffChanged: [{ official: 5, from: 1, to: 2 }],
    descendantChanges: [], descendantStaffChanges: [], relationChanges: [],
  });
});

function treeSnapshot(edges, staffEdges = [], ids = [1, 2, 3, 4, 5, 9]) {
  return { entityIds: new Set(ids), hierarchyEdges: edges.map(([parent, child]) => ({ parent, child })), staffEdges };
}

test("机构移出但编制未变不误报撤职，真正撤机构只报告机构撤销", () => {
  const staff = [{ org: 2, official: 5, staff_quota: 2 }];
  const before = focusFacts(treeSnapshot([[1, 2]], staff), 1);
  const moved = focusFacts(treeSnapshot([[9, 2]], staff), 1);
  assert.deepEqual(diffFocusFacts(before, moved).descendantStaffChanges, []);
  const abolished = focusFacts(treeSnapshot([], [], [1, 9]), 1);
  assert.deepEqual(diffFocusFacts(before, abolished).childrenRemoved, [2]);
  assert.deepEqual(diffFocusFacts(before, abolished).descendantStaffChanges, []);
  const separateRemoval = focusFacts(treeSnapshot([[1, 2]]), 1);
  assert.deepEqual(diffFocusFacts(before, separateRemoval).descendantStaffChanges,
    [{ org: 2, official: 5, kind: "removed", from: 2, to: null }]);
  const focusBefore = focusFacts(treeSnapshot([], [{ org: 1, official: 5 }]), 1);
  assert.deepEqual(diffFocusFacts(focusBefore, focusFacts(treeSnapshot([], [], [9]), 1)).staffRemoved, []);
});

test("直接前身后继的实际子树与同额编制类型变化可检测，不扩展无关兄弟", () => {
  const before = treeSnapshot([[2, 3], [9, 4]], [{ org: 3, official: 5, staff_quota: 2, staff_type: "官" }]);
  const after = treeSnapshot([[2, 3], [9, 4]], [{ org: 3, official: 5, staff_quota: 2, staff_type: "吏" }]);
  const change = diffFocusFacts(focusFacts(before, 1, [2]), focusFacts(after, 1, [2]));
  assert.deepEqual(change.descendantStaffChanges, [{ org: 3, official: 5, kind: "changed", from: 2, to: 2, fromType: "官", toType: "吏" }]);
  assert.notEqual(focusSignature(before, 1, [2]), focusSignature(after, 1, [2]));
  assert.equal(focusFacts(before, 1, [2]).descendantParents.has(4), false);
});

test("深层后继关系携带外部目标，入域既有关系不误报为新发生", () => {
  const event = { key: "e:1", source: 3, target: 9, relationType: "前后演变", effectiveMoment: 1000 };
  const before = { ...treeSnapshot([[1, 2], [2, 3]]), relationEvents: [] };
  const after = { ...treeSnapshot([[1, 2]]), relationEvents: [event] };
  assert.deepEqual(diffFocusFacts(focusFacts(before, 1), focusFacts(after, 1)).relationChanges, [{ ...event, kind: "added" }]);
  const outside = { ...treeSnapshot([]), relationEvents: [event] };
  const inside = { ...treeSnapshot([[1, 3]]), relationEvents: [event] };
  assert.deepEqual(diffFocusFacts(focusFacts(outside, 1), focusFacts(inside, 1)).relationChanges, []);
});

test("下级官职同员额品级变动仍计入，空串与空值不产生虚假变化", () => {
  const base = treeSnapshot([[1, 2]], [{ org: 2, official: 5, staff_quota: 1 }]);
  const before = { ...base, currentTimepointByEntity: new Map([[5, { attr_grade: "正八品", attr_officer_type: "" }]]) };
  const after = { ...base, currentTimepointByEntity: new Map([[5, { attr_grade: "从七品", attr_officer_type: null }]]) };
  assert.deepEqual(diffFocusFacts(focusFacts(before, 1), focusFacts(after, 1)).descendantStaffChanges,
    [{ org: 2, official: 5, kind: "changed", from: 1, to: 1, fromGrade: "正八品", toGrade: "从七品" }]);
  assert.notEqual(focusSignature(before, 1), focusSignature(after, 1));
  const same = { ...base, currentTimepointByEntity: new Map([[5, { attr_grade: "正八品", attr_officer_type: null }]]) };
  assert.deepEqual(diffFocusFacts(focusFacts(before, 1), focusFacts(same, 1)).descendantStaffChanges, []);
});

test("递归观察任意深度叶子设撤、改隶，直属变化不重复计数", () => {
  const base = treeSnapshot([[1, 2], [2, 3], [3, 4]]);
  const removed = treeSnapshot([[1, 2], [2, 3]], [], [1, 2, 3]);
  const change = diffFocusFacts(focusFacts(base, 1), focusFacts(removed, 1));
  assert.deepEqual(change.descendantChanges, [{
    id: 4, from: [3], to: [], existsBefore: true, existsAfter: false,
    inScopeBefore: true, inScopeAfter: false,
  }]);
  const restored = diffFocusFacts(focusFacts(removed, 1), focusFacts(base, 1));
  assert.equal(restored.descendantChanges[0].existsBefore, false);
  const moved = treeSnapshot([[1, 2], [2, 3], [9, 4]]);
  const move = diffFocusFacts(focusFacts(base, 1), focusFacts(moved, 1));
  assert.deepEqual(move.descendantChanges[0].to, [9]);
  assert.equal(move.descendantChanges[0].existsAfter, true);
  const direct = diffFocusFacts(focusFacts(treeSnapshot([]), 1), focusFacts(treeSnapshot([[1, 2]]), 1));
  assert.deepEqual(direct.childrenAdded, [2]);
  assert.deepEqual(direct.descendantChanges, []);
});

test("深层编制新增、员额改变、撤除都计入，其他树不触发且遍历防环", () => {
  const edges = [[1, 2], [2, 3], [3, 4], [4, 2]];
  const base = treeSnapshot(edges, [{ org: 4, official: 5, staff_quota: 1 }]);
  const changed = treeSnapshot([...edges, [8, 9]], [{ org: 4, official: 5, staff_quota: 2 }]);
  assert.deepEqual(diffFocusFacts(focusFacts(base, 1), focusFacts(changed, 1)).descendantStaffChanges,
    [{ org: 4, official: 5, kind: "changed", from: 1, to: 2 }]);
  const empty = treeSnapshot(edges);
  assert.equal(diffFocusFacts(focusFacts(empty, 1), focusFacts(base, 1)).descendantStaffChanges[0].kind, "added");
  assert.equal(diffFocusFacts(focusFacts(base, 1), focusFacts(empty, 1)).descendantStaffChanges[0].kind, "removed");
  assert.equal(focusSignature(base, 1), focusSignature(treeSnapshot([...edges].reverse(), [
    { org: 9, official: 8, staff_quota: 100 }, { org: 4, official: 5, staff_quota: 1 },
  ]), 1));
});

test("整支移出保留深层路径变化，并区分仍存在于外部的叶子", () => {
  const before = focusFacts(treeSnapshot([[1, 2], [2, 3], [3, 4]]), 1);
  const after = focusFacts(treeSnapshot([[9, 2], [2, 3], [3, 4]]), 1);
  const changes = diffFocusFacts(before, after);
  assert.deepEqual(changes.childrenRemoved, [2]);
  assert.deepEqual(changes.descendantChanges.map((change) => change.id), [3, 4]);
  assert.equal(changes.descendantChanges[1].existsAfter, true);
  assert.equal(changes.descendantChanges[1].inScopeAfter, false);
});

test("历史可达孙级、叶子官职及无时间点关系的年内时刻均进入分段候选", () => {
  const nestedData = {
    hierarchyEdges: [{ parent: 1, child: 2 }, { parent: 2, child: 3,
      states: [{ effective_moment: 1000.5 }] }],
    staffEdges: [{ org: 3, official: 4 }],
    timepoints: {
      3: [{ id: 31, time_type: "exact", year_start: 1001, year_end: 1001, month: 3 }],
      4: [{ id: 41, time_type: "exact", year_start: 1002, year_end: 1002, month: 3 }],
      9: [{ id: 91, time_type: "exact", year_start: 1003, year_end: 1003, month: 3 }],
    },
  };
  assert.deepEqual(intraYearCandidateYears(nestedData, 1), [1000, 1001, 1002]);
  const stages = intraYearStages(nestedData, 1000, 1, {
    buildSnapshot: (_, moment) => treeSnapshot(moment < 1000.5 ? [[1, 2]] : [[1, 2], [2, 3]]),
  });
  assert.deepEqual(stages.map((stage) => stage.label), ["年初", "年内变化"]);
  assert.equal(stages[1].changes.descendantChanges[0].id, 3);
});

test("前身、后继的出现与改隶也构成分段：选中总计司能切到三司尚存的阶段", () => {
  // 1 = 三司（五月出现、十月消失），3 = 总计司（十月出现），三司 → 总计司 有前后演变。
  const lineageData = {
    timepoints: {
      1: [
        { time_type: "exact", year_start: 993, year_end: 993, month: 5, day: 21, month_text: "五月", day_text: "二十一日" },
        { time_type: "exact", year_start: 993, year_end: 993, month: 10, month_text: "十月" },
      ],
      3: [{ time_type: "exact", year_start: 993, year_end: 993, month: 10, day: 16, month_text: "十月", day_text: "十六日" }],
    },
    evolutionEdges: [{ source: 1, target: 3 }],
  };
  const [may, oct] = lineageData.timepoints[1].map(timepointMoment);
  const oct16 = timepointMoment(lineageData.timepoints[3][0]);
  const snapshot = (_, moment) => ({
    entityIds: new Set([
      ...(moment >= may && moment < oct ? [1] : []),
      ...(moment >= oct16 ? [3] : []),
    ]),
    hierarchyEdges: [],
    staffEdges: [],
  });
  assert.deepEqual(
    intraYearStages(lineageData, 993, 3, { buildSnapshot: snapshot }).map((stage) => stage.label),
    ["年初", "五月二十一日", "十月", "十月十六日"],
  );
});

test("消失的焦点或前身、后继记下消失前的上级", () => {
  const before = focusFacts({ entityIds: new Set([1, 2]), hierarchyEdges: [{ parent: 2, child: 1 }], staffEdges: [] }, 1, []);
  const after = focusFacts({ entityIds: new Set([2]), hierarchyEdges: [], staffEdges: [] }, 1, []);
  const diff = diffFocusFacts(before, after);
  assert.deepEqual(diff.disappeared, [1]);
  assert.deepEqual(diff.disappearedFrom, [{ id: 1, from: [2] }]);
});

test("候选年份只取焦点相关记载里带月日的年份", () => {
  const candidateData = {
    timepoints: {
      1: [
        { id: 11, time_type: "exact", year_start: 993, year_end: 993, month: 5, day: 21 },
        { id: 12, time_type: "exact", year_start: 1003, year_end: 1003 },
      ],
      2: [{ id: 21, time_type: "exact", year_start: 1010, year_end: 1010, month: 3 }],
    },
    hierarchyEdges: [],
    evolutionEdges: [],
  };
  assert.deepEqual(intraYearCandidateYears(candidateData, 1), [993]);
});

test("观察对象圆圈补入年内先设后撤的年份，前后两个方向均可跳回", () => {
  const stagesForYear = (year) => intraYearStages(data, year, 1, { buildSnapshot: snapshotAt });
  const annual = { past: { year: 983, distance: 1 }, future: { year: 1003, distance: 19 }, total: 2 };
  const next = supplementIntraYearSummary(data, 1, 984, annual, { stagesForYear });
  assert.equal(next.future.year, 993);
  assert.equal(next.future.distance, 9);
  assert.deepEqual(next.past, annual.past);
  assert.equal(annual.future.year, 1003, "不污染年度缓存");
  const previous = supplementIntraYearSummary(data, 1, 994, {
    past: { year: 983, distance: 11 }, future: null,
  }, { stagesForYear });
  assert.equal(previous.past.year, 993);
  assert.equal(previous.past.distance, 1);
});

test("扫描跳过无实际变化的记载，找到最近分段即停止，并尊重年度边界", () => {
  const scanData = { timepoints: { 1: [970, 980, 990, 995, 1000, 1010].map((year) => ({
    time_type: "exact", year_start: year, year_end: year, month: 5,
  })) } };
  const calls = [];
  const stagesForYear = (year) => {
    calls.push(year);
    return year === 990 ? [] : [{ moment: year }, { moment: year + 0.5 }];
  };
  const summary = supplementIntraYearSummary(scanData, 1, 985, null, { stagesForYear });
  assert.deepEqual(calls, [980, 990, 995]);
  assert.equal(summary.past.year, 980);
  assert.equal(summary.future.year, 995);
  assert.equal(summary.total, 2, "纯年内变化也应开启圆圈几何布局");
  calls.length = 0;
  const bounded = supplementIntraYearSummary(scanData, 1, 985, {
    past: { year: 982, distance: 3 }, future: { year: 988, distance: 3 },
  }, { stagesForYear });
  assert.deepEqual(calls, []);
  assert.equal(bounded.past.year, 982);
  assert.equal(bounded.future.year, 988);
});

test("圆圈不补当年或画布范围外的分段，空候选保持无入口", () => {
  const calls = [];
  const stagesForYear = (year) => { calls.push(year); return [{}, {}]; };
  assert.equal(supplementIntraYearSummary(data, 1, 993, null, { stagesForYear }).future, null);
  assert.equal(supplementIntraYearSummary(data, 1, 984, null, { stagesForYear, yearMax: 990 }).future, null);
  assert.equal(supplementIntraYearSummary(data, null, 984, null, { stagesForYear }).future, null);
  assert.deepEqual(calls, []);
});

test("改名按同一机构比较：原下级不算改隶，旧名不算撤、新名不算新出现", () => {
  // 淳化四年十月三司改为总计司，五年十二月复为三司；开拆司为三司下级；左计司为总计司新设。
  const point = (id, year, event, extra = {}) => ({ id, year_start: year, year_end: year, time_type: "exact", event, prev_id: null, ...extra });
  const data = {
    entities: [
      { id: 1, title: "三司", type: "机构" },
      { id: 2, title: "总计司", type: "机构" },
      { id: 3, title: "三司开拆司", type: "机构" },
      { id: 4, title: "左计司", type: "机构" },
    ],
    timepoints: {
      1: [
        point(10, 960, "沿置", { lifecycle_effect: "activate" }),
        point(11, 993, "改为总计司", { prev_id: 10, month: 10 }),
        point(12, 994, "总计司复为三司", { prev_id: 11, event_type: "rename", lifecycle_effect: "activate", month: 12 }),
      ],
      2: [
        point(20, 993, "由三司改名", { event_type: "rename", lifecycle_effect: "activate", month: 10 }),
        point(21, 994, "复为三司", { prev_id: 20, event_type: "rename", lifecycle_effect: "deactivate", month: 12 }),
      ],
      3: [point(30, 960, "宋初已置")],
      4: [
        point(40, 993, "置左计司", { event_type: "establish", lifecycle_effect: "activate", month: 10 }),
        point(41, 994, "罢", { prev_id: 40, event_type: "abolish", lifecycle_effect: "deactivate", month: 12 }),
      ],
    },
    hierarchyEdges: [
      { id: 50, parent: 1, child: 3, periods: [], states: [{ id: 50, subject_timepoint_id: 10, object_timepoint_id: 30 }] },
      { id: 51, parent: 2, child: 4, periods: [], states: [{ id: 51, subject_timepoint_id: 20, object_timepoint_id: 40 }] },
    ],
    staffEdges: [],
    evolutionEdges: [
      { id: 60, source: 1, target: 2, states: [{ id: 60, subject_timepoint_id: 11, object_timepoint_id: 20 }] },
      { id: 61, source: 2, target: 1, states: [{ id: 61, subject_timepoint_id: 21, object_timepoint_id: 12 }] },
    ],
  };
  const before = buildMomentSnapshot(data, 993.5);
  const renamed = buildMomentSnapshot(data, 994.5);
  const restored = buildMomentSnapshot(data, 995.5);
  for (const focus of [1, 2]) {
    const change = diffFocusFacts(focusFacts(before, focus, [3 - focus]), focusFacts(renamed, focus, [3 - focus]));
    assert.deepEqual(change.renamed, [{ from: 1, to: 2 }], `观察 ${focus}`);
    assert.deepEqual(change.appeared, [], `观察 ${focus}`);
    assert.deepEqual(change.disappeared, [], `观察 ${focus}`);
    assert.deepEqual(change.childrenRemoved, [], `观察 ${focus}`);
    assert.deepEqual(change.relationChanges, [], `观察 ${focus}`);
    // 开拆司留在同一机构下，不报改隶；真正的变化（新设左计司）照常报告。
    assert.equal(change.descendantChanges.some((item) => item.id === 3), false, `观察 ${focus}`);
    assert.equal(change.descendantChanges.some((item) => item.id === 2), false, `观察 ${focus}`);
    assert.deepEqual(change.childrenAdded, [4], `观察 ${focus}`);
  }
  const back = diffFocusFacts(focusFacts(renamed, 1, [2]), focusFacts(restored, 1, [2]));
  assert.deepEqual(back.renamed, [{ from: 2, to: 1 }]);
  assert.deepEqual(back.childrenRemoved, [4]);
  assert.equal(back.descendantChanges.some((item) => item.id === 3), false);
});

test("观察范围外的改名不算入本步变化", () => {
  const point = (id, year, event, extra = {}) => ({ id, year_start: year, year_end: year, time_type: "exact", event, prev_id: null, ...extra });
  const data = {
    entities: [
      { id: 1, title: "三司", type: "机构" },
      { id: 7, title: "内班院左班都知", type: "官职" },
      { id: 8, title: "黄门院左班都知", type: "官职" },
    ],
    timepoints: {
      1: [point(10, 960, "沿置", { lifecycle_effect: "activate" })],
      7: [point(70, 960, "置", { lifecycle_effect: "activate" }), point(71, 994, "改名", { prev_id: 70 })],
      8: [point(80, 994, "由内班院左班都知改名", { event_type: "rename", lifecycle_effect: "activate" })],
    },
    hierarchyEdges: [],
    staffEdges: [],
    evolutionEdges: [{ id: 90, source: 7, target: 8, states: [{ id: 90, subject_timepoint_id: 71, object_timepoint_id: 80 }] }],
  };
  const before = buildMomentSnapshot(data, 993.9);
  const after = buildMomentSnapshot(data, 994.9);
  assert.deepEqual([...after.renamedFrom], [[8, 7]]);
  const change = diffFocusFacts(focusFacts(before, 1, []), focusFacts(after, 1, []));
  assert.equal(change.renamed, undefined);
});
