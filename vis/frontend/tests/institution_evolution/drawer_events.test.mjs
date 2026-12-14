import test from "node:test";
import assert from "node:assert/strict";
import { prepareTrackView } from "../../src/institution_evolution/track_view/pipeline.js";
import { buildHoverGatherModel, computeHoverGather } from "../../src/institution_evolution/track_view/hover_gather.js";
import { intraYearFraction } from "../../src/domain/snapshot.js";

function drawer({ whole = false, shift = 0, reverse = false, splitOffset = null, anonymous = false } = {}) {
  const transferred = splitOffset != null;
  const start = 960 + shift, end = 1080 + shift, change = 1000 + shift;
  const org = (id, parent, from = start, to = end) => ({
    id, title: id === 4 || id === 5 ? "同名署" : (reverse ? "院" : "司") + id,
    scopeRole: id === 1 ? "root" : "subordinate",
    intervals: [{ start: from, end: to, parents: parent ? [parent] : [], startAttested: true }],
    events: [],
  });
  const child = org(3, 2, start, whole || transferred ? change : end);
  if (transferred) child.intervals.push({ start: change, end, parents: [1], startAttested: true });
  const targets = transferred ? [4] : [4, 5];
  const at = id => transferred ? change + splitOffset : whole ? change :
    change + intraYearFraction(4, false, id === 4 ? 1 : 17);
  const orgs = [org(1), org(2, 1),
    ...Array.from({ length: 14 }, (_, i) => org(100 + i, 1)),
    ...Array.from({ length: 6 }, (_, i) => org(200 + i, 2)),
    child, ...targets.map(id => org(id, 1, at(id)))];
  const links = targets.map(id => ({
    id, eventId: anonymous ? null : whole ? 9 : id, source: 3, target: id,
    moment: at(id), kind: "split", subtypeCode: whole ? 5 : 4,
  }));
  const raw = {
    meta: { range: [start, end], case: { rootIds: [1], start, end } },
    orgs: reverse ? orgs.reverse() : orgs, links: reverse ? links.reverse() : links,
  };
  const { tm, geo, issues } = prepareTrackView(raw, {
    width: reverse ? 980 : 1200, channel: "none", showSubordinates: true, subordinateMode: "lens",
    focusMode: "drawer", expandedDrawerIds: new Set([2]), selectedIds: new Set([2]), showFooterNotes: false,
  });
  assert.deepEqual(issues, []);
  const model = buildHoverGatherModel(tm, geo);
  return { bundles: geo.contextLayout.clusterVerticalBundles, ribbons: geo.ribbons,
    hover: key => computeHoverGather(model, key), at };
}

test("整拆的两个同名去向有独立的关系记录和端点，调换输入、平移时间仍能聚拢", () => {
  for (const variant of [{}, { reverse: true, shift: 40 }]) {
    const { bundles, hover } = drawer({ ...variant, whole: true });
    assert.equal(bundles.length, 1);
    const [bundle] = bundles;
    assert.equal(bundle.eventId, 9);
    assert.deepEqual(bundle.dots.map(d => d.unitKey), ["d:2:3"]);
    assert.deepEqual(bundle.arrows.map(a => a.unitKey).sort(), ["4", "5"]);
    assert.deepEqual(bundle.members.map(m => [m.source, m.target, ...m.linkIds]).sort(), [[3, 4, 4], [3, 5, 5]]);
    assert.deepEqual(hover("d:2:3").relatedUnits, new Set(["d:2:3", "4", "5"]));
  }
});

test("同月两次析出共用时间刻度，但竖线、原始日期和对端高亮独立", () => {
  for (const reverse of [false, true]) {
    const { bundles, hover, at } = drawer({ reverse });
    assert.equal(bundles.length, 2);
    assert.equal(bundles[0].moment, bundles[1].moment);
    for (const id of [4, 5]) {
      const b = bundles.find(bundle => bundle.eventId === id);
      assert.equal(b.sourceMoment, at(id));
      assert.deepEqual(b.lineages, [3, id]);
      assert.deepEqual(hover(String(id)).relatedUnits, new Set(["d:2:3", String(id)]));
    }
  }
});

test("同刻但缺少事件 ID 的关系不能仅凭共端点合束", () => {
  const { bundles } = drawer({ whole: true, anonymous: true });
  assert.deepEqual(bundles.map(b => b.lineages).sort(), [[3, 4], [3, 5]]);
});

test("子署转出前后发生的分出，抽屉均不重复绘制已存在的原生流带", () => {
  for (const splitOffset of [-3, 30]) {
    for (const reverse of [false, true]) {
      const { bundles, ribbons, hover } = drawer({ splitOffset, reverse });
      assert.deepEqual(bundles, []);
      assert.deepEqual(ribbons.map(rb => [rb.tr.source, rb.tr.target]), [[3, 4]]);
      const plan = hover("4");
      assert.deepEqual(plan.relatedUnits, new Set(["3", "4"]));
      assert.equal(plan.relatedContainers.size, 0);
    }
  }
});
