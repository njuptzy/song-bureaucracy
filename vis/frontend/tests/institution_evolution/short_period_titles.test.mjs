import { test } from "node:test";
import assert from "node:assert/strict";
import { textWidth } from "../../src/institution_evolution/model.js";
import { auditTrackGeometry, prepareTrackView } from "../../src/institution_evolution/track_view/pipeline.js";

function shortLivedInstitution() {
  const org = (id, start, end) => ({
    id, title: id === 1 ? "三司都勾院" : "机构" + id,
    scopeRole: id === 1 ? "root" : "related",
    intervals: [{ start, end, parents: [] }], events: [],
  });
  return {
    meta: { case: { rootIds: [1] }, range: [1000, 1040] },
    orgs: [org(1, 1020, 1020.25), org(2, 1000, 1020), org(3, 1000, 1020),
      org(4, 1020.25, 1040), org(5, 1020.25, 1040)],
    links: [],
    atomicOperations: [
      { id: 1, eventId: 1, moment: 1020, subtypeCode: 8, subtypeLabel: "合成新机构",
        op: "Transform", edgeKind: "E_T", entityId: 2, sourceIds: [2, 3], targetIds: [1], payload: {} },
      { id: 2, eventId: 2, moment: 1020.25, subtypeCode: 5, subtypeLabel: "整拆为新机构",
        op: "Transform", edgeKind: "E_T", entityId: 1, sourceIds: [1], targetIds: [4, 5], payload: {} },
    ],
  };
}

test("短时合成又整拆：两端流带间保留完整机构名，空余轴宽足够时不加宽画布", () => {
  const view = prepareTrackView(shortLivedInstitution(), { width: 780, textWidth });
  assert.equal(view.width, 780);
  assert.deepEqual(view.issues, []);
  assert.equal(view.geo.ribbons.length, 4);
  const labels = view.geo.runGeoms.flatMap(run => run.labels).filter(l => l.entityId === 1);
  assert.ok(labels.some(l => l.avail >= textWidth("三司都勾院", 13)));
  for (const t of [1020, 1020.123, 1020 + 6/26]) assert.ok(Math.abs(view.invert(view.x(t)) - t) < 1e-6);
  assert.equal(view.x(1020.25), view.x(1020 + 6/26));
});

test("窄屏保留分合流带，允许省略极窄片标题；仅显式关闭适宽才可扩宽", () => {
  const options = { width: 190, textWidth };
  const view = prepareTrackView(shortLivedInstitution(), options);
  const expanded = prepareTrackView(shortLivedInstitution(), { ...options, fitWidth: false });
  assert.equal(view.width, options.width);
  assert.equal(view.plotRight, options.width - 24);
  assert.ok(expanded.width > options.width);
  assert.deepEqual(view.issues, []);
  assert.deepEqual(expanded.issues, []);
  assert.equal(view.geo.ribbons.length, 4);
  assert.equal(view.geo.runGeoms.length, 5);
  assert.ok(view.geo.runGeoms.some(run => !run.labels.length));
  assert.ok(expanded.geo.runGeoms.every(run => run.labels.length));
  const run = view.geo.runGeoms.find(r => r.labels.length);
  run.labels[0].avail = 8;
  assert.ok(auditTrackGeometry(view.tm, view.geo, view).some(issue => issue.type === "label_too_narrow"));
});
