import { staffMarksForChange } from '../../src/domain/observation_summary.js';
import { createChangeJump } from '../../src/views/hierarchy/change_jump.js';
import { createCanvasEntitySelection } from '../../src/app/canvas_entity_selection.js';
import { createHierarchyPresentation, refreshNodeIndicators } from '../../src/views/hierarchy/presentation.js';
import { createHierarchyKeyboard } from '../../src/views/hierarchy/keyboard.js';
import { createNodeSelectionController } from '../../src/views/hierarchy/node_selection_controller.js';
import { createChangeText } from '../../src/domain/change_text.js';
import { createObservationController } from '../../src/views/hierarchy/observation_controller.js';
import { createTemporalFocus } from '../../src/domain/temporal_focus.js';
import { attachStepModules } from '../../src/utils/fixtures/step_harness.mjs';
import { createHierarchyForest } from '../../src/domain/hierarchy_forest.js';
import { institutionGroupId } from '../../src/domain/central_groups.js';
import { createCompositionModel } from '../../src/domain/composition.js';
import { layoutInlineComposition } from '../../src/layout/inline_composition.js';
import { createFocusChangesClient } from '../../src/workers/focus_changes_client.js';
import { captureHierarchyFrame } from '../../src/views/hierarchy/transition.js';
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import { navigationDataIdentity, inheritNavigationDataIdentity } from '../../src/state/navigation_data_identity.js';
import { nodeChangeIndicatorLayout, nodeChangeIndicatorItems } from '../../src/layout/node_change_indicator.js';

// Execute the actual canvas orchestration with small data/DOM-independent doubles.
const canvas = readFileSync(new URL("../../src/components/BureaucracyCanvas.vue", import.meta.url), "utf8");
test('变化模式允许手动展开其它分支，仅放行该分支且保留变化标记', () => {
  const changes = {childrenAdded: [2]};
  const context = loadFunctions(['revealManualBranch'], {
    stepVisibleEntityIds: new Set([1, 2]), stepRevealBase: {},
    currentGhostPlan: {childGhosts: new Map([[3, [{id: 6}]]])},
    stepReveal: {value: {changes}},
    childrenFor: id => id === 3 ? [{child: 4}, {child: 5}] : [],
  });
  context.revealManualBranch({id: 'group', isVirtual: true, memberEntityIds: [3, 4, 5]});
  assert.deepEqual([...context.stepVisibleEntityIds], [1, 2, 3, 4, 5]);
  assert.equal(context.stepVisibleEntityIds.has(99), false);
  assert.equal(context.stepReveal.value.changes, changes);
  context.stepVisibleEntityIds = new Set([1, 2, 3]);
  context.revealManualBranch({id: 3});
  assert.deepEqual([...context.stepVisibleEntityIds], [1, 2, 3, 4, 5, 6]);
  assert.equal(context.stepReveal.value.changes, changes);
  context.stepVisibleEntityIds = null;
  context.revealManualBranch({id: 3});
  assert.equal(context.stepVisibleEntityIds, null);
});
test('动画几何和目标DOM都指向编制卡，而非同编号隐藏基础节点', () => {
  const matrix = e => ({a: 1, b: 0, c: 0, d: 1, e, f: 0});
  const base = {dataset: {entityId: '3'}, getCTM: () => matrix(10), querySelector: () => null};
  const card = {dataset: {entityId: '3'}, getCTM: () => matrix(90), querySelector: () => null};
  const frame = captureHierarchyFrame({getCTM: () => matrix(0), querySelectorAll: () => [base, card]});
  assert.equal(frame.nodes.get(3).node, card);
  assert.equal(frame.nodes.get(3).matrix.e, 90);
});

