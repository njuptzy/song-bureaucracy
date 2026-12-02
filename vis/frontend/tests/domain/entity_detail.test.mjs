import { buildDataIndexes } from "../../src/domain/transition_model.js";
import assert from "node:assert/strict";
import test, { describe, it, test as test_4 } from "node:test";
import { detailHeaderLayout, buildInlineDetailValues, entityProfileRows, formatDutyFlowTrail, hasProfileContent, entityRoleLetter, createEntityRelationIndex, entityRelationDetails, relationTimeLabel, personnelKind, searchNavigationYear , evolutionSelectionComparison,
  formatYearOffset,
  resolveHierarchyReturnContext,
  resolveHierarchyReturnContexts,
  staffEdgesForEvolutionTimepoint,
  yearOffset, } from "../../src/domain/entity_detail.js";

// ── detail_header ──
await (async () => {
  describe("detailHeaderLayout", () => {
    it("短标题保留原有年份起点", () => {
      const layout = detailHeaderLayout({ titleWidth: 64, yearWidth: 126 });

      assert.equal(layout.yearX, 189.74);
      assert.equal(layout.yearY, 502.91);
      assert.equal(layout.stacked, false);
    });

    it("长标题按自然字宽把年份向右推，不压缩字形", () => {
      const layout = detailHeaderLayout({ titleWidth: 175, yearWidth: 82 });

      assert.equal(layout.yearX, 286.85);
      assert.equal(layout.yearY, 502.91);
      assert.equal(layout.stacked, false);
    });

    it("同排空间不足时把年份移到下一行", () => {
      const layout = detailHeaderLayout({ titleWidth: 240, yearWidth: 150 });

      assert.equal(layout.yearX, 99.85);
      assert.equal(layout.yearY, 525);
      assert.equal(layout.stacked, true);
    });

    it("演变关系纪年不受标题宽度影响，始终固定在下一行", () => {
      const layout = detailHeaderLayout({
        titleWidth: 64,
        yearWidth: 126,
        forceStacked: true,
      });

      assert.equal(layout.yearX, 99.85);
      assert.equal(layout.yearY, 525);
      assert.equal(layout.stacked, true);
    });

    it("顶边缺口不越过面板右边界", () => {
      const layout = detailHeaderLayout({ titleWidth: 330, yearWidth: 180 });

      assert.ok(layout.borderStartX <= 475.49);
    });
  });
})();

// ── detail_values ──
await (async () => {
  const base = () => ({ entity: {id:1,title:'甲机构'}, data: {timepoints:{}},
   resolvedDictionary: {entry:null,via:false,sourceEntries:[],decisions:[],unmatchedSources:[]},
   timepoints:[], snapshotPresent:true, year:1080, timepointActive:()=>true,
   staff:[],children:[],titleOf:id=>`机构${id}`,quotaText:edge=>`编制${edge.official}` });

  test('extracted events remain explicitly labelled and cannot become source duty text', () => {
   const input=base();input.timepoints=[{time:'元丰三年',event:'置甲机构'}];
   const result=buildInlineDetailValues(input);
   assert.match(result.origin,/无辞典原文.*抽取的事件摘要/);
   assert.equal(result.duty,'原文未载明确职掌。');
   assert.equal(result.source,'当前实体未匹配到辞典词条。');
  });

  test('future detail records do not overwrite an earlier snapshot and original wording is retained', () => {
   const input=base();input.resolvedDictionary.entry={title:'甲机构',duty:'掌原文职事。',origin:'原书沿革。'};
   input.data.timepoints[1]=[{id:1,year_start:1070,detail_duty:'较早职掌。'}, {id:2,year_start:1090,detail_duty:'后期职掌。'}];
   assert.equal(buildInlineDetailValues(input).duty,'较早职掌。');
   input.year=1060;
   assert.equal(buildInlineDetailValues(input).duty,'掌原文职事。');
   assert.equal(buildInlineDetailValues(input).origin,'原书沿革。');
  });
})();

