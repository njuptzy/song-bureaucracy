import {deflateSync, inflateSync} from 'node:zlib';

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_PIXELS = 64 * 1024 * 1024;
const CRC_TABLE = Uint32Array.from({length: 256}, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function dimensions(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0
    || width * height > MAX_PIXELS) throw new Error('PNG dimensions are invalid or exceed the 64M pixel limit');
}

function validateImage(image) {
  dimensions(image?.width, image?.height);
  if (!(image.data instanceof Uint8Array) || image.data.length !== image.width * image.height * 4) {
    throw new Error('Image data must contain exactly width × height × 4 RGBA bytes');
  }
}

function paeth(left, up, upperLeft) {
  const prediction = left + up - upperLeft;
  const a = Math.abs(prediction - left), b = Math.abs(prediction - up), c = Math.abs(prediction - upperLeft);
  return a <= b && a <= c ? left : b <= c ? up : upperLeft;
}

/** Decode the non-interlaced, 8-bit RGB/RGBA PNGs emitted by Playwright. */
export function decodePng(input) {
  const png = Buffer.from(input);
  if (png.length < 8 || !png.subarray(0, 8).equals(SIGNATURE)) throw new Error('Invalid PNG signature');
  let offset = 8, width, height, channels, ended = false, transparent = null;
  const imageChunks = [];
  while (offset < png.length) {
    if (offset + 12 > png.length) throw new Error('Truncated PNG chunk');
    const length = png.readUInt32BE(offset);
    if (length > png.length - offset - 12) throw new Error('Truncated PNG chunk data');
    const type = png.toString('ascii', offset + 4, offset + 8);
    const bytes = png.subarray(offset + 8, offset + 8 + length);
    const checksum = png.readUInt32BE(offset + 8 + length);
    if (crc32(png.subarray(offset + 4, offset + 8 + length)) !== checksum) throw new Error(`PNG CRC mismatch: ${type}`);
    if (!width && type !== 'IHDR') throw new Error('PNG must begin with IHDR');
    if (type === 'IHDR') {
      if (width || length !== 13) throw new Error('Invalid PNG IHDR');
      width = bytes.readUInt32BE(0); height = bytes.readUInt32BE(4);
      dimensions(width, height);
      if (bytes[8] !== 8 || ![2, 6].includes(bytes[9])) throw new Error('Only 8-bit RGB/RGBA PNG is supported');
      if (bytes[10] !== 0 || bytes[11] !== 0 || bytes[12] !== 0) throw new Error('Unsupported PNG compression, filter or interlace');
      channels = bytes[9] === 2 ? 3 : 4;
    } else if (type === 'IDAT') {
      imageChunks.push(bytes);
    } else if (type === 'tRNS') {
      if (channels !== 3 || length !== 6) throw new Error('Invalid PNG transparency chunk');
      transparent = [bytes.readUInt16BE(0), bytes.readUInt16BE(2), bytes.readUInt16BE(4)];
    } else if (type === 'IEND') {
      if (length !== 0) throw new Error('Invalid PNG IEND');
      ended = true;
      offset += 12;
      break;
    } else if (!(png[offset + 4] & 32) && type !== 'PLTE') {
      throw new Error(`Unsupported critical PNG chunk: ${type}`);
    }
    offset += length + 12;
  }
  if (!ended || !imageChunks.length || offset !== png.length) throw new Error('Incomplete PNG or trailing data');
  const stride = width * channels, expected = (stride + 1) * height;
  const packed = inflateSync(Buffer.concat(imageChunks), {maxOutputLength: expected});
  if (packed.length !== expected) throw new Error('Incorrect PNG scanline length');
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = packed[y * (stride + 1)];
    if (filter > 4) throw new Error(`Unsupported PNG filter ${filter}`);
    for (let x = 0; x < stride; x++) {
      const index = y * stride + x;
      const left = x >= channels ? pixels[index - channels] : 0;
      const up = y ? pixels[index - stride] : 0;
      const upperLeft = y && x >= channels ? pixels[index - stride - channels] : 0;
      const prediction = [0, left, up, Math.floor((left + up) / 2), paeth(left, up, upperLeft)][filter];
      pixels[index] = (packed[y * (stride + 1) + x + 1] + prediction) & 255;
    }
  }
  const data = new Uint8Array(width * height * 4);
  for (let pixel = 0; pixel < width * height; pixel++) {
    const source = pixel * channels, target = pixel * 4;
    data[target] = pixels[source]; data[target + 1] = pixels[source + 1]; data[target + 2] = pixels[source + 2];
    data[target + 3] = channels === 4 ? pixels[source + 3]
      : transparent?.every((value, channel) => value === pixels[source + channel]) ? 0 : 255;
  }
  return {width, height, data};
}

