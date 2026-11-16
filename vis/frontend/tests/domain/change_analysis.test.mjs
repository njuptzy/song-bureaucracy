import assert from "node:assert/strict";
import test from "node:test";
import { buildMomentSnapshot, intraYearFraction, timepointMoment } from "../../src/domain/snapshot.js";
import { intraYearStages, focusFacts, diffFocusFacts } from "../../src/domain/transition_model.js";
import { focusChangeSteps, groupChangeTimeline, diffYearStates, primaryChangeKind, yearState, hashText, observedGhostPlacementForMoment } from "../../src/domain/change_analysis.js";

// ── collective_change_navigation ──
await (async () => {
  function focusChangeSummary(data, focusId, moment, options) {
    const steps = focusChangeSteps(data, focusId, moment, options);
    let step = steps.next();
    while (!step.done) step = steps.next();
    return step.value;
  }

  const march = 983 + intraYearFraction(3, false);

  const march7 = 983 + intraYearFraction(3, false, 7);

  function fixture() {
    return {
      entities: [1,2,3,9].map(id => ({id, title: `机构${id}`, type:'机构'})),
      timepoints: Object.fromEntries([1,2,3,9].map(id => [id, [{id:id*10, entity_id:id,
        time_type:'exact',year_start:960,year_end:960,event:'设置',lifecycle_effect:'activate'}]])),
      hierarchyEdges: [{parent:1,child:2,periods:[{start:960,end:1127}]}],
      staffEdges: [], evolutionEdges: [],
      collectiveInstanceEdges: [{id:100,collective:9,instance:2,periods:[{start:983,end:993}],
        states:[{id:100,effective_year:march,effective_moment:march}]}],
    };
  }

  test('统称记录独立生效不触发年内阶段、变化计数或前后跳转，原始分组关系保留', () => {
    const data=fixture();
    const before=buildMomentSnapshot(data,983);
    const after=buildMomentSnapshot(data,march);
    assert.deepEqual(after.relationEvents,[]);
    assert.deepEqual(after.hierarchyEdges,before.hierarchyEdges);
    assert.deepEqual(diffFocusFacts(focusFacts(before,1),focusFacts(after,1)).relationChanges,[]);
    assert.deepEqual(intraYearStages(data,983,1),[]);
    const summary=focusChangeSummary(data,1,983,{yearMin:983,yearMax:984});
    assert.ok(!summary.future);
    assert.ok(!focusChangeSummary(data,1,march,{yearMin:983,yearMax:984}).past);
    assert.equal(data.collectiveInstanceEdges.length,1);
  });

  test('跳过统称记录后仍定位三月七日的真实机构出现与关系事件', () => {
    const data=fixture();
    data.timepoints[3]=[{id:30,entity_id:3,time_type:'exact',year_start:983,year_end:983,
      month:3,day:7,month_text:'三月',day_text:'七日',event:'设置',lifecycle_effect:'activate'}];
    data.hierarchyEdges.push({parent:1,child:3,states:[{id:101,effective_year:march7,effective_moment:march7,
      object_timepoint_id:30}],periods:[{start:983,end:1127}]});
    data.evolutionEdges.push({id:102,source:2,target:3,states:[{id:102,effective_year:march7,effective_moment:march7,
      object_timepoint_id:30}],periods:[{start:983,end:983}]});
    const summary=focusChangeSummary(data,1,983,{yearMin:983,yearMax:984});
    assert.equal(summary.future.moment,march7);
    assert.ok(summary.future.changes.relationChanges.some(e=>e.relationType==='前后演变'));
    assert.ok(!intraYearStages(data,983,1).some(s=>s.moment===march));
  });
})();

