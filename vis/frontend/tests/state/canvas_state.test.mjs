import test from "node:test";
import assert from "node:assert/strict";
import { ref, shallowReactive, toRaw, computed, effectScope, nextTick } from "vue";
import { createCanvasData, createCanvasStore, createCanvasSession, CANVAS_STATE_STORAGE_KEY, readCanvasState, sanitizeCanvasState, writeCanvasState, sanitizeEvolutionViewState , createHierarchyExpansionSession, createNavigationStore, readCanvasRoute, canvasRouteURL, initialCanvasRouteState, replaceCanvasRoute } from "../../src/state/canvas_state.js";
import { inheritNavigationDataIdentity } from "../../src/state/persistence.js";
import { applyRevisionPreview } from "../../src/domain/revision_patch.js";
import { createEvolutionNavigation, EVOLUTION_REFRESH_CACHE_KEY, readEvolutionRefreshCache, useEvolutionHost, writeEvolutionRefreshCache } from "../../src/views/evolution_host/use_evolution_host.js";
import { hostFixture } from "../fixtures/host_fixture.mjs";
import fs from "node:fs";
import vm from "node:vm";

// ── canvas_data ──
await (async () => {
  test('数据模型在post watcher之前读取新草稿，并复用证据补载快照',()=>{
    const data={entities:[1,2,3].map(id=>({id,title:`机构${id}`,type:'机构'})),
      timepoints:Object.fromEntries([1,2,3].map(id=>[id,[{id:id*10,time:'960年',year_start:960,year_end:960,time_type:'exact',event:'设置',lifecycle_effect:'activate'}]])),
      hierarchyEdges:[{id:1,parent:1,child:2,periods:[{start:960,end:960,time_type:'exact'}],states:[{id:1,subject_timepoint_id:10,object_timepoint_id:20}]}],staffEdges:[],evolutionEdges:[]};
    const props=shallowReactive({data});
    const model=createCanvasData({getData:()=>toRaw(props.data),yearMin:960,getObservedId:()=>1,
      selection:{active:ref(true),range:ref([960,960]),moment:ref(null),mode:ref('hierarchy')}});
    const original=model.currentSnapshot.value;
    props.data=applyRevisionPreview(data,{patch:{relationships:{upsert:[{id:1,subject_id:30,object_id:20,relation_type:'上下级机构'}],delete:[]}}});
    const draft=model.currentSnapshot.value;
    assert.equal(draft.hierarchyEdges[0].parent,3);assert.notEqual(draft,original);
    props.data=inheritNavigationDataIdentity(props.data,{...props.data,detailUpdateEntityId:2});
    model.rebuild(props.data);
    assert.equal(model.currentSnapshot.value,draft);
    props.data=data;assert.equal(model.currentSnapshot.value.hierarchyEdges[0].parent,1);
  });
})();