function chunk(type, data) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length, 0); bytes.write(type, 4, 4, 'ascii');
  bytes.set(data, 8); bytes.writeUInt32BE(crc32(bytes.subarray(4, bytes.length - 4)), bytes.length - 4);
  return bytes;
}

/** Encode a screenshot/report image as RGBA PNG without third-party packages. */
export function encodePng(image) {
  validateImage(image);
  const {width, height, data} = image;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  const stride = width * 4, rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) rows.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  return Buffer.concat([SIGNATURE, chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

function whiteImage(width, height) {
  dimensions(width, height);
  return {width, height, data: new Uint8Array(width * height * 4).fill(255)};
}

function flattenedChannel(image, index, channel) {
  const alpha = image.data[index + 3] / 255;
  return Math.round(image.data[index + channel] * alpha + 255 * (1 - alpha));
}

/** No scaling or cropping: the first image is left, the second is right; padding is white. */
export function joinImages(left, right) {
  validateImage(left); validateImage(right);
  const joined = whiteImage(left.width + right.width, Math.max(left.height, right.height));
  for (const [image, offsetX] of [[left, 0], [right, left.width]]) {
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
      const source = (y * image.width + x) * 4, target = (y * joined.width + x + offsetX) * 4;
      for (let channel = 0; channel < 3; channel++) joined.data[target + channel] = flattenedChannel(image, source, channel);
    }
  }
  return joined;
}

/**
 * Compare white-composited RGB channels. A pixel changes when any channel exceeds
 * threshold; pixels present in only one image always count, even if pure white.
 * comparedPixels is the union of both rectangles (not unused padding corners).
 * meanAbsoluteError measures color only; dimensionDiffPixels separately records missing area.
 */
export function compareImages(left, right, {threshold = 24} = {}) {
  validateImage(left); validateImage(right);
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 255) throw new Error('Pixel threshold must be within 0–255');
  const diff = whiteImage(Math.max(left.width, right.width), Math.max(left.height, right.height));
  let changedPixels = 0, comparedPixels = 0, absoluteError = 0, dimensionDiffPixels = 0;
  for (let y = 0; y < diff.height; y++) for (let x = 0; x < diff.width; x++) {
    const inLeft = x < left.width && y < left.height, inRight = x < right.width && y < right.height;
    if (!inLeft && !inRight) continue;
    comparedPixels++;
    const leftIndex = (y * left.width + x) * 4, rightIndex = (y * right.width + x) * 4;
    let maxDifference = 0, shade = 0;
    for (let channel = 0; channel < 3; channel++) {
      const a = inLeft ? flattenedChannel(left, leftIndex, channel) : 255;
      const b = inRight ? flattenedChannel(right, rightIndex, channel) : 255;
      const difference = Math.abs(a - b);
      maxDifference = Math.max(maxDifference, difference); absoluteError += difference; shade += a;
    }
    const missing = inLeft !== inRight;
    if (missing) dimensionDiffPixels++;
    const changed = missing || maxDifference > threshold;
    const target = (y * diff.width + x) * 4;
    if (changed) {
      changedPixels++;
      diff.data.set([220, 35, 45, 255], target);
    } else {
      const gray = Math.round(215 + shade / 3 * 40 / 255);
      diff.data.set([gray, gray, gray, 255], target);
    }
  }
  return {
    diff, changedPixels, comparedPixels, changedRatio: changedPixels / comparedPixels,
    meanAbsoluteError: absoluteError / (comparedPixels * 3), dimensionDiffPixels,
    sizeMismatch: left.width !== right.width || left.height !== right.height,
  };
}
