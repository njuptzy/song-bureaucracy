import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createInstitutionGlyphs, createCategoryGlyph, INSTITUTION_GLYPH_BOUNDS, designFontCss, prepareDesignFonts , createCanvasShell, createHistoryGlyph, canvasSlot } from "../../src/design/tokens.js";

// ── glyphs ──
await (async () => {
  const doc = { createElementNS(_ns, tag) { return { tag, attrs: {}, dataset: {}, children: [], setAttribute(k, v) { this.attrs[k] = v; }, appendChild(child) { this.children.push(child); } }; } };

  test('institution glyphs are isolated instances with existing geometry', () => {
    const a = createInstitutionGlyphs(doc), b = createInstitutionGlyphs(doc);
    assert.notEqual(a.templateGroup, b.templateGroup);
    assert.deepEqual(a.templatePolygonBounds, INSTITUTION_GLYPH_BOUNDS);
    assert.equal(a.emperorRect.attrs.width, '60.84');
    assert.equal(a.templateGroup.children[0].attrs['font-size'], '17.14px');
    assert.equal(a.templateGroup.children[1].attrs['stroke-width'], '2px');
  });

  test('category identity is explicit rather than inferred from labels', () => {
    assert.equal(createCategoryGlyph('中央机构', doc).dataset.category, '中央机构');
    assert.throws(() => createCategoryGlyph('not-a-category', doc));
  });

  test('extracted artwork contains no example facts, full-page images or SVG vertical writing', () => {
    const raw = readFileSync(new URL('../../src/design/glyphs/artwork.json', import.meta.url), 'utf8');
    for (const forbidden of ['尚书省', '元丰', '皇帝', 'writing-mode', 'data:image', 'http://127.0.0.1']) assert.equal(raw.includes(forbidden), false, forbidden);
  });
})();

// ── resources ──
await (async () => {
  const mockDocument = load => ({ fonts: { load }, getElementById: () => null, createElement: () => ({}), head: { appendChild() {} } });

  test('all font aliases use explicit files, without machine-dependent local fallback', () => {
    const css = designFontCss(path => `${path}?v=test`);
    assert.equal(css.includes('local('), false);
    assert.equal((css.match(/@font-face/g) || []).length, 6);
    assert.ok(css.includes('adobe-song.otf?v=test'));
  });

  test('font timeout remains distinguishable from actual readiness and shared loads', async () => {
    let resolve, calls = 0;
    const pending = new Promise(r => { resolve = r; });
    const doc = mockDocument(() => { calls++; return pending; });
    const a = prepareDesignFonts({ document: doc, timeout: 1 });
    assert.deepEqual(await a.firstPaint, { loaded: false, changed: false, timedOut: true });
    const b = prepareDesignFonts({ document: doc, timeout: 100 });
    assert.equal(b.firstPaint, a.firstPaint, 'repeated callers share the same expired first-paint budget');
    assert.deepEqual(await b.firstPaint, { loaded: false, changed: false, timedOut: true });
    resolve([{}]);
    assert.equal(calls, 6);
    assert.deepEqual(await a.settled, { loaded: true, changed: true, timedOut: false });
  });

  test('font failure is explicit and does not block the fallback UI', async () => {
    const fonts = prepareDesignFonts({ document: mockDocument(() => Promise.reject(new Error('offline'))) });
    assert.deepEqual(await fonts.firstPaint, { loaded: false, changed: false, timedOut: false });
  });

  test('one failed font cannot hide another font becoming available after fallback paint', async () => {
    let resolve;
    const later = new Promise(r => { resolve = r; });
    const doc = mockDocument(font => font.includes('Adobe') ? Promise.reject(new Error('offline')) : later);
    const fonts = prepareDesignFonts({ document: doc, timeout: 1 });
    assert.equal((await fonts.firstPaint).timedOut, true);
    resolve([{}]);
    assert.deepEqual(await fonts.settled, { loaded: false, changed: true, timedOut: false });
    assert.deepEqual(await prepareDesignFonts({ document: doc }).firstPaint, { loaded: false, changed: true, timedOut: false });
  });
})();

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