// ── canvas_session ──
await (async () => {
  function setup() {
    const refs={...createCanvasStore({}), viewMode:ref('hierarchy'), viewModeLocked:ref(false),
      selectedCategory:ref('中央机构'), evolutionEntryNotice:ref(''), institutionEvolutionOn:ref(false),evolutionCaseKey:ref('root'),evolutionEntity:ref({rootId:1,key:'root'}),
      evolutionViewStates:ref({}),evolutionFrameKey:ref('1')};
    refs.evolutionCase=computed(()=>refs.evolutionEntity.value);
    const expansion={expandedHierarchyPath:[1],collapsedHierarchyIds:new Set([2]),expandedInstitutionGroupIds:['group'],lastExpandedHierarchyId:1,lastExpandedInstitutionGroupId:'group'};
    const pan={x:12,y:24,focusId:null};const composition={scrollOffset:30};
    const exp=createHierarchyExpansionSession({expansion,pan,composition,
      expandedDetailId:refs.expandedDetailId,inlineDetailOfficialId:refs.inlineDetailOfficialId,
      selectedId:refs.selectedId,persistedHierarchyExpansion:refs.persistedHierarchyExpansion});
    const calls=[];const state={ready:true,replaceInitialState:true,replaceDetailState:false};
    const pick=keys=>Object.fromEntries(keys.split(' ').map(key=>[key,refs[key]]));
    const scope=effectScope();
    const session=scope.run(()=>createCanvasSession({
      selection:pick('viewMode viewModeLocked selectedRange pendingRange timelineSelectionActive selectedId intraYearAnchorId intraYearMoment observationCleared selectedCategory'),
      hierarchy:{...pick('rowCollapseEnabled showVirtualNodes persistedHierarchyExpansion expandedDetailId inlineDetailOfficialId hierarchyReturnNotice hierarchySelectedLink stripSelectedRelation jumpHighlightId jumpHighlightOfficialId'),hierarchyExpansion:expansion,applyHierarchyExpansion:exp.applyHierarchyExpansion},
      evolution:pick('evolutionEntryNotice changeTrackEntityId changeTrackGroup focusedTransition'),
      composition:pick('compositionFocusId'),
      institutionEvolution:{...pick('institutionEvolutionOn evolutionCaseKey evolutionCase evolutionEntity evolutionViewStates evolutionFrameKey'),state,
        cancelEvolutionSelectionTimer:()=>calls.push('cancel'),evolutionDescriptorFor:id=>id?{rootId:id,key:`${id}`}:null,
        syncEvolutionRoute:active=>calls.push(['route',active]),postEvolutionSelection:()=>calls.push('selection'),postEvolutionViewState:()=>calls.push('viewstate')},
      viewModes:['hierarchy','composition'],yearMin:960,yearMax:1279,getFixedViewMode:()=> 'composition',initialHierarchyJump:true,
      renderTemplate:()=>calls.push('render'),flushTimelineRefresh:()=>calls.push('refresh'),
      onStateChange:(snapshot,options)=>calls.push(['state',snapshot,options]),onDetailEntityChange:id=>calls.push(['detail',id]),
    }));
    return {refs,exp,expansion,session,pan,composition,calls,state,scope};
  }

  test('展开状态恢复复制数组、保留集合身份并恢复焦点，不保存平移',()=>{
    const h=setup();const saved=h.exp.captureHierarchyExpansion();const collapsed=h.expansion.collapsedHierarchyIds;
    h.exp.applyHierarchyExpansion(saved);saved.expandedHierarchyPath.push(99);
    assert.deepEqual(h.expansion.expandedHierarchyPath,[1]);assert.equal(h.expansion.collapsedHierarchyIds,collapsed);
    assert.deepEqual(h.pan,{x:0,y:0,focusId:1});assert.equal(h.composition.scrollOffset,0);h.scope.stop();
  });

  test('会话恢复约束时间范围、拒绝跨年月份并保留锁定视图',()=>{
    const h=setup();h.refs.viewModeLocked.value=true;
    h.session.restoreCanvasState({viewMode:'hierarchy',institutionEvolutionView:true,selectedRange:[1300,900],intraYearMoment:1082.4});
    assert.equal(h.refs.viewMode.value,'composition');assert.equal(h.refs.institutionEvolutionOn.value,false);
    assert.deepEqual(h.refs.selectedRange.value,[960,1279]);assert.equal(h.refs.intraYearMoment.value,null);
    assert.ok(h.calls.includes('render'));h.scope.stop();
  });

  test('初次历史同步替换记录；恢复同一沿革frame后重发选中与视口',async()=>{
    const h=setup();assert.equal(h.calls[0][2].replace,true);assert.equal(h.state.replaceInitialState,false);
    h.refs.institutionEvolutionOn.value=true;h.session.restoreCanvasState({viewMode:'hierarchy',institutionEvolutionView:true,institutionEvolutionEntityId:1,selectedId:7,selectedRange:[1082,1082],intraYearMoment:1082.4});
    assert.equal(h.state.restoredSelection,null);assert.ok(h.calls.includes('selection'));assert.ok(h.calls.includes('viewstate'));
    h.session.history.replaceOnSync=false;await nextTick();
    const last=h.calls.filter(c=>Array.isArray(c)&&c[0]==='state').at(-1);assert.equal(last[2].replace,false);
    assert.equal(last[1].intraYearMoment,1082.4);h.scope.stop();
  });
})();

