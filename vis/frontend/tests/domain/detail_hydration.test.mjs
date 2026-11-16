import { createCanvasEntitySelection } from '../../src/app/canvas_entity_selection.js';
import { createCanvasDataObserver } from '../../src/state/canvas_data_observer.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../../src/components/BureaucracyCanvas.vue', import.meta.url), 'utf8');
function hydrate(context, data) {
  return createCanvasDataObserver({
    model:{rebuild:context.rebuildDataIndexes}, getMount:()=>context.svgMountRef.value,
    getDetailContext:()=>({selectedId:context.selectedId.value,
      focusIds:context.institutionEvolutionActive?.value ? context.evolutionViewStates.value[context.evolutionCase.value.rootId]?.focusIds || [] : [],
      relationSelected:context.hierarchySelectedLink?.value || context.stripSelectedRelation?.value,
      eventEntityIds:[]}),updateDetails:context.updateDetails,
  }).onData(data);
}

test('当前词条详情补全只更新正文，不重建时间线', () => {
  const calls = [];
  const svg = {};
  const context = vm.createContext({
    rebuildDataIndexes() {}, selectedId: { value: 12 },
    svgMountRef: { value: { querySelector: () => svg } },
    updateDetails: (node, options) => calls.push({ node, options }),
  });
  hydrate(context, {detailUpdateEntityId:12});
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
    institutionEvolutionActive: { value: false },
    hierarchySelectedLink: { value: null }, stripSelectedRelation: { value: null }, evolutionEventFocus: null,
  });
  hydrate(context, {detailUpdateEntityId:12});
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
  const context = createCanvasEntitySelection({
    data:{index:()=>({entityMap:new Map([[1,org],[2,otherOrg],[3,official]])}),snapshot:()=>({staffEdges:edges})},
    selection:{mode:{value:'hierarchy'},id:{value:3}},
    composition:{focus:{value:null},official:{value:3},expanded:{value:1}},
    evolution:{active:()=>false},hierarchy:{},actions:{},
  });
  assert.equal(context.graphFocusEntity(), org);
  edges = [];
  assert.equal(context.graphFocusEntity(), org);
});

test('多选中非活动机构的原文补载完成也刷新详情', () => {
  let updates = 0;
  const context = vm.createContext({
    rebuildDataIndexes() {}, selectedId: { value: 13 },
    institutionEvolutionActive: { value: true }, evolutionCase: { value: { rootId: 60 } },
    evolutionViewStates: { value: { 60: { focusIds: [12, 13] } } },
    svgMountRef: { value: { querySelector: () => ({}) } },
    updateDetails() { updates++; },
  });
  hydrate(context, {detailUpdateEntityId:12});
  assert.equal(updates, 1);
});