// ── focus_change_navigation ──
await (async () => {
  function focusChangeSummary(data, focusId, moment, options) {
    const steps = focusChangeSteps(data, focusId, moment, options);
    let step = steps.next();
    while (!step.done) step = steps.next();
    return step.value;
  }

  const may = { time_type: "exact", year_start: 993, month: 5, day: 21, month_text: "五月", day_text: "二十一日" };

  const october = { time_type: "exact", year_start: 993, month: 10, month_text: "十月" };

  const first = timepointMoment(may);

  const second = timepointMoment(october);

  const snapshot = (ids = [1], hierarchyEdges = [], staffEdges = []) => ({ entityIds: new Set(ids), hierarchyEdges, staffEdges });

  function runSteps(data, id, moment, options) {
    const iterator = focusChangeSteps(data, id, moment, options);
    let inspected = 0;
    let step = iterator.next();
    while (!step.done) { inspected += 1; step = iterator.next(); }
    return { result: step.value, inspected };
  }

  test("right circle preserves later same-year changes and left circle finds the previous moment", () => {
    const data = { timepoints: { 1: [may, october] } };
    const buildSnapshot = (_, moment) => snapshot(moment >= first && moment < second ? [1] : []);
    const options = { yearMin: 993, yearMax: 994, buildSnapshot };
    assert.equal(focusChangeSummary(data, 1, 993, options).future.moment, first);
    const atMay = focusChangeSummary(data, 1, first, options);
    assert.equal(atMay.future.moment, second);
    assert.equal(atMay.future.label, "十月");
    assert.equal(atMay.future.distance, 0);
    assert.equal(focusChangeSummary(data, 1, second, options).past.moment, first);
    assert.equal(focusChangeSummary(data, 1, 993.9999, options).past.moment, second);
  });

  test("global candidates catch indirect structural effects outside the focus neighborhood", () => {
    const data = { timepoints: { 900: [may] } };
    const buildSnapshot = (_, moment) => snapshot([1, 2], moment < first ? [{ parent: 1, child: 2 }] : []);
    const result = focusChangeSummary(data, 1, 993, { yearMin: 993, yearMax: 994, buildSnapshot });
    assert.equal(result.future.moment, first);
    assert.deepEqual(result.future.changes.childrenRemoved, [2]);
  });

  test("year-only predecessor changes, relation states and interval boundaries are candidates", () => {
    const data = {
      timepoints: {}, evolutionEdges: [{ source: 2, target: 1 }],
      staffEdges: [{ org: 1, official: 3, states: [{ effective_year: 994 }], periods: [{ start: 994, end: 994 }] }],
    };
    const buildSnapshot = (_, moment) => snapshot(moment >= 994 ? [1, 2] : [1], [], moment >= 994 && moment < 995 ? [{ org: 1, official: 3, staff_quota: 2 }] : []);
    const options = { yearMin: 993, yearMax: 995, buildSnapshot };
    const result = focusChangeSummary(data, 1, 993.9999, options);
    assert.equal(result.future.year, 994);
    assert.deepEqual(result.future.changes.appeared, [2]);
    assert.equal(focusChangeSummary(data, 1, 994, options).future.year, 995);
  });

  test("no synthetic appearance at range start; unrelated records do not count", () => {
    const data = { timepoints: { 900: [may, october] } };
    const buildSnapshot = () => snapshot([1]);
    assert.deepEqual(focusChangeSummary(data, 1, 993.5, { yearMin: 993, yearMax: 994, buildSnapshot }), { past: null, current: null, future: null, total: 0 });
  });

  test("snapshot builder and dataset identity isolate cached facts", () => {
    const data = { timepoints: { 1: [may] } };
    const options = { yearMin: 993, yearMax: 993 };
    assert.equal(focusChangeSummary(data, 1, 993, { ...options, buildSnapshot: () => snapshot([1]) }).future, null);
    assert.equal(focusChangeSummary(data, 1, 993, { ...options, buildSnapshot: (_, moment) => snapshot(moment >= first ? [1] : []) }).future.moment, first);
  });

  test("blank spans longer than the facts cache are reused during consecutive navigation", () => {
    const data = { timepoints: {} };
    let builds = 0;
    const buildSnapshot = () => { builds += 1; return snapshot([1]); };
    const options = { yearMin: 960, yearMax: 1279, buildSnapshot };
    assert.equal(focusChangeSummary(data, 1, 1100, options).total, 0);
    assert.ok(builds > 128);
    const initialBuilds = builds;
    assert.equal(focusChangeSummary(data, 1, 1101, options).total, 0);
    const afterCrossingCurrentCandidate = builds;
    // The candidate at the first query's current moment was intentionally skipped.
    assert.ok(afterCrossingCurrentCandidate - initialBuilds <= 2);
    assert.equal(focusChangeSummary(data, 1, 1102, options).total, 0);
    assert.equal(focusChangeSummary(data, 1, 1100, options).total, 0);
    assert.equal(builds, afterCrossingCurrentCandidate);
  });

  test("cached changes recompute distance and isolate focus, range, builder and dataset", () => {
    const data = { timepoints: {} };
    let builds = 0;
    const buildSnapshot = (_, moment) => {
      builds += 1;
      return snapshot(moment >= 1200 ? [1, 2] : [2]);
    };
    const options = { yearMin: 960, yearMax: 1279, buildSnapshot };
    const firstResult = focusChangeSummary(data, 1, 1100, options);
    assert.equal(firstResult.future.distance, 100);
    const secondResult = focusChangeSummary(data, 1, 1110, options);
    assert.equal(secondResult.future.distance, 90);
    assert.equal(firstResult.future.distance, 100);
    assert.equal(focusChangeSummary(data, 2, 1100, options).total, 0);
    assert.equal(focusChangeSummary(data, 1, 1100, { ...options, yearMax: 1199 }).future, null);
    assert.equal(focusChangeSummary(data, 1, 1100, { ...options, buildSnapshot: () => snapshot([1]) }).total, 0);
    const initialBuilds = builds;
    assert.equal(focusChangeSummary({ timepoints: {} }, 1, 1100, options).future.year, 1200);
    assert.ok(builds > initialBuilds);
  });

  test("circles include a deep leaf's later-month establishment and abolition but skip another tree", () => {
    const july = { time_type: "exact", year_start: 993, month: 7, month_text: "七月" };
    const unrelatedMoment = timepointMoment(july);
    const data = { timepoints: { 4: [may, october], 91: [july] } };
    const buildSnapshot = (_, moment) => {
      const leafExists = moment >= first && moment < second;
      const unrelatedExists = moment >= unrelatedMoment;
      return snapshot(
        [1, 2, 3, 90, ...(leafExists ? [4] : []), ...(unrelatedExists ? [91] : [])],
        [
          { parent: 1, child: 2 }, { parent: 2, child: 3 },
          ...(leafExists ? [{ parent: 3, child: 4 }] : []),
          ...(unrelatedExists ? [{ parent: 90, child: 91 }] : []),
        ],
      );
    };
    const options = { yearMin: 993, yearMax: 994, buildSnapshot };
    const established = focusChangeSummary(data, 1, 993, options).future;
    assert.equal(established.moment, first);
    assert.deepEqual(established.changes.childrenAdded, []);
    assert.deepEqual(established.changes.descendantChanges, [
      { id: 4, from: [], to: [3], existsBefore: false, existsAfter: true, inScopeBefore: false, inScopeAfter: true },
    ]);
    const abolished = focusChangeSummary(data, 1, first, options).future;
    assert.equal(abolished.moment, second);
    assert.equal(abolished.distance, 0);
    assert.deepEqual(abolished.changes.descendantChanges, [
      { id: 4, from: [3], to: [], existsBefore: true, existsAfter: false, inScopeBefore: true, inScopeAfter: false },
    ]);
    assert.equal(focusChangeSummary(data, 1, second, options).past.moment, first);
    assert.equal(focusChangeSummary(data, 1, second, options).future, null);
  });

  test("circles include staffing quota changes at a grandchild institution", () => {
    const data = { timepoints: { 30: [may, october] } };
    const buildSnapshot = (_, moment) => snapshot(
      [1, 2, 3, 30],
      [{ parent: 1, child: 2 }, { parent: 2, child: 3 }],
      moment >= second ? [] : [{ org: 3, official: 30, staff_quota: moment >= first ? 4 : 2 }],
    );
    const options = { yearMin: 993, yearMax: 994, buildSnapshot };
    const changed = focusChangeSummary(data, 1, 993, options).future;
    assert.equal(changed.moment, first);
    assert.deepEqual(changed.changes.staffChanged, []);
    assert.deepEqual(changed.changes.descendantStaffChanges, [
      { org: 3, official: 30, kind: "changed", from: 2, to: 4 },
    ]);
    const removed = focusChangeSummary(data, 1, first, options).future;
    assert.equal(removed.moment, second);
    assert.deepEqual(removed.changes.descendantStaffChanges, [
      { org: 3, official: 30, kind: "removed", from: 4, to: null },
    ]);
  });

  test("dependency candidates skip unrelated dated records without changing production snapshot results", () => {
    const data = {
      entities: [{ id: 1, type: "机构", title: "观察机构" }, { id: 90, type: "机构", title: "其他机构" }],
      timepoints: {
        1: [{ id: 1, time_type: "exact", year_start: 960, event_type: "establish", lifecycle_effect: "activate", event: "置" }],
        90: Array.from({ length: 100 }, (_, i) => ({ id: 90 + i, time_type: "exact", year_start: 961 + i, month: 5, event: "记载" })),
      },
      hierarchyEdges: [], staffEdges: [],
    };
    const options = { yearMin: 960, yearMax: 1100 };
    const optimized = runSteps(structuredClone(data), 1, 980, options);
    const reference = runSteps(structuredClone(data), 1, 980, { ...options, candidateMode: "global" });
    assert.deepEqual(optimized.result, reference.result);
    assert.ok(optimized.inspected < reference.inspected / 10);
  });

  test("dependency candidates retain historical ancestors, future deep descendants and their staff metadata", () => {
    let serial = 0;
    const point = (year, month = null, lifecycle_effect = "activate", extra = {}) => ({
      id: ++serial, time_type: "exact", year_start: year, month, month_text: month ? `${month}月` : "",
      event: lifecycle_effect === "deactivate" ? "罢" : "置", lifecycle_effect, ...extra,
    });
    const data = {
      entities: [1, 2, 3, 4, 10, 30, 90].map(id => ({ id, type: id === 30 ? "官职" : "机构", title: String(id) })),
      timepoints: {
        1: [point(960)], 2: [point(960)], 3: [point(994, 5)], 4: [point(994, 7)],
        10: [point(960), point(995, 4, "deactivate"), point(996, 3)],
        30: [point(994, 8, "activate", { attr_grade: "正五品" }), point(994, 9, "preserve", { attr_grade: "正四品" })],
        90: [point(993, 7), point(995, 2)],
      },
      hierarchyEdges: [
        { parent: 10, child: 1, states: [{ effective_year: 960 }] },
        { parent: 1, child: 2, states: [{ effective_year: 960 }] },
        { parent: 2, child: 3, states: [{ effective_year: 994 }] },
        { parent: 3, child: 4, states: [{ effective_year: 994 }] },
      ],
      staffEdges: [{ org: 4, official: 30, states: [{ effective_year: 994, staff_quota: "2" }] }],
    };
    for (const moment of [993, 994, 994.5, 994.7, 995, 995.5, 996, 997]) {
      const options = { yearMin: 992, yearMax: 998 };
      assert.deepEqual(
        focusChangeSummary(structuredClone(data), 1, moment, options),
        focusChangeSummary(structuredClone(data), 1, moment, { ...options, candidateMode: "global" }),
        `moment ${moment}`,
      );
    }
  });

  test("dependency candidates include expiry of temporary year-only evidence", () => {
    const data = {
      entities: [{ id: 1, type: "机构", title: "临时机构" }],
      timepoints: { 1: [{ id: 1, time_type: "exact", year_start: 993, event: "置", lifecycle_effect: "activate", attr_category: "单次存在证据" }] },
      hierarchyEdges: [], staffEdges: [],
    };
    const result = focusChangeSummary(data, 1, 993, { yearMin: 990, yearMax: 999 });
    assert.equal(result.future.moment, 994);
    assert.deepEqual(result.future.changes.disappeared, [1]);
  });

  test("relevant predecessor reuse does not report old relations when a subtree enters scope", () => {
    const data = {
      entities: [1, 2, 3, 90].map(id => ({ id, type: "机构", title: String(id) })),
      timepoints: Object.fromEntries([1, 2, 3, 90].map(id => [id, [{
        id, time_type: "exact", year_start: 960, event: "置", lifecycle_effect: "activate",
      }]])),
      hierarchyEdges: [{ parent: 1, child: 2, states: [{ effective_year: 990 }] }],
      staffEdges: [],
      collectiveInstanceEdges: [{ id: 100, collective: 3, instance: 2, states: [{ effective_year: 970 }] }],
    };
    // The unrelated records between the relation and the reparenting must not
    // force extra predecessor snapshots, nor turn the old relation into a new one.
    data.timepoints[90].push(...Array.from({ length: 15 }, (_, i) => ({
      id: 200 + i, time_type: "exact", year_start: 971 + i, event: "记载", lifecycle_effect: "preserve",
    })));
    const options = { yearMin: 960, yearMax: 995 };
    for (const moment of [959, 970, 989, 990, 996]) {
      const optimized = focusChangeSummary(structuredClone(data), 1, moment, options);
      const oracle = focusChangeSummary(structuredClone(data), 1, moment, { ...options, candidateMode: "global" });
      assert.deepEqual(optimized, oracle, `moment ${moment}`);
    }
    const next = focusChangeSummary(data, 1, 989, options).future;
    assert.equal(next.moment, 990);
    assert.deepEqual(next.changes.relationChanges, []);
    assert.deepEqual(next.changes.childrenAdded, [2]);
    // Both modes on the same data must have separately keyed verdict caches.
    assert.deepEqual(focusChangeSummary(data, 1, 989, options),
      focusChangeSummary(data, 1, 989, { ...options, candidateMode: "global" }));
  });
})();

