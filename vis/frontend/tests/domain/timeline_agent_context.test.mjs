import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { hierarchy } from "d3";
import {
  buildTimepointTimelineSeed,
  buildRelationTimelineSeed,
  buildCaseChangeTimelineSeed,
  buildCanvasViewSnapshotSummary,
  buildCanvasViewAgentSeed,
} from "../../src/domain/timeline_agent_context.js";
import { buildRevisionAgentTurn } from "../../src/domain/revision_agent_context.js";
import { layoutHierarchy } from "../../src/layout/hierarchy_layout.js";
import { collectDisplayedHierarchy } from "../../src/views/hierarchy/renderer.js";

function makeFixture() {
  const entities = [
    { id: 1860, title: "左藏库", type: "机构" },
    { id: 5164, title: "左藏库使", type: "官职" },
    { id: 1859, title: "户部", type: "机构" },
  ];
  const entityMap = new Map(entities.map((e) => [e.id, e]));
  const ownerByTp = new Map([
    [26511, 1860],
    [26512, 1860],
    [7001, 5164],
    [8001, 1859],
  ]);
  const data = {
    entities,
    timepoints: {
      "1860": [
        {
          id: 26511,
          raw_time: "宋初",
          year_start: 960,
          year_end: 976,
          time_type: "bounded",
          event: "左藏库使主掌左藏库出纳",
          lifecycle_effect: "attest",
          change_group: "存续见载",
          change_type: "机构见存",
          event_type: "机构见存",
          change_review_status: "已核",
        },
        {
          id: 26512,
          raw_time: "",
          year_start: null,
          year_end: null,
          event: "分掌内廷钱帛",
          lifecycle_effect: "attest",
          event_type: "职责补充",
          duty_state: "full",
        },
      ],
      "5164": [
        {
          id: 7001,
          raw_time: "宋初",
          year_start: 960,
          year_end: 976,
          event: "置左藏库使",
          lifecycle_effect: "activate",
        },
      ],
      "1859": [
        {
          id: 8001,
          raw_time: "宋初",
          year_start: 960,
          year_end: 976,
          event: "户部领左藏库",
          lifecycle_effect: "preserve",
        },
      ],
    },
    timelineRelations: [
      {
        id: 8065,
        subject_tp_id: 7001,
        object_tp_id: 26511,
        source: 5164,
        target: 1860,
        relation_type: "上下级机构",
        edge_action: "attach",
        change_group: "层级隶属",
        change_type: "上下级机构见存",
      },
      {
        id: 9001,
        subject_tp_id: 8001,
        object_tp_id: 26511,
        source: 1859,
        target: 1860,
        relation_type: "上下级机构",
        edge_action: "attach",
        _revision_status: "deleted",
      },
    ],
    changeRelations: [],
    citations: {
      T26511: [
        {
          id: 1,
          citation: "《宋代官制辞典》第366页「左藏库」条",
          quotation: "宋初置左藏库使以主之。",
        },
      ],
      R8065: [
        {
          id: 2,
          citation: "《宋代官制辞典》第366页「左藏库」条",
          quotation: "左藏库隶左藏库使。",
        },
      ],
    },
  };
  return {
    data,
    entityMap,
    entities,
    timepointOwner: (tpId) => ownerByTp.get(Number(tpId)) ?? null,
  };
}

