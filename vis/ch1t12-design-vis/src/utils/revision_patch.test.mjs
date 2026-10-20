import test from "node:test";
import assert from "node:assert/strict";
import { applyRevisionPreview } from "./revision_patch.js";
import { buildEvolutionModel } from "./evolution_model.js";
import { buildYearSnapshot } from "./snapshot.js";

const base = {
  entities: [
    { id: 1, title: "甲司", type: "机构" },
    { id: 2, title: "乙司", type: "机构" },
    { id: 3, title: "丙司", type: "机构" },
  ],
  timepoints: {
    1: [{ id: 10, time: "1000年", year_start: 1000, year_end: 1000 }],
    2: [{ id: 20, time: "1010年", year_start: 1010, year_end: 1010 }],
    3: [{ id: 30, time: "1020年", year_start: 1020, year_end: 1020 }],
  },
  preSongTimepoints: {},
  changeRelations: [{
    id: 100, relation_type: "前后演变", source: 1, target: 2,
    source_timepoint_id: 10, target_timepoint_id: 20,
  }],
  evolutionEdges: [{ id: 100, source: 1, target: 2, states: [] }],
  citations: { T10: [{ id: 1000, citation: "出处", quotation: "原文" }] },
};

test('层级改隶草稿保留聚合边的其他历史状态，只替换被修改关系且不生成双父虚影', () => {
  const point = (id, year) => ({id, time: `${year}年`, year_start: year, year_end: year,
    time_type: 'exact', event: '记载', lifecycle_effect: 'preserve'});
  const data = {
    entities: base.entities,
    timepoints: {1: [point(10, 1000), point(11, 1020)], 2: [point(20, 1000)], 3: [point(30, 1000)]},
    staffEdges: [], evolutionEdges: [], collectiveInstanceEdges: [],
    hierarchyEdges: [{id: 200, parent: 1, child: 2, periods: [{start: 1000, end: 1020}], states: [
      {id: 200, subject_timepoint_id: 10, object_timepoint_id: 20},
      {id: 201, subject_timepoint_id: 11, object_timepoint_id: 20},
    ]}],
    citations: {R200: [{id: 500, quotation: '乙隶甲'}]},
  };
  const before = {id: 200, relation_type: '上下级机构', subject_id: 10, object_id: 20, quotation: '乙隶甲'};
  const after = {...before, subject_id: 30};
  const result = applyRevisionPreview(data, {
    patch: {relationships: {upsert: [after], delete: []}},
    differences: [{action: 'update', target_table: 'Relationships', target_id: 200, before, after}],
  });
  assert.deepEqual(result.hierarchyEdges.map(edge => [edge.parent, edge.child, edge.states.map(state => state.id)]),
    [[1, 2, [201]], [3, 2, [200]]]);
  assert.equal(result.hierarchyEdges[1]._revision_status, 'modified');
  assert.equal(result.hierarchyEdges.some(edge => String(edge.id).startsWith('before:')), false);
  assert.deepEqual(buildYearSnapshot(result, 1010).hierarchyEdges.map(edge => [edge.parent, edge.child]), [[3, 2]]);
  assert.deepEqual(buildYearSnapshot(result, 1025).hierarchyEdges.map(edge => [edge.parent, edge.child]), [[1, 2]]);
  assert.deepEqual(buildYearSnapshot(data, 1010).hierarchyEdges.map(edge => [edge.parent, edge.child]), [[1, 2]]);
  assert.equal(result.citations.R200, data.citations.R200);
  assert.equal(data.hierarchyEdges[0].states.length, 2);
  assert.deepEqual(result.hierarchyEdges[0].periods.map(period => [period.start, period.end]), [[1020, 1020], [1000, 1000]]);
  assert.equal(applyRevisionPreview(data, {patch: {}}).hierarchyEdges[0], data.hierarchyEdges[0]);
});

test('层级关系删除仅移除对应状态，全部移除后不保留有效边', () => {
  const data = {...base, hierarchyEdges: [{id: 200, parent: 1, child: 2, states: [
    {id: 200, subject_timepoint_id: 10, object_timepoint_id: 20},
    {id: 201, subject_timepoint_id: 10, object_timepoint_id: 20},
  ]}]};
  const partial = applyRevisionPreview(data, {patch: {relationships: {delete: [200]}}});
  assert.deepEqual(partial.hierarchyEdges[0].states.map(state => state.id), [201]);
  assert.equal(partial.hierarchyEdges[0].id, 201);
  const removed = applyRevisionPreview(data, {patch: {relationships: {delete: [200, 201]}}});
  assert.deepEqual(removed.hierarchyEdges, []);
});

