import test from "node:test";
import assert from "node:assert/strict";
import { layoutComposition } from "../../src/layout/composition_layout.js";

const institution = (id, quota, children = []) => ({
  id, title: `机构${id}`, depth: children.length ? 0 : 1,
  staff: [{ official: id + 100, staff_quota: quota }],
  staffItems: [{ text: `官职${quota}人` }], staffText: `官职${quota}人`, children,
});
const model = {
  focus: { id: 1, title: "焦点" }, selfColumn: institution(1, 3),
  sections: [1, 2, 3, 5, 8, 13, 21, 34, 55].map((q, i) => ({ ...institution(i + 2, q), columns: [] })),
};

test("按员额排序的方块布局保留机构、员额和文字，改善偏斜分布的长宽比", () => {
  const original = JSON.stringify(model);
  const strip = layoutComposition(model);
  const square = layoutComposition(model, { layoutAlgorithm: "squarify-sorted" });
  assert.equal(JSON.stringify(model), original);
  assert.deepEqual(square.blocks.map((b) => [b.id, b.weight]), strip.blocks.map((b) => [b.id, b.weight]));
  assert.deepEqual(square.items.map((i) => i.staffText), strip.items.map((i) => i.staffText));
  const averageAspect = (layout) => layout.blocks.reduce((sum, { rect }) => (
    sum + Math.max(rect.width / rect.height, rect.height / rect.width)
  ), 0) / layout.blocks.length;
  assert.ok(averageAspect(square) < averageAspect(strip));
  for (const { rect } of square.blocks) {
    assert.ok(rect.width > 0 && rect.height > 0);
    assert.ok(rect.x >= square.parentRect.x && rect.y >= square.parentRect.y);
    assert.ok(rect.x + rect.width <= square.parentRect.x + square.parentRect.width + 1e-7);
    assert.ok(rect.y + rect.height <= square.parentRect.y + square.parentRect.height + 1e-7);
  }
});

test("更换铺排器后仍保留机构嵌套和自身编制栏", () => {
  const child = institution(4, 9);
  const parent = institution(3, 2, [child]);
  const source = { ...model, sections: [{ ...parent, columns: [child] }] };
  const result = layoutComposition(source, { layoutAlgorithm: "squarify-sorted" });
  const block = result.blocks[0];
  assert.equal(block.label.id, 3);
  assert.equal(block.items[0].id, 4);
  assert.equal(block.label.ownQuota, 2);
  assert.equal(block.items[0].ownQuota, 9);
  assert.ok(block.items[0].rect.x >= block.label.labelRect.x + block.label.labelRect.width);
});
