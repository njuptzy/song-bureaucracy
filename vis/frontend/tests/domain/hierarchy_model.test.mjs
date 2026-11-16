import assert from "node:assert/strict";
import test from "node:test";
import { buildInstitutionGroupNodes, groupInstitutionRootIds, institutionGroupId, otherInstitutionGroup, collapseInstitutionGroups, compositionDetailButtonVisible, compositionViewButtonVisible, expansionAfterLayout, expansionAnchorId, hierarchyPathAfterInstitutionGroupToggle, institutionGroupsAfterLayout, mergeExpansionPaths, removeExpandedSubtree, toggleInstitutionGroupIds, createHierarchyForest, hierarchyTimeEncoding, hierarchyTimeSegments, compareInstitutionIdsBySourceOrder, compareInstitutionsBySourceOrder , createHierarchyQueries, hierarchyChangeHoverPayload, resolveHierarchyContext, resolveVisibleSelection, buildHierarchyReparentProposal, HierarchyReparentError, hierarchyMonthOptions, hierarchyMonthEvents, hierarchyMonthLabel } from "../../src/domain/hierarchy_model.js";
import { buildYearSnapshot } from "../../src/domain/snapshot.js";

// ── central_groups ──
await (async () => {
  const entityMap = new Map([
    [1, { id: 1, title: "中书门下", institution_group: "宰辅与决策中枢" }],
    [2, { id: 2, title: "尚书省", institution_group: "三省六部与馆阁" }],
    [3, { id: 3, title: "未判机构", institution_group: "" }],
  ]);

  test("机构根节点按各大类的稳定分组排序，未判项明确进入其他组", () => {
    assert.deepEqual(
      groupInstitutionRootIds(
        [2, 3, 1],
        entityMap,
        "中央机构",
        ["宰辅与决策中枢", "三省六部与馆阁"]
      ),
      [
        { group: "宰辅与决策中枢", rootIds: [1] },
        { group: "三省六部与馆阁", rootIds: [2] },
        { group: otherInstitutionGroup("中央机构"), rootIds: [3] },
      ]
    );
  });

  test("每个机构大类的虚拟分组默认收起且一次只展开指定组", () => {
    const roadEntityMap = new Map([
      [10, { id: 10, title: "转运司", institution_group: "转运发运" }],
      [11, { id: 11, title: "提刑司", institution_group: "提点刑狱" }],
    ]);
    const nodes = buildInstitutionGroupNodes({
      rootIds: [10, 11],
      entityMap: roadEntityMap,
      category: "路级机构",
      groupNames: ["转运发运", "提点刑狱"],
      expandedGroupId: institutionGroupId("路级机构", "提点刑狱"),
      treeForRoot: (id) => ({ id, title: roadEntityMap.get(id).title }),
    });
    assert.equal(nodes[0].children.length, 0);
    assert.equal(nodes[0].hiddenCount, 1);
    assert.deepEqual(nodes[1].children, [{ id: 11, title: "提刑司" }]);
    assert.equal(nodes[1].hiddenCount, 0);
  });

  test("机构虚拟分组支持同时展开多个指定组", () => {
    const expandedGroupIds = [
      institutionGroupId("中央机构", "宰辅与决策中枢"),
      institutionGroupId("中央机构", "三省六部与馆阁"),
    ];
    const nodes = buildInstitutionGroupNodes({
      rootIds: [1, 2, 3],
      entityMap,
      category: "中央机构",
      groupNames: ["宰辅与决策中枢", "三省六部与馆阁"],
      expandedGroupIds,
      treeForRoot: (id) => ({ id, title: entityMap.get(id).title }),
    });
    assert.deepEqual(nodes[0].children, [{ id: 1, title: "中书门下" }]);
    assert.deepEqual(nodes[1].children, [{ id: 2, title: "尚书省" }]);
    assert.equal(nodes[2].children.length, 0);
  });
})();

