import assert from "node:assert/strict";
import test from "node:test";
import { compareStageOptions, momentText, buildDataIndexes, diffFocusFacts, focusFacts, focusSignature, intraYearCandidateYears, intraYearStages, createYearSnapshotCache, buildSnapshotTransition, buildStructuralChangeIndex, changeSummaryForEntities, changeSummaryForEntity, changesForEntities, changesForEntity, resolveTransitionSelection } from "../../src/domain/transition_model.js";
import { intraYearFraction, buildMomentSnapshot, timepointMoment } from "../../src/domain/snapshot.js";
import { CENTRAL_GROUP_NAMES } from "../../src/domain/hierarchy_model.js";
import { inheritNavigationDataIdentity } from "../../src/state/persistence.js";
import { attachStepModules } from "../fixtures/step_harness.mjs";

// ── compare_moments ──
await (async () => {
  test("没有年内分段的年份年初即年末，只有“全年”一个截面", () => {
    assert.deepEqual(compareStageOptions(1000, []), [
      { key: "year", label: "全年", title: "该年观察机构无年内变化，年初至年末相同", moment: null },
    ]);
  });

  test("有年内分段时只列真实分段，最后一段记为年末", () => {
    const may = 993 + intraYearFraction(5, false, 21);
    const options = compareStageOptions(993, [
      { moment: 993, label: "年初", isYearStart: true },
      { moment: may, label: "五月二十一日", isYearStart: false },
      { moment: 993 + intraYearFraction(10, true, 25), label: "闰十月二十五日", isYearStart: false },
    ]);
    assert.deepEqual(options.map((option) => option.label), ["年初", "五月二十一日", "闰十月二十五日（至年末）"]);
    assert.deepEqual(options.map((option) => option.moment), [993, may, null]);
  });

  test("时刻文字", () => {
    assert.equal(momentText(993, null), "993年年末");
    assert.equal(momentText(993, 993), "993年年初");
    assert.equal(momentText(993, 993 + intraYearFraction(10, false, 25), "十月二十五日"), "993年十月二十五日");
  });
})();

// ── data_indexes ──
await (async () => {
  test('indexes retain identity, duplicate-title precedence and all valid timepoint ids', () => {
    const data = { entities: [{ id: 1, title: '同名' }, { id: 2, title: '同名' }, { id: 3, title: '治所' }],
      timepoints: { 1: [{ id: 0, year_start: 1000 }], 3: [{ id: 5, attr_category: '治所名' }, {}] },
      collectiveEntityIds: [2], hierarchyEdges: [], staffEdges: [], changeRelations: [] };
    const before = JSON.stringify(data);
    const index = buildDataIndexes(data);
    assert.equal(index.titleMap.get('同名'), data.entities[0]);
    assert.equal(index.entityMap.get(2), data.entities[1]);
    assert.equal(index.timepointRowById.get(0), data.timepoints[1][0]);
    assert.equal(index.timepointRowById.has(undefined), false);
    assert.deepEqual([...index.collectiveEntityIds], [2]);
    assert.deepEqual([...index.seatEntityIds], [3]);
    assert.equal(index.institutionGroupNames.中央机构, CENTRAL_GROUP_NAMES);
    assert.equal(JSON.stringify(data), before, 'index construction must not repair or mutate source facts');
  });

  test('empty data and explicit institution group metadata are supported', () => {
    assert.equal(buildDataIndexes(null).entityMap.size, 0);
    const names = { 地方机构: ['测试组'] };
    assert.equal(buildDataIndexes({ meta: { institutionGroupNames: names } }).institutionGroupNames, names);
  });
})();

// ── intra_year_stages ──
await (async () => {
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
})();

