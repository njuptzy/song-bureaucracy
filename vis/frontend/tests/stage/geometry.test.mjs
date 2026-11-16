import test from "node:test";
import assert from "node:assert/strict";
import { rectPolygon, intersectPolygons, polygonCss, stageMapping, designToClient, designMatrixToClient, clientToDesign, designRectToClient, clientRectToDesign, clientToContainer, clientRectToContainer, isStageMappingReady, readContainerMapping , IDENTITY_MATRIX, multiplyMatrices, parseSvgTransform, transformPoint, svgMatrixInDesign,
  svgPointToDesign, svgBoundsInDesign, svgLocalBounds } from "../../src/stage/geometry.js";

// ── anchor_geometry ──
await (async () => {
  const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

  const box = (x, y, width, height) => rectPolygon({ x, y, width, height }, identity);

  test('nested viewports clip a scrolling page on both axes', () => {
    const page = box(10, 20, 100, 100);
    const result = intersectPolygons(intersectPolygons(page, box(30, 0, 100, 80)), box(0, 0, 60, 100));
    assert.equal(Math.min(...result.map(p => p.x)), 30);
    assert.equal(Math.max(...result.map(p => p.x)), 60);
    assert.equal(Math.min(...result.map(p => p.y)), 20);
    assert.equal(Math.max(...result.map(p => p.y)), 80);
  });

  test('rotated and mirrored clips retain the exact polygon', () => {
    const diamond = rectPolygon({ x: 0, y: 0, width: 10, height: 10 }, { a: 1, b: 1, c: 1, d: -1, e: 0, f: 10 });
    assert.deepEqual(intersectPolygons(diamond, box(-20, -20, 100, 100)), diamond);
    const result = intersectPolygons(box(-20, -20, 100, 100), diamond);
    assert.equal(result.length, 4);
    assert.ok(result.every(point => Math.abs(point.x - 10) + Math.abs(point.y - 10) <= 10 + 1e-9));
  });

  test('a page outside either ancestor viewport is fully hidden', () => {
    assert.deepEqual(intersectPolygons(box(100, 100, 10, 10), box(0, 0, 20, 20)), []);
    assert.equal(polygonCss([]), 'inset(100%)');
    assert.deepEqual(intersectPolygons(box(0, 0, 20, 20), []), []);
  });
})();

// ── geometry ──
await (async () => {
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
})();

// ── surface_mapping ──
await (async () => {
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
})();

const forbidden = () => { throw new Error("Screen geometry is not a design coordinate"); };
const element = (parentElement, attributes = {}, bounds = { x: 0, y: 0, width: 20, height: 10 }, localName = 'g') => ({
  parentElement, localName,
  getAttribute: name => attributes[name] ?? null,
  getBBox: () => bounds,
  getCTM: forbidden, getScreenCTM: forbidden, getBoundingClientRect: forbidden,
});
const near = (actual, expected) => {
  for (const [key, value] of Object.entries(expected)) assert.ok(Math.abs(actual[key] - value) < 1e-8, `${key}: ${actual[key]} != ${value}`);
};
const nativeMatrix = values => ({ ...IDENTITY_MATRIX, ...values,
  inverse() {
    const { a, b, c, d, e, f } = this, det = a * d - b * c;
    return nativeMatrix({ a: d / det, b: -b / det, c: -c / det, d: a / det,
      e: (c * f - d * e) / det, f: (b * e - a * f) / det });
  },
  multiply(other) { return nativeMatrix(multiplyMatrices(this, other)); },
});

test('nested SVG transforms compose in declared order without any screen measurement', () => {
  const root = element(null, { transform: 'scale(0)' }, undefined, 'svg');
  const parent = element(root, { transform: 'translate(100 200) scale(2 3)' });
  const child = element(parent, { transform: 'translate(4 5)' });
  near(svgPointToDesign(child, { x: 6, y: 7 }, root), { x: 120, y: 236 });
  near(svgBoundsInDesign(child, root), { x: 108, y: 215, width: 40, height: 30 });
  assert.deepEqual(svgMatrixInDesign(root, root), IDENTITY_MATRIX);
});

test('rotated and skewed bounds project all four local corners', () => {
  const root = element(null);
  const rotated = element(root, { transform: 'translate(50 80) rotate(90)' });
  near(svgBoundsInDesign(rotated, root), { x: 40, y: 80, width: 10, height: 20 });
  const skewed = element(root, { transform: 'skewX(45) scale(-2 3)' });
  near(svgBoundsInDesign(skewed, root), { x: -40, y: 0, width: 70, height: 30 });
  near(transformPoint(parseSvgTransform('rotate(90 10 20)'), { x: 20, y: 20 }), { x: 10, y: 30 });
});

test('CSS transitions use the current interpolated matrix rather than the final SVG attribute', () => {
  const root = element(null), parent = element(root, { transform: 'translate(100 50)' });
  const child = element(parent, { transform: 'scale(1)' });
  root.isConnected = child.isConnected = true;
  root.getCTM = () => nativeMatrix({ a: 0.9, d: 0.9, e: 10, f: 20 });
  let current = { a: 1.04, d: 1.04, e: 99.6, f: 49.8 };
  child.getCTM = () => root.getCTM().multiply(nativeMatrix(current));
  const options = { styleOf: () => { throw new Error('Do not reconstruct CSS geometry from computed strings'); } };
  near(svgBoundsInDesign(child, root, options), { x: 99.6, y: 49.8, width: 20.8, height: 10.4 });
  // The next sampled animation frame updates geometry, without changing data.
  current = { a: 1.08, d: 1.08, e: 99.2, f: 49.6 };
  near(svgBoundsInDesign(child, root, options), { x: 99.2, y: 49.6, width: 21.6, height: 10.8 });
});

