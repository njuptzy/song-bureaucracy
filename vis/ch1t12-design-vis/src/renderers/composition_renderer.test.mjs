import assert from "node:assert/strict";
import test from "node:test";
import { renderProportionalComposition } from "./composition_renderer.js";

// A deterministic SVG text-measurement boundary, not a browser layout substitute.
class FakeElement {
  constructor(name) {
    this.name = name;
    this.children = [];
    this.attrs = {};
    this.style = {};
    this.listeners = {};
    this.textContent = "";
  }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  appendChild(child) { child.parent = this; this.children.push(child); }
  addEventListener(type, callback) { this.listeners[type] = callback; }
  remove() { this.parent.children = this.parent.children.filter((child) => child !== this); }
  getComputedTextLength() { return Array.from(this.textContent).length * 14; }
}
function descendants(node, name) {
  return node.children.flatMap((child) => [
    ...(child.name === name ? [child] : []), ...descendants(child, name),
  ]);
}
function draw(t, layout) {
  const previous = globalThis.document;
  globalThis.document = { createElementNS: (_namespace, name) => new FakeElement(name) };
  t.after(() => { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; });
  const selected = [];
  const svg = new FakeElement("svg");
  const layer = renderProportionalComposition(svg, layout, {
    bounds: { x: 0, y: 0 }, focusTitle: "尚书省", onSelect: (id) => selected.push(id),
  });
  return { layer, selected };
}
function fixture(width = 400) {
  const rect = { x: 12, y: 40, width, height: 180 };
  return {
    rect, total: 10,
    leaves: [{ id: 1, title: "机构名称", value: 10, staffText: "官职甲二人，官职乙八人", partial: false, rect: { ...rect } }],
    institutions: [{ id: 1, depth: 0, value: 10, rect: { ...rect } }],
    unquantified: [],
  };
}

test("visible institution and staffing labels explicitly use horizontal writing", (t) => {
  const { layer } = draw(t, fixture());
  const texts = descendants(layer, "text");
  assert.ok(texts.some((node) => node.textContent.includes("机构名称")));
  assert.ok(texts.some((node) => node.textContent.includes("官职甲")));
  for (const text of texts) {
    assert.match(text.style.cssText, /writing-mode:horizontal-tb/);
    assert.match(text.style.cssText, /text-orientation:mixed/);
  }
});

test("a narrow cell hides unreadable labels while retaining full title and mouse/keyboard selection", (t) => {
  const { layer, selected } = draw(t, fixture(30));
  const item = descendants(layer, "g").find((node) => node.attrs.class === "composition-item");
  assert.equal(descendants(item, "text").length, 0);
  assert.match(descendants(item, "title")[0].textContent, /机构名称.*官职甲二人/);
  assert.equal(item.attrs.tabindex, "0");
  assert.equal(item.attrs.role, "button");
  let stopped = 0, prevented = 0;
  const event = { stopPropagation: () => stopped++, preventDefault: () => prevented++ };
  item.listeners.click(event);
  item.listeners.keydown({ ...event, key: "Enter" });
  item.listeners.keydown({ ...event, key: " " });
  item.listeners.keydown({ ...event, key: "Escape" });
  assert.deepEqual(selected, [1, 1, 1]);
  assert.equal(stopped, 3);
  assert.equal(prevented, 2);
});

test("long or hidden labels never modify rectangle geometry", (t) => {
  const layout = fixture(100);
  layout.leaves[0].title = "很长的机构名称".repeat(50);
  layout.leaves[0].staffText = "大量编制文字".repeat(100);
  const original = structuredClone(layout);
  const { layer } = draw(t, layout);
  assert.deepEqual(layout, original);
  for (const rect of descendants(layer, "rect")) {
    for (const dimension of ["x", "y", "width", "height"]) {
      assert.equal(Number(rect.attrs[dimension]), original.rect[dimension]);
    }
  }
});

test("unquantified records are selectable outside the proportional rectangle", (t) => {
  const layout = fixture();
  layout.unquantified = [{ ownerId: 22, ownerTitle: "未定量机构", text: "判官二至三人", reason: "非确数员额" }];
  const { layer, selected } = draw(t, layout);
  assert.equal(descendants(layer, "rect").length, layout.leaves.length + layout.institutions.length);
  const panel = descendants(layer, "foreignObject")[0];
  assert.ok(Number(panel.attrs.x) > layout.rect.x + layout.rect.width);
  const button = descendants(panel, "button")[0];
  assert.match(button.textContent, /未定量机构.*判官二至三人.*非确数员额/);
  button.listeners.click({ stopPropagation() {} });
  assert.deepEqual(selected, [22]);
  assert.equal(layout.total, 10);
});
