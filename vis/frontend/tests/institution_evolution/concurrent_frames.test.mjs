import test from "node:test";
import assert from "node:assert/strict";
import { cases, fixtureFor } from "../../scripts/fixtures/evolution_rule_cases.mjs";
import { prepareTrackView } from "../../src/institution_evolution/track_view/pipeline.js";
import { PAL } from "../../src/institution_evolution/track_view/scene.js";
import { drawConcurrentFrames } from "../../src/institution_evolution/track_view/concurrent_frames.js";

const sample = key => cases.find(t => t.key === key);
const render = ({ tm, geo, x }) => {
  const layers = { callouts: [] }, extraDefs = [];
  const drawn = drawConcurrentFrames(tm, geo, layers, {
    x, palette: PAL, extraDefs, el: (tag, attrs) => ({ tag, attrs }),
    g: (attrs, children, meta) => ({ attrs, children, meta }),
  });
  return { drawn, groups: layers.callouts, extraDefs };
};

test("焦点在任一上级或子机构时，两父框交集只落在同期子带的上下留白内", () => {
  const c = sample("13a");
  for (const focus of c.roots) {
    const view = prepareTrackView(fixtureFor(c, focus), { width: 780 });
    const { drawn, groups, extraDefs } = render(view);
    assert.deepEqual([...drawn], [view.geo.ruleMarks[0].key]);
    assert.equal(extraDefs.length, 1);
    const hatch = groups[0].children.filter(n => n.attrs.fill.startsWith("url("));
    const child = view.geo.posAt(view.tm.lineages.get(3), 1030);
    assert.equal(hatch.length, 2);
    for (const { attrs: a } of hatch) {
      assert.ok(a.x >= view.x(1020) && a.x + a.width <= view.x(1040));
      assert.ok(a.y >= child.y + child.h || a.y + a.height <= child.y);
    }
  }
});

test("兼管、缺少一个上级或两框之间另有机构，不画双框交集", () => {
  const partial = fixtureFor(sample("13a"));
  partial.orgs = partial.orgs.filter(o => o.id !== 2);
  for (const raw of [partial, fixtureFor(sample("13b"))]) {
    assert.equal(render(prepareTrackView(raw, { width: 780 })).drawn.size, 0);
  }
  const view = prepareTrackView(fixtureFor(sample("13a"), 3), { width: 780 });
  const sibling = { id: 8, members: [8] };
  view.tm.lineages.set(8, sibling);
  const { segAt, posAt } = view.geo;
  const bottom = posAt(view.tm.lineages.get(2), 1030).y;
  view.geo.segAt = (lin, t) => lin === sibling ? { start: 1020, end: 1040 } : segAt(lin, t);
  view.geo.posAt = (lin, t) => lin === sibling ? { y: bottom - 8, h: 6 } : posAt(lin, t);
  assert.equal(render(view).drawn.size, 0);
});

test("双正式统属：三个视角保持相同位置，左右各标三名，斜纹在共辖终止时停止", () => {
  let reference;
  for (const focus of sample("13a").roots) {
    const raw = fixtureFor(sample("13a"), focus);
    const child = raw.orgs.find(o => o.id === 3);
    child.intervals[1].end = 1030;
    child.intervals.push({start:1030, end:1040, parents:[1]});
    raw.orgs.reverse();
    raw.links.reverse();
    const view = prepareTrackView(raw, {width:1000});
    const {geo,tm,x} = view;
    const positions = [1,3,2].map(id => geo.posAt(tm.lineages.get(id),1025).y);
    assert.ok(positions[0] < positions[1] && positions[1] < positions[2]);
    reference ??= positions;
    assert.deepEqual(positions, reference);
    for (const g of geo.runGeoms) {
      assert.ok(g.labels.some(l => !l.sharedRole && l.cx < x(1020)));
      assert.ok(g.labels.some(l => l.sharedRole && l.cx > x(1020) && l.cx < x(1030)));
      assert.ok(g.labels.every(l => !l.sharedRole || l.cx < x(1030)));
    }
    const hatch = render(view).groups[0].children.filter(n => n.attrs.fill.startsWith("url("));
    assert.equal(hatch.length, 2);
    assert.equal(hatch[0].attrs.height,hatch[1].attrs.height);
    for (const {attrs} of hatch) assert.ok(attrs.x >= x(1020) && attrs.x + attrs.width <= x(1030));
  }
});