test('单击展开保持变化标记，关闭某个自动编制卡不影响其他卡', () => {
  const changes = {descendantStaffChanges: [{org: 3, official: 10}, {org: 4, official: 11}]};
  const context = loadFunctions([], {
    stepReveal: {value: {changes, closedCompositionIds: [3]}},
    observedEntityId: () => 1, currentSnapshot: {value: {staffEdges: []}},
    stepRevealBase: {}, node: {data: {isVirtual: true}}, event: {}, toggleVirtualNode() {},
    hierarchySelectedLink: {value: null}, stripSelectedRelation: {value: null},
  });
  context.stepCompositionOfficials = createCompositionModel({
    getData: () => ({}), getIndex: () => ({}), getSnapshot: () => context.currentSnapshot.value,
    getStepReveal: () => context.stepReveal.value, getObservedEntityId: context.observedEntityId,
  }).stepCompositionOfficials;
  assert.equal(context.stepCompositionOfficials(3).size, 0);
  assert.deepEqual([...context.stepCompositionOfficials(4)], [11]);
  const listeners = new Map();
  const nodeGroup = {addEventListener:(type,fn)=>listeners.set(type,fn),removeEventListener(){}};
  const controller = createNodeSelectionController({
    expansion:{collapsedHierarchyIds:new Set(),expandedHierarchyPath:[]},
    actions:{flushPending(){},prepareClick(){context.stepRevealBase=null;},prepareVirtual(){},refresh(){}},
  });
  controller.bindNode(nodeGroup,{data:{id:'group',isVirtual:true}});
  listeners.get('click').call(nodeGroup,{preventDefault(){},stopPropagation(){}});
  assert.equal(context.stepReveal.value.changes, changes);
  assert.equal(context.stepRevealBase, null);
});
function loadFunctions(names, state) {
  state.moveArrows ??= { clearFocus() {} };
  state.ghostDetailSelection ??= {value: null};
  state.observationCleared ??= {value: false};
  if (names.includes('setObservedNode')) {
    names = [...names, 'observedEntityId', 'observedNodeId', 'isRenamedObserved'];
    state.currentSnapshot ??= {value: {renamedFrom: new Map()}};
  }
  state.hierarchyExpansion = {};
  for (const key of ['expandedHierarchyPath', 'expandedInstitutionGroupIds', 'lastExpandedHierarchyId', 'lastExpandedInstitutionGroupId', 'collapsedHierarchyIds', 'pendingYearExpansion']) {
    Object.defineProperty(state.hierarchyExpansion, key, {enumerable: true, get: () => state[key], set: value => {state[key] = value;}});
  }
  state.dataModel = {index:{}};
  for (const key of ['entityMap','collectiveEntityIds','seatEntityIds','titleMap','timepointRowById','institutionGroupNames','structuralChangeIndex']) {
    Object.defineProperty(state.dataModel.index,key,{get:()=>state[key]});
  }
  const context = vm.createContext(state);
  if (names.some(name => ['hierarchyTreeData', 'categoryForestData'].includes(name))) {
    state.expandedHierarchyPath ??= [];
    if (state.currentGhostPlan) state.currentGhostPlan.childGhosts ??= new Map();
    const forest = createHierarchyForest({
      queries: {...state, childrenFor: state.childrenFor || (() => [])}, expansion: state.hierarchyExpansion,
      getIndex: () => ({entityMap: state.entityMap, institutionGroupNames: state.institutionGroupNames || {}}),
      getSelection: () => ({visibleEntityIds: state.stepVisibleEntityIds, stepReveal: state.stepReveal?.value, showVirtualNodes: state.showVirtualNodes?.value}),
      getGhostPlan: () => state.currentGhostPlan, ghostTreeNode: state.ghostTreeNode, collapseRowChildren: state.collapseRowChildren,
    });
    context.hierarchyTreeData = forest.hierarchyTreeData;
    context.categoryForestData = category => {
      const result = forest.categoryForestData(category);
      Object.assign(state.hierarchyExpansion, result.expansion);
      return result.forest;
    };
  }
  const temporal = createTemporalFocus({
    getNavigationStep: () => state.navigationStep?.value, getStages: () => state.currentIntraYearStages(),
    getObservedId: () => state.observedEntityId(), getMoment: () => state.activeIntraYearMoment(),
    getSnapshot: () => state.currentSnapshot?.value, getYear: () => state.singleSelectedYear(),
  });
  const stepMethods = attachStepModules(state, names);
  if (names.includes('selectedEntity')) {
    const selection = createCanvasEntitySelection({ data: {index: () => state.dataModel.index},
      selection: {id: state.selectedId} });
    state.selectedEntity = selection.selectedEntity; stepMethods.add('selectedEntity');
  }

  if (names.includes('jumpToNodeChange')) {
    state.jumpToNodeChange = createChangeJump({
      observation:{cleared:state.observationCleared,pinned:state.pinnedNodeChange,group:state.nodeChangeGroupFocus,
        anchor:state.intraYearAnchorId,focusGroup:(...args)=>state.focusNodeChangeGroup(...args)},
      navigationStep:state.navigationStep,intraYearMoment:state.intraYearMoment,
      getRevealBase:()=>state.stepRevealBase,restoreExpansion:(...args)=>state.restoreExpansionKeepingPan(...args),
      settleStepReveal:()=>state.settleStepReveal(),applyStepReveal:(...args)=>state.applyStepReveal(...args),
      intraYearStagesFor:(...args)=>state.intraYearStagesFor(...args),hasFocusChanges:changes=>state.hasFocusChanges(changes),
      singleSelectedYear:()=>state.singleSelectedYear(),commitRange:(...args)=>state.commitTimelineRange(...args),
      prefetchStepNeighbors:year=>state.prefetchStepNeighbors(year),refresh:()=>state.refreshTemplate(),
    });
    stepMethods.add('jumpToNodeChange');
  }
  const keyboard = createHierarchyKeyboard({getSvg:()=>state.currentHierarchySvg(),
    getAnchorId:()=>state.intraYearAnchorId?.value,getSummary:(...args)=>state.nodeStructuralChangeSummary(...args),
    titleOf:id=>state.titleOf(id),jumpTo:(...args)=>state.jumpToNodeChange(...args),stepYear:step=>state.stepHierarchyYear(step),
    pan:(...args)=>state.panHierarchyHorizontally(...args),isTypingTarget:target=>state.isTypingTarget(target)});
  for (const name of names) if (typeof keyboard[name]==='function') {state[name]=keyboard[name];stepMethods.add(name);}
  const textMethods = createChangeText(id => state.titleOf(id));
  for (const name of names) if (typeof textMethods[name] === 'function') {state[name]=textMethods[name];stepMethods.add(name);}
  if (names.includes('intraYearStaffMarks')) {
    state.intraYearStaffMarks = orgId => staffMarksForChange(orgId, {
      info: state.stepReveal?.value || state.currentStageChangeInfo(), observedId: state.observedEntityId(),
      staffEdges: state.currentSnapshot?.value?.staffEdges,
      describeStaffChange: textMethods.staffChangeDescription, titleOf: id => state.titleOf(id),
    });
    stepMethods.add('intraYearStaffMarks');
  }
  const observationMethods = { setObservedNode: 'observe', queueGhostNodeClick: 'queueGhost', flushPendingNodeClick: 'flush', observedEntityId: 'entityId', observedNodeId: 'nodeId', isRenamedObserved: 'isRenamed' };
  if (names.some(name => Object.hasOwn(observationMethods, name))) {
    const controller = createObservationController({
      observation: { cleared: state.observationCleared, anchor: state.intraYearAnchorId, group: state.nodeChangeGroupFocus, pinned: state.pinnedNodeChange },
      selection: { id: state.selectedId, moment: state.intraYearMoment, ghost: state.ghostDetailSelection },
      getSnapshot: () => state.currentSnapshot?.value,
      actions: { settleStep: () => state.settleStepReveal(), focusGroup: node => state.focusNodeChangeGroup(node),
        revealGhost: () => state.revealObservedGhost(), refresh: () => state.refreshTemplate() },
      setTimer: (fn, ms) => state.window.setTimeout(fn, ms), clearTimer: id => state.window.clearTimeout(id),
    });
    state.observationController = controller;
    for (const name of names) if (observationMethods[name]) { state[name] = controller[observationMethods[name]]; stepMethods.add(name); }
  }

  const presentationNames = ['nodeStructuralChangeSummary', 'hierarchyChangeIndicatorGeometry', 'appendNodeChangeIndicator',
    'stylePossibleInstitutionNode', 'parentStatusMark', 'stepRenamedFrom', 'ghostDestinationText'];
  if (names.some(name => presentationNames.includes(name))) {
    const presentation = createHierarchyPresentation({
      getState: () => ({ selectionActive: state.timelineSelectionActive?.value, range: state.selectedRange?.value,
        anchorId: state.intraYearAnchorId?.value, observedId: state.observedEntityId?.(), mode: state.viewMode?.value,
        snapshot: state.currentSnapshot?.value, step: state.stepReveal?.value }),
      getSvg: () => state.svgMountRef?.value?.querySelector('svg.live-design-svg'),
      getChangeSummary: (...args) => state.entityNodeChangeSummary(...args),
      isRenamedObserved: id => state.isRenamedObserved?.(id), titleOf: id => state.titleOf?.(id),
      onJump: (...args) => state.jumpToNodeChange?.(...args), getHoverPayload: () => null, hasMoveArrow: () => false,
    });
    for (const name of names) if (presentationNames.includes(name)) { state[name] = presentation[name]; stepMethods.add(name); }
  }
  if (names.includes('updateObservedNodeChangeIndicators')) {
    state.updateObservedNodeChangeIndicators = () => {
      if (state.viewMode.value === 'hierarchy') refreshNodeIndicators(state.svgMountRef.value.querySelector('svg.live-design-svg'),
        state.nodeChangeIndicatorContexts, state.appendNodeChangeIndicator);
    };
    stepMethods.add('updateObservedNodeChangeIndicators');
  }

  for (const name of names) if (typeof temporal[name] === 'function') {state[name] = temporal[name]; stepMethods.add(name);}
  for (const name of names) {
    if (stepMethods.has(name)) continue;
    if (['hierarchyTreeData', 'categoryForestData'].includes(name)) continue;
    const source = canvas.match(new RegExp(`function ${name}\\([^]*?\\n}`))?.[0];
    assert.ok(source, `Missing canvas function ${name}`);
    vm.runInContext(source, context);
  }
  return context;
}

