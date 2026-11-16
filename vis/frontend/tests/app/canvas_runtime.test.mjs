import test from "node:test";
import assert from "node:assert/strict";
import { createRenderCoordinator, createCanvasControls } from "../../src/app/canvas_runtime.js";
import { createCanvasObservationFeature } from "../../src/app/canvas_features.js";
import { createDetailCoordinator } from "../../src/panels/detail_panel.js";
import { createTimelineCommit } from "../../src/views/hierarchy/temporal_motion.js";
import { createHierarchyModel } from "../../src/views/hierarchy/use_hierarchy_view.js";
import { createNodeChangesClient } from "../../src/workers/worker_clients.js";
import vm from "node:vm";
import { buildInstitutionGroupNodes, entityInstitutionGroup, groupInstitutionRootIds, institutionGroupId } from "../../src/domain/hierarchy_model.js";
import { collapseRuns, joinYearUnder, orderRow, rowYearChanges, runTitle } from "../../src/layout/hierarchy_motion.js";

// ── render_coordinator ──
await (async () => {
  function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  }

  test('only the newest preparation commits, regardless of resolution order', async () => {
    for (const olderFirst of [true, false]) {
      const coordinator = createRenderCoordinator(), older = deferred(), newer = deferred();
      const calls = [];
      const run = (label, preparation) => coordinator.run({
        prepare: () => preparation.promise,
        commit: value => calls.push(['commit', label, value]),
        onSettled: () => calls.push(['settled', label]),
      });
      const first = run('old', older), second = run('new', newer);
      assert.equal(coordinator.isPending(), true);
      if (olderFirst) {
        older.resolve(1);
        assert.deepEqual(await first, { status: 'superseded' });
        assert.equal(coordinator.isPending(), true);
      }
      newer.resolve(2);
      assert.deepEqual(await second, { status: 'committed' });
      assert.equal(coordinator.isPending(), false);
      if (!olderFirst) {
        older.resolve(1);
        assert.deepEqual(await first, { status: 'superseded' });
      }
      assert.deepEqual(calls, [['commit', 'new', 2], ['settled', 'new']]);
    }
  });

  test('an obsolete failure is consumed without changing the current error/loading state', async () => {
    const coordinator = createRenderCoordinator(), older = deferred(), newer = deferred();
    const calls = [];
    const first = coordinator.run({ prepare: () => older.promise,
      commit: () => calls.push('old commit'), onError: () => calls.push('old error'),
      onSettled: () => calls.push('old settled') });
    const second = coordinator.run({ prepare: () => newer.promise,
      commit: () => calls.push('new commit'), onSettled: () => calls.push('new settled') });
    older.reject(new Error('obsolete download'));
    assert.deepEqual(await first, { status: 'superseded' });
    assert.equal(coordinator.isPending(), true);
    newer.resolve();
    await second;
    assert.deepEqual(calls, ['new commit', 'new settled']);
  });

  test('invalidation discards prepared values without disposing the coordinator', async () => {
    const coordinator = createRenderCoordinator(), preparation = deferred();
    const calls = [];
    const first = coordinator.run({ prepare: () => preparation.promise,
      commit: () => calls.push('obsolete'), onSettled: () => calls.push('obsolete settled') });
    coordinator.invalidate();
    assert.equal(coordinator.isPending(), false);
    preparation.resolve();
    assert.deepEqual(await first, { status: 'superseded' });
    assert.deepEqual(await coordinator.run({ prepare: () => 42, commit: value => calls.push(value) }),
      { status: 'committed' });
    assert.deepEqual(calls, [42]);
  });

  test('disposal consumes outstanding successes/failures and rejects future work without callbacks', async () => {
    for (const reject of [false, true]) {
      const coordinator = createRenderCoordinator(), preparation = deferred();
      const unexpected = () => assert.fail('disposed render called application code');
      const running = coordinator.run({ prepare: () => preparation.promise,
        commit: unexpected, onError: unexpected, onSettled: unexpected });
      coordinator.dispose();
      assert.equal(coordinator.isPending(), false);
      if (reject) preparation.reject(new Error('finished after unmount'));
      else preparation.resolve();
      assert.deepEqual(await running, { status: 'disposed' });
      assert.deepEqual(await coordinator.run({ prepare: unexpected, commit: unexpected }), { status: 'disposed' });
    }
  });

  test('current preparation and commit failures report once and allow a later retry', async () => {
    for (const phase of ['prepare', 'commit']) {
      const coordinator = createRenderCoordinator(), calls = [], error = new Error(phase);
      const result = await coordinator.run({
        prepare: () => { if (phase === 'prepare') throw error; return 42; },
        commit: () => { assert.equal(coordinator.isPending(), false); throw error; },
        onError: reason => { assert.equal(reason, error); calls.push('error'); },
        onSettled: () => calls.push('settled'),
      });
      assert.deepEqual(result, { status: 'failed' });
      assert.equal(coordinator.isPending(), false);
      assert.deepEqual(calls, ['error', 'settled']);
      const retried = await coordinator.run({ prepare: () => 7, commit: value => calls.push(value) });
      assert.deepEqual(retried, { status: 'committed' });
      assert.deepEqual(calls, ['error', 'settled', 7]);
    }
  });

  test('a commit that starts a newer render cannot settle or clear that render', async () => {
    const coordinator = createRenderCoordinator(), preparation = deferred(), calls = [];
    let nested;
    const first = await coordinator.run({ prepare: () => 'first', commit: value => {
      assert.equal(coordinator.isPending(), false);
      calls.push(value);
      nested = coordinator.run({ prepare: () => preparation.promise,
        commit: () => calls.push('second'), onSettled: () => calls.push('second settled') });
    }, onSettled: () => calls.push('first settled') });
    assert.deepEqual(first, { status: 'committed' });
    assert.equal(coordinator.isPending(), true);
    preparation.resolve();
    assert.deepEqual(await nested, { status: 'committed' });
    assert.deepEqual(calls, ['first', 'second', 'second settled']);
  });

  test('retry from an error callback owns its own pending and settled state', async () => {
    const coordinator = createRenderCoordinator(), preparation = deferred(), calls = [];
    let nested;
    assert.deepEqual(await coordinator.run({ prepare: () => { throw new Error('retry'); },
      commit: () => assert.fail('failed preparation committed'),
      onError: () => {
        nested = coordinator.run({ prepare: () => preparation.promise,
          commit: () => calls.push('retry'), onSettled: () => calls.push('retry settled') });
      }, onSettled: () => calls.push('failed settled') }), { status: 'failed' });
    assert.equal(coordinator.isPending(), true);
    preparation.resolve();
    await nested;
    assert.deepEqual(calls, ['retry', 'retry settled']);
  });

  test('a commit that invalidates or disposes cannot publish obsolete settlement', async () => {
    for (const action of ['invalidate', 'dispose']) {
      const coordinator = createRenderCoordinator();
      const result = await coordinator.run({ prepare: () => 1,
        commit: () => coordinator[action](), onSettled: () => assert.fail('obsolete settlement') });
      assert.deepEqual(result, { status: 'committed' });
      assert.equal(coordinator.isPending(), false);
    }
  });

  test('notification errors are contained and never leave the coordinator pending', async () => {
    const coordinator = createRenderCoordinator();
    const result = await coordinator.run({ prepare: () => { throw new Error('prepare'); },
      commit: () => {}, onError: () => { throw new Error('error reporter'); },
      onSettled: () => { throw new Error('settled reporter'); } });
    assert.deepEqual(result, { status: 'failed' });
    assert.equal(coordinator.isPending(), false);
  });
})();

