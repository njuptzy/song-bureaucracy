import assert from "node:assert/strict";
import test from "node:test";

import { changeInterest, changeWeight, planAutoExpansion } from "./auto_expansion.js";

const geometry = {
  left: 0,
  right: 1000,
  sibling: 18,
  cousin: 30,
  maxY: 400,
  step: () => 150,
  rowStep: 150,
};
const entity = (id, children = []) => ({ id, kind: "entity", width: 34, children });
const group = (id, centerX, children) => ({ id, kind: "group", width: 120, centerX, children });
const leaves = (prefix, count) => Array.from({ length: count }, (_, index) => entity(`${prefix}${index}`));

test("变化权重随年份距离衰减，窗口外为零", () => {
  assert.equal(changeWeight(1080, 1080), 1);
  assert.ok(changeWeight(1082, 1080) < changeWeight(1081, 1080));
  assert.equal(changeWeight(1100, 1080), 0);
});

test("同一变化涉及的实体各自累计关注度，并可映射到所属机构", () => {
  const interest = changeInterest([
    { eventYear: 1080, entityIds: ["a", "官职1"] },
    { eventYear: 1080, entityIds: ["a"] },
  ], 1080, { resolveEntity: (id) => (id === "官职1" ? ["b"] : [id]) });
  assert.equal(interest.get("a"), 2);
  assert.equal(interest.get("b"), 1);
});

test("空间有限时先展开变化所在路径", () => {
  const groups = [
    group("g1", 100, [entity("a", [entity("a1", leaves("x", 3)), entity("a2", leaves("y", 3))])]),
    group("g2", 200, [entity("b", leaves("z", 4))]),
  ];
  const plan = planAutoExpansion({ groups, interest: new Map([["x0", 1]]), geometry: { ...geometry, right: 300 } });
  assert.deepEqual(plan.institutionGroupIds, ["g1"]);
  assert.deepEqual(plan.hierarchyPath, ["a", "a1"]);
});

test("分行后仍放不下时不展开整组下级", () => {
  // 40 个下级分成 5 行，纵向超出预算。
  const groups = [group("g1", 500, [entity("a", leaves("x", 40))])];
  const plan = planAutoExpansion({ groups, interest: new Map([["x0", 1]]), geometry });
  assert.deepEqual(plan.institutionGroupIds, ["g1"]);
  assert.deepEqual(plan.hierarchyPath, []);
});

test("标题相距足够远时多个制度组可同时展开", () => {
  const groups = [
    group("g1", 200, [entity("a", leaves("x", 4))]),
    group("g2", 800, [entity("b", leaves("y", 4))]),
  ];
  const plan = planAutoExpansion({ groups, interest: new Map([["x0", 2], ["y0", 1]]), geometry });
  assert.deepEqual(plan.institutionGroupIds, ["g1", "g2"]);
  assert.deepEqual(plan.hierarchyPath, ["a", "b"]);
});

test("分支须留在自己标题下方：会压到相邻组时保持收起", () => {
  // g1 展开后范围约 101–499，g2 标题在 500，再展开就会与 g1 的分支挤在一起。
  const groups = [
    group("g1", 300, [entity("a", leaves("x", 8))]),
    group("g2", 500, [entity("b", leaves("y", 8))]),
  ];
  const plan = planAutoExpansion({ groups, interest: new Map([["x0", 2], ["y0", 1]]), geometry });
  assert.deepEqual(plan.institutionGroupIds, ["g1"]);
  assert.deepEqual(plan.hierarchyPath, ["a"]);
});

test("纵向空间不足时不再往深层展开", () => {
  const deep = entity("a", [entity("b", [entity("c", [entity("d", [entity("e")])])])]);
  const plan = planAutoExpansion({ groups: [group("g1", 500, [deep])], interest: new Map([["e", 1]]), geometry });
  assert.deepEqual(plan.hierarchyPath, ["a", "b"]);
});

test("没有变化时优先保留上一年的展开", () => {
  const groups = [
    group("g1", 100, [entity("a", leaves("x", 3)), entity("b", leaves("y", 3))]),
    group("g2", 200, [entity("c", leaves("z", 3))]),
  ];
  const plan = planAutoExpansion({ groups, previous: new Set(["g1", "b"]), geometry: { ...geometry, right: 260 } });
  assert.deepEqual(plan.institutionGroupIds, ["g1"]);
  assert.deepEqual(plan.hierarchyPath, ["b"]);
});

test("变化之外的剩余空间也会填满", () => {
  const groups = [
    group("g1", 250, [entity("a", leaves("x", 3))]),
    group("g2", 750, [entity("b"), entity("c")]),
  ];
  const plan = planAutoExpansion({ groups, geometry });
  assert.deepEqual(plan.institutionGroupIds, ["g1", "g2"]);
  assert.deepEqual(plan.hierarchyPath, ["a"]);
});

test("编制变化按比例折算关注度", () => {
  const interest = changeInterest([
    { eventYear: 1080, entityIds: ["a"] },
    { eventYear: 1080, entityIds: ["b"], scale: 0.5 },
  ], 1080);
  assert.equal(interest.get("a"), 1);
  assert.equal(interest.get("b"), 0.5);
});

test("宽度有限时优先往深处展开，而不是铺开宽而浅的分支", () => {
  // wide 有 8 个无下级的叶子（一行刚好不分行），narrow 是 2 → 2 → 2 的窄链，二者关注度相同。
  const narrow = entity("n", [entity("n1", [entity("n11", leaves("p", 2)), entity("n12")]), entity("n2")]);
  const wide = entity("w", leaves("q", 8));
  const groups = [group("g1", 200, [narrow, wide])];
  const plan = planAutoExpansion({
    groups,
    interest: new Map([["p0", 1], ["q0", 1]]),
    geometry: { ...geometry, right: 600, maxY: 600 },
  });
  assert.deepEqual(plan.hierarchyPath, ["n", "n1", "n11"]);
});

test("下级过多时按分行估算宽度，原本一行放不下的也能展开", () => {
  // 20 个下级排成一行宽 1040，超出 1000；分成 3 行后宽约 380。
  const groups = [group("g1", 500, [entity("a", leaves("x", 20))])];
  const plan = planAutoExpansion({ groups, interest: new Map([["x0", 1]]), geometry: { ...geometry, maxY: 600 } });
  assert.deepEqual(plan.hierarchyPath, ["a"]);
});
