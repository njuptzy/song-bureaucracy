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
    sansiActive: { value: false },
    hierarchySelectedLink: { value: null }, stripSelectedRelation: { value: null }, sansiEventFocus: null,
  });
  vm.runInContext(`(${callback})({detailUpdateEntityId: 12})`, context);
  assert.equal(updates, 0);
  assert.equal(indexUpdates, 1, '迟到详情仍进入缓存供下次使用');
});


test('清空详情加载文字时保持空白，不自动替换为暂无资料', () => {
  let displayed;
  const element = { replaceChildren: (value) => { displayed = value; } };
  const context = vm.createContext({ document: { createTextNode: (value) => value } });
  vm.runInContext(source.match(/function setText\(element, text\) \{[^]*?\n\}/)[0], context);
  for (const value of ["", null, undefined]) {
    context.setText(element, value);
    assert.equal(displayed, "");
  }
  context.setText(element, "职掌原文");
  assert.equal(displayed, "职掌原文");
});


test('选中展开编制内的官职时保留所在机构，兼容多机构任职和待生效编制', () => {
  const org = { id: 1, type: '机构' };
  const otherOrg = { id: 2, type: '机构' };
  const official = { id: 3, type: '官职' };
  let edges = [{ official: 3, org: 2 }, { official: 3, org: 1 }];
  const context = vm.createContext({
    viewMode: { value: 'hierarchy' }, compositionFocusId: { value: null },
    inlineDetailOfficialId: { value: 3 }, expandedDetailId: { value: 1 },
    entityMap: new Map([[1, org], [2, otherOrg], [3, official]]),
    selectedEntity: () => official, staffEdgesForView: () => edges,
  });
  vm.runInContext(source.match(/function graphFocusEntity\(\) \{[^]*?\n\}/)[0], context);
  assert.equal(context.graphFocusEntity(), org);
  edges = [];
  assert.equal(context.graphFocusEntity(), org);
});

test('多选中非活动机构的原文补载完成也刷新详情', () => {
  let updates = 0;
  const context = vm.createContext({
    rebuildDataIndexes() {}, selectedId: { value: 13 },
    sansiActive: { value: true }, sansiCase: { value: { rootId: 60 } },
    sansiViewStates: { value: { 60: { focusIds: [12, 13] } } },
    svgMountRef: { value: { querySelector: () => ({}) } },
    updateDetails() { updates++; },
  });
  vm.runInContext(`(${callback})({detailUpdateEntityId: 12})`, context);
  assert.equal(updates, 1);
});
