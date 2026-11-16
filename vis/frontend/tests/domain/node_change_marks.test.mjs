import assert from "node:assert/strict";
import test from "node:test";

import { diffYearStates, primaryChangeKind, yearState } from "../../src/domain/node_change_marks.js";
import { hashText } from "../../src/domain/node_change_timeline.js";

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