// ── snapshot_cache ──
await (async () => {
  test('preview changes cannot reuse a stale snapshot before watcher invalidation', () => {
    const builds = [];
    const cache = createYearSnapshotCache({ build: (data, year) => { const result = { parent: data.parent, year }; builds.push(result); return result; } });
    const original = { parent: 1 };
    const before = cache.get(original, 1080);
    assert.equal(cache.get(original, 1080), before);
    const preview = { parent: 2, revisionPreview: {} };
    assert.equal(cache.get(preview, 1080).parent, 2);
    assert.equal(cache.get(original, 1080).parent, 1);
    assert.equal(builds.length, 3);
  });

  test('evidence-only enrichment retains cache but a new dataset does not', () => {
    const data = {};
    const cache = createYearSnapshotCache({ build: () => ({}) });
    const first = cache.get(data, 1080);
    const enriched = inheritNavigationDataIdentity(data, { detailUpdateEntityId: 1 });
    assert.equal(cache.get(enriched, 1080), first);
    assert.notEqual(cache.get({}, 1080), first);
  });

  test('LRU preserves recently revisited years and targeted invalidation keeps earlier years', () => {
    const cache = createYearSnapshotCache({ capacity: 2, build: (_, year) => ({ year }) });
    const data = {};
    const old = cache.get(data, 1000), later = cache.get(data, 1080);
    cache.get(data, 1000); cache.get(data, 1100);
    assert.equal(cache.size, 2);
    assert.equal(cache.get(data, 1000), old);
    assert.notEqual(cache.get(data, 1080), later);
    cache.invalidateFrom(1080);
    assert.equal(cache.size, 1);
    assert.equal(cache.get(data, 1000), old);
    cache.clear();
    assert.equal(cache.size, 0);
  });
})();

// ── step_reveal_navigation ──
await (async () => {
  const snapshot = (children) => ({
    entityIds: new Set([1, ...children]),
    hierarchyEdges: children.map(child => ({parent: 1, child})), staffEdges: [],
  });

  function harness(initial) {
    const state = {
      moveArrows: { clearFocus() {} },
      ghostDetailSelection: {value: null},
      currentSnapshot: {value: initial}, navigationStep: {value: {old: true}},
      stepReveal: {value: null}, stepRevealBase: null, focus: 1, reveals: [],
      stepDetailsOpen: {value: false},
      stepRelationInstitutions: () => [],
      expandedHierarchyPath: [99], expandedInstitutionGroupIds: ['old'],
      expandedDetailId: {value: 99}, inlineDetailOfficialId: {value: 100},
      stepVisibleEntityIds: null,
      lastExpandedHierarchyId: 99, lastExpandedInstitutionGroupId: 'old',
      observedEntityId() { return state.focus; },
      observedFactsAt: focusFacts, diffFocusFacts,
      captureHierarchyExpansion: () => ({}), restoreExpansionKeepingPan() {},
      currentStepChangeInfo() { throw new Error('不得复用目标年份的旧变化'); },
      hasFocusChanges: changes => Object.values(changes).some(list => list.length),
      revealStepChanges(changes) {
        assert.equal(state.expandedHierarchyPath.length, 0);
        assert.equal(state.expandedInstitutionGroupIds.length, 0);
        state.expandedHierarchyPath = [1];
        state.reveals.push(changes);
      }, revealObservedGhost() {},
    };
    state.hierarchyExpansion = {};
    for (const key of ['expandedHierarchyPath', 'expandedInstitutionGroupIds', 'lastExpandedHierarchyId', 'lastExpandedInstitutionGroupId']) {
      Object.defineProperty(state.hierarchyExpansion, key, {enumerable: true, get: () => state[key], set: value => {state[key] = value;}});
    }
    attachStepModules(state, ['prepareStepReveal', 'applyStepReveal']);
    return state;
  }

  test('后退仅比较刚离开的快照，并固定操作前焦点', () => {
    const state = harness(snapshot([2, 3]));
    const reveal = state.prepareStepReveal();
    state.currentSnapshot.value = snapshot([2]);
    state.focus = 9;
    reveal();
    assert.deepEqual(state.stepReveal.value.changes.childrenRemoved, [3]);
    assert.deepEqual(state.stepReveal.value.changes.childrenAdded, []);
    assert.equal(state.navigationStep.value, null);
  });

  test('跨到无变化年份保留空差异，不再展示目标年份的历史变化', () => {
    const state = harness(snapshot([2]));
    const reveal = state.prepareStepReveal();
    state.currentSnapshot.value = snapshot([2]);
    reveal();
    assert.ok(state.stepReveal.value);
    assert.equal(state.hasFocusChanges(state.stepReveal.value.changes), false);
    assert.equal(state.reveals.length, 1);
    assert.deepEqual([...state.stepVisibleEntityIds], [1]);
    assert.equal(state.expandedDetailId.value, null);
  });
})();