// ── hierarchy_expansion ──
await (async () => {
  test("右上角编制按钮保留原有就地展开逻辑", () => {
    assert.equal(compositionDetailButtonVisible({
      isVirtual: false, isExpanded: true, isSelected: false, isDetailOpen: false,
    }), true);
    assert.equal(compositionDetailButtonVisible({
      isVirtual: false, isExpanded: false, isSelected: true, isDetailOpen: false,
    }), true);
    assert.equal(compositionDetailButtonVisible({
      isVirtual: false, isExpanded: false, isSelected: false, isDetailOpen: false,
    }), false);
    assert.equal(compositionDetailButtonVisible({
      isVirtual: true, isExpanded: true, isSelected: true, isDetailOpen: false,
    }), false);
    assert.equal(compositionDetailButtonVisible({
      isVirtual: false, isExpanded: true, isSelected: true, isDetailOpen: true,
    }), false);
  });

  test("右下角编制视图入口只显示在当前选中的具体机构上", () => {
    assert.equal(compositionViewButtonVisible({
      isVirtual: false, isSelected: true,
    }), true);
    assert.equal(compositionViewButtonVisible({
      isVirtual: false, isSelected: false,
    }), false);
    assert.equal(compositionViewButtonVisible({
      isVirtual: true, isSelected: true,
    }), false);
  });

  test("旧模式始终只保留刚点击节点的展开路径", () => {
    assert.deepEqual(mergeExpansionPaths([1, 2], [1, 3], false), [1, 3]);
  });

  test("空间展开模式合并两条分支且不重复共同祖先", () => {
    assert.deepEqual(mergeExpansionPaths([1, 2], [1, 3], true), [1, 2, 3]);
  });

  test("收起节点时只移除该节点及其已展开后代", () => {
    assert.deepEqual(removeExpandedSubtree([1, 2, 4, 3], [2, 4]), [1, 3]);
  });

  test("空间展开即使超出画布也保留全部已展开分支", () => {
    assert.deepEqual(expansionAfterLayout({
      candidateIds: [1, 2, 3],
      fallbackPath: [1, 3],
      spaceAware: true,
      layoutFits: false,
    }), [1, 2, 3]);
    assert.deepEqual(expansionAfterLayout({
      candidateIds: [1, 3],
      fallbackPath: [1, 3],
      spaceAware: true,
      layoutFits: false,
    }), [1, 3]);
  });

  test("组合布局在画布内时同时保留两个分支", () => {
    assert.deepEqual(expansionAfterLayout({
      candidateIds: [1, 2, 3],
      fallbackPath: [1, 3],
      spaceAware: true,
      layoutFits: true,
    }), [1, 2, 3]);
  });

  test("空间展开按全部分支整体居中，不再锚定第一个节点", () => {
    assert.equal(expansionAnchorId([1, 2], false), 1);
    assert.equal(expansionAnchorId([1, 2], true), null);
  });

  test("旧模式的顶部虚拟分类仍然只展开新点击项", () => {
    assert.deepEqual(toggleInstitutionGroupIds(["left"], "right", false), ["right"]);
  });

  test("空间模式允许同时展开左右两个虚拟分类", () => {
    assert.deepEqual(toggleInstitutionGroupIds(["left"], "right", true), ["left", "right"]);
  });

  test("空间模式打开新制度组时保留此前实体展开路径", () => {
    assert.deepEqual(hierarchyPathAfterInstitutionGroupToggle([1, 2, 3], true), [1, 2, 3]);
    assert.deepEqual(hierarchyPathAfterInstitutionGroupToggle([1, 2, 3], false), []);
  });

  test("三司虚拟分类在普通模式只保留新点击项，空间模式才允许并列展开", () => {
    const accounting = "subordinate-group:406:勾院与帐籍审核";
    const storage = "subordinate-group:406:库藏与粮料";
    assert.deepEqual(toggleInstitutionGroupIds([accounting], storage, false), [storage]);
    assert.deepEqual(toggleInstitutionGroupIds([accounting], storage, true), [accounting, storage]);
  });

  test("多个虚拟分类放不下时仍全部保留", () => {
    assert.deepEqual(institutionGroupsAfterLayout({
      candidateIds: ["left", "right"],
      clickedId: "right",
      spaceAware: true,
      layoutFits: false,
    }), ["left", "right"]);
    assert.deepEqual(institutionGroupsAfterLayout({
      candidateIds: ["right"],
      clickedId: "right",
      spaceAware: true,
      layoutFits: false,
    }), ["right"]);
  });

  test("三司多个分类在空间模式下排不进画布时仍全部保留", () => {
    const accounting = "subordinate-group:406:勾院与帐籍审核";
    const storage = "subordinate-group:406:库藏与粮料";
    assert.deepEqual(institutionGroupsAfterLayout({
      candidateIds: [accounting, storage],
      clickedId: storage,
      spaceAware: true,
      layoutFits: false,
    }), [accounting, storage]);
  });

  test("关闭空间模式后只保留最近展开的虚拟分类", () => {
    assert.deepEqual(collapseInstitutionGroups(["left", "right"], "right"), ["right"]);
  });
})();

