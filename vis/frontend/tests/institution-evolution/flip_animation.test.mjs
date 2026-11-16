import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../../src/institution-evolution/ribbon_bridge.js', import.meta.url), 'utf8');
const flipSource = source.slice(source.indexOf('function flipFrom(prev) {'), source.indexOf('const FOCUS_ZOOM_MAX'));
const drawSource = source.slice(source.indexOf('function draw(data) {'), source.indexOf('// 当前一屏缩放比例'));
const matrix = { inverse() { return this; }, multiply() { return this; } };
class Point {
  constructor(x, y) { this.x = x; this.y = y; }
  matrixTransform() { return this; }
}
function harness() {
  const log = [], changes = [], durations = [];
  let measurements = 0;
  const element = (owner, y = 10, classes = [], attrs = {}) => ({
    tagName: 'rect',
    classList: { contains: name => classes.includes(name) },
    getAttribute: key => key === 'data-entity-id' ? (owner == null ? null : String(owner)) : attrs[key] ?? null,
    hasAttribute: key => key === 'data-entity-id' && owner != null,
    getBBox() { measurements++; log.push('read'); return { x: 0, y, width: 4, height: 4 }; },
    getCTM() { log.push('read'); return matrix; },
    removeAttribute() {},
  });
  const layer = (children, type = '') => ({ children, classList: { contains: name => name === type } });
  const root = { children: [], getCTM() { log.push('read'); return matrix; } };
  const select = node => {
    const selection = {
      attr(key, value) { log.push('write'); changes.push({ node, key, value }); return this; },
      style() { log.push('write'); return this; },
      transition() { return this; }, duration(value) { durations.push(value); return this; },
      delay() { return this; }, ease() { return this; }, on() { return this; }, attrTween() { log.push('write'); return this; },
    };
    return selection;
  };
  const context = vm.createContext({
    renderInfo: { root, available: 100, plotLeft: 0, axisY: 100, rows: new Map([[1, { y: 20, y0: 0, y1: 40 }], [2, { y: 60, y0: 40, y1: 80 }]]) },
    currentScale: () => 1, lastModel: { orgById: new Map([[2, { id: 2 }]]) },
    directParentOf: org => org.id === 2 ? { id: 1 } : null,
    DOMPoint: Point, performance: { now: () => 0 }, flipUntil: 0,
    hoverAnimTimer: 0, clearTimeout() {},
    d3: { select, easeCubicInOut: () => {}, interpolateString: () => {} },
    svg: { node: () => ({ querySelector: () => null, classList: { remove() {} } }) },
  });
  vm.runInContext(flipSource, context);
  const prev = { scale: 1, available: 100, plotLeft: 0, axisY: 100, rows: new Map([[1, { y: 10 }]]), fans: new Map() };
  return { context, prev, log, changes, durations, root, element, layer, measurements: () => measurements };
}
test('FLIP measures all unowned geometry before applying any animation transform', () => {
  const h = harness();
  const tagged = Array.from({ length: 100 }, () => h.element(1));
  const child = h.element(2, 60);
  const unowned = [h.element(null), h.element(null, 60)];
  const grid = h.element(null);
  h.root.children = [h.layer([grid], 'grid-layer'), h.layer([...tagged, child, ...unowned])];
  h.context.flipFrom(h.prev);
  assert.equal(h.measurements(), 2, '100 tagged elements, new child and grid require no BBox lookup');
  const firstWrite = h.log.indexOf('write');
  assert.ok(firstWrite >= 0);
  assert.equal(h.log.slice(firstWrite).includes('read'), false, 'geometry must not be measured after animation writes');
  assert.equal(h.changes.find(change => change.node === tagged[0]).value, 'matrix(1,0,0,1,0,-10)');
  assert.equal(h.changes.find(change => change.node === child).value, 'matrix(1,0,0,1,0,-50)');
  assert.ok(h.durations.includes(420), 'existing animation duration is retained');
});
test('branch interpolation is deferred until unowned rows are measured', () => {
  const h = harness();
  const body = h.element(1, 10, ['parent-ribbon-body'], { y: '20', height: '40' });
  const fan = h.element(1, 10, ['hierarchy-join'], { d: 'M0,20L10,20Z' });
  fan.tagName = 'path';
  h.prev.rootBody = { y: 10, height: 30 };
  h.prev.fans.set(1, 'M0,10L10,10Z');
  h.root.children = [h.layer([body, fan], 'branch-layer'), h.layer([h.element(null)])];
  h.context.flipFrom(h.prev);
  const firstWrite = h.log.indexOf('write');
  assert.equal(h.log.slice(firstWrite).includes('read'), false);
  assert.ok(h.changes.some(change => change.node === body && change.key === 'height' && change.value === '40'));
  assert.ok(h.changes.some(change => change.node === fan && change.key === 'd' && change.value === 'M0,10L10,10Z'));
});
test('draw captures previous rows with one band query rather than one selector per row', () => {
  let queries = 0, snapshot;
  const bands = Array.from({ length: 100 }, (_, index) => ({
    getAttribute: () => String(index + 1), getCTM: () => matrix,
    classList: { contains: () => false },
  }));
  const context = vm.createContext({
    lastData: null, hoverAnimTimer: 0, clearTimeout() {}, animateNext: true,
    svg: { node: () => ({ classList: { remove() {} } }) }, zoom: { k: 1 },
    window: { matchMedia: () => ({ matches: false }) }, currentScale: () => 1,
    renderInfo: { rows: new Map(bands.map((_, index) => [index + 1, { y: index * 20 }])), root: {
      getCTM: () => matrix, querySelectorAll() { queries++; return bands; },
      querySelector(selector) { assert.equal(selector, '.parent-ribbon-body'); return null; },
    } },
    DOMPoint: Point, drawNow() {}, flipFrom: prev => { snapshot = prev; },
  });
  vm.runInContext(drawSource, context);
  context.draw({ orgs: [] });
  assert.equal(queries, 1);
  assert.equal(snapshot.rows.size, 100);
  assert.equal(snapshot.rows.get(100).y, 1980);
});

