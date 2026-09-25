import assert from "node:assert/strict";
import test from "node:test";
import { focusChangeSummary } from "./focus_change_navigation.js";
import { timepointMoment } from "./snapshot.js";

const may = { time_type: "exact", year_start: 993, month: 5, day: 21, month_text: "五月", day_text: "二十一日" };
const october = { time_type: "exact", year_start: 993, month: 10, month_text: "十月" };
const first = timepointMoment(may);
const second = timepointMoment(october);
const snapshot = (ids = [1], hierarchyEdges = [], staffEdges = []) => ({ entityIds: new Set(ids), hierarchyEdges, staffEdges });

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
