import assert from "node:assert/strict";
import test from "node:test";
import { collectMoveEdges, orderForMoveEdges, HIERARCHY_HEADER_LAYOUT, hierarchyAnimationShouldRun, captureReparentLayout, animateReparentLayout, nodeChangeIndicatorAriaLabel, nodeChangeIndicatorItems, nodeChangeIndicatorLayout, chineseCount, collapseRuns, joinYearUnder, orderRow, rowYearChanges, runTitle } from "../../src/layout/hierarchy_motion.js";

// ── diff_layout_order ──
await (async () => {
  const live = (id, children = []) => ({ id, title: String(id), children });

  const ghost = (id, tag = "移出", children = []) => ({ id: `ghost:${id}`, ghostOf: id, ghostTag: tag, isGhost: true, children });

  const group = (id, children) => ({ id, isVirtual: true, children });

  const ids = (node) => (node.children || []).map((child) => child.id);

  function sansiTree() {
    const sansiGhost = ghost(406, "撤", [
      ghost(407), ghost(408), ghost(409),
      ...Array.from({ length: 12 }, (_, i) => ghost(500 + i, "撤")),
    ]);
    return group("category", [group("财赋", [
      live(408), live(409), sansiGhost, live(600), live(601), live(407), live(602),
    ])]);
  }

  test("收集移出边：只配对真实节点也在树中的移出虚影", () => {
    const edges = collectMoveEdges(sansiTree());
    assert.deepEqual(edges.map(({ ghost: g, live: l }) => [g.id, l.id]), [
      ["ghost:407", 407], ["ghost:408", 408], ["ghost:409", 409],
    ]);
  });

  test("移出为根的机构按虚影顺序排到原机构附近，箭头不交叉且更短", () => {
    const input = sansiTree();
    const { root, stats } = orderForMoveEdges(input);
    const roots = ids(root.children[0]);
    // 三者紧挨在三司虚影左侧（具体先后可由根层或虚影层任一侧对齐）。
    assert.equal(roots[3], "ghost:406");
    assert.deepEqual(new Set(roots.slice(0, 3)), new Set([407, 408, 409]));
    assert.equal(stats.crossingsAfter, 0);
    assert.ok(stats.lengthAfter < stats.lengthBefore);
    // 不改动调用方的树数据。
    assert.deepEqual(ids(input.children[0]), [408, 409, "ghost:406", 600, 601, 407, 602]);
  });

  test("虚拟分组本身不参与重排，只重排其子节点", () => {
    const tree = group("category", [
      group("A", [live(1), ghost(2, "撤", [ghost(3)])]),
      group("B", [live(4), live(3)]),
    ]);
    const { root } = orderForMoveEdges(tree);
    assert.deepEqual(ids(root), ["A", "B"]);
  });

  test("没有移出边时原样返回", () => {
    const tree = group("category", [live(1), live(2)]);
    const result = orderForMoveEdges(tree);
    assert.equal(result.root, tree);
    assert.equal(result.stats, null);
  });

  test("偏移上限：不为一条边把节点挪过上限", () => {
    const tree = group("category", [group("g", [
      ghost(90, "撤", [ghost(1)]),
      ...Array.from({ length: 10 }, (_, i) => live(10 + i)),
      live(1),
    ])]);
    const { root } = orderForMoveEdges(tree, { maxShift: 3 });
    const order = ids(root.children[0]);
    assert.ok(order.indexOf(1) >= order.length - 1 - 3);
  });

  test("多个来源交错时消除交叉", () => {
    // A 下移出 1、2；B 下移出 3。新位置默认次序 3、2、1 会交叉。
    const tree = group("category", [group("g", [
      live(50, [ghost(1), ghost(2)]),
      live(60, [ghost(3)]),
      live(70, [live(3), live(2), live(1)]),
    ])]);
    const { stats } = orderForMoveEdges(tree);
    assert.equal(stats.crossingsBefore, 3);
    assert.equal(stats.crossingsAfter, 0);
    assert.ok(stats.lengthAfter <= stats.lengthBefore);
  });
})();

