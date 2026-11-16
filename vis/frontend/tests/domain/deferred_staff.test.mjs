import assert from "node:assert/strict";
import test from "node:test";

import { deferredStaffFor, staffEdgeEffectiveYear } from "../../src/domain/deferred_staff.js";

const period = (start, end = start, time_type = "exact") => ({ start, end, time_type });

// 布库：建隆元年设，编制概述句被挂在熙宁十年三月。
const bukuStaff = [
  { id: 5585, org: 3260, official: 3261, staff_quota: 2, staff_type: "监官", periods: [period(1077)] },
  { id: 5586, org: 3260, official: 3262, staff_quota: 1, staff_type: "内侍", periods: [period(1077)] },
];

test("关系生效年取两端较晚者，bounded 取上界", () => {
  assert.equal(staffEdgeEffectiveYear({ periods: [period(960), period(1077)] }), 1077);
  assert.equal(staffEdgeEffectiveYear({ periods: [period(1078, 1085, "bounded")] }), 1085);
  assert.equal(staffEdgeEffectiveYear({ periods: [] }), null);
});

test("机构当年无编制时返回最早一批后见编制", () => {
  const result = deferredStaffFor({
    orgId: 3260, year: 1060, currentStaffEdges: [], allStaffEdges: bukuStaff,
  });
  assert.deepEqual(result.map((edge) => [edge.official, edge.deferredYear]), [[3261, 1077], [3262, 1077]]);
});

test("机构当年已有编制时不提示，避免把正常的后续增设当成问题", () => {
  const result = deferredStaffFor({
    orgId: 3260, year: 1080, currentStaffEdges: [bukuStaff[0]], allStaffEdges: bukuStaff,
  });
  assert.deepEqual(result, []);
});

test("只取最早一批，并按官职去重、优先保留载有员额的关系", () => {
  const edges = [
    { id: 1, org: 9, official: 20, staff_quota: "", periods: [period(1000)] },
    { id: 2, org: 9, official: 20, staff_quota: 3, periods: [period(1000)] },
    { id: 3, org: 9, official: 21, staff_quota: 1, periods: [period(1082)] },
    { id: 4, org: 8, official: 22, staff_quota: 1, periods: [period(990)] },
  ];
  const result = deferredStaffFor({ orgId: 9, year: 980, currentStaffEdges: [], allStaffEdges: edges });
  assert.deepEqual(result.map((edge) => [edge.id, edge.deferredYear]), [[2, 1000]]);
});

test("年份无效时不提示", () => {
  assert.deepEqual(deferredStaffFor({ orgId: 3260, year: NaN, allStaffEdges: bukuStaff }), []);
});

test("按时刻比较时，同一年内晚于当前时刻才设的编制也算后见，并取最早一批", () => {
  // 总计司：闰十月二十五日置总计度使，次年置判官；当前为十月十六日。
  const staff = [
    { id: 1, org: 410, official: 432, staff_quota: 1 },
    { id: 2, org: 410, official: 468 },
  ];
  const moments = new Map([[1, 993.83], [2, 994]]);
  const result = deferredStaffFor({
    orgId: 410, year: 993, moment: 993.78, edgeMoment: (edge) => moments.get(edge.id),
    currentStaffEdges: [], allStaffEdges: staff,
  });
  assert.deepEqual(result.map((edge) => [edge.official, edge.deferredYear, edge.deferredMoment]), [[432, 993, 993.83]]);
  // 不给时刻时仍按年比较：同年的总计度使不算后见，只剩次年的判官。
  const byYear = deferredStaffFor({ orgId: 410, year: 993, currentStaffEdges: [], allStaffEdges: staff.map((edge, index) => ({
    ...edge, periods: [{ start: index ? 994 : 993, end: index ? 994 : 993, time_type: "exact" }],
  })) });
  assert.deepEqual(byYear.map((edge) => edge.official), [468]);
});
