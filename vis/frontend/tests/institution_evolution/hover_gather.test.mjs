import test from "node:test";
import assert from "node:assert/strict";
import { buildHoverGatherModel, computeHoverGather, gatherUnitKeyOf } from "../../src/institution_evolution/track_view/hover_gather.js";
import { prepareTrackView } from "../../src/institution_evolution/track_view/pipeline.js";
import { verticalGeometry } from "../../src/institution_evolution/track_view/flow_geometry.js";

test("多对多改置整体移动，悬停只关联有据端点，紧凑行和不等行高保持边界", () => {
  const members = [[3, 5], [4, 6], [3, 6]].map(([source, target]) => ({ source, target }));
  const row = (id, y, h) => ({ band: { lineage: { id, role: "peer" } }, pieces: [{ y, h }] });
  const geo = {
    runGeoms: [row(2, 0, 10), row(7, 11, 10), row(3, 22, 12), row(5, 22, 12), row(4, 35, 8), row(6, 35, 8)],
    ribbons: [{ kind: "reorg_bundle", tr: members[0], members }],
    contextLayout: { clusterVerticalBundles: [{ dots: [{ lineageId: 2, y: 10 }], arrows: [{ lineageId: 5, y: 22 }] }] },
  };
  const model = buildHoverGatherModel({ rootLineageId: 1 }, geo);
  const plan = computeHoverGather(model, "2");
  assert.deepEqual(["3", "4", "5", "6"].map(id => plan.shiftByUnit.get(id)), [-11, -11, -11, -11]);
  assert.equal(plan.shiftByUnit.get("7") + 21, 43);
  assertBlocksDisjoint(model, plan);
  assert.deepEqual(computeHoverGather(model, "4").relatedUnits, new Set(["4", "6"]));
});

test("共源分拆的空心圆和标签始终居中，复位还原首帧", () => {
  const vb = { mode: "co_split", px: 80, minY: 30, maxY: 120, labelY: 75,
    dots: [{ lineageId: null, y: 75 }], arrows: [{ y: 30, dir: -1 }, { y: 120, dir: 1 }] };
  const before = verticalGeometry(vb);
  const moved = verticalGeometry(vb, [0], [0, -60]);
  assert.equal(moved.dots[0], 45);
  assert.equal(moved.tagY, before.tagY - 30);
  assert.deepEqual(verticalGeometry(vb, [0], [0, 0]), before);
});

function assertBlocksDisjoint(model, plan) {
  const shifted = model.blocks.map((blk, idx) => {
    const repUnit = [...blk.units].find((u) => !model.drawerHostOfUnit.has(u)) || [...blk.units][0];
    const dy = plan?.shiftByUnit.get(repUnit) || 0;
    return { idx, y0: blk.y0 + dy, y1: blk.y1 + dy };
  }).sort((a, b) => a.y0 - b.y0);
  for (let i = 0; i < shifted.length - 1; i += 1) {
    assert.ok(
      shifted[i].y1 <= shifted[i + 1].y0 + 0.5,
      `block overlap between #${shifted[i].idx} [${shifted[i].y0}, ${shifted[i].y1}] and #${shifted[i + 1].idx} [${shifted[i + 1].y0}, ${shifted[i + 1].y1}]`,
    );
  }
}

