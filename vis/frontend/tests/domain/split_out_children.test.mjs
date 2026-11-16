import assert from "node:assert/strict";
import test from "node:test";

import { splitOutChildIds } from "../../src/domain/snapshot.js";

// 1 = 三司，2 = 盐铁，3 = 总计司；最近一条隶属是宋初“三司 → 盐铁”。
const latestHierarchyStates = [{ parent: 1, child: 2, effective_moment: 960 }];
const split983 = { sourceEntityId: 1, targetEntityId: 2, effectiveYear: 983.2 };
const rename993 = { sourceEntityId: 1, targetEntityId: 3, effectiveYear: 993.8 };
const split994 = { sourceEntityId: 3, targetEntityId: 2, effectiveYear: 994.9 };
const run = (moment, transitions, activations = {}) => splitOutChildIds({
  latestHierarchyStates,
  entityIds: new Set([2]),
  transitions,
  moment,
  lastActivation: (id) => activations[id] ?? -Infinity,
});

test("上级不在、且由上级经前后演变分出的下级视为独立机构", () => {
  assert.deepEqual([...run(990, [split983])], [2]);
});

test("分出尚未生效，或上级在分出后重新设立，都不算独立", () => {
  assert.deepEqual([...run(982, [split983])], []);
  assert.deepEqual([...run(993.9, [split983, rename993], { 1: 993.4 })], []);
});

test("由上级演变成的后继机构再分出，同样视为独立", () => {
  assert.deepEqual([...run(995, [split983, rename993, split994], { 1: 993.4 })], [2]);
});

test("上级仍在时不处理；与上级无演变关系的来源不算", () => {
  assert.deepEqual([...splitOutChildIds({
    latestHierarchyStates,
    entityIds: new Set([1, 2]),
    transitions: [split983],
    moment: 990,
    lastActivation: () => -Infinity,
  })], []);
  assert.deepEqual([...run(990, [{ sourceEntityId: 9, targetEntityId: 2, effectiveYear: 983 }])], []);
});