// ── hierarchy_model ──
await (async () => {
  function fixture() {
    const entities = [1, 2, 3].map(id => ({id, type: '机构', title: `机构${id}`, category: '中央机构'}));
    const index = {entityMap: new Map(entities.map(e => [e.id, e])), collectiveEntityIds: new Set(), seatEntityIds: new Set(), institutionGroupNames: {}};
    let edges = [{parent: 1, child: 2}, {parent: 2, child: 3}];
    const queries = createHierarchyQueries({getData: () => ({entities}), getIndex: () => index,
      getSnapshot: () => ({entityIds: new Set([1,2,3])}), getEdges: () => edges});
    return {queries, index, setEdges(value) {edges = value;}};
  }

  test('查询缓存随关系和过滤集合更新，统称不成为真实根机构', () => {
    const f = fixture();
    assert.deepEqual(f.queries.hierarchyRootEntities('中央机构').map(e => e.id), [1]);
    f.setEdges([{parent: 1, child: 3}]);
    assert.deepEqual(f.queries.childrenFor(1).map(e => e.child), [3]);
    assert.deepEqual(f.queries.hierarchyRootEntities('中央机构').map(e => e.id), [1,2]);
    f.index.collectiveEntityIds = new Set([2]);
    assert.deepEqual(f.queries.hierarchyRootEntities('中央机构').map(e => e.id), [1]);
  });

  test('树构建阻止环路，且不改写展开输入', () => {
    const f = fixture(); f.setEdges([{parent: 1, child: 2}, {parent: 2, child: 1}]);
    const expansion = {expandedHierarchyPath: [1,2], expandedInstitutionGroupIds: [], collapsedHierarchyIds: new Set()};
    const forest = createHierarchyForest({queries:f.queries, expansion, getIndex: () => f.index,
      getSelection: () => ({showVirtualNodes: true}), getGhostPlan: () => null,
      ghostTreeNode: () => null, collapseRowChildren: (_, nodes) => nodes});
    assert.deepEqual(forest.hierarchyTreeData(1).children[0].children, []);
    const result = forest.categoryForestData('中央机构');
    assert.notEqual(result.expansion, expansion);
    assert.deepEqual(expansion.expandedInstitutionGroupIds, []);
  });
})();