function makeSansiDrawerMock() {
  const tm = { rootLineageId: 912 };
  const band = (id, role, y, h) => ({
    band: { lineage: { id, role } },
    pieces: [{ y, h, stub: false }],
  });
  const ctxItem = (linId, hostLinId, y, h = 17) => ({
    hostLinId,
    isCompressed: false,
    item: { lineageId: linId },
    pieces: [{ y, h }],
  });
  const geo = {
    runGeoms: [
      band(912, "root", 40, 500),
      band(184, "peer", 80, 120),    // 户部 drawer (open)
      band(1725, "peer", 80, 20),    // 左计司 (same row as 户部 top)
      band(1691, "peer", 210, 22),   // 盐铁部
      band(1692, "peer", 240, 22),   // 度支部
      band(1872, "peer", 272, 22),   // 盐铁、户部勾院
      band(1874, "peer", 272, 22),   // 三司都勾院 (same row)
      band(1711, "peer", 304, 22),   // 三司都凭由司
      band(1859, "peer", 336, 22),   // 粮料院 row 1
      band(1952, "peer", 362, 22),   // 步军粮料院 row 2
    ],
    ribbons: [
      { kind: "reorganize", tr: { source: 184, target: 1725 } },
      { kind: "reorganize", tr: { source: 1691, target: 1725 } },
      { kind: "port_flow", tr: { source: 1859, target: 1952 } },
    ],
    contextLayout: {
      items: [
        // 户部(184) 抽屉内 4 个子司
        ctxItem(1758, 184, 108, 17), // 户部勾院
        ctxItem(1933, 184, 130, 17), // 户部凭由司
        ctxItem(1845, 184, 152, 17), // 上供案
        ctxItem(1753, 184, 174, 17), // 理欠司 (inside 户部 drawer)
        // 三司(912) 一级平铺子司
        ctxItem(1753, 912, 410, 17), // 理欠司 (dual-host L1 copy!)
        ctxItem(5001, 912, 434, 17), // 琼林苑 (static unrelated)
      ],
      clusterVerticalBundles: [
        {
          px: 120,
          minY: 116.5,
          maxY: 272,
          dots: [{ lineageId: 1758, y: 116.5 }],
          arrows: [{ lineageId: 1874, y: 272, dir: 1 }],
          lineages: [1758, 1874],
        },
        {
          px: 260,
          minY: 138.5,
          maxY: 304,
          dots: [{ lineageId: 1933, y: 138.5 }],
          arrows: [{ lineageId: 1711, y: 304, dir: 1 }],
          lineages: [1933, 1711],
        },
      ],
    },
  };
  return { tm, geo };
}

test("hover_gather separates dual-host lineages and pulls cross-drawer vlink peers with zero anchor motion", () => {
  const { tm, geo } = makeSansiDrawerMock();
  const model = buildHoverGatherModel(tm, geo);

  // Dual-host 理欠司(1753) must NOT fuse 户部 drawer (y=80..200) with L1 理欠司 (y=410..427)
  assert.notEqual(
    model.blockIndexByUnit.get(gatherUnitKeyOf(1753, 184, 912)),
    model.blockIndexByUnit.get(gatherUnitKeyOf(1753, 912, 912)),
  );
  // 粮料院 2-row solid Port-Flow group stays atomic
  assert.equal(model.blockIndexByUnit.get("1859"), model.blockIndexByUnit.get("1952"));

  // Hovering open drawer background container (184) must return null (no flicker on internal gaps)
  assert.equal(computeHoverGather(model, "184"), null);

  // Hovering static unrelated bar (5001) still highlights itself consistently (and dims others) without vertical motion
  const staticPlan = computeHoverGather(model, "5001");
  assert.ok(staticPlan, "hovering any non-container bar should uniformly highlight itself and dim unrelated bars");
  assert.deepEqual(staticPlan.relatedUnits, new Set(["5001"]));
  assert.equal(staticPlan.hasMotion, false);

  // Hovering 户部勾院 inside 户部 drawer: 户部 stays fixed (dy=0), 勾院(1872/1874) slides UP, 盐铁/度支 slide DOWN
  const hubuGouyuan = gatherUnitKeyOf(1758, 184, 912);
  const planDown = computeHoverGather(model, hubuGouyuan);
  assert.ok(planDown?.hasMotion);
  assert.equal(planDown.shiftByUnit.get(hubuGouyuan) || 0, 0);
  assert.equal(planDown.shiftByUnit.get("184") || 0, 0);
  assert.ok((planDown.shiftByUnit.get("1874") || 0) < 0, "三司都勾院 should glide UP");
  assert.equal(planDown.shiftByUnit.get("1872"), planDown.shiftByUnit.get("1874"), "same-row peers move together");
  assert.ok((planDown.shiftByUnit.get("1691") || 0) > 0, "盐铁部 should yield DOWN");
  assert.ok((planDown.shiftByUnit.get("1692") || 0) > 0, "度支部 should yield DOWN");
  assert.ok(planDown.relatedContainers.has("184"), "enclosing drawer stays legible");
  assertBlocksDisjoint(model, planDown);

  // Hovering 三司都勾院(1874): 勾院 stays fixed (dy=0), 户部 slides DOWN above it, AND 户部勾院 tucks to bottom of 户部 drawer!
  const planUp = computeHoverGather(model, "1874");
  assert.ok(planUp?.hasMotion);
  assert.equal(planUp.shiftByUnit.get("1874") || 0, 0);
  const hubuDy = planUp.shiftByUnit.get("184") || 0;
  const gouyuanDy = planUp.shiftByUnit.get(hubuGouyuan) || 0;
  assert.ok(hubuDy > 0, "户部 drawer should glide DOWN right above 三司都勾院");
  assert.ok(gouyuanDy > hubuDy, "户部勾院 should tuck down to the bottom edge inside 户部 drawer");
  assert.ok((planUp.shiftByUnit.get("1691") || 0) < 0, "盐铁部 should yield UP");
  assertBlocksDisjoint(model, planUp);

  // Verify tucked drawer rows stay strictly inside shifted 户部 drawer inner span with zero overlap
  const drawerUnits = [1758, 1933, 1845, 1753].map((id) => gatherUnitKeyOf(id, 184, 912));
  const drawerRows = drawerUnits.map((uk) => {
    const b = model.drawerItemBoundsByUnit.get(uk);
    const dy = planUp.shiftByUnit.get(uk) || 0;
    return { uk, y0: b.y0 + dy, y1: b.y1 + dy };
  }).sort((a, b) => a.y0 - b.y0);
  for (let i = 0; i < drawerRows.length - 1; i += 1) {
    assert.ok(drawerRows[i].y1 <= drawerRows[i + 1].y0 + 0.5, "drawer internal rows must not overlap");
  }
  assert.equal(drawerRows.at(-1).uk, hubuGouyuan, "户部勾院 should occupy the bottom-most row of 户部 drawer");
});