// ── hierarchy_virtual_visibility ──
await (async () => {
  const asPlain = value => JSON.parse(JSON.stringify(value));

  const year = 1025;

  const category = '中央机构';

  const groupNames = ['行政', '军事'];

  const groupIds = groupNames.map(name => institutionGroupId(category, name));

  function setup({ virtual = true, timeline = new Map() } = {}) {
    const entities = Array.from({ length: 6 }, (_, index) => ({
      id: index + 1, title: `机构${index + 1}`, type: '机构', category,
      institution_group: groupNames[index < 3 ? 0 : 1],
    }));
    const entityMap = new Map(entities.map(entity => [entity.id, entity]));
    const edges = [];
    const snapshot = {
      entityIds: new Set(entityMap.keys()), renamedFrom: new Map(),
      possibleEntityIds: new Set(), presumedEntityIds: new Set(), weakPresumedEntityIds: new Set(),
    };
    const ctx = vm.createContext({
      props: { data: { entities } }, entityMap, CATEGORY_NAMES: [category],
      institutionGroupNames: { [category]: groupNames }, collectiveEntityIds: new Set(), seatEntityIds: new Set(),
      selectedCategory: { value: category }, currentSnapshot: { value: snapshot },
      singleSelectedYear: () => year, entityActive: id => snapshot.entityIds.has(id),
      hierarchyEdgesForView: () => edges, childrenFor: id => edges.filter(edge => edge.parent === id),
      hierarchySubtreeIds: id => [id], compareInstitutionIds: (a, b) => a - b,
      rowCollapseEnabled: { value: true }, showVirtualNodes: { value: virtual }, viewMode: { value: 'hierarchy' },
      stepReveal: { value: null }, stepVisibleEntityIds: null,
      currentGhostPlan: { rootGhosts: new Map(), childGhosts: new Map() },
      selectedId: { value: null }, observedEntityId: () => null,
      expandedHierarchyPath: [], expandedInstitutionGroupIds: [], collapsedHierarchyIds: new Set(),
      lastExpandedHierarchyId: null, lastExpandedInstitutionGroupId: null,
      hierarchyPanX: 0, hierarchyPanY: 0, hierarchyPanFocusId: null,
      openRowRuns: new Set(), openRowRunsYear: year, rowCollapseCache: null, rowCollapse: null,
      nodeChangeTimeline: timeline, nodeChangeWorker: null, groupChangeTimelineCache: new Map(),
      institutionEvolutionActive: { value: false }, svgMountRef: { value: { querySelector: () => ({}) } },
      buildInstitutionGroupNodes, entityInstitutionGroup, groupInstitutionRootIds, institutionGroupId,
      collapseRuns, joinYearUnder, orderRow, rowYearChanges, runTitle,
      sync: () => {}, refreshTemplate: () => {},
    });
    const model = createHierarchyModel({
      getData: () => ctx.props.data,
      getIndex: () => ({entityMap, institutionGroupNames: ctx.institutionGroupNames,
        collectiveEntityIds: ctx.collectiveEntityIds, seatEntityIds: ctx.seatEntityIds}),
      getSnapshot: () => ctx.currentSnapshot.value, getEdges: () => edges,
      getSelection: () => ({category: ctx.selectedCategory.value, year, viewMode: ctx.viewMode.value,
        selectedId: ctx.selectedId.value, observedId: ctx.observedEntityId(), rowCollapseEnabled: ctx.rowCollapseEnabled.value,
        showVirtualNodes: ctx.showVirtualNodes.value, stepReveal: ctx.stepReveal.value, visibleEntityIds: ctx.stepVisibleEntityIds}),
      getChangeTimeline: () => ctx.nodeChangeTimeline, getGhostPlan: () => ctx.currentGhostPlan,
      ghostTreeNode: (id, tag) => ({id, tag, isGhost: true}),
      onYearExpanded: () => {ctx.hierarchyPanX = 0; ctx.hierarchyPanY = 0;},
    });
    Object.assign(ctx, model.queries, model.rows, {
      hierarchyTreeData: model.hierarchyTreeData, categoryForestData: model.categoryForestData,
      expandAllChangedBranches: model.expandAllChangedBranches,
      hierarchyExpansion: model.expansion, hierarchyRows: model.rows,
    });
    for (const key of Object.keys(model.expansion)) {
      Object.defineProperty(ctx, key, {get: () => model.expansion[key], set: value => {model.expansion[key] = value;}});
    }
    for (const [key, target] of Object.entries({rowCollapse: 'current', rowCollapseCache: 'cache', openRowRuns: 'openRuns', openRowRunsYear: 'openYear'})) {
      Object.defineProperty(ctx, key, {get: () => model.rows.state[target], set: value => {model.rows.state[target] = value;}});
    }
    ctx.testEdges = edges;
    const controls = createCanvasControls({
      selection: { id: ctx.selectedId }, settings: { virtual: ctx.showVirtualNodes },
      pan: { get focusId() { return ctx.hierarchyPanFocusId; }, set focusId(value) { ctx.hierarchyPanFocusId = value; } },
      actions: { refresh: () => ctx.refreshTemplate() },
    });
    ctx.toggleVirtualNodeVisibility = controls.toggleVirtualNodeVisibility;
    const observation = createCanvasObservationFeature({
      data: { get: () => ctx.props.data, index: () => ({entityMap}), snapshot: () => ctx.currentSnapshot.value,
        year: () => year },
      observation: {cleared: {value:false}, anchor:{value:null}, group:{value:null}, pinned:{value:null}},
      selection: {id:ctx.selectedId,mode:ctx.viewMode,institutionEvolutionActive:ctx.institutionEvolutionActive},
      hierarchy: {expansion:model.expansion,categoryOf:()=>category,expandYear:model.expandAllChangedBranches},
      steps: () => ({reveal:ctx.stepReveal}),
      actions: {getSvg:()=>ctx.svgMountRef.value.querySelector('svg.live-design-svg'),refresh:()=>ctx.refreshTemplate()},
      yearMin:960,yearMax:1279,
    });
    ctx.groupChangeTimelineCache = observation.observed.cache;
    ctx.onNodeChangeTimelineReady = observation.timelineReady;
    return ctx;
  }

  function draw(ctx) {
    ctx.rowCollapse = ctx.buildRowCollapse();
    return ctx.categoryForestData(category);
  }

  function realNodes(forest) {
    const nodes = [];
    function visit(node) {
      if (node.isRunClose) return;
      if (!node.isVirtual) nodes.push(node);
      for (const child of node.children || []) visit(child);
    }
    visit(forest);
    return nodes;
  }

  function institutionIds(forest) {
    return realNodes(forest).flatMap(node => node.isRun
      ? Array.from(node.memberEntityIds || [])
      : typeof node.id === 'number' ? [node.id] : []).sort((a, b) => a - b);
  }

  function runs(forest) {
    return asPlain(realNodes(forest).filter(node => node.isRun).map(node => ({
      key: node.runKey, ids: node.memberEntityIds, names: node.memberTitles,
    })));
  }

  function toggle(ctx) {
    ctx.toggleVirtualNodeVisibility({ preventDefault() {}, stopPropagation() {} });
  }

  test('点选年份后，两种虚拟节点模式的合并成员、数量与折叠键一致', () => {
    const on = setup({ virtual: true });
    const off = setup({ virtual: false });
    on.expandAllChangedBranches(year);
    off.expandAllChangedBranches(year);
    const grouped = draw(on);
    const ungrouped = draw(off);
    assert.deepEqual(runs(grouped).map(run => run.names.length), [3, 3]);
    assert.deepEqual(runs(ungrouped), runs(grouped));
    assert.deepEqual(institutionIds(grouped), [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(institutionIds(ungrouped), [1, 2, 3, 4, 5, 6]);
  });

  test('合并格保留真实机构ID，不把显示容器或标题当成机构', () => {
    const ctx = setup();
    ctx.expandAllChangedBranches(year);
    const result = runs(draw(ctx));
    assert.deepEqual(result.map(run => run.ids), [[1, 2, 3], [4, 5, 6]]);
    assert.ok(result.every(run => run.ids.every(id => typeof id === 'number')));
  });

  test('隐藏再显示虚拟节点不清除制度组、真实机构和类别的展开状态', () => {
    const ctx = setup();
    ctx.expandedInstitutionGroupIds = [...groupIds];
    ctx.lastExpandedInstitutionGroupId = groupIds[0];
    ctx.expandedHierarchyPath = [1];
    ctx.collapsedHierarchyIds.add('category:路级机构');
    const before = {
      groups: [...ctx.expandedInstitutionGroupIds], last: ctx.lastExpandedInstitutionGroupId,
      path: [...ctx.expandedHierarchyPath], collapsed: [...ctx.collapsedHierarchyIds],
    };
    for (const enabled of [false, true]) {
      toggle(ctx);
      assert.equal(ctx.showVirtualNodes.value, enabled);
      assert.deepEqual({
        groups: [...ctx.expandedInstitutionGroupIds], last: ctx.lastExpandedInstitutionGroupId,
        path: [...ctx.expandedHierarchyPath], collapsed: [...ctx.collapsedHierarchyIds],
      }, before);
    }
  });

  test('已点开的合并格跨虚拟节点开关保持打开，真实机构不会增减', () => {
    const ctx = setup();
    ctx.expandAllChangedBranches(year);
    const key = runs(draw(ctx))[0].key;
    ctx.openRowRuns.add(key);
    const before = draw(ctx);
    assert.deepEqual(realNodes(before).filter(node => !node.isRun).map(node => node.id), [1, 2, 3]);
    toggle(ctx);
    const after = draw(ctx);
    assert.deepEqual(realNodes(after).filter(node => !node.isRun).map(node => node.id), [1, 2, 3]);
    assert.deepEqual(institutionIds(after), [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(runs(after), runs(before));
    toggle(ctx);
    assert.deepEqual(institutionIds(draw(ctx)), [1, 2, 3, 4, 5, 6]);
  });

  test('手动收起制度组仍保留真实机构合并格，隐藏标题后有可展开入口', () => {
    const ctx = setup();
    ctx.expandAllChangedBranches(year);
    ctx.expandedInstitutionGroupIds = [];
    const grouped = draw(ctx);
    assert.deepEqual(institutionIds(grouped), [1, 2, 3, 4, 5, 6]);
    assert.equal(runs(grouped).length, 2);
    toggle(ctx);
    const ungrouped = draw(ctx);
    assert.deepEqual(institutionIds(ungrouped), [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(runs(ungrouped), runs(grouped));
    ctx.openRowRuns.add(runs(ungrouped)[0].key);
    assert.deepEqual(realNodes(draw(ctx)).filter(node => !node.isRun).map(node => node.id), [1, 2, 3]);
  });

  test('年度变化表未就绪时点选年份，两种模式仍显示真实机构', () => {
    for (const virtual of [true, false]) {
      const ctx = setup({ virtual, timeline: null });
      ctx.expandAllChangedBranches(year);
      assert.deepEqual([...ctx.expandedInstitutionGroupIds], groupIds);
      assert.deepEqual(institutionIds(draw(ctx)), [1, 2, 3, 4, 5, 6]);
    }
  });

  test('截面有根机构但未选择实体，详情提示选择，不误报没有机构', () => {
    const ctx = setup();
    const shown = [];
    const coordinator = createDetailCoordinator({
      selection: {changeGroup:()=>null,mode:()=> 'hierarchy',institutionEvolutionActive:()=>false,
        stripRelation:()=>null,hierarchyLink:()=>null,returnNotice:()=>null,entity:()=>null,
        category:()=>category,rootEntities:ctx.hierarchyRootEntities,rangeLabel:()=>`${year}年`},
      content: {resetScroll(){},write:payload=>shown.push(...payload.sections.map(section=>section.value))},
      geometry:()=>({folded:true}),chrome:{appendDetailCancelAction(){},layoutDetailHeader(){}},
      actions:{updateInlineOfficialPage(){},renderTimeline(){},renderResizers(){}},
    });
    coordinator.updateDetails({querySelectorAll:()=>[],querySelector:()=>null});
    assert.match(shown.join('\n'), /选择|点击/);
    assert.doesNotMatch(shown.join('\n'), /没有可展示的.*机构|没有.*根机构/);
  });

  function addChangedDescendant(ctx) {
    const child = { id: 7, title: '下级机构7', type: '机构', category, institution_group: groupNames[0] };
    ctx.props.data.entities.push(child);
    ctx.entityMap.set(child.id, child);
    ctx.currentSnapshot.value.entityIds.add(child.id);
    ctx.testEdges.push({ parent: 1, child: child.id });
    return new Map([[child.id, [{ year, kinds: ['appear'], parentsTo: [1] }]]]);
  }

  test('年度变化表晚到时补展开当年变化分支，并保留原先可见的真实根机构', () => {
    for (const virtual of [true, false]) {
      const ctx = setup({ virtual, timeline: null });
      const timeline = addChangedDescendant(ctx);
      ctx.expandAllChangedBranches(year);
      assert.equal(vm.runInContext('pendingYearExpansion', ctx), year);
      assert.deepEqual(institutionIds(draw(ctx)), [1, 2, 3, 4, 5, 6]);
      ctx.groupChangeTimelineCache.set('old', 'obsolete');
      let stopped = 0;
      let refreshed = 0;
      let request;
      const worker = {terminate() {stopped += 1;}, postMessage(value) {request = value;}};
      const client = createNodeChangesClient({yearMin: 960, yearMax: 1279,
        readCache: () => null, writeCache: () => {}, createWorker: () => worker,
        onReady: changes => {ctx.nodeChangeTimeline = changes; ctx.onNodeChangeTimelineReady();},
      });
      ctx.refreshTemplate = () => { refreshed += 1; };
      client.start(ctx.props.data);
      worker.onmessage({data: {token: request.token, done: true, changes: [...timeline]}});
      assert.equal(vm.runInContext('pendingYearExpansion', ctx), null);
      assert.deepEqual(Array.from(ctx.expandedHierarchyPath), [1]);
      assert.deepEqual(institutionIds(draw(ctx)), [1, 2, 3, 4, 5, 6, 7]);
      assert.equal(stopped, 1);
      client.dispose();
      assert.equal(stopped, 1, "已完成的 worker 不应再次终止");
      assert.equal(ctx.groupChangeTimelineCache.size, 0);
      assert.equal(refreshed, 1);
    }
  });

  test('用户操作已取消待补展开时，变化表晚到不覆盖手动展开状态', () => {
    const ctx = setup({ timeline: null });
    const timeline = addChangedDescendant(ctx);
    ctx.expandAllChangedBranches(year);
    assert.equal(vm.runInContext('pendingYearExpansion', ctx), year);
    vm.runInContext('pendingYearExpansion = null', ctx);
    ctx.expandedHierarchyPath = [5];
    ctx.lastExpandedHierarchyId = 5;
    ctx.expandedInstitutionGroupIds = [groupIds[1]];
    ctx.nodeChangeTimeline = timeline;
    ctx.onNodeChangeTimelineReady();
    assert.deepEqual([...ctx.expandedHierarchyPath], [5]);
    assert.equal(ctx.lastExpandedHierarchyId, 5);
    assert.deepEqual([...ctx.expandedInstitutionGroupIds], [groupIds[1]]);
  });

  test('确定性混合且一项当年有变化时，虚拟开关不改变分组成员、状态或隐藏数量', () => {
    const ctx = setup({ timeline: new Map([[5, [{ year, kinds: ['staffAdded'] }]]]) });
    ctx.currentSnapshot.value.presumedEntityIds.add(2);
    ctx.currentSnapshot.value.possibleEntityIds.add(3);
    ctx.currentSnapshot.value.weakPresumedEntityIds.add(4);
    ctx.expandAllChangedBranches(year);
    const describe = forest => asPlain(realNodes(forest).map(node => ({
      id: node.id, ids: node.memberEntityIds, states: node.memberStates, key: node.runKey,
    })));
    const before = draw(ctx);
    assert.equal(before.childCount, 6);
    assert.equal(before.hiddenCount, 0, '两个虚拟组承载六个根，不能用六减二统计隐藏机构');
    assert.deepEqual(realNodes(before).filter(node => !node.isRun).map(node => node.id), [5]);
    assert.deepEqual(realNodes(before).filter(node => node.isRun).map(node => Array.from(node.memberStates)),
      [['certain'], ['presumed'], ['possible'], ['certain'], ['weak']]);
    toggle(ctx);
    const after = draw(ctx);
    assert.deepEqual(institutionIds(after), [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(describe(after), describe(before));
    assert.equal(after.childCount, 6);
    assert.equal(after.hiddenCount, 0);
    ctx.collapsedHierarchyIds.add(`category:${category}`);
    assert.equal(draw(ctx).hiddenCount, 6, '收起类别后按真实机构数统计');
    toggle(ctx);
    assert.equal(draw(ctx).hiddenCount, 6, '虚拟开关不能解除已收起类别');
  });

  test('关闭自动折叠后手动收起全部制度组，仍有真实机构汇总且可点开', () => {
    for (const virtual of [true, false]) {
      const ctx = setup({ virtual });
      ctx.expandAllChangedBranches(year);
      ctx.rowCollapseEnabled.value = false;
      ctx.expandedInstitutionGroupIds = [];
      const folded = draw(ctx);
      assert.equal(ctx.rowCollapse, null, '本用例必须经过手动收组的强制汇总路径');
      assert.deepEqual(institutionIds(folded), [1, 2, 3, 4, 5, 6]);
      assert.deepEqual(runs(folded).map(run => run.ids), [[1, 2, 3], [4, 5, 6]]);
      ctx.openRowRuns.add(runs(folded)[0].key);
      const opened = draw(ctx);
      assert.deepEqual(realNodes(opened).filter(node => !node.isRun).map(node => node.id), [1, 2, 3]);
      assert.deepEqual(institutionIds(opened), [1, 2, 3, 4, 5, 6]);
      assert.equal(opened.hiddenCount, 0);
    }
  });

  test('再次点击当前年份也恢复年份展开，不会因为年份相同而只更新详情', () => {
    for (const virtual of [true, false]) {
      const ctx = setup({ virtual });
      let refreshed = 0;
      let prepared = 0;
      Object.assign(ctx, {
        YEAR_MIN: 960, YEAR_MAX: 1279,
        selectedRange: { value: [year, year] }, pendingRange: { value: [year, year] },
        monthPicker: { value: null }, intraYearMoment: { value: null },
        timelineSelectionActive: { value: true }, hierarchyReturnNotice: { value: null },
        focusedTransition: { value: null }, isEvolutionCanvasMode: () => false,
        refreshTemplate: () => { refreshed += 1; },
      });
      ctx.commitTimelineRange = createTimelineCommit({
        selection:ctx,focus:ctx,display:ctx,yearMin:960,yearMax:1279,
        expandAllChangedBranches:ctx.expandAllChangedBranches,refreshTemplate:ctx.refreshTemplate,
      }).commitTimelineRange;
      ctx.commitTimelineRange([year, year], { beforeRender: () => { prepared += 1; } });
      assert.deepEqual([...ctx.expandedInstitutionGroupIds], groupIds);
      assert.deepEqual(institutionIds(draw(ctx)), [1, 2, 3, 4, 5, 6]);
      assert.equal(refreshed, 1);
      assert.equal(prepared, 1);
    }
  });
})();
