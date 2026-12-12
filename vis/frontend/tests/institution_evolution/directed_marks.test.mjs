import { test } from "node:test";
import assert from "node:assert/strict";
import { galleryCases, fixtureFor } from "../../scripts/fixtures/evolution_rule_cases.mjs";
import { prepareTrackView } from "../../src/institution_evolution/track_view/pipeline.js";

const sample = (key, root) => fixtureFor(galleryCases.find(c => c.key === key), root);
const draw = raw => prepareTrackView(raw, { width:780, channel:"both" });
const nodes = (v,code) => v.scene.layers.callouts.filter(el => el.attrs["data-subtype"] === code)
  .flatMap(el => el.children);

test("换根后兼管箭头仍从兼管方指向被兼管方", () => {
  for (const root of [1,2]) {
    const v = draw(sample("13b",root));
    const [a,b] = v.geo.ruleMarks[0].anchors;
    assert.equal(a.id,1);
    assert.equal(b.id,2);
    assert.ok(nodes(v,13).some(el => el.attrs["data-direction"] === (a.y<b.y ? "down" : "up")));
  }
});

test("兼领期严格连接两次有证据的专官端点，同刻但不同事件的恢复不可借用", () => {
  for (const root of [1,2]) {
    const raw = sample("20a",root), v = draw(raw);
    const [old,fresh] = v.geo.capsules.filter(c => c.item.official === 12);
    const scene = nodes(v,20);
    assert.ok(scene.some(el => el.attrs.d === `M${v.x(old.span.end)},${old.yEnd} H${v.x(fresh.span.start)}`));
    assert.ok(scene.some(el => el.text === "兼领期"));
    assert.ok(scene.some(el => el.text === "复专官"));
    raw.atomicOperations.find(o => o.subtypeCode === 18).eventId += 1;
    assert.ok(!nodes(draw(raw),20).some(el => el.text === "兼领期"));
  }
});

test("共掌同时起于证据时点，职事线不越过下次撤销或官职末端", () => {
  for (const key of ["15b","17b"]) {
    const v = draw(sample(key)), lines = nodes(v,parseInt(key)).filter(el => el.attrs["stroke-dasharray"]);
    assert.equal(lines.length,2);
    for (const line of lines) assert.ok(line.attrs.d.startsWith(`M${v.x(1020)},`));
  }
  const raw = sample("16+");
  const [row] = sample("16−").atomicOperations;
  raw.atomicOperations.push({...row,moment:1030,id:999,eventId:999});
  const v = draw(raw);
  const lines = nodes(v,16).filter(el => el.attrs.d?.includes("H"));
  for (const el of lines) {
    assert.ok(el.attrs.d.startsWith(`M${v.x(1020)},`));
    assert.ok(el.attrs.d.endsWith(`H${v.x(1030)}`));
  }
  assert.ok(lines.length);
});

test("三段连续调额的厚度按绝对员额递增，品级与性质有先后箭头", () => {
  const [two,four,one] = draw(sample("24")).geo.capsules;
  assert.ok(one.strokeWidth < two.strokeWidth && two.strokeWidth < four.strokeWidth);
  assert.equal(nodes(draw(sample("25")),25).filter(n => n.attrs["data-direction"] === "right").length,2);
});