test('双击撤销虚影取消单击重绘，以真实实体编号观察并保留原年内时刻', () => {
  const timers = new Map();
  let timerId = 0, inspected = 0, rendered = 0, revealed = 0;
  const context = loadFunctions(['queueGhostNodeClick', 'flushPendingNodeClick', 'setObservedNode'], {
    pendingNodeClick: null, NODE_DOUBLE_CLICK_MS: 260,
    window: {setTimeout: fn => {timers.set(++timerId, fn); return timerId;}, clearTimeout: id => timers.delete(id)},
    settleStepReveal() {context.ghostDetailSelection.value = null;},
    nodeChangeGroupFocus: {value: null}, intraYearAnchorId: {value: 1},
    intraYearMoment: {value: 972.9}, currentSnapshot: {value: {moment: 972.9}},
    selectedId: {value: 1}, pinnedNodeChange: {value: null},
    revealObservedGhost: () => revealed++, refreshTemplate: () => rendered++,
  });
  const ghost = {id: 'ghost:543', ghostOf: 543, isGhost: true};
  context.queueGhostNodeClick(ghost, () => inspected++);
  assert.equal(inspected, 0);
  context.queueGhostNodeClick(ghost, () => inspected++);
  assert.equal(timers.size, 0);
  assert.equal(inspected, 0);
  assert.equal(context.intraYearAnchorId.value, 543);
  assert.equal(context.selectedId.value, 543);
  assert.equal(context.intraYearMoment.value, 972.9);
  assert.equal(context.ghostDetailSelection.value.id, 543);
  assert.equal(context.ghostDetailSelection.value.moment, 972.9);
  assert.equal(revealed, 1);
  assert.equal(rendered, 1);
  context.queueGhostNodeClick(ghost, () => inspected++);
  [...timers.values()][0]();
  assert.equal(inspected, 1);
  context.observationController.flush();
  assert.equal(inspected, 1);
});

test('选中撤销实体后切换时刻或清除虚影标记，详情仍保留选中对象', () => {
  const ghost = {id: 7, title: '三司盐铁勾院'};
  const fallback = {id: 1, title: '中书门下'};
  const context = loadFunctions(['selectedEntity'], {
    isEvolutionCanvasMode: () => false,
    entityMap: new Map([[7, ghost], [1, fallback]]), selectedId: {value: 7},
    ghostDetailSelection: {value: {id: 7, moment: 972}},
    currentSnapshot: {value: {moment: 972, entityIds: new Set([1])}},
    changeTrackEntityId: {value: null}, selectedCategory: {value: '中央机构'},
    categoryFocus: () => fallback,
    resolveVisibleSelection: (selected, ids, other) => ids.has(selected.id) ? selected : other,
  });
  assert.equal(context.selectedEntity(), ghost);
  assert.equal(context.selectedId.value, 7);
  context.currentSnapshot.value = {moment: 973, entityIds: new Set([1])};
  context.ghostDetailSelection.value = null;
  assert.equal(context.selectedEntity(), ghost);
  assert.equal(context.selectedId.value, 7);
  context.selectedId.value = 1;
  assert.equal(context.selectedEntity(), fallback);
  context.selectedId.value = null;
  assert.equal(context.selectedEntity(), null);
});

