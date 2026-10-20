import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../components/DesignTemplateCanvas.vue', import.meta.url), 'utf8');
const watcher = source.slice(source.indexOf('watch(() => props.data, (data) => {'));
const callback = watcher.slice(watcher.indexOf('(data) => {'), watcher.indexOf('\n  navigationStep.value')) + '\n}';

test('当前词条详情补全只更新正文，不重建时间线', () => {
  const calls = [];
  const svg = {};
  const context = vm.createContext({
    rebuildDataIndexes() {}, selectedId: { value: 12 },
    svgMountRef: { value: { querySelector: () => svg } },
    updateDetails: (node, options) => calls.push({ node, options }),
  });
  vm.runInContext(`(${callback})({detailUpdateEntityId: 12})`, context);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].node, svg);
  assert.equal(calls[0].options.refreshTimeline, false);
});

test('快速从甲切到乙，甲的详情迟到不刷新乙的面板', () => {
  let updates = 0;
  let indexUpdates = 0;
  const context = vm.createContext({
    rebuildDataIndexes() { indexUpdates++; }, selectedId: { value: 13 },
    svgMountRef: { value: { querySelector: () => ({}) } },
    updateDetails() { updates++; },
  });
  vm.runInContext(`(${callback})({detailUpdateEntityId: 12})`, context);
  assert.equal(updates, 0);
  assert.equal(indexUpdates, 1, '迟到详情仍进入缓存供下次使用');
});
