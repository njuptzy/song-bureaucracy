import test from "node:test";
import assert from "node:assert/strict";
import { cases, fixtureFor } from "../../scripts/fixtures/evolution_rule_cases.mjs";
import { prepareTrackView } from "../../src/institution_evolution/track_view/pipeline.js";
import { PAL } from "../../src/institution_evolution/track_view/scene.js";
import { endCapOf, isAbolishExitKind, startCapOf } from "../../src/institution_evolution/track_view/transition_semantics.js";
import { axisLabelOf, isDutyCode, isOfficeDutyCode, isStaffOpCode, isTrunkTransformCode } from "../../src/institution_evolution/evolution_rules.js";

const sample = key => fixtureFor(cases.find(c => c.key === key));
const draw = (raw, channel = "both") => prepareTrackView(raw, { width: 780, channel });
const sorted = values => [...values].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
const children = nodes => nodes.flatMap(node => node.children ?? []);
const marks = view => children(view.scene.layers.callouts.filter(n => n.attrs["data-subtype"] != null));
const dashed = node => Boolean(node.attrs["stroke-dasharray"]);
const paths = nodes => nodes.filter(n => n.tag === "path" && n.attrs.d);
const pathBetween = (view, source, target) => view.geo.ribbons
  .some(rb => rb.tr.sourceEntity === source && rb.tr.targetEntity === target);

test("缺少端点、纪年或可见图元时，不得以交互热区冒充完整覆盖", () => {
  const partial = sample("13a");
  partial.orgs = partial.orgs.filter(o => o.id !== 2);
  assert.equal(draw(partial).coverage[0].status,"annotated");
  const undated = sample("14+");
  Object.assign(undated.atomicOperations[0],{moment:null,time:"年月未载"});
  const v = draw(undated);
  assert.equal(v.coverage[0].status,"undated");
  assert.ok(v.scene.layers.callouts.some(n => n.meta?.tip?.includes("年月未载")));
  assert.equal(v.geo.veins.length,0);
  const noValue = sample("25");
  noValue.atomicOperations[0].payload = {};
  assert.equal(draw(noValue).coverage[0].status,"annotated");
});