test('双击真实机构同时切换观察对象和详情对象', () => {
  const context = loadFunctions(['setObservedNode'], {
    settleStepReveal() {}, nodeChangeGroupFocus: {value:null},
    intraYearAnchorId: {value:1}, selectedId: {value:1},
    intraYearMoment: {value:983.2}, pinnedNodeChange: {value:null}, refreshTemplate() {},
  });
  context.setObservedNode({id:406});
  assert.equal(context.intraYearAnchorId.value,406);
  assert.equal(context.selectedId.value,406);
});

test("只有观察对象虚影获得圆圈，普通撤销虚影不增加布局占位", () => {
  const context = loadFunctions(["nodeStructuralChangeSummary"], {
    timelineSelectionActive: { value: true }, selectedRange: { value: [984, 984] },
    observedEntityId: () => 1,
    intraYearAnchorId: { value: 1 },
    // 5 为观察对象 1 此刻改名后的新名。
    isRenamedObserved: (id) => id === 5,
    entityNodeChangeSummary: (id, year) => ({ id, year, future: { year: 993 } }),
  });
  assert.equal(context.nodeStructuralChangeSummary({ data: { isGhost: true, ghostOf: 2 } }), null);
  assert.equal(context.nodeStructuralChangeSummary({ data: { isGhost: true, ghostOf: 1 } }).future.year, 993);
  assert.equal(context.nodeStructuralChangeSummary({ data: { id: 2 } }), null);
  assert.equal(context.nodeStructuralChangeSummary({ data: { id: 1, isVirtual: true } }), null);
  assert.equal(context.nodeStructuralChangeSummary({ data: { id: 1 } }).future.year, 993);
  // 改名后身代观察对象获得圆圈，变化仍按观察对象计算。
  assert.equal(context.nodeStructuralChangeSummary({ data: { id: 5 } }).id, 1);
  context.intraYearAnchorId.value = null;
  assert.equal(context.nodeStructuralChangeSummary({ data: { id: 1 } }), null, "单击选中不能冒充双击观察");
});

test('后台待定时只给双击焦点及其虚影预留双圈空间，返回结果尺寸不变', () => {
  let result = null;
  const context = loadFunctions(['nodeStructuralChangeSummary', 'hierarchyChangeIndicatorGeometry'], {
    timelineSelectionActive: {value: true}, selectedRange: {value: [984, 984]},
    observedEntityId: () => 1, intraYearAnchorId: {value: 1}, isRenamedObserved: () => false,
    entityNodeChangeSummary: () => result, nodeChangeIndicatorLayout, nodeChangeIndicatorItems,
  });
  const real = {data: {id: 1}}, ghost = {data: {isGhost: true, ghostOf: 1}};
  const pending = context.hierarchyChangeIndicatorGeometry(real);
  assert.equal(pending.summary.pending, true);
  assert.deepEqual(pending.layout, context.hierarchyChangeIndicatorGeometry(ghost).layout);
  for (const data of [{id: 2}, {isGhost: true, ghostOf: 2}, {id: 1, isVirtual: true}]) {
    assert.equal(context.hierarchyChangeIndicatorGeometry({data}), null);
  }
  result = {total: 1, future: {year: 993, distance: 9}};
  const ready = context.hierarchyChangeIndicatorGeometry(real);
  assert.equal(ready.layout.width, pending.layout.width);
  assert.equal(ready.layout.height, pending.layout.height);
});

test('圆圈局部补画覆盖真身与虚影，不刷新树、不修改动画中的节点透明度', () => {
  const real = {style: {opacity: '0'}, querySelector: () => ({remove() {}})};
  const ghost = {style: {opacity: '1'}, querySelector: () => null};
  const unrelated = {};
  const contexts = new WeakMap([[real, {node: {data: {id: 1}}, hitBounds: {x: 1}}],
    [ghost, {node: {data: {ghostOf: 1}}, hitBounds: {x: 2}}]]);
  const updated = [];
  const context = loadFunctions(['updateObservedNodeChangeIndicators'], {
    viewMode: {value: 'hierarchy'}, nodeChangeIndicatorContexts: contexts,
    svgMountRef: {value: {querySelector: () => ({querySelectorAll: () => [real, ghost, unrelated]})}},
    appendNodeChangeIndicator: (...args) => updated.push(args),
    refreshTemplate: () => {throw new Error('禁止圆圈就绪刷新整树');},
  });
  context.updateObservedNodeChangeIndicators();
  assert.deepEqual(updated.map(args => args[0]), [real, ghost]);
  assert.equal(real.style.opacity, '0');
  assert.equal(ghost.style.opacity, '1');
});

test("圆圈跳转保留观察对象，落在首个变化分段后才揭示和重绘", () => {
  for (const changedAt of [0, 1]) {
    const changes = [];
    let restored = false;
    const context = loadFunctions(["jumpToNodeChange"], {
      stepRevealBase: { originalExpansion: true },
      restoreExpansionKeepingPan: () => { restored = true; },
      settleStepReveal: () => { assert.equal(restored, true, "先恢复用户展开，避免累计上一步自动展开"); }, pinnedNodeChange: { value: null },
      navigationStep: { value: null },
      nodeChangeGroupFocus: { value: null }, intraYearAnchorId: { value: 1 },
      intraYearMoment: { value: null },
      intraYearStagesFor: () => [0, 1, 2].map((index) => ({ moment: 993 + index / 3, changes: { changed: index === changedAt } })),
      essentialStepChanges: (value) => value, hasFocusChanges: (value) => value.changed,
      singleSelectedYear: () => 984,
      applyStepReveal: () => changes.push(context.intraYearMoment.value),
      commitTimelineRange: (range, options) => { changes.push([...range]); options.beforeRender(); },
      prefetchStepNeighbors: () => {},
    });
    context.jumpToNodeChange({ id: 1 }, 993);
    assert.equal(context.intraYearAnchorId.value, 1);
    assert.deepEqual(changes, [[993, 993], 993 + changedAt / 3]);
  }
});

