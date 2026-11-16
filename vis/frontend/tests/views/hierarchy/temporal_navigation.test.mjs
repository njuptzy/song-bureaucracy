import test from 'node:test';
import assert from 'node:assert/strict';
import { createTemporalNavigation } from '../../../src/views/hierarchy/temporal_navigation.js';
import { createTemporalFocus } from '../../../src/domain/temporal_focus.js';
function setup({year=1000,timeline=new Map(),stages=[]}={}) {
  const selection={mode:{value:'hierarchy'},moment:{value:null},range:{value:[year,year]},active:{value:true},navigation:{value:null}};
  const calls=[]; const compare={year:1001,currentText:'1000年',close:()=>calls.push('close')};
  const focus=createTemporalFocus({});
  const nav=createTemporalNavigation({selection,compare,getYear:()=>selection.range.value[0],getCanvasYear:()=>year,
    getStages:()=>stages,stagesFor:()=>[],getMoment:()=>selection.moment.value,stageContaining:focus.stageContaining,
    getChangeTimeline:()=>timeline,getRevealBase:()=>({saved:true}),yearMin:960,yearMax:1279,
    actions:{restoreExpansion:()=>calls.push('restore'),settleReveal:()=>calls.push('settle'),
      prepareReveal:prefix=>{calls.push(['prepare',prefix]);return()=>calls.push('reveal');},
      commitRange:(range,{beforeRender}={})=>{selection.range.value=range;calls.push(['range',range]);beforeRender?.();},
      expandYear:y=>calls.push(['expand',y]),prefetch:y=>calls.push(['prefetch',y]),refresh:()=>calls.push('render')}});
  return {nav,selection,calls,compare};
}
test('年度索引就绪时整年步进恢复展开基线并在渲染前展开目标年',()=>{
  const h=setup();assert.equal(h.nav.stepHierarchyYear(1),true);
  assert.deepEqual(h.calls,['restore','settle',['range',[1001,1001]],['expand',1001],['prefetch',1001]]);
});
test('未算好年度变化时后退保留前一画面比较，不跳过年份边界',()=>{
  const h=setup({timeline:null});assert.equal(h.nav.stepHierarchyYear(-1),true);
  assert.deepEqual(h.selection.range.value,[999,999]);
  assert.ok(h.calls.includes('reveal'));
  const bound=setup({year:960});assert.equal(bound.nav.stepHierarchyYear(-1),false);
  assert.deepEqual(bound.calls,[]);
});
test('年内分段步进停在下一分段，最后一段使用年末状态',()=>{
  const h=setup({timeline:null,stages:[{moment:1000.1},{moment:1000.5}]});
  h.selection.moment.value=1000.1;
  assert.equal(h.nav.stepHierarchyStage(1),true);
  assert.equal(h.selection.moment.value,null);
  assert.deepEqual(h.calls,[['prepare',undefined],'reveal','render']);
});
test('任意截面比较先捕获旧画面再跨年，所选月末保留',()=>{
  const h=setup();h.nav.compareToMoment({key:'month',moment:1001.5,label:'六月末'});
  assert.equal(h.selection.moment.value,1001.5);
  assert.equal(h.calls[0][0],'prepare');
  assert.equal(h.calls[1],'close');
  assert.deepEqual(h.selection.range.value,[1001,1001]);
  assert.ok(h.calls.includes('reveal'));
});
