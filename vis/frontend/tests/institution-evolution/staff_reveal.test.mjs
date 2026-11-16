import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../src/institution-evolution/ribbon_renderer.js', import.meta.url), 'utf8');
const start = source.indexOf('          const label = g.append("text").attr("class", "staff-text")');
const end = source.indexOf('\n          // 编制变化：', start);
class Selection {
  children = []; attrs = {}; styles = {}; handlers = {};
  element = { getCTM: () => null };
  append(tag) { const child = new Selection(); child.tag = tag; this.children.push(child); return child; }
  attr(key, value) { this.attrs[key] = value; return this; }
  style(key, value) { this.styles[key] = value; return this; }
  text(value) { this.content = value; return this; }
  on(key, handler) { this.handlers[key] = handler; return this; }
  node() { return this.element; }
  remove() { this.removed = true; }
}
test('truncated staff text reveals full text in an undimmed overlay without scheduling layout', () => {
  const root = new Selection(), g = new Selection();
  const hoverDetails = new WeakMap();
  const calls = [];
  const context = { root, g, hoverDetails, name: '官员：勾当公事、主管文字', quota: '', text: '官员：勾当…',
    x0: 30, top: 30, width: 500, right: 10, plotLeft: 10, TOP_TRIM: 0,
    axisY: 200, STAFF_LINE: 14, org: { id: 123 },
    pauseHoverReorder: id => calls.push(['pause', id]), hideTooltip: () => {},
    textWidth: text => text.length * 11 };
  vm.runInNewContext(source.slice(start, end), context);
  const detail = hoverDetails.get(g.node());
  detail.enter();
  const reveal = root.children[0];
  assert.ok(reveal.attrs.class.split(' ').includes('overlay-layer'), 'full text and backing must bypass focus dimming');
  assert.equal(reveal.styles['pointer-events'], 'none', 'overlay cannot interrupt the row hover');
  assert.equal(reveal.children[1].children.map(t => t.content).join(''), context.name);
  assert.equal(g.children[0].styles.visibility, 'hidden');
  assert.deepEqual(calls, [['pause', 123]]);
  assert.equal(g.handlers['mouseleave.staff'], undefined, 'layout-generated leave cannot close the full text');
  detail.leave();
  assert.equal(reveal.removed, true);
  assert.equal(g.children[0].styles.visibility, null);
  assert.deepEqual(calls, [['pause', 123]], 'closing local text must not restore the global selection');
});
