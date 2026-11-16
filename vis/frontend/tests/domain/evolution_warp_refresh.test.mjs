import test from 'node:test';
import assert from 'node:assert/strict';
import { createEvolutionTimeline } from '../../src/views/evolution/timeline.js';
import { hostFixture } from '../../src/views/evolution/host_fixture.mjs';
import { bindHierarchyHistory } from '../../src/utils/hierarchy_history.js';
import { STATIC_MAJOR_EVENT_TITLES } from '../../src/domain/major_events.js';
class SvgNode {
  constructor(tag) { this.tagName = tag; this.children = []; this.attributes = new Map(); this.textContent = ''; this.style = { setProperty() {}, removeProperty() {} }; this.classList = { add: name => this.setAttribute('class', name) }; }
  setAttribute(key, value) { this.attributes.set(key, String(value)); }
  getAttribute(key) { return this.attributes.get(key) ?? null; }
  appendChild(node) { node.remove(); this.children.push(node); node.parentElement = this; return node; }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(n => n !== this); this.parentElement = null; }
  replaceChildren(...nodes) { this.children.forEach(node => node.parentElement = null); this.children = []; nodes.forEach(node => this.appendChild(node)); }
  cloneNode(deep = false) { const node = new SvgNode(this.tagName); node.attributes = new Map(this.attributes); node.textContent = this.textContent; if (deep) this.children.forEach(child => node.appendChild(child.cloneNode(true))); return node; }
  matches(selector) {
    const cls = /^\.([\w-]+)$/.exec(selector);
    if (cls) return (this.getAttribute('class') || '').split(/\s+/).includes(cls[1]);
    const attr = /^(\w+)\[(\w+)="([^"]+)"\]$/.exec(selector);
    return attr ? this.tagName === attr[1] && this.getAttribute(attr[2]) === attr[3] : this.tagName === selector;
  }
  querySelectorAll(selector) {
    const selectors = selector.split(',').map(s => s.trim());
    if (selectors.length > 1) return [...new Set(selectors.flatMap(s => this.querySelectorAll(s)))];
    const space = selector.indexOf(' ');
    if (space >= 0) return this.querySelectorAll(selector.slice(0, space)).flatMap(n => n.querySelectorAll(selector.slice(space + 1)));
    return this.children.flatMap(node => [...(node.matches(selector) ? [node] : []), ...node.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}
function node(parent, tag, attrs = {}, text = '') { const n = new SvgNode(tag); Object.entries(attrs).forEach(([k,v]) => n.setAttribute(k,v)); n.textContent = text; return parent.appendChild(n); }
test('focus axis refresh preserves diagram and detail DOM; regenerates ticks, eras, events and one range control', () => {
  const oldDocument = globalThis.document;
  globalThis.document = { createElementNS: (_ns, tag) => new SvgNode(tag) };
  try {
    const svg = new SvgNode('svg');
    const diagram = node(svg, 'g', { class: 'dynamic-tree-viewport' });
    const details = node(svg, 'g', { class: 'detail-panel-group' });
    node(svg, 'path', { d: 'M837.34,1027.81' });
    node(svg, 'text', { transform: 'translate(0 1035.22)' }, '1109年');
    node(svg, 'line', { y1: 1018, y2: 1023.75, x1: 0, x2: 0 });
    node(svg, 'text', { transform: 'translate(0 931.02)' }, STATIC_MAJOR_EVENT_TITLES[0]);
    node(svg, 'line', { y1: 909.59, y2: 916.43, class: 'cls-26' });
    node(svg, 'rect', { y: 909.83, height: 2.95 });
    let width = 12, fullRenders = 0, marks = 0;
    const bind = () => {
      bindHierarchyHistory(svg, { meta: { eras: [{ name: '乾兴', start: 1022, end: 1022 }, { name: '天圣', start: 1023, end: 1027 }] }, yearScale: y => (y - 1022) * width, YEAR_MIN: 1022, YEAR_MAX: 1027, preserveDesignAxis: true });
      node(svg, 'g', { class: 'timeline-range-control' });
    };
    bind();
    const timeline = createEvolutionTimeline({
      getSvg: () => svg, getWarp: () => { marks++; return {years:[1022,1023,1027],fr:[0,100,120]}; },
      scale: year => (year - 1022) * width, bottom:905, applyFrame() {}, bindAxis:bind,
      render: () => { fullRenders++; },
    });
    for (const nextWidth of [40, 12, 40]) {
      width = nextWidth;
      timeline.refresh();
      assert.equal(svg.querySelector('.dynamic-tree-viewport'), diagram);
      assert.equal(svg.querySelector('.detail-panel-group'), details);
      assert.equal(svg.querySelectorAll('.evolution-warp-bands').length, 1);
      const band = svg.querySelector('.evolution-warp-bands').children[0];
      assert.equal(Number(band.getAttribute('width')), width);
      for (const cls of ['timeline-year-ticks', 'timeline-major-events', 'timeline-data-labels', 'timeline-range-control']) assert.equal(svg.querySelectorAll('.'+cls).length, 1, cls);
      assert.ok(svg.querySelector('.timeline-year-ticks').children.length > 0, 'tick donor survives repeated refresh');
      const labels = svg.querySelectorAll('text').filter(n => n.getAttribute('y') === '982.24').map(n => n.textContent);
      assert.equal(labels.includes('乾兴'), width === 40, 'era visibility follows changed width');
    }
    assert.equal(fullRenders, 0);
    assert.equal(marks, 3);
  } finally { if (oldDocument === undefined) delete globalThis.document; else globalThis.document = oldDocument; }
});
test('warp update uses full render only while the template is not mounted', () => {
  let renders = 0;
  const timeline = createEvolutionTimeline({getSvg:()=>null,render:()=>{renders++;}});
  timeline.refresh();
  assert.equal(renders, 1);
  const fixture = hostFixture();
  fixture.host.state.ready = true;
  fixture.send({ type: 'evolution:warp', warp: { start: 1000, end: 1100 } });
  assert.equal(fixture.warps, 1);
  assert.equal(fixture.renders, 0);
  assert.equal(fixture.host.state.warp.start, 1000);
  fixture.host.dispose();
});
