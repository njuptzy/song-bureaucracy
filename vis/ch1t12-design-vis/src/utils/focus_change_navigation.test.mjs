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
