import test from 'node:test';
import assert from 'node:assert/strict';
import { stageMapping, designToClient, clientToDesign, designRectToClient } from './geometry.js';

test('desktop stage centers the artboard without independently scaling HTML', () => {
  const mapping = stageMapping({ left: 12, top: 20, width: 1728, height: 1000 });
  assert.equal(mapping.scale, 0.9);
  assert.equal(mapping.left, 12);
  assert.equal(mapping.top, 34);
  assert.deepEqual(designToClient({ x: 88, y: 300 }, mapping), { x: 91.2, y: 304 });
  const rect = designRectToClient({ x: 88, y: 300, width: 371, height: 24 }, mapping);
  assert.equal(rect.left, 91.2);
  assert.equal(rect.width, 333.90000000000003);
  assert.equal(rect.bottom, rect.top + rect.height);
});

test('pointer coordinates round trip at desktop, tablet and narrow viewports', () => {
  for (const [width, height] of [[1728, 1000], [1440, 900], [768, 1024], [390, 844]]) {
    const mapping = stageMapping({ left: 17, top: -30, width, height });
    for (const point of [{ x: 0, y: 0 }, { x: 88, y: 300 }, { x: 1920, y: 1080 }]) {
      const actual = clientToDesign(designToClient(point, mapping), mapping);
      assert.ok(Math.abs(actual.x - point.x) < 1e-9);
      assert.ok(Math.abs(actual.y - point.y) < 1e-9);
    }
  }
});

test('wide stage letterboxing is included in pointer and rectangle coordinates', () => {
  const mapping = stageMapping({ left: 50, top: 10, width: 2000, height: 540 });
  assert.equal(mapping.scale, 0.5);
  assert.deepEqual(designToClient({ x: 0, y: 0 }, mapping), { x: 570, y: 10 });
  assert.deepEqual(clientToDesign({ x: 570, y: 10 }, mapping), { x: 0, y: 0 });
});

test('a hidden stage has no inverse coordinate mapping', () => {
  assert.equal(clientToDesign({ x: 30, y: 40 }, stageMapping()), null);
});