// ── entity_profile ──
await (async () => {
  const data = {
    timepoints: {
      7: [
        { id: 2, time: '元丰新制', sort_order: 1082, attr_nature: '职事官', attr_system: '文官', attr_grade: '从三品' },
        { id: 1, time: '宋前期', sort_order: 960, attr_nature: '寄禄官', attr_system: '', attr_grade: '正四品上' },
        { id: 3, time: '南宋', sort_order: 1127, attr_nature: '', attr_system: '', attr_grade: '' },
      ],
    },
    entityProfiles: {
      7: {
        aliases: [{ id: 5, alias: '吏侍', kind: '简称', period: '', quotation: '②吏侍。' }],
        facts: [
          { id: 9, timepoint_id: 2, fact_type: 'duty', raw_time: '元丰新制', content: '分领左、右选', ref_title: '', quotation: '分领左、右选' },
          { id: 8, timepoint_id: 1, fact_type: 'appointment', content: '以朝官判', holder: '朝官', quotation: '以朝官判' },
        ],
      },
    },
    citations: { A5: [{ citation: '辞典第216页', quotation: '②吏侍。' }], T2: [{ citation: 'x' }] },
  };

  test('rows follow time order and merge class, system and grade per timepoint', () => {
    const rows = entityProfileRows(data, 7);
    assert.deepEqual(rows.classes.map(row => [row.time, row.nature, row.system, row.grade]),
      [['宋前期', '寄禄官', '', '正四品上'], ['元丰新制', '职事官', '文官', '从三品']]);
    assert.equal(rows.classes[1].citations.length, 1);
  });

  test('aliases, duties and appointments carry their own citations and timepoint time', () => {
    const rows = entityProfileRows(data, 7);
    assert.equal(rows.aliases[0].citations[0].citation, '辞典第216页');
    assert.equal(rows.duties[0].time, '元丰新制');
    assert.equal(rows.appointments[0].time, '时间未载', '原文无时间的事实不借用所挂时间点的纪年');
  });

  test('old databases without supplement data give an empty profile', () => {
    const rows = entityProfileRows({ timepoints: { 1: [{ id: 1, time: '宋初' }] } }, 1);
    assert.equal(hasProfileContent(rows), false);
  });

  test('personnel system decides the 官/吏 badge before older text fields', () => {
    const entity = { id: 1, type: '官职' };
    assert.equal(entityRoleLetter(entity, { timepoints: [{ year_start: 1000, attr_system: '吏人', attr_officer_type: '官' }] }), '吏');
    assert.equal(entityRoleLetter(entity, { timepoints: [{ year_start: 1000, attr_system: '内侍', attr_officer_type: '吏' }] }), '官');
    assert.equal(entityRoleLetter(entity, { timepoints: [{ year_start: 1000, attr_officer_type: '公吏' }] }), '吏');
  });
})();

