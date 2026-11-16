import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { hierarchy, tree } from "d3";
import { layoutHierarchy, anchorBranchToGroup, buildHierarchyEdgeIndex, fitRangeShift, focusPanToCenter, hierarchyNodeGap, hierarchyCardSeparation, hierarchyPanBounds, hierarchyPackingBranches, horizontalRangesFit, institutionGroupCenterX, isHorizontalWheelGesture, nextHierarchyLayerY, packHorizontalRanges, panFromScrollbarOffset, panScrollbarGeometry, pushOverlappingBranches, pushOverlappingRanges, relativeAffineMatrix, subordinateGroupAncestorId, virtualBusRange, virtualBusY } from "../../src/layout/hierarchy_layout.js";

// ── hierarchy ──
await (async () => {
  const fixtures = JSON.parse(readFileSync(new URL('../../src/layout/fixtures/hierarchy-baseline.json', import.meta.url), 'utf8'));

  for (const fixture of fixtures.cases) {
    test(`preserves pre-refactor geometry: ${fixture.name}`, () => {
      const forest = structuredClone(fixture.forest);
      const result = layoutHierarchy(hierarchy(forest), {
        ...fixture.options, compositionGeometries: new Map(fixture.compositions),
        indicatorLayouts: new Map(fixture.indicators),
      });
      const { contentLeft, contentRight, contentWidth, viewportWidth, contentHeight, viewportHeight,
        minPan, maxPan, minPanY, maxPanY } = result;
      assert.deepEqual({
        nodes: [...result.nodeLayout].map(([node, layout]) => ({ id: node.data.id, ...layout })),
        links: result.hierarchyNodes.flatMap(node => result.linksFromNode(node).map(link => ({ from: node.data.id, ...link }))),
        bounds: { contentLeft, contentRight, contentWidth, viewportWidth, contentHeight, viewportHeight,
          minPan, maxPan, minPanY, maxPanY },
      }, fixture.expected);
      assert.deepEqual(forest, fixture.forest, 'layout must not change entity data or historical relationships');
    });
  }

  test('virtual grouping lines retain true ancestor evidence and folded runs are not entities', () => {
    const fixture = fixtures.cases[0];
    const result = layoutHierarchy(hierarchy(fixture.forest), {
      ...fixture.options, compositionGeometries: new Map(fixture.compositions), indicatorLayouts: new Map(fixture.indicators),
    });
    const byId = new Map(result.hierarchyNodes.map(node => [node.data.id, node]));
    assert.deepEqual(result.linksFromNode(byId.get('category:test')), []);
    const groupLinks = result.linksFromNode(byId.get('v1'));
    assert.deepEqual(groupLinks.filter(link => link.relation).map(link => link.relation), [{ sourceId: 1, targetId: 3 }]);
    assert.equal(groupLinks.length, 4, 'close control has no relationship edge');
    const firstGroup = result.linksFromNode(byId.get('g1'));
    assert.ok(firstGroup.every(link => link.style === 'group-bracket'));
  });
})();

