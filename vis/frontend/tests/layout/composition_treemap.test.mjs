import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TREEMAP_ALGORITHMS, buildQuotaTree, layoutQuotaTreemap, parseQuota, treemapMetrics } from '../../src/layout/composition_treemap.js';

test('parseQuota reads numbers, Chinese numerals and ranges', () => {
  assert.deepEqual(parseQuota('34'), { value: 34, approx: false });
  assert.deepEqual(parseQuota('二员'), { value: 2, approx: false });
  assert.deepEqual(parseQuota('二十三员'), { value: 23, approx: false });
  assert.deepEqual(parseQuota('五百人'), { value: 500, approx: false });
  assert.deepEqual(parseQuota('1-2'), { value: 1, approx: true });
  assert.deepEqual(parseQuota('二员至六员'), { value: 2, approx: true });
  assert.deepEqual(parseQuota('五指挥，共2970人'), { value: 2970, approx: true });
  assert.equal(parseQuota(''), null);
  assert.equal(parseQuota('若干'), null);
});

const model = {
  focus: { id: 1, title: '三司' },
  selfColumn: { id: 1, title: '三司', staff: [{ official: 9, staff_quota: '2' }], staffItems: [] },
  sections: [
    { id: 2, title: '盐铁', staff: [{ official: 10, staff_quota: '30' }], children: [
      { id: 4, title: '盐铁甲', staff: [{ official: 11, staff_quota: '' }], children: [] },
    ] },
    { id: 3, title: '度支', staff: [], children: [] },
    { id: 5, title: '户部', staff: [{ official: 12, staff_quota: '十员' }], children: [] },
  ],
};

test('quota tree sums own staff and marks missing quotas', () => {
  const tree = buildQuotaTree(model, { missing: 'one' });
  assert.equal(tree.children[0].value, 2);
  const yantie = tree.children[1];
  assert.equal(yantie.children[0].value, 30);
  assert.equal(yantie.children[1].children[0].missingCount, 1);
  assert.equal(tree.children[2].children[0].name, '编制未载');
  const median = buildQuotaTree(model, { missing: 'median' });
  assert.equal(median.placeholder, 10); // 已知 2、30、10 的中位数
});

for (const { key } of TREEMAP_ALGORITHMS) {
  test(`${key}: leaf areas follow quotas and stay inside the canvas`, () => {
    const tree = buildQuotaTree(model);
    const root = layoutQuotaTreemap(tree, key, { width: 600, height: 340, titleBand: 0, gap: 0, outer: 0 });
    for (const leaf of root.leaves()) {
      assert.ok(leaf.x0 >= -1e-6 && leaf.x1 <= 600 + 1e-6 && leaf.y0 >= -1e-6 && leaf.y1 <= 340 + 1e-6);
    }
    const metrics = treemapMetrics(root);
    assert.ok(metrics.areaError < 0.05, `${key} area error ${metrics.areaError}`);
  });
}

test('ordered algorithms keep sibling reading order', () => {
  const tree = buildQuotaTree(model);
  for (const key of ['strip', 'slice-dice']) {
    const root = layoutQuotaTreemap(tree, key, { width: 600, height: 340 });
    assert.equal(treemapMetrics(root).orderPreserved, 1, key);
  }
});
