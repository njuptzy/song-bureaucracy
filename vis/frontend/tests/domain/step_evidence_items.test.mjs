import assert from "node:assert/strict";
import test from "node:test";

import { stepCarriedStaffItems, stepChangeEntityIds, stepEvidenceItems } from "../../src/domain/step_evidence_items.js";

const point = (id, year, event, extra = {}) => ({ id, year_start: year, year_end: year, time_type: "exact", time: `${year}年`, event, ...extra });

const data = {
  entities: [
    { id: 1, title: "三司" }, { id: 2, title: "总计司" }, { id: 3, title: "盐铁" }, { id: 4, title: "左计司" },
  ],
  timepoints: {
    1: [point(10, 960, "沿置"), point(11, 993, "改为总计司", { month: 10, day: 16 })],
    2: [point(20, 993, "由三司改名", { month: 10, day: 16 })],
    3: [point(30, 960, "宋初为三司分部"), point(31, 993, "罢三部，改置左、右计", { month: 10, day: 16 })],
    4: [point(40, 993, "置左计司", { month: 10, day: 16 })],
  },
  hierarchyEdges: [
    { id: 50, parent: 1, child: 3, states: [{ id: 50, subject_timepoint_id: 10, object_timepoint_id: 30 }] },
    { id: 51, parent: 2, child: 4, states: [{ id: 51, subject_timepoint_id: 20, object_timepoint_id: 40 }] },
  ],
  staffEdges: [],
  evolutionEdges: [{ id: 60, source: 1, target: 2, states: [{ id: 60, subject_timepoint_id: 11, object_timepoint_id: 20 }] }],
};

test("只取本步区间内生效、涉及变化机构的记载", () => {
  const items = stepEvidenceItems(data, [1, 2, 3, 4], 993.5, 993.9);
  assert.deepEqual(items.map((item) => item.key), ["T11", "T20", "T31", "T40", "R51", "R60"]);
  // 宋初的上下级关系与记载不在区间内。
  assert.equal(items.some((item) => item.key === "R50" || item.key === "T10"), false);
  assert.equal(items.find((item) => item.key === "R60").label, "三司 → 总计司（前后演变）");
});

test("官职记载排在机构记载之后", () => {
  const withOfficial = {
    ...data,
    entities: [...data.entities, { id: 7, title: "三司使", type: "官职" }],
    timepoints: { ...data.timepoints, 7: [point(70, 993, "罢三司使", { month: 10, day: 1 })] },
  };
  const keys = stepEvidenceItems(withOfficial, [1, 7], 993.5, 993.9).map((item) => item.key);
  assert.deepEqual(keys, ["T11", "R60", "T70"]);
});

test("后退时区间对调，同刻或空区间不取", () => {
  assert.deepEqual(
    stepEvidenceItems(data, [3], 993.9, 993.5).map((item) => item.key),
    ["T31"],
  );
  assert.deepEqual(stepEvidenceItems(data, [1], 993.5, 993.5), []);
  assert.deepEqual(stepEvidenceItems(data, [1], NaN, 993.5), []);
});

test("变化涉及的实体包含主体与前后上级、改名两端", () => {
  const ids = stepChangeEntityIds({
    appeared: [4], disappeared: [], childrenAdded: [], childrenRemoved: [3],
    reparented: [{ id: 5, from: [1], to: [2] }], renamed: [{ from: 1, to: 2 }],
  }, 9);
  assert.deepEqual(ids.sort((a, b) => a - b), [1, 2, 3, 4, 5, 9]);
});

test("随机构改名而不再列的编制，补列其原始记载", () => {
  const withStaff = {
    ...data,
    entities: [...data.entities, { id: 8, title: "三司孔目官", type: "官职" }],
    timepoints: { ...data.timepoints, 8: [point(80, 960, "宋初置")] },
    staffEdges: [{ id: 90, org: 1, official: 8, states: [{ id: 90, subject_timepoint_id: 10, object_timepoint_id: 80 }] }],
  };
  const changes = { renamed: [{ from: 1, to: 2 }], staffRemoved: [{ official: 8, quota: null }],
    descendantStaffChanges: [{ org: 2, official: 8, kind: "removed" }] };
  const items = stepCarriedStaffItems(withStaff, changes, 2, 993.5, 993.9);
  assert.deepEqual(items.map((item) => [item.key, item.label, item.event]),
    [["R90", "三司 → 三司孔目官（编制）", "本步不再列"]]);
  assert.deepEqual(stepCarriedStaffItems(withStaff, changes, 2, 993.5, 993.9, new Set(["R90"])), []);
});
