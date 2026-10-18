import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captureTimescapeScrollAnchor, resolveTimescapeScrollAnchor, visibleTimescapeLabels } from './timescape_viewport.js';

test('zoom preserves an object screen position when fixed pin gaps do not scale', () => {
  const oldY = 1529.83, newY = 1699.32, height = 524, scrollTop = oldY - height / 2;
  const anchor = captureTimescapeScrollAnchor({ items: [{ key: 'focus', y: oldY }] }, {
    scrollTop, height, scaleRatio: 1 / .6,
  });
  const scroll = resolveTimescapeScrollAnchor(anchor, { positionsByKey: new Map([['focus', { y: newY }]]) });
  assert.equal(newY - scroll, height / 2);
});

test('zoom follows the pointer-nearest row even if that label is no longer sampled', () => {
  const anchor = captureTimescapeScrollAnchor({ items: [{ key: 'a', y: 80 }, { key: 'b', y: 340 }] }, {
    scrollTop: 100, height: 400, fraction: .6, scaleRatio: 2,
  });
  assert.equal(anchor.key, 'b');
  const scroll = resolveTimescapeScrollAnchor(anchor, {
    items: [{ key: 'a', y: 120 }], positionsByKey: new Map([['b', { y: 460 }]]),
  });
  assert.equal(460 - scroll, 240);
});

test('an anchor that leaves the time window falls back to the scaled viewport', () => {
  const anchor = captureTimescapeScrollAnchor({ items: [{ key: 'outside', y: 200 }] }, {
    scrollTop: 100, height: 200, scaleRatio: 2,
  });
  assert.equal(resolveTimescapeScrollAnchor(anchor, { items: [] }), 300);
  assert.equal(resolveTimescapeScrollAnchor({ key: 'top', screenY: 200, fallback: 0 }, {
    items: [{ key: 'top', y: 40 }],
  }), 0);
});

test('a line at the top edge is suppressed once its identifying name scrolls out', () => {
  const item = { key: 'i:1', y: 46, labels: [{ box: { x1: 2, x2: 100, y1: 15, y2: 42 } }] };
  const viewport = { x1: 0, x2: 500, y1: 0, y2: 400 };
  assert.deepEqual([...visibleTimescapeLabels([item], viewport).get('i:1')], [0]);
  assert.equal(visibleTimescapeLabels([item], { ...viewport, y1: 44 }).get('i:1').size, 0);
  // A partly clipped icon also cannot identify the entire line reliably.
  assert.equal(visibleTimescapeLabels([item], { ...viewport, y1: 16 }).get('i:1').size, 0);
});

test('each restored period depends on its own label, including horizontal scroll', () => {
  const item = { key: 'i:1', labels: [
    { box: { x1: 2, x2: 100, y1: 15, y2: 42 } },
    { box: { x1: 750, x2: 848, y1: 15, y2: 42 } },
  ] };
  const viewport = { x1: 700, x2: 1000, y1: 0, y2: 400 };
  assert.deepEqual([...visibleTimescapeLabels([item], viewport).get('i:1')], [1]);
  assert.equal(visibleTimescapeLabels([item], { ...viewport, x1: 751 }).get('i:1').size, 0);
});
