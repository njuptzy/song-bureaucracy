import { test } from "node:test";
import assert from "node:assert/strict";
import { cases, fixtureFor } from "../../scripts/fixtures/evolution_rule_cases.mjs";
import { prepareTrackView } from "../../src/institution_evolution/track_view/pipeline.js";
import { centerTransforms } from "../../src/institution_evolution/track_view/center_transforms.js";

test("整拆与合成按所有分支的外缘居中，切换焦点不偏斜", () => {
  for (const item of cases.filter(c => [5,8].includes(c.code))) {
    for (const root of item.roots) {
      const {geo, issues} = prepareTrackView(fixtureFor(item,root), {width:780,channel:"both"});
      assert.deepEqual(issues, []);
      const flows = geo.ribbons;
      assert.equal(flows.length, 2);
      const center = side => (Math.min(...flows.map(r=>r[side+"Top"]))
        + Math.max(...flows.map(r=>r[side+"Bot"])))/2;
      assert.equal(center("s"), center("t"), item.key+" root "+root);
    }
  }
});

test("单端居中按真实高度计算，避开早期占位且重复调用位置不变", () => {
  const lineages = new Map([[1,0,2,20],[2,2,3,16],[3,2,3,30],[4,0,1,20]].map(([id,start,end,h]) =>
    [id,{id,segments:[{start,end}],h}]));
  const params = {
    tm: {lineages, transitions:[2,3].map(target =>
      ({shape:"split_whole", source:1, target, moment:2, eventId:12}))},
    topSlotY: new Map([[1,0],[2,0],[3,20],[4,24]]),
    sampleTimes:[0.5,1.5,2.5],
    posAt: lin => ({y:params.topSlotY.get(lin.id),h:lin.h}),
    segAt: (lin,t) => lin.segments.find(s => t >= s.start && t < s.end),
    topY:0, gap:4, memo:new Map(),
  };
  centerTransforms(params);
  assert.equal(params.topSlotY.get(1), 0);
  lineages.delete(4);
  centerTransforms(params);
  assert.equal(params.topSlotY.get(1), 15);
  centerTransforms(params);
  assert.equal(params.topSlotY.get(1), 15);
});