// ── hierarchy_time_encoding ──
await (async () => {
  const point = (id,type,start,end=start) => ({id,entity_id:id,time:`原文${id}`,time_type:type,year_start:start,year_end:end,event_type:'establish',lifecycle_effect:'activate'});

  const points = new Map([[1,point(1,'exact',1000)],[2,point(2,'bounded',1000,1005)],[3,point(3,'range',1001,1003)],[4,point(4,'undated',null)]]);

  const edge = (a,b) => ({subject_timepoint_id:a,object_timepoint_id:b,effective_year:1005});

  test('保留两端原始纪年说明，生效来源为bounded时用短虚线',()=>{
    // 模糊端点从区间起点生效：关系生效年取 1000，到 1005 年才确定。
    const bounded=hierarchyTimeEncoding({...edge(1,2),effective_year:1000},points);
    assert.equal(bounded.dash,'2 1.5');
    assert.match(bounded.description,/原文2/);
    assert.match(bounded.description,/1000—1005年解析，自1000年起可能、1005年起确定/);
    assert.equal(hierarchyTimeEncoding({...edge(1,2),effective_year:1000},points,new Map(),new Map(),1003).uncertain,true);
    assert.equal(hierarchyTimeEncoding({...edge(1,2),effective_year:1000},points,new Map(),new Map(),1005).uncertain,false);
    assert.equal(hierarchyTimeEncoding(edge(1,1),points).label,'纪年明确');
    assert.equal(hierarchyTimeEncoding(edge(1,3),points).label,'含区间纪年');
    assert.equal(hierarchyTimeEncoding(edge(1,4),points).label,'纪年依据不完整');
    assert.equal(hierarchyTimeEncoding({},points).incomplete,true);
  });

  test('只拆分下级独占线段；共享父端与横线不被编码，也没有实线盖住虚线',()=>{
    const path=[[0,0],[0,50],[100,50],[100,100]];
    assert.deepEqual(hierarchyTimeSegments(path,true),[
      {points:[[0,0],[0,50],[100,50]],dashed:false},
      {points:[[100,50],[100,100]],dashed:true},
    ]);
    assert.deepEqual(hierarchyTimeSegments(path,false),[{points:path,dashed:false}]);
    const terminal=path.slice(-2);
    assert.deepEqual(hierarchyTimeSegments(terminal,true),[{points:terminal,dashed:true}]);
  });

  test('统称展开检查中间来源，来源未加载时不误称明确纪年',()=>{
    const derived={...edge(1,1),viaCollective:9,sourceRelationIds:[20],periods:[{time_type:'exact'}]};
    assert.equal(hierarchyTimeEncoding(derived,points,new Map([['20',{subject_id:1,object_id:2}]])).bounded,true);
    const missing=hierarchyTimeEncoding(derived,points);
    assert.equal(missing.label,'纪年依据不完整');
    assert.equal(missing.incomplete,true);
  });

  test('同一聚合边的当前状态决定线型，后续明确记载不受早期bounded污染',()=>{
    const data={entities:[{id:1,type:'机构'},{id:2,type:'机构'}],timepoints:{1:[point(1,'exact',1000)],2:[point(2,'bounded',1000,1005),{...point(3,'exact',1010),entity_id:2,event_type:'record',lifecycle_effect:'preserve'}]},hierarchyEdges:[{id:10,parent:1,child:2,periods:[{start:1005,time_type:'bounded'},{start:1010,time_type:'exact'}],states:[{id:10,subject_timepoint_id:1,object_timepoint_id:2},{id:11,subject_timepoint_id:1,object_timepoint_id:3}]}]};
    const lookup=new Map(Object.values(data.timepoints).flat().map(p=>[p.id,p]));
    // 模糊端点（1000—1005）的隶属从区间起点生效：1000—1004 年画虚线，1005 年起确定画实线。
    assert.equal(buildYearSnapshot(data,999).hierarchyEdges.length,0);
    const early=buildYearSnapshot(data,1002);
    assert.equal(early.hierarchyEdges.length,1);
    assert.equal(hierarchyTimeEncoding(early.hierarchyEdges[0],lookup,new Map(),new Map(),early.moment).uncertain,true);
    const settled=buildYearSnapshot(data,1005);
    assert.equal(hierarchyTimeEncoding(settled.hierarchyEdges[0],lookup,new Map(),new Map(),settled.moment).bounded,true);
    assert.equal(hierarchyTimeEncoding(settled.hierarchyEdges[0],lookup,new Map(),new Map(),settled.moment).uncertain,false);
    assert.equal(hierarchyTimeEncoding(buildYearSnapshot(data,1010).hierarchyEdges[0],lookup).bounded,false);
  });

  test('宋初与淳化元年只解释990的计算来源，不添加分类和通用说明',()=>{
    const lookup=new Map([[1,{id:1,time:'宋初',time_type:'bounded',year_start:960,year_end:960}],
      [2,{id:2,time:'北宋淳化元年',time_type:'exact',year_start:990,year_end:990}]]);
    const result=hierarchyTimeEncoding({...edge(1,2),parent:406,child:3116,effective_year:990},lookup,new Map(),new Map([[406,{title:'三司'}],[3116,{title:'大通门水磨务'}]]));
    assert.equal(result.description,'“三司”的“宋初”按规则取960年；“大通门水磨务”的“北宋淳化元年”对应990年；取两端较晚年份，为990年。');
  });

  test('改名沿用关系标注纪年记录的原机构，不误写成后继机构',()=>{
    const result=hierarchyTimeEncoding({...edge(1,2),parent:9,child:2,carriedFrom:1},points,new Map(),new Map([[1,{title:'原机构'}],[2,{title:'下属机构'}],[9,{title:'后继机构'}]]));
    assert.match(result.description,/“原机构”的“原文1”/);
    assert.match(result.description,/“下属机构”的“原文2”/);
    assert.doesNotMatch(result.description,/后继机构/);
  });

  test('早期模糊端点不影响较晚明确生效时刻，反向亦同',()=>{
    const lookup=new Map([[1,point(1,'bounded',960)],[2,point(2,'exact',990)]]);
    for (const [a,b] of [[1,2],[2,1]]) {
      const encoding=hierarchyTimeEncoding({...edge(a,b),effective_year:990},lookup);
      assert.equal(encoding.uncertain,false);
      assert.equal(encoding.dash,'');
    }
    assert.equal(hierarchyTimeEncoding({...edge(1,2),effective_year:1000},new Map([[1,point(1,'bounded',1000)],[2,point(2,'exact',990)]])).dash,'2 1.5');
  });

  test('按年内生效时刻判断，不把同年较早的bounded当作决定端点',()=>{
    const lookup=new Map([[1,point(1,'bounded',990)],[2,{...point(2,'exact',990),month:8,day:1}]]);
    const data={entities:[{id:1,type:'机构'},{id:2,type:'机构'}],timepoints:{1:[lookup.get(1)],2:[lookup.get(2)]},hierarchyEdges:[{id:1,parent:1,child:2,states:[{id:1,subject_timepoint_id:1,object_timepoint_id:2}]}]};
    const current=buildYearSnapshot(data,991).hierarchyEdges[0];
    assert.ok(current.effective_moment>990);
    assert.equal(hierarchyTimeEncoding(current,lookup).dash,'');
  });

  test('起止区间与确切年一样画实线，与机构框判定一致',()=>{
    const ranged=hierarchyTimeEncoding({...edge(1,3),effective_year:1001},points);
    assert.equal(ranged.effectivePrecision,'range');
    assert.equal(ranged.uncertain,false);
    assert.equal(ranged.dash,'');
    const lookup=new Map([[1,point(1,'range',1000,1003)],[2,point(2,'exact',1010)]]);
    assert.equal(hierarchyTimeEncoding({...edge(1,2),effective_year:1010},lookup).uncertain,false);
    lookup.set(2,point(2,'range',1010,1010));
    assert.equal(hierarchyTimeEncoding({...edge(1,2),effective_year:1010},lookup).uncertain,false);
  });

  test('无法追溯生效依据时不冒充明确；同一时刻有模糊依据则保留虚线',()=>{
    assert.equal(hierarchyTimeEncoding({},points).uncertain,true);
    const lookup=new Map([[1,point(1,'bounded',990)],[2,point(2,'exact',990)]]);
    assert.equal(hierarchyTimeEncoding({...edge(1,2),effective_year:990},lookup).uncertain,true);
  });

  test('统称展开只看参与生效计算的来源，忽略成员关系统称端及较早模糊来源',()=>{
    const lookup=new Map([[1,point(1,'bounded',960)],[2,point(2,'exact',980)],[3,point(3,'exact',990)],[4,point(4,'bounded',1000)]]);
    const derived={subject_timepoint_id:1,object_timepoint_id:3,viaCollective:9,sourceRelationIds:[20,21],effective_year:990};
    const relations=new Map([['20',{subject_id:1,object_id:2}],['21',{subject_id:4,object_id:3}]]);
    assert.equal(hierarchyTimeEncoding(derived,lookup,relations).dash,'');
    lookup.set(2,point(2,'bounded',990));
    assert.equal(hierarchyTimeEncoding(derived,lookup,relations).dash,'2 1.5');
  });

  test('一端无年份、年份借自另一端的关系画虚线',()=>{
    const encoding=hierarchyTimeEncoding({...edge(1,4),effective_year:1000},points);
    assert.equal(encoding.effectivePrecision,'borrowed');
    assert.equal(encoding.uncertain,true);
    assert.equal(encoding.dash,'2 1.5');
  });
})();

