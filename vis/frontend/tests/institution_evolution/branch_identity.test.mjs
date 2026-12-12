import assert from "node:assert/strict";
import test from "node:test";
import { prepareTrackView } from "../../src/institution_evolution/track_view/pipeline.js";
import { cases, fixtureFor } from "../../scripts/fixtures/evolution_rule_cases.mjs";

test("分出独立机构：换焦点、名称、编号、年代和输入次序仍从同一母带敞口分出", () => {
  for (const [a,b,m,A,B] of [[1,2,1020,"甲司","乙司"],[723,16,1173,"掌计总院","新置分司"]]) {
    for (const focus of [a,b]) for (const reverse of [false,true]) {
      const org = (id,title,start) => ({
        id, title, scopeRole: id === focus ? "root" : "related",
        intervals: [{ start, end: m + 20, parents: [], startAttested: start === m }],
      });
      const orgs = [org(a,A,m-20), org(b,B,m)];
      const raw = {
        meta: { case: { rootIds:[focus] }, range:[m-20,m+20] },
        orgs: reverse ? orgs.reverse() : orgs,
        links: [{id:7, source:a, target:b, moment:m, kind:"split", subtypeCode:4}],
      };
      const {geo,issues} = prepareTrackView(raw,{width:780});
      assert.deepEqual(issues, []);
      const find = id => geo.runGeoms.find(g => g.band.lineage.members.includes(id));
      const mother = find(a), branch = find(b);
      const [left,right] = mother.pieces;
      const [flow] = geo.ribbons;
      assert.equal(flow.flowSubtype, "split_out");
      assert.equal(left.y, right.y);
      assert.ok(left.h > right.h);
      assert.equal(flow.sTop, right.y + right.h);
      assert.equal(flow.sBot, left.y + left.h);
      assert.equal(flow.sBot-flow.sTop, flow.tBot-flow.tTop);
      assert.equal(branch.run.startOpen, true);
      assert.equal(branch.pieces[0].seg.container, null);
      assert.deepEqual(mother.labels.map(l => l.text), [A,A]);
      assert.deepEqual(branch.labels.map(l => l.text), [B]);
      assert.ok(mother.labels[0].x1 <= flow.xs && mother.labels[1].x0 >= flow.xe);
    }
  }
});

test("划入、脱离、改隶：子带连续，转弯两侧各有不压线的名称", () => {
  for (const c of cases.filter(c => ["10","11","12"].includes(c.key))) for (const focus of c.roots) {
    const {geo} = prepareTrackView(fixtureFor(c,focus), {width:780});
    const child = geo.runGeoms.find(g => g.joints.some(j => j.a.seg.container !== j.b.seg.container));
    const [j] = child.joints;
    assert.notEqual(j.yaTop,j.ybTop);
    assert.equal(child.labels.length,2);
    assert.ok(child.labels[0].x1 <= j.wa && child.labels[1].x0 >= j.wb);
  }
});