// ── entity_relation_details ──
await (async () => {
  test('关系纪年保留原文，并区分确切年、区间和模糊解析锚点', () => {
    assert.equal(relationTimeLabel({ time: '开宝三年', time_type: 'exact', year_start: 970 }), '开宝三年（970年）');
    assert.equal(relationTimeLabel({ time: '宋初', time_type: 'bounded', year_start: 960, year_end: 997 }), '宋初（约960—997年）');
    assert.equal(relationTimeLabel({ time: '宋前期', time_type: 'bounded', year_start: 960, year_end: 960 }), '宋前期（推定锚点960年）');
    assert.equal(relationTimeLabel({ time: '某时期', time_type: 'range', year_start: 970, year_end: 980 }), '某时期（970—980年）');
    assert.equal(relationTimeLabel({ time: '未详', time_type: 'unknown', year_start: 960 }), '未详');
    assert.equal(relationTimeLabel({ time: '某年', time_type: 'exact', year_start: null }), '某年');
    assert.equal(relationTimeLabel(null), '时间未载');
  });

  test('关系两端分别显示解析年份，原始纪年字段不变', () => {
    const data = fixture();
    Object.assign(data.timepoints[1][0], { time_type: 'bounded', year_start: 960, year_end: 997 });
    Object.assign(data.timepoints[2][0], { time_type: 'exact', year_start: 1078, year_end: 1078 });
    const row = entityRelationDetails(data, 1)[0];
    assert.equal(row.sourceTime, '宋前期');
    assert.equal(row.sourceTimeLabel, '宋前期（约960—997年）');
    assert.equal(row.targetTimeLabel, '元丰元年（1078年）');
  });

  const fixture = () => ({
    entities: [{ id: 1, title: '甲' }, { id: 2, title: '乙' }, { id: 3, title: '丙' }],
    timepoints: { 1: [{ id: 10, time: '宋初', raw_time: '宋前期' }],
      2: [{ id: 20, time: '元丰元年' }, { id: 21, time: '元丰八年' }],
      3: [{ id: 30, time: '未知' }] },
    timelineRelations: [{ id: 100, subject_id: 10, object_id: 20, relation_type: '上下级机构' },
      { id: 101, subject_id: 30, object_id: 20, relation_type: '上下级机构' },
      { id: 102, subject_id: 21, object_id: 30, relation_type: '编制隶属', staff_quota: 0, staff_type: '官' }],
  });

  test('keeps every parent and both raw endpoint times, rather than choosing a display tree', () => {
    const data = fixture();
    const rows = entityRelationDetails(data, 2);
    assert.deepEqual(rows.map(row => [row.sourceId, row.targetId]), [[1, 2], [3, 2], [2, 3]]);
    assert.equal(rows[0].sourceTime, '宋前期');
    assert.equal(rows[0].targetTime, '元丰元年');
    assert.equal(rows[2].staffQuota, 0);
    assert.equal(rows[2].staffType, '官');
  });

  test('reads relation quotation from citations and preserves citation provenance', () => {
    const data = fixture();
    data.citations = { R100: [{ id: 4, citation: '辞典第1页', quotation: '引用原句', conflict_flag: 1 }] };
    const row = entityRelationDetails(data, 2)[0];
    assert.equal(row.quotation, '引用原句');
    assert.deepEqual(row.citations, data.citations.R100);
  });

  test('deduplicates repeated citation quotations for a relation', () => {
    const data = fixture();
    data.citations = { R101: [{ quotation: '证据甲' }, { quotation: '证据甲' }, { quotation: '证据乙' }] };
    const rows = entityRelationDetails(data, 2);
    assert.equal(rows[0].quotation, '');
    assert.equal(rows[1].quotation, '证据甲\n证据乙');
  });

  test('deduplicates only relation IDs, never same endpoints or different dates', () => {
    const data = fixture();
    data.timelineRelations.push({ ...data.timelineRelations[0] }, { ...data.timelineRelations[0], id: 103 });
    assert.deepEqual(entityRelationDetails(data, 2).map(row => row.id), [100, 101, 102, 103]);
  });

  test('uses explicit classified display type without guessing from event prose', () => {
    const data = fixture();
    data.changeRelations = [{ id: 100, display_relation_type: '前后演变（未分类）' }];
    assert.equal(entityRelationDetails(data, 1)[0].type, '前后演变（未分类）');
    assert.equal(entityRelationDetails(data, 2)[1].type, '上下级机构');
  });

  test('handles missing endpoint records and empty data without inventing dates or entities', () => {
    const data = fixture();
    delete data.timepoints[1];
    const row = entityRelationDetails(data, 2)[0];
    assert.equal(row.sourceId, null);
    assert.equal(row.sourceTitle, '来源实体未载');
    assert.equal(row.sourceTime, '时间未载');
    assert.deepEqual(entityRelationDetails({}, 1), []);
    assert.deepEqual(entityRelationDetails(data, 999), []);
  });

  test('multiple entity queries reuse one index without rescanning data or copying timepoint fields', () => {
    const data = fixture();
    Object.defineProperty(data.timepoints[1][0], 'unusedEvidence', {
      enumerable: true, get() { throw new Error('timepoints must not be spread'); },
    });
    const index = createEntityRelationIndex(data);
    for (const name of ['entities', 'timepoints', 'timelineRelations', 'changeRelations', 'citations']) {
      Object.defineProperty(data, name, { get() { throw new Error('query rescanned data'); } });
    }
    assert.deepEqual(index.rowsByEntity.get('1').map(row => row.id), [100]);
    assert.deepEqual(index.rowsByEntity.get('2').map(row => row.id), [100, 101, 102]);
    assert.equal(index.rowsByEntity.get('1')[0], index.rowsByEntity.get('2')[0]);
    assert.equal(index.entities.get('1').title, '甲');
    assert.equal(index.rawRelations.get('100').subject_id, 10);
  });

  test('a hydrated data snapshot rebuilds evidence without mutating the earlier index', () => {
    const data = fixture();
    const before = createEntityRelationIndex(data);
    const hydrated = { ...data,
      citations: { R100: [{ id: 8, quotation: '后载引文', citation: '宋史' }] } };
    const after = createEntityRelationIndex(hydrated);
    assert.equal(before.rowsByEntity.get('1')[0].quotation, '');
    assert.equal(after.rowsByEntity.get('1')[0].quotation, '后载引文');
    assert.equal(after.rowsByEntity.get('2')[0].citations[0].citation, '宋史');
  });

  test('self relations and duplicate IDs appear once per entity and raw rows retain the first record', () => {
    const data = fixture();
    const self = { id: 103, subject_id: 20, object_id: 21, relation_type: '前后演变' };
    const duplicate = { ...self, staff_type: 'duplicate' };
    data.timelineRelations.push(self, duplicate);
    const index = createEntityRelationIndex(data);
    assert.equal(index.rowsByEntity.get('2').filter(row => row.id === 103).length, 1);
    assert.equal(index.rowsByEntity.get('2').at(-1).staffType, '');
    assert.equal(index.rawRelations.get('103'), self);
  });

  test('duplicate relation IDs with distinct endpoints preserve each entity first matching row', () => {
    const data = fixture();
    data.timelineRelations.push({ id: 100, subject_id: 30, object_id: 21, relation_type: '编制隶属', staff_type: '第三实体首条' });
    const index = createEntityRelationIndex(data);
    assert.equal(index.rowsByEntity.get('2').find(row => row.id === 100).staffType, '');
    assert.equal(index.rowsByEntity.get('3').find(row => row.id === 100).staffType, '第三实体首条');
  });
})();