// ── canvas_state ──
await (async () => {
  function memoryStorage(initialValue = null) {
    let value = initialValue;
    return {
      getItem(key) {
        assert.equal(key, CANVAS_STATE_STORAGE_KEY);
        return value;
      },
      setItem(key, nextValue) {
        assert.equal(key, CANVAS_STATE_STORAGE_KEY);
        value = nextValue;
      },
    };
  }

  test("保存并恢复当前视图、机构和时间状态", () => {
    const storage = memoryStorage();
    const state = {
      viewMode: "evolution",
      evolutionMode: "compare",
      evolutionEntityIds: [174, 201],
      selectedEvolutionItem: { kind: "timepoint", id: 91, item: { ignored: true } },
      evolutionLanePage: 2,
      selectedRange: [1080, 1090],
      timelineSelectionActive: true,
      selectedId: 174,
      compositionFocusId: 174,
      selectedCategory: "中央机构",
      spaceAwareExpansion: false,
      showVirtualNodes: false,
      hierarchyAnimationEnabled: true,
    };

    assert.equal(writeCanvasState(state, storage), true);
    assert.deepEqual(readCanvasState(storage), {
      viewMode: "hierarchy",
      selectedRange: [1080, 1090],
      timelineSelectionActive: true,
      selectedId: 174,
      compositionFocusId: 174,
      selectedCategory: "中央机构",
      spaceAwareExpansion: false,
      showVirtualNodes: false,
    });
    assert.equal(writeCanvasState({ viewMode: "composition", compositionFocusId: 174 }, storage), true);
    assert.deepEqual(readCanvasState(storage), {
      viewMode: "composition",
      compositionFocusId: 174,
    });
  });

  test("损坏、过期或不可访问的本地状态不会阻断页面加载", () => {
    assert.equal(readCanvasState(memoryStorage("not json")), null);
    assert.equal(readCanvasState(memoryStorage(JSON.stringify({ version: 0, state: {} }))), null);
    assert.equal(readCanvasState({ getItem() { throw new Error("blocked"); } }), null);
    assert.equal(writeCanvasState({ viewMode: "hierarchy" }, {
      setItem() { throw new Error("full"); },
    }), false);
  });

  test("恢复前会过滤未知与已退役字段并规范非法取值", () => {
    assert.deepEqual(sanitizeCanvasState({
      viewMode: "unknown",
      evolutionMode: "compare",
      evolutionEntityIds: [1, 1, Number.NaN, 2, 3, 4, 5],
      evolutionLanePage: -4.8,
      selectedRange: [1090, 1080],
      timelineSelectionActive: "true",
      selectedId: "174",
      compositionFocusId: 174,
      selectedCategory: "  地方机构  ",
      showVirtualNodes: "false",
      extra: "ignored",
    }), {
      selectedRange: [1080, 1090],
      compositionFocusId: 174,
      selectedCategory: "地方机构",
    });
  });

  test("已移除的时间线树与对照视图不会从旧状态恢复", () => {
    assert.deepEqual(sanitizeCanvasState({
      viewMode: "comparison",
      comparisonReturnView: "timetree",
      comparisonHierarchyState: { viewMode: "hierarchy", selectedId: 174 },
    }), null);
    assert.deepEqual(sanitizeCanvasState({
      viewMode: "timetree",
      selectedId: 174,
    }), {
      selectedId: 174,
    });
  });

  test("层级树展开状态可持久化，并清洗非法节点 id", () => {
    const state = sanitizeCanvasState({
      viewMode: "hierarchy",
      hierarchyExpansion: {
        expandedHierarchyPath: [406, "category:中央机构", 406, "", null, { x: 1 }],
        collapsedHierarchyIds: "bad",
        expandedInstitutionGroupIds: ["中央机构:财赋农政与马政"],
        expandedSubordinateGroupIds: ["三司:库藏与粮料"],
        lastExpandedHierarchyId: 406,
        lastExpandedInstitutionGroupId: "中央机构:财赋农政与马政",
        lastExpandedSubordinateGroupId: "三司:库藏与粮料",
        expandedDetailId: 3260,
        inlineDetailOfficialId: Number.NaN,
      },
    });
    assert.deepEqual(state.hierarchyExpansion, {
      expandedHierarchyPath: [406, "category:中央机构"],
      collapsedHierarchyIds: [],
      expandedInstitutionGroupIds: ["中央机构:财赋农政与马政"],
      expandedSubordinateGroupIds: ["三司:库藏与粮料"],
      lastExpandedHierarchyId: 406,
      lastExpandedInstitutionGroupId: "中央机构:财赋农政与马政",
      lastExpandedSubordinateGroupId: "三司:库藏与粮料",
      expandedDetailId: 3260,
      inlineDetailOfficialId: null,
    });
  });

  test("缺少层级展开状态时不生成该字段，兼容旧存档", () => {
    assert.equal(sanitizeCanvasState({ viewMode: "hierarchy" }).hierarchyExpansion, undefined);
    assert.equal(sanitizeCanvasState({ viewMode: "hierarchy", hierarchyExpansion: [] }).hierarchyExpansion, undefined);
  });

  test("旧 evolution 缓存回退到层级，同时保留选中实体与右栏面板字段", () => {
    const storage = memoryStorage();
    assert.equal(writeCanvasState({
      viewMode: "evolution",
      selectedId: 406,
      selectedEvolutionItem: { kind: "timepoint", id: 6527, timeline_event_id: 6527 },
      recordDetailsOpen: true,
      pendingOpen: false,
    }, storage), true);
    assert.deepEqual(readCanvasState(storage), {
      viewMode: "hierarchy",
      selectedId: 406,
      recordDetailsOpen: true,
      pendingOpen: false,
    });
  });

  test("非布尔的面板开关不会写进状态", () => {
    assert.deepEqual(sanitizeCanvasState({
      selectedId: 406,
      recordDetailsOpen: "yes",
    }), { selectedId: 406 });
  });

  test("观察对象与选中机构分开保存，非法值不写入", () => {
    assert.deepEqual(
      [sanitizeCanvasState({ selectedId: 174, observedId: 410 }).observedId, sanitizeCanvasState({ selectedId: 174, observedId: 410 }).selectedId],
      [410, 174],
    );
    assert.equal(sanitizeCanvasState({ observedId: null }).observedId, null);
    assert.equal("observedId" in sanitizeCanvasState({ selectedId: 174, observedId: "abc" }), false);
  });

  test("月内导航时刻随单年快照持久化并可显式清除", () => {
    const storage = memoryStorage();
    const state = { viewMode: "hierarchy", selectedRange: [983, 983], intraYearMoment: 983.25 };
    assert.equal(writeCanvasState(state, storage), true);
    assert.deepEqual(readCanvasState(storage), state);
    assert.equal(writeCanvasState({ ...state, intraYearMoment: null }, storage), true);
    assert.deepEqual(readCanvasState(storage), { ...state, intraYearMoment: null });
  });

  test("月内时刻拒绝跨年范围、年份不匹配和非法值", () => {
    for (const input of [
      { selectedRange: [983, 984], intraYearMoment: 983.25 },
      { selectedRange: [983, 983], intraYearMoment: 984.25 },
      { selectedRange: [983, 983], intraYearMoment: 982.999 },
      { selectedRange: [983, 983], intraYearMoment: "983.25" },
      { selectedRange: [983, 983], intraYearMoment: NaN },
      { selectedRange: [983, 983], intraYearMoment: Infinity },
      { selectedRange: [983, 983], intraYearMoment: -Infinity },
      { intraYearMoment: 983.25 },
    ]) {
      const state = sanitizeCanvasState({ viewMode: "hierarchy", ...input });
      assert.equal(Object.hasOwn(state, "intraYearMoment"), false);
    }
  });
})();

