import test from "node:test";
import assert from "node:assert/strict";
import { cases, fixtureFor } from "../../scripts/fixtures/evolution_rule_cases.mjs";
import { buildTrackModel } from "../../src/institution_evolution/track_view/track_model.js";

const find = key => cases.find(row => row.key === key);
const captions = raw => buildTrackModel(raw).calloutEvents.map(e => e.text);

test("分合关系的观察方向不改变说明，同一次整拆或合成只列一条", () => {
  for (const [key, expected] of [
    ["03", "甲司改置为乙司"],
    ["04", "甲司分出乙司，甲司续存"],
    ["05", "甲司整体拆分为乙司、丙司"],
    ["07", "甲司并入乙司，乙司续存"],
    ["08", "甲司、乙司合成新机构丙司"],
  ]) {
    const sample = find(key);
    for (const focus of sample.roots) {
      const raw = fixtureFor(sample, focus);
      raw.links.reverse();
      assert.deepEqual(captions(raw), [expected]);
      assert.ok(raw.links.every(link => !link.event));
    }
  }
});

test("整拆同刻但无共同事件标识时逐条说明", () => {
  for (const ids of [[null, null], [1, 2]]) {
    const raw = fixtureFor(find("05"), 1);
    raw.links.forEach((link, i) => { link.eventId = ids[i]; });
    const labels = captions(raw);
    assert.equal(labels.length, 2);
    assert.ok(labels.every(text => !text.includes("、")));
  }
});

test("保留原始关系原文，不追加时距不明的后续复置", () => {
  const raw = fixtureFor(find("07"), 2);
  const original = "并入乙司。";
  raw.links[0].event = original;
  raw.orgs.find(o => o.id === 1).intervals.push({ start: 1039, end: 1040, restored: true, restoreText: "复置甲司" });
  assert.deepEqual(captions(raw), [original]);
});

test("没有变更两侧连续存续证据时不宣称续存", () => {
  const raw = fixtureFor(find("04"), 1);
  raw.orgs.find(o => o.id === 1).intervals[0].end = 1020;
  assert.deepEqual(captions(raw), ["甲司分出乙司"]);
});
