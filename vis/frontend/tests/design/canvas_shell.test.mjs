import test from 'node:test';
import assert from 'node:assert/strict';
import { createCanvasShell, createHistoryGlyph, canvasSlot } from '../../src/design/canvas_shell.js';
class Node {
  constructor(tag, ownerDocument) {
    this.tagName = tag; this.ownerDocument = ownerDocument; this.children = []; this.attrs = {}; this.style = {}; this.dataset = {};
    this.classList = { add: value => this.attrs.class = `${this.attrs.class || ''} ${value}`.trim() };
  }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  getAttribute(key) { return this.attrs[key] ?? null; }
  removeAttribute(key) { delete this.attrs[key]; }
  appendChild(node) { this.children.push(node); node.parentElement = this; return node; }
  replaceChildren(...nodes) { this.children = []; nodes.forEach(n => this.appendChild(n)); }
  set textContent(value) { this.ownText = String(value); }
  get textContent() { return (this.ownText || '') + this.children.map(n => n.textContent).join(''); }
  matches(selector) {
    const attr = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(selector);
    return attr ? Object.hasOwn(this.attrs, attr[1]) && (attr[2] == null || this.attrs[attr[1]] === attr[2]) : this.tagName === selector;
  }
  querySelectorAll(selector) { return this.children.flatMap(n => [...(n.matches(selector) ? [n] : []), ...n.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}
const doc = { createElementNS(_ns, tag) { return new Node(tag, doc); } };
test('both views construct complete named chrome without example institutional data', () => {
  for (const mode of ['hierarchy', 'composition']) {
    const svg = createCanvasShell(mode, doc);
    for (const name of ['project-title','dynasty','dynasty-previous','dynasty-next','category-heading','category-rule','detail-title','detail-year','detail-border-left','detail-border-right','header-rule','view-hierarchy-label','view-composition-label','view-hierarchy-tab','view-composition-tab','timeline-rule-0','timeline-rule-3','categories']) {
      assert.ok(canvasSlot(svg, name), `${mode}: ${name}`);
    }
    for (const example of ['尚书省', '公元1080年改制', '陈桥兵变', '1109年']) assert.equal(svg.textContent.includes(example), false, example);
    assert.equal(canvasSlot(svg, 'categories').children.length, 5);
    assert.equal(canvasSlot(svg, 'detail-title').textContent, '');
    assert.equal(svg.querySelector('style').textContent.includes('writing-mode'), false);
    assert.equal(canvasSlot(svg, 'paper').getAttribute('opacity'), '0.35');
  }
});
test('history glyph donors are fresh, detached and carry no invented year or reign', () => {
  const svg = createCanvasShell('hierarchy', doc);
  for (const name of ['tick','triangle','year','year-label','emperor-label','era-label','event-label','event-point','event-range']) {
    const a = createHistoryGlyph(svg, name), b = createHistoryGlyph(svg, name);
    assert.notEqual(a,b); assert.equal(a.parentElement,undefined); assert.equal(a.textContent,'');
  }
});
test('common title/control geometry is identical across view-specific style maps', () => {
  const a = createCanvasShell('hierarchy', doc), b = createCanvasShell('composition', doc);
  for (const name of ['project-title','dynasty','view-hierarchy-label','view-composition-label']) assert.equal(canvasSlot(a,name).getAttribute('transform'),canvasSlot(b,name).getAttribute('transform'));
  assert.equal(canvasSlot(a,'dynasty-next').getAttribute('d'),canvasSlot(b,'dynasty-next').getAttribute('d'));
  assert.notEqual(canvasSlot(a,'dynasty-next').getAttribute('class'),canvasSlot(b,'dynasty-next').getAttribute('class'));
});