// ── canvas_store ──
await (async () => {
  test('restoring canvas intent preserves explicit false/zero and copies mutable input', () => {
   const saved = { selectedRange: [960, 970], selectedId: 0, rowCollapseEnabled: false,
    showVirtualNodes: false, timelineSelectionActive: false, observedId: 9,
    intraYearMoment: 960.5 };
   const state = createCanvasStore(saved);
   assert.equal(state.selectedId.value, 0);
   assert.equal(state.rowCollapseEnabled.value, false);
   assert.equal(state.showVirtualNodes.value, false);
   assert.equal(state.timelineSelectionActive.value, false);
   assert.equal(state.intraYearAnchorId.value, 9);
   assert.equal(state.intraYearMoment.value, 960.5);
   state.selectedRange.value[0] = 980;
   assert.deepEqual(saved.selectedRange, [960, 970]);
   assert.deepEqual(state.pendingRange.value, [960, 970]);
  });

  test('multiple canvases share no selection state', () => {
   const a = createCanvasStore(), b = createCanvasStore();
   a.selectedId.value = 7;
   a.stepReveal.value = { prefix: 'test' };
   assert.equal(b.selectedId.value, null);
   assert.equal(b.stepReveal.value, null);
  });
})();

// ── evolution_view_state ──
await (async () => {
  const empty = () => sanitizeEvolutionViewState(null);

  test('view state normalizes IDs and explicit collapse wins', () => {
    assert.deepEqual(sanitizeEvolutionViewState({ expanded: [96, 68, 68, '1', -2, NaN], collapsed: [96], showUndated: true, expandAll: 1 }),
      { expanded: [68], collapsed: [96], showUndated: true, expandAll: false });
    assert.deepEqual(empty(), { expanded: [], collapsed: [], showUndated: false, expandAll: false });
  });

  test('iframe navigation state is not written into persistent canvas storage', () => {
    assert.deepEqual(sanitizeCanvasState({ viewMode: 'hierarchy', evolutionViewState: { expanded: [68] } }), { viewMode: 'hierarchy' });
  });

  const source = fs.readFileSync(new URL('../../src/components/BureaucracyCanvas.vue', import.meta.url), 'utf8');

  function harness(initial = {}) {
    const fixture=hostFixture();
    fixture.host.state.viewStates=initial;
    const context={evolutionViewStates:fixture.host.refs.viewStates};
    Object.defineProperties(context,{
      replaceEvolutionInitialState:{get:()=>fixture.host.state.replaceInitialState,set:value=>{fixture.host.state.replaceInitialState=value;}},
      sent:{get:()=>fixture.messages.filter(item=>item.type==='evolution:restore-view-state').length},
      redraws:{get:()=>fixture.details.length},
    });
    return { context, send:(state,extra={})=>fixture.send({type:'evolution:view-state',rootId:60,state,...extra}) };
  }

  test('initial iframe state replaces baseline while user expansion creates a navigation change', () => {
    const { context, send } = harness();
    send({ expanded: [68] }, { initial: true });
    assert.equal(context.replaceEvolutionInitialState, true);
    context.replaceEvolutionInitialState = false;
    send({ expanded: [68, 96] });
    assert.equal(context.replaceEvolutionInitialState, false);
    assert.deepEqual(context.evolutionViewStates.value[60].expanded, [68, 96]);
  });

  test('late initial state cannot overwrite restored expansion or a different institution', () => {
    const restored = sanitizeEvolutionViewState({ expanded: [68], collapsed: [87] });
    const { context, send } = harness({ 60: restored });
    send(empty(), { initial: true });
    assert.equal(toRaw(context.evolutionViewStates.value[60]), restored);
    assert.equal(context.sent, 1);
    send({ expanded: [100] }, { rootId: 798 });
    assert.equal(toRaw(context.evolutionViewStates.value[60]), restored);
    assert.equal(context.evolutionViewStates.value[798], undefined);
  });

  test('focus snapshots retain membership, explicit empty focus and legacy absence', () => {
    const state = sanitizeEvolutionViewState({ focusIds: [96, 68, 96, '60', -1], focusedId: 68 });
    assert.deepEqual(state.focusIds, [96, 68]);
    assert.equal(state.focusedId, 68);
    const emptyFocus = sanitizeEvolutionViewState({ focusIds: [], focusedId: 60 });
    assert.deepEqual(emptyFocus.focusIds, []);
    assert.equal(emptyFocus.focusedId, null);
    assert.equal('focusIds' in empty(), false);
    assert.equal(sanitizeEvolutionViewState({ focusIds: [68], focusedId: null }).focusedId, null);
    assert.equal(sanitizeEvolutionViewState({ focusIds: [68, 96] }).focusedId, 96);
  });

  test('focus state remains session-only and initial iframe state cannot erase restored multi-focus', () => {
    const restored = sanitizeEvolutionViewState({ focusIds: [68, 96], focusedId: 96 });
    assert.equal(sanitizeCanvasState({ viewMode: 'hierarchy', evolutionViewState: restored }).evolutionViewState, undefined);
    const { context, send } = harness({ 60: restored });
    send({ focusIds: [], focusedId: null }, { initial: true });
    assert.equal(toRaw(context.evolutionViewStates.value[60]), restored);
    send({ focusIds: [], focusedId: null });
    assert.deepEqual(context.evolutionViewStates.value[60].focusIds, []);
    assert.equal(context.evolutionViewStates.value[60].focusedId, null);
  });

  test('sanitizeEvolutionViewState preserves drawer, channel, and standalone sub-focus fields across reloads', () => {
    const snap = sanitizeEvolutionViewState({
      showSubordinates: true,
      focusedSubEntityId: 1758,
      focusedSubShowSubs: true,
      focusMode: 'drawer',
      expandedDrawerIds: [184, 184, -3, 'bad'],
      drawerSubSeedId: 1758,
      expandedOverviewClusterKey: 'cluster:salt',
      detailChannel: 'staff',
      staffOpen: true,
    });
    assert.equal(snap.showSubordinates, true);
    assert.equal(snap.focusedSubEntityId, 1758);
    assert.equal(snap.focusedSubShowSubs, true);
    assert.equal(snap.focusMode, 'drawer');
    assert.deepEqual(snap.expandedDrawerIds, [184]);
    assert.equal(snap.drawerSubSeedId, 1758);
    assert.equal(snap.expandedOverviewClusterKey, 'cluster:salt');
    assert.equal(snap.detailChannel, 'staff');
    assert.equal(snap.staffOpen, true);
    assert.equal('focusedSubEntityId' in empty(), false);
    assert.equal('detailChannel' in sanitizeEvolutionViewState({ detailChannel: 'invalid' }), false);
  });

  test('sessionStorage refresh cache persists focused sub-institution and channel across reload without leaking to other routes', () => {
    const store = new Map();
    const sessionStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    };
    const makeBrowser = (search) => ({
      location: { origin: 'http://127.0.0.1:8158', href: `http://127.0.0.1:8158/${search}`, search },
      history: { state: null, replaceState() {} },
      sessionStorage,
      addEventListener() {},
      removeEventListener() {},
    });
    const browser1 = makeBrowser('?view=institution-evolution&entity=1');
    assert.equal(writeEvolutionRefreshCache({
      active: true,
      rootId: 1,
      selectedId: 50,
      viewState: {
        focusedSubEntityId: 50,
        expandedDrawerIds: [2],
        drawerSubSeedId: 50,
        focusMode: 'drawer',
        detailChannel: 'staff',
        focusIds: [50],
        focusedId: 50,
      },
      breadcrumbTrail: [{ entityId: 1, title: '三司' }],
    }, browser1), true);
    assert.ok(store.has(EVOLUTION_REFRESH_CACHE_KEY));
    const readBack = readEvolutionRefreshCache(browser1);
    assert.equal(readBack.rootId, 1);
    assert.equal(readBack.selectedId, 50);
    assert.equal(readBack.viewState.focusedSubEntityId, 50);
    assert.equal(readBack.viewState.detailChannel, 'staff');

    const entities = new Map([[1, { id: 1, title: '三司', type: '机构' }], [99, { id: 99, title: '户部', type: '机构' }]]);
    const mkHost = (search) => useEvolutionHost({
      initialState: {},
      versions: { data: () => 1, draft: () => 0, modelResult: ref(null) },
      selection: { viewMode: ref('hierarchy'), selectedId: ref(null), selectLinked(id) { this.selectedId.value = id; } },
      data: { getEntity: (id) => entities.get(id) || null, getSnapshot: () => ({ entityIds: new Set([1, 99]) }) },
      frame: { getStage: () => null, getBounds: () => null },
      timeline: { yearX: () => 0, refreshWarp() {} },
      details: { refresh() {}, onEvent() {}, onExternalRelation() {} },
      render() {},
      onModelContext() {},
      onRelationIds() {},
      browser: makeBrowser(search),
    });

    // 同机构刷新：完整恢复 focusedSubEntityId=50、抽屉与编制通道
    const reloaded = mkHost('?view=institution-evolution&entity=1');
    assert.equal(reloaded.state.on, true);
    assert.equal(reloaded.state.entity.rootId, 1);
    assert.equal(reloaded.state.viewStates[1].focusedSubEntityId, 50);
    assert.equal(reloaded.state.viewStates[1].detailChannel, 'staff');
    assert.deepEqual(reloaded.state.viewStates[1].expandedDrawerIds, [2]);
    assert.equal(reloaded.state.restoredSelection.selectedId, 50);
    reloaded.dispose();

    // 显式打开其他机构或层级视图：不串用旧缓存
    const otherOrg = mkHost('?view=institution-evolution&entity=99');
    assert.equal(otherOrg.state.entity.rootId, 99);
    assert.equal(otherOrg.state.viewStates[99], undefined);
    otherOrg.dispose();

    const hier = mkHost('?view=hierarchy');
    assert.equal(hier.state.on, false);
    hier.dispose();
  });

  function selectionHarness(state) {
    const fixture=hostFixture();
    fixture.host.state.ready=true;fixture.host.state.viewStates={60:state};
    return {context:{selectedId:fixture.selectedId,postEvolutionSelection:fixture.host.postSelection,
      focusEvolutionEntity:fixture.host.focusEntity},messages:fixture.messages};
  }

  test('late iframe load preserves restored focus, while ordinary external selection replaces it', () => {
    const { context, messages } = selectionHarness({ focusIds: [], focusedId: null });
    context.postEvolutionSelection(true);
    assert.equal(messages[0].type, 'evolution:restore-view-state');
    assert.deepEqual(messages[0].state.focusIds, []);
    assert.equal(messages[0].state.focusedId, null);
    assert.equal('id' in messages[0], false);
    context.selectedId.value = 68; context.postEvolutionSelection();
    assert.equal(messages[1].preserveFocus, false);
    context.postEvolutionSelection(true, true);
    assert.equal(messages[2].restoring, true);
    assert.equal(messages[2].preserveFocus, false);
  });

  test('sidebar member navigation updates details once without a replacing selection echo', () => {
    const { context, messages } = selectionHarness({ focusIds: [68, 96], focusedId: 96 });
    assert.equal(context.focusEvolutionEntity(68), true);
    assert.equal(context.selectedId.value, 68);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].preserveFocus, true);
    assert.equal(messages[0].id, 68);
    assert.equal(context.focusEvolutionEntity(-1), false);
  });

  test('late iframe load restores active focus from the snapshot, not stale detail selection', () => {
    const { context, messages } = selectionHarness({ focusIds: [68, 96], focusedId: 96 });
    context.selectedId.value = 60;
    context.postEvolutionSelection(true);
    assert.equal(messages.length, 1);
    assert.equal(messages[0].type, 'evolution:restore-view-state');
    assert.deepEqual(messages[0].state.focusIds, [68, 96]);
    assert.equal(messages[0].state.focusedId, 96);
  });

  test('removing a non-active focus member refreshes details without selecting another entity', () => {
    const { context, send } = harness({ 60: sanitizeEvolutionViewState({ focusIds: [68, 96], focusedId: 96 }) });
    send({ focusIds: [96], focusedId: 96 });
    assert.equal(context.redraws, 1);
    assert.deepEqual(context.evolutionViewStates.value[60].focusIds, [96]);
    send({ focusIds: [96], focusedId: 96 });
    assert.equal(context.redraws, 1);
  });

  test('entering evolution clears old focus but keeps expansion and the entry detail entity', () => {
    const fixture=hostFixture();
    fixture.host.state.viewStates[60]={expanded:[68],focusIds:[115],focusedId:115};
    const navigation=createEvolutionNavigation({host:fixture.host,
      data:{entities:()=>new Map([[60,{id:60,type:'机构'}]])},
      selection:{entity:fixture.selectedId,mode:fixture.viewMode,compositionFocus:{value:null},locked:{value:false},notice:{value:''}},
      actions:{setEntry(){},render(){}},
    });
    navigation.enterInstitutionEvolutionView(60);
    assert.deepEqual(fixture.host.state.viewStates[60].focusIds, []);
    assert.deepEqual(fixture.host.state.viewStates[60].expanded, [68]);
    assert.equal(fixture.selectedId.value, 60);
    fixture.host.dispose();
  });
})();