test("有其他结构变化时也展开观察虚影，但不继承无关展开路径", () => {
  const entityMap = new Map([[1, { id: 1, title: "观察机构" }], [2, { id: 2, title: "原上级" }]]);
  const context = loadFunctions(["applyStepReveal", "revealObservedGhost"], {
    stepRelationInstitutions: () => [],
    stepRevealBase: null, captureHierarchyExpansion: () => ({}),
    stepDetailsOpen: {value: false},
    expandedDetailId: { value: null }, inlineDetailOfficialId: { value: null },
    observedEntityId: () => 1,
    currentStepChangeInfo: () => ({ changes: { appeared: [3] } }),
    hasFocusChanges: () => true, stepReveal: { value: null },
    revealStepChanges: () => {},
    currentSnapshot: { value: {} },
    observedGhostPlacement: () => ({ id: 1, parent: 2 }), entityMap,
    expandedHierarchyPath: [7], expandedInstitutionGroupIds: ["old"],
    selectedCategory: { value: "中央机构" }, collapsedHierarchyIds: new Set(["category:中央机构"]),
    focusHierarchyContext: () => {
      context.expandedHierarchyPath = [8];
      context.expandedInstitutionGroupIds = ["ghost-group"];
    },
  });
  context.applyStepReveal();
  assert.deepEqual([...context.expandedHierarchyPath], [8, 2]);
  assert.deepEqual([...context.expandedInstitutionGroupIds], ["ghost-group"]);
  assert.equal(context.collapsedHierarchyIds.size, 0);
  assert.equal(context.hierarchyPanFocusId, "ghost:1");
});

test("步进只显示变化节点和祖先路径，退出变化浏览后恢复同级", () => {
  const entityMap = new Map([
    [1, {id: 1, title: '三司'}], [2, {id: 2, title: '三司推勘院'}],
    [3, {id: 3, title: '三司衙司'}], [4, {id: 4, title: '西染院'}],
    [5, {id: 5, title: '变化叶子'}], [6, {id: 6, title: '无变化叶子'}],
  ]);
  const context = loadFunctions(['hierarchyTreeData', 'settleStepReveal'], {
    entityMap, childrenFor: id => (id === 1 ? [2, 3, 4] : id === 2 ? [5] : id === 3 ? [6] : []).map(child => ({child})),
    compareInstitutionIds: (a, b) => a - b, expandedHierarchyPath: [1, 2],
    collapseRowChildren: (key, nodes) => nodes,
    currentGhostPlan: null, stepVisibleEntityIds: new Set([1, 2, 5]),
    showVirtualNodes: {value: true},
    stepRevealBase: {}, stepReveal: {value: {}},
  });
  const siblings = context.hierarchyTreeData(1).children;
  assert.deepEqual(Array.from(siblings, node => node.id), [2]);
  assert.deepEqual(Array.from(siblings[0].children, node => node.id), [5]);
  context.settleStepReveal();
  assert.deepEqual(Array.from(context.hierarchyTreeData(1).children, node => node.id), [2, 3, 4]);
});

test("观察机构与原上级同一步撤销时，根虚影仍标本步撤而非已撤", () => {
  const context = loadFunctions(["addObservedAbsentGhost"], {
    observedGhostPlacement: () => ({ id: 1, parent: null, tag: "已撤" }),
    stepReveal: { value: { changes: { disappeared: [1, 2] } } },
  });
  const plan = { childGhosts: new Map(), rootGhosts: new Map() };
  context.addObservedAbsentGhost(plan, {});
  assert.equal(plan.rootGhosts.get(1), "撤");
});

test("制度组只剩观察虚影时保留展开状态，不退回其他活节点的分组", () => {
  const entityMap = new Map([[1, { id: 1, institution_group: "观察组" }], [2, { id: 2, institution_group: "其他组" }]]);
  const context = loadFunctions(["categoryForestData"], {
    hierarchyRootEntities: () => [entityMap.get(2)], compareInstitutionIds: (a, b) => a - b,
    collapseRowChildren: (key, nodes) => nodes,
    currentGhostPlan: { rootGhosts: new Map([[1, "已撤"]]) }, entityMap,
    entityCategory: () => "中央机构",
    expandedInstitutionGroupIds: [institutionGroupId("中央机构", "观察组")], lastExpandedInstitutionGroupId: institutionGroupId("中央机构", "观察组"), stepReveal: {value: null}, stepVisibleEntityIds: null,
    collapsedHierarchyIds: new Set(), showVirtualNodes: { value: true }, institutionGroupNames: {"中央机构": ["观察组", "其他组"]},
    ghostTreeNode: (id, tag) => ({ id, tag }), hierarchySubtreeIds: (id) => [id],
  });
  const forest = context.categoryForestData("中央机构");
  assert.deepEqual([...context.expandedInstitutionGroupIds], [institutionGroupId("中央机构", "观察组")]);
  assert.equal(forest.children[0].children[0].tag, "已撤");
});

test("同年右圈使用精确月份，不回到该年首个变化", () => {
  const target = { year: 993, moment: 993.75, label: "十月", changes: { disappeared: [1] } };
  let reveals = 0;
  const context = loadFunctions(["jumpToNodeChange", "currentStageChangeInfo"], {
    stepRevealBase: null,
    settleStepReveal: () => {}, pinnedNodeChange: { value: null }, navigationStep: { value: null },
    nodeChangeGroupFocus: { value: null }, intraYearAnchorId: { value: 1 }, intraYearMoment: { value: 993.4 },
    singleSelectedYear: () => 993, observedEntityId: () => 1,
    activeIntraYearMoment: () => context.intraYearMoment.value,
    intraYearStagesFor: () => { throw new Error("不应重新选择年度首段"); },
    // 本步区间只用于查原文依据；此处无分段，不计算区间。
    currentIntraYearStages: () => [],
    applyStepReveal: () => { reveals += 1; }, refreshTemplate: () => {},
  });
  context.jumpToNodeChange({ id: 1 }, target);
  assert.equal(context.intraYearMoment.value, 993.75);
  assert.equal(reveals, 1);
  assert.deepEqual(context.currentStageChangeInfo().changes, target.changes);
});

