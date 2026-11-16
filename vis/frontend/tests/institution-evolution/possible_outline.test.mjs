import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPossibleOutline, possibleOutlineRanges, cornerDashArray, contourEdgeLengths } from '../../src/institution-evolution/visual_primitives.js';

const box = { x: 0, y: 10, width: 107, height: 30 };
const interval = { start: 960, end: 1060 };
const x = year => year - 960;

test('可能覆盖整段真实轮廓，包括时间终点之外的尖头及边线', () => {
  assert.deepEqual(possibleOutlineRanges([{ start: 960, end: 1060, state: 'possible' }], interval, box, x),
    { dashed: [[-2, 109]], solid: [] });
});

test('同一条带的确定与可能按时间分开，不新画竖向接缝', () => {
  const result = possibleOutlineRanges([
    { start: 960, end: 1000, state: 'certain' }, { start: 1000, end: 1060, state: 'possible' },
  ], interval, box, x);
  assert.deepEqual(result, { dashed: [[40, 109]], solid: [[-2, 40]] });
});

test('其他状态不改线型，多次复置各段独立裁剪', () => {
  const parts = [{ start: 960, end: 980, state: 'possible' }, { start: 980, end: 1000, state: 'possible' },
    { start: 1040, end: 1060, state: 'weak' }];
  assert.deepEqual(possibleOutlineRanges(parts, { start: 1040, end: 1060 }, { ...box, x: 80, width: 27 }, x).dashed, []);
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
  applyPossibleOutline(group, [{ start: 1000, end: 1060, state: 'possible' }], interval, x, defs, 'test');
  const paths = group.children.filter(n => n.tagName === 'path');
  assert.equal(paths.length, 2);
  assert.equal(group.children.filter(n => n.tagName === 'text').length, 1);
  assert.equal(paths[1].attrs.d, path.attrs.d);
  assert.equal(paths[1].attrs.mask, 'url(#family-mask)');
  assert.equal(paths[1].styles['stroke-dasharray'], cornerDashArray(contourEdgeLengths(path)));
  assert.equal(paths[1].styles['stroke-dashoffset'], '0');
  assert.equal(Number(paths[1].styles['fill-opacity']), 89 / 255);
  assert.ok(paths[1].attrs.class.includes('possible-outline'));
  assert.equal(path.styles['stroke-dasharray'], undefined);
  assert.equal(paths[1].__data__, path.__data__);
  assert.ok(defs.children.every(clip => clip.children.every(node => node.tagName === 'rect')),
    'clipPath must contain supported SVG geometry directly; a g makes mixed-state bands disappear');
  assert.deepEqual(defs.children.map(n => n.children[0].attrs['clip-path']), ['url(#original)', 'url(#original)']);
});

test('跨可能与确定的长色带：裁剪几何覆盖从左端到右端，后半段填色不丢失', () => {
  const group = new Node('g'), defs = new Node('defs');
  const rect = new Node('rect', { x: 0, y: 10, width: 107, height: 30, fill: '#918069' });
  group.appendChild(rect);
  applyPossibleOutline(group, [
    { start: 960, end: 997, state: 'possible' },
    { start: 997, end: 1060, state: 'certain' },
  ], interval, x, defs, 'long-band');
  assert.equal(group.children.length, 2);
  assert.ok(group.children.every(node => node.attrs.fill === '#918069'));
  const clips = defs.children.map(clip => {
    assert.equal(clip.attrs.clipPathUnits, 'userSpaceOnUse');
    assert.ok(clip.children.every(node => node.tagName === 'rect'));
    return clip.children.map(node => [Number(node.attrs.x), Number(node.attrs.x) + Number(node.attrs.width)]);
  });
  assert.deepEqual(clips, [[[37, 109]], [[-2, 37]]]);
  assert.equal(rect.styles['stroke-dasharray'], undefined);
});

test('整段可能直接修改原图形，不增加重叠填色或额外命中对象', () => {
  const frame = new Node('path'), defs = new Node('defs');
  applyPossibleOutline(frame, [{ start: 960, end: 1060, state: 'possible' }], interval, x, defs, 'frame');
  assert.equal(frame.styles['stroke-dasharray'], '4 3');
  assert.equal(Number(frame.styles['fill-opacity']), 89 / 255);
  assert.equal(defs.children.length, 0);
});

test('推定、弱推定和确定均保留原来的实线，不套用可能状态的虚线', () => {
  for (const state of ['presumed', 'weak', 'certain']) {
    const frame = new Node('path'), defs = new Node('defs');
    applyPossibleOutline(frame, [{ start: 960, end: 1060, state }], interval, x, defs, 'frame');
    assert.equal(frame.styles['stroke-dasharray'], undefined, state);
    assert.equal(frame.styles['fill-opacity'], undefined, state);
    assert.equal(defs.children.length, 0, state);
  }
  assert.deepEqual(possibleOutlineRanges([
    { start: 960, end: 1000, state: 'possible' }, { start: 1000, end: 1060, state: 'presumed' },
  ], interval, box, x), { dashed: [[-2, 40]], solid: [[40, 109]] });
});

test('末盐案的可能与确定交替，只在可能阶段对完整轮廓使用虚线', () => {
  const parts = [
    { start: 960, end: 993.7884615384615, state: 'possible' },
    { start: 993.7884615384615, end: 994.9519230769231, state: 'certain' },
    { start: 994.9519230769231, end: 997, state: 'possible' },
    { start: 997, end: 1082, state: 'certain' },
  ];
  const { dashed, solid } = possibleOutlineRanges(parts, { start: 960, end: 1082 }, { ...box, width: 122 }, x);
  assert.deepEqual(dashed, [[-2, x(parts[0].end)], [x(parts[2].start), 37]]);
  assert.deepEqual(solid, [[x(parts[1].start), x(parts[1].end)], [37, 124]]);
});

function isPainted(runs, distance) {
  let cursor = 0;
  for (let i = 0; i < runs.length; i++) {
    if (distance < cursor + runs[i] - 1e-8) return i % 2 === 0;
    cursor += runs[i];
  }
  return true;
}
test('矩形、双尖头和凹口的每个转角两侧都有实线，周长和轮廓不变', () => {
  for (const shape of [
    new Node('rect', { width: 117.3, height: 31 }),
    new Node('path', { d: 'M0,0 H117.3 V0 L124.3,15 L117.3,30 L124.3,45 L117.3,60 H0 V60 L7,45 L0,30 L7,15 L0,0 Z' }),
  ]) {
    const lengths = contourEdgeLengths(shape);
    assert.ok(lengths.length >= 4);
    const runs = cornerDashArray(lengths).split(' ').map(Number);
    const perimeter = lengths.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(runs.reduce((a, b) => a + b, 0) - perimeter) < 1e-7);
    assert.ok(runs.some((length, i) => i % 2 === 1 && length === 3));
    let corner = 0;
    for (const length of lengths) {
      corner += length;
      for (const delta of [-0.5, 0.5]) assert.ok(isPainted(runs, (corner + delta + perimeter) % perimeter));
    }
  }
});
test('短边连续绘制，曲线轮廓保留原有虚线方式', () => {
  assert.equal(cornerDashArray([2, 3, 2, 3]), '10 0');
  assert.deepEqual(contourEdgeLengths(new Node('path', { d: 'M0,0 C0,10 20,10 20,0 Z' })), []);
});
