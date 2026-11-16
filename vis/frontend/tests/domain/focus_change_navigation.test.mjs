import assert from "node:assert/strict";
import test from "node:test";
import { focusChangeSteps } from "../../src/domain/focus_change_navigation.js";
import { timepointMoment } from "../../src/domain/snapshot.js";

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