// ── group_change_marks ──
await (async () => {
  const belongs = (parents) => parents.includes(1);

  const initialState = {
    ids: new Set([1, 2, 3]),
    parentsOf: new Map([[2, [1]], [3, [9]]]),
  };

  test("由机构的改隶、新设、撤销推出分组成员进出", () => {
    const entityChanges = new Map([
      [2, [{ year: 1082, kinds: ["reparent"], parentsFrom: [1], parentsTo: [7] }]],
      [3, [{ year: 1000, kinds: ["reparent"], parentsFrom: [9], parentsTo: [1] }]],
      [4, [{ year: 1000, kinds: ["appear"], parentsTo: [1] }, { year: 1082, kinds: ["disappear"], parentsFrom: [1] }]],
      [5, [{ year: 1010, kinds: ["childAdded"], childrenAdded: [6] }]],
    ]);
    assert.deepEqual(groupChangeTimeline({ candidateIds: [2, 3, 4, 5], belongs, initialState, entityChanges }), [
      { year: 1000, kinds: ["childAdded"], childrenAdded: [3, 4] },
      { year: 1082, kinds: ["childRemoved"], childrenRemoved: [2, 4] },
    ]);
  });

  test("成员从无到有记为出现，从有到无记为消失", () => {
    const entityChanges = new Map([
      [2, [{ year: 1082, kinds: ["disappear"], parentsFrom: [1] }, { year: 1100, kinds: ["appear"], parentsTo: [1] }]],
    ]);
    assert.deepEqual(groupChangeTimeline({ candidateIds: [2], belongs, initialState, entityChanges }), [
      { year: 1082, kinds: ["disappear"], childrenRemoved: [2] },
      { year: 1100, kinds: ["appear"], childrenAdded: [2] },
    ]);
  });

  test("不在组内的机构变化、以及组内机构自身的下级增减都不计入", () => {
    const entityChanges = new Map([
      [2, [{ year: 1050, kinds: ["childAdded"], childrenAdded: [8] }]],
      [3, [{ year: 1060, kinds: ["reparent"], parentsFrom: [9], parentsTo: [7] }]],
    ]);
    assert.deepEqual(groupChangeTimeline({ candidateIds: [2, 3], belongs, initialState, entityChanges }), []);
  });
})();

