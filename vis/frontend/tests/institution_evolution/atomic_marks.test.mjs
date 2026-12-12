import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareTrackView } from "../../src/institution_evolution/track_view/pipeline.js";
import { cases, fixtureFor } from "../../scripts/fixtures/evolution_rule_cases.mjs";

const sample = key => {
  const c = cases.find(x => x.key === key);
  return fixtureFor(c, c.roots[0]);
};
const draw = (raw, channel = "duty") => prepareTrackView(raw, {width: 1000, channel});

test("职事版为官职移交定位，但不展开其他编制", () => {
  const raw = sample("17a");
  const { geo, scene } = draw(raw);
  assert.equal(geo.capsules.length, 0);
  const mark = scene.layers.callouts.find(n => n.attrs["data-subtype"] === 17);
  assert.ok(mark.children.some(n => n.tag === "path"));
  assert.deepEqual(mark.children.filter(n => n.tag === "text").map(n => n.text).sort(),
    ["甲官·点检", "乙官·点检"].sort());
});

test("同源同目标多职事移交按两端行序连接，输入顺序不同仍平行", () => {
  const raw = sample("15a");
  raw.links = [];
  raw.dutyNames[22] = "核验";
  raw.atomicOperations.push(...raw.atomicOperations.map(r => ({
    ...r, id: r.id + 100, targetIds: [22], payload: {...r.payload, duty:"核验"},
  })));
  raw.orgs[0].duties = [{text:"点检"}, {text:"核验"}];
  raw.orgs[1].duties = [{text:"核验"}, {text:"点检"}];
  const [a,b] = draw(raw).geo.ribbons.filter(r => r.kind === "duty");
  assert.ok((a.sy - b.sy)*(a.ty - b.ty) > 0);
});

test("第十三官仍能标示省罢；仅有员额调整时不画省罢", () => {
  const raw = sample("19");
  for (let i=0; i<12; i++) raw.staff.push({...raw.staff[0], id:"0:"+i, official:100+i});
  const {geo} = draw(raw, "staff");
  assert.equal(geo.capsules.length, 13);
  assert.deepEqual(geo.capsules.filter(c => c.endAbolished).map(c => c.item.official), [11]);
  const quota = sample("24");
  quota.staff[0].intervals[0].endLabel = "1020";
  assert.ok(draw(quota, "staff").geo.capsules.every(c => !c.endAbolished));
});

test("同官同刻员额和性质分别呈现且时间锚点不变", () => {
  const raw = sample("24");
  const type = sample("25").atomicOperations[0];
  raw.atomicOperations.push({...type, payload:{attr_key:"grade/type",role_before:"寄禄",role_after:"职事"}});
  const {geo, scene, x} = draw(raw, "staff");
  const marks = geo.ruleMarks.filter(m => m.code >= 24);
  assert.ok(marks.every(m => m.x === x(1020)));
  assert.equal(new Set(marks.map(m => m.symbolX)).size, 2);
  const values = scene.layers.callouts.filter(n => n.attrs["data-subtype"] === 25)
    .flatMap(m => m.children.filter(n => n.tag === "text").map(n => n.text));
  assert.deepEqual(values, ["寄禄", "职事"]);
});

test("职位分合从实际开口衔接，改称保持同轨，调额不重复画起始官徽", () => {
  for (const key of ["06","09","21","23","24"]) {
    const {geo, scene} = draw(sample(key), "staff");
    const sources = geo.capsules.filter(c => c.openEnd);
    const targets = geo.capsules.filter(c => c.openStart);
    assert.equal(sources.length, key === "09" ? 2 : 1, key);
    assert.equal(targets.length, key === "06" ? 2 : 1, key);
    const badges = scene.layers.labels.flatMap(node => node.children || []).filter(n => n.text === "官");
    assert.equal(badges.length, sources.length, key);
    if (key === "23") assert.equal(sources[0].yEnd, targets[0].y);
    if (key === "24") assert.ok(sources[0].strokeWidth < targets[0].strokeWidth);
    if (key === "24") continue;
    const paths = scene.layers.callouts.flatMap(node => node.children || [])
      .filter(n => n.tag === "path").map(n => n.attrs.d);
    for (const a of sources) for (const b of targets) {
      assert.ok(paths.some(d => d.startsWith(`M${a.x1},${a.yEnd} C`) && d.endsWith(` ${b.x0},${b.y}`)), key);
    }
  }
});

test("官职职事移交的纵向通路不压住官名或沿途机构标题", () => {
  const {geo, x} = draw(sample("17a"), "both");
  for (const c of geo.capsules) assert.ok(Math.abs(c.labelX - x(1020)) > 45);
  for (const g of geo.runGeoms) for (const label of g.labels) {
    const [a,b] = geo.capsules.map(c=>c.y).sort((a,b)=>a-b);
    if (label.y > a && label.y < b) assert.ok(Math.abs(label.cx - x(1020)) > 14);
  }
});