// ── hierarchy_layout ──
await (async () => {
  test('非对称编制卡跨子树轮廓避让不受D3参数顺序影响', () => {
    for (const width of [70, 240, 520]) {
      const root = hierarchy({id: 0, children: [
        {id: 1, children: [{id: 2}, {id: 3, right: width}]},
        {id: 4, children: [{id: 5, right: 130}, {id: 6}]},
      ]});
      const left = () => 17;
      const right = node => node.data.right || 17;
      const separation = hierarchyCardSeparation(root, left, right);
      const nodes = new Map(root.descendants().map(node => [node.data.id, node]));
      assert.equal(separation(nodes.get(3), nodes.get(5)), separation(nodes.get(5), nodes.get(3)));
      tree().nodeSize([52, 150]).separation(separation)(root);
      const leaves = root.leaves();
      for (let i = 1; i < leaves.length; i++) {
        const a = leaves[i - 1], b = leaves[i];
        assert.ok(b.x - left(b) - (a.x + right(a)) >= hierarchyNodeGap(a, b) - 1e-8,
          `width=${width}, ${a.data.id}→${b.data.id} 卡片必须完整避让`);
      }
    }
  });

  test("层级边按上级建立索引并缓存子树，避免每个节点扫描全部关系", () => {
    const edges = [
      { parent: 1, child: 2 },
      { parent: 1, child: 3 },
      { parent: 2, child: 4 },
      { parent: 4, child: 1 },
    ];
    const index = buildHierarchyEdgeIndex(edges);

    assert.deepEqual(index.childrenFor(1), edges.slice(0, 2));
    assert.deepEqual(index.childrenFor(99), []);
    assert.deepEqual(index.subtreeIds(1), [1, 2, 3, 4]);
    assert.equal(index.subtreeIds(1), index.subtreeIds(1));
  });

  test("展开的大机构锚定在所属制度组正下方", () => {
    const branchCenter = anchorBranchToGroup(620, 300, 650);
    assert.equal(branchCenter + 650 - 300, 620);
  });

  test("虚拟分组总线同时覆盖来源节点和全部目标节点", () => {
    assert.deepEqual(virtualBusRange(620, [970]), [620, 970]);
    assert.deepEqual(virtualBusRange(970, [620, 760]), [620, 970]);
  });

  test("制度组标题居中对齐下级连接点，单个下级垂直连接且不受收起按钮影响", () => {
    for (const xs of [[160], [160, 212, 420], [160, 212, 264, 316]]) {
      const children = xs.map((x, index) => ({ data: { id: index, isRun: index === 0 } }));
      const close = { data: { isRunClose: true } };
      const group = { data: { isInstitutionGroup: true }, children: [...children, close] };
      const layouts = new Map([
        [group, { x: 900 }], [close, { x: 1500 }],
        ...children.map((child, i) => [child, { x: xs[i] }]),
      ]);
      const center = institutionGroupCenterX(group, layouts);
      const [left, right] = virtualBusRange(center, xs);
      assert.equal(center - left, right - center, "连接点到总线两端距离一致");
      assert.equal(left, xs[0], "总线不因原标题位置而多出长尾");
      assert.equal(right, xs.at(-1));
      assert.deepEqual(children.map(child => layouts.get(child).x), xs, "机构位置不变");
    }
  });

  test("空制度组保留初始位置", () => {
    const group = { data: { isInstitutionGroup: true } };
    assert.equal(institutionGroupCenterX(group, new Map([[group, { x: 420 }]])), 420);
  });

  test("居中标题参与碰撞避让，整组移动后仍与机构正中对齐", () => {
    const groups = [[100, 180, 300], [360]].map((xs, index) => ({
      data: { id: index, isInstitutionGroup: true },
      children: xs.map(x => ({ data: {}, x })),
    }));
    const layouts = new Map(groups.flatMap(group => [
      [group, { x: 900, width: 300, top: 0, bottom: 30 }],
      ...group.children.map(child => [child, { x: child.x, width: 34, top: 60, bottom: 200 }]),
    ]));
    for (const group of groups) layouts.get(group).x = institutionGroupCenterX(group, layouts);
    const packed = pushOverlappingBranches(groups.map(group => ({
      id: group.data.id,
      bounds: [group, ...group.children].map(node => {
        const layout = layouts.get(node);
        return { ...layout, left: layout.x - layout.width / 2, right: layout.x + layout.width / 2 };
      }),
    })), 24);
    assert.ok(packed[1].offset > 0, "即使机构不碰撞，宽标题也需要避让");
    for (const [index, group] of groups.entries()) {
      for (const node of [group, ...group.children]) layouts.get(node).x += packed[index].offset;
      assert.equal(layouts.get(group).x, institutionGroupCenterX(group, layouts));
    }
    const [a, b] = groups.map(group => layouts.get(group));
    assert.ok((b.x - b.width / 2) - (a.x + a.width / 2) >= 24);
  });

  test("公共总线和制度组子树总线使用不同高度", () => {
    const commonBusY = virtualBusY(100, 200, 0);
    const branchBusY = virtualBusY(200, 300, 1);
    assert.equal(commonBusY, 132);
    assert.equal(branchBusY, 250);
    assert.ok(commonBusY < branchBusY);
  });

  test("制度组总线位于父子节点之间，不压到首层节点顶部", () => {
    const busY = virtualBusY(57, 103, 1);
    assert.equal(busY, 80);
    assert.ok(busY - 57 >= 12);
    assert.ok(103 - busY >= 12);
  });

  test("下属虚拟组紧排：组节点按兄弟间距，不同组的下级机构留出分区边界", () => {
    const parent = { data: { id: 406 } };
    const groupA = {
      data: { id: "subordinate-group:406:a", isSubordinateGroup: true },
      parent,
    };
    const groupB = {
      data: { id: "subordinate-group:406:b", isSubordinateGroup: true },
      parent,
    };
    const childA1 = { data: { id: 1 }, parent: groupA };
    const childA2 = { data: { id: 2 }, parent: groupA };
    const childB = { data: { id: 3 }, parent: groupB };

    assert.equal(subordinateGroupAncestorId(childA1), groupA.data.id);
    assert.equal(hierarchyNodeGap(childA1, childA2), 18);
    assert.equal(hierarchyNodeGap(childA2, childB), 30);
    assert.equal(hierarchyNodeGap(groupA, groupB), 18);
  });

  test("没有下属虚拟组时沿用原有不同父节点间距", () => {
    const leftParent = { data: { id: "left" } };
    const rightParent = { data: { id: "right" } };
    assert.equal(hierarchyNodeGap(
      { data: { id: 1 }, parent: leftParent },
      { data: { id: 2 }, parent: rightParent },
    ), 30);
  });

  test("下级子树利用可用宽度，不在左侧裁断后留下右侧空白", () => {
    assert.equal(fitRangeShift(380, 1280, 500, 1810), 120);
    assert.equal(fitRangeShift(620, 1920, 500, 1810), -110);
    assert.equal(fitRangeShift(620, 1280, 500, 1810), 0);
  });

  test("空间展开总宽可放下但偏出右侧时整体左移，不能把平移锁在零位", () => {
    const bounds = hierarchyPanBounds(1000, 1950, 500, 1830);

    assert.deepEqual(bounds, { minPan: -120, maxPan: -120 });
    assert.equal(1950 + bounds.minPan, 1830);
    assert.ok(1000 + bounds.minPan >= 500);
    const scrollbar = panScrollbarGeometry({
      viewportSize: 1330,
      contentSize: 950,
      ...bounds,
      currentPan: bounds.minPan,
    });
    assert.equal(scrollbar.enabled, false);
  });

  test("空间展开总宽可放下但偏出左侧时只补足左侧缺口", () => {
    const bounds = hierarchyPanBounds(380, 1280, 500, 1830);

    assert.deepEqual(bounds, { minPan: 120, maxPan: 120 });
    assert.equal(380 + bounds.maxPan, 500);
    assert.ok(1280 + bounds.maxPan <= 1830);
  });

  test("内容刚好等于视口宽度时仍纠正整体偏移", () => {
    const bounds = hierarchyPanBounds(620, 1950, 500, 1830);

    assert.deepEqual(bounds, { minPan: -120, maxPan: -120 });
    assert.deepEqual([620 + bounds.minPan, 1950 + bounds.minPan], [500, 1830]);
  });

  test("已经完整可见的内容保留原位置，不强行居中", () => {
    assert.deepEqual(hierarchyPanBounds(620, 1280, 500, 1830), {
      minPan: 0,
      maxPan: 0,
    });
  });

  test("多个分支向右避让后统一纠偏，保留分支宽度和相邻间距", () => {
    const branches = pushOverlappingRanges([
      { id: "left", left: 900, right: 1200 },
      { id: "middle", left: 1160, right: 1660 },
      { id: "right", left: 1620, right: 1820 },
    ], 24);
    assert.ok(branches.at(-1).right > 1830);
    assert.ok(branches.at(-1).right - branches[0].left < 1330);
    const bounds = hierarchyPanBounds(branches[0].left, branches.at(-1).right, 500, 1830);
    assert.equal(bounds.minPan, bounds.maxPan);
    const visible = branches.map((branch) => ({
      ...branch,
      left: branch.left + bounds.minPan,
      right: branch.right + bounds.minPan,
    }));

    assert.ok(horizontalRangesFit(visible, 500, 1830, 24));
    assert.equal(visible.at(-1).right, 1830);
    for (const [index, branch] of visible.entries()) {
      assert.equal(branch.right - branch.left, branches[index].right - branches[index].left);
      if (index === 0) continue;
      assert.equal(branch.left - visible[index - 1].right,
        branches[index].left - branches[index - 1].right);
      assert.equal(branch.left - visible[0].left, branches[index].left - branches[0].left);
    }
  });

  test("超宽内容保留双向平移范围，滚条两端分别抵达内容首尾", () => {
    const bounds = hierarchyPanBounds(300, 2230, 500, 1830);
    assert.deepEqual(bounds, { minPan: -400, maxPan: 200 });
    const scrollbar = panScrollbarGeometry({
      viewportSize: 1330,
      contentSize: 1930,
      ...bounds,
      currentPan: 0,
    });
    assert.equal(scrollbar.enabled, true);
    assert.ok(scrollbar.thumbTravel > 0);
    const leftPan = panFromScrollbarOffset(0, scrollbar.thumbTravel, bounds.minPan, bounds.maxPan);
    const rightPan = panFromScrollbarOffset(
      scrollbar.thumbTravel, scrollbar.thumbTravel, bounds.minPan, bounds.maxPan,
    );

    assert.equal(300 + leftPan, 500);
    assert.equal(2230 + rightPan, 1830);
  });

  test("纵向使用相同纠偏规则，短内容偏出下缘时向上移回，超高内容保留滚动", () => {
    assert.deepEqual(hierarchyPanBounds(260, 970, 130, 850), {
      minPan: -120,
      maxPan: -120,
    });
    assert.deepEqual(hierarchyPanBounds(80, 1100, 130, 850), {
      minPan: -250,
      maxPan: 50,
    });
  });

  test("左右分类分支互不重叠且位于视口内时可同时展示", () => {
    assert.equal(horizontalRangesFit([
      { left: 520, right: 760 },
      { left: 1460, right: 1780 },
    ], 500, 1830), true);
    assert.equal(horizontalRangesFit([
      { left: 520, right: 960 },
      { left: 940, right: 1320 },
    ], 500, 1830), false);
    assert.equal(horizontalRangesFit([
      { left: 420, right: 760 },
    ], 500, 1830), false);
  });

  test("多个展开分支按原顺序排开且保留完整宽度", () => {
    const packed = packHorizontalRanges([
      { id: "left", left: 420, right: 1220 },
      { id: "right", left: 900, right: 1700 },
    ], 24);
    assert.equal(packed[0].right - packed[0].left, 800);
    assert.equal(packed[1].right - packed[1].left, 800);
    assert.equal(packed[1].left - packed[0].right, 24);
    assert.equal(packed[1].right - packed[0].left, 1624);
  });

  test("关闭虚拟节点后按真实根机构分支执行碰撞打包", () => {
    const category = { data: { isVirtual: true } };
    const group = { data: { isVirtual: true, isInstitutionGroup: true } };
    const rootA = { data: { id: 1, isVirtual: false } };
    const rootB = { data: { id: 2, isVirtual: false } };

    assert.deepEqual(hierarchyPackingBranches([group, category], true), [group]);
    assert.deepEqual(hierarchyPackingBranches([rootA, rootB], false), [rootA, rootB]);
    assert.deepEqual(hierarchyPackingBranches([rootA, rootB], true), []);
  });

  test("关闭虚拟节点后真实父子签条按实际边界留出纵向间隙", () => {
    const parentCenterY = 250;
    const parentBottomOffset = 180;
    const childTopOffset = -63;
    const childCenterY = nextHierarchyLayerY(
      parentCenterY,
      parentBottomOffset,
      childTopOffset,
      24,
    );

    assert.equal(childCenterY, 517);
    assert.equal((childCenterY + childTopOffset) - (parentCenterY + parentBottomOffset), 24);
  });

  test("重叠范围向同一方向整体平移，后续范围保持相对位置", () => {
    const shifted = pushOverlappingRanges([
      { id: "left", left: 0, right: 100 },
      { id: "middle", left: 80, right: 180 },
      { id: "right", left: 220, right: 320 },
    ], 24);
    assert.deepEqual(shifted.map(({ id, left, right, offset }) => ({ id, left, right, offset })), [
      { id: "left", left: 0, right: 100, offset: 0 },
      { id: "middle", left: 124, right: 224, offset: 44 },
      { id: "right", left: 264, right: 364, offset: 44 },
    ]);
    assert.equal(shifted[2].left - shifted[1].left, 140);
  });

  test("深层单侧伸出不占满整组高度，相邻浅分支只补足同层间距", () => {
    const branches = [
      { id: "deep", bounds: [
        { left: -20, right: 20, top: 0, bottom: 20 },
        { left: -100, right: 100, top: 40, bottom: 70 },
        { left: -20, right: 210, top: 100, bottom: 140 },
      ] },
      { id: "shallow", bounds: [
        { left: 130, right: 170, top: 0, bottom: 20 },
        { left: 120, right: 300, top: 40, bottom: 70 },
      ] },
    ];
    const shifted = pushOverlappingBranches(branches, 24);
    assert.deepEqual(shifted.map((branch) => branch.offset), [0, 4]);
    const rectangular = pushOverlappingRanges([
      { left: -100, right: 210 }, { left: 120, right: 300 },
    ], 24);
    assert.equal(rectangular[1].offset - shifted[1].offset, 110);
  });

  test("纵向没有交集时不因水平范围重合而推开", () => {
    const shifted = pushOverlappingBranches([
      { id: "upper", bounds: [{ left: 0, right: 100, top: 0, bottom: 20 }] },
      { id: "lower", bounds: [{ left: 0, right: 100, top: 40, bottom: 60 }] },
    ], 24);
    assert.deepEqual(shifted.map((branch) => branch.offset), [0, 0]);
  });

  test("两侧深层都有内容时保留真实轮廓间距", () => {
    const shifted = pushOverlappingBranches([
      { id: "left", bounds: [
        { left: 0, right: 100, top: 0, bottom: 30 },
        { left: 0, right: 200, top: 80, bottom: 100 },
      ] },
      { id: "right", bounds: [
        { left: 130, right: 180, top: 0, bottom: 30 },
        { left: 150, right: 260, top: 80, bottom: 100 },
      ] },
    ], 24);
    assert.deepEqual(shifted.map((branch) => branch.offset), [0, 74]);
  });

  test("中间浅分支不会遮蔽更左侧深分支的占位", () => {
    const shifted = pushOverlappingBranches([
      { id: "deep-left", bounds: [{ left: 0, right: 300, top: 100, bottom: 150 }] },
      { id: "shallow-middle", bounds: [{ left: 350, right: 400, top: 0, bottom: 30 }] },
      { id: "deep-right", bounds: [{ left: 250, right: 330, top: 100, bottom: 150 }] },
    ], 24);
    assert.deepEqual(shifted.map((branch) => branch.offset), [0, 0, 74]);
  });

  test("二维避让仍让右侧全部分支继承累计位移，不改分支内部坐标", () => {
    const branches = [
      { id: "left", bounds: [{ left: 0, right: 100, top: 0, bottom: 30 }] },
      { id: "middle", bounds: [{ left: 80, right: 180, top: 0, bottom: 30 }] },
      { id: "right", bounds: [{ left: 220, right: 320, top: 0, bottom: 30 }] },
      { id: "lower-right", bounds: [{ left: 360, right: 460, top: 100, bottom: 130 }] },
    ];
    const shifted = pushOverlappingBranches(branches, 24);
    assert.deepEqual(shifted.map((branch) => branch.offset), [0, 44, 44, 44]);
    for (const [index, branch] of shifted.entries()) {
      assert.deepEqual(branch.bounds, branches[index].bounds);
    }
    assert.equal(
      shifted[2].bounds[0].left + shifted[2].offset
        - shifted[1].bounds[0].left - shifted[1].offset,
      140,
    );
  });

  test("展开宽详情按实际高度阻挡相邻分支，不依赖节点深度", () => {
    const shifted = pushOverlappingBranches([
      { id: "detail", bounds: [{ left: 0, right: 330, top: 10, bottom: 150 }] },
      { id: "node", bounds: [{ left: 200, right: 234, top: 100, bottom: 130 }] },
    ], 24);
    assert.deepEqual(shifted.map((branch) => branch.offset), [0, 154]);
  });

  test("零高度连线与相接边界也纳入轮廓碰撞，不丢失水平总线", () => {
    const line = { id: "line", bounds: [{ left: 0, right: 200, top: 50, bottom: 50 }] };
    for (const bottom of [50, 75]) {
      const shifted = pushOverlappingBranches([
        line,
        { id: "neighbor", bounds: [{ left: 150, right: 180, top: 50, bottom }] },
      ], 24);
      assert.equal(shifted[1].offset, 74);
    }
    assert.equal(pushOverlappingBranches([
      line,
      { id: "below", bounds: [{ left: 150, right: 180, top: 51, bottom: 75 }] },
    ], 24)[1].offset, 0);
  });

  test("无碰撞布局保持位置，输入冻结后也可确定性重复计算", () => {
    const branches = Object.freeze([
      Object.freeze({ id: "left", bounds: Object.freeze([
        Object.freeze({ left: 0, right: 100, top: 0, bottom: 30 }),
      ]) }),
      Object.freeze({ id: "right", bounds: Object.freeze([
        Object.freeze({ left: 124, right: 200, top: 0, bottom: 30 }),
      ]) }),
    ]);
    const first = pushOverlappingBranches(branches, 24);
    assert.deepEqual(first.map((branch) => branch.offset), [0, 0]);
    assert.deepEqual(pushOverlappingBranches(branches, 24), first);
    assert.notEqual(first[0], branches[0]);
    assert.equal(branches[0].offset, undefined);
  });

  test("空分支继承已有位移，空输入与仅一个分支不产生推移", () => {
    assert.deepEqual(pushOverlappingBranches(), []);
    assert.deepEqual(pushOverlappingBranches(null), []);
    assert.deepEqual(pushOverlappingBranches([{ id: "empty", bounds: [] }]), [
      { id: "empty", bounds: [], offset: 0 },
    ]);
    const bounds = [
      { left: 0, right: 100, top: 0, bottom: 50 },
      { left: 0, right: 100, top: 20, bottom: 70 },
    ];
    assert.equal(pushOverlappingBranches([{ id: "self", bounds }])[0].offset, 0);
    assert.deepEqual(pushOverlappingBranches([
      { id: "left", bounds },
      { id: "overlap", bounds },
      { id: "empty", bounds: [] },
    ], 24).map((branch) => branch.offset), [0, 124, 124]);
  });

  test("整体平移坐标系不改变二维轮廓需要的避让量", () => {
    const branches = [
      { id: "a", bounds: [{ left: -50, right: 100, top: 0, bottom: 40 }] },
      { id: "b", bounds: [{ left: 70, right: 110, top: 30, bottom: 90 }] },
      { id: "c", bounds: [{ left: 110, right: 200, top: 80, bottom: 120 }] },
    ];
    const translated = branches.map((branch) => ({
      ...branch,
      bounds: branch.bounds.map((bound) => ({
        left: bound.left - 300, right: bound.right - 300,
        top: bound.top + 500, bottom: bound.bottom + 500,
      })),
    }));
    assert.deepEqual(
      pushOverlappingBranches(translated, 24).map((branch) => branch.offset),
      pushOverlappingBranches(branches, 24).map((branch) => branch.offset),
    );
  });

  test("压缩轮廓对多种深浅交错输入与直接几何检查结果一致", () => {
    let seed = 1080;
    const next = (limit) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % limit;
    };
    for (let sample = 0; sample < 100; sample += 1) {
      const branches = Array.from({ length: 2 + next(5) }, (_, index) => ({
        id: index,
        bounds: Array.from({ length: next(8) }, () => {
          const left = index * 150 + next(100) - 50;
          const top = next(200);
          return { left, right: left + next(200), top, bottom: top + next(150) };
        }),
      }));
      let offset = 0;
      const placed = [];
      const expected = branches.map((branch) => {
        for (const bound of branch.bounds) {
          for (const previous of placed) {
            if (bound.top <= previous.bottom && previous.top <= bound.bottom) {
              offset = Math.max(offset, previous.right + 24 - bound.left);
            }
          }
        }
        placed.push(...branch.bounds.map((bound) => ({ ...bound, right: bound.right + offset })));
        return offset;
      });
      assert.deepEqual(
        pushOverlappingBranches(branches, 24).map((branch) => branch.offset),
        expected,
        `deterministic sample ${sample}`,
      );
    }
  });

  test("机构树溢出时滚动条覆盖完整平移范围", () => {
    const left = panScrollbarGeometry({
      viewportSize: 1000,
      contentSize: 2000,
      minPan: -1000,
      maxPan: 0,
      currentPan: 0,
    });
    const right = panScrollbarGeometry({
      viewportSize: 1000,
      contentSize: 2000,
      minPan: -1000,
      maxPan: 0,
      currentPan: -1000,
    });
    assert.equal(left.enabled, true);
    assert.equal(left.thumbSize, 500);
    assert.equal(left.thumbOffset, 0);
    assert.equal(right.thumbOffset, right.thumbTravel);
    assert.equal(panFromScrollbarOffset(right.thumbTravel, right.thumbTravel, -1000, 0), -1000);
  });

  test("点击节点时把目标中心带入视口并尊重整体平移边界", () => {
    assert.equal(focusPanToCenter(1400, 1165, -900, 0), -235);
    assert.equal(focusPanToCenter(1900, 1165, -900, 0), -735);
    assert.equal(focusPanToCenter(400, 1165, -900, 0), 0);
  });

  test("识别横向触控板手势但不拦截缩放手势", () => {
    assert.equal(isHorizontalWheelGesture({ deltaX: -42, deltaY: 3 }), true);
    assert.equal(isHorizontalWheelGesture({ deltaX: 0, deltaY: -42, shiftKey: true }), true);
    assert.equal(isHorizontalWheelGesture({ deltaX: 3, deltaY: -42 }), false);
    assert.equal(isHorizontalWheelGesture({ deltaX: -42, deltaY: 3, ctrlKey: true }), false);
  });

  test("过渡节点矩阵移除根 SVG 已包含的缩放与居中偏移", () => {
    const rootMatrix = { a: 0.5, b: 0, c: 0, d: 0.5, e: 100, f: 50 };
    const elementMatrix = { a: 0.5, b: 0, c: 0, d: 0.5, e: 250, f: 150 };

    assert.deepEqual(relativeAffineMatrix(rootMatrix, elementMatrix), {
      a: 1,
      b: 0,
      c: 0,
      d: 1,
      e: 300,
      f: 200,
    });
  });

  test("根 SVG 为单位矩阵时保留节点原始变换", () => {
    const matrix = { a: 1, b: 0, c: 0, d: 1, e: 42, f: -18 };
    assert.deepEqual(relativeAffineMatrix(
      { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
      matrix,
    ), matrix);
  });
})();
