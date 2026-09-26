import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const component = fs.readFileSync(new URL('../components/DesignTemplateCanvas.vue', import.meta.url), 'utf8');
const implementation = component.slice(component.indexOf('function proposeHierarchyReparent('), component.indexOf('const initialState ='));

// Exercise the actual pointer handlers with a scaled SVG, deterministic animation
// frames and hit testing. These checks do not launch a browser.
function harness({ invalid = false } = {}) {
  class Matrix {
    constructor(values = [1, 0, 0, 1, 0, 0]) { [this.a, this.b, this.c, this.d, this.e, this.f] = values; }
    inverse() { return new Matrix([1 / this.a, 0, 0, 1 / this.d, -this.e / this.a, -this.f / this.d]); }
    multiply(other) { return new Matrix([this.a * other.a, 0, 0, this.d * other.d, this.a * other.e + this.e, this.d * other.f + this.f]); }
  }
  class Point {
    constructor(x, y) { this.x = x; this.y = y; }
    matrixTransform(m) { return new Point(m.a * this.x + m.c * this.y + m.e, m.b * this.x + m.d * this.y + m.f); }
  }
  const node = id => {
    const classes = new Set();
    return {
      dataset: { entityId: String(id) }, style: {}, attributes: {}, children: [],
      classList: { contains: value => classes.has(value), add: (...values) => values.forEach(value => classes.add(value)), remove: (...values) => values.forEach(value => classes.delete(value)) },
      closest(selector) { return selector.startsWith('.dynamic-tree-node') ? this : null; },
      setAttribute(key, value) { this.attributes[key] = value; }, removeAttribute() {},
      querySelectorAll() { return []; }, cloneNode() { return node(id); },
      appendChild(child) { this.children.push(child); }, remove() { this.removed = true; },
      getScreenCTM() { return new Matrix([2, 0, 0, 2, 100, 60]); },
      getBoundingClientRect() { return id === 1 ? { x: 120, y: 100, width: 40, height: 20, bottom: 120 } : { x: 300, y: 160, width: 80, height: 30, bottom: 190 }; },
    };
  };
  const source = node(1), target = node(2), svg = node(0);
  source.ownerSVGElement = svg;
  source.style.opacity = '0.8';
  const listeners = new Map(), frames = new Map(), emitted = [];
  let frameId = 0, now = 0, hit = target;
  const sandbox = {
    props: { hierarchyReparentEnabled: true, data: {} }, viewMode: { value: 'hierarchy' }, selectedId: { value: 1 },
    entityMap: new Map([[1, { type: '机构' }]]), currentSnapshot: { value: {} }, toRaw: value => value,
    svgMountRef: { value: { contains: value => value === target || value === source } },
    pendingNodeClick: null, cancelReparentDrag: null, suppressReparentClickUntil: 0, reparentPreviewPending: false,
    reparentDragLabel: { value: '' }, reparentDragStyle: { value: {} },
    emit: (...args) => emitted.push(args),
    buildHierarchyReparentProposal: () => { if (invalid) throw new Error('非法上级'); return { childId: 1, parentId: 2, parentTitle: '新上级' }; },
    DOMPoint: Point, DOMMatrix: Matrix, performance: { now: () => now },
    requestAnimationFrame: callback => { frames.set(++frameId, callback); return frameId; }, cancelAnimationFrame: id => frames.delete(id),
    window: {
      innerWidth: 1000, innerHeight: 800, matchMedia: () => ({ matches: false }), clearTimeout() {},
      addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: (name, fn) => { if (listeners.get(name) === fn) listeners.delete(name); },
    },
    document: { createElementNS: () => node(0), elementsFromPoint: () => hit ? [hit] : [] },
  };
  vm.createContext(sandbox); vm.runInContext(implementation, sandbox);
  const event = (x = 130, y = 110, pointerId = 1) => ({ target: source, button: 0, pointerId, clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} });
  const dispatch = (type, value) => listeners.get(type)?.(value);
  const flush = time => { now = time; const scheduled = [...frames.values()]; frames.clear(); scheduled.forEach(fn => fn(now)); };
  sandbox.startHierarchyReparent(event());
  return { sandbox, source, target, svg, frames, listeners, emitted, event, dispatch, flush, setHit: value => { hit = value; } };
}

