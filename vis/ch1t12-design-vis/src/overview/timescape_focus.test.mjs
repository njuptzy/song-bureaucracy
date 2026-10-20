import assert from 'node:assert/strict';
import { test } from 'node:test';
import { focusedBand, focusedCentroid, layoutFocusedView } from './timescape_focus.js';

test('band choice follows TimeScape rules', () => {
  const order = ['a', 'b', 'c'];
  const rows = [2, 5, 9];
  assert.equal(focusedBand(['a'], new Map([['a', 1]]), 1, [2]), 0); // 单个选中对象：按全局相对位置
  assert.equal(focusedBand(['a'], new Map([['a', 1]]), 7, [2]), 1);
  assert.equal(focusedBand(order, new Map([['a', 1]]), 0, rows), 0); // 只与最上方相关
  assert.equal(focusedBand(order, new Map([['c', 1]]), 0, rows), 3); // 只与最下方相关
  assert.equal(focusedBand(order, new Map([['a', 1], ['b', 1]]), 0, rows), 1); // 夹在 a、b 之间
  assert.equal(focusedBand(order, new Map([['b', 1], ['c', .2]]), 0, rows), 2);
});

test('centroid weights in-range times fully and down-weights distant ones', () => {
  assert.equal(focusedCentroid([{ year: 1000 }, { year: 1020 }], [960, 1100]), 1010);
  const c = focusedCentroid([{ year: 1000 }, { year: 1250 }], [960, 1100]);
  assert.ok(c > 1000 && c < 1125, String(c));
  assert.equal(focusedCentroid([], [960, 1100]), null);
});

test('focused layout stacks focals, puts stronger associations farther away and keeps links to exact years', () => {
  const layout = layoutFocusedView({
    focals: [{ key: 'f', globalRow: 5 }],
    related: [
      { key: 'weak', globalRow: 1, scores: new Map([['f', .2]]), times: [{ focal: 'f', year: 1000 }], labelWidth: 40 },
      { key: 'strong', globalRow: 2, scores: new Map([['f', .9]]), times: [{ focal: 'f', year: 1050 }, { focal: 'f', year: 1300 }], labelWidth: 40 },
      { key: 'below', globalRow: 8, scores: new Map([['f', .5]]), times: [{ focal: 'f', year: 1100 }], labelWidth: 40 },
    ],
    range: [960, 1280], width: 640,
  });
  const y = Object.fromEntries(layout.related.map((r) => [r.key, r.y]));
  const fy = layout.focals[0].y;
  assert.ok(y.strong < y.weak && y.weak < fy, '上方带：强者在更上方');
  assert.ok(y.below > fy);
  const outside = layout.links.find((l) => l.key === 'strong' && l.year === 1300);
  assert.equal(outside.outside, true);
  const inside = layout.links.find((l) => l.key === 'below');
  assert.equal(inside.x2, (1100 - 960) / 320 * 640);
  assert.equal(inside.y2, fy);
});
