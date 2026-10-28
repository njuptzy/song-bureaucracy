import assert from "node:assert/strict";
import test from "node:test";

import {
  CANVAS_STATE_STORAGE_KEY,
  readCanvasState,
  sanitizeCanvasState,
  writeCanvasState,
} from "./canvas_state.js";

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
    viewMode: "evolution",
    evolutionMode: "compare",
    evolutionEntityIds: [174, 201],
    selectedEvolutionItem: { kind: "timepoint", id: 91 },
    evolutionLanePage: 2,
    selectedRange: [1080, 1090],
    timelineSelectionActive: true,
    selectedId: 174,
    compositionFocusId: 174,
    selectedCategory: "中央机构",
    spaceAwareExpansion: false,
    showVirtualNodes: false,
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

test("恢复关系选择时不恢复旧版误生成的时间范围框选", () => {
  assert.deepEqual(sanitizeCanvasState({
    selectedEvolutionItem: { kind: "relation", id: 91 },
    selectedRange: [1115, 1121],
    timelineSelectionActive: true,
  }), {
    selectedEvolutionItem: { kind: "relation", id: 91 },
    selectedRange: [1115, 1121],
    timelineSelectionActive: false,
  });
});

test("恢复前会过滤未知字段并规范非法取值", () => {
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
    evolutionMode: "compare",
    evolutionEntityIds: [1, 2, 3, 4],
    evolutionLanePage: 1,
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

test("粗分类时间线的选中记录与右栏面板随刷新保留", () => {
  const storage = memoryStorage();
  assert.equal(writeCanvasState({
    viewMode: "evolution",
    selectedId: 406,
    selectedEvolutionItem: { kind: "timepoint", id: 6527, timeline_event_id: 6527 },
    recordDetailsOpen: true,
    pendingOpen: false,
  }, storage), true);
  assert.deepEqual(readCanvasState(storage), {
    viewMode: "evolution",
    selectedId: 406,
    selectedEvolutionItem: { kind: "timepoint", id: 6527, timeline_event_id: 6527 },
    recordDetailsOpen: true,
    pendingOpen: false,
  });
});

test("非布尔的面板开关与非法 V 主键不会写进状态", () => {
  assert.deepEqual(sanitizeCanvasState({
    selectedEvolutionItem: { kind: "timepoint", id: 6527, timeline_event_id: "abc" },
    recordDetailsOpen: "yes",
  }), { selectedEvolutionItem: { kind: "timepoint", id: 6527 } });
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