// ── hierarchy_animation ──
await (async () => {
  test("层级设置独立位于三个视图上方且彼此不重叠", () => {
    assert.ok(
      HIERARCHY_HEADER_LAYOUT.settingsY + HIERARCHY_HEADER_LAYOUT.settingsHeight
        < HIERARCHY_HEADER_LAYOUT.viewRowY,
    );
    assert.ok(
      HIERARCHY_HEADER_LAYOUT.spaceControlX + HIERARCHY_HEADER_LAYOUT.controlWidth
        + HIERARCHY_HEADER_LAYOUT.controlGap
        <= HIERARCHY_HEADER_LAYOUT.animationControlX,
    );
    assert.equal(
      HIERARCHY_HEADER_LAYOUT.animationControlX
        - HIERARCHY_HEADER_LAYOUT.spaceControlX,
      HIERARCHY_HEADER_LAYOUT.controlWidth + HIERARCHY_HEADER_LAYOUT.controlGap,
    );
    assert.equal(
      HIERARCHY_HEADER_LAYOUT.virtualNodeControlX
        - HIERARCHY_HEADER_LAYOUT.animationControlX,
      HIERARCHY_HEADER_LAYOUT.controlWidth + HIERARCHY_HEADER_LAYOUT.controlGap,
    );
    assert.equal(
      HIERARCHY_HEADER_LAYOUT.reparentControlX - HIERARCHY_HEADER_LAYOUT.virtualNodeControlX,
      HIERARCHY_HEADER_LAYOUT.controlWidth + HIERARCHY_HEADER_LAYOUT.controlGap,
    );
    assert.equal(HIERARCHY_HEADER_LAYOUT.reparentControlX + HIERARCHY_HEADER_LAYOUT.controlWidth, 1812.5);
  });

  test("层级动画只有显式开启且位于层级视图时运行", () => {
    assert.equal(hierarchyAnimationShouldRun({
      enabled: true, viewMode: "hierarchy", hasSvg: true,
    }), true);
    assert.equal(hierarchyAnimationShouldRun({
      enabled: false, viewMode: "hierarchy", hasSvg: true,
    }), false);
    assert.equal(hierarchyAnimationShouldRun({
      enabled: true, viewMode: "evolution", hasSvg: true,
    }), false);
    assert.equal(hierarchyAnimationShouldRun({
      enabled: true, viewMode: "hierarchy", hasSvg: false,
    }), false);
  });

  test("系统减少动态时始终使用即时切换", () => {
    assert.equal(hierarchyAnimationShouldRun({
      enabled: true,
      viewMode: "hierarchy",
      hasSvg: true,
      reduceMotion: true,
    }), false);
  });
})();