// ── transition_model ──
await (async () => {
  function snapshot(ids, edges = []) {
    return {
      entityIds: new Set(ids),
      hierarchyEdges: edges,
      currentTimepointByEntity: new Map(),
    };
  }

  const baseData = {
    entities: [
      { id: 1, title: "甲司", type: "机构" },
      { id: 2, title: "乙司", type: "机构" },
      { id: 3, title: "丙司", type: "机构" },
      { id: 10, title: "旧上级", type: "机构" },
      { id: 11, title: "新上级", type: "机构" },
    ],
    timepoints: {
      1: [
        { id: 101, time: "熙宁二年", year_start: 1069, year_end: 1069, time_type: "exact", event: "置甲司", lifecycle_effect: "activate" },
        { id: 102, time: "元丰三年", year_start: 1080, year_end: 1080, time_type: "exact", event: "罢甲司", lifecycle_effect: "deactivate" },
        { id: 103, time: "元祐元年", year_start: 1086, year_end: 1086, time_type: "exact", event: "复置甲司", lifecycle_effect: "activate" },
      ],
      2: [{ id: 201, time: "元丰三年", year_start: 1080, year_end: 1080, time_type: "exact", event: "置乙司", lifecycle_effect: "activate" }],
      3: [{ id: 301, time: "元丰五年", year_start: 1082, year_end: 1082, time_type: "exact", event: "置丙司", lifecycle_effect: "activate" }],
      10: [{ id: 1001, time: "宋初", year_start: 960, year_end: 960, time_type: "exact", event: "旧上级", lifecycle_effect: "activate" }],
      11: [{ id: 1101, time: "元丰三年", year_start: 1080, year_end: 1080, time_type: "exact", event: "新上级", lifecycle_effect: "activate" }],
    },
    hierarchyEdges: [
      { id: 501, parent: 10, child: 1, states: [{ id: 501, subject_timepoint_id: 1001, object_timepoint_id: 101 }] },
      { id: 502, parent: 11, child: 1, states: [{ id: 502, effective_year: 1080, object_timepoint_id: 102 }] },
    ],
    changeRelations: [
      {
        id: 601,
        relation_type: "前后演变",
        classification_status: "unclassified",
        display_relation_type: "前后演变（未分类）",
        source: 1,
        target: 2,
        source_timepoint_id: 102,
        target_timepoint_id: 201,
        quotation: "甲司罢，以乙司承之。",
      },
    ],
    citations: {
      R601: [{ id: 1, citation: "《某书》卷一", quotation: "甲司罢，以乙司承之。" }],
      T103: [{ id: 2, citation: "《某书》卷二", quotation: "复置甲司。" }],
    },
  };

  test("结构变化索引区分新设、撤销、恢复、改隶和明确关系", () => {
    const index = buildStructuralChangeIndex(baseData);
    assert.deepEqual(
      changesForEntity(index, 1).map((change) => [change.eventYear, change.type]),
      [
        [1069, "create"],
        [1080, "unclassified"],
        [1080, "reparent"],
        [1080, "remove"],
        [1086, "restore"],
      ],
    );
    assert.equal(changesForEntity(index, 1)[1].citations[0].citation, "《某书》卷一");
    assert.equal(
      changesForEntity(index, 10).some((change) => (
        change.type === "reparent"
        && change.previousParentId === 10
        && change.nextParentId === 11
      )),
      true,
    );
    assert.equal(
      changesForEntity(index, 11).some((change) => (
        change.type === "reparent"
        && change.previousParentId === 10
        && change.nextParentId === 11
      )),
      true,
    );
  });

  test("同一年存在多个上级时不生成改隶记录", () => {
    const data = {
      entities: [
        { id: 1, title: "甲司", type: "机构" },
        { id: 2, title: "乙司", type: "机构" },
        { id: 3, title: "丙司", type: "机构" },
        { id: 4, title: "丁院", type: "机构" },
      ],
      timepoints: {
        1: [{ id: 101, year_start: 1000, year_end: 1000, time_type: "exact", event: "甲司统属丁院", lifecycle_effect: "preserve" }],
        2: [{ id: 201, year_start: 1050, year_end: 1050, time_type: "exact", event: "乙司统属丁院", lifecycle_effect: "preserve" }],
        3: [{ id: 301, year_start: 1050, year_end: 1050, time_type: "exact", event: "丙司统属丁院", lifecycle_effect: "preserve" }],
        4: [
          { id: 401, year_start: 1000, year_end: 1000, time_type: "exact", event: "隶甲司", lifecycle_effect: "preserve" },
          { id: 402, year_start: 1050, year_end: 1050, time_type: "exact", event: "同年有两项上下级记载", lifecycle_effect: "preserve" },
        ],
      },
      hierarchyEdges: [
        { id: 501, parent: 1, child: 4, states: [{ id: 501, subject_timepoint_id: 101, object_timepoint_id: 401 }] },
        { id: 502, parent: 2, child: 4, states: [{ id: 502, subject_timepoint_id: 201, object_timepoint_id: 402 }] },
        { id: 503, parent: 3, child: 4, states: [{ id: 503, subject_timepoint_id: 301, object_timepoint_id: 402 }] },
      ],
      changeRelations: [],
    };

    const index = buildStructuralChangeIndex(data);
    assert.equal(changesForEntity(index, 4).some((change) => change.type === "reparent"), false);
  });

  test("明确标记的改置和隶属变化进入节点结构变化索引", () => {
    const data = {
      entities: [{ id: 1, title: "甲司", type: "机构" }],
      timepoints: {
        1: [
          {
            id: 101,
            time: "熙宁三年",
            year_start: 1070,
            year_end: 1070,
            time_type: "exact",
            event: "由旧司改置",
            event_type: "reorganize",
            lifecycle_effect: "preserve",
          },
          {
            id: 102,
            time: "元丰五年",
            year_start: 1082,
            year_end: 1082,
            time_type: "exact",
            event: "下属乙所改隶于此",
            event_type: "affiliation_change",
            lifecycle_effect: "preserve",
          },
        ],
      },
      hierarchyEdges: [],
      changeRelations: [],
      citations: {},
    };
    const index = buildStructuralChangeIndex(data);
    assert.deepEqual(
      changesForEntity(index, 1).map((change) => [change.eventYear, change.type]),
      [[1070, "reorganize"], [1082, "reparent"]],
    );
    const summary = changeSummaryForEntity(index, 1, 1080);
    assert.deepEqual(summary.past, { year: 1070, distance: 10, count: 1 });
    assert.deepEqual(summary.future, { year: 1082, distance: 2, count: 1 });
  });

  test("层级边已记录的改隶时间点不会重复计为结构事件", () => {
    const data = {
      entities: [
        { id: 1, title: "甲司", type: "机构" },
        { id: 2, title: "乙司", type: "机构" },
        { id: 3, title: "丙所", type: "机构" },
      ],
      timepoints: {
        1: [{ id: 101, year_start: 1000, year_end: 1000, time_type: "exact", lifecycle_effect: "preserve" }],
        2: [{ id: 201, year_start: 1050, year_end: 1050, time_type: "exact", lifecycle_effect: "preserve" }],
        3: [
          { id: 301, year_start: 1000, year_end: 1000, time_type: "exact", lifecycle_effect: "preserve" },
          {
            id: 302,
            year_start: 1050,
            year_end: 1050,
            time_type: "exact",
            event: "改隶乙司",
            event_type: "affiliation_change",
            lifecycle_effect: "preserve",
          },
        ],
      },
      hierarchyEdges: [
        { id: 501, parent: 1, child: 3, states: [{ id: 501, subject_timepoint_id: 101, object_timepoint_id: 301 }] },
        { id: 502, parent: 2, child: 3, states: [{ id: 502, subject_timepoint_id: 201, object_timepoint_id: 302 }] },
      ],
      changeRelations: [],
      citations: {},
    };
    const changes = changesForEntity(buildStructuralChangeIndex(data), 3);
    assert.equal(changes.filter((change) => change.eventYear === 1050).length, 1);
    assert.equal(changes[0].type, "reparent");
  });

  test("变化提示返回最近过去、同年数量和最近未来", () => {
    const index = buildStructuralChangeIndex(baseData);
    const summary = changeSummaryForEntity(index, 1, 1080);
    assert.deepEqual(summary.past, { year: 1069, distance: 11, count: 1 });
    assert.deepEqual(summary.current, { year: 1080, distance: 0, count: 3 });
    assert.deepEqual(summary.future, { year: 1086, distance: 6, count: 1 });
  });

  test("虚拟组聚合时同一关系不会按两个成员重复计数", () => {
    const index = buildStructuralChangeIndex(baseData);
    const summary = changeSummaryForEntities(index, [1, 2], 1080);
    assert.equal(summary.current.count, 4);
  });

  test("虚拟组演变轨按时间排序且不会重复列出成员之间的同一关系", () => {
    const index = buildStructuralChangeIndex(baseData);
    const changes = changesForEntities(index, [1, 2]);
    assert.equal(changes.filter((change) => change.key === "explicit:relation:601").length, 1);
    assert.deepEqual(changes.map((change) => change.eventYear), [1069, 1080, 1080, 1080, 1080, 1086]);
  });

  test("年度快照变化优先保留显式演变并识别改隶", () => {
    const index = buildStructuralChangeIndex(baseData);
    const changes = buildSnapshotTransition({
      data: baseData,
      index,
      fromSnapshot: snapshot([1, 10], [{ parent: 10, child: 1 }]),
      toSnapshot: snapshot([2, 10, 11], [{ parent: 11, child: 2 }]),
      fromYear: 1069,
      toYear: 1080,
      focusEntityId: 1,
    });
    assert.equal(changes.some((change) => change.type === "unclassified"), true);
    assert.equal(changes.some((change) => change.type === "remove" && change.sourceIds[0] === 1), false);
    assert.equal(changes.some((change) => change.type === "create" && change.targetIds[0] === 2), false);
  });

  test("年度快照不为上下级未变的持续实体生成伪位置变化", () => {
    const changes = buildSnapshotTransition({
      data: baseData,
      fromSnapshot: snapshot([1, 3, 10], [
        { parent: 10, child: 1 },
        { parent: 10, child: 3 },
      ]),
      toSnapshot: snapshot([1, 3, 10, 11], [
        { parent: 11, child: 1 },
        { parent: 10, child: 3 },
      ]),
      fromYear: 1069,
      toYear: 1080,
    });
    assert.equal(changes.some((change) => change.type === "move"), false);
    assert.equal(changes.some((change) => (
      change.type === "reparent" && change.targetIds[0] === 1
    )), true);
    assert.equal(changes.some((change) => change.targetIds[0] === 3), false);
  });

  test("无来源的新设只标为目标位置出现", () => {
    const data = { ...baseData, changeRelations: [] };
    const changes = buildSnapshotTransition({
      data,
      fromSnapshot: snapshot([1]),
      toSnapshot: snapshot([1, 3]),
      fromYear: 1080,
      toYear: 1082,
    });
    const created = changes.find((change) => change.targetIds.includes(3));
    assert.equal(created.type, "create");
    assert.deepEqual(created.sourceIds, []);
  });

  test("明确一对一演变可跟随后继，多端点不自动选择", () => {
    const oneToOne = [{ type: "unclassified", sourceIds: [1], targetIds: [2] }];
    assert.deepEqual(resolveTransitionSelection({
      changes: oneToOne,
      currentEntityId: 1,
      targetSnapshot: snapshot([2]),
      fromYear: 1069,
      toYear: 1080,
    }).entityId, 2);

    const multi = [{ type: "unclassified", sourceIds: [1], targetIds: [2, 3] }];
    const result = resolveTransitionSelection({
      changes: multi,
      currentEntityId: 1,
      targetSnapshot: snapshot([2, 3]),
      fromYear: 1069,
      toYear: 1080,
    });
    assert.equal(result.entityId, 1);
    assert.equal(result.reason, "context-only");
  });

  test("同一实体仍存在时始终保持当前选择", () => {
    const result = resolveTransitionSelection({
      changes: [],
      currentEntityId: 1,
      targetSnapshot: snapshot([1]),
      fromYear: 1069,
      toYear: 1080,
    });
    assert.deepEqual(result, { entityId: 1, reason: "same-entity", change: null });
  });
})();
