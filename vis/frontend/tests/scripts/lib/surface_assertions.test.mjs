import test from 'node:test';
import assert from 'node:assert/strict';
import { surfaceFailures, surfaceDifference } from '../../../scripts/lib/surface_assertions.mjs';
const sample = () => ({ scale: 0.9, nodeCount: 5, errors: [], detailText: '史料正文', legacy: [], rects: {
  svg: { x: 0, y: 0, width: 1920, height: 1080 },
  detail: { x: 88, y: 500, width: 290, height: 524 },
  search: { x: 88, y: 170, width: 290, height: 24 },
  timeline: { x: 400, y: 909, width: 1400, height: 133 },
} });
test('旧图例残留不是通过节点数量可替代的检查', () => {
  const input = sample();
  input.legacy.push({ text: '编码信息', visible: true, box: { y: 900 } });
  assert.match(surfaceFailures(input).join(), /旧图例仍显示/);
});
test('隐藏的原稿模板不会误判为可见内容', () => {
  const input = sample();
  input.legacy.push({ text: '编码信息', visible: false, box: { y: 900 } });
  assert.deepEqual(surfaceFailures(input), []);
});
test('详情延伸到底部合法，但不得占用时间轴区域', () => {
  const input = sample();
  assert.deepEqual(surfaceFailures(input), []);
  input.rects.detail.width = 400;
  assert.match(surfaceFailures(input).join(), /详情正文侵入/);
});
test('只比较归一化设计坐标，不要求不同视口的屏幕像素相同', () => {
  const a = sample(), b = sample(); b.scale = 0.2;
  assert.deepEqual(surfaceDifference(a, b), []);
  b.rects.search.x += 3;
  assert.deepEqual(surfaceDifference(a, b), ['search.x: 88 → 91']);
});