// ── hierarchy_reparent_motion ──
await (async () => {
  function matrix(e = 0, f = 0) {
    return { a: 1, b: 0, c: 0, d: 1, e, f,
      inverse() { return matrix(-this.e, -this.f); },
      multiply(other) { return matrix(this.e + other.e, this.f + other.f); },
    };
  }

  function node(id, x, { hidden = false, avatar = false } = {}) {
    const attributes = new Map([["transform", `translate(${x} 0)`]]);
    const styleValues = new Map();
    return {
      dataset: { entityId: id },
      style: { visibility: hidden ? "hidden" : "", getPropertyValue: (key) => styleValues.get(key) || "",
        getPropertyPriority: () => "", setProperty: (key, value) => styleValues.set(key, value), removeProperty: (key) => styleValues.delete(key) },
      closest: () => avatar ? {} : null,
      getScreenCTM: () => matrix(x), parentNode: { getScreenCTM: () => matrix() },
      getAttribute: (key) => attributes.get(key) ?? null,
      setAttribute: (key, value) => attributes.set(key, value), removeAttribute: (key) => attributes.delete(key),
    };
  }

  function scene(nodes, links = []) {
    let pending;
    return {
      ownerDocument: { defaultView: {
        requestAnimationFrame(callback) { pending = callback; return 1; },
        cancelAnimationFrame() { pending = null; },
      } },
      querySelectorAll: (selector) => selector === ".dynamic-tree-node" ? nodes : links,
      tick(time) { const callback = pending; pending = null; callback?.(time); },
    };
  }

  test("capture ignores hidden base nodes and drag copies, retaining virtual layout IDs", () => {
    const virtual = node(null, 40);
    virtual.dataset.layoutId = "group:root";
    const visible = node("1", 10);
    const frame = captureReparentLayout(scene([visible, node("1", 20, { hidden: true }), node("1", 30, { avatar: true }), virtual]));
    assert.equal(frame.size, 2);
    assert.equal(frame.get("1").node, visible);
    assert.equal(frame.get("group:root").matrix.e, 40);
  });

  test("real nodes move in order, then restore exact transforms and line styles", () => {
    const child = node("1", 100);
    const sibling = node("2", 200);
    const link = node(null, 0);
    link.dataset = { sourceEntityId: "2", targetEntityId: "1" };
    link.getTotalLength = () => 50;
    link.style.setProperty("stroke-dasharray", "4 2");
    const svg = scene([child, sibling], [link]);
    const before = new Map([["1", { matrix: matrix(10) }], ["2", { matrix: matrix(20) }]]);
    let finished = 0;
    const cleanup = animateReparentLayout(svg, before, { childId: 1, onFinish: () => finished++ });
    svg.tick(0);
    svg.tick(240);
    assert.equal(child.getAttribute("transform"), "matrix(1 0 0 1 10 0)");
    assert.equal(sibling.getAttribute("transform"), "matrix(1 0 0 1 200 0)");
    svg.tick(500);
    assert.equal(child.getAttribute("transform"), "matrix(1 0 0 1 100 0)");
    assert.equal(link.style.getPropertyValue("opacity"), "0");
    svg.tick(680);
    assert.equal(child.getAttribute("transform"), "translate(100 0)");
    assert.equal(link.style.getPropertyValue("stroke-dasharray"), "4 2");
    assert.equal(link.style.getPropertyValue("opacity"), "");
    assert.equal(finished, 1);
    cleanup();
    assert.equal(finished, 1);
  });

  test("cancellation restores state and never reports successful completion", () => {
    const child = node("1", 100);
    const svg = scene([child]);
    let finished = false;
    const cleanup = animateReparentLayout(svg, new Map([["1", { matrix: matrix(5) }]]), { childId: 1, onFinish: () => { finished = true; } });
    cleanup();
    svg.tick(1000);
    assert.equal(child.getAttribute("transform"), "translate(100 0)");
    assert.equal(finished, false);
  });

  test("descendants move with the child and newly expanded nodes wait until arrival", () => {
    const child = node("1", 100);
    const descendant = node("3", 150);
    const expanded = node("4", 180);
    expanded.style.setProperty("opacity", "0.65");
    const svg = scene([child, descendant, expanded]);
    const before = new Map([["1", { matrix: matrix(10) }], ["3", { matrix: matrix(15) }]]);
    animateReparentLayout(svg, before, { childId: "1", movingIds: [1, 3] });
    assert.equal(expanded.style.getPropertyValue("opacity"), "0");
    svg.tick(0);
    svg.tick(240);
    assert.equal(descendant.getAttribute("transform"), "matrix(1 0 0 1 15 0)");
    svg.tick(500);
    assert.equal(descendant.getAttribute("transform"), "matrix(1 0 0 1 150 0)");
    assert.equal(expanded.style.getPropertyValue("opacity"), "0");
    svg.tick(590);
    assert.ok(Number(expanded.style.getPropertyValue("opacity")) > 0);
    assert.ok(Number(expanded.style.getPropertyValue("opacity")) < 0.65);
    svg.tick(680);
    assert.equal(expanded.style.getPropertyValue("opacity"), "0.65");
  });
})();