test("hover_gather pulls non-adjacent same-drawer rows together while keeping hovered row fixed", () => {
  const tm = { rootLineageId: 1 };
  const geo = {
    runGeoms: [
      { band: { lineage: { id: 1, role: "root" } }, pieces: [{ y: 20, h: 200, stub: false }] },
      { band: { lineage: { id: 10, role: "peer" } }, pieces: [{ y: 40, h: 140, stub: false }] },
    ],
    ribbons: [],
    contextLayout: {
      items: [
        { hostLinId: 10, isCompressed: false, item: { lineageId: 101 }, pieces: [{ y: 60, h: 16 }] },
        { hostLinId: 10, isCompressed: false, item: { lineageId: 102 }, pieces: [{ y: 82, h: 16 }] },
        { hostLinId: 10, isCompressed: false, item: { lineageId: 103 }, pieces: [{ y: 104, h: 16 }] },
        { hostLinId: 10, isCompressed: false, item: { lineageId: 104 }, pieces: [{ y: 126, h: 16 }] },
      ],
      clusterVerticalBundles: [
        {
          px: 200,
          minY: 68,
          maxY: 126,
          dots: [{ lineageId: 101, y: 68 }],
          arrows: [{ lineageId: 104, y: 126, dir: 1 }],
          lineages: [101, 104],
        },
      ],
    },
  };
  const model = buildHoverGatherModel(tm, geo);
  const k101 = gatherUnitKeyOf(101, 10, 1);
  const k102 = gatherUnitKeyOf(102, 10, 1);
  const k103 = gatherUnitKeyOf(103, 10, 1);
  const k104 = gatherUnitKeyOf(104, 10, 1);

  const p1 = computeHoverGather(model, k101);
  assert.ok(p1?.hasMotion);
  assert.equal(p1.shiftByUnit.get(k101) || 0, 0);
  assert.equal(p1.shiftByUnit.get(k104), -44);
  assert.equal(p1.shiftByUnit.get(k102), 22);
  assert.equal(p1.shiftByUnit.get(k103), 22);

  const p4 = computeHoverGather(model, k104);
  assert.ok(p4?.hasMotion);
  assert.equal(p4.shiftByUnit.get(k104) || 0, 0);
  assert.equal(p4.shiftByUnit.get(k101), 44);
  assert.equal(p4.shiftByUnit.get(k102), -22);
  assert.equal(p4.shiftByUnit.get(k103), -22);
});

