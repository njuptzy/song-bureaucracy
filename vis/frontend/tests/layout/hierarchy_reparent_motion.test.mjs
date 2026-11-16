import test from "node:test";
import assert from "node:assert/strict";
import { captureReparentLayout, animateReparentLayout } from "../../src/layout/hierarchy_reparent_motion.js";

function matrix(e = 0, f = 0) {
  return { a: 1, b: 0, c: 0, d: 1, e, f,
    inverse() { return matrix(-this.e, -this.f); },
    multiply(other) { return matrix(this.e + other.e, this.f + other.f); },
  };
}
function node(id, x, { hidden = false, avatar = false } = {}) {
  const attributes = new Map([["transform", `translate(${x} 0)`]]);
  const styleValues = new Map();
  return {
    dataset: { entityId: id },
    style: { visibility: hidden ? "hidden" : "", getPropertyValue: (key) => styleValues.get(key) || "",
      getPropertyPriority: () => "", setProperty: (key, value) => styleValues.set(key, value), removeProperty: (key) => styleValues.delete(key) },
    closest: () => avatar ? {} : null,
    getScreenCTM: () => matrix(x), parentNode: { getScreenCTM: () => matrix() },
    getAttribute: (key) => attributes.get(key) ?? null,
    setAttribute: (key, value) => attributes.set(key, value), removeAttribute: (key) => attributes.delete(key),
  };
}
function scene(nodes, links = []) {
  let pending;
  return {
    ownerDocument: { defaultView: {
      requestAnimationFrame(callback) { pending = callback; return 1; },
      cancelAnimationFrame() { pending = null; },
    } },
    querySelectorAll: (selector) => selector === ".dynamic-tree-node" ? nodes : links,
    tick(time) { const callback = pending; pending = null; callback?.(time); },
  };
}

test("capture ignores hidden base nodes and drag copies, retaining virtual layout IDs", () => {
  const virtual = node(null, 40);
  virtual.dataset.layoutId = "group:root";
  const visible = node("1", 10);
  const frame = captureReparentLayout(scene([visible, node("1", 20, { hidden: true }), node("1", 30, { avatar: true }), virtual]));
  assert.equal(frame.size, 2);
  assert.equal(frame.get("1").node, visible);
  assert.equal(frame.get("group:root").matrix.e, 40);
});

test("real nodes move in order, then restore exact transforms and line styles", () => {
  const child = node("1", 100);
  const sibling = node("2", 200);
  const link = node(null, 0);
  link.dataset = { sourceEntityId: "2", targetEntityId: "1" };
  link.getTotalLength = () => 50;
  link.style.setProperty("stroke-dasharray", "4 2");
  const svg = scene([child, sibling], [link]);
  const before = new Map([["1", { matrix: matrix(10) }], ["2", { matrix: matrix(20) }]]);
  let finished = 0;
  const cleanup = animateReparentLayout(svg, before, { childId: 1, onFinish: () => finished++ });
  svg.tick(0);
  svg.tick(240);
  assert.equal(child.getAttribute("transform"), "matrix(1 0 0 1 10 0)");
  assert.equal(sibling.getAttribute("transform"), "matrix(1 0 0 1 200 0)");
  svg.tick(500);
  assert.equal(child.getAttribute("transform"), "matrix(1 0 0 1 100 0)");
  assert.equal(link.style.getPropertyValue("opacity"), "0");
  svg.tick(680);
  assert.equal(child.getAttribute("transform"), "translate(100 0)");
  assert.equal(link.style.getPropertyValue("stroke-dasharray"), "4 2");
  assert.equal(link.style.getPropertyValue("opacity"), "");
  assert.equal(finished, 1);
  cleanup();
  assert.equal(finished, 1);
});

test("cancellation restores state and never reports successful completion", () => {
  const child = node("1", 100);
  const svg = scene([child]);
  let finished = false;
  const cleanup = animateReparentLayout(svg, new Map([["1", { matrix: matrix(5) }]]), { childId: 1, onFinish: () => { finished = true; } });
  cleanup();
  svg.tick(1000);
  assert.equal(child.getAttribute("transform"), "translate(100 0)");
  assert.equal(finished, false);
});

test("descendants move with the child and newly expanded nodes wait until arrival", () => {
  const child = node("1", 100);
  const descendant = node("3", 150);
  const expanded = node("4", 180);
  expanded.style.setProperty("opacity", "0.65");
  const svg = scene([child, descendant, expanded]);
  const before = new Map([["1", { matrix: matrix(10) }], ["3", { matrix: matrix(15) }]]);
  animateReparentLayout(svg, before, { childId: "1", movingIds: [1, 3] });
  assert.equal(expanded.style.getPropertyValue("opacity"), "0");
  svg.tick(0);
  svg.tick(240);
  assert.equal(descendant.getAttribute("transform"), "matrix(1 0 0 1 15 0)");
  svg.tick(500);
  assert.equal(descendant.getAttribute("transform"), "matrix(1 0 0 1 150 0)");
  assert.equal(expanded.style.getPropertyValue("opacity"), "0");
  svg.tick(590);
  assert.ok(Number(expanded.style.getPropertyValue("opacity")) > 0);
  assert.ok(Number(expanded.style.getPropertyValue("opacity")) < 0.65);
  svg.tick(680);
  assert.equal(expanded.style.getPropertyValue("opacity"), "0.65");
});
