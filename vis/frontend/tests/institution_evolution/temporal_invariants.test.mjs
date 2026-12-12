import test from "node:test";
import assert from "node:assert/strict";
import { intraYearFraction } from "../../src/domain/snapshot.js";
import { buildTrackModel } from "../../src/institution_evolution/track_view/track_model.js";
import { prepareTrackView } from "../../src/institution_evolution/track_view/pipeline.js";
import { projectTrackMonths } from "../../src/institution_evolution/track_view/month_projection.js";
import { buildTrackWarpWithExtent, warpAt, warpInvert } from "../../src/institution_evolution/track_view/time_axis.js";

const span = (start, end, ...parents) => ({ start, end, parents });
const org = (id, intervals = [span(1000, 1040)], events = []) => ({ id, title: "机构" + id, intervals, events });
const data = (orgs, extra = {}) => ({ meta: { range: [1000, 1040], case: { rootIds: [1] } }, orgs, ...extra });
const at = day => 1010 + intraYearFraction(3, false, day);

test("起始范围只标一次，外框断点查关系本身的月份，缺月日不倒推", () => {
  const event = { moment: 997, sourceTime: { time_type: "bounded", year_start: 960, year_end: 997 } };
  const month = 1082 + intraYearFraction(5);
  const tm = buildTrackModel({
    meta: { range: [960, 1280], case: { rootIds: [1] } },
    orgs: [org(1, [span(960, 1280)], [event])],
    relationEvidence: { R1: { sourceTime: { time_type: "exact", year_start: 1082, month: 5 },
      timeBasis: { sourceMoment: month } } },
  });
  assert.equal(tm.tickLabelOf(960), "960–997");
  assert.equal(tm.tickLabelOf(997), "997");
  assert.equal(tm.labelOf(997), "960–997");
  assert.equal(tm.tickLabelOf(993.78846), "993");
  assert.equal(tm.tickLabelOf(1082), "1082");
  assert.equal(tm.tickLabelOf(+month.toFixed(4)), "1082.5");
});

test("错开而重叠的多条带可共用排字空间，无须把窗口撑宽", () => {
  const tm = buildTrackModel(data([org(1), ...Array.from({ length: 12 }, (_, i) =>
    org(i + 2, [span(1000 + i, 1028 + i, 1)]))]));
  const { warp, requiredAvailable } = buildTrackWarpWithExtent(tm, 560);
  assert.equal(requiredAvailable, 560);
  for (let i = 1; i < warp.fr.length; i++) assert.ok(warp.fr[i] > warp.fr[i - 1]);
  for (let i = 0; i < 12; i++) assert.ok(560 * (warpAt(warp, 1028 + i) - warpAt(warp, 1000 + i)) > 62);
});

test("密集日级断点保留机构全名、官职胶囊和同日操作空间，时间范围与反算不变", () => {
  const title = "某路提举常平茶盐公事司";
  const office = "提举某路常平茶盐公事";
  const raw = data([{ ...org(1, [span(at(1), at(2)), span(at(3), 1040)]), title }], {
    staff: [{ id: 9, org: 1, official: 2, title: office, intervals: [span(at(4), at(5))] }],
    atomicOperations: Array.from({ length: 12 }, (_, i) => ({
      id: i, eventId: i, subtypeCode: 14, entityId: 1, moment: at(i < 6 ? 6 : 7),
      op: "Assign", sourceIds: [1], targetIds: [100 + i], edgeKind: "E_D",
    })),
  });
  const tm = buildTrackModel(raw);
  const { warp, requiredAvailable } = buildTrackWarpWithExtent(tm, 170);
  const widthOf = (a, b) => requiredAvailable * (warpAt(warp, b) - warpAt(warp, a));
  assert.ok(requiredAvailable > 170);
  assert.ok(widthOf(at(1), at(2)) >= title.length * 13);
  assert.ok(widthOf(at(4), at(5)) >= office.length * 9 + 24);
  assert.ok(widthOf(at(6), at(7)) >= 100);
  assert.deepEqual([warp.years[0], warp.years.at(-1)], [1000, 1040]);
  for (let day = 1; day <= 7; day++) {
    assert.ok(Math.abs(warpInvert(warp, warpAt(warp, at(day))) - at(day)) < 1e-8);
  }
});

