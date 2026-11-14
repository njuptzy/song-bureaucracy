import test from 'node:test';
import assert from 'node:assert/strict';
import { createTemplateSource } from './template_source.js';
import { designFontCss, prepareDesignFonts } from './fonts.js';

const donor = { localName: 'svg', getAttribute: () => '', cloneNode: () => ({ copy: true }) };
const parse = () => ({ documentElement: donor, querySelector: () => null });
test('concurrent template loads share a request and clones never become the donor', async () => {
  let calls = 0;
  const source = createTemplateSource({ parse, importNode: x => x, fetchResource: async () => { calls++; return { ok: true, text: async () => '<svg/>' }; } });
  await Promise.all([source.load('a'), source.load('a')]);
  assert.equal(calls, 1);
  assert.notEqual(source.clone('a'), source.get('a'));
  assert.notEqual(source.clone('a'), source.clone('a'));
});
test('failed requests are retryable and do not poison cache', async () => {
  let calls = 0;
  const source = createTemplateSource({ parse, importNode: x => x, fetchResource: async () => ({ ok: ++calls > 1, status: 503, text: async () => '' }) });
  await assert.rejects(source.load('a'), /503/);
  assert.equal(source.has('a'), false);
  await source.load('a'); assert.equal(calls, 2);
});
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