test('WebKit computed none cannot erase SVG attribute transforms from rendered anchors', () => {
  const root = element(null), parent = element(root, { transform: 'translate(-50 -48)' });
  const child = element(parent, { transform: 'translate(100 80)' });
  root.isConnected = child.isConnected = true;
  root.getCTM = () => nativeMatrix({ a: 0.9, d: 0.9 });
  child.getCTM = () => nativeMatrix({ a: 0.9, d: 0.9, e: 45, f: 28.8 });
  near(svgBoundsInDesign(child, root, { styleOf: () => ({ transform: 'none' }) }),
    { x: 50, y: 32, width: 20, height: 10 });
});

test('missing or singular live CTMs fail closed without substituting declaration coordinates', () => {
  const root = element(null), child = element(root, { transform: 'translate(100 80)' });
  root.isConnected = child.isConnected = true;
  const options = { styleOf: () => ({ transform: 'none' }) };
  root.getCTM = () => nativeMatrix({ a: 0, d: 0 });
  child.getCTM = () => nativeMatrix();
  assert.equal(svgMatrixInDesign(child, root, options), null);
  root.getCTM = () => nativeMatrix();
  child.getCTM = () => null;
  assert.equal(svgMatrixInDesign(child, root, options), null);
  child.getCTM = forbidden;
  assert.equal(svgMatrixInDesign(child, root, options), null);
  child.isConnected = false;
  near(svgMatrixInDesign(child, root, options), { ...IDENTITY_MATRIX, e: 100, f: 80 });
});

test('hidden, detached and zero-scale outer stages do not erase local geometry', () => {
  const outer = element(null, { transform: 'scale(0)', display: 'none' });
  const root = element(outer, {}, undefined, 'svg');
  const node = element(root, { transform: 'translate(12 34)', display: 'none' });
  const before = svgBoundsInDesign(node, root);
  assert.deepEqual(before, { x: 12, y: 34, width: 20, height: 10 });
  root.parentElement = element(null, { transform: 'scale(0.32) translate(10 200)' });
  assert.deepEqual(svgBoundsInDesign(node, root), before);
});

test('nested viewBox meet, slice and non-uniform viewports map to the same design root', () => {
  const root = element(null, {}, undefined, 'svg');
  const nested = attributes => element(root, { x: '20', y: '30', width: '200', height: '100',
    viewBox: '10 20 100 100', ...attributes }, undefined, 'svg');
  near(svgPointToDesign(element(nested({})), { x: 10, y: 20 }, root), { x: 70, y: 30 });
  near(svgPointToDesign(element(nested({ preserveAspectRatio: 'xMaxYMax slice' })), { x: 110, y: 120 }, root), { x: 220, y: 130 });
  near(svgPointToDesign(element(nested({ preserveAspectRatio: 'none', transform: 'translate(5 6)' })), { x: 110, y: 120 }, root), { x: 225, y: 136 });
  assert.equal(svgMatrixInDesign(element(root, { viewBox: '0 0 100 100' }, undefined, 'svg'), root), null);
  assert.equal(svgMatrixInDesign(element(nested({ width: '50%' })), root), null);
});

test('invalid ancestry or unavailable measurements fail closed, but zero-area lines are valid', () => {
  const root = element(null), alien = element(null);
  assert.equal(svgMatrixInDesign(element(alien), root), null);
  const missing = element(root);
  missing.getBBox = () => { throw new Error('not available'); };
  assert.equal(svgLocalBounds(missing), null);
  assert.equal(svgBoundsInDesign(missing, root), null);
  assert.deepEqual(svgBoundsInDesign(element(root, {}, { x: 20, y: 10, width: 0, height: 30 }), root),
    { x: 20, y: 10, width: 0, height: 30 });
  assert.equal(svgPointToDesign(element(root), { x: NaN, y: 10 }, root), null);
});

test('transform parser rejects unsupported geometry instead of returning a false identity', () => {
  assert.equal(parseSvgTransform('translate(10%)'), null);
  assert.equal(parseSvgTransform('perspective(100px)'), null);
  assert.equal(parseSvgTransform('rotate(20 10)'), null);
  assert.equal(parseSvgTransform('translate(4) unknown(2)'), null);
  assert.equal(parseSvgTransform('matrix(1, 0, 0, 1, 0, Infinity)'), null);
  assert.equal(parseSvgTransform('matrix3d(1,0,0,0,0,1,0,0,0,0,1,0.1,10,20,0,1)'), null);
  assert.deepEqual(parseSvgTransform('matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,10,20,0,1)'),
    { a: 1, b: 0, c: 0, d: 1, e: 10, f: 20 });
  near(transformPoint(parseSvgTransform('translate(1e2px, -2e1px) rotate(90deg)'), { x: 1, y: 2 }), { x: 98, y: -19 });
});
