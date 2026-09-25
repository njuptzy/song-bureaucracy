import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";

// Execute the actual canvas orchestration with small data/DOM-independent doubles.
const canvas = readFileSync(new URL("../components/DesignTemplateCanvas.vue", import.meta.url), "utf8");
function loadFunctions(names, state) {
  const context = vm.createContext(state);
  for (const name of names) {
    const source = canvas.match(new RegExp(`function ${name}\\([^]*?\\n}`))?.[0];
    assert.ok(source, `Missing canvas function ${name}`);
    vm.runInContext(source, context);
  }
  return context;
}

test("只有观察对象虚影获得圆圈，普通撤销虚影不增加布局占位", () => {
  const context = loadFunctions(["nodeStructuralChangeSummary"], {
    timelineSelectionActive: { value: true }, selectedRange: { value: [984, 984] },
    observedEntityId: () => 1,
    entityNodeChangeSummary: (id, year) => ({ id, year, future: { year: 993 } }),
  });
  assert.equal(context.nodeStructuralChangeSummary({ data: { isGhost: true, ghostOf: 2 } }), null);
  assert.equal(context.nodeStructuralChangeSummary({ data: { isGhost: true, ghostOf: 1 } }).future.year, 993);
});

test("圆圈跳转保留观察对象，落在首个变化分段后才揭示和重绘", () => {
  for (const changedAt of [0, 1]) {
    const changes = [];
    const context = loadFunctions(["jumpToNodeChange"], {
      settleStepReveal: () => {}, pinnedNodeChange: { value: null },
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

test("有其他结构变化时也展开观察虚影，并合并原有展开路径", () => {
  const entityMap = new Map([[1, { id: 1, title: "观察机构" }], [2, { id: 2, title: "原上级" }]]);
  const context = loadFunctions(["applyStepReveal", "revealObservedGhost"], {
    stepRevealBase: null, captureHierarchyExpansion: () => ({}),
    currentStepChangeInfo: () => ({ changes: { appeared: [3] } }),
    hasFocusChanges: () => true, stepReveal: { value: null },
    revealStepChanges: () => {},
    currentSnapshot: { value: {} },
    observedGhostPlacement: () => ({ id: 1, parent: 2 }), entityMap,
    expandedHierarchyPath: [7], expandedInstitutionGroupIds: ["old"], expandedSubordinateGroupIds: ["old-child"],
    selectedCategory: { value: "中央机构" }, collapsedHierarchyIds: new Set(["category:中央机构"]),
    focusHierarchyContext: () => {
      context.expandedHierarchyPath = [8];
      context.expandedInstitutionGroupIds = ["ghost-group"];
      context.expandedSubordinateGroupIds = ["ancestor-group"];
    },
    subordinateGroupFor: () => "原分组", subordinateGroupId: () => "ghost-subgroup",
  });
  context.applyStepReveal();
  assert.deepEqual([...context.expandedHierarchyPath], [7, 8, 2]);
  assert.deepEqual([...context.expandedInstitutionGroupIds], ["old", "ghost-group"]);
  assert.deepEqual([...context.expandedSubordinateGroupIds], ["old-child", "ancestor-group", "ghost-subgroup"]);
  assert.equal(context.collapsedHierarchyIds.size, 0);
  assert.equal(context.hierarchyPanFocusId, "ghost:1");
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
  const entityMap = new Map([[1, { id: 1, group: "观察组" }], [2, { id: 2, group: "其他组" }]]);
  const context = loadFunctions(["categoryForestData"], {
    hierarchyRootEntities: () => [entityMap.get(2)], compareInstitutionIds: (a, b) => a - b,
    currentGhostPlan: { rootGhosts: new Map([[1, "已撤"]]) }, entityMap,
    entityCategory: () => "中央机构", entityInstitutionGroup: (entity) => entity.group,
    institutionGroupId: (_, group) => group,
    expandedInstitutionGroupIds: ["观察组"], lastExpandedInstitutionGroupId: "观察组",
    collapsedHierarchyIds: new Set(), showVirtualNodes: { value: true }, institutionGroupNames: {},
    ghostTreeNode: (id, tag) => ({ id, tag }), hierarchyTreeData: (id) => ({ id }), hierarchySubtreeIds: (id) => [id],
    buildInstitutionGroupNodes: ({ rootIds, expandedGroupIds, treeForRoot }) => rootIds
      .filter((id) => expandedGroupIds.includes(entityMap.get(id).group))
      .map((id) => ({ memberEntityIds: [id], children: [treeForRoot(id, 2)] })),
  });
  const forest = context.categoryForestData("中央机构");
  assert.deepEqual([...context.expandedInstitutionGroupIds], ["观察组"]);
  assert.equal(forest.children[0].children[0].tag, "已撤");
});
