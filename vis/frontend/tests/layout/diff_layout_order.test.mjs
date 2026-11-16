import assert from "node:assert/strict";
import test from "node:test";

import { collectMoveEdges, orderForMoveEdges } from "../../src/layout/diff_layout_order.js";

const live = (id, children = []) => ({ id, title: String(id), children });
const ghost = (id, tag = "移出", children = []) => ({ id: `ghost:${id}`, ghostOf: id, ghostTag: tag, isGhost: true, children });
const group = (id, children) => ({ id, isVirtual: true, children });
const ids = (node) => (node.children || []).map((child) => child.id);

// 983 年三月七日：三司罢，盐铁、度支、户部移出为根；三司虚影下挂一排撤销虚影。
function sansiTree() {
  const sansiGhost = ghost(406, "撤", [
    ghost(407), ghost(408), ghost(409),
    ...Array.from({ length: 12 }, (_, i) => ghost(500 + i, "撤")),
  ]);
  return group("category", [group("财赋", [
    live(408), live(409), sansiGhost, live(600), live(601), live(407), live(602),
  ])]);
}

test("收集移出边：只配对真实节点也在树中的移出虚影", () => {
  const edges = collectMoveEdges(sansiTree());
  assert.deepEqual(edges.map(({ ghost: g, live: l }) => [g.id, l.id]), [
    ["ghost:407", 407], ["ghost:408", 408], ["ghost:409", 409],
  ]);
});

test("移出为根的机构按虚影顺序排到原机构附近，箭头不交叉且更短", () => {
  const input = sansiTree();
  const { root, stats } = orderForMoveEdges(input);
  const roots = ids(root.children[0]);
  // 三者紧挨在三司虚影左侧（具体先后可由根层或虚影层任一侧对齐）。
  assert.equal(roots[3], "ghost:406");
  assert.deepEqual(new Set(roots.slice(0, 3)), new Set([407, 408, 409]));
  assert.equal(stats.crossingsAfter, 0);
  assert.ok(stats.lengthAfter < stats.lengthBefore);
  // 不改动调用方的树数据。
  assert.deepEqual(ids(input.children[0]), [408, 409, "ghost:406", 600, 601, 407, 602]);
});

test("虚拟分组本身不参与重排，只重排其子节点", () => {
  const tree = group("category", [
    group("A", [live(1), ghost(2, "撤", [ghost(3)])]),
    group("B", [live(4), live(3)]),
  ]);
  const { root } = orderForMoveEdges(tree);
  assert.deepEqual(ids(root), ["A", "B"]);
});

test("没有移出边时原样返回", () => {
  const tree = group("category", [live(1), live(2)]);
  const result = orderForMoveEdges(tree);
  assert.equal(result.root, tree);
  assert.equal(result.stats, null);
});

test("偏移上限：不为一条边把节点挪过上限", () => {
  const tree = group("category", [group("g", [
    ghost(90, "撤", [ghost(1)]),
    ...Array.from({ length: 10 }, (_, i) => live(10 + i)),
    live(1),
  ])]);
  const { root } = orderForMoveEdges(tree, { maxShift: 3 });
  const order = ids(root.children[0]);
  assert.ok(order.indexOf(1) >= order.length - 1 - 3);
});

test("多个来源交错时消除交叉", () => {
  // A 下移出 1、2；B 下移出 3。新位置默认次序 3、2、1 会交叉。
  const tree = group("category", [group("g", [
    live(50, [ghost(1), ghost(2)]),
    live(60, [ghost(3)]),
    live(70, [live(3), live(2), live(1)]),
  ])]);
  const { stats } = orderForMoveEdges(tree);
  assert.equal(stats.crossingsBefore, 3);
  assert.equal(stats.crossingsAfter, 0);
  assert.ok(stats.lengthAfter <= stats.lengthBefore);
});
