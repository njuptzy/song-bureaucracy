import assert from "node:assert/strict";
import test from "node:test";

import { groupChangeTimeline } from "../../src/domain/group_change_marks.js";

// 分组规则：上级为 1（如三司）的机构算组内成员。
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