// ── node_change_indicator ──
await (async () => {
  test("节点变化标记只保留过去和未来，不显示同年数量", () => {
    const summary = {
      past: { year: 1070, distance: 10 },
      current: { year: 1080, count: 3 },
      future: { year: 1095, distance: 15 },
    };
    assert.deepEqual(nodeChangeIndicatorItems(summary).map(({ kind, label }) => ({ kind, label })), [
      { kind: "past", label: "-10" },
      { kind: "future", label: "+15" },
    ]);
    assert.equal(nodeChangeIndicatorItems({ current: summary.current }).length, 0);
    assert.equal(
      nodeChangeIndicatorAriaLabel("三司", summary),
      "三司前后结构变化：最近过去结构变化在1070年，相距10年；最近未来结构变化在1095年，相距15年",
    );
    assert.equal(
      nodeChangeIndicatorItems(summary)[0].title,
      "最近过去变化：1070年（距今10年）；点击跳转到该年并展开变化",
    );
  });

  test("左右标记使用统一尺寸圆气泡并保持可读字号空间", () => {
    const layout = nodeChangeIndicatorLayout([
      { kind: "past", label: "-2" },
      { kind: "future", label: "+120" },
    ]);
    assert.equal(layout.items[0].radius, 9.5);
    assert.equal(layout.items[1].radius, layout.items[0].radius);
    assert.equal(
      layout.items[1].centerX - layout.items[1].radius
        - (layout.items[0].centerX + layout.items[0].radius),
      4,
    );
    assert.equal(layout.height, 19);
    assert.equal(layout.items[0].centerY, layout.items[1].centerY);
    assert.equal(layout.width, layout.items[1].centerX + layout.items[1].radius);
  });

  test("同年剩余月份仍显示可点的前后圆圈，并提示具体月日", () => {
    const items = nodeChangeIndicatorItems({
      past: { year: 993, distance: 0, label: "五月二十一日" },
      future: { year: 993, distance: 0, label: "十月" },
    });
    assert.deepEqual(items.map((item) => item.label), ["←", "→"]);
    assert.ok(items[1].title.includes("993年十月"));
  });
})();