test("同月起止保留一条说明和原始先后，不画日级短带；闰月与平月分列", () => {
  const leap = 1010 + intraYearFraction(3, true, 1);
  const raw = data([org(1, [span(at(1), at(2)), span(leap, 1040)], [
    { moment: at(1), month: 3, day: 1, type: "establish", effect: "activate" },
    { moment: at(2), month: 3, day: 2, type: "abolish", effect: "deactivate" },
    { moment: leap, month: 3, day: 1, leap: true, type: "restore", effect: "activate" },
    { moment: 1030, sourceTime: { time_type: "bounded", year_start: 1022, year_end: 1030 } },
  ])]);
  const { tm, geo, x } = prepareTrackView(raw, { width: 1300 });
  assert.equal(geo.runGeoms.length, 1);
  assert.ok(geo.callouts.some(c => c.text.includes("机构1（月内起止）")));
  assert.equal(x(at(1)),x(at(2)));
  assert.ok(x(at(2)) < x(leap));
  assert.equal(tm.labelOf(at(1)), "1010.3");
  assert.equal(tm.labelOf(leap), "1010.闰3");
  assert.deepEqual(raw.orgs[0].events.slice(0,2).map(e => e.moment),[at(1),at(2)]);
  assert.equal(tm.labelOf(1010.45), "1010");
  assert.equal(tm.labelOf(1030), "1022–1030");
  assert.equal(tm.lineages.get(1).segments.at(-1).restored, true);
});

test("同刻罢复先后不明不造月份，后续另有确日复置时依据原记载恢复", () => {
  const events = [
    { moment: 1010, type: "abolish", effect: "deactivate" },
    { moment: 1010, type: "restore", effect: "activate" },
  ];
  const raw = data([org(1, [span(1000, 1010)], events)]);
  const starts = () => buildTrackModel(raw).lineages.get(1).segments.map(s => s.start);
  assert.deepEqual(starts(), [1000]);
  events.push({ moment: at(1), type: "restore", effect: "activate" });
  assert.deepEqual(starts(), [1000, at(1)]);
});

const monthNotes = view => view.scene.layers.callouts.filter(n => n.attrs.class?.includes("tv-month-detail"));

test("月内改隶后复归、职事与编制短段各保留原始证据和机构详情，不占用日级宽度", () => {
  const root = org(1, [span(1000,at(1)), {...span(at(1),at(6),2), evidenceRelationIds:[45]}, span(at(6),1040)]);
  root.duties = [{id:77, text:"临时掌财", start:at(2), end:at(4), evidenceKey:"D77"}];
  const raw = data([root], {externalParents:[org(2)], relationEvidence:{},
    staff:[{id:"1:9", org:1, official:9, title:"临时判官", intervals:[
      {...span(at(3),at(5)), quota:2, evidenceRelationIds:[61]},
    ]}]});
  const draw = channel => prepareTrackView(raw, {width:420, channel});
  const view = draw("both");
  const notes = monthNotes(view);
  assert.deepEqual(notes.map(n => n.meta.entityId),[1,1,1]);
  assert.deepEqual(notes.map(n => JSON.parse(n.attrs["data-evidence-keys"])),[["R45"],["D77"],["R61"]]);
  assert.match(notes[0].meta.tip,/上级：机构2/);
  assert.match(notes[1].meta.tip,/临时掌财/);
  assert.match(notes[2].meta.tip,/临时判官.*2员/);
  assert.equal(view.geo.veins.length,0);
  assert.equal(view.geo.capsules.length,0);
  assert.equal(view.x(at(1)),view.x(at(6)));
  assert.equal(monthNotes(draw("staff")).some(n => n.meta.tip.includes("临时掌财")),false);
  assert.equal(monthNotes(draw("duty")).some(n => n.meta.tip.includes("临时判官")),false);
  assert.equal(projectTrackMonths(buildTrackModel(raw)).staff.length,0);
});