// ── node_change_marks ──
await (async () => {
  const tracked = new Set([1, 2, 3, 4, 5]);

  const state = (ids, edges) => yearState({ entityIds: ids, hierarchyEdges: edges }, tracked);

  test("截面只保留追踪实体，且两端都存在的边才算上下级", () => {
    const s = state([1, 2, 9], [{ parent: 1, child: 2 }, { parent: 1, child: 3 }, { parent: 9, child: 2 }]);
    assert.deepEqual([...s.ids], [1, 2]);
    assert.deepEqual(s.parentsOf.get(2), [1]);
    assert.deepEqual([...s.childrenOf.get(1)], [2]);
  });

  test("识别新设、撤销、改隶与下级增减", () => {
    // 1 为上级，2 从 1 改隶 5；3 在 1 下被撤销；4 新设于 1 下
    const prev = state([1, 2, 3, 5], [{ parent: 1, child: 2 }, { parent: 1, child: 3 }]);
    const next = state([1, 2, 4, 5], [{ parent: 5, child: 2 }, { parent: 1, child: 4 }]);
    const result = diffYearStates(prev, next, 1082);

    assert.deepEqual(result.get(2), [{ year: 1082, kinds: ["reparent"], parentsFrom: [1], parentsTo: [5] }]);
    assert.deepEqual(result.get(3), [{ year: 1082, kinds: ["disappear"], parentsFrom: [1] }]);
    assert.deepEqual(result.get(4), [{ year: 1082, kinds: ["appear"], parentsTo: [1] }]);
    assert.deepEqual(result.get(1), [{
      year: 1082,
      kinds: ["childRemoved", "childAdded"],
      childrenRemoved: [2, 3],
      childrenAdded: [4],
    }]);
    assert.deepEqual(result.get(5), [{ year: 1082, kinds: ["childAdded"], childrenAdded: [2] }]);
  });

  test("没有变化的年份不产生记录；出现当年不重复记下级新增", () => {
    const a = state([1, 2], [{ parent: 1, child: 2 }]);
    assert.equal(diffYearStates(a, state([1, 2], [{ parent: 1, child: 2 }]), 1000).size, 0);
    const appearing = diffYearStates(state([], []), a, 960);
    assert.deepEqual(appearing.get(1), [{ year: 960, kinds: ["appear"], parentsTo: [] }]);
  });

  test("同一年多种变化时以撤销、新设、改隶、下级增减的次序取主类型", () => {
    assert.equal(primaryChangeKind({ kinds: ["reparent", "childAdded"] }), "reparent");
    assert.equal(primaryChangeKind({ kinds: [] }), null);
  });

  test("数据指纹稳定且对内容变化敏感", () => {
    assert.equal(hashText("三司"), hashText("三司"));
    assert.notEqual(hashText("三司"), hashText("三部"));
    assert.match(hashText(""), /^811c9dc5-0$/);
  });

  test("编制增减与员额变化只记在前后两年都存在的机构上", () => {
    const withStaff = (ids, staff) => yearState({ entityIds: ids, hierarchyEdges: [], staffEdges: staff }, tracked);
    const prev = withStaff([1], [{ org: 1, official: 7, staff_quota: 1 }, { org: 1, official: 8, staff_quota: 2 }]);
    const next = withStaff([1], [{ org: 1, official: 7, staff_quota: 2 }, { org: 1, official: 9, staff_quota: "" }]);
    assert.deepEqual(diffYearStates(prev, next, 1027).get(1), [{
      year: 1027,
      kinds: ["staffRemoved", "staffAdded", "staffChanged"],
      staffRemoved: [8],
      staffAdded: [9],
      staffChanged: [7],
    }]);
  });
})();