test("增量补丁只复制受影响时间点桶并保留原位置虚影", () => {
  const preview = {
    patch: {
      timepoints: { upsert: [{ id: 10, entity_id: 1, time: "1005年", year_start: 1005, year_end: 1005 }], delete: [] },
      relationships: { upsert: [], delete: [] },
      citations: { upsert: [], delete: [] },
    },
    differences: [{
      action: "update", target_table: "Timepoints", target_id: 10, automatic: false,
      before: { ...base.timepoints[1][0], entity_id: 1 },
      after: { ...base.timepoints[1][0], entity_id: 1, time: "1005年" },
    }],
    affected_entity_ids: [1],
  };
  const result = applyRevisionPreview(base, preview);
  assert.notEqual(result.timepoints, base.timepoints);
  assert.equal(result.timepoints[2], base.timepoints[2]);
  assert.equal(result.timepoints[1].find((row) => row.id === 10)._revision_status, "modified");
  assert.equal(result.timepoints[1].find((row) => row.id === "before:10")._revision_status, "before");
  assert.equal(base.timepoints[1].length, 1);
});

test("删除关系保留淡化虚影，新增关系绑定补丁后的端点实体", () => {
  const preview = {
    patch: {
      timepoints: { upsert: [], delete: [] },
      relationships: {
        upsert: [{ id: "tmp:r", subject_id: 20, object_id: 30, relation_type: "前后演变", quotation: "乙改丙" }],
        delete: [100],
      },
      citations: { upsert: [], delete: [] },
    },
    differences: [
      { action: "delete", target_table: "Relationships", target_id: 100, automatic: false, before: { id: 100, subject_id: 10, object_id: 20, relation_type: "前后演变" } },
      { action: "insert", target_table: "Relationships", target_id: "tmp:r", automatic: false, before: null, after: { id: "tmp:r", subject_id: 20, object_id: 30, relation_type: "前后演变" } },
    ],
  };
  const result = applyRevisionPreview(base, preview);
  const deleted = result.changeRelations.find((row) => row.id === "deleted:100");
  const added = result.changeRelations.find((row) => row.id === "tmp:r");
  assert.equal(deleted._revision_status, "deleted");
  assert.equal(added._revision_status, "added");
  assert.deepEqual([added.source, added.target], [2, 3]);
});

test("引用补丁按目标键增量合并", () => {
  const result = applyRevisionPreview(base, {
    patch: {
      timepoints: { upsert: [], delete: [] },
      relationships: { upsert: [], delete: [] },
      citations: {
        upsert: [{ id: "tmp:c", target_table: "Timepoints", target_id: 10, citation: "新出处", quotation: "新引文" }],
        delete: [1000],
      },
    },
    differences: [],
  });
  assert.equal(result.citations.T10.length, 1);
  assert.equal(result.citations.T10[0].citation, "新出处");
});

test("编制关系补丁同步更新信息带所用的编制边并保留修改前虚影", () => {
  const staffingBase = {
    ...base,
    entities: [...base.entities, { id: 4, title: "甲官", type: "官职" }],
    timepoints: {
      ...base.timepoints,
      4: [{ id: 40, entity_id: 4, time: "1010年", year_start: 1010, year_end: 1010 }],
    },
    staffEdges: [{
      id: 200,
      org: 1,
      official: 4,
      staff_quota: "一员",
      staff_type: "官",
      periods: [{ start: 1000, end: 1010 }],
      states: [{ id: 200, subject_timepoint_id: 10, object_timepoint_id: 40 }],
    }],
  };
  const preview = {
    patch: {
      timepoints: { upsert: [], delete: [] },
      relationships: {
        upsert: [{
          id: 200, subject_id: 10, object_id: 40, relation_type: "编制隶属",
          staff_quota: "二员", staff_type: "吏",
        }],
        delete: [],
      },
      citations: { upsert: [], delete: [] },
    },
    differences: [{
      action: "update", target_table: "Relationships", target_id: 200, automatic: false,
      before: {
        id: 200, subject_id: 10, object_id: 40, relation_type: "编制隶属",
        staff_quota: "一员", staff_type: "官",
      },
      after: {
        id: 200, subject_id: 10, object_id: 40, relation_type: "编制隶属",
        staff_quota: "二员", staff_type: "吏",
      },
    }],
  };
  const result = applyRevisionPreview(staffingBase, preview);
  const modified = result.staffEdges.find((edge) => edge.id === 200);
  const before = result.staffEdges.find((edge) => edge.id === "before:200");
  assert.equal(modified.staff_quota, "二员");
  assert.equal(modified.staff_type, "吏");
  assert.equal(modified._revision_status, "modified");
  assert.equal(before.staff_quota, "一员");
  assert.equal(before._revision_status, "before");
});

