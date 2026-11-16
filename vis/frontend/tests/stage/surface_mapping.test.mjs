import test from 'node:test';
import assert from 'node:assert/strict';
import { readContainerMapping } from '../../src/stage/surface_mapping.js';

test('DOM adapter returns border and scroll in CSS pixels, scale in client pixels', () => {
  const element = {
    getBoundingClientRect: () => ({ left: 100, top: 50, width: 300, height: 200 }),
    offsetWidth: 600, offsetHeight: 400, clientLeft: 2, clientTop: 3,
    scrollLeft: 10, scrollTop: 20,
  };
  assert.deepEqual(readContainerMapping(element), {
    left: 100, top: 50, scaleX: 0.5, scaleY: 0.5,
    borderLeft: 2, borderTop: 3, scrollLeft: 10, scrollTop: 20,
  });
});

test('fixed surfaces need no DOM mapping; hidden containers have no inverse', () => {
  assert.equal(readContainerMapping(), undefined);
  const surface = readContainerMapping({
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0 }),
    offsetWidth: 0, offsetHeight: 0,
  });
  assert.equal(surface.scaleX, 0);
  assert.equal(surface.scaleY, 0);
});
