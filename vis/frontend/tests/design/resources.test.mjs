import test from 'node:test';
import assert from 'node:assert/strict';
import { designFontCss, prepareDesignFonts } from '../../src/design/fonts.js';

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
