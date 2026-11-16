import assert from "node:assert/strict";
import test, { describe, it } from "node:test";
import { createCompositionModel, buildCompositionModel, dedupeStaffEdges, officialKindOf, quotaLabel, staffTextOf, deferredStaffFor, staffEdgeEffectiveYear, staffEdgeStateOf, weakerState } from "../../src/domain/composition.js";
import { buildMomentSnapshot } from "../../src/domain/snapshot.js";

// ── composition ──
await (async () => {
  function fixture() {
    const state = {
      data: { staffEdges: [] }, snapshot: null, reveal: null, observed: 1,
      index: { entityMap: new Map([[10, { title: '官甲', type: '官职' }], [11, { title: '官乙', type: '官职' }],
        [12, { title: '空额', type: '机构' }], [13, { title: '  ', type: '官职' }]]), timepointRowById: new Map() },
    };
    return { state, model: createCompositionModel({ getData: () => state.data, getIndex: () => state.index,
      getSnapshot: () => state.snapshot, getStepReveal: () => state.reveal, getObservedEntityId: () => state.observed }) };
  }

  test('one valid officer makes one spine; quota-bearing duplicate wins without changing source', () => {
    const { state, model } = fixture();
    state.data.staffEdges = [{ org: 1, official: 10 }, { org: 1, official: 10, staff_quota: 2 },
      { org: 1, official: 12 }, { org: 1, official: 13 }, { org: 2, official: 11 }];
    const before = JSON.stringify(state.data);
    assert.deepEqual(model.displayStaffFor(1), [state.data.staffEdges[1]]);
    assert.equal(JSON.stringify(state.data), before);
    state.data = { staffEdges: [{ org: 1, official: 11, staff_quota: 3 }] };
    assert.equal(model.displayStaffFor(1)[0].official, 11, 'replaced datasets cannot leave stale indexes in a closure');
  });

  test('relation endpoints unfold only their owning institution and closed cards stay closed', () => {
    const { state, model } = fixture();
    state.snapshot = { staffEdges: [{ org: 1, official: 10 }, { org: 2, official: 11 }] };
    state.reveal = { changes: { staffAdded: [], staffRemoved: [], staffChanged: [],
      descendantStaffChanges: [], relationChanges: [{ source: 10, target: 999 }] } };
    assert.deepEqual([...model.stepCompositionOfficials(1)], [10]);
    assert.deepEqual([...model.stepCompositionOfficials(2)], []);
    state.reveal.closedCompositionIds = [1];
    assert.deepEqual([...model.stepCompositionOfficials(1)], []);
  });

  test('future staffing preserves the controlling endpoint date and never invents a current quota', () => {
    const { state, model } = fixture();
    state.index.timepointRowById = new Map([[1, { year_start: 1000, year_end: 1000, time_type: 'exact' }],
      [2, { year_start: 1100, year_end: 1100, time_type: 'exact' }]]);
    const edge = { org: 1, official: 10, staff_quota: 2,
      states: [{ subject_timepoint_id: 1, object_timepoint_id: 2 }] };
    state.data.staffEdges = [edge];
    state.snapshot = { year: 1050, moment: 1050.99, staffEdges: [] };
    assert.equal(model.staffEdgeMomentInfo(edge).timepoint, state.index.timepointRowById.get(2));
    const result = model.displayStaffFor(1);
    assert.equal(result.length, 1);
    assert.equal(result[0].deferredYear, 1100);
    assert.equal(result[0].deferredSuffix, '年始见');
    assert.equal(state.snapshot.staffEdges.length, 0);
  });
})();