// ── observed_ghost ──
await (async () => {
  const point = (year, month) => ({ time_type: "exact", year_start: year, year_end: year, month });

  function fixture() {
    const data = {
      timepoints: { 1: [point(983, 3), point(993, 5), point(993, 10)], 2: [point(992, 1)] },
      hierarchyEdges: [{ parent: 2, child: 1 }, { parent: 3, child: 1 }],
    };
    const [gone, restored, goneAgain] = data.timepoints[1].map(timepointMoment);
    const buildSnapshot = (_, moment) => {
      const present = moment < gone || (moment >= restored && moment < goneAgain);
      return {
        entityIds: new Set([2, 3, ...(present ? [1] : [])]),
        hierarchyEdges: present ? [{ parent: moment < gone ? 2 : 3, child: 1 }] : [],
      };
    };
    return { data, buildSnapshot, gone, restored, goneAgain };
  }

  test("撤销后跨年持续保留原位置，不提前挪去未来复置位置", () => {
    const { data, buildSnapshot } = fixture();
    assert.deepEqual(observedGhostPlacementForMoment(data, 1, 984, { buildSnapshot }), { id: 1, tag: "已撤", parent: 2 });
  });

  test("同年设撤的净零年份仍取最近一次撤销前的上级", () => {
    const { data, buildSnapshot, restored, goneAgain } = fixture();
    assert.equal(observedGhostPlacementForMoment(data, 1, restored, { buildSnapshot }), null);
    assert.deepEqual(observedGhostPlacementForMoment(data, 1, goneAgain, { buildSnapshot }), { id: 1, tag: "已撤", parent: 3 });
    assert.deepEqual(observedGhostPlacementForMoment(data, 1, 994, { buildSnapshot }), { id: 1, tag: "已撤", parent: 3 });
  });

  test("尚未设立使用未来首次存在时的上级，失效上级退回根", () => {
    const data = { timepoints: { 1: [point(993, 5)] }, hierarchyEdges: [{ parent: 2, child: 1 }] };
    const start = timepointMoment(data.timepoints[1][0]);
    for (const parentAlive of [true, false]) {
      const buildSnapshot = (_, moment) => ({
        entityIds: new Set([...(parentAlive || moment >= start ? [2] : []), ...(moment >= start ? [1] : [])]),
        hierarchyEdges: moment >= start ? [{ parent: 2, child: 1 }] : [],
      });
      assert.deepEqual(observedGhostPlacementForMoment(data, 1, 990, { buildSnapshot }), { id: 1, tag: "未设", parent: parentAlive ? 2 : null });
    }
  });

  test("相关上级时间点引发的撤销也保留撤前位置，不只检查自身生命周期", () => {
    const data = { timepoints: { 1: [point(970)], 2: [point(980, 4)] }, hierarchyEdges: [{ parent: 2, child: 1 }] };
    const gone = timepointMoment(data.timepoints[2][0]);
    const buildSnapshot = (_, moment) => ({
      entityIds: new Set(moment < gone ? [1, 2] : []),
      hierarchyEdges: moment < gone ? [{ parent: 2, child: 1 }] : [],
    });
    assert.deepEqual(observedGhostPlacementForMoment(data, 1, 981, { buildSnapshot }), { id: 1, tag: "已撤", parent: null });
  });

  test("缓存相关时刻的紧凑事实，重复查询仅获取当前截面", () => {
    const { data, buildSnapshot: original } = fixture();
    let calls = 0;
    const buildSnapshot = (...args) => { calls += 1; return original(...args); };
    observedGhostPlacementForMoment(data, 1, 994, { buildSnapshot });
    const firstCalls = calls;
    observedGhostPlacementForMoment(data, 1, 994, { buildSnapshot });
    assert.equal(calls, firstCalls + 1);
  });

  test("复用当前截面时不重新构建当前时刻", () => {
    const { data, buildSnapshot: original } = fixture();
    const currentSnapshot = original(data, 994.9999);
    const probes = [];
    const buildSnapshot = (...args) => { probes.push(args[1]); return original(...args); };
    assert.deepEqual(observedGhostPlacementForMoment(data, 1, 994.9999, { buildSnapshot, currentSnapshot }), {
      id: 1, tag: "已撤", parent: 3,
    });
    assert.equal(probes.includes(994.9999), false);
    const calls = probes.length;
    observedGhostPlacementForMoment(data, 1, 994.9999, { buildSnapshot, currentSnapshot });
    assert.equal(probes.length, calls);
  });

  test("真实快照存废规则：同年复置再撤销仍保留已撤虚影", () => {
    const timepoints = [
      { ...point(970), id: 10, event: "始置", lifecycle_effect: "activate" },
      { ...point(983, 3), id: 11, event: "罢", lifecycle_effect: "deactivate", prev_id: 10 },
      { ...point(993, 5), id: 12, event: "复置", lifecycle_effect: "activate", prev_id: 11 },
      { ...point(993, 10), id: 13, event: "罢", lifecycle_effect: "deactivate", prev_id: 12 },
    ];
    const data = {
      entities: [{ id: 1, title: "测试机构", type: "机构" }],
      timepoints: { 1: timepoints },
      hierarchyEdges: [], staffEdges: [], evolutionEdges: [], collectiveInstanceEdges: [],
    };
    assert.deepEqual(observedGhostPlacementForMoment(data, 1, 969), { id: 1, tag: "未设", parent: null });
    assert.deepEqual(observedGhostPlacementForMoment(data, 1, 984), { id: 1, tag: "已撤", parent: null });
    assert.equal(observedGhostPlacementForMoment(data, 1, timepointMoment(timepoints[2])), null);
    assert.deepEqual(observedGhostPlacementForMoment(data, 1, 994), { id: 1, tag: "已撤", parent: null });
  });
})();