test("删除虚影仍可显示但不再终止实体生命周期", () => {
  const data = {
    entities: [{ id: 1, title: "甲司", type: "机构" }],
    timepoints: {
      1: [
        { id: 1, entity_id: 1, time: "1000年", year_start: 1000, year_end: 1000, time_type: "exact", event: "初置甲司", lifecycle_effect: "activate" },
        { id: "deleted:2", entity_id: 1, time: "1010年", year_start: 1010, year_end: 1010, time_type: "exact", event: "罢甲司", lifecycle_effect: "deactivate", _revision_status: "deleted" },
      ],
    },
    changeRelations: [],
  };
  const model = buildEvolutionModel(data, [1], { yearMin: 990, yearMax: 1030 });
  assert.equal(model.lanes[0].events.find((event) => event.id === "deleted:2").revisionStatus, "deleted");
  assert.equal(model.lanes[0].segments[0].endYear, 1030);
  assert.equal(model.lanes[0].segments[0].openEnd, true);
});

test("新四泳道的逐条关系同步草稿修改与删除，不修改原数据", () => {
  const data={...base,timelineRelations:[{id:100,subject_id:10,object_id:20,relation_type:'上下级机构'},{id:101,subject_id:10,object_id:30,relation_type:'编制隶属',staff_quota:1}]};
  const preview={patch:{relationships:{delete:[100],upsert:[{id:101,subject_id:10,object_id:30,relation_type:'编制隶属',staff_quota:3}]}}};
  const result=applyRevisionPreview(data,preview);
  assert.deepEqual(result.timelineRelations.map(r=>[r.id,r.staff_quota]),[[101,3]]);
  assert.equal(data.timelineRelations.length,2);
  assert.equal(data.timelineRelations[1].staff_quota,1);
});

test('timeline preview decodes SQLite JSON fields without mutating the source payload', async () => {
  const {normalizeTimelineEvent}=await import('./revision_patch.js');
  const row={id:15956,event_evidence_ids:'[10,11]',source_record_ids:'[{"table":"Relationships","id":4}]',field_overrides:'{"staff_quota":2}',staff_quota:2};
  const result=applyRevisionPreview({timelineEvents:[]},{patch:{timeline_events:{upsert:[row]}}});
  assert.deepEqual(result.timelineEvents[0].event_evidence_ids,[10,11]);
  assert.deepEqual(result.timelineEvents[0].source_record_ids,[{table:'Relationships',id:4}]);
  assert.deepEqual(result.timelineEvents[0].field_overrides,{staff_quota:2});
  assert.equal(typeof row.event_evidence_ids,'string');
  assert.deepEqual(normalizeTimelineEvent({event_evidence_ids:'bad'}).event_evidence_ids,[]);
});

test('commit summary defaults to active reasons and excludes undone groups',async()=>{
 const {revisionCommitSummary}=await import('./revision_patch.js');
 const draft={cursor:1,groups:[{position:1,reason:'据教坊词条修正隶属开始'},{position:2,reason:'已撤销的修改'}]};
 assert.equal(revisionCommitSummary('',draft),'据教坊词条修正隶属开始');
 assert.equal(revisionCommitSummary(' 人工填写 ',draft),'人工填写');
 assert.equal(revisionCommitSummary('',{...draft,cursor:0}),'');
});

test("草稿新增的官职实体并入实体表，编制边能指向它", () => {
  const preview = {
    patch: {
      entities: { upsert: [{ id: "tmp:official", title: "甲司吏", type: "官职", quotation: "甲司吏额34人" }], delete: [] },
      timepoints: { upsert: [{
        id: "tmp:point", entity_id: "tmp:official", time: "1004年", year_start: 1004, year_end: 1004,
      }], delete: [] },
      relationships: { upsert: [{
        id: "tmp:relation", subject_id: 10, object_id: "tmp:point",
        relation_type: "编制隶属", staff_quota: 34, staff_type: "吏",
      }], delete: [] },
    },
    differences: [],
  };
  const result = applyRevisionPreview({ ...base, staffEdges: [] }, preview);
  const official = result.entities.find((entity) => entity.id === "tmp:official");
  assert.equal(official.title, "甲司吏");
  assert.equal(official._revision_status, "added");
  assert.equal(result.entities.length, base.entities.length + 1);
  const edge = result.staffEdges.find((item) => item.official === "tmp:official");
  assert.equal(edge?.org, 1);
  assert.equal(edge?.staff_quota, 34);
});
