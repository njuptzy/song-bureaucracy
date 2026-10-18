import test from "node:test";
import assert from "node:assert/strict";
import { layoutProportionalComposition } from "./composition_proportional.js";

function owner(id, quotas, children = []) {
  return {
    id, title: `机构${id}`, children,
    staff: quotas.map((staff_quota, i) => ({ official: `${id}-${i}`, staff_quota })),
    staffItems: quotas.map((q, i) => ({ officialId: `${id}-${i}`, title: `官职${i}`, text: `官职${i}${q ?? "未明"}` })),
  };
}
function model(own, sections) {
  return { focus: { id: 1, title: "焦点" }, selfColumn: own, sections };
}
const area = (entry) => entry.rect.width * entry.rect.height;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, `${a} != ${b}`);

test("every known person occupies the same area through nested institutions and parent's own staff", () => {
  const layout = layoutProportionalComposition(model(owner(1, [10]), [owner(2, [20], [owner(3, [30])]), owner(4, [40])]), {
    origin: { x: 15, y: 20 }, maxWidth: 1000, maxHeight: 600,
  });
  assert.equal(layout.total, 100);
  for (const item of [...layout.leaves, ...layout.institutions]) near(area(item), item.value * 6000);
  const parent = layout.institutions.find((item) => item.id === 2);
  near(area(parent), area(layout.leaves.find((item) => item.id === 2)) + area(layout.institutions.find((item) => item.id === 3)));
  near(layout.leaves.reduce((sum, leaf) => sum + area(leaf), 0), 600000);
  for (const leaf of layout.leaves) {
    assert.ok(leaf.rect.x >= 15 && leaf.rect.y >= 20);
    assert.ok(leaf.rect.x + leaf.rect.width <= 1015 + 1e-9);
    assert.ok(leaf.rect.y + leaf.rect.height <= 620 + 1e-9);
  }
});

test("unknown, interval and approximate quotas have no invented weight; exact unit forms count", () => {
  const layout = layoutProportionalComposition(model(owner(1, ["10人", null, "2-4", "约五人"]), [owner(2, ["二十员", "3名"]), owner(3, [])]));
  assert.equal(layout.total, 33);
  assert.equal(layout.unquantified.length, 4);
  assert.equal(layout.leaves.find((item) => item.id === 1).partial, true);
  assert.equal(layout.leaves.find((item) => item.id === 1).staffText, "官职010人");
  assert.equal(layout.institutions.some((item) => item.id === 3), false);
  assert.equal(layout.institutions[0].partial, true);
});

test("all unknown and exact zero produce no proportional rectangles", () => {
  const layout = layoutProportionalComposition(model(null, [owner(2, [null]), owner(3, ["0人", "零员"])]));
  assert.equal(layout.total, 0);
  assert.deepEqual(layout.leaves, []);
  assert.deepEqual(layout.institutions, []);
  assert.equal(layout.unquantified.length, 2);
});

test("label length cannot change geometry or force a minimum area", () => {
  const input = model(owner(1, [1]), [owner(2, [999999])]);
  const first = layoutProportionalComposition(input);
  input.selfColumn.title = "非常长的机构名称".repeat(100);
  input.selfColumn.staffItems[0].text = "编制文字".repeat(1000);
  const second = layoutProportionalComposition(input);
  assert.deepEqual(first.leaves.map((leaf) => leaf.rect), second.leaves.map((leaf) => leaf.rect));
  near(area(first.leaves[0]), area(first.leaves[1]) / 999999);
});
