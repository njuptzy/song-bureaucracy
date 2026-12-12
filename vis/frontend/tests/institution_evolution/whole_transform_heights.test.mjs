import { test } from "node:test";
import assert from "node:assert/strict";
import { cases, fixtureFor } from "../../scripts/fixtures/evolution_rule_cases.mjs";
import { prepareTrackView } from "../../src/institution_evolution/track_view/pipeline.js";

test("整拆与合成的各支厚度合计为主端高度，外缘居中且与观察焦点无关", () => {
  for (const item of cases.filter(c => c.code === 5 || c.code === 8)) {
    for (const n of [2,3]) for (const focus of item.roots) {
      const raw = fixtureFor(item, focus);
      const split = item.code === 5;
      if (n === 3) {
        const peer = structuredClone(raw.orgs.find(o => o.id === 2));
        raw.orgs.push({...peer, id:4, title:"丁司", scopeRole:"related"});
        raw.atomicOperations[0][split ? "targetIds" : "sourceIds"].push(4);
        raw.links = [];
      }
      const {geo,issues} = prepareTrackView(raw, {width:780,channel:"both"});
      assert.deepEqual(issues, []);
      assert.equal(geo.ribbons.length,n);
      for (const f of geo.ribbons) {
        assert.equal(f.sBot - f.sTop,18);
        assert.equal(f.tBot - f.tTop,18);
      }
      const center = side => (Math.min(...geo.ribbons.map(f => f[side+"Top"]))
        + Math.max(...geo.ribbons.map(f => f[side+"Bot"])))/2;
      assert.equal(center("s"), center("t"));
    }
  }
});

test("新机构含职事时保留内部空间，不把职事行高反推到整拆前", () => {
  const raw = fixtureFor(cases.find(c => c.code === 5),1);
  raw.orgs.find(o => o.id === 2).duties = ["库藏","粮料","盐铁"].map(text => ({text}));
  const {geo,issues} = prepareTrackView(raw, {width:780,channel:"both"});
  assert.deepEqual(issues, []);
  const original = geo.runGeoms.find(g=>g.band.lineage.id===1).pieces[0];
  const target = geo.runGeoms.find(g=>g.band.lineage.id===2).pieces[0];
  assert.equal(original.h,36);
  assert.ok(target.h>36);
  assert.ok(geo.veins.length>=2 && geo.veins.every(v=>v.y0<target.y+target.h));
});