// ── institution_order ──
await (async () => {
  test("机构按辞典条目出现顺序升序排列", () => {
    const entities = [
      { id: 1, title: "甲司", source_order: 80 },
      { id: 2, title: "乙司", source_order: 12 },
      { id: 3, title: "丙司", source_order: 41 },
    ];
    assert.deepEqual(
      entities.sort(compareInstitutionsBySourceOrder).map((entity) => entity.id),
      [2, 3, 1],
    );
  });

  test("缺少辞典顺序的机构排在有来源顺序的机构之后", () => {
    const entities = [
      { id: 1, title: "同名司", source_order: null },
      { id: 2, title: "乙司", source_order: 20 },
      { id: 3, title: "同名司" },
    ];
    assert.deepEqual(
      entities.sort(compareInstitutionsBySourceOrder).map((entity) => entity.id),
      [2, 1, 3],
    );
  });

  test("同序时依次用中文名称和实体 ID 稳定兜底", () => {
    const entities = [
      { id: 9, title: "乙司", source_order: 20 },
      { id: 8, title: "甲司", source_order: 20 },
      { id: 3, title: "甲司", source_order: 20 },
    ];
    assert.deepEqual(
      entities.sort(compareInstitutionsBySourceOrder).map((entity) => entity.id),
      [3, 8, 9],
    );
  });

  test("实体 ID 比较器与实体比较器使用同一排序规则", () => {
    const entityMap = new Map([
      [1, { id: 1, title: "甲司", source_order: 90 }],
      [2, { id: 2, title: "乙司", source_order: 10 }],
    ]);
    assert.deepEqual(
      [1, 2].sort((first, second) => (
        compareInstitutionIdsBySourceOrder(entityMap, first, second)
      )),
      [2, 1],
    );
  });
})();

