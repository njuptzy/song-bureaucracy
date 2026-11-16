import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../../src/institution-evolution/ribbon_warp.js', import.meta.url), 'utf8');
const start = source.indexOf('  const TOP_TRIM = EMBED ? 18 : 0;');
const end = source.indexOf('\n  if (measureOnly) return', start);
function bounds(options = {}) {
  return vm.runInNewContext(`${source.slice(start, end)}; ({axisY,height:height-TOP_TRIM})`, {
    EMBED: true, EMBED_AXIS: {}, measureOnly: false, viewportHeight: 1120,
    bottom: 510, footerGap: 47, HISTORY_H: 0, ...options,
  });
}
test('embedded clipping reaches the visible viewport even when content is short', () => {
  assert.equal(bounds().height, 1120);
  assert.equal(bounds().axisY, 1138);
});
test('layout measurements retain natural content height instead of stretching rows', () => {
  assert.equal(bounds({ measureOnly: true }).height, 539);
});
test('shrunken embedded canvas uses viewport height in SVG units', () => {
  const scale = 0.5;
  assert.equal(bounds({viewportHeight:1120/scale}).height * scale, 1120);
});
test('standalone axis and tall content retain their original bounds', () => {
  assert.equal(bounds({EMBED_AXIS:null}).axisY,557);
  assert.equal(bounds({bottom:2000}).axisY,2047);
});