test('FLIP preserves screen Y when a cropped SVG changes scale or viewBox origin', () => {
  for (const [oldScale, newScale, oldOrigin, newOrigin] of [[1, .5, 18, 18], [.5, 1, 18, 18], [1, .75, 30, 12], [1, .5, 0, 0]]) {
    const h = harness();
    const band = h.element(1);
    h.root.children = [h.layer([band])];
    h.prev.scale = oldScale; h.prev.viewBoxY = oldOrigin;
    h.prev.rows = new Map([[1, { y: 200 }]]);
    h.context.renderInfo.rows = new Map([[1, { y: 360, y0: 350, y1: 400 }]]);
    h.context.currentScale = () => newScale;
    h.context.svg = { node: () => ({ getAttribute: () => `0 ${newOrigin} 100 500`, querySelector: () => null, classList: { remove() {} } }) };
    h.context.flipFrom(h.prev);
    const initial = h.changes.find(change => change.node === band && change.key === 'transform').value;
    const values = initial.match(/matrix\(([^)]+)\)/)[1].split(',').map(Number);
    const actualScreenY = newScale * (values[3] * 360 + values[5] - newOrigin);
    assert.ok(Math.abs(actualScreenY - oldScale * (200 - oldOrigin)) < 1e-9, `screen position must not jump: ${initial}`);
  }
});

test('root branch geometry receives the same cropped-origin correction', () => {
  const h = harness();
  const body = h.element(1, 10, ['parent-ribbon-body'], { y: '20', height: '40' });
  const fan = h.element(1, 10, ['hierarchy-join'], { d: 'M0,20L10,20Z' });
  fan.tagName = 'path';
  h.prev.rootBody = { y: 10, height: 30 }; h.prev.viewBoxY = 18;
  h.prev.fans.set(1, 'M0,10L10,10Z');
  h.context.currentScale = () => .5;
  h.context.svg = { node: () => ({ getAttribute: () => '0 18 100 500', querySelector: () => null, classList: { remove() {} } }) };
  h.root.children = [h.layer([body, fan], 'branch-layer')];
  h.context.flipFrom(h.prev);
  for (const node of [body, fan]) assert.equal(h.changes.find(change => change.node === node && change.key === 'transform').value, 'matrix(2,0,0,2,0,-18)');
});

test('draw captures in-flight hover position before removing its CSS transition class', () => {
  let hovering = true, snapshot;
  const reads = [];
  const node = {
    classList: { contains: () => false }, getAttribute: () => '1',
    getCTM() { reads.push('capture'); return { offset: hovering ? 7 : 30 }; },
  };
  class ScreenPoint {
    constructor(x, y) { this.x = x; this.y = y; }
    matrixTransform(transform) { return { x: this.x, y: this.y + transform.offset }; }
  }
  const context = vm.createContext({
    lastData: null, hoverAnimTimer: 0, clearTimeout() {}, animateNext: true,
    svg: { node: () => ({ getAttribute: () => '0 18 100 500', classList: { remove() { reads.push('remove'); hovering = false; } } }) }, zoom: { k: 1 },
    window: { matchMedia: () => ({ matches: false }) }, currentScale: () => 1,
    renderInfo: { rows: new Map([[1, { y: 100 }]]), root: {
      getCTM: () => ({ inverse: () => ({ multiply: other => other }) }),
      querySelectorAll: () => [node], querySelector: () => null,
    } },
    DOMPoint: ScreenPoint, drawNow() {}, flipFrom: prev => { snapshot = prev; },
  });
  vm.runInContext(drawSource, context); context.draw({ orgs: [] });
  assert.deepEqual(reads, ['capture', 'remove']);
  assert.equal(snapshot.rows.get(1).y, 107, 'capture current interpolated position, not final hover target at 130');
  assert.equal(snapshot.viewBoxY, 18);
});

test('draw and FLIP disable CSS hover transforms reopened by selection rendering', () => {
  const h = harness();
  const band = h.element(1);
  h.root.children = [h.layer([band])];
  h.root.querySelectorAll = () => [band];
  h.root.querySelector = () => null;
  let cssTransition = true;
  const events = [];
  h.context.svg = { node: () => ({
    getAttribute: () => '0 18 100 500', querySelector: () => null,
    classList: { remove() { cssTransition = false; events.push('disable CSS'); } },
  }) };
  const originalSelect = h.context.d3.select;
  h.context.d3.select = node => {
    const selection = originalSelect(node);
    const attr = selection.attr;
    selection.attr = (key, value) => {
      assert.equal(cssTransition, false, 'D3 FLIP attributes must never run under a CSS transform transition');
      events.push('D3 write'); return attr.call(selection, key, value);
    };
    return selection;
  };
  Object.assign(h.context, {
    lastData: null, animateNext: true, zoom: { k: 1 },
    window: { matchMedia: () => ({ matches: false }) },
    drawNow() { cssTransition = true; events.push('selection reopens CSS'); },
  });
  vm.runInContext(drawSource, h.context);
  h.context.draw({ orgs: [] });
  const reopen = events.indexOf('selection reopens CSS');
  const write = events.indexOf('D3 write');
  assert.ok(reopen >= 0 && write > reopen);
  assert.equal(events[reopen + 1], 'disable CSS');
  assert.equal(h.context.flipUntil, 460, 'later hover calls wait for FLIP to finish');
});