// ── hierarchy_change_hover ──
await (async () => {
  function setup(overrides = {}) {
    const context = {
      singleSelectedYear: () => 1000, titleOf: id => `机构${id}`,
      stepReveal: { value: null }, currentSnapshot: { value: {} },
      nodeChangeTimeline: new Map(), hierarchyEdgesForView: () => [],
      stepRevealMarks: () => new Map(), observedEntityId: () => null,
      ...overrides,
    };
    context.hierarchyChangeHoverPayload = node => hierarchyChangeHoverPayload(node, {
      year: context.singleSelectedYear(), titleOf: context.titleOf,
      step: context.stepReveal.value, snapshot: context.currentSnapshot.value,
      timeline: context.nodeChangeTimeline, edges: context.hierarchyEdgesForView(),
      marks: context.stepRevealMarks(), observedId: context.observedEntityId(),
    });
    return context;
  }

  test('不依赖聚合或虚拟节点，年度悬停包含改隶去向及编制对象', () => {
    const ctx = setup({ nodeChangeTimeline: new Map([[1, [{ year: 1000,
      kinds: ['reparent', 'staffAdded'], parentsFrom: [2], parentsTo: [3], staffAdded: [4] }]]]) });
    const result = ctx.hierarchyChangeHoverPayload({ id: 1, title: '甲' });
    assert.deepEqual(Array.from(result.lines), ['改隶：机构2 → 机构3', '编制新增：机构4']);
  });

  test('改名不误写新设，截面消失不误写撤废', () => {
    const ctx = setup({ currentSnapshot: { value: { renamedFrom: new Map([[1, 2]]) } },
      nodeChangeTimeline: new Map([[1, [{ year: 1000, kinds: ['appear'] }]], [3, [{ year: 1000, kinds: ['disappear'] }]]]) });
    assert.equal(ctx.hierarchyChangeHoverPayload({ id: 1, title: '新名' }).lines[0], '改名：机构2 → 新名');
    assert.equal(ctx.hierarchyChangeHoverPayload({ id: 3 }).lines[0], '本年截面不再出现');
  });

  test('上级没有直接变化时仍显示下属分支变化，无变化机构不弹卡', () => {
    const ctx = setup({ hierarchyEdgesForView: () => [{ parent: 1, child: 2 }],
      nodeChangeTimeline: new Map([[2, [{ year: 1000, kinds: ['appear'] }]]]) });
    assert.match(ctx.hierarchyChangeHoverPayload({ id: 1 }).lines[0], /下属分支/);
    assert.equal(ctx.hierarchyChangeHoverPayload({ id: 9 }), null);
  });

  test('步进提示取本步变化，不混入同年其他变化', () => {
    const ctx = setup({ stepReveal: { value: { prefix: '五月 · 较上一段', changes: {
      reparented: [{ id: 1, from: [2], to: [3] }] } } },
      stepRevealMarks: () => new Map([[1, '改隶']]), observedEntityId: () => 99 });
    const result = ctx.hierarchyChangeHoverPayload({ id: 1 });
    assert.equal(result.when, '五月 · 较上一段');
    assert.deepEqual(Array.from(result.lines), ['改隶：机构2 → 机构3']);
  });
})();

