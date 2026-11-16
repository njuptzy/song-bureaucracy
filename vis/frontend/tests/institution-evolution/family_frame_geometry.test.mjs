import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { familyTemporalSections } from '../../src/institution-evolution/root_family_outlets.js';

// Exercise the renderer's actual functions without launching a browser.
const source = readFileSync(new URL('../../src/institution-evolution/ribbon_renderer.js', import.meta.url), 'utf8');
const extract = name => {
  const start = source.indexOf(`  function ${name}(`);
  assert.ok(start >= 0);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
};
function geometry(items) {
  const band = { items, trunk: false };
  items.forEach(item => { item.band = band; });
  const context = vm.createContext({ familyTemporalSections,
    x: value => value, model: { links: [] }, itemByOrg: new Map(items.map(item => [item.org.id, item])),
    isUndatedMember: () => false });
  vm.runInContext(`${extract('familyBottom')}\n${extract('familyPath')}`, context);
  return { band, path: (...args) => context.familyPath(...args) };
}
const item = (id, parents, start, end, y) => ({
  org: { id, intervals: [{ start, end, parents }] }, y, h: 10, stripe: 10,
});

test('actual family contour releases a reused row after its child ends', () => {
  const parent = item(2, [1], 0, 100, 0);
  const child = item(3, [2], 20, 30, 30);
  const unrelated = item(4, [1], 50, 90, 30);
  const { band, path } = geometry([parent, child, unrelated]);
  // At 50–90 the bottom stays at 10, not at the child's former bottom (43).
  assert.equal(path(band, parent.org, parent.org.intervals[0], 0, 10, { frame: true }),
    'M0,0 H100 V10 H90 V10 H50 V10 H30 V43 H20 V10 H0 Z');
});

test('actual family contour releases a child at its transfer boundary', () => {
  const parent = item(2, [1], 0, 100, 0);
  const child = item(3, [2], 0, 40, 30);
  child.org.intervals.push({ start: 40, end: 100, parents: [1] });
  const grandchild = item(4, [3], 40, 100, 60);
  const { band, path } = geometry([parent, child, grandchild]);
  assert.equal(path(band, parent.org, parent.org.intervals[0], 0, 10, { frame: true }),
    'M0,0 H100 V10 H40 V43 H0 Z');
});

test('inset and open root edge preserve the temporal bottom boundary', () => {
  const parent = item(2, [1], 0, 100, 0), child = item(3, [2], 20, 30, 30);
  const { band, path } = geometry([parent, child]);
  assert.equal(path(band, parent.org, parent.org.intervals[0], 0, 10,
    { frame: true, leftInset: 2, rightInset: 3, openLeft: true }),
    'M2,0 H97 V10 H30 V43 H20 V10 H2');
});