test("hover_gather shifts intervening atomic Port-Flow groups as a unit when flat L1 bars gather", () => {
  const tm = { rootLineageId: 1 };
  const geo = {
    runGeoms: [
      { band: { lineage: { id: 1, role: "root" } }, pieces: [{ y: 20, h: 240, stub: false }] },
      { band: { lineage: { id: 21, role: "peer" } }, pieces: [{ y: 50, h: 20, stub: false }] },
      { band: { lineage: { id: 22, role: "peer" } }, pieces: [{ y: 80, h: 20, stub: false }] },
      { band: { lineage: { id: 23, role: "peer" } }, pieces: [{ y: 106, h: 20, stub: false }] },
      { band: { lineage: { id: 24, role: "peer" } }, pieces: [{ y: 140, h: 20, stub: false }] },
    ],
    ribbons: [
      { kind: "port_flow", tr: { source: 22, target: 23 } },
    ],
    contextLayout: {
      items: [],
      clusterVerticalBundles: [
        {
          px: 180,
          minY: 60,
          maxY: 140,
          dots: [{ lineageId: 21, y: 60 }],
          arrows: [{ lineageId: 24, y: 140, dir: 1 }],
          lineages: [21, 24],
        },
      ],
    },
  };
  const model = buildHoverGatherModel(tm, geo);
  const plan = computeHoverGather(model, "21");
  assert.ok(plan?.hasMotion);
  assert.equal(plan.shiftByUnit.get("21") || 0, 0);
  assert.equal(plan.shiftByUnit.get("24"), -60);
  // Both rows of Port-Flow group (22 & 23) must shift by the exact same dy!
  assert.equal(plan.shiftByUnit.get("22"), plan.shiftByUnit.get("23"));
  assert.ok((plan.shiftByUnit.get("22") || 0) > 0);
  assertBlocksDisjoint(model, plan);
});

test("prepareTrackView emits data-gather-unit and data-ribbon-units attributes in scene layers", () => {
  const raw = {
    meta: { range: [960, 1080], case: { rootIds: [1], rootTitle: "总司", start: 960, end: 1080 } },
    orgs: [
      { id: 1, title: "总司", scopeRole: "root", intervals: [{ start: 960, end: 1080, parents: [], startAttested: true }], events: [] },
      { id: 2, title: "甲司", scopeRole: "subordinate", intervals: [{ start: 960, end: 1010, parents: [1], startAttested: true }], events: [] },
      { id: 3, title: "乙司", scopeRole: "subordinate", intervals: [{ start: 960, end: 1010, parents: [1], startAttested: true }], events: [] },
      { id: 4, title: "甲乙合司", scopeRole: "subordinate", intervals: [{ start: 1010, end: 1080, parents: [1], startAttested: true }], events: [] },
    ],
    links: [
      { id: 100, source: 2, target: 4, moment: 1010, kind: "merge_synth" },
      { id: 101, source: 3, target: 4, moment: 1010, kind: "merge_synth" },
    ],
  };
  const view = prepareTrackView(raw, {
    width: 960,
    channel: "none",
    showSubordinates: true,
    subordinateMode: "lens",
    focusMode: "overview",
    showFooterNotes: false,
  });
  const gatherBands = view.scene.layers.bands.filter((n) => n.attrs?.["data-gather-unit"] != null);
  const gatherRibbons = view.scene.layers.ribbons.filter((n) => n.attrs?.["data-ribbon-units"] != null);
  assert.ok(gatherBands.length >= 3, "non-root bands should carry data-gather-unit");
  assert.ok(gatherRibbons.length >= 2, "ribbons should carry data-ribbon-units");
  const model = buildHoverGatherModel(view.tm, view.geo);
  assert.ok(model.blocks.length >= 1);
});
