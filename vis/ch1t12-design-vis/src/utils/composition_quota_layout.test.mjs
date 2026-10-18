import test from "node:test";
import assert from "node:assert/strict";
import { prepareCompositionQuotas } from "./composition_quota.js";
import { layoutComposition, nodeWeight, ownQuotaOf } from "./composition_layout.js";

const owner = (id, quotas, children = []) => ({
  id, title: `机构${id}`, children,
  staff: quotas.map((staff_quota, i) => ({ official: id * 10 + i, staff_quota })),
  staffItems: quotas.map((q, i) => ({ title: `官职${i}`, text: `官职${i}${q ?? "未载"}` })),
});

test("正式布局仅用已知人数作权重，未知机构在非定量清单中保留", () => {
  const a = owner(2, [10, null]);
  const b = owner(3, [null]);
  const c = owner(4, [], [owner(5, [20])]);
  const prepared = prepareCompositionQuotas({
    focus: { id: 1, title: "焦点" }, selfColumn: owner(1, [2]),
    sections: [a, b, c].map((node) => ({ ...node, columns: node.children })),
  });
  assert.equal(prepared.totalKnown, 32);
  assert.equal(ownQuotaOf(prepared.model.sections[0]).value, 10);
  assert.equal(nodeWeight(prepared.model.sections[1]), 20);
  const layout = layoutComposition(prepared.model, { layoutAlgorithm: "squarify-sorted" });
  assert.deepEqual(layout.blocks.map((block) => block.weight), [10, 20]);
  assert.equal(layout.items.some((item) => item.id === 3), false);
  assert.equal(prepared.unquantified.some((item) => item.id === 3), true);
  assert.equal(layout.items.find((item) => item.id === 4).ownQuota, 0);
  for (const item of layout.items) {
    assert.ok(Number.isFinite(item.rect.width) && Number.isFinite(item.rect.height));
  }
});