test('first emitted snapshot establishes baseline; changes are cloned and bounded', () => {
  const persisted = [];
  const store = createNavigationStore(null, { persist: value => persisted.push(value), limit: 2 });
  store.accept({ selectedId: 1 });
  assert.equal(store.canUndo.value, false);
  store.accept({ selectedId: 2 });
  store.accept({ selectedId: 3 });
  store.accept({ selectedId: 4 });
  assert.deepEqual(store.history.value, [{ selectedId: 2 }, { selectedId: 3 }]);
  store.accept({ selectedId: 4 });
  assert.equal(store.history.value.length, 2);
  assert.equal(persisted.length, 5);
});
test('undo restores once and view synchronization does not add a duplicate', () => {
  const store = createNavigationStore(null, { persist() {} });
  store.accept({ selectedId: 1 }); store.accept({ selectedId: 2 });
  assert.equal(store.undo(value => store.accept(value)), true);
  assert.equal(store.state.value.selectedId, 1);
  assert.equal(store.canUndo.value, false);
  store.accept({ selectedId: 3 });
  assert.deepEqual(store.history.value, [{ selectedId: 1 }]);
});
test('asynchronous restoration and replace do not create extra history entries', () => {
  const store = createNavigationStore(null, { persist() {} });
  store.accept({ selectedId: 1 }); store.accept({ selectedId: 2 });
  let restored;
  store.undo(value => { restored = value; });
  store.accept({ ...restored, normalized: true });
  store.accept({ selectedId: 3 }, { replace: true });
  assert.equal(store.history.value.length, 0);
  assert.equal(store.undo(() => {}), false);
});
test('route preserves unrelated query/hash and removes obsolete navigation aliases', () => {
  assert.deepEqual(readCanvasRoute('?view=institution-evolution&entity=847'), { view: 'institution-evolution', entityId: 847 });
  assert.deepEqual(readCanvasRoute('?view=sansi&entity=847'), { view: 'sansi', entityId: 847 });
  assert.equal(readCanvasRoute('?entity=nope').entityId, null);
  const url = canvasRouteURL('https://example.org/?debug=1&case=old&org=x#anchor', { view: 'hierarchy', entityId: null });
  assert.equal(url.href, 'https://example.org/?debug=1&view=hierarchy#anchor');
  const state = { selectedId: 1, selectedRange: [1080, 1080] };
  assert.deepEqual(initialCanvasRouteState(state, readCanvasRoute('?view=institution-evolution&entity=2')), {
    ...state, viewMode: 'hierarchy', selectedId: 2,
  });
  assert.deepEqual(initialCanvasRouteState(state, readCanvasRoute('?view=evolution&entity=2')), {
    ...state, viewMode: 'hierarchy', selectedId: 2,
  });
  assert.equal(replaceCanvasRoute({ view: 'hierarchy', entityId: 1 }, null), false);
});