// ── composition_model ──
await (async () => {
  const entities = [
    { id: 1, title: "尚书省", type: "机构" },
    { id: 2, title: "尚书省左司", type: "机构", source_order: 30 },
    { id: 3, title: "尚书省吏部", type: "机构", source_order: 10 },
    { id: 4, title: "尚书省户部", type: "机构", source_order: 20 },
    { id: 5, title: "吏部尚书左选", type: "机构", source_order: 11 },
    { id: 6, title: "司封司", type: "机构", source_order: 12 },
    { id: 7, title: "司封案", type: "机构", source_order: 13 },
    { id: 8, title: "共管库", type: "机构", source_order: 14 },
    { id: 10, title: "郎中", type: "官职" },
    { id: 11, title: "令史", type: "官职" },
    { id: 12, title: "书令史", type: "官职" },
    { id: 13, title: "主事", type: "官职" },
  ];

  const entityMap = new Map(entities.map((entity) => [entity.id, entity]));

  const titleOf = (id) => entityMap.get(id)?.title ?? "";

  const hierarchy = {
    1: [
      { id: 101, parent: 1, child: 2 },
      { id: 102, parent: 1, child: 4 },
      { id: 103, parent: 1, child: 3 },
    ],
    3: [
      { id: 301, parent: 3, child: 5 },
      { id: 302, parent: 3, child: 6 },
      { id: 303, parent: 3, child: 8 },
      { id: 304, parent: 3, child: 10 }, // 官职误作层级端点时必须排除
    ],
    4: [{ id: 401, parent: 4, child: 8 }],
    5: [{ id: 501, parent: 5, child: 7 }],
    7: [{ id: 701, parent: 7, child: 3 }], // 环路必须在当前路径终止
  };

  const childrenFor = (id) => hierarchy[id] || [];

  const staff = {
    1: [{ official: 13, staff_quota: 6, staff_type: "吏" }],
    3: [
      { official: 10, staff_quota: 1, staff_type: "官" },
      { official: 11, staff_quota: 14, staff_type: "吏" },
      { official: 12, staff_quota: 35, staff_type: "吏" },
    ],
    5: [{ official: 10, staff_quota: 1, staff_type: "职事官" }],
  };

  const staffFor = (id) => staff[id] || [];

  describe("quotaLabel", () => {
    it("规范常见员额", () => {
      assert.equal(quotaLabel(1), "一人");
      assert.equal(quotaLabel(10), "十人");
      assert.equal(quotaLabel(35), "35人");
      assert.equal(quotaLabel("二员"), "二员");
      assert.equal(quotaLabel("若干"), "若干人");
      assert.equal(quotaLabel(null), "");
    });
  });

  describe("officialKindOf", () => {
    it("只把数据库明确写出的类型映射到设计稿分类", () => {
      assert.equal(officialKindOf("差遣官"), "dispatch");
      assert.equal(officialKindOf("职事官"), "duty");
      assert.equal(officialKindOf("寄禄官"), "rank");
      assert.equal(officialKindOf("吏"), "clerk");
      assert.equal(officialKindOf("官"), "neutral");
    });
  });

  describe("staffTextOf", () => {
    it("官序列在前、吏序列在后并去重", () => {
      const { text, items } = staffTextOf(staff[3], entityMap, titleOf);
      assert.equal(text, "郎中一人，书令史35人，令史14人");
      assert.deepEqual(items.map((item) => item.kind), ["neutral", "clerk", "clerk"]);
    });
    it("同一官职多条边优先保留带员额的记录", () => {
      const edges = [
        { official: 10, staff_quota: null, staff_type: "官" },
        { official: 10, staff_quota: 1, staff_type: "官" },
        { official: 2, staff_quota: 1, staff_type: "官" },
      ];
      assert.equal(dedupeStaffEdges(edges, entityMap).length, 1);
      assert.equal(dedupeStaffEdges(edges, entityMap)[0].staff_quota, 1);
    });
  });

  describe("buildCompositionModel", () => {
    const model = buildCompositionModel({
      focusId: 1,
      entityMap,
      childrenFor,
      staffFor,
      titleOf,
    });

    it("各层机构按辞典条目行序排列，不按名称或边的先后", () => {
      // hierarchy[1] 的边序是 2、4、3，行序是 3、4、2。
      assert.deepEqual(model.sections.map((section) => section.id), [3, 4, 2]);
      assert.deepEqual(model.sections[0].columns.map((column) => column.id), [5, 6, 8]);
    });

    it("同一条目行序内按实体 id 排，不按名称拼音", () => {
      const sameEntry = new Map([
        [1, { id: 1, title: "三司", type: "机构", source_order: 978 }],
        [407, { id: 407, title: "盐铁", type: "机构", source_order: 978 }],
        [408, { id: 408, title: "度支", type: "机构", source_order: 978 }],
        [423, { id: 423, title: "三司衙司", type: "机构", source_order: 978 }],
        [500, { id: 500, title: "课利司", type: "机构", source_order: 2835 }],
        [600, { id: 600, title: "无条目司", type: "机构" }],
      ]);
      const edges = [600, 500, 423, 408, 407].map((child) => ({ id: child, parent: 1, child }));
      const ordered = buildCompositionModel({
        focusId: 1,
        entityMap: sameEntry,
        childrenFor: (id) => (id === 1 ? edges : []),
        staffFor: () => [],
        titleOf: (id) => sameEntry.get(id)?.title ?? "",
      });
      assert.deepEqual(ordered.sections.map((section) => section.id), [407, 408, 423, 500, 600]);
    });

    it("焦点的直接下级不论有无下级都同级成块", () => {
      assert.deepEqual(model.focusDirectLeaves, []);
      assert.deepEqual(model.sections.map((section) => section.id), [3, 4, 2]);
      const leftOffice = model.sections.find((section) => section.id === 2);
      assert.deepEqual(leftOffice.columns, []);
    });

    it("孙节点只保留在直接父列内部，不展平到部门同层", () => {
      const section = model.sections[0];
      assert.deepEqual(section.columns.map((column) => column.id), [5, 6, 8]);
      assert.deepEqual(section.columns[0].children.map((child) => child.id), [7]);
      assert.equal(section.columns.some((column) => column.id === 7), false);
      assert.equal(section.columns[0].parentId, 3);
      assert.equal(section.columns[0].children[0].parentId, 5);
    });

    it("同一机构有两个明确父机构时保留两个路径实例", () => {
      const underLi = model.sections[0].columns.find((node) => node.id === 8);
      const underHu = model.sections[1].columns.find((node) => node.id === 8);
      assert.ok(underLi && underHu);
      assert.notEqual(underLi.pathKey, underHu.pathKey);
      assert.equal(underLi.parentId, 3);
      assert.equal(underHu.parentId, 4);
    });

    it("路径内环路终止且官职端点不进入机构树", () => {
      const section = model.sections[0];
      const grandchild = section.columns[0].children[0];
      assert.equal(grandchild.children.length, 0);
      assert.equal(section.columns.some((node) => node.id === 10), false);
    });

    it("编制只属于当前节点，不从子孙汇总", () => {
      assert.equal(model.sections[0].staffText, "郎中一人，书令史35人，令史14人");
      assert.equal(model.sections[0].columns[0].staffText, "郎中一人");
      assert.equal(model.sections[0].columns[0].children[0].staffText, "编制未载");
    });

    it("焦点不存在时返回 null", () => {
      assert.equal(buildCompositionModel({
        focusId: 99, entityMap, childrenFor, staffFor, titleOf,
      }), null);
    });
  });
})();