test("存在证据分段只改变墨韵笔画，不能制造新事件或断开轨道", () => {
  const raw = sample("10");
  raw.orgs[1].existence = [
    {start:1000,end:1010,state:"possible"},{start:1010,end:1020,state:"certain"},
    {start:1020,end:1030,state:"presumed"},{start:1030,end:1040,state:"weak"},
  ];
  const v = draw(raw);
  const bands = v.scene.layers.bands.filter(n=>n.attrs["data-entity-id"] === 2);
  assert.equal(bands.length,1);
  const edge = bands[0].children.find(n => n.attrs["data-existence"] && n.attrs.class?.includes("tv-edge"));
  assert.ok(edge, "存在证据分段应通过单条连续渐变边线表达");
  assert.ok(!dashed(edge), "墨韵语法下 possible/presumed/weak 不再使用蚂蚁虚线外框");
  assert.ok(!edge.attrs["clip-path"], "连续渐变表达存在证据，不再用硬切 clipPath 制造竖向断层");
  const gradMatch = String(edge.attrs.stroke || "").match(/^url\(#([^)]+)\)$/);
  assert.ok(gradMatch, "存在证据分段应生成 userSpaceOnUse 水平渐变边线");
  const gradDef = v.scene.extraDefs.match(new RegExp(`<linearGradient id="${gradMatch[1]}"[^>]*>([\\s\\S]*?)</linearGradient>`));
  assert.ok(gradDef, "extraDefs 中应包含对应渐变定义");
  const ops = [...gradDef[1].matchAll(/stop-opacity="([\d.]+)"/g)].map(m => Number(m[1]));
  assert.ok(ops.some(op => op >= 0.65 && op <= 0.8), "possible 前段应呈柔和次浓墨色");
  assert.ok(ops.some(op => op === 1), "certain 中段应呈满墨 1.0");
  assert.ok(ops.some(op => op < 0.3), "weak 末段应平滑衰减至极淡墨色 (<0.3)");
  assert.deepEqual(v.coverage.map(e=>e.code),[10]);
});

test("同刻改置：无事件 ID 的两条关系不能冒充多对多变革", () => {
  const raw = sample("03");
  const parent = {id:9, title:"总司", intervals:[{start:1000,end:1040,parents:[]}]};
  raw.meta.case.rootIds = raw.meta.case.rootIdentityIds = raw.roots = [9];
  const pair = raw.orgs.map(o=>({...o,scopeRole:"related",intervals:o.intervals.map(s=>({...s,parents:[9]}))}));
  raw.orgs = [parent,...pair,...pair.map(o=>({...o,id:o.id+2,title:"另"+o.title}))];
  raw.links = [];
  const first = {...raw.atomicOperations[0],eventId:null};
  raw.atomicOperations = [first,{...first,id:first.id+1,sourceIds:[3],targetIds:[4],entityId:3}];
  const separate = draw(raw);
  assert.deepEqual(separate.geo.ribbons.map(r => r.kind),["reorganize","reorganize"]);
  for (const op of raw.atomicOperations) op.eventId = 42;
  const bundle = draw(raw);
  assert.deepEqual(bundle.geo.ribbons.map(r => r.kind),["reorg_bundle"]);
  assert.ok(bundle.coverage.every(e=>e.status==="visible"));
});

// A deliberate split between the evidence ledger and direct inspection of the emitted geometry.
test("25 类所有焦点：合并通道完整可见，单通道仅过滤对应轴的操作", () => {
  assert.deepEqual([...new Set(cases.map(c => c.code))], Array.from({ length: 25 }, (_, i) => i + 1));
  for (const c of cases) for (const focus of c.roots) for (const channel of ["both", "duty", "staff"]) {
    const raw = fixtureFor(c, focus);
    const v = draw(raw, channel);
    const context = c.key + "/" + focus + "/" + channel;
    assert.deepEqual(v.issues, [], context);
    const filtered = (channel === "duty" && [6,9,18,19,20,21,23,24,25].includes(c.code))
      || (channel === "staff" && [14,15,16,17].includes(c.code));
    const expected = filtered ? "filtered" : "visible";
    const matching = v.coverage.filter(e => e.code === c.code && e.status === expected);
    assert.deepEqual(sorted(matching.flatMap(e => e.operationIds)), sorted(raw.atomicOperations.map(op => op.id)), context);
    if (filtered) assert.equal(marks(v).length, 0, context);
  }
});

test("设置与罢废：色带在实际时刻启闭，起端封口实边与终止朱砂杠分别出现", () => {
  const start = draw(sample("01")), stop = draw(sample("02"));
  const lines = view => children(view.scene.layers.bands).filter(n => n.tag === "line");
  assert.equal(start.geo.runGeoms[0].x0, start.x(1020));
  assert.equal(stop.geo.runGeoms[0].x1, stop.x(1020));
  assert.ok(lines(start).some(n => Math.abs(Number(n.attrs.x1) - start.geo.runGeoms[0].x0) < 1 && !n.attrs["stroke-dasharray"]));
  assert.ok(lines(start).filter(n => Math.abs(Number(n.attrs.x1) - start.geo.runGeoms[0].x0) < 1).length === 1);
  assert.ok(start.scene.used.has("start"), "出现始置封口线时图例必须注册 start");
  assert.ok(lines(stop).some(n => n.attrs.stroke === PAL.stop));
});

test("改置、析出、整拆、并入、合成：每一对来源与后继都有非零厚度的可见流带", () => {
  for (const key of ["03","04","05","07","08"]) {
    const raw = sample(key), v = draw(raw);
    assert.equal(v.geo.ribbons.length, raw.links.length, key);
    for (const link of raw.links) assert.ok(pathBetween(v, link.source, link.target), key);
    for (const rb of v.geo.ribbons) {
      assert.ok(rb.sBot > rb.sTop && rb.tBot > rb.tTop && rb.xs < v.x(1020) && rb.xe > v.x(1020), key);
    }
    const fills = paths(children(v.scene.layers.ribbons)).filter(n => n.attrs.fill && !["none","transparent"].includes(n.attrs.fill));
    assert.ok(fills.length >= raw.links.length, key);
  }
});

test("划为下属、独立与改隶：同时核对所属和实体是否实际在父框内，不叠加分合流带", () => {
  for (const [key, child, before, after] of [["10",2,null,1], ["11",2,1,null], ["12",3,1,2]]) {
    const { tm, geo } = draw(sample(key));
    assert.equal(geo.ribbons.length, 0);
    const lin = tm.lineages.get(child);
    for (const [time, parent] of [[1010,before],[1030,after]]) {
      assert.equal(geo.segAt(lin, time).container, parent, key);
      if (parent == null) continue;
      const host = geo.posAt(tm.lineages.get(parent), time), kid = geo.posAt(lin, time);
      assert.ok(kid.y > host.y && kid.y + kid.h <= host.y + host.h, key);
    }
  }
});

test("多头统属有两条主关系，机构兼管用虚线，官职兼领与兼任用实线", () => {
  const controls = key => paths(marks(draw(sample(key)))).filter(n => n.attrs.d.includes("V"));
  assert.equal(controls("13a").filter(n => !dashed(n)).length, 2);
  assert.ok(controls("13b").some(dashed));
  assert.ok(controls("20a").some(n => !dashed(n)));
  assert.ok(controls("20b").some(n => !dashed(n)));
});

test("职事增减以起点与止杠区分；移交用跨带曲线，共掌同时标出双方", () => {
  for (const key of ["14+", "14−"]) {
    const view = draw(sample(key));
    const [vein] = view.geo.veins;
    assert.equal(vein.startDot, key === "14+");
    assert.equal(vein.endStop, key === "14−");
    assert.equal(key === "14+" ? vein.x0 : vein.x1, view.x(1020));
  }
  const transfer = draw(sample("15a"));
  assert.ok(pathBetween(transfer, 1, 2));
  assert.equal(transfer.geo.veins.length, 2);
  assert.ok(paths(children(transfer.scene.layers.ribbons)).some(n => !dashed(n) && n.attrs.d.includes("C")));
  for (const key of ["15b", "17b"]) {
    const shared = marks(draw(sample(key)));
    assert.equal(paths(shared).filter(dashed).length, 2, key);
    assert.equal(new Set(shared.filter(n => n.tag === "circle").map(n => n.attrs.cy)).size, 2, key);
  }
  const added = marks(draw(sample("16+"))), removed = marks(draw(sample("16−")));
  assert.ok(added.some(n => n.tag === "circle"));
  assert.ok(paths(removed).some(n => n.attrs.stroke === PAL.stop && n.attrs.d.includes("V")));
  assert.ok(paths(marks(draw(sample("17a")))).some(n => !dashed(n) && n.attrs.d.includes("C")));
});

test("职位分合和归属变更连接胶囊，增置、省罢端点服从岗位起止", () => {
  for (const [key, n] of [["06",2],["09",2],["21",1]]) {
    const v = draw(sample(key));
    assert.equal(v.geo.capsules.length, n + 1, key);
    const curves = paths(marks(v)).filter(p => p.attrs.d.includes("C"));
    assert.equal(new Set(curves.map(p => p.attrs.d)).size, n, key);
    assert.equal(v.geo.ribbons.length, 0, key);
  }
  const start = draw(sample("18")), stop = draw(sample("19"));
  assert.ok(start.geo.capsules[0].startAttested && start.geo.capsules[0].x0 >= start.x(1020));
  assert.ok(stop.geo.capsules[0].endAbolished && stop.geo.capsules[0].x1 <= stop.x(1020));
  assert.ok(children(start.scene.layers.labels).some(n => n.text === "官"));
  assert.ok(children(stop.scene.layers.labels).some(n => n.tag === "circle" && n.attrs.fill === PAL.stop));
});

test("改名保持单轨，改称有接缝标记，员额与品级保留前后值", () => {
  const v = draw(sample("22"));
  assert.equal(v.geo.runGeoms.length, 1);
  assert.equal(v.geo.ribbons.length, 0);
  assert.ok(children(v.scene.layers.labels).some(n => n.text === "改名"));
  assert.ok(marks(draw(sample("23"))).some(n => ["改称","→"].includes(n.text)));
  for (const [key, values] of [["24",["1↗3"]],["25",["正七品","从六品"]]]) {
    const labels = marks(draw(sample(key))).map(n => n.text).filter(Boolean);
    assert.deepEqual(labels, values);
  }
});

function establishSubordinate() {
  const raw = sample("10");
  raw.orgs.find(o => o.id === 2).intervals.shift();
  const add = sample("01").atomicOperations[0];
  const attach = raw.atomicOperations[0];
  raw.atomicOperations.push({ ...add, eventId: attach.eventId, entityId: 2, targetIds: [2],
    payload: { ...add.payload, target: "乙司" } });
  return raw;
}

test("同刻新设直属机构：#1 和 #10 共用起点，父框扩张，不能画成析出", () => {
  const v = draw(establishSubordinate());
  const parent = v.tm.lineages.get(1), child = v.tm.lineages.get(2);
  assert.ok(!v.geo.segAt(child, 1010));
  assert.equal(v.geo.segAt(child, 1030).container, parent.id);
  assert.ok(v.geo.posAt(parent, 1030).h > v.geo.posAt(parent, 1010).h);
  assert.equal(v.geo.ribbons.length, 0);
  assert.deepEqual(sorted(v.coverage.filter(e => e.status === "visible").map(e => e.code)), [1,10]);
});

test("同一机构罢旧官、增新官是两次编制操作，不误画成改称或跨司移交", () => {
  const raw = sample("23");
  const remove = sample("19").atomicOperations[0], add = sample("18").atomicOperations[0];
  raw.atomicOperations = [remove, { ...add, eventId:remove.eventId, targetIds:[12],
    payload: { ...add.payload, office: "乙官" } }];
  const view = draw(raw);
  assert.deepEqual(sorted(view.coverage.filter(e => e.status === "visible").map(e => e.code)), [18,19]);
  assert.ok(view.geo.capsules.some(c => c.item.official === 11 && c.endAbolished));
  assert.ok(view.geo.capsules.some(c => c.item.official === 12 && c.startAttested));
  assert.ok(!marks(view).some(n => n.text === "改称" || n.text === "→"));
  assert.equal(view.geo.ribbons.length, 0);
});

test("原子操作可单独描述分合、改隶、移交和改名，重复附挂关系边不多画一遍", () => {
  for (const key of ["03", "04", "05", "07", "08", "10", "11", "12", "15a", "22"]) {
    const raw = sample(key), expected = semantics(draw(raw));
    raw.links = [];
    if (["10", "11", "12"].includes(key)) {
      const child = raw.orgs.find(o => o.id === (key === "12" ? 3 : 2));
      child.intervals = [{ start:1000, end:1040, parents:key === "10" ? [] : [1] }];
    }
    const actual = draw(raw);
    assert.deepEqual(actual.issues, [], key);
    assert.deepEqual(semantics(actual), expected, key);
  }
});

// Transform actual records, not the compiled layout. Reverse the numeric order of ids to expose
// accidental dependence on min(id); names and times are remapped independently of the row order.
function remap(raw, shift, id) {
  const copy = structuredClone(raw);
  const names = new Map(Object.entries({ ...raw.entityTitles, ...raw.dutyNames }).map(([k,v]) => [v, "新称" + id(+k)]));
  const label = value => names.get(value) ?? value;
  copy.roots = raw.roots.map(id);
  copy.meta.case.rootIds = copy.meta.case.rootIdentityIds = copy.roots;
  copy.meta.range = raw.meta.range.map(t => t + shift);
  for (const field of ["entityTitles","dutyNames"]) {
    copy[field] = Object.fromEntries(Object.entries(copy[field]).map(([k,v]) => [id(+k),label(v)]));
  }
  for (const org of [...copy.orgs, ...copy.staff]) {
    if (org.official != null) {
      org.official = id(org.official);
      org.org = id(org.org);
      org.id = org.org + "-" + org.official;
    } else org.id = id(org.id);
    org.title = label(org.title);
    for (const span of org.intervals) {
      span.start += shift;
      span.end += shift;
      span.parents = span.parents.map(id);
    }
  }
  for (const atom of copy.atomicOperations) {
    atom.entityId = id(atom.entityId);
    atom.sourceIds = atom.sourceIds.map(id);
    atom.targetIds = atom.targetIds.map(id);
    atom.moment += shift;
    for (const [k,v] of Object.entries(atom.payload)) atom.payload[k] = Array.isArray(v) ? v.map(label) : label(v);
  }
  for (const link of copy.links) {
    link.source = id(link.source);
    link.target = id(link.target);
    link.moment += shift;
    if (link.dutyId) { link.dutyId = id(link.dutyId); link.dutyName = label(link.dutyName); }
  }
  return copy;
}

function semantics(v, undo = n => n, shift = 0) {
  return {
    bands: sorted([...v.tm.lineages.values()].flatMap(lin => lin.segments.map(s => {
      // For equally ranked concurrent parents the chosen frame may differ, the parents must not.
      if (s.containers.length) assert.ok(s.containers.includes(s.container));
      return [undo(s.entityId), lin.role, s.start-shift, s.end-shift, sorted(s.containers.map(undo))];
    }))),
    flows: sorted(v.geo.ribbons.map(r => [r.kind, undo(r.tr.sourceEntity), undo(r.tr.targetEntity), r.tr.moment-shift])),
    jobs: sorted(v.geo.capsules.map(c => [undo(c.item.org), undo(c.item.official), c.span.start-shift, c.span.end-shift])),
    operations: sorted(v.coverage.map(e => [e.code, e.variant, e.status, e.moment-shift, sorted(e.operationIds)])),
  };
}

test("同一事件中的改隶、职事与官职移交各自保留方向，旧详图参数不绕过编译", () => {
  const raw = fixtureFor(cases.find(c => c.key === "12"), 1);
  const staff = sample("21");
  raw.links = [];
  raw.staff = staff.staff;
  raw.atomicOperations = [raw, sample("15a"), staff].flatMap(data => data.atomicOperations)
    .map(row => ({...row, eventId: 1201}));
  const view = draw(raw);
  assert.deepEqual(view.issues, []);
  assert.deepEqual(view.tm.lineages.get(3).segments.map(s => s.container), [1, 2]);
  assert.deepEqual(view.geo.ribbons.map(r => [r.kind, r.tr.sourceEntity, r.tr.targetEntity]), [["duty", 1, 2]]);
  assert.deepEqual(view.geo.capsules.map(c => [c.item.org, c.item.official, c.span.start, c.span.end]),
    [[1,11,1000,1020], [2,11,1020,1040]]);
  assert.deepEqual(sorted(view.coverage.flatMap(e => e.operationIds)), sorted(raw.atomicOperations.map(o => o.id)));
  const flip = n => 500 - n;
  const moved = remap(raw, 107, flip);
  moved.atomicOperations.reverse();
  const legacy = prepareTrackView(moved, {width:780, channel:"both", layoutMode:"v1"});
  assert.deepEqual(semantics(legacy, flip, 107), semantics(view));
});

test("变换不变量：输入行逆序、年份平移、实体重编号与改称不改变分合、隶属、编制或原子覆盖", () => {
  const flip = n => 500 - n;
  for (const raw of [...cases.map(c => fixtureFor(c)), establishSubordinate()]) {
    const original = semantics(draw(raw)), reverse = structuredClone(raw);
    for (const list of [reverse.orgs, reverse.links, reverse.staff, reverse.atomicOperations]) list.reverse();
    const context = String(raw.atomicOperations[0].subtypeLabel);
    assert.deepEqual(semantics(draw(reverse)), original, context + "：逆序");
    const changed = draw(remap(raw, 107, flip));
    assert.deepEqual(semantics(changed, flip, 107), original, context + "：纪年、编号和名称替换");
    for (const lin of changed.tm.lineages.values()) {
      for (const s of lin.segments) assert.equal(s.label, "新称" + s.entityId);
    }
  }
});

test("阶段 4 · 端帽与规则语义单一真源：并入/改置/整拆/改名绝不出红杠罢废", () => {
  for (const kind of ["abolish", "remove", "deactivate", "lifecycle_end"]) {
    assert.equal(isAbolishExitKind(kind), true, kind);
    assert.equal(endCapOf(kind), "stop", kind);
  }
  for (const kind of ["merge", "incorporate", "split_whole", "reorganize", "rename"]) {
    assert.equal(isAbolishExitKind(kind), false, kind);
    assert.equal(endCapOf(kind), "open", kind);
  }
  assert.equal(endCapOf("abolish", { endOpen: true }), "open");
  assert.equal(endCapOf("abolish", { endReorg: true }), "open");
  assert.equal(endCapOf("", { continuesRight: true }), "fade");
  assert.equal(endCapOf("duty_transfer"), "fade");

  assert.equal(startCapOf({ startAttested: true }, {}).kind, "attested");
  assert.equal(startCapOf({ startAttested: true }, { clippedLeft: true }).kind, "plain");
  assert.equal(startCapOf({ startUncertain: true }, {}).kind, "uncertain");
  assert.equal(startCapOf({ startAttested: true }, { startOpen: true }).kind, "open");
  assert.equal(startCapOf({}, { hasStub: true }).kind, "stub");

  assert.equal(isDutyCode(14), true);
  assert.equal(isDutyCode(17), true);
  assert.equal(isDutyCode(18), false);
  assert.equal(isOfficeDutyCode(16), true);
  assert.equal(isOfficeDutyCode(17), true);
  assert.equal(isOfficeDutyCode(14), false);
  assert.equal(isTrunkTransformCode(3), true);
  assert.equal(isTrunkTransformCode(5), true);
  assert.equal(isTrunkTransformCode(8), true);
  assert.equal(isTrunkTransformCode(4), false);
  assert.equal(isStaffOpCode(24), true);
  assert.equal(axisLabelOf("A"), "实体演替");
  assert.equal(axisLabelOf("C"), "权责配置");
});