const emptyChanges = () => ({ appeared: [], disappeared: [], disappearedFrom: [], reparented: [],
  childrenAdded: [], childrenRemoved: [], staffAdded: [], staffRemoved: [], staffChanged: [] });

test('关系端点只展开当前真实机构，官职通过所属机构显示而不打开无关制度组', () => {
  const entities = [
    {id: 1, type: '机构', title: '观察机构'},
    {id: 2, type: '官职', title: '关系官职'},
    {id: 3, type: '机构', title: '统称'},
    {id: 4, type: '机构', title: '治所'},
    {id: 5, type: '机构', title: '已撤机构'},
    {id: 6, type: '机构', title: '官职所属机构'},
    {id: 7, type: '机构', title: '同级后继'},
  ];
  const revealed = [];
  const context = loadFunctions(['revealStepChanges', 'stepRelationInstitutions'], {
    entityMap: new Map(entities.map(entity => [entity.id, entity])),
    currentSnapshot: {value: {entityIds: new Set([1, 2, 3, 4, 6, 7]), staffEdges: [{org: 6, official: 2}]}},
    collectiveEntityIds: new Set([3]), seatEntityIds: new Set([4]),
    observedEntityId: () => 1, selectedCategory: {value: '中央机构'},
    expandedHierarchyPath: [], expandedInstitutionGroupIds: [], expandedSubordinateGroupIds: [],
    expandedDetailId: {value: null}, collapsedHierarchyIds: new Set(),
    hierarchyEdgesForView: () => [], resolveHierarchyContext: () => ({}), entityCategory: () => '中央机构',
    focusHierarchyContext: entity => {
      revealed.push(entity.id);
      context.expandedHierarchyPath = [];
      context.expandedInstitutionGroupIds = [`group:${entity.id}`];
    },
  });
  context.revealStepChanges({...emptyChanges(), relationChanges: [2, 3, 4, 5, 7]
    .map(target => ({source: 1, target}))});
  assert.deepEqual(revealed, [1, 7, 6]);
  assert.deepEqual([...context.expandedInstitutionGroupIds], ['group:1', 'group:7', 'group:6']);
});

test('变化揭示在根层过滤无关兄弟，保留有关同级后继和观察虚影', () => {
  const entityMap = new Map([1, 2, 3, 4].map(id => [id, {id, institution_group: "同组"}]));
  const context = loadFunctions(['categoryForestData'], {
    hierarchyRootEntities: () => [2, 3, 4].map(id => entityMap.get(id)),
    collapseRowChildren: (key, nodes) => nodes,
    compareInstitutionIds: (a, b) => a - b,
    currentGhostPlan: {rootGhosts: new Map([[1, '撤']])}, entityMap,
    entityCategory: () => '中央机构',
    expandedInstitutionGroupIds: ['同组'], collapsedHierarchyIds: new Set(),
    stepReveal: {value: {}}, stepVisibleEntityIds: new Set([1, 2]), showVirtualNodes: {value: false},
    ghostTreeNode: (id, tag) => ({id, tag}), hierarchySubtreeIds: id => [id],
    institutionGroupNames: {},
  });
  const forest = context.categoryForestData('中央机构');
  assert.deepEqual(Array.from(forest.children, node => node.id), [1, 2]);
  assert.equal(forest.children[0].tag, '撤');
  context.stepVisibleEntityIds = null;
  assert.deepEqual(Array.from(context.categoryForestData('中央机构').children, node => node.id), [1, 2, 3, 4]);
});

test("左右快捷键复用观察对象圆圈目标，无目标不反向跳转，Shift保留平移", () => {
  const jumps = [], pans = [];
  const future = {year: 982, moment: 982.2};
  const context = loadFunctions(['jumpObservedChange', 'onHierarchyKeydown'], {
    intraYearAnchorId: {value: 406}, titleOf: () => '三司',
    nodeStructuralChangeSummary: () => ({past: null, future}),
    jumpToNodeChange: (node, target) => jumps.push({node, target}),
    currentHierarchySvg: () => ({}), isTypingTarget: target => target === 'input',
    panHierarchyHorizontally: (...args) => pans.push(args),
  });
  const press = (key, extra = {}) => context.onHierarchyKeydown({key, preventDefault() {}, ...extra});
  press('ArrowLeft');
  assert.equal(jumps.length, 0);
  press('ArrowRight');
  assert.equal(jumps[0].node.id, 406);
  assert.equal(jumps[0].target, future);
  press('ArrowRight', {repeat: true});
  press('ArrowRight', {target: 'input'});
  press('ArrowRight', {ctrlKey: true});
  assert.equal(jumps.length, 1);
  press('ArrowLeft', {shiftKey: true});
  assert.deepEqual(pans, [[-1, 3]]);
  context.intraYearAnchorId.value = null;
  press('ArrowRight');
  assert.equal(jumps.length, 1);
});