// ── row_collapse ──
await (async () => {
  test("中文计数", () => {
    assert.equal(chineseCount(4), "四");
    assert.equal(chineseCount(10), "十");
    assert.equal(chineseCount(18), "十八");
    assert.equal(chineseCount(37), "三十七");
    assert.equal(chineseCount(105), "一百零五");
    assert.equal(chineseCount(118), "一百一十八");
    assert.equal(runTitle("内剥马务", 4), "内剥马务等四");
    assert.equal(runTitle("祗候库", 1), "祗候库");
  });

  test("连续三个及以上的无事段合成一格，一两个照常画出，次序不变", () => {
    const nodes = [1, 2, 3, 4, 5, 6, 7, 8].map((id) => ({ id }));
    const kept = new Set([4, 7]);
    const result = collapseRuns(nodes, (node) => kept.has(node.id), { parentKey: "p" });
    assert.deepEqual(result.map((item) => (item.isRun ? `run:${item.members.map((m) => m.id).join(",")}` : item.id)),
      ["run:1,2,3", 4, 5, 6, 7, 8]);
    assert.equal(result[0].key, "p|1");
  });

  test("已点开的段就地铺回", () => {
    const nodes = [1, 2, 3, 4].map((id) => ({ id }));
    const result = collapseRuns(nodes, () => false, { parentKey: "p", isOpen: (key) => key === "p|1" });
    assert.deepEqual(result.map((item) => item.id), [1, 2, 3, 4]);
  });

  test("变化单字：新置、改名、罢、改隶、编制，并沿上级链标“下”", () => {
    const parents = new Map([[11, [10]], [10, [1]], [12, [10]], [20, [2]], [31, [3]]]);
    const timeline = new Map([
      [11, [{ year: 1070, kinds: ["appear"] }]],
      [12, [{ year: 1069, kinds: ["appear"] }, { year: 1070, kinds: ["staffAdded"] }]],
      [13, [{ year: 1070, kinds: ["disappear"], parentsFrom: [10] }]],
      [20, [{ year: 1070, kinds: ["reparent"], parentsFrom: [3] }]],
      [31, [{ year: 1070, kinds: ["appear"] }]],
      [30, [{ year: 1070, kinds: ["disappear"], parentsFrom: [3] }]],
    ]);
    const { chars, disappeared } = rowYearChanges(timeline, 1070, {
      renamedFrom: new Map([[31, 30]]),
      parentsOf: (id) => parents.get(id) || [],
    });
    assert.deepEqual(chars.get(11), ["置"]);
    assert.deepEqual(chars.get(12), ["编"]);
    assert.deepEqual(chars.get(13), ["罢"]);
    assert.deepEqual(chars.get(20), ["隶"]);
    assert.deepEqual(chars.get(31), ["名"]);
    assert.equal(chars.has(30), false, "改名换下的旧名不记罢");
    assert.deepEqual(chars.get(10), ["下"]);
    assert.deepEqual(chars.get(1), ["下"]);
    assert.deepEqual(chars.get(2), ["下"], "改入的新上级");
    assert.deepEqual(chars.get(3), ["下"], "改出的原上级与改名所在上级");
    assert.deepEqual(disappeared, [{ id: 13, parentsFrom: [10] }]);
  });

  test("合并格不跨确定性分段", () => {
    const nodes = [1, 2, 3, 4, 5, 6].map((id) => ({ id, state: id <= 3 ? "certain" : "weak" }));
    const result = collapseRuns(nodes, () => false, { parentKey: "p", groupOf: (node) => node.state });
    assert.deepEqual(result.map((item) => item.members.map((m) => m.id)), [[1, 2, 3], [4, 5, 6]]);
  });

  test("归入年份：取最后一次新置或改隶入该上级的年份", () => {
    const changes = [
      { year: 994, kinds: ["reparent"], parentsTo: [7] },
      { year: 1010, kinds: ["reparent"], parentsTo: [8] },
      { year: 1014, kinds: ["reparent"], parentsTo: [7] },
      { year: 1020, kinds: ["staffAdded"] },
    ];
    assert.equal(joinYearUnder(changes, 7, 1000), 994);
    assert.equal(joinYearUnder(changes, 7, 1081), 1014);
    assert.equal(joinYearUnder([], 7, 1081), -Infinity);
    assert.equal(joinYearUnder([{ year: 1003, kinds: ["appear"], parentsTo: [] }], null, 1081), 1003);
  });

  test("同级排序：确定性分段在前，段内按归入先后，平局保持原次序", () => {
    const nodes = [
      { id: 1, state: "weak", join: 990 }, { id: 2, state: "certain", join: 1003 },
      { id: 3, state: "certain", join: 994 }, { id: 4, state: "presumed", join: 994 },
      { id: 5, state: "certain", join: 994 },
    ];
    const ordered = orderRow(nodes, { stateOf: (node) => node.state, joinOf: (node) => node.join });
    assert.deepEqual(ordered.map((node) => node.id), [3, 5, 2, 4, 1]);
  });

  test("同级排序：段内无变化的排在前面，确保每段只合成一格", () => {
    const nodes = [
      { id: 1, join: 994 }, { id: 2, join: 994, changed: true }, { id: 3, join: 1003 }, { id: 4, join: 1081, changed: true },
    ];
    const ordered = orderRow(nodes, { stateOf: () => "certain", joinOf: (node) => node.join, isKept: (node) => node.changed });
    assert.deepEqual(ordered.map((node) => node.id), [1, 3, 2, 4]);
  });
})();
