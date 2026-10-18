import assert from "node:assert/strict";
import test from "node:test";
import { buildTimescapeModel } from "./timescape_model.js";
import { timepointMoment } from "../utils/snapshot.js";

const institution = (id, title = `机构${id}`) => ({ id, title, type: "机构", category: "中央机构", institution_group: "制度组" });
const officer = (id, title = `官职${id}`) => ({ id, title, type: "官职" });
const point = (id, year, event_type = "establish", extra = {}) => ({ id, time: `${year}年`, year_start: year, year_end: year, time_type: "exact", event_type, lifecycle_effect: event_type === "abolish" ? "deactivate" : ["establish", "restore"].includes(event_type) ? "activate" : "preserve", event: event_type, ...extra });
const data = (entities, timepoints, extra = {}) => ({ entities, timepoints, hierarchyEdges: [], staffEdges: [], evolutionEdges: [], collectiveInstanceEdges: [], ...extra });
const build = (core, options = {}) => buildTimescapeModel(core, { start: 960, end: 1010, yieldControl: async () => {}, ...options });
const staff = (id, org, official, subject, object, extra = {}) => ({ id, org, official, periods: [], states: [{ id, subject_timepoint_id: subject, object_timepoint_id: object }], ...extra });

test("机构年内撤后复设保留断档，区间结束为排他端点", async () => {
  const a = point(1, 960), off = point(2, 983, "abolish", { month: 3 }), on = point(3, 983, "restore", { month: 10 });
  const model = await build(data([institution(1)], { 1: [a, off, on] }));
  const object = model.objects.find(item => item.key === "i:1");
  assert.deepEqual(object.segments.map(({ start, end }) => [start, end]), [[960, timepointMoment(off)], [timepointMoment(on), 1011]]);
  assert.equal(object.segments[0].uncertainEnd, false);
  assert.equal(object.segments[1].uncertainEnd, true);
});

test("同名官职按机构分线，未来编制不能倒填，机构撤销不添加虚假编制撤销事件", async () => {
  const core = data([institution(1), institution(2), officer(3, "主簿")], {
    1: [point(10, 960), point(11, 990, "abolish")],
    2: [point(20, 960), point(21, 980, "record")],
    3: [point(30, 970), point(31, 980, "record")],
  }, { staffEdges: [staff(100, 1, 3, 10, 30), staff(101, 2, 3, 21, 31)] });
  const model = await build(core);
  assert.equal(model.objects.find(item => item.key === "s:1:3").segments[0].start, 970);
  assert.equal(model.objects.find(item => item.key === "s:1:3").segments[0].end, 990);
  assert.equal(model.objects.find(item => item.key === "s:2:3").segments[0].start, 980);
  assert.deepEqual(model.events.filter(event => event.year === 990).map(event => event.objectKeys), [["i:1"]]);
  assert.deepEqual(model.events.find(event => event.id === "t:30").objectKeys, ["s:1:3"]);
});

test("未知年份保留事件而不捏造贯穿全宋的存续线，普通record不计变化", async () => {
  const model = await build(data([institution(1), institution(2)], {
    1: [point(10, null, "establish", { time_type: "undated", time: "未详" })],
    2: [point(20, 970, "record")],
  }));
  assert.equal(model.objects.find(item => item.key === "i:1").segments.length, 0);
  assert.equal(model.events.length, 1);
  assert.equal(model.events[0].year, null);
  assert.equal(model.events[0].timeType, "undated");
});

test("模糊纪年保留区间和不确定端点，不能冒充精确日期", async () => {
  const model = await build(data([institution(1)], { 1: [point(10, 980, "establish", { time_type: "bounded", year_end: 983, time: "某年号初" })] }));
  assert.equal(model.objects[0].segments[0].start, 983);
  assert.equal(model.objects[0].segments[0].uncertainStart, true);
  assert.equal(model.events[0].startYear, 980);
  assert.equal(model.events[0].endYear, 983);
  assert.equal(model.events[0].timeType, "bounded");
});