// ── entity_role_badge ──
await (async () => {
  const test = test_4;
  test('人员类型：含吏、公人、职役为吏，带官字仍作官', () => {
    assert.equal(personnelKind('吏'), '吏');
    assert.equal(personnelKind('公吏'), '吏');
    assert.equal(personnelKind('公人'), '吏');
    assert.equal(personnelKind('官或公吏'), '官');
    assert.equal(personnelKind('监官'), '官');
    assert.equal(personnelKind('乐工'), null);
  });

  test('徽标：机构为机；官职按当年编制、再按时间点判官吏', () => {
    assert.equal(entityRoleLetter({ id: 1, type: '机构' }), '机');
    const duliao = { id: 3275, type: '官职' };
    assert.equal(entityRoleLetter(duliao, { staffEdges: [{ official: 3275, staff_type: '吏' }] }), '吏');
    assert.equal(entityRoleLetter(duliao, { timepoints: [{ year_start: 960, attr_officer_type: '吏' }] }), '吏');
    // 专知官：当年在两处编制，一处记官或公吏，则作官
    assert.equal(entityRoleLetter(duliao, { staffEdges: [{ official: 3275, staff_type: '吏' }, { official: 3275, staff_type: '官或公吏' }] }), '官');
    // 按年份取最近的时间点
    const points = [{ year_start: 960, attr_officer_type: '职事官' }, { year_start: 1100, attr_officer_type: '公吏' }];
    assert.equal(entityRoleLetter(duliao, { timepoints: points, year: 1000 }), '官');
    assert.equal(entityRoleLetter(duliao, { timepoints: points, year: 1120 }), '吏');
    assert.equal(entityRoleLetter({ id: 9, type: '官职' }), '官');
    // 当年无编制、时间点无人员类型：退到各年全部编制
    assert.equal(entityRoleLetter(duliao, { allStaffEdges: [{ official: 3275, staff_type: '吏' }] }), '吏');
  });

  test('徽标：统称作“统”', () => {
    assert.equal(entityRoleLetter({ id: 5, type: '机构' }, { collectiveIds: new Set([5]) }), '统');
    assert.equal(entityRoleLetter({ id: 6, type: '机构' }, { collectiveIds: new Set([5]) }), '机');
  });
})();