test("buildTimepointTimelineSeed mounts full dated and undated record context without deleted relations", () => {
  const { data, entityMap, entities, timepointOwner } = makeFixture();
  const datedSeed = buildTimepointTimelineSeed({
    entity: entities[0],
    event: { id: 26511, year: 960, item: data.timepoints["1860"][0] },
    year: 960,
    data,
    entityMap,
    timepointOwner,
  });
  assert.equal(datedSeed.source, "timeline");
  assert.equal(datedSeed.kind, "timepoint");
  assert.equal(datedSeed.autoOpen, false);
  assert.equal(datedSeed.autoFocus, false);
  assert.equal(datedSeed.entityId, 1860);
  assert.equal(datedSeed.year, 960);
  assert.deepEqual(datedSeed.relatedEntityIds, [1860, 5164]);
  assert.match(datedSeed.issueBadge, /时间线记载.*#T26511/);
  assert.match(datedSeed.prompt, /左藏库 \(#1860, 机构\)/);
  assert.match(datedSeed.prompt, /#T26511/);
  assert.match(datedSeed.prompt, /宋初置左藏库使以主之/);
  assert.match(datedSeed.prompt, /R8065：relation_type=上下级机构/);
  assert.match(datedSeed.prompt, /左藏库使 \(#5164, 官职\) \[T7001\] → 左藏库 \(#1860, 机构\) \[T26511\]/);
  assert.doesNotMatch(datedSeed.prompt, /R9001/);

  const undatedSeed = buildTimepointTimelineSeed({
    entity: entities[0],
    event: { id: 26512, year: null, item: data.timepoints["1860"][1] },
    year: null,
    data,
    entityMap,
    timepointOwner,
  });
  assert.equal(undatedSeed.year, null);
  assert.match(undatedSeed.issueBadge, /无纪年.*#T26512/);
  assert.match(undatedSeed.prompt, /duty_state=full/);
});

test("buildRelationTimelineSeed mounts endpoints, entity types, anchor timepoints, and citations", () => {
  const { data, entityMap, entities, timepointOwner } = makeFixture();
  const relSeed = buildRelationTimelineSeed({
    relation: data.timelineRelations[0],
    year: 960,
    selectedEntity: entities[0],
    data,
    entityMap,
    timepointOwner,
  });
  assert.equal(relSeed.source, "timeline");
  assert.equal(relSeed.kind, "relation");
  assert.equal(relSeed.relationId, 8065);
  assert.deepEqual(relSeed.relatedEntityIds, [1860, 5164]);
  assert.match(relSeed.issueBadge, /R8065 左藏库使→左藏库/);
  assert.match(relSeed.prompt, /左藏库使 \(#5164, 官职\) \[T7001\] → 左藏库 \(#1860, 机构\) \[T26511\]/);
  assert.match(relSeed.prompt, /源端时间点 #T7001/);
  assert.match(relSeed.prompt, /目标时间点 #T26511/);
  assert.match(relSeed.prompt, /左藏库隶左藏库使/);
});

test("buildCaseChangeTimelineSeed expands referenced timepoints, relations, and quotes", () => {
  const { data, entityMap, timepointOwner } = makeFixture();
  const caseSeed = buildCaseChangeTimelineSeed({
    item: {
      id: "cc-1",
      year: 960,
      yearText: "960年",
      time: "宋初",
      group: "层级隶属",
      type: "上下级机构见存",
      reviewState: "待核",
      description: "左藏库使隶左藏库",
      entityIds: [1860, 5164],
      timepointIds: [26511, 7001],
      relationIds: [8065],
      issues: ["官职误作机构"],
      quotes: [{ text: "左藏库隶左藏库使。", source: "第366页「左藏库」条" }],
    },
    selectedEntityId: 1860,
    year: 960,
    data,
    entityMap,
    timepointOwner,
  });
  assert.equal(caseSeed.source, "timeline");
  assert.equal(caseSeed.kind, "case_change");
  assert.equal(caseSeed.relationId, 8065);
  assert.deepEqual(caseSeed.timepointIds, [26511, 7001]);
  assert.match(caseSeed.issueBadge, /全案变化.*宋初/);
  assert.match(caseSeed.prompt, /#T26511（左藏库 \(#1860, 机构\)）/);
  assert.match(caseSeed.prompt, /R8065：relation_type=上下级机构/);
  assert.match(caseSeed.prompt, /官职误作机构/);
});

test("buildCanvasViewSnapshotSummary and buildCanvasViewAgentSeed support Hierarchy and Composition views", () => {
  const { data, entityMap, timepointOwner } = makeFixture();

  // 1) 层级视图：记录机构的画布上级状态。
  const hierSeed = buildCanvasViewAgentSeed({
    viewMode: "hierarchy",
    kind: "entity",
    entity: entityMap.get(1860),
    year: 980,
    rangeLabel: "980年",
    hierarchyEdges: [],
    staffEdges: [{ id: 8065, org: 1860, official: 5164, staff_quota: "2人", staff_role: "长官" }],
    activeTimepoints: data.timepoints["1860"],
    data,
    entityMap,
    timepointOwner,
  });
  assert.equal(hierSeed.source, "canvas_view");
  assert.equal(hierSeed.viewMode, "hierarchy");
  assert.equal(hierSeed.autoOpen, true);
  assert.equal(hierSeed.autoFocus, true);
  assert.match(hierSeed.issueBadge, /层级视图 · 左藏库（980年）/);
  assert.match(hierSeed.prompt, /画布无可见历史上级/);
  assert.match(hierSeed.prompt, /左藏库使 \(#5164, 官职\)\[R8065,2人·长官\]/);

  // 2) 编制视图：选中官职胶囊时自动带出所属机构编制边
  const compOfficerSnap = buildCanvasViewSnapshotSummary({
    viewMode: "composition",
    entity: entityMap.get(5164),
    year: 980,
    rangeLabel: "980年",
    hierarchyEdges: [],
    staffEdges: [{ id: 8065, org: 1860, official: 5164, staff_quota: "2人", staff_role: "长官" }],
    activeTimepoints: data.timepoints["5164"],
    entityMap,
  });
  assert.match(compOfficerSnap, /编制视图 · 980年/);
  assert.match(compOfficerSnap, /当前截面所属机构与编制边.*左藏库 \(#1860, 机构\) \[R8065，2人 · 长官\]/);

  // 3) 层级视图连线：点击父→子连线直接带出关联边 ID 与逐字引文
  const hierarchyEdge = { id: 8065, parent: 5164, child: 1860, sourceRelationIds: [8065] };
  const linkSeed = buildCanvasViewAgentSeed({
    viewMode: "hierarchy",
    kind: "hierarchy_link",
    entity: entityMap.get(1860),
    hierarchyEdge,
    hierarchyEdges: [hierarchyEdge],
    hierarchyTargetVisible: true,
    year: 965,
    rangeLabel: "965年",
    data,
    entityMap,
    timepointOwner,
  });
  assert.equal(linkSeed.source, "canvas_view");
  assert.equal(linkSeed.autoOpen, true);
  assert.deepEqual(linkSeed.relationIds, [8065]);
  assert.match(linkSeed.issueBadge, /层级视图 · 左藏库使 → 左藏库/);
  assert.match(linkSeed.prompt, /左藏库隶左藏库使/);
  const turn = buildRevisionAgentTurn({
    seed: linkSeed,
    canvasYear: 1082,
    viewMode: "hierarchy",
    getViewSnapshot: () => assert.fail("发送时的画布已切换年份"),
  });
  assert.match(turn.context.view_snapshot, /965年[\s\S]*直属上级机构.*左藏库使 \(#5164, 官职\) \[R8065\]/);
});

test("层级核查带上画出的真实上级，区分虚拟分组中的根机构和折叠成员", () => {
  const fixtures = JSON.parse(readFileSync(new URL("../../src/layout/fixtures/hierarchy-baseline.json", import.meta.url), "utf8"));
  const fixture = fixtures.cases.find(({ name }) => name === "grouped-inline-virtual-and-collapsed");
  const { hierarchyNodes, linksFromNode } = layoutHierarchy(hierarchy(fixture.forest), {
    ...fixture.options,
    compositionGeometries: new Map(fixture.compositions),
    indicatorLayouts: new Map(fixture.indicators),
  });
  const display = collectDisplayedHierarchy(hierarchyNodes, hierarchyNodes.flatMap(linksFromNode), [
    { id: 21, parent: 1, child: 3 },
    { id: 22, parent: 1, child: 4 },
    { id: 23, parent: 6, child: 3 },
  ]);
  const entityMap = new Map([1, 2, 3, 4, 6].map((id) => [
    id, { id, title: `机构${id}`, type: "机构" },
  ]));
  const summary = (id) => buildCanvasViewSnapshotSummary({
    entity: entityMap.get(id),
    entityMap,
    year: 1082,
    hierarchyEdges: display.edges,
    hierarchyTargetVisible: display.entityIds.has(id),
  });

  assert.match(summary(3), /层级视图 · 1082年[\s\S]*直属上级机构.*机构1 \(#1, 机构\) \[R21\]/);
  assert.doesNotMatch(summary(3), /R23|制度组|下级虚拟组/);
  assert.match(summary(2), /画布无可见历史上级/);
  assert.match(summary(4), /当前实体未出现在该画布截面/);
  assert.doesNotMatch(summary(4), /画布无可见历史上级|R22/);
});