test("同月先授后撤不外推职事；超出原六行的多条记录按原日期可逐项追溯", () => {
  for (const shift of [0,11]) {
    const atomicOperations = Array.from({length:8}, (_,i) => ({
      id:100-i, eventId:200-i, timepointId:300-i, moment:at(i+1)+shift,
      subtypeCode:14, sourceIds:[1], targetIds:[91], op:i%2 ? "Revoke" : "Assign",
    })).reverse();
    const raw = data([org(1)], {relationEvidence:{}, dutyNames:{91:"核查"}, atomicOperations});
    const view = prepareTrackView(raw, {width:420});
    const notes = monthNotes(view);
    assert.deepEqual(notes.map(n => n.attrs["data-event-id"]),[200,199,198,197,196,195,194,193]);
    assert.deepEqual(notes.map(n => n.meta.detail.sourceMoment),atomicOperations.map(op => op.moment).reverse());
    assert.match(notes[0].meta.tip,/赋予.*核查.*T300/);
    assert.match(notes[1].meta.tip,/撤回.*核查.*T299/);
    assert.equal(view.geo.veins.length,0);
    assert.equal(new Set(view.geo.ruleMarks.map(m => m.x)).size,1);
    assert.ok(view.geo.ruleMarks.every(m => m.symbolX === view.x(at(1)+shift)));
    assert.deepEqual(view.issues,[]);
  }
});

test("官职跨机构共用时，月内增置、省罢不能借用别处编制；往返移交的两条关系各留自身引文", () => {
  const raw = data([org(1),org(2,[span(1000,1040,1)])], {
    staff:[
      {id:1,official:9,org:1,title:"临时判官",intervals:[span(at(2),at(4))]},
      {id:2,official:9,org:2,title:"常设判官",intervals:[span(1000,1040)]},
    ],
    atomicOperations:["Assign","Revoke"].map((op,i)=>({op,id:9-i,eventId:8-i,subtypeCode:18+i,
      moment:at(2+2*i),sourceIds:[1],targetIds:[9]})),
    links:[
      {id:74,source:2,target:1,kind:"duty_transfer",dutyName:"核验",dutyId:5,moment:at(5)},
      {id:73,source:1,target:2,kind:"duty_transfer",dutyName:"核验",dutyId:5,moment:at(1)},
    ],
    relationEvidence:{R73:{citations:[{quotation:"受此事。"}]},R74:{citations:[{quotation:"归还此事。"}]}},
  });
  const v = prepareTrackView(raw, {width:900,channel:"both"});
  assert.ok(v.geo.ruleMarks.every(m => m.anchors.every(a => a.host !== 2)));
  assert.deepEqual(v.coverage.map(e=>e.status),["annotated","annotated"]);
  const notes = monthNotes(v).map(n => n.meta.tip);
  assert.match(notes[0],/R73.*受此事。/);
  assert.match(notes.at(-1),/R74.*归还此事。/);
  assert.ok(notes.every(t => !t.includes("常设判官")));
  assert.deepEqual(v.geo.veins.map(v => v.entityId),[1]);
  assert.ok(v.geo.veins[0].x0 < v.x(at(1)) && v.geo.veins[0].x1 > v.x(at(5)));
  assert.equal(v.geo.ribbons.length,0);

  raw.orgs.push(org(3,[span(1000,1040,1)]));
  raw.links[0].target = 3;
  raw.relationEvidence.R74.citations[0].quotation = "转归丙。";
  for (const links of [raw.links, [...raw.links].reverse()]) {
    const chain = prepareTrackView({...raw,links}, {width:900,channel:"both"});
    assert.deepEqual(chain.geo.veins.map(v => v.entityId).sort(),[1,3]);
    assert.ok(chain.geo.veins.find(v => v.entityId === 1).x1 <= chain.x(at(1)));
    assert.ok(chain.geo.veins.find(v => v.entityId === 3).x0 >= chain.x(at(5)));
    assert.equal(chain.geo.ribbons.length,0);
    assert.match(monthNotes(chain).at(-1).meta.tip,/R74.*转归丙。/);
  }
});

