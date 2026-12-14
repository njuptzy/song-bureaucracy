import assert from "node:assert/strict";
import test from "node:test";
import { intraYearFraction } from "../../src/domain/snapshot.js";
import { prepareTrackView } from "../../src/institution_evolution/track_view/pipeline.js";
import { sceneToSvgString } from "../../src/institution_evolution/track_view/scene.js";

const overview = {
  width: 1122, useWarp: false, showSubordinates: true, subordinateMode: "lens",
  focusMode: "overview", channel: "none", showFooterNotes: false,
};

function hub(n, year, range = [year, year + 1]) {
  const orgs = Array.from({ length: n + 1 }, (_, i) => ({
    id: i + 1, title: "署" + i, scopeRole: i ? "descendant" : "root", events: [],
    intervals: [{ start: year, end: year + 1, parents: i ? [1] : [], startAttested: true }],
  }));
  return { meta: { range, case: { rootIds: [1] } }, roots: [1], orgs, links: [] };
}

test("辖属窄片省去标签时仍保留全部机构和 SVG 命中区", () => {
  for (const n of [10, 11]) for (const width of [1122, 1410]) {
    const raw = hub(n, 1010, [990, 1040]);
    const v = prepareTrackView(raw, { ...overview, width });
    const hits = v.scene.layers.bands.filter(node =>
      node.children?.some(c => c.attrs?.class === "tv-ctx-hit" && c.attrs.width > 0));
    assert.deepEqual(new Set(hits.map(node => node.meta.entityId)), new Set(raw.orgs.slice(1).map(o => o.id)));
    for (const { pieces } of v.geo.contextLayout.items) for (const p of pieces) {
      assert.ok(p.hostLeft <= p.x0 && p.x0 < p.x1 && p.x1 <= p.hostRight);
    }
    assert.deepEqual(v.issues, []);
  }
});

test("平铺和普通下属共用主轨月坐标，平闰分列，同月起止按点标注并保留原证据", () => {
  for (const clusterOverview of [true, false]) for (const year of [1010, 1161]) {
    const raw = hub(11, year);
    const day = (d, leap = false) => year + intraYearFraction(3, leap, d);
    raw.orgs[1].intervals[0].start = day(1);
    raw.orgs[2].intervals[0].start = day(28);
    raw.orgs[3].intervals[0].start = day(1, true);
    const short = raw.orgs[4].intervals[0];
    Object.assign(short, { start: day(28), end: day(30), evidenceRelationIds: [345] });
    raw.orgs.reverse();
    const v = prepareTrackView(raw, { ...overview, clusterOverview });
    const pieces = new Map(v.geo.contextLayout.items.flatMap(e => e.pieces).map(p => [p.entityId, p]));
    assert.equal(pieces.get(2).x0, v.x(day(1)));
    assert.equal(pieces.get(3).x0, pieces.get(2).x0);
    assert.ok(pieces.get(4).x0 > pieces.get(2).x0);
    assert.equal(pieces.get(5).x0, pieces.get(5).x1);
    assert.equal(pieces.get(5).x0, pieces.get(2).x0);
    assert.match(sceneToSvgString(v.scene, v), /tv-ctx-month/);
    const details = v.tm.monthDetails.filter(d => d.entityId === 5);
    assert.equal(details.length, 1);
    assert.equal(details[0].sourceMoment, day(28));
    assert.equal(details[0].sourceEnd, day(30));
    assert.deepEqual(details[0].record.evidenceRelationIds, [345]);
    assert.equal(short.start, day(28));
    assert.deepEqual(v.issues, []);
  }
});
