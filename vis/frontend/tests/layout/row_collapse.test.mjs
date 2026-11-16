import test from "node:test";
import assert from "node:assert/strict";
import { chineseCount, collapseRuns, joinYearUnder, orderRow, rowYearChanges, runTitle } from "../../src/layout/row_collapse.js";

test("中文计数", () => {
  assert.equal(chineseCount(4), "四");
  assert.equal(chineseCount(10), "十");
  assert.equal(chineseCount(18), "十八");
  assert.equal(chineseCount(37), "三十七");
  assert.equal(chineseCount(105), "一百零五");
  assert.equal(chineseCount(118), "一百一十八");
  assert.equal(runTitle("内剥马务", 4), "内剥马务等四");
  assert.equal(runTitle("祗候库", 1), "祗候库");
});

test("连续三个及以上的无事段合成一格，一两个照常画出，次序不变", () => {
  const nodes = [1, 2, 3, 4, 5, 6, 7, 8].map((id) => ({ id }));
  const kept = new Set([4, 7]);
  const result = collapseRuns(nodes, (node) => kept.has(node.id), { parentKey: "p" });
  assert.deepEqual(result.map((item) => (item.isRun ? `run:${item.members.map((m) => m.id).join(",")}` : item.id)),
    ["run:1,2,3", 4, 5, 6, 7, 8]);
  assert.equal(result[0].key, "p|1");
});

test("已点开的段就地铺回", () => {
  const nodes = [1, 2, 3, 4].map((id) => ({ id }));
  const result = collapseRuns(nodes, () => false, { parentKey: "p", isOpen: (key) => key === "p|1" });
  assert.deepEqual(result.map((item) => item.id), [1, 2, 3, 4]);
});

test("变化单字：新置、改名、罢、改隶、编制，并沿上级链标“下”", () => {
  const parents = new Map([[11, [10]], [10, [1]], [12, [10]], [20, [2]], [31, [3]]]);
  const timeline = new Map([
    [11, [{ year: 1070, kinds: ["appear"] }]],
    [12, [{ year: 1069, kinds: ["appear"] }, { year: 1070, kinds: ["staffAdded"] }]],
    [13, [{ year: 1070, kinds: ["disappear"], parentsFrom: [10] }]],
    [20, [{ year: 1070, kinds: ["reparent"], parentsFrom: [3] }]],
    [31, [{ year: 1070, kinds: ["appear"] }]],
    [30, [{ year: 1070, kinds: ["disappear"], parentsFrom: [3] }]],
  ]);
  const { chars, disappeared } = rowYearChanges(timeline, 1070, {
    renamedFrom: new Map([[31, 30]]),
    parentsOf: (id) => parents.get(id) || [],
  });
  assert.deepEqual(chars.get(11), ["置"]);
  assert.deepEqual(chars.get(12), ["编"]);
  assert.deepEqual(chars.get(13), ["罢"]);
  assert.deepEqual(chars.get(20), ["隶"]);
  assert.deepEqual(chars.get(31), ["名"]);
  assert.equal(chars.has(30), false, "改名换下的旧名不记罢");
  assert.deepEqual(chars.get(10), ["下"]);
  assert.deepEqual(chars.get(1), ["下"]);
  assert.deepEqual(chars.get(2), ["下"], "改入的新上级");
  assert.deepEqual(chars.get(3), ["下"], "改出的原上级与改名所在上级");
  assert.deepEqual(disappeared, [{ id: 13, parentsFrom: [10] }]);
});

test("合并格不跨确定性分段", () => {
  const nodes = [1, 2, 3, 4, 5, 6].map((id) => ({ id, state: id <= 3 ? "certain" : "weak" }));
  const result = collapseRuns(nodes, () => false, { parentKey: "p", groupOf: (node) => node.state });
  assert.deepEqual(result.map((item) => item.members.map((m) => m.id)), [[1, 2, 3], [4, 5, 6]]);
});

test("归入年份：取最后一次新置或改隶入该上级的年份", () => {
  const changes = [
    { year: 994, kinds: ["reparent"], parentsTo: [7] },
    { year: 1010, kinds: ["reparent"], parentsTo: [8] },
    { year: 1014, kinds: ["reparent"], parentsTo: [7] },
    { year: 1020, kinds: ["staffAdded"] },
  ];
  assert.equal(joinYearUnder(changes, 7, 1000), 994);
  assert.equal(joinYearUnder(changes, 7, 1081), 1014);
  assert.equal(joinYearUnder([], 7, 1081), -Infinity);
  assert.equal(joinYearUnder([{ year: 1003, kinds: ["appear"], parentsTo: [] }], null, 1081), 1003);
});

test("同级排序：确定性分段在前，段内按归入先后，平局保持原次序", () => {
  const nodes = [
    { id: 1, state: "weak", join: 990 }, { id: 2, state: "certain", join: 1003 },
    { id: 3, state: "certain", join: 994 }, { id: 4, state: "presumed", join: 994 },
    { id: 5, state: "certain", join: 994 },
  ];
  const ordered = orderRow(nodes, { stateOf: (node) => node.state, joinOf: (node) => node.join });
  assert.deepEqual(ordered.map((node) => node.id), [3, 5, 2, 4, 1]);
});

test("同级排序：段内无变化的排在前面，确保每段只合成一格", () => {
  const nodes = [
    { id: 1, join: 994 }, { id: 2, join: 994, changed: true }, { id: 3, join: 1003 }, { id: 4, join: 1081, changed: true },
  ];
  const ordered = orderRow(nodes, { stateOf: () => "certain", joinOf: (node) => node.join, isKept: (node) => node.changed });
  assert.deepEqual(ordered.map((node) => node.id), [1, 3, 2, 4]);
});