test('release flushes the latest hit test and lands beneath the parent in SVG coordinates', () => {
  const h = harness();
  h.setHit(null);
  h.dispatch('pointermove', h.event(200, 150)); h.flush(16);
  h.setHit(h.target);
  h.dispatch('pointerup', h.event(320, 180));
  assert.equal(h.emitted.find(([name]) => name === 'hierarchy-reparent')[1].proposal.parentId, 2);
  h.flush(300);
  const avatar = h.svg.children[0];
  assert.equal(avatar.attributes.transform, 'translate(100 49) matrix(1 0 0 1 0 0)');
  assert.notEqual(avatar.removed, true);
  assert.equal(h.source.style.opacity, '0.25');
  assert.equal(h.listeners.size, 0);
  assert.equal(h.frames.size, 0);
  assert.equal(h.emitted.at(-1)[1], false);
  h.sandbox.cancelReparentDrag();
  assert.equal(avatar.removed, true);
  assert.equal(h.source.style.opacity, '0.8');
});

test('invalid target emits its reason and animates back to the original position', () => {
  const h = harness({ invalid: true });
  h.dispatch('pointermove', h.event(320, 180)); h.flush(16);
  assert.equal(h.target.classList.contains('hierarchy-drop-invalid'), true);
  h.dispatch('pointerup', h.event(320, 180)); h.flush(300);
  assert.equal(h.emitted.find(([name]) => name === 'hierarchy-reparent')[1].error, '非法上级');
  assert.equal(h.svg.children[0].attributes.transform, 'translate(0 0) matrix(1 0 0 1 0 0)');
  assert.equal(h.target.classList.contains('hierarchy-drop-invalid'), false);
  assert.equal(h.frames.size, 0);
});

test('external cancellation clears pending frames, listeners, avatar and feedback', () => {
  const h = harness();
  h.dispatch('pointermove', h.event(320, 180)); h.flush(16);
  h.dispatch('pointermove', h.event(330, 185));
  h.sandbox.cancelReparentDrag();
  assert.equal(h.frames.size, 0); assert.equal(h.listeners.size, 0);
  assert.equal(h.svg.children[0].removed, true);
  assert.equal(h.source.style.opacity, '0.8');
  assert.equal(h.target.classList.contains('hierarchy-drop-target'), false);
  assert.equal(h.sandbox.reparentDragLabel.value, '');
  assert.equal(h.sandbox.cancelReparentDrag, null);
});

test('Escape returns the avatar without proposing a change', () => {
  const h = harness();
  h.dispatch('pointermove', h.event(320, 180)); h.flush(16);
  h.dispatch('keydown', { key: 'Escape', stopPropagation() {} }); h.flush(300);
  assert.equal(h.emitted.some(([name]) => name === 'hierarchy-reparent'), false);
  assert.equal(h.svg.children[0].removed, true);
  assert.equal(h.frames.size, 0); assert.equal(h.listeners.size, 0);
});

test('cancelling another pointer does not interrupt the active drag', () => {
  const h = harness();
  h.dispatch('pointermove', h.event(320, 180)); h.flush(16);
  h.dispatch('pointercancel', { ...h.event(320, 180, 2), type: 'pointercancel' });
  assert.equal(h.listeners.has('pointermove'), true);
  assert.equal(h.frames.size, 0);
  h.dispatch('pointercancel', { ...h.event(320, 180), type: 'pointercancel' }); h.flush(300);
  assert.equal(h.listeners.size, 0);
  assert.equal(h.svg.children[0].removed, true);
});