// ── hierarchy_navigation ──
await (async () => {
  test("跨类别下级定位到当前截面的真实根机构及完整路径", () => {
    const entities = new Map([
      [1, { id: 1, title: "宣徽院", category: "中央机构" }],
      [2, { id: 2, title: "教坊", category: "内廷机构" }],
      [3, { id: 3, title: "法曲部", category: "中央机构" }],
    ]);
    const context = resolveHierarchyContext(3, [
      { id: 10, parent: 1, child: 2 },
      { id: 11, parent: 2, child: 3 },
    ], entities);
    assert.equal(context.root.id, 1);
    assert.deepEqual(context.path, [1, 2, 3]);
  });

  test("循环关系不会让上下文定位无限递归", () => {
    const entities = new Map([[1, { id: 1 }], [2, { id: 2 }]]);
    const context = resolveHierarchyContext(2, [
      { id: 1, parent: 1, child: 2 },
      { id: 2, parent: 2, child: 1 },
    ], entities);
    assert.deepEqual(new Set(context.path), new Set([1, 2]));
  });

  test("只有已选机构退出年份后才回退到当前类别的可见根机构", () => {
    const inactive = { id: 1, title: "旧机构" };
    const currentCategoryRoot = { id: 2, title: "当前类别根机构" };
    const unrelatedDefault = { id: 3, title: "尚书省" };
    assert.equal(
      resolveVisibleSelection(inactive, new Set([2, 3]), currentCategoryRoot),
      currentCategoryRoot
    );
    assert.equal(resolveVisibleSelection(null, null, currentCategoryRoot), null);
    assert.notEqual(
      resolveVisibleSelection(inactive, new Set([2, 3]), currentCategoryRoot),
      unrelatedDefault
    );
  });

  test("当前类别确实为空时不伪造其他类别的选中机构", () => {
    assert.equal(resolveVisibleSelection({ id: 1 }, new Set(), null), null);
    assert.equal(resolveVisibleSelection(null, null, null), null);
  });
})();