test("深层叶子变化只标叶子，撤销虚影挂回原上级，编制明细保留所属机构", () => {
  const changes = {...emptyChanges(),
    descendantChanges: [
      {id: 4, from: [3], to: [], existsBefore: true, existsAfter: false},
      {id: 5, from: [], to: [3], existsBefore: false, existsAfter: true},
    ],
    descendantStaffChanges: [{org: 3, official: 6, kind: 'changed', from: 1, to: 2}],
  };
  const context = loadFunctions(['stepRevealMarks', 'stepGhostPlan', 'intraYearChangeLines', 'nodeChangeNames', 'staffChangeDescription'], {
    stepReveal: {value: {changes}}, currentSnapshot: {value: {entityIds: new Set([1, 2, 3, 5])}},
    observedEntityId: () => 1, titleOf: id => `实体${id}`,
  });
  const marks = context.stepRevealMarks();
  assert.equal(marks.has(1), false);
  assert.equal(marks.has(2), false);
  assert.equal(marks.get(5), '新增下属');
  assert.equal(marks.get(3), '编制变化');
  const ghosts = context.stepGhostPlan();
  assert.equal(ghosts.childGhosts.get(3)[0].id, 4);
  assert.equal(ghosts.childGhosts.get(3)[0].tag, '撤');
  const text = context.intraYearChangeLines(changes).join('；');
  assert.ok(text.includes('实体4撤销'));
  assert.ok(text.includes('实体3 · 实体6：员额1→2'));
});

test('下级机构编制新增、员额变化和撤除书脊均能显示', () => {
  const changes = {...emptyChanges(), descendantStaffChanges: [
    {org: 3, official: 10, kind: 'added', from: null, to: 2},
    {org: 3, official: 11, kind: 'changed', from: 1, to: 3},
    {org: 3, official: 12, kind: 'removed', from: 4, to: null},
  ]};
  const context = loadFunctions(['intraYearStaffMarks', 'staffChangeDescription'], {
    currentSnapshot: {value: {staffEdges: []}},
    stepReveal: {value: {changes, prefix: '较上一步'}}, observedEntityId: () => 1,
    staffFor: () => [{official: 10}, {official: 11}], deferredStaffForView: () => [],
    entityMap: new Map([10, 11, 12].map(id => [id, {title: `官职${id}`, type: '官职'}])),
  });
  context.displayStaffFor = createCompositionModel({
    getData: () => ({ staffEdges: [] }), getIndex: () => ({ entityMap: context.entityMap }),
    getSnapshot: () => ({ staffEdges: [{ org: 3, official: 10 }, { org: 3, official: 11 }] }),
    getStepReveal: () => context.stepReveal.value, getObservedEntityId: context.observedEntityId,
  }).displayStaffFor;
  assert.equal(context.displayStaffFor(3).find(edge => edge.official === 12).ghostRemoved, true);
  assert.equal(context.intraYearStaffMarks(3).get(10).short, '新');
  assert.equal(context.intraYearStaffMarks(3).get(11).short, '改');
  assert.equal(context.intraYearStaffMarks(3).get(12).short, '撤');
});

test('变化机构自动编制卡仅显示变化官职及撤编虚影，排除未来占位且选中互不串联', () => {
  const changes = {...emptyChanges(), descendantStaffChanges: [
    ...Array.from({length: 12}, (_, i) => ({org: 3, official: 100 + i, kind: 'added', to: 1})),
    {org: 4, official: 100, kind: 'changed', from: 1, to: 2},
    {org: 4, official: 997, kind: 'removed', from: 1, to: null},
  ]};
  const context = {
    currentSnapshot: {value: {staffEdges: []}},
    stepReveal: {value: {changes}}, observedEntityId: () => 1,
    expandedDetailId: {value: 3}, inlineDetailOfficialId: {value: 100}, inlineCompositionScrollOffset: 90,
    displayStaffFor: org => org === 3
      ? [...Array.from({length: 12}, (_, i) => ({official: 100 + i})), {official: 999}]
      : [{official: 100}, {official: 999}, {official: 998, deferredYear: 1100}, {official: 997, ghostRemoved: true}],
    clampCompositionScroll: (offset, max) => Math.max(0, Math.min(offset, max)),
    INLINE_DETAIL_BOUNDS: {left: -16},
    INLINE_COMPOSITION: {barX: 794.72, barPitch: 40, pageShift: 134, barWidth: 32,
      panelX: 786.04, panelRightPadding: 12, maxPanelWidth: 330, spineX: 763.56,
      pageXOffset: 37, pageWidth: 126},
  };
  const model = createCompositionModel({ getData: () => ({ staffEdges: [] }),
    getIndex: () => ({ entityMap: new Map() }), getSnapshot: () => context.currentSnapshot.value,
    getStepReveal: () => context.stepReveal.value, getObservedEntityId: context.observedEntityId });
  context.inlineCompositionGeometry = entityId => layoutInlineComposition({ entityId,
    staff: context.displayStaffFor(entityId), changedOfficials: model.stepCompositionOfficials(entityId),
    expandedDetailId: context.expandedDetailId.value, inlineDetailOfficialId: context.inlineDetailOfficialId.value,
    scrollOffset: context.inlineCompositionScrollOffset });
  const a = context.inlineCompositionGeometry(3), b = context.inlineCompositionGeometry(4);
  assert.equal(a.staff.length, 12);
  assert.ok(a.panelWidth > 330);
  assert.equal(a.panelWidth, a.totalContentWidth);
  assert.equal(a.maxScroll, 0);
  assert.deepEqual(Array.from(b.staff, edge => edge.official), [100, 997]);
  assert.equal(b.selectedIndex, -1);
  assert.equal(b.scrollOffset, 0);
  assert.equal(context.inlineCompositionScrollOffset, 90, '计算其他卡片几何不能改全局滚动状态');
});