// ── deferred_staff ──
await (async () => {
  const period = (start, end = start, time_type = "exact") => ({ start, end, time_type });

  const bukuStaff = [
    { id: 5585, org: 3260, official: 3261, staff_quota: 2, staff_type: "监官", periods: [period(1077)] },
    { id: 5586, org: 3260, official: 3262, staff_quota: 1, staff_type: "内侍", periods: [period(1077)] },
  ];

  test("关系生效年取两端较晚者，bounded 取上界", () => {
    assert.equal(staffEdgeEffectiveYear({ periods: [period(960), period(1077)] }), 1077);
    assert.equal(staffEdgeEffectiveYear({ periods: [period(1078, 1085, "bounded")] }), 1085);
    assert.equal(staffEdgeEffectiveYear({ periods: [] }), null);
  });

  test("机构当年无编制时返回最早一批后见编制", () => {
    const result = deferredStaffFor({
      orgId: 3260, year: 1060, currentStaffEdges: [], allStaffEdges: bukuStaff,
    });
    assert.deepEqual(result.map((edge) => [edge.official, edge.deferredYear]), [[3261, 1077], [3262, 1077]]);
  });

  test("机构当年已有编制时不提示，避免把正常的后续增设当成问题", () => {
    const result = deferredStaffFor({
      orgId: 3260, year: 1080, currentStaffEdges: [bukuStaff[0]], allStaffEdges: bukuStaff,
    });
    assert.deepEqual(result, []);
  });

  test("只取最早一批，并按官职去重、优先保留载有员额的关系", () => {
    const edges = [
      { id: 1, org: 9, official: 20, staff_quota: "", periods: [period(1000)] },
      { id: 2, org: 9, official: 20, staff_quota: 3, periods: [period(1000)] },
      { id: 3, org: 9, official: 21, staff_quota: 1, periods: [period(1082)] },
      { id: 4, org: 8, official: 22, staff_quota: 1, periods: [period(990)] },
    ];
    const result = deferredStaffFor({ orgId: 9, year: 980, currentStaffEdges: [], allStaffEdges: edges });
    assert.deepEqual(result.map((edge) => [edge.id, edge.deferredYear]), [[2, 1000]]);
  });

  test("年份无效时不提示", () => {
    assert.deepEqual(deferredStaffFor({ orgId: 3260, year: NaN, allStaffEdges: bukuStaff }), []);
  });

  test("按时刻比较时，同一年内晚于当前时刻才设的编制也算后见，并取最早一批", () => {
    // 总计司：闰十月二十五日置总计度使，次年置判官；当前为十月十六日。
    const staff = [
      { id: 1, org: 410, official: 432, staff_quota: 1 },
      { id: 2, org: 410, official: 468 },
    ];
    const moments = new Map([[1, 993.83], [2, 994]]);
    const result = deferredStaffFor({
      orgId: 410, year: 993, moment: 993.78, edgeMoment: (edge) => moments.get(edge.id),
      currentStaffEdges: [], allStaffEdges: staff,
    });
    assert.deepEqual(result.map((edge) => [edge.official, edge.deferredYear, edge.deferredMoment]), [[432, 993, 993.83]]);
    // 不给时刻时仍按年比较：同年的总计度使不算后见，只剩次年的判官。
    const byYear = deferredStaffFor({ orgId: 410, year: 993, currentStaffEdges: [], allStaffEdges: staff.map((edge, index) => ({
      ...edge, periods: [{ start: index ? 994 : 993, end: index ? 994 : 993, time_type: "exact" }],
    })) });
    assert.deepEqual(byYear.map((edge) => edge.official), [468]);
  });
})();

