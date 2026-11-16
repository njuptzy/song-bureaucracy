import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {decodePng, encodePng, compareImages, joinImages} from '../../../scripts/lib/visual_pixels.mjs';

const image = (width, height, pixels) => ({width, height, data: Uint8Array.from(pixels)});
const pixel = rgba => image(1, 1, rgba);

// Independent fixture construction: each row below contains precomputed residuals,
// rather than applying the decoder's predictor to generate its own test input.
function pngFixture({channels = 3, filter = 0, interlace = 0, depth = 8, rows} = {}) {
  const crc = bytes => {
    let value = 0xffffffff;
    for (const byte of bytes) {
      value ^= byte;
      for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
    }
    return (value ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, payload) => {
    const result = Buffer.alloc(payload.length + 12);
    result.writeUInt32BE(payload.length); result.write(type, 4); result.set(payload, 8);
    result.writeUInt32BE(crc(result.subarray(4, -4)), result.length - 4);
    return result;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(2, 0); header.writeUInt32BE(2, 4);
  header[8] = depth; header[9] = channels === 3 ? 2 : 6; header[12] = interlace;
  const contents = rows ?? [
    [10, 20, 30, 40, 50, 60],
    [70, 80, 90, 100, 110, 120],
  ];
  const scanlines = Buffer.from(contents.flatMap(row => [filter, ...row]));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(scanlines)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const expectedRgb = image(2, 2, [10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 100, 110, 120, 255]);
const filters = [
  [[10, 20, 30, 40, 50, 60], [70, 80, 90, 100, 110, 120]],
  [[10, 20, 30, 30, 30, 30], [70, 80, 90, 30, 30, 30]],
  [[10, 20, 30, 40, 50, 60], [60, 60, 60, 60, 60, 60]],
  [[10, 20, 30, 35, 40, 45], [65, 70, 75, 45, 45, 45]],
  [[10, 20, 30, 30, 30, 30], [60, 60, 60, 30, 30, 30]],
];
for (const [filter, rows] of filters.entries()) {
  test(`decode RGB screenshot PNG with filter ${filter}`, () => {
    assert.deepEqual(decodePng(pngFixture({filter, rows})), expectedRgb);
  });
}

test('RGBA PNG roundtrip preserves all channels, including transparency and byte wrapping', () => {
  const original = image(2, 2, [0, 255, 80, 0, 8, 10, 16, 128, 255, 0, 123, 255, 44, 22, 192, 42]);
  assert.deepEqual(decodePng(encodePng(original)), original);
});

test('RGBA filter uses four bytes per pixel', () => {
  const png = pngFixture({channels: 4, filter: 1,
    rows: [[240, 250, 255, 255, 26, 26, 31, 129], [20, 40, 60, 255, 20, 20, 20, 0]],
  });
  assert.deepEqual(decodePng(png).data, Uint8Array.from([240, 250, 255, 255, 10, 20, 30, 128, 20, 40, 60, 255, 40, 60, 80, 255]));
});

test('identical images have zero difference; threshold ignores small channel changes', () => {
  const source = pixel([100, 150, 200, 255]);
  const same = compareImages(source, source);
  assert.equal(same.changedPixels, 0); assert.equal(same.meanAbsoluteError, 0);
  assert.equal(same.comparedPixels, 1); assert.equal(same.sizeMismatch, false);
  const close = compareImages(source, pixel([124, 150, 200, 255]), {threshold: 24});
  assert.equal(close.changedPixels, 0); assert.equal(close.meanAbsoluteError, 8);
  const different = compareImages(source, pixel([125, 150, 200, 255]), {threshold: 24});
  assert.equal(different.changedRatio, 1); assert.equal(different.changedPixels, 1);
  assert.deepEqual([...different.diff.data], [220, 35, 45, 255]);
});

test('transparent pixels are compared on white, with no false RGB differences', () => {
  const transparent = pixel([0, 0, 0, 0]), white = pixel([255, 255, 255, 255]);
  assert.equal(compareImages(transparent, white).changedPixels, 0);
  const semi = pixel([0, 0, 0, 128]), flattened = pixel([127, 127, 127, 255]);
  assert.equal(compareImages(semi, flattened, {threshold: 0}).changedPixels, 0);
});

test('dimension mismatch counts missing white pixels instead of silently cropping them', () => {
  const white = pixel([255, 255, 255, 255]);
  const wide = image(2, 1, [255, 255, 255, 255, 255, 255, 255, 255]);
  const compared = compareImages(white, wide);
  assert.equal(compared.sizeMismatch, true); assert.equal(compared.dimensionDiffPixels, 1);
  assert.equal(compared.changedPixels, 1); assert.equal(compared.changedRatio, .5);
  assert.equal(compared.comparedPixels, 2); assert.equal(compared.diff.width, 2);
  assert.equal(compared.meanAbsoluteError, 0);
});

test('opposite aspect ratios exclude the unused white corner from compared area', () => {
  const wide = image(2, 1, new Array(8).fill(255)), tall = image(1, 2, new Array(8).fill(255));
  const result = compareImages(wide, tall);
  assert.equal(result.comparedPixels, 3); assert.equal(result.changedPixels, 2);
  assert.equal(result.dimensionDiffPixels, 2); assert.equal(result.diff.width, 2); assert.equal(result.diff.height, 2);
  assert.deepEqual([...result.diff.data.slice(12)], [255, 255, 255, 255]);
});

test('side-by-side output preserves left/right pixels and uses white padding without scaling', () => {
  const left = image(1, 2, [1, 2, 3, 255, 4, 5, 6, 255]);
  const right = pixel([0, 0, 0, 128]);
  const joined = joinImages(left, right);
  assert.equal(joined.width, 2); assert.equal(joined.height, 2);
  assert.deepEqual([...joined.data], [1, 2, 3, 255, 127, 127, 127, 255, 4, 5, 6, 255, 255, 255, 255, 255]);
  assert.deepEqual(decodePng(encodePng(joined)), joined);
});

test('malformed, unsupported and corrupted PNGs fail explicitly', () => {
  const valid = pngFixture();
  assert.throws(() => decodePng(Buffer.from('not a PNG')), /signature/);
  assert.throws(() => decodePng(valid.subarray(0, 15)), /Truncated/);
  assert.throws(() => decodePng(valid.subarray(0, valid.length - 12)), /Incomplete/);
  assert.throws(() => decodePng(Buffer.concat([valid, Buffer.from([0])])), /trailing/);
  const corrupted = Buffer.from(valid); corrupted[20] ^= 1;
  assert.throws(() => decodePng(corrupted), /CRC mismatch/);
  assert.throws(() => decodePng(pngFixture({depth: 16})), /8-bit/);
  assert.throws(() => decodePng(pngFixture({interlace: 1})), /interlace/);
  assert.throws(() => decodePng(pngFixture({filter: 5})), /filter 5/);
  assert.throws(() => decodePng(pngFixture({rows: [[1], [2]]})), /scanline length/);
});

test('invalid image shapes and thresholds are rejected', () => {
  const valid = pixel([255, 0, 0, 255]);
  assert.throws(() => encodePng(image(0, 1, [])), /dimensions/);
  assert.throws(() => encodePng(image(1, 1, [1, 2, 3])), /RGBA/);
  assert.throws(() => joinImages(valid, {width: 1, height: 1, data: [1, 2, 3, 4]}), /RGBA/);
  assert.throws(() => compareImages(valid, valid, {threshold: -1}), /threshold/);
  assert.throws(() => compareImages(valid, valid, {threshold: 256}), /threshold/);
  assert.throws(() => compareImages(valid, valid, {threshold: NaN}), /threshold/);
});
