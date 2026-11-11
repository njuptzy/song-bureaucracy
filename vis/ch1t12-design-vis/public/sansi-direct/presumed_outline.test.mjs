import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPresumedOutline, presumedOutlineRanges } from './presumed_outline.js';

const box = { x: 0, y: 10, width: 107, height: 30 };
const interval = { start: 960, end: 1060 };
const x = year => year - 960;

test('推定覆盖整段真实轮廓，包括时间终点之外的尖头及边线', () => {
  assert.deepEqual(presumedOutlineRanges([{ start: 960, end: 1060, state: 'presumed' }], interval, box, x),
    { dashed: [[-2, 109]], solid: [] });
});

test('同一条带的确定与推定按时间分开，不新画竖向接缝', () => {
  const result = presumedOutlineRanges([
    { start: 960, end: 1000, state: 'certain' }, { start: 1000, end: 1060, state: 'presumed' },
  ], interval, box, x);
  assert.deepEqual(result, { dashed: [[40, 109]], solid: [[-2, 40]] });
});

test('其他状态不改线型，多次复置各段独立裁剪', () => {
  const parts = [{ start: 960, end: 980, state: 'possible' }, { start: 980, end: 1000, state: 'presumed' },
    { start: 1040, end: 1060, state: 'weak' }];
  assert.deepEqual(presumedOutlineRanges(parts, { start: 1040, end: 1060 }, { ...box, x: 80, width: 27 }, x).dashed, []);
});

// SVG DOM surrogate: verify real contour reuse, existing masks, and text ownership.
class Node {
  constructor(tagName, attrs = {}) {
    this.tagName = tagName; this.attrs = { ...attrs }; this.children = []; this.styles = {};
    this.style = { setProperty: (k, v) => { this.styles[k] = v; } };
    this.ownerDocument = { createElementNS: (_, tag) => new Node(tag) };
  }
  getBBox() { return box; }
  getAttribute(k) { return this.attrs[k] ?? null; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  removeAttribute(k) { delete this.attrs[k]; }
  appendChild(n) { this.children.push(n); n.parentNode = this; }
  insertBefore(n, sibling) { const i = this.children.indexOf(sibling); this.children.splice(i < 0 ? this.children.length : i, 0, n); n.parentNode = this; }
  get nextSibling() { return this.parentNode?.children[this.parentNode.children.indexOf(this) + 1] ?? null; }
  cloneNode() { const n = new Node(this.tagName, this.attrs); Object.assign(n.styles, this.styles); return n; }
}

test('下级尖头路径按时段改成完整虚线，保留填色、嵌套遮罩与文字', () => {
  const group = new Node('g'), defs = new Node('defs');
  const path = new Node('path', { d: 'M0,10 H100 L107,25 L100,40 H0 Z', mask: 'url(#family-mask)', 'clip-path': 'url(#original)', class: 'band-shape' });
  path.__data__ = { id: 9 };
  group.appendChild(path); group.appendChild(new Node('text'));
  applyPresumedOutline(group, [{ start: 1000, end: 1060, state: 'presumed' }], interval, x, defs, 'test');
  const paths = group.children.filter(n => n.tagName === 'path');
  assert.equal(paths.length, 2);
  assert.equal(group.children.filter(n => n.tagName === 'text').length, 1);
  assert.equal(paths[1].attrs.d, path.attrs.d);
  assert.equal(paths[1].attrs.mask, 'url(#family-mask)');
  assert.equal(paths[1].styles['stroke-dasharray'], '4 3');
  assert.equal(path.styles['stroke-dasharray'], undefined);
  assert.equal(paths[1].__data__, path.__data__);
  assert.deepEqual(defs.children.map(n => n.children[0].attrs['clip-path']), ['url(#original)', 'url(#original)']);
});

test('整段推定直接修改原图形，不增加重叠填色或额外命中对象', () => {
  const frame = new Node('path'), defs = new Node('defs');
  applyPresumedOutline(frame, [{ start: 960, end: 1060, state: 'presumed' }], interval, x, defs, 'frame');
  assert.equal(frame.styles['stroke-dasharray'], '4 3');
  assert.equal(defs.children.length, 0);
});