// ── hierarchy_reparent ──
await (async () => {
  function fixture() {
    const entities = ['三司', '户部', '新上级', '孙级机构'].map((title, index) => ({id: index + 1, title, type: '机构'}));
    const points = entities.map(entity => ({id: entity.id * 10, entity_id: entity.id, time: '咸平六年', time_type: 'exact', year_start: 1003, year_end: 1003, event: '设置', lifecycle_effect: 'activate'}));
    const hierarchyEdges = [
      {id: 101, parent: 1, child: 2, states: [{id: 101, subject_timepoint_id: 10, object_timepoint_id: 20}]},
      {id: 102, parent: 2, child: 4, states: [{id: 102, subject_timepoint_id: 20, object_timepoint_id: 40}]},
    ];
    return {data: {entities, hierarchyEdges, timepoints: Object.fromEntries(points.map(point => [point.entity_id, [point]]))},
      snapshot: {year: 1003, moment: 1003.25, entityIds: new Set([1, 2, 3, 4]), hierarchyEdges,
        currentTimepointByEntity: new Map(points.map(point => [point.entity_id, point]))}};
  }

  const throwsCode = (fn, code) => assert.throws(fn, error => error instanceof HierarchyReparentError && error.code === code);

  test('三司子机构重挂只更换原关系父端，保留子端时间点和截面', () => {
    const {data, snapshot} = fixture();
    const before = JSON.stringify(data);
    const result = buildHierarchyReparentProposal(data, snapshot, 2, 3);
    assert.deepEqual(result, {childId: 2, parentId: 3, oldParentId: 1, relationId: 101,
      subjectTimepointId: 30, objectTimepointId: 20, originalSubjectTimepointId: 10,
      year: 1003, moment: 1003.25, childTitle: '户部', parentTitle: '新上级', oldParentTitle: '三司', originalTime: '咸平六年', newParentTime: '咸平六年'});
    assert.equal(JSON.stringify(data), before);
  });

  test('自身和隔代后裔不可成为新上级，已有循环遍历也能终止', () => {
    const {data, snapshot} = fixture();
    throwsCode(() => buildHierarchyReparentProposal(data, snapshot, 2, 2), 'CYCLE');
    throwsCode(() => buildHierarchyReparentProposal(data, snapshot, 1, 4), 'CYCLE');
    snapshot.hierarchyEdges.push({id: 103, parent: 4, child: 2, states: [{id: 103, subject_timepoint_id: 40, object_timepoint_id: 20}]});
    assert.equal(buildHierarchyReparentProposal(data, snapshot, 2, 3, {relationId: 101}).parentId, 3);
  });

  test('缺席、官职、虚拟、虚影及临时ID明确拒绝', () => {
    for (const invalid of [-1, 'ghost:2', 'group:2', '2', 0]) {
      const {data, snapshot} = fixture();
      throwsCode(() => buildHierarchyReparentProposal(data, snapshot, invalid, 3), 'INVALID_ID');
    }
    for (const flag of [{type: '官职'}, {isGhost: true}, {isVirtual: true}]) {
      const {data, snapshot} = fixture();
      Object.assign(data.entities[1], flag);
      throwsCode(() => buildHierarchyReparentProposal(data, snapshot, 2, 3), 'INVALID_ENTITY');
    }
    const {data, snapshot} = fixture();
    snapshot.entityIds.delete(3);
    throwsCode(() => buildHierarchyReparentProposal(data, snapshot, 2, 3), 'INACTIVE_ENTITY');
  });

  test('没有原关系不创建新关系，选相同上级不产生空修改', () => {
    const {data, snapshot} = fixture();
    throwsCode(() => buildHierarchyReparentProposal(data, snapshot, 3, 1), 'NO_RELATION');
    throwsCode(() => buildHierarchyReparentProposal(data, snapshot, 2, 1), 'UNCHANGED_PARENT');
  });

  test('多条当前上级关系要求选定，返回原端点供选择', () => {
    const {data, snapshot} = fixture();
    data.hierarchyEdges.push({id: 103, parent: 4, child: 2, states: [{id: 103, subject_timepoint_id: 40, object_timepoint_id: 20}]});
    assert.throws(() => buildHierarchyReparentProposal(data, snapshot, 2, 3), error => {
      assert.equal(error.code, 'AMBIGUOUS_RELATION');
      assert.deepEqual(error.candidates.map(item => item.relationId), [101, 103]);
      return true;
    });
    assert.equal(buildHierarchyReparentProposal(data, snapshot, 2, 3, {relationId: 103}).originalSubjectTimepointId, 40);
    throwsCode(() => buildHierarchyReparentProposal(data, snapshot, 2, 3, {relationId: 999}), 'RELATION_NOT_ACTIVE');
  });

  test('缺少真实时间点、端点错绑或临时时间点拒绝', () => {
    for (const mutate of [
      ({data}) => {data.timepoints[3][0].id = -30;},
      ({data}) => {data.hierarchyEdges[0].states[0].object_timepoint_id = 40;},
    ]) {
      const input = fixture(); mutate(input);
      throwsCode(() => buildHierarchyReparentProposal(input.data, input.snapshot, 2, 3), 'INVALID_TIMEPOINT');
    }
  });

  test('原关系960年而当前1080年时使用新父960年的时间点，不套用最新时间点', () => {
    const {data, snapshot} = fixture();
    for (const points of Object.values(data.timepoints)) Object.assign(points[0], {year_start: 960, year_end: 960, time: '建隆元年'});
    const later = {id: 31, entity_id: 3, year_start: 1080, year_end: 1080, time_type: 'exact', time: '元丰三年', event: '一般记载', lifecycle_effect: 'preserve'};
    data.timepoints[3].push(later);
    Object.assign(snapshot, {year: 1080, moment: 1080.9999});
    snapshot.currentTimepointByEntity.set(3, later);
    assert.equal(buildHierarchyReparentProposal(data, snapshot, 2, 3).subjectTimepointId, 30);
    const laterOnly = {...data, timepoints: {...data.timepoints, 3: [later]}};
    throwsCode(() => buildHierarchyReparentProposal(laterOnly, snapshot, 2, 3), 'PARENT_NOT_HISTORICAL');
  });

  test('父端替换导致纪年区间末年变化时拒绝静默修改', () => {
    const {data, snapshot} = fixture();
    Object.assign(data.timepoints[1][0], {time_type: 'range', year_start: 1003, year_end: 1005});
    throwsCode(() => buildHierarchyReparentProposal(data, snapshot, 2, 3), 'RELATION_TIME_CHANGED');
  });

  test('core按实体分组的时间点可省略entity_id，但显式冲突必须拒绝', () => {
    const {data, snapshot} = fixture();
    for (const points of Object.values(data.timepoints)) for (const point of points) delete point.entity_id;
    assert.equal(buildHierarchyReparentProposal(data, snapshot, 2, 3).objectTimepointId, 20);
    data.timepoints[2][0].entity_id = 4;
    throwsCode(() => buildHierarchyReparentProposal(data, snapshot, 2, 3), 'INVALID_TIMEPOINT');
  });
})();