test("同一关系事件两端去重，多目标保留所有端点，不凭同年同文本合并其他事件", async () => {
  const p = point(10, 980, "split"), q = point(20, 980), r = point(30, 980), independent = point(40, 980);
  const model = await build(data([institution(1), institution(2), institution(3), institution(4)], { 1: [p], 2: [q], 3: [r], 4: [independent] }, {
    timelineRelations: [
      { id: 100, subject_id: 10, object_id: 20, relation_type: "前后演变", quotation: "分为两司" },
      { id: 101, subject_id: 10, object_id: 30, relation_type: "前后演变", quotation: "分为两司" },
    ],
  }));
  assert.equal(model.relations.length, 1);
  assert.deepEqual(model.relations[0].sourceKeys, ["i:1"]);
  assert.deepEqual(model.relations[0].targetKeys, ["i:2", "i:3"]);
  assert.deepEqual(model.relations[0].relationIds, [100, 101]);
  assert.equal(model.relations[0].kind, "前后演变");
  // Explicit creation points remain distinct unless the relationship itself
  // identifies the same kind of change; same-date membership is not proof.
  assert.equal(model.events.length, 4);
  assert.ok(model.events.some(event => event.id === "t:40"));
  assert.equal(model.events.find(event => event.id.startsWith("r:")).quotation, "分为两司");
});

test("早年来源点不能被未来的演变关系吞掉", async () => {
  const model = await build(data([institution(1), institution(2)], { 1: [point(10, 960)], 2: [point(20, 990)] }, {
    timelineRelations: [{ id: 100, subject_id: 10, object_id: 20, relation_type: "前后演变" }],
  }));
  assert.ok(model.events.some(event => event.id === "t:10" && event.year === 960));
});

test("同一编制关系两端的同次编制变化只计一次", async () => {
  const model = await build(data([institution(1), officer(2)], {
    1: [point(10, 960), point(11, 980, "staffing_change")],
    2: [point(20, 960), point(21, 980, "staffing_change")],
  }, { staffEdges: [staff(100, 1, 2, 10, 20, { staff_quota: 1 }), staff(101, 1, 2, 11, 21, { staff_quota: 2 })] }));
  const changes = model.events.filter(event => event.year === 980);
  assert.equal(changes.length, 1);
  assert.deepEqual(new Set(changes[0].timepointIds), new Set([11, 21]));
  assert.deepEqual(new Set(changes[0].objectKeys), new Set(["i:1", "s:1:2"]));
});

test("未知角色中性、吏首可优先于普通官；结果可传递给Worker", async () => {
  const core = data([institution(1), officer(2, "甲"), officer(3, "乙"), officer(4, "丙")], {
    1: [point(10, 960)], 2: [point(20, 960)], 3: [point(30, 960)], 4: [point(40, 960)],
  }, { staffEdges: [staff(100, 1, 2, 10, 20, { staff_type: "官" }), staff(101, 1, 3, 10, 30, { staff_type: "吏" }), staff(102, 1, 4, 10, 40)],
    dictionaryDefinitions: { 乙: { summary: "人吏名，吏人中地位最高。" } } });
  const model = await build(core);
  const chief = model.objects.find(item => item.entityId === 3);
  const ordinary = model.objects.find(item => item.entityId === 2);
  const unknown = model.objects.find(item => item.entityId === 4);
  assert.equal(chief.type, "clerk");
  assert.equal(chief.role, "chief_clerk");
  assert.ok(chief.priority > ordinary.priority);
  assert.equal(unknown.role, "unknown");
  assert.equal(unknown.priority, ordinary.priority);
  assert.deepEqual(structuredClone(model), model);
});

test("统称及其编制不冒充真实存续对象，真实未定年对象仍可搜索", async () => {
  const model = await build(data([institution(1, "诸寺"), institution(2, "未定年寺"), officer(3)], {
    1: [point(10, 960)], 2: [point(20, null, "establish", { time_type: "undated" })], 3: [point(30, 960)],
  }, { collectiveEntityIds: [1], staffEdges: [staff(100, 1, 3, 10, 30)] }));
  assert.equal(model.objects.some(object => object.key === "i:1" || object.orgId === 1), false);
  assert.equal(model.objects.find(object => object.key === "i:2").title, "未定年寺");
});

