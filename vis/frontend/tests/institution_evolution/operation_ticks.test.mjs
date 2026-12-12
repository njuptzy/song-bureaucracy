import test from "node:test";
import assert from "node:assert/strict";
import { cases, fixtureFor } from "../../scripts/fixtures/evolution_rule_cases.mjs";
import { prepareTrackView } from "../../src/institution_evolution/track_view/pipeline.js";

const sample = key => fixtureFor(cases.find(c => c.key === key));
const draw = (raw, channel = "both") => prepareTrackView(raw, { width: 780, channel });
const ticks = view => view.scene.layers.ruler.filter(n => n.tag === "text" && n.text === "1020");

test("职事增减、交接与共掌在真实操作年有刻度和网格线，不增加机构结构断点", () => {
  for (const key of ["14+", "14−", "15b", "16+", "16−", "17a", "17b"]) {
    const view = draw(sample(key));
    assert.deepEqual(view.geo.breaks, [1000,1040], key);
    assert.equal(ticks(view).length, 1, key);
    assert.equal(ticks(view)[0].attrs.x, view.x(1020), key);
    assert.ok(view.scene.layers.grid.some(node => node.attrs.x1 === view.x(1020)), key);
  }
});

test("模糊纪年、未载、未显示或缺少端点的操作不增设确年刻度", () => {
  for (const change of [{timeBasis:{status:"anchored"}}, {time_type:"bounded"}, {moment:null}, {time:"年月未载"}]) {
    const raw = sample("16+");
    Object.assign(raw.atomicOperations[0], change);
    assert.equal(ticks(draw(raw)).length, 0);
  }
  const partial = sample("17a");
  partial.staff = partial.staff.slice(0, 1);
  assert.equal(ticks(draw(partial)).length, 0);
  assert.equal(ticks(draw(sample("16+"), "staff")).length, 0);
});
