import test from 'node:test';
import assert from 'node:assert/strict';
import { IDENTITY_MATRIX, multiplyMatrices, parseSvgTransform, transformPoint, svgMatrixInDesign,
  svgPointToDesign, svgBoundsInDesign, svgLocalBounds } from '../../src/stage/svg_geometry.js';

const forbidden = () => { throw new Error('Screen geometry is not a design coordinate'); };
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
