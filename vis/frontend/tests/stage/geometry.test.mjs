import test from 'node:test';
import assert from 'node:assert/strict';
import { stageMapping, designToClient, designMatrixToClient, clientToDesign, designRectToClient,
  clientRectToDesign, clientToContainer, clientRectToContainer, isStageMappingReady } from '../../src/stage/geometry.js';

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

test('hidden or invalid hosts never supply usable overlay coordinates', () => {
  for (const mapping of [null, stageMapping(), stageMapping({ width: Infinity, height: 900 }),
    stageMapping({ width: 1728, height: NaN }), { scale: NaN, left: 0, top: 0 }]) {
    assert.equal(isStageMappingReady(mapping), false);
    assert.equal(designToClient({ x: 0, y: 0 }, mapping), null);
    assert.equal(designRectToClient({ x: 0, y: 0, width: 100, height: 50 }, mapping), null);
    assert.equal(clientRectToDesign({ left: 0, top: 0, width: 100, height: 50 }, mapping), null);
  }
});

test('rectangle conversions preserve subpixels through zoom and letterboxing', () => {
  const rect = { x: 89.25, y: 301.5, width: 371.2, height: 24.8 };
  const mapping = stageMapping({ left: -13.25, top: 75.125, width: 1234.5, height: 850.75 });
  const client = designRectToClient(rect, mapping);
  const restored = clientRectToDesign(client, mapping);
  for (const key of Object.keys(rect)) assert.ok(Math.abs(restored[key] - rect[key]) < 1e-10);
});

test('overlay coordinates account for a containing block border, scroll and scale', () => {
  const surface = { left: 100, top: 50, scaleX: 0.5, scaleY: 0.5,
    borderLeft: 2, borderTop: 3, scrollLeft: 10, scrollTop: 20 };
  assert.deepEqual(clientToContainer({ x: 150, y: 100 }, surface), { x: 108, y: 117 });
  assert.deepEqual(clientRectToContainer({ left: 150, top: 100, width: 80, height: 40 }, surface),
    { x: 108, y: 117, left: 108, top: 117, width: 160, height: 80, right: 268, bottom: 197 });
  assert.deepEqual(clientToContainer({ x: 150, y: 100 }), { x: 150, y: 100 });
  assert.equal(clientRectToContainer(null, surface), null);
  assert.equal(clientToContainer({ x: 150, y: 100 }, { scaleX: 0 }), null);
});

test('local affine transforms compose with the stage for drag animation capture', () => {
  const mapping = stageMapping({ left: 50, top: 10, width: 2000, height: 540 });
  // Reflection, rotation/skew and translation must survive as a single matrix.
  const matrix = { a: -2, b: 0.25, c: 0.75, d: 1.5, e: 300, f: 140 };
  const client = designMatrixToClient(matrix, mapping);
  assert.deepEqual(client, { a: -1, b: 0.125, c: 0.375, d: 0.75, e: 720, f: 80 });
  for (const point of [{ x: 0, y: 0 }, { x: -20, y: 30 }, { x: 71.5, y: 120.25 }]) {
    const localToDesign = { x: matrix.a * point.x + matrix.c * point.y + matrix.e,
      y: matrix.b * point.x + matrix.d * point.y + matrix.f };
    const actual = { x: client.a * point.x + client.c * point.y + client.e,
      y: client.b * point.x + client.d * point.y + client.f };
    assert.deepEqual(actual, designToClient(localToDesign, mapping));
  }
});

test('matrix conversion fails closed for hidden stages or missing geometry', () => {
  const matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const mapping = stageMapping({ width: 1728, height: 1000 });
  assert.equal(designMatrixToClient(matrix, stageMapping()), null);
  assert.equal(designMatrixToClient(null, mapping), null);
  assert.equal(designMatrixToClient({ ...matrix, e: NaN }, mapping), null);
  assert.equal(designMatrixToClient({}, mapping), null);
});