test("同年不同月的独立设置不能被关系事件吞掉，分支保留各端真实时刻", async () => {
  const early = point(10, 980, "establish", { month: 2 }), late = point(20, 980, "merge", { month: 10 });
  const model = await build(data([institution(1), institution(2)], { 1: [early], 2: [late] }, {
    timelineRelations: [{ id: 100, subject_id: 10, object_id: 20, relation_type: "演变·合并" }],
  }));
  assert.ok(model.events.some(event => event.id === "t:10"));
  assert.equal(model.relations[0].branches[0].sourceYear, timepointMoment(early));
  assert.equal(model.relations[0].branches[0].targetYear, timepointMoment(late));
});

test("多端点关系保留原始三条边，不能暗示第四条笛卡尔边", async () => {
  const model = await build(data([1, 2, 3, 4].map(id => institution(id)), {
    1: [point(10, 980, "merge")], 2: [point(20, 980, "merge")], 3: [point(30, 980, "merge")], 4: [point(40, 980, "merge")],
  }, { timelineRelations: [[10, 30], [20, 30], [10, 40]].map(([subject_id, object_id], index) => ({ id: index + 100, subject_id, object_id, relation_type: "前后演变" })) }));
  assert.equal(model.relations.length, 1);
  assert.deepEqual(model.relations[0].branches.map(branch => [branch.sourceKeys[0], branch.targetKeys[0]]), [["i:1", "i:3"], ["i:2", "i:3"], ["i:1", "i:4"]]);
});

test("通用官职对应多个机构时只给候选端点，不冒充已确认的跨机构笛卡尔关系", async () => {
  const model = await build(data([institution(1), institution(2), officer(3), officer(4)], {
    1: [point(10, 960)], 2: [point(20, 960)], 3: [point(30, 980, "rename")], 4: [point(40, 980, "rename")],
  }, { staffEdges: [staff(101, 1, 3, 10, 30), staff(102, 2, 3, 20, 30), staff(103, 1, 4, 10, 40), staff(104, 2, 4, 20, 40)],
    timelineRelations: [{ id: 200, subject_id: 30, object_id: 40, relation_type: "前后演变" }] }));
  assert.equal(model.relations.length, 1);
  assert.equal(model.relations[0].branches.length, 1);
  const branch = model.relations[0].branches[0];
  assert.equal(branch.ambiguousPairMapping, true);
  assert.deepEqual(branch.sourceKeys, ["s:1:3", "s:2:3"]);
  assert.deepEqual(branch.targetKeys, ["s:1:4", "s:2:4"]);
  assert.equal(model.events.find(event => event.id === "r:200").objectKeys.length, 4);
});

test("上级编制变化不会把没有实际变化的已有下属边也高亮", async () => {
  const model = await build(data([institution(1), officer(2)], {
    1: [point(10, 960), point(11, 980, "staffing_change")], 2: [point(20, 960), point(21, 980, "record")],
  }, { staffEdges: [staff(100, 1, 2, 10, 20, { staff_quota: 1 }), staff(101, 1, 2, 11, 21, { staff_quota: 1 })] }));
  assert.equal(model.relations.length, 0);
  assert.deepEqual(model.events.find(event => event.id === "t:11").objectKeys, ["i:1"]);
});

test("机构与官职分别排序，结构丰富机构不被长官身份压低；别人的长官陈述不升级机构角色", async () => {
  const core = data([institution(1), officer(2), ...Array.from({ length: 20 }, (_, i) => institution(i + 3))], {
    1: [point(10, 960, "establish", { event: "本机构改由其他长官掌管" })], 2: [point(20, 960)],
    ...Object.fromEntries(Array.from({ length: 20 }, (_, i) => [i + 3, [point(30 + i, 960)]])),
  }, { staffEdges: [staff(100, 1, 2, 10, 20, { staff_type: "长官" })],
    hierarchyEdges: Array.from({ length: 20 }, (_, i) => ({ parent: 1, child: i + 3, states: [{ id: 200 + i, subject_timepoint_id: 10, object_timepoint_id: 30 + i }] })) });
  const model = await build(core);
  const org = model.objects.find(object => object.key === "i:1"), head = model.objects.find(object => object.key === "s:1:2");
  assert.equal(org.role, "unknown");
  assert.ok(head.roleTier > org.roleTier);
  assert.equal(org.priority, 1);
  assert.ok(org.priority > model.objects.find(object => object.key === "i:3").priority);
  assert.equal(head.priorityFamily, "staff");
  assert.equal(org.priorityFamily, "institution");
});
