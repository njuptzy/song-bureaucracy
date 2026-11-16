import test from "node:test";
import assert from "node:assert/strict";
import { ref } from "vue";
import { createCanvasStore, createCanvasDataObserver } from "../../src/state/canvas_state.js";
import { createHierarchyNavigationFeature, createCanvasEntitySelection, createCanvasNavigation } from "../../src/app/canvas_features.js";
import { readFileSync } from "node:fs";
import vm, { runInNewContext } from "node:vm";
import { replaceCanvasRoute } from "../../src/state/canvas_state.js";
import { resolveInitialEvolutionState } from "../../src/app/use_application_data.js";

// ── hierarchy_navigation_feature ──
await (async () => {
  test('导航feature在构建时不读取尚未装配的观察/数据服务，临时状态先于控制器建立',()=>{
    const store=createCanvasStore({});
    const selection={...store,viewMode:ref('hierarchy'),selectedCategory:ref('中央机构'),institutionEvolutionActive:ref(false)};
    const expansion={expandedHierarchyPath:[],expandedInstitutionGroupIds:[],collapsedHierarchyIds:new Set()};
    let reads=0;
    const deferred=()=>{reads++;throw Error('构造期间不应读取runtime服务');};
    const feature=createHierarchyNavigationFeature({selection,
      observation:{entityId:deferred,timeline:deferred,summary:deferred,focusGroup:deferred,
        cleared:store.observationCleared,pinned:store.pinnedNodeChange,group:store.nodeChangeGroupFocus,anchor:store.intraYearAnchorId},
      data:{get:deferred,titleOf:String,changeLines:()=>[],model:{currentSnapshot:ref(null),
        yearSnapshot:deferred,singleSelectedYear:deferred,activeIntraYearMoment:deferred,
        currentIntraYearStages:deferred,intraYearStagesFor:deferred,currentCanvasYear:deferred}},
      hierarchy:{expansion,session:{applyHierarchyExpansion:deferred,captureHierarchyExpansion:deferred},
        pan:{x:0,y:0},queries:{hierarchyEdgesForView:deferred,childrenFor:deferred},focus:deferred,expandYear:deferred},
      composition:{expandedId:ref(null),officialId:ref(null),field:ref('duty'),scroll:{offset:0},displayStaffFor:deferred,barPitch:16},
      rendering:{getSvg:deferred,getHost:deferred,reducedMotion:deferred,refresh:deferred,
        updateDetails:deferred,playTransition:deferred,clearMoveFocus:deferred},yearMin:960,yearMax:1279});
    assert.equal(reads,0);
    assert.deepEqual(feature.stepController.state,{base:null,visibleIds:null,ghostPlan:null});
    assert.equal(typeof feature.timelineCommit.commitTimelineRange,'function');
    feature.stepPrewarmer.dispose();
  });
})();

// ── detail_hydration ──
await (async () => {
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
})();

// ── officer_timeline_entry ──
await (async () => {
  const canvas = readFileSync(new URL('../../src/components/BureaucracyCanvas.vue', import.meta.url), 'utf8');

  function enter(type, locked = false) {
    const state = {
      viewModeLocked: { value: locked }, viewMode: { value: 'composition' },
      evolutionEntryEntity: () => ({ id: 42, type }), evolutionEntryNotice: { value: '' },
      selectedId: { value: 1 }, institutionEvolutionOn: { value: true }, evolutionWarp: {}, evolutionHost: { state: { warp: {} } },
      enterInstitutionEvolutionView: (id, source) => { state.institutionEntry = [id, source]; },
    };
    createCanvasNavigation({selection:state,evolution:state,hierarchy:{},composition:{},
      institutionEvolution:{institutionEvolutionOn:state.institutionEvolutionOn,state:state.evolutionHost.state},
      evolutionEntryEntity:state.evolutionEntryEntity,
      enterInstitutionEvolutionView:state.enterInstitutionEvolutionView}).enterEvolutionView();
    return state;
  }

  test('官职入口不再切入已取消的四层演变页，保留焦点、关闭机构沿革并给出提示', () => {
    const state = enter('官职');
    assert.equal(state.viewMode.value, 'composition');
    assert.equal(state.selectedId.value, 42);
    assert.equal(state.institutionEvolutionOn.value, false);
    assert.match(state.evolutionEntryNotice.value, /官职独立演变页已移除/);
    assert.equal(state.institutionEntry, undefined);
  });

  test('机构仍走沿革 iframe；锁定模式禁止官职切换', () => {
    assert.deepEqual(enter('机构').institutionEntry, [42, 'composition']);
    const locked = enter('官职', true);
    assert.equal(locked.viewMode.value, 'composition');
    assert.equal(locked.selectedId.value, 1);
    assert.equal(locked.evolutionEntryNotice.value, '');
  });

  test('timeline 换对象、返回层级及撤回同步地址，不保留旧机构参数', () => {
    const window = { location: { href: 'http://localhost/?view=institution-evolution&entity=1&case=old&org=1' },
      history: { state: null, replaceState(_state, _title, url) { window.location.href = String(url); } } };
    const handler = state => replaceCanvasRoute({
      view: state.institutionEvolutionView ? 'institution-evolution' : state.viewMode,
      entityId: state.institutionEvolutionView ? state.institutionEvolutionEntityId : state.selectedId,
    }, window);
    handler({ viewMode: 'evolution', selectedId: 42, institutionEvolutionView: false }, { viewMode: 'hierarchy' });
    assert.equal(window.location.href, 'http://localhost/?view=evolution&entity=42');
    handler({ viewMode: 'evolution', selectedId: 43 }, { viewMode: 'evolution' });
    assert.equal(new URL(window.location.href).searchParams.get('entity'), '43');
    handler({ viewMode: 'hierarchy', selectedId: 2 }, { viewMode: 'evolution' });
    assert.equal(new URL(window.location.href).searchParams.get('view'), 'hierarchy');
    handler({ viewMode: 'hierarchy', institutionEvolutionView: true, institutionEvolutionEntityId: 1 }, { viewMode: 'evolution' });
    assert.equal(window.location.href, 'http://localhost/?view=institution-evolution&entity=1');
  });

  test('旧官职深链回退到层级并保留选中实体，机构沿革不受影响', () => {
    for (const type of ['官职', '机构']) {
      const original = { viewMode: 'hierarchy', selectedId: 42, institutionEvolutionView: true };
      const state = resolveInitialEvolutionState(original, {view: 'evolution', entityId: 42}, [{id:42,type}]);
      assert.equal(state.viewMode, 'hierarchy');
      if (type === '官职') {
        assert.equal(state.institutionEvolutionView, false);
        assert.equal(state.selectedId, 42);
      } else assert.equal(state, original);
    }
  });
})();

// ── selected_year_header ──
await (async () => {
  const source = readFileSync(new URL('../../src/components/BureaucracyCanvas.vue', import.meta.url), 'utf8');

  const populate = source.match(/function populateCenter\(svg\) \{[^]*?\n\}/)[0];

  for (const mode of ['hierarchy', 'composition']) {
    test(`${mode}没有机构内容时仍刷新所选年份标题`, () => {
      const svg = {};
      const calls = [];
      const context = vm.createContext({
        viewMode: { value: mode },
        renderDynamicHierarchy() { calls.push('hierarchy'); },
        renderDynamicComposition() { calls.push('composition'); },
        renderSelectedYearHeader(target) { assert.equal(target, svg); calls.push('year'); },
      });
      vm.runInContext(populate, context);
      context.populateCenter(svg);
      assert.deepEqual(calls, [mode, 'year']);
    });
  }
})();