// ── search_navigation ──
await (async () => {
  const options = {minYear:960,maxYear:1279,timepoints:[{year_start:1003},{year_start:980},{year_start:986}],isVisible:year=>year===980};

  test('搜索定位首次出现，不按输入顺序或当前年份排序',()=>assert.equal(searchNavigationYear({...options,isVisible:()=>true}),980));

  test('过滤不存在的快照，不把罢废记载直接当可定位年份',()=>assert.equal(searchNavigationYear({...options,isVisible:year=>year>=1003}),1003));

  test('空纪年和范围外年份不参与定位',()=>assert.equal(searchNavigationYear({...options,timepoints:[{year_start:null},{year_start:''},{year_start:900},{year_start:1050},{year_start:1000},{year_start:1300}],isVisible:()=>true}),1000));

  test('没有可见历史快照时不捏造定位年份',()=>assert.equal(searchNavigationYear({...options,isVisible:()=>false}),null));
})();


test("入口年份距离使用带符号年份差", () => {
  assert.equal(formatYearOffset(1069, 1069), "同年");
  assert.equal(formatYearOffset(1069, 1080), "+11年");
  assert.equal(formatYearOffset(1069, 1058), "-11年");
  assert.equal(formatYearOffset(1069, null), "距入口年份未定");
  assert.equal(yearOffset(1069, 1080), 11);
});

test("选中事件返回入口距离", () => {
  const comparison = evolutionSelectionComparison({
    kind: "timepoint",
    item: { effectiveYear: 1080 },
  }, 1069);
  assert.deepEqual(comparison, {
    kind: "timepoint",
    year: 1080,
    offset: 11,
    label: "+11年",
  });
});

test("选中复合事件返回入口距离与年份", () => {
  const comparison = evolutionSelectionComparison({
    kind: "composite-event",
    item: { yearStart: 1082 },
  }, 1069);
  assert.deepEqual(comparison, {
    kind: "timepoint",
    year: 1082,
    offset: 13,
    label: "+13年",
  });
});

test("多端点关系分别保留来源和目标距离", () => {
  const comparison = evolutionSelectionComparison({
    kind: "relation",
    item: {
      sourcePoints: [{ entityId: 1, effectiveYear: 1069 }],
      targetPoints: [
        { entityId: 2, effectiveYear: 1080 },
        { entityId: 3, effectiveYear: null },
      ],
    },
  }, 1069);
  assert.deepEqual(comparison.endpoints.map(({ role, entityId, label }) => (
    [role, entityId, label]
  )), [
    ["source", 1, "同年"],
    ["target", 2, "+11年"],
    ["target", 3, "距入口年份未定"],
  ]);
});

test("机构和官职都能解析为当前层级中的机构路径", () => {
  const entities = [
    { id: 1, title: "上级", type: "机构", category: "中央机构" },
    { id: 2, title: "下属", type: "机构", category: "中央机构" },
    { id: 3, title: "官职", type: "官职" },
  ];
  const hierarchyEdges = [{ id: 10, parent: 1, child: 2 }];
  const staffEdges = [{ org: 2, official: 3 }];
  assert.deepEqual(
    resolveHierarchyReturnContext({
      entityId: 3,
      entities,
      hierarchyEdges,
      staffEdges,
      activeEntityIds: new Set([1, 2, 3]),
    }),
    {
      requestedEntityId: 3,
      institutionId: 2,
      institutionTitle: "下属",
      rootId: 1,
      path: [1, 2],
      active: true,
    },
  );
});

test("入口年份中机构不存续时返回 inactive 而不制造节点", () => {
  const context = resolveHierarchyReturnContext({
    entityId: 2,
    entities: [
      { id: 1, type: "机构" },
      { id: 2, type: "机构" },
    ],
    hierarchyEdges: [{ parent: 1, child: 2 }],
    activeEntityIds: new Set([1]),
  });
  assert.equal(context.active, false);
  assert.deepEqual(context.path, [1, 2]);
});

test("官职只从传入年份快照的编制关系解析机构", () => {
  const entities = [
    { id: 1, title: "甲机构", type: "机构" },
    { id: 2, title: "乙机构", type: "机构" },
    { id: 3, title: "官职", type: "官职" },
  ];
  assert.equal(resolveHierarchyReturnContext({
    entityId: 3,
    entities,
    staffEdges: [{ org: 2, official: 3 }],
  }).institutionId, 2);
  assert.equal(resolveHierarchyReturnContext({
    entityId: 3,
    entities,
    staffEdges: [],
  }), null);
});