// ── staff_state ──
await (async () => {
  const point = (id, entityId, year, extra = {}) => ({ id, entity_id: entityId, time: `${year}年`, raw_time: `${year}年`,
    year_start: year, year_end: year, time_type: 'exact', event: '存续记载', event_type: 'record', lifecycle_effect: 'preserve', ...extra });

  const staff = (id, org, official, source, target) => ({ id, org, official, staff_quota: 2, staff_type: '官', periods: [],
    states: [{ id, subject_timepoint_id: source, object_timepoint_id: target }] });

  function fixture() {
    return {
      entities: [{ id: 1, title: '甲司', type: '机构' }, { id: 2, title: '判官', type: '官职' },
        { id: 3, title: '乙司', type: '机构' }, { id: 4, title: '甲司使', type: '官职' }, { id: 5, title: '甲司主簿', type: '官职' }],
      timepoints: {
        1: [point(11, 1, 1000, { event_type: 'establish', lifecycle_effect: 'activate' }), point(12, 1, 1120)],
        2: [point(21, 2, 1000), point(22, 2, 1090)],
        3: [point(31, 3, 1000, { event_type: 'establish', lifecycle_effect: 'activate' }), point(32, 3, 1090)],
        4: [point(41, 4, 1000), point(42, 4, 1080)],
        5: [point(51, 5, 1000, { time: '前期', year_end: 1010, time_type: 'bounded' }), point(52, 5, 1080)],
      },
      hierarchyEdges: [], evolutionEdges: [], collectiveEntityIds: [], collectiveInstanceEdges: [], changeRelations: [],
      staffEdges: [staff(101, 1, 2, 11, 21), staff(102, 3, 2, 32, 22), staff(103, 1, 4, 11, 41), staff(104, 1, 5, 11, 51)],
    };
  }

  const stateAt = (data, year, org, official) => {
    const snapshot = buildMomentSnapshot(data, year);
    const edge = snapshot.staffEdges.find((item) => item.org === org && item.official === official);
    return edge ? staffEdgeStateOf(data, snapshot, edge) : null;
  };

  test('四级状态取较弱者', () => {
    assert.equal(weakerState('certain', 'presumed'), 'presumed');
    assert.equal(weakerState('presumed', 'possible'), 'possible');
    assert.equal(weakerState('possible', 'weak'), 'weak');
    assert.equal(weakerState(null, 'possible'), 'possible');
  });

  test('通用官职看本机构这条编制自己的记载：此后推定，超过 30 年弱推定', () => {
    const data = fixture();
    assert.equal(stateAt(data, 1000, 1, 2), 'certain');
    // 判官本身到 1090 年仍有记载，但甲司判官只在 1000 年记过一次。
    assert.equal(stateAt(data, 1020, 1, 2), 'presumed');
    assert.equal(stateAt(data, 1040, 1, 2), 'weak');
  });

  test('专属官职以官职本身的存续为准', () => {
    const data = fixture();
    assert.equal(stateAt(data, 1040, 1, 4), 'certain');
    assert.equal(stateAt(data, 1081, 1, 4), 'presumed');
    // 跨过元丰改制即弱推定。
    assert.equal(stateAt(data, 1100, 1, 4), 'weak');
  });

  test('编制关系时间为模糊时期时，到区间终点前为可能', () => {
    const data = fixture();
    assert.equal(stateAt(data, 1005, 1, 5), 'possible');
    assert.equal(stateAt(data, 1040, 1, 5), 'certain');
  });
})();