test("连续移交已有明确职事起止时不补长期脉线，月内短段也算原始证据", () => {
  const orgs = [org(1),org(2,[span(1000,1040,1)]),org(3,[span(1000,1040,1)])];
  const raw = data(orgs, {links:[
    {id:73,source:1,target:2,kind:"duty_transfer",dutyName:"核验",dutyId:5,moment:at(1)},
    {id:74,source:2,target:3,kind:"duty_transfer",dutyName:"核验",dutyId:5,moment:at(5)},
  ]});
  for (const [i,o] of orgs.entries()) {
    o.duties = [{id:5,text:"核验",start:[1008,at(1),at(5)][i],end:[at(1),at(5),1012][i]}];
  }
  const draw = () => prepareTrackView(raw,{width:900,channel:"both"});
  const v = draw();
  assert.deepEqual(v.geo.veins.map(a => [a.entityId,a.x0,a.x1]),
    [[1,v.x(1008),v.x(at(1))],[3,v.x(at(5)),v.x(1012)]]);
  orgs[2].duties[0].end = at(9);
  const short = draw();
  assert.deepEqual(short.geo.veins.map(a => a.entityId),[1]);
  assert.ok(monthNotes(short).some(n => n.meta.entityId === 3 && n.meta.detail.sourceEnd === at(9)));
  delete orgs[2].duties[0].id;
  assert.deepEqual(draw().geo.veins.map(a => a.entityId),[1]);
});

test("改隶后复归不触发复置；截断视窗不把未来罢废前移", () => {
  const raw = data([org(1, [
    { ...span(1000, 1010), exit: { semanticKind: "affiliation_change" } },
    { ...span(1020, 1030), exit: { semanticKind: "abolish" }, endAttested: true },
  ])], { staff: [{ id: 9, org: 1, official: 2, intervals: [
    { start: 1020, end: 1030, startLabel: "复归后", endLabel: "罢" },
  ] }] });
  const tm = buildTrackModel(raw);
  assert.equal(tm.lineages.get(1).segments[1].restored, false);
  assert.equal(tm.staff[0].spans[0].endLabel, "罢");
  const cropped = buildTrackModel(raw, { range: [1000, 1025] });
  assert.equal(cropped.lineages.get(1).segments[1].exitKind, null);
  assert.equal(cropped.staff[0].spans[0].endLabel, undefined);
});

test("单机构先划为下属、改隶再独立，各时期只挂本期父框", () => {
  const raw = data([org(1, [span(1000, 1010), span(1010, 1020, 2), span(1020, 1030, 3), span(1030, 1040)])],
    { externalParents: [org(2), org(3)] });
  const tm = buildTrackModel(raw);
  assert.deepEqual(tm.lineages.get(1).segments.map(s => s.container), [null, 2, 3, null]);
  assert.equal(tm.lineages.get(2).role, "frame");
  assert.equal(tm.lineages.get(3).role, "frame");
  assert.equal(tm.transitions.length, 0);
});

test("两父框先后倒置，不以其他时期的父关系判环；交换输入次序不改变结果", () => {
  const root = org(1, [span(1000, 1040, 2, 3)]);
  const a = org(2, [span(1000, 1020), span(1020, 1040, 3)]);
  const b = org(3, [span(1000, 1020, 2), span(1020, 1040)]);
  for (const externalParents of [[a, b], [b, a]]) {
    const tm = buildTrackModel(data([root], { externalParents }));
    assert.deepEqual(tm.lineages.get(1).segments.map(s => s.container), [3, 2]);
    root.intervals[0].parents.reverse();
  }
});

test("显式多头统属和兼管保留全部锚点，均不生成实体流带", () => {
  const row = (id, parent, label) => ({ id, eventId: 99, subtypeCode: 13, subtypeLabel: label,
    op: "Attach", edgeKind: "E_H", moment: 1020, sourceIds: [parent], targetIds: [1], entityId: 1 });
  const a = row(11, 2, "多头统属"), b = row(12, 3, "多头统属");
  for (const atomicOperations of [[a, b], [b, a], [row(13, 2, "机构兼管")]]) {
    const multi = atomicOperations.length === 2;
    const raw = data([org(1, multi ? [span(1000, 1020), span(1020, 1040, 2, 3)] : undefined), org(2), org(3)],
      { atomicOperations, links: atomicOperations.map(op => ({ ...op, source: op.sourceIds[0], target: 1 })) });
    const tm = buildTrackModel(raw);
    assert.deepEqual([...tm.lineages.keys()], multi ? [1, 2, 3] : [1, 2]);
    assert.equal(tm.transitions.length, 0);
    assert.equal(tm.ruleEvents[0].rows.length, atomicOperations.length);
  }
});