test("官职同年有多个编制机构时完整返回而不擅自选择", () => {
  const contexts = resolveHierarchyReturnContexts({
    entityId: 3,
    entities: [
      { id: 1, title: "甲机构", type: "机构" },
      { id: 2, title: "乙机构", type: "机构" },
      { id: 3, title: "官职", type: "官职" },
    ],
    staffEdges: [
      { org: 1, official: 3 },
      { org: 2, official: 3 },
      { org: 2, official: 3 },
    ],
  });
  assert.deepEqual(
    contexts.map(({ institutionId, institutionTitle }) => [institutionId, institutionTitle]),
    [[1, "甲机构"], [2, "乙机构"]],
  );
  assert.equal(resolveHierarchyReturnContext({
    entityId: 3,
    entities: [
      { id: 1, title: "甲机构", type: "机构" },
      { id: 2, title: "乙机构", type: "机构" },
      { id: 3, title: "官职", type: "官职" },
    ],
    staffEdges: [{ org: 1, official: 3 }, { org: 2, official: 3 }],
  }), null);
});

test("官职时间点优先使用该点直接挂接且当年仍有效的编制", () => {
  const selected = staffEdgesForEvolutionTimepoint({
    officialId: 3,
    timepointId: 30,
    staffEdges: [
      { org: 1, official: 3, states: [{ object_timepoint_id: 30 }] },
      { org: 2, official: 3, states: [{ object_timepoint_id: 31 }] },
      { org: 4, official: 3, states: [{ object_timepoint_id: 30 }] },
    ],
    snapshotStaffEdges: [
      { org: 1, official: 3 },
      { org: 2, official: 3 },
    ],
  });
  assert.deepEqual(selected.map((edge) => edge.org), [1]);
});

test("官职时间点没有直接编制关系时回退到该年全部有效编制", () => {
  const selected = staffEdgesForEvolutionTimepoint({
    officialId: 3,
    timepointId: 30,
    staffEdges: [{ org: 1, official: 3, states: [{ object_timepoint_id: 31 }] }],
    snapshotStaffEdges: [
      { org: 1, official: 3 },
      { org: 2, official: 3 },
      { org: 4, official: 5 },
    ],
  });
  assert.deepEqual(selected.map((edge) => edge.org), [1, 2]);
});

test("entityProfileRows 正确整理职事跨体脉线、同体异名与数据冲突提示", () => {
  const data = {
    timepoints: { "1": [] },
    entityProfiles: {
      "1": {
        aliases: [],
        facts: [],
        canonicalSiblings: [{ id: 2, title: "内药局", type: "机构" }],
        conflicts: [{ id: 9, conflictType: "dictionary_conflict", summary: "辞典记载冲突" }],
        dutyFlows: [
          {
            id: 10,
            canonicalName: "供御汤药",
            category: "宫禁供奉",
            description: "合和供御汤药",
            flow: [
              { holderEntityId: 1, holderTitle: "御药院", time: "崇宁二年五月九日", edgeAction: "revoke", isShared: false, quotation: "供御汤药事划归尚药局", citation: "《宋代官制辞典》第293页" },
              { holderEntityId: 3, holderTitle: "尚药局", time: "崇宁二年五月九日", edgeAction: "assign", isShared: true, quotation: "", citation: "" },
            ],
            evolutions: [{ id: 1, opType: "split", otherDutyName: "生药配制", time: "崇宁二年" }],
          },
        ],
      },
    },
  };
  const rows = entityProfileRows(data, 1);
  assert.equal(hasProfileContent(rows), true);
  assert.equal(rows.canonicalSiblings.length, 1);
  assert.equal(rows.conflicts.length, 1);
  assert.equal(rows.dutyFlows.length, 1);
  assert.equal(
    formatDutyFlowTrail(rows.dutyFlows[0]),
    "御药院（崇宁二年五月九日·转出/罢止） → 尚药局（崇宁二年五月九日·承接·共掌）",
  );
  assert.equal(rows.dutyFlows[0].citations.length, 1);
});