test("焦点设撤保留所有附属变化；明细不截掉第三项员额或第五个机构", () => {
  const context = loadFunctions(["essentialStepChanges", "nodeChangeNames", "intraYearChangeLines", "intraYearChangeText", 'staffChangeDescription'], {
    titleOf: (id) => `实体${id}`,
  });
  const changes = { ...emptyChanges(), appeared: [1], childrenAdded: [2, 3, 4, 5, 6],
    staffAdded: [10, 11, 12, 13].map((official) => ({ official, quota: 1 })),
    staffChanged: [20, 21, 22].map((official) => ({ official, from: 0, to: 2 })) };
  assert.equal(context.essentialStepChanges(changes), changes);
  const text = context.intraYearChangeText(changes);
  for (const id of [6, 13, 22]) assert.ok(text.includes(`实体${id}`));
  assert.ok(text.includes("员额0→2人"));
});

test("撤销虚影保留所有有效原父；原父全撤的对象仍保留根虚影", () => {
  const context = loadFunctions(["stepGhostPlan"], {
    stepReveal: { value: { changes: { ...emptyChanges(), disappearedFrom: [
      { id: 1, from: [2, 3] }, { id: 4, from: [5] },
    ] } } }, currentSnapshot: { value: { entityIds: new Set([2, 3]) } }, observedEntityId: () => 9,
  });
  const plan = context.stepGhostPlan();
  assert.equal(plan.childGhosts.get(2)[0].id, 1);
  assert.equal(plan.childGhosts.get(3)[0].id, 1);
  assert.equal(plan.rootGhosts.get(4), "撤");
});

test("同一步多个后继展开全部路径，不只展开第一个", () => {
  const entityMap = new Map([1, 2, 3, 4].map((id) => [id, { id, title: String(id), type: "机构" }]));
  const context = loadFunctions(["revealStepChanges"], {
    stepRelationInstitutions: () => [],
    collectiveEntityIds: new Set(), seatEntityIds: new Set(),
    currentSnapshot: { value: { entityIds: new Set([2, 3, 4]) } }, entityMap,
    observedEntityId: () => 1, selectedCategory: { value: "中央机构" },
    expandedHierarchyPath: [], expandedInstitutionGroupIds: [], expandedSubordinateGroupIds: [],
    expandedDetailId: { value: null }, collapsedHierarchyIds: new Set(),
    hierarchyEdgesForView: () => [], entityCategory: () => "中央机构",
    resolveHierarchyContext: (id) => ({ root: entityMap.get(id), path: [id] }),
    focusHierarchyContext: (entity) => {
      context.expandedHierarchyPath = [entity.id];
      context.expandedInstitutionGroupIds = [`g${entity.id}`];
      context.expandedSubordinateGroupIds = [`s${entity.id}`];
    },
  });
  context.revealStepChanges({ ...emptyChanges(), appeared: [2, 3, 4] });
  assert.deepEqual([...context.expandedHierarchyPath], [2, 3, 4]);
  assert.deepEqual([...context.expandedInstitutionGroupIds], ["g2", "g3", "g4"]);
});

test("后台查询切换数据后忽略旧回包，缓存命中清除等待状态", () => {
  const workers = [];
  class FakeWorker {
    constructor() { this.messages = []; workers.push(this); }
    postMessage(message) { this.messages.push(message); }
    terminate() { this.terminated = true; }
  }
  let redraws = 0, status = '', data = {entities:[]};
  const client = createFocusChangesClient({yearMin:960,yearMax:1279,
    createWorker:()=>new FakeWorker(),serialize:JSON.stringify,
    onStatus:value=>{status=value;},onResult:()=>{redraws++;}});
  assert.equal(client.query(data,1,993.4), null);
  const oldWorker = workers[0];
  const oldToken = oldWorker.messages[1].token;
  data = { entities: [] };
  client.query(data,1,993.4);
  const worker = workers[1];
  oldWorker.onmessage({ data: { token: oldToken, summary: { total: 99 } } });
  assert.equal(client.query(data,1,993.4),null);
  const summary = { total: 1, future: { year: 993, moment: 993.75 } };
  worker.onmessage({ data: { token: worker.messages[1].token, summary } });
  assert.equal(redraws, 1);
  status = "正在核查其他时刻";
  assert.equal(client.query(data,1,993.4), summary);
  assert.equal(status, "前后变化核查完成");
  assert.equal(oldWorker.terminated, true);
  data = inheritNavigationDataIdentity(data, {...data, quotation: '补充详情'});
  assert.equal(client.query(data,1,993.4), summary);
  assert.equal(workers.length, 2, '详情补齐不应重新创建 worker 或丢失结构导航缓存');
  assert.equal(worker.terminated, undefined);
  client.query(data,1,1000);
  const superseded = worker.messages.at(-1).token;
  client.query(data,1,1001);
  client.query(data,1,1000);
  const latest = worker.messages.at(-1).token;
  assert.notEqual(latest, superseded, 'A→B→A 必须重发，不可等待已取消的旧 A');
  worker.onmessage({ data: { token: superseded, cancelled: true } });
  const messageCount=worker.messages.length;
  assert.equal(client.query(data,1,1000),null);
  assert.equal(worker.messages.length,messageCount,'旧取消消息不得清除最新的待处理查询');
  worker.onmessage({ data: { token: latest, summary } });
  assert.equal(client.query(data,1,1000), summary);
  client.dispose();
});

test('再次双击取消观察且保留详情与年内时刻，再双击可重新观察', () => {
  const context = loadFunctions(['setObservedNode'], {
    settleStepReveal() {}, nodeChangeGroupFocus: {value:null},
    intraYearAnchorId: {value:406}, selectedId: {value:406},
    intraYearMoment: {value:983.2}, pinnedNodeChange: {value:{}}, refreshTemplate() {},
  });
  context.setObservedNode({id:406});
  assert.equal(context.observedNodeId(), null);
  assert.equal(context.intraYearAnchorId.value, null);
  assert.equal(context.selectedId.value, 406);
  assert.equal(context.intraYearMoment.value, 983.2);
  assert.equal(context.pinnedNodeChange.value, null);
  context.setObservedNode({id:406});
  assert.equal(context.observedNodeId(), 406);
});
