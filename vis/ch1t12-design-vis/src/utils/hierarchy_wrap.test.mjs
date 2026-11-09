import assert from "node:assert/strict";
import test from "node:test";
import * as d3 from "d3";

import { applyWrapLayout, wrapRowsFor } from "./hierarchy_wrap.js";

const names = (rows) => rows.map((row) => row.join(""));

test("下级不多时保持一行", () => {
  assert.deepEqual(names(wrapRowsFor([..."abcdefgh"], () => false)), ["abcdefgh"]);
});

test("下级过多时均分成两行", () => {
  assert.deepEqual(names(wrapRowsFor([..."abcdefghijkl"], () => false)), ["abcdef", "ghijkl"]);
  assert.deepEqual(names(wrapRowsFor([..."abcdefghijklm"], () => false)), ["abcdefg", "hijklm"]);
  assert.equal(wrapRowsFor([..."abcdefghijklmnopqrstuvwxyz"], () => false).length, 2);
});

test("还要展开的下级放到末行，同行内保持原顺序", () => {
  // 仿 1083 年尚书省：h（户部）与 m（吏部）还要展开。
  const open = new Set(["h", "m"]);
  assert.deepEqual(
    names(wrapRowsFor([..."abcdefghijklm"], (item) => open.has(item))),
    ["abcdefg", "hijklm"],
  );
  assert.deepEqual(
    names(wrapRowsFor([..."abcdefghijklm"], (item) => item === "a")),
    ["bcdefgh", "aijklm"],
  );
});

test("全部都要展开时不分行", () => {
  assert.deepEqual(names(wrapRowsFor([..."abcdefghij"], () => true)), ["abcdefghij"]);
});

const extents = { leftExtent: () => 17, rightExtent: () => 17 };
const layout = (data) => {
  const root = d3.hierarchy(data);
  d3.tree().nodeSize([52, 150])(root);
  applyWrapLayout(root, extents);
  return root;
};
const leaf = (id) => ({ id });

test("错位分行：第二行错开半格，连线不穿过第一行卡片", () => {
  const parent = { id: "p", children: Array.from({ length: 13 }, (_, index) => leaf(`c${index}`)) };
  const root = layout({ id: "root", children: [parent] });
  const p = root.children[0];
  assert.equal(p.wrapRows.length, 2);
  const [first, second] = p.wrapRows;
  assert.equal(first[1].x - first[0].x, 52);
  assert.equal(second[0].x - first[0].x, 26);
  assert.deepEqual(second.map((node) => node.visualLevel), Array(6).fill(3));
  for (const lower of second) {
    for (const upper of first) assert.ok(Math.abs(lower.x - upper.x) >= 17 + 4, `连线穿过卡片：${lower.x} vs ${upper.x}`);
  }
  // 整块居中在上级下方。
  const xs = p.children.map((node) => node.x);
  assert.equal((Math.min(...xs) + Math.max(...xs)) / 2, p.x);
});

test("末行展开的子树较宽时跳到下一个不压线的格点", () => {
  const open = (id) => ({ id, children: Array.from({ length: 4 }, (_, index) => leaf(`${id}-${index}`)) });
  const children = [...Array.from({ length: 7 }, (_, index) => leaf(`c${index}`)), open("o1"), open("o2"), leaf("z")];
  const root = layout({ id: "root", children: [{ id: "p", children }] });
  const [first, second] = root.children[0].wrapRows;
  for (const lower of second) {
    for (const upper of first) assert.ok(Math.abs(lower.x - upper.x) >= 21);
    assert.equal(((lower.x - first[0].x) % 52 + 52) % 52, 26);
  }
  const grand = root.descendants().filter((node) => node.depth === 3).map((node) => node.x).sort((a, b) => a - b);
  grand.slice(1).forEach((x, index) => assert.ok(x - grand[index] >= 52));
});

test("分行后与相邻分支逐层不重叠", () => {
  const wide = { id: "w", children: Array.from({ length: 13 }, (_, index) => leaf(`w${index}`)) };
  const deep = { id: "d", children: [{ id: "d1", children: [leaf("d11"), leaf("d12"), leaf("d13")] }] };
  const root = layout({ id: "root", children: [{ id: "g", children: [wide, deep] }] });
  const byLevel = new Map();
  root.each((node) => {
    if (!node.parent) return;
    if (!byLevel.has(node.visualLevel)) byLevel.set(node.visualLevel, []);
    byLevel.get(node.visualLevel).push(node.x);
  });
  for (const xs of byLevel.values()) {
    xs.sort((a, b) => a - b);
    xs.slice(1).forEach((x, index) => assert.ok(x - xs[index] >= 52, `同层间距不足：${xs[index]} → ${x}`));
  }
});
