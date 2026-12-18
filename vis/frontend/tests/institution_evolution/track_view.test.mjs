import test from "node:test";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";

import {
  EPS_T,
  linkKind,
  groupEvents,
  buildTrackModel,
} from "../../src/institution_evolution/track_view/track_model.js";
import {
  distributeNeeds,
  warpAt,
  warpInvert,
} from "../../src/institution_evolution/track_view/time_axis.js";
import {
  GEO,
} from "../../src/institution_evolution/track_view/layout.js";
import {
  prepareTrackView,
  auditTrackGeometry,
} from "../../src/institution_evolution/track_view/pipeline.js";
import {
  sceneToSvgString,
} from "../../src/institution_evolution/track_view/scene.js";

function makeSyntheticPayload() {
  return {
    meta: {
      case: {
        rootIds: ["E_ROOT"],
        label: "在京市易务",
      },
      range: [1072, 1090],
    },
    orgs: [
      {
        id: "E_ROOT",
        title: "在京市易务",
        scopeRole: "root",
        intervals: [
          { start: 1072.3, end: 1073.8, parents: [], startAttested: true },
          { start: 1073.8, end: 1090, parents: ["E_SUP_NEW"], startAttested: false },
        ],
        duties: [
          { id: "D1", text: "官钱贷赊", start: 1072.3, end: 1090 },
          { id: "D2", text: "平抑物价", start: 1072.3, end: 1090 },
        ],
      },
      {
        id: "E_QUEHUO",
        title: "榷货务",
        scopeRole: "related",
        intervals: [
          { start: 1072, end: 1072.54, parents: [], startAttested: false },
          { start: 1084.4, end: 1090, parents: [], startAttested: true },
        ],
        duties: [
          { id: "D3", text: "茶叶买卖", start: 1084.4, end: 1090 },
        ],
      },
      {
        id: "E_XIAJIE",
        title: "在京市易西务下界",
        scopeRole: "subordinate",
        intervals: [
          { start: 1072.54, end: 1084.4, parents: ["E_ROOT"], startAttested: true },
        ],
        duties: [
          { id: "D4", text: "飞钱钞券", start: 1072.54, end: 1084.4 },
        ],
      },
      {
        id: "E_ZAMAI",
        title: "杂卖场",
        scopeRole: "related",
        intervals: [
          { start: 1072, end: 1075, parents: [], startAttested: false },
        ],
      },
    ],
    externalParents: [
      {
        id: "E_SUP_OLD",
        title: "提举在京市易务司",
        intervals: [{ start: 1072.5, end: 1073.8, startAttested: false }],
        renames: [{ fromId: "E_SUP_OLD", toId: "E_SUP_NEW", moment: 1073.8 }],
      },
      {
        id: "E_SUP_NEW",
        title: "都提举市易司",
        intervals: [{ start: 1073.8, end: 1090, startAttested: true }],
      },
    ],
    staff: [
      {
        id: "S1",
        official: "O1",
        title: "提举官",
        org: "E_ROOT",
        intervals: [{ start: 1072.3, end: 1084.4, quota: "一员" }],
      },
      {
        id: "S2",
        official: "O2",
        title: "监官",
        org: "E_ROOT",
        intervals: [{ start: 1072.3, end: 1090, quota: "二员" }],
      },
    ],
    links: [
      {
        id: "L_RENAME_SUP",
        source: "E_SUP_OLD",
        target: "E_SUP_NEW",
        kind: "rename",
        subtypeCode: 27,
        moment: 1073.8,
        label: "提举在京市易务司改名都提举市易司",
      },
      {
        id: "L_BELONG_ROOT",
        source: "E_SUP_NEW",
        target: "E_ROOT",
        kind: "become_subordinate",
        subtypeCode: 15,
        moment: 1073.8,
      },
      {
        id: "L_RENAME_QUEHUO",
        source: "E_QUEHUO",
        target: "E_XIAJIE",
        kind: "rename",
        subtypeCode: 27,
        moment: 1072.54,
      },
      {
        id: "L_SUB_XIAJIE",
        source: "E_ROOT",
        target: "E_XIAJIE",
        kind: "become_subordinate",
        subtypeCode: 15,
        moment: 1072.545, // within EPS_T of 1072.54
      },
      {
        id: "L_MERGE_QUEHUO",
        source: "E_QUEHUO",
        target: "E_ROOT",
        kind: "merge",
        subtypeCode: 10,
        moment: 1072.54,
      },
      {
        id: "L_IND_XIAJIE",
        source: "E_ROOT",
        target: "E_XIAJIE",
        kind: "become_independent",
        subtypeCode: 16,
        moment: 1084.4,
      },
      {
        id: "L_RESTORE_QUEHUO",
        source: "E_XIAJIE",
        target: "E_QUEHUO",
        kind: "rename",
        subtypeCode: 27,
        moment: 1084.4,
      },
      {
        id: "L_MERGE_ZAMAI",
        source: "E_ZAMAI",
        target: "E_ROOT",
        kind: "merge",
        subtypeCode: 10,
        moment: 1075,
        label: "杂卖场并入在京市易务",
      },
    ],
  };
}

test("linkKind 与 groupEvents 正确归类演变子类并依据事件 ID 聚合", () => {
  assert.equal(linkKind({ subtypeCode: 22, kind: "rename" }), "rename");
  assert.equal(linkKind({ subtypeCode: 10, kind: "belong" }), "attach");
  assert.equal(linkKind({ subtypeCode: 11, kind: "independent" }), "detach");
  assert.equal(linkKind({ subtypeCode: 7, kind: "merge" }), "merge");

  const rows = [
    { id: "a", source: "A", target: "B", subtypeCode: 22, moment: 1072.5385 },
    { id: "b", source: "R", target: "B", subtypeCode: 10, moment: 1072.5445 },
    { id: "c", source: "C", target: "R", subtypeCode: 7, moment: 1075.0 },
  ];
  assert.equal(groupEvents(rows).length, 3, "仅时间接近不能合组");
  rows[0].eventId = rows[1].eventId = "E";
  assert.equal(groupEvents(rows).length, 2, "同一事件的关系保留为一组");
  assert.ok(Math.abs(1072.5445 - 1072.5385) < EPS_T);
});

test("buildTrackModel 合并改名谱系、保持实体延续优先于终止、并建立嵌套容器", () => {
  const raw = makeSyntheticPayload();
  const tm = buildTrackModel(raw, {
    range: [1072, 1090],
    undatedList: [{ id: "U1", title: "三司" }],
  });
  const allLineages = [...tm.lineages.values()];

  // 上级改名链合并为单条谱系
  const supTrack = allLineages.find((lin) => lin.members.includes("E_SUP_NEW"));
  assert.ok(supTrack, "应存在上级谱系");
  assert.equal(supTrack.role, "frame");
  assert.ok(supTrack.members.includes("E_SUP_OLD"), "旧名提举在京市易务司应与都提举市易司合并为同一谱系");
  assert.ok(supTrack.segments.some((s) => s.label === "提举在京市易务司"), "上级谱系应保留改名前段落");
  assert.ok(supTrack.segments.some((s) => s.label === "都提举市易司"), "上级谱系应保留改名后段落");

  // 榷货务 -> 在京市易西务下界 -> 榷货务 保持单一连续谱系且中间段嵌套于在京市易务内
  const qhTrack = allLineages.find((lin) => lin.members.includes("E_XIAJIE"));
  assert.ok(qhTrack, "应存在榷货务/下界连续谱系");
  assert.ok(qhTrack.members.includes("E_QUEHUO"), "榷货务与下界应合并为同一谱系");
  const nestedSeg = qhTrack.segments.find((s) => s.container === tm.rootLineageId);
  assert.ok(nestedSeg, "下界时间段应标记为嵌套于根机构容器内");

  // 未系年机构归入 undatedSubs
  assert.equal(tm.undatedSubs.length, 1);
  assert.equal(tm.undatedSubs[0].title, "三司");
});

test("prepareTrackView + auditTrackGeometry 在职事与官职双通道均零结构违规并输出有效 SVG", () => {
  const raw = makeSyntheticPayload();
  for (const channel of ["duty", "staff"]) {
    const view = prepareTrackView(raw, {
      width: 1120,
      plotLeft: 40,
      plotRightOverride: 1080,
      channel,
      range: [1072, 1090],
    });
    assert.equal(view.issues.length, 0, `${channel} 通道不应出现结构几何违规: ${JSON.stringify(view.issues)}`);
    const reAudit = auditTrackGeometry(view.tm, view.geo, { plotLeft: 40, plotRight: 1080 });
    assert.equal(reAudit.length, 0);

    const svg = sceneToSvgString(view.scene, {
      width: 1120,
      height: view.height,
      plotRight: 1080,
    });
    execFileSync("python3", ["-c", "import sys, xml.etree.ElementTree as ET; ET.parse(sys.stdin.buffer)"], { input: svg });
    assert.ok(!svg.includes("NaN"), `${channel} 通道 SVG 不应包含 NaN`);
    assert.ok(svg.includes("提举在京市易务司"), "SVG 应包含改名前名称");
    assert.ok(svg.includes("都提举市易司"), "SVG 应包含改名后名称");
    assert.ok(svg.includes("在京市易西务下界"), "SVG 应包含内嵌下属机构名称");
    if (channel === "staff") {
      assert.ok(svg.includes("提举官"), "官职通道应渲染官职胶囊");
    }
  }
});

test("time_axis 非线性时间映射保持单调可逆", () => {
  const d0 = 1000 / 18;
  const { warp, fits } = distributeNeeds(
    [
      { a: 1072.3, b: 1073.8, density: 180 / 1.5 },
      { a: 1073.8, b: 1084.4, density: 260 / 10.6 },
    ],
    [1072, 1090],
    1000,
    d0,
  );
  assert.ok(warp, "应生成非线性 warp");
  assert.equal(fits, true);
  const samples = [1072, 1072.5, 1073.8, 1078, 1084.4, 1090];
  let prev = -Infinity;
  for (const t of samples) {
    const f = warpAt(warp, t);
    assert.ok(f >= prev - 1e-6, `warpAt(${t}) 应单调不减`);
    const back = warpInvert(warp, f);
    assert.ok(Math.abs(back - t) < 0.05, `warpInvert(warpAt(${t})) 应可逆，实际=${back}`);
    prev = f;
  }
});

test("#20 跨带职事移交：严格锁定在 Δ_k = [wa, wb] 内水平相切交接、带内脉线无缝贯通且保序零交叉", () => {
  const raw = {
    meta: { case: { rootIds: ["E_ROOT_1"], label: "甲院" }, range: [997, 1130] },
    orgs: [
      {
        id: "E_ROOT_1",
        title: "甲院",
        scopeRole: "root",
        intervals: [{ start: 997, end: 1103.5, parents: ["E_SUP1"], startAttested: true }],
        events: [{ event: "职掌见存：存留职事一" }, { event: "职掌见存：存留职事二" }],
      },
      {
        id: "E_ROOT_2",
        title: "乙局",
        scopeRole: "related",
        intervals: [{ start: 1103.5, end: 1130, parents: ["E_SUP2"], startAttested: false }],
        events: [],
      },
      {
        id: "E_TGT1",
        title: "受职局甲",
        scopeRole: "related",
        intervals: [{ start: 997, end: 1126, parents: [], startAttested: false }],
        duties: [{ id: "D3", text: "供奉御药及和剂诊候治病", start: 997, end: 1126 }],
      },
      {
        id: "E_TGT2",
        title: "受职局乙",
        scopeRole: "related",
        intervals: [{ start: 997, end: 1126, parents: [], startAttested: false }],
      },
    ],
    externalParents: [
      { id: "E_SUP1", title: "上省甲", intervals: [{ start: 997, end: 1130, startAttested: false }] },
      { id: "E_SUP2", title: "上省乙", intervals: [{ start: 997, end: 1130, startAttested: false }] },
    ],
    links: [
      { id: "L_RN", source: "E_ROOT_1", target: "E_ROOT_2", kind: "rename", moment: 1103.5 },
      { id: "L1", source: "E_ROOT_1", target: "E_TGT1", kind: "duty_transfer", dutyName: "供御汤药", moment: 1103.5 },
      { id: "L2", source: "E_ROOT_1", target: "E_TGT2", kind: "duty_transfer", dutyName: "供御衣", moment: 1103.5 },
    ],
  };
  const view = prepareTrackView(raw, { width: 1120, plotLeft: 40, plotRightOverride: 1080, channel: "duty", range: [997, 1130] });
  assert.equal(view.issues.length, 0);
  const dutyRibbons = view.geo.ribbons.filter((r) => r.kind === "duty");
  assert.equal(dutyRibbons.length, 2, "应生成两条职事移交跨带脉线");
  const rootGeom = view.geo.runGeoms.find((rg) => rg.band.lineage.id === view.tm.rootLineageId);
  const shiftJoint = rootGeom.joints.find((j) => Math.abs(j.b.t0 - 1103.5) < 1e-3);
  assert.ok(shiftJoint, "根谱系在 1103.5 应存在交界缝");

  // 1. 严格锁定在共享膨胀交界缝 Δ_k = [wa, wb] 内，绝不侵入右侧稳态片 S_k
  for (const rb of dutyRibbons) {
    assert.equal(rb.isVeinFlow, true);
    assert.ok(Math.abs(rb.xs - shiftJoint.wa) < 1e-3, `起点 xs=${rb.xs} 应精确对齐交界缝左界 wa=${shiftJoint.wa}`);
    assert.ok(Math.abs(rb.xe - shiftJoint.wb) < 1e-3, `终点 xe=${rb.xe} 应精确对齐交界缝右界 wb=${shiftJoint.wb}`);
  }

  // 2. Bernstein 保序不交叉：源端上下次序与目标端上下次序严格一致
  const [rA, rB] = dutyRibbons;
  assert.ok((rA.sy - rB.sy) * (rA.ty - rB.ty) > 0, "同源多条跨带职事脉线应严格保序平行、零交叉");

  // 3. 存留职事在更名后阶段（乙局）不断线，划出/承接职事在源带与目标带均生成对应水平脉线并精确衔接
  const retainedVein = view.geo.veins.find((v) => v.label === "存留职事一");
  assert.ok(retainedVein && retainedVein.labels.length >= 2, "存留职事应跨更名段连续贯通并在两阶段成列标注");
  const tgt1NewVein = view.geo.veins.find((v) => v.label === "供御汤药" && v.lineageId !== view.tm.rootLineageId);
  const tgt2NewVein = view.geo.veins.find((v) => v.label === "供御衣" && v.lineageId !== view.tm.rootLineageId);
  assert.ok(tgt1NewVein && tgt1NewVein.d.startsWith(`M${shiftJoint.wb}`), "受职局甲应在 wb 处无缝接续「供御汤药」水平脉线");
  assert.ok(tgt2NewVein && tgt2NewVein.d.startsWith(`M${shiftJoint.wb}`), "受职局乙应在 wb 处无缝接续「供御衣」水平脉线");
});

test("子图编译器严格满足导出子图隶属保真 E_H|_{V_I}、多父主框投影剪空框与结构化未定年上级补齐", () => {
  const raw = {
    meta: { case: { rootIds: ["E_ROOT"], label: "内药局" }, range: [997, 1130] },
    orgs: [
      {
        id: "E_ROOT",
        title: "内药局",
        scopeRole: "root",
        intervals: [
          {
            start: 1103.5,
            end: 1126,
            parents: ["E_DIANZHONG", "E_SHORT_CO_SUP"],
            startAttested: true,
            affiliationRecords: [
              {
                parent: "E_UNDATED_SUP",
                parentTitle: "未载年上级司",
                sourceMoment: null,
                targetMoment: null,
                sourceTime: { time_type: "undated" },
                targetTime: { time_type: "undated" },
              },
              {
                parent: "E_DIANZHONG",
                parentTitle: "殿中省",
                sourceMoment: null,
                targetMoment: null,
                sourceTime: { time_type: "undated" },
                targetTime: { time_type: "undated" },
              },
            ],
          },
        ],
      },
      {
        id: "E_SHANGYAO",
        title: "尚药局",
        scopeRole: "related",
        intervals: [
          { start: 997, end: 1103.2, parents: ["E_UNREFERENCED_EXT"], startAttested: false },
          { start: 1103.2, end: 1126, parents: ["E_DIANZHONG"], startAttested: false },
        ],
      },
    ],
    externalParents: [
      { id: "E_DIANZHONG", title: "殿中省", intervals: [{ start: 997, end: 1126, startAttested: false }] },
      { id: "E_SHORT_CO_SUP", title: "短期兼领所", intervals: [{ start: 1110, end: 1112, startAttested: false }] },
      { id: "E_UNREFERENCED_EXT", title: "无关外部上级", intervals: [{ start: 997, end: 1103.2, startAttested: false }] },
    ],
    links: [
      { id: "L_DUTY", source: "E_ROOT", target: "E_SHANGYAO", kind: "duty_transfer", dutyName: "供御汤药", moment: 1103.5 },
    ],
  };

  const view = prepareTrackView(raw, { width: 1120, plotLeft: 40, plotRightOverride: 1080, channel: "duty", range: [997, 1130] });
  assert.equal(view.issues.length, 0);

  // 1. E_D 1 跳对端不上溯拉入新外部框 E_UNREFERENCED_EXT，但对已在图中的 E_DIANZHONG 保留导出隶属容器
  assert.equal(view.tm.lineages.has("E_UNREFERENCED_EXT"), false, "E_D 对端不应额外拉入新外部上级框");
  const syLin = view.tm.lineages.get("E_SHANGYAO");
  assert.ok(syLin, "E_D 对端尚药局应在子图中");
  const nestedInDz = syLin.segments.find((s) => s.start >= 1103.1 && s.end <= 1126.1);
  assert.equal(nestedInDz?.container, "E_DIANZHONG", "尚药局在 1103.2..1126 应保留在已在图的殿中省容器内");

  // 2. 多父投影后未被任何子段挂载的短期次级上级框应被剪除，不产生悬空空绿条
  assert.equal(view.tm.lineages.has("E_SHORT_CO_SUP"), false, "无子带挂载的次级外部空框应被剪除");

  // 3. 结构化未定年 affiliationRecords 自动进入 undatedSuperiors，且已在图中的殿中省自动按 ID/标题去重
  assert.deepEqual(view.tm.undatedSuperiors.map((s) => s.title), ["未载年上级司"]);
});

test("严格差集与权责边界收紧：多级焦点下属保持紧凑 peer 色带与跨轨并入流带，不越级展开子机构职掌与远房外框", () => {
  const raw = {
    meta: { case: { rootIds: ["E_PROV"], label: "殿中省" }, range: [1080, 1126] },
    orgs: [
      {
        id: "E_PROV",
        title: "殿中省",
        scopeRole: "root",
        intervals: [{ start: 1080, end: 1126, parents: [], startAttested: false }],
        duties: [{ id: "DP1", text: "总领六尚供奉", start: 1080, end: 1126 }],
      },
      {
        id: "E_SHANGSHI",
        title: "尚食局",
        scopeRole: "descendant",
        intervals: [{ start: 1102, end: 1126, parents: ["E_PROV"], startAttested: true }],
        duties: [{ id: "DS1", text: "掌供御膳羞", start: 1102, end: 1126 }],
      },
      {
        id: "E_TAIGUAN",
        title: "太官局",
        scopeRole: "descendant",
        intervals: [{ start: 1102, end: 1126, parents: ["E_SHANGSHI"], startAttested: true }],
        duties: [{ id: "DT1", text: "掌膳食供造", start: 1102, end: 1126 }],
      },
      {
        id: "E_SUB_STORE",
        title: "物料库",
        scopeRole: "descendant",
        intervals: [{ start: 1105, end: 1126, parents: ["E_TAIGUAN"], startAttested: true }],
      },
      {
        id: "E_YUCHU",
        title: "御厨",
        scopeRole: "related",
        intervals: [{ start: 1082, end: 1103.2, parents: ["E_GUANGLU"], startAttested: false }],
      },
    ],
    externalParents: [
      { id: "E_GUANGLU", title: "光禄寺", intervals: [{ start: 1080, end: 1126, startAttested: false }] },
    ],
    links: [
      { id: "L_MERGE", source: "E_YUCHU", target: "E_TAIGUAN", kind: "incorporate", moment: 1103.2 },
    ],
  };

  const view = prepareTrackView(raw, { width: 1120, plotLeft: 40, plotRightOverride: 1080, channel: "duty", range: [1080, 1126] });
  assert.equal(view.issues.length, 0);
  assert.equal(view.tm.lineages.get("E_SHANGSHI")?.role, "peer", "下辖子司的直属下属尚食局必须保持 peer 而非被篡改为 frame");
  assert.equal(view.tm.lineages.get("E_TAIGUAN")?.role, "peer", "下辖三级子司的二级下属太官局必须保持 peer 而非被篡改为 frame");
  assert.equal(view.tm.lineages.has("E_GUANGLU"), false, "子属外并来源的远房外部上级光禄寺不再向上递归套框");
  assert.ok(view.geo.veins.some((v) => v.label === "总领六尚供奉"), "焦点母机构殿中省自身应保留其职掌脉线");
  assert.equal(view.geo.veins.some((v) => v.label === "掌供御膳羞"), false, "子机构尚食局内部职掌不在母机构图中展开");
  assert.equal(view.geo.veins.some((v) => v.label === "掌膳食供造"), false, "二级子机构太官局内部职掌不在母机构图中展开");
  assert.ok(view.geo.ribbons.some((r) => r.tr.sourceEntity === "E_YUCHU" && r.tr.targetEntity === "E_TAIGUAN"), "御厨→太官局并入流带仍完整保留");
});

test("distributeNeeds 注水求解不二次暴涨亚年短缝，且 #19 机构职事增减在职事版渲染圆点起线而不误画紫色官职点", () => {
  // 1. 283 年全跨度中夹一个 1 个月短片 [1126, 1126.083]，请求 42px：注水后短片像素应精确保持 ~42px 而非被等比暴涨至 200px
  const d0 = 1000 / (1280 - 997);
  const { warp, fits } = distributeNeeds(
    [{ a: 1126, b: 1126.083, density: 42 / 0.083 }],
    [997, 1280],
    1000,
    d0,
  );
  assert.equal(fits, true);
  const shortPx = (warpAt(warp, 1126.083) - warpAt(warp, 1126)) * 1000;
  assert.ok(shortPx >= 41 && shortPx <= 44, `1 个月短片应保持紧凑 ~42px，实际=${shortPx}`);

  // 2. 新版 #19 机构职事增减（Assign）在职事通道中生成圆点起线脉线，且不误触发旧 31 类官职绛紫圆点
  const raw = {
    meta: { case: { rootIds: ["E_A"], label: "御药院" }, range: [997, 1280] },
    orgs: [
      { id: "E_A", title: "御药院", scopeRole: "root", intervals: [{ start: 997, end: 1103.5, parents: [], startAttested: true }, { start: 1126.083, end: 1280, parents: [], startAttested: false }], events: [{ event: "职掌见存：验方配药" }] },
      { id: "E_B", title: "内药局", scopeRole: "related", intervals: [{ start: 1103.5, end: 1126.083, parents: [], startAttested: false }] },
    ],
    links: [
      { id: "L_RN1", source: "E_A", target: "E_B", kind: "rename", moment: 1103.5 },
      { id: "L_RN2", source: "E_B", target: "E_A", kind: "rename", moment: 1126.083 },
    ],
    atomicOperations: [
      {
        id: 3642,
        eventId: 2515,
        subtypeCode: 19,
        subtypeLabel: "机构职事增减",
        axis: "C",
        op: "Assign",
        edgeKind: "E_D",
        entityId: "E_A",
        sourceIds: ["E_A"],
        targetIds: [2019],
        payload: { op: "Assign", edge_kind: "E_D", holder: "御药院", duty: "供御汤药", subtype_code: 19, subtype_label: "机构职事增减" },
        moment: 1126.083,
      },
    ],
  };
  const view = prepareTrackView(raw, { width: 1120, plotLeft: 40, plotRightOverride: 1080, channel: "duty", range: [997, 1280] });
  const restoredVein = view.geo.veins.find((v) => v.label === "供御汤药");
  assert.ok(restoredVein && restoredVein.startDot === true, "#19 Assign 应生成带圆点起线的恢复职事脉线");
  const svg = sceneToSvgString(view.scene, { width: 1120, height: view.height, plotRight: 1080 });
  assert.equal(svg.includes("#6d4c6b"), false, "职事版不应因 #19 编号错位画出绛紫色官职图元");
});

test("新设下属（#01+#10）与 #04 分出独立机构严格遵循五层端口流守恒规范，且不干扰 #05 整体拆分", () => {
  const raw = {
    meta: { case: { rootIds: ["E_MOTHER"], label: "母机构" }, range: [960, 1080] },
    orgs: [
      {
        id: "E_MOTHER",
        title: "母机构",
        scopeRole: "root",
        intervals: [{ start: 960, end: 1080, parents: [], startAttested: false }],
        duties: [{ id: "DM1", text: "受纳支给财赋", start: 960, end: 1080 }],
      },
      {
        id: "E_SUB1",
        title: "下属分库甲",
        scopeRole: "subordinate",
        intervals: [{ start: 977, end: 992, parents: ["E_MOTHER"], startAttested: true }],
      },
      {
        id: "E_SUB2",
        title: "下属分库乙",
        scopeRole: "subordinate",
        intervals: [{ start: 977, end: 992, parents: ["E_MOTHER"], startAttested: true }],
      },
      {
        id: "E_IND1",
        title: "析出独立机构甲",
        scopeRole: "related",
        intervals: [{ start: 992, end: 1040, parents: [], startAttested: true }],
      },
      {
        id: "E_IND2",
        title: "析出独立机构乙",
        scopeRole: "related",
        intervals: [{ start: 1015, end: 1080, parents: [], startAttested: true }],
      },
    ],
    links: [
      { id: "L_SPLIT1", source: "E_MOTHER", target: "E_IND1", kind: "split", subtypeCode: 4, moment: 992 },
      { id: "L_SPLIT2", source: "E_MOTHER", target: "E_IND2", kind: "split", subtypeCode: 4, moment: 1015 },
    ],
  };

  const view = prepareTrackView(raw, {
    width: 1180,
    plotLeft: 36,
    plotRightOverride: 1140,
    channel: "duty",
    range: [960, 1080],
  });
  assert.equal(view.issues.length, 0, `应零几何与端口违规: ${JSON.stringify(view.issues)}`);

  const motherGeom = view.geo.runGeoms.find((rg) => rg.band.lineage.members.includes("E_MOTHER"));
  const sub1Geom = view.geo.runGeoms.find((rg) => rg.band.lineage.members.includes("E_SUB1"));
  const sub2Geom = view.geo.runGeoms.find((rg) => rg.band.lineage.members.includes("E_SUB2"));
  const ind1Geom = view.geo.runGeoms.find((rg) => rg.band.lineage.members.includes("E_IND1"));
  const ind2Geom = view.geo.runGeoms.find((rg) => rg.band.lineage.members.includes("E_IND2"));
  assert.ok(motherGeom && sub1Geom && sub2Geom && ind1Geom && ind2Geom);

  // 1. 方案 A（顶侧等宽析出）：992 分出甲时母体含内嵌子框，甲自动走顶侧等宽剥离（topExtra = ind1H）；子框底边零额外预备空气层
  const preSubPiece = motherGeom.pieces.find((p) => p.t1 <= 977.1);
  const bulgePiece = motherGeom.pieces.find((p) => p.t0 >= 976.9 && p.t1 <= 992.1);
  const postBulgePieces = motherGeom.pieces.filter((p) => p.t0 >= 991.9);
  assert.ok(preSubPiece && bulgePiece && postBulgePieces.length >= 1);
  const ownH = motherGeom.band.contentH;
  const ind1H = ind1Geom.pieces[0].h;
  assert.equal(preSubPiece.topExtra, ind1H, "960..977 顶侧携带甲的等高预备条");
  assert.equal(preSubPiece.h, ownH + ind1H, "960..977 母体高 = ownH + 顶侧预备条（不透支 1015 乙）");
  for (const p of postBulgePieces) {
    assert.equal(p.topExtra, 0, "992 分出甲后顶侧预备条归零");
    assert.equal(p.h, ownH, "992 之后子框结束，母体严格保持自身内容高 ownH（无未来分出空气层）");
  }

  // 2. 内嵌子框顶底对齐：母体正文底边（含 topExtra）紧贴首个子框，鼓包底边严格紧贴最底子框 + PAD_IN_INNER，零底侧空白底盘
  const sub1Piece = sub1Geom.pieces[0];
  const sub2Piece = sub2Geom.pieces[0];
  const motherOwnBottom = bulgePiece.y + (bulgePiece.topExtra || 0) + ownH;
  assert.equal(sub1Piece.y, motherOwnBottom + GEO.INNER_TOP, "首个内嵌下属应紧贴母体自身内容底边正下方 INNER_TOP");
  assert.equal(
    bulgePiece.y + bulgePiece.h,
    sub2Piece.y + sub2Piece.h + GEO.PAD_IN_INNER,
    "鼓包总底边严格等于最底子框底 + PAD_IN_INNER（零底侧预备空气层）",
  );

  // 3. #04 端口流：统一为 port_flow(split_out)，甲从顶侧等宽剥离（sH === tH），乙从底侧平滑析出，目标左端均敞口无缝接入
  const splitRibbons = view.geo.ribbons.filter((rb) => rb.kind === "port_flow" && rb.flowSubtype === "split_out");
  assert.equal(splitRibbons.length, 2, "两条 #04 边应统一生成 port_flow(split_out)");
  assert.ok(Math.abs((splitRibbons[0].sBot - splitRibbons[0].sTop) - ind1H) < 0.01, "方案 A 顶侧剥离甲保持 1:1 等宽切出");
  assert.ok(ind1Geom.pieces[0].y < motherGeom.pieces[0].y, "方案 A 甲排在母体上方泳道");
  for (const [rb, dstGeom] of [[splitRibbons[0], ind1Geom], [splitRibbons[1], ind2Geom]]) {
    const dstP = dstGeom.pieces[0];
    assert.equal(rb.tTop, dstP.y, "右端口顶边与新机构顶边 1:1 齐平");
    assert.equal(rb.tBot, dstP.y + dstP.h, "右端口底边与新机构底边 1:1 齐平");
    assert.ok((rb.sBot - rb.sTop) > 0, "母体左分出端口严格非空且落在母体实际截面内");
    assert.equal(rb.xe, dstGeom.x0, "端口流右截面 wb 紧贴目标色带起点");
    assert.equal(dstGeom.run.startOpen, true, "#04 新分出机构左端敞口与母体流带同体相连，不画阻断墙 ‖");
  }

  // 4. #07 整体拆分同样走统一 port_flow(split_whole)，源与目标端口总高守恒且两侧均敞口
  const wholeView = prepareTrackView({
    meta: { case: { rootIds: ["E_OLD"], label: "原整拆机构" }, range: [1000, 1080] },
    orgs: [
      { id: "E_OLD", title: "原整拆机构", scopeRole: "root", intervals: [{ start: 1000, end: 1040, parents: [], startAttested: false }] },
      { id: "E_WHOLE_A", title: "整拆新司甲", scopeRole: "related", intervals: [{ start: 1040, end: 1080, parents: [], startAttested: true }] },
      { id: "E_WHOLE_B", title: "整拆新司乙", scopeRole: "related", intervals: [{ start: 1040, end: 1080, parents: [], startAttested: true }] },
    ],
    links: [
      { id: "L_WHOLE_A", source: "E_OLD", target: "E_WHOLE_A", kind: "split_whole", subtypeCode: 5, moment: 1040 },
      { id: "L_WHOLE_B", source: "E_OLD", target: "E_WHOLE_B", kind: "split_whole", subtypeCode: 5, moment: 1040 },
    ],
  }, { width: 900, plotLeft: 36, plotRightOverride: 860, channel: "duty", range: [1000, 1080] });
  assert.equal(wholeView.issues.length, 0);
  const wholeAGeom = wholeView.geo.runGeoms.find((rg) => rg.band.lineage.members.includes("E_WHOLE_A"));
  const wholeRibbons = wholeView.geo.ribbons.filter((rb) => rb.kind === "port_flow" && rb.flowSubtype === "split_whole");
  assert.equal(wholeRibbons.length, 2);
  assert.equal(wholeAGeom.run.startOpen, true);
  assert.equal(wholeAGeom.run.startSplitInd, false);
});

test("后续见存不续接旧隶属；有完整区间的内嵌子合并与母体分出仍保持端口顺序", () => {
  const raw = {
    meta: { case: { rootIds: ["E_ZUO"], label: "左藏库" }, range: [960, 1060] },
    orgs: [
      {
        id: "E_ZUO",
        title: "左藏库",
        scopeRole: "root",
        intervals: [{ start: 960, end: 1060, parents: [], startAttested: false }],
      },
      {
        id: "E_QIAN",
        title: "左藏钱库",
        scopeRole: "subordinate",
        intervals: [{ start: 977, end: 992.85, parents: ["E_ZUO"], startAttested: true, exit: { semanticKind: "scope_exit" } }],
        events: [{ id: "EV_1009", moment: 1009, effect: "preserve", type: "incorporate", event: "钱库金银库并为一库" }],
      },
      {
        id: "E_PIBO",
        title: "左藏生色匹帛库",
        scopeRole: "subordinate",
        intervals: [{ start: 977, end: 992.85, parents: ["E_ZUO"], startAttested: true, exit: { semanticKind: "scope_exit" } }],
        events: [{ id: "EV_1016", moment: 1016, effect: "deactivate", type: "merge", event: "生色杂色二库合并" }],
      },
      {
        id: "E_NAN",
        title: "左藏南库",
        scopeRole: "related",
        intervals: [{ start: 1016, end: 1060, parents: [], startAttested: true }],
      },
      {
        id: "E_BEI",
        title: "左藏北库",
        scopeRole: "related",
        intervals: [{ start: 1016, end: 1060, parents: [], startAttested: true }],
      },
    ],
    links: [
      { id: "L_M", source: "E_PIBO", target: "E_NAN", kind: "merge_synth", subtypeCode: 8, moment: 1016 },
      { id: "L_S1", source: "E_ZUO", target: "E_NAN", kind: "split", subtypeCode: 4, moment: 1016 },
      { id: "L_S2", source: "E_ZUO", target: "E_BEI", kind: "split", subtypeCode: 4, moment: 1016 },
    ],
  };

  const limited = buildTrackModel(raw);
  for (const id of ["E_QIAN", "E_PIBO"]) {
    assert.equal(limited.lineages.get(id).segments.at(-1).end, 992.85);
  }
  const focused = buildTrackModel({...raw, meta:{...raw.meta,case:{rootIds:["E_QIAN"]}}});
  assert.equal(focused.lineages.get("E_QIAN").segments.at(-1).end, 992.85);
  // 独立对照：只有截面本身给出连续区间，旧上级才能持续至后续事件。
  for (const [org, end] of [[raw.orgs[1], 1009], [raw.orgs[2], 1016]]) {
    org.intervals[0].end = end;
    org.intervals[0].exit = end === 1016 ? {semanticKind:"merge"} : null;
  }
  const view = prepareTrackView(raw, { width: 1100, plotLeft: 36, plotRightOverride: 1060 });
  assert.equal(view.issues.length, 0, `复合内嵌合并+双分出应零端口与顺序违规: ${JSON.stringify(view.issues)}`);
  const qianLin = [...view.tm.lineages.values()].find((l) => l.members.includes("E_QIAN"));
  const piboLin = [...view.tm.lineages.values()].find((l) => l.members.includes("E_PIBO"));
  assert.equal(qianLin.segments[0].end, 1009);
  assert.equal(piboLin.segments[0].end, 1016);
  const nanLin = [...view.tm.lineages.values()].find((l) => l.members.includes("E_NAN"));
  const beiLin = [...view.tm.lineages.values()].find((l) => l.members.includes("E_BEI"));
  assert.ok(view.geo.posAt(nanLin, 1020).y < view.geo.posAt(beiLin, 1020).y, "接收内嵌子库合并的南库应自动排在北库上方以避免打叉");
  const reversed = prepareTrackView({...raw, orgs:[...raw.orgs].reverse(), links:[...raw.links].reverse()},
    {width:1100, plotLeft:36, plotRightOverride:1060});
  assert.equal(reversed.geo.ribbons.length, 3);
  assert.deepEqual(reversed.scene, view.scene);
});

test("方案二 · 连续合并保持阶梯单调加厚、按分支权重 2:1 切分端口并均衡短名合并枢纽横宽", () => {
  const raw = {
    meta: { range: [960, 1020], case: { title: "连续合并测试", rootIds: ["E_A"] } },
    orgs: [
      { id: "E_P", title: "总署", scopeRole: "superior", intervals: [{ start: 960, end: 1020, parents: [] }] },
      {
        id: "E_A", title: "甲部勾院", scopeRole: "root",
        duties: [{ id: 1, text: "考校勾销本部钱谷帐籍" }, { id: 2, text: "覆校统领本司诸案帐目" }],
        intervals: [
          { start: 960, end: 972, parents: ["E_P"], exit: { semanticKind: "merge_synth" } },
          { start: 986, end: 1020, parents: ["E_P"] },
        ],
      },
      {
        id: "E_B", title: "乙部勾院", scopeRole: "related",
        duties: [{ id: 3, text: "考校勾销本部钱谷帐籍" }, { id: 4, text: "覆校统领本司诸案帐目" }],
        intervals: [
          { start: 960, end: 972, parents: ["E_P"], exit: { semanticKind: "merge_synth" } },
          { start: 986, end: 1020, parents: ["E_P"] },
        ],
      },
      {
        id: "E_C", title: "丙部勾院", scopeRole: "related",
        duties: [{ id: 5, text: "考校勾销本部钱谷帐籍" }, { id: 6, text: "覆校统领本司诸案帐目" }],
        intervals: [
          { start: 960, end: 980, parents: ["E_P"], exit: { semanticKind: "merge_synth" } },
          { start: 986, end: 1020, parents: ["E_P"] },
        ],
      },
      {
        id: "E_AB", title: "甲乙两部合置勾院", scopeRole: "related",
        intervals: [{ start: 972, end: 980, parents: ["E_P"], exit: { semanticKind: "merge_synth" } }],
      },
      {
        id: "E_ABC", title: "都勾院", scopeRole: "related",
        duties: [{ id: 7, text: "统纠三部钱粮出入及失陷数" }],
        intervals: [{ start: 980, end: 986, parents: ["E_P"], exit: { semanticKind: "split_whole" } }],
      },
    ],
    links: [
      { id: "M1", eventId: 101, source: "E_A", target: "E_AB", kind: "merge_synth", subtypeCode: 8, moment: 972 },
      { id: "M2", eventId: 101, source: "E_B", target: "E_AB", kind: "merge_synth", subtypeCode: 8, moment: 972 },
      { id: "M3", eventId: 102, source: "E_AB", target: "E_ABC", kind: "merge_synth", subtypeCode: 8, moment: 980 },
      { id: "M4", eventId: 102, source: "E_C", target: "E_ABC", kind: "merge_synth", subtypeCode: 8, moment: 980 },
      { id: "S1", eventId: 103, source: "E_ABC", target: "E_A", kind: "split_whole", subtypeCode: 5, moment: 986 },
      { id: "S2", eventId: 103, source: "E_ABC", target: "E_B", kind: "split_whole", subtypeCode: 5, moment: 986 },
      { id: "S3", eventId: 103, source: "E_ABC", target: "E_C", kind: "split_whole", subtypeCode: 5, moment: 986 },
    ],
  };

  const view = prepareTrackView(raw, { width: 960, plotLeft: 36, right: 24, channel: "duty" });
  assert.equal(view.issues.length, 0, `连续合并方案二应零几何违规: ${JSON.stringify(view.issues)}`);
  const pieceOf = (id, t) => {
    const lin = [...view.tm.lineages.values()].find((l) => l.members.includes(id));
    const rg = view.geo.runGeoms.find((g) => g.band.lineage === lin && g.pieces.some((p) => !p.stub && p.t0 <= t && p.t1 >= t));
    return rg?.pieces.find((p) => !p.stub && p.t0 <= t && p.t1 >= t);
  };
  const pA = pieceOf("E_A", 965);
  const pAB = pieceOf("E_AB", 976);
  const pABC = pieceOf("E_ABC", 983);
  assert.ok(pAB.h > pA.h, `2合1 厚度(${pAB.h})应严格高于单支前身(${pA.h})`);
  assert.ok(pABC.h > pAB.h, `3合1 厚度(${pABC.h})应严格高于 2合1(${pAB.h})`);
  assert.ok((pABC.contentPadTop || 0) > 0, "阶梯加厚且含职事的合并段应垂直居中内缩内容");
  assert.ok((pABC.x1 - pABC.x0) >= 54, `短名 3合1 枢纽横宽(${(pABC.x1 - pABC.x0).toFixed(1)})不应被压缩成过窄条`);

  const fAB = view.geo.ribbons.find((r) => r.kind === "port_flow" && r.tr?.source === "E_AB" && r.tr?.target === "E_ABC");
  const fC = view.geo.ribbons.find((r) => r.kind === "port_flow" && r.tr?.source === "E_C" && r.tr?.target === "E_ABC");
  assert.ok(fAB && fC, "应存在 980 年 2支+1支 汇入端口流");
  const ratio = (fAB.tBot - fAB.tTop) / (fC.tBot - fC.tTop);
  assert.ok(Math.abs(ratio - 2) < 0.05, `2支与1支汇入端口高度比应接近 2:1，实测 ${ratio.toFixed(3)}`);
});

test("方案二 · 高扇入六合一合并受封顶阶梯约束不撑爆画布且零重叠", () => {
  const branches = Array.from({ length: 6 }, (_, i) => ({
    id: `B${i + 1}`,
    title: `分司${i + 1}`,
    scopeRole: i === 0 ? "root" : "related",
    duties: [{ id: i + 1, text: "分理本司钱谷" }],
    intervals: [{ start: 960, end: 985, parents: ["P0"], exit: { semanticKind: "merge_synth" } }],
  }));
  const raw = {
    meta: { range: [960, 1010], case: { title: "六合一封顶测试", rootIds: ["B1"] } },
    orgs: [
      { id: "P0", title: "母署", scopeRole: "superior", intervals: [{ start: 960, end: 1010, parents: [] }] },
      ...branches,
      {
        id: "M6", title: "总并司", scopeRole: "related",
        duties: [{ id: 99, text: "总领六司钱谷" }],
        intervals: [{ start: 985, end: 1010, parents: ["P0"] }],
      },
    ],
    links: branches.map((b, i) => ({
      id: `LM${i}`, eventId: 201, source: b.id, target: "M6", kind: "merge_synth", subtypeCode: 8, moment: 985,
    })),
  };
  const view = prepareTrackView(raw, { width: 1000, plotLeft: 36, right: 24, channel: "duty" });
  assert.equal(view.issues.length, 0, `六合一合并应零几何违规: ${JSON.stringify(view.issues)}`);
  const linB1 = [...view.tm.lineages.values()].find((l) => l.members.includes("B1"));
  const linM6 = [...view.tm.lineages.values()].find((l) => l.members.includes("M6"));
  const h1 = view.geo.posAt(linB1, 970).h;
  const h6 = view.geo.posAt(linM6, 995).h;
  assert.ok(h6 > h1, `六合一厚度(${h6})应大于单支(${h1})`);
  assert.ok(h6 <= h1 + 4 * 16 + 1, `六合一厚度(${h6})应受 +4*step 封顶，不按 6 倍线性膨胀`);
});

test("方案三 · 职事脉线字坐线上不断底（无遮线色块）且同构复置窄段自动去重标注", () => {
  const raw = {
    meta: { range: [960, 1010], case: { title: "职事去重与不断线测试", rootIds: ["E_A"] } },
    orgs: [
      { id: "E_P", title: "总署", scopeRole: "superior", intervals: [{ start: 960, end: 1010, parents: [] }] },
      {
        id: "E_A", title: "甲部勾院", scopeRole: "root",
        duties: [{ id: 1, text: "考校勾销本部钱谷帐籍" }],
        intervals: [
          { start: 960, end: 970, parents: ["E_P"], exit: { semanticKind: "merge_synth" } },
          { start: 976, end: 982, parents: ["E_P"], exit: { semanticKind: "merge_synth" } },
          { start: 988, end: 994, parents: ["E_P"], exit: { semanticKind: "merge_synth" } },
        ],
      },
      {
        id: "E_B", title: "乙部勾院", scopeRole: "related",
        duties: [{ id: 2, text: "考校勾销本部钱谷帐籍" }],
        intervals: [
          { start: 960, end: 970, parents: ["E_P"], exit: { semanticKind: "merge_synth" } },
          { start: 976, end: 982, parents: ["E_P"], exit: { semanticKind: "merge_synth" } },
          { start: 988, end: 994, parents: ["E_P"], exit: { semanticKind: "merge_synth" } },
        ],
      },
      {
        id: "E_M", title: "合置勾院", scopeRole: "related",
        duties: [{ id: 3, text: "统纠两部钱粮出入及失陷数" }],
        intervals: [
          { start: 970, end: 976, parents: ["E_P"], exit: { semanticKind: "split_whole" } },
          { start: 982, end: 988, parents: ["E_P"], exit: { semanticKind: "split_whole" } },
          { start: 994, end: 1010, parents: ["E_P"] },
        ],
      },
    ],
    links: [
      { id: "L1", eventId: 1, source: "E_A", target: "E_M", kind: "merge_synth", subtypeCode: 8, moment: 970 },
      { id: "L2", eventId: 1, source: "E_B", target: "E_M", kind: "merge_synth", subtypeCode: 8, moment: 970 },
      { id: "L3", eventId: 2, source: "E_M", target: "E_A", kind: "split_whole", subtypeCode: 5, moment: 976 },
      { id: "L4", eventId: 2, source: "E_M", target: "E_B", kind: "split_whole", subtypeCode: 5, moment: 976 },
      { id: "L5", eventId: 3, source: "E_A", target: "E_M", kind: "merge_synth", subtypeCode: 8, moment: 982 },
      { id: "L6", eventId: 3, source: "E_B", target: "E_M", kind: "merge_synth", subtypeCode: 8, moment: 982 },
      { id: "L7", eventId: 4, source: "E_M", target: "E_A", kind: "split_whole", subtypeCode: 5, moment: 988 },
      { id: "L8", eventId: 4, source: "E_M", target: "E_B", kind: "split_whole", subtypeCode: 5, moment: 988 },
      { id: "L9", eventId: 5, source: "E_A", target: "E_M", kind: "merge_synth", subtypeCode: 8, moment: 994 },
      { id: "L10", eventId: 5, source: "E_B", target: "E_M", kind: "merge_synth", subtypeCode: 8, moment: 994 },
    ],
  };
  const view = prepareTrackView(raw, { width: 720, plotLeft: 36, right: 24, channel: "duty" });
  assert.equal(view.issues.length, 0, `方案三应零几何违规: ${JSON.stringify(view.issues)}`);
  const veinNodes = view.scene.layers.labels.filter((n) => n.attrs?.class?.split(" ").includes("tv-vein"));
  assert.ok(veinNodes.length >= 6);
  // 绝不使用白底矩形遮罩切断脉线，且所有文字均坐落在线上方（text.y < vein.y0）
  for (let i = 0; i < veinNodes.length; i += 1) {
    const vn = veinNodes[i];
    const vGeo = view.geo.veins[i];
    assert.ok(!vn.children.some((c) => c.tag === "rect"), "职事脉线不应再使用矩形遮罩盖断蓝线");
    const txt = vn.children.find((c) => c.tag === "text");
    if (txt) assert.ok(Number(txt.attrs.y) < vGeo.y0 - 2, "职事文字应位于脉线正上方而非压在线上");
  }
  const aVeins = view.geo.veins.filter((v) => v.entityId === "E_A").sort((a, b) => a.x0 - b.x0);
  assert.equal(aVeins.length, 3);
  assert.equal(aVeins[0].labelSuppressed, false, "首次出现段必须标字");
  assert.equal(aVeins[1].labelSuppressed, true, "同构复置窄段应去重保留实线");
  assert.equal(aVeins[2].labelSuppressed, true, "同构复置窄段应去重保留实线");
  const contIdx = view.geo.veins.indexOf(aVeins[1]);
  const contPath = veinNodes[contIdx].children.find((c) => c.tag === "path");
  assert.ok(!contPath?.attrs?.["stroke-dasharray"], "机构带内职事脉线应保持实线");
  const bridgeNodes = view.scene.layers.labels.filter((n) => n.attrs?.class?.includes("tv-vein-bridge"));
  assert.ok(bridgeNodes.length >= 2, "同机构复置的两段实线之间应生成虚线连接桥");
  assert.ok(bridgeNodes.every((bn) => bn.children.every((c) => Boolean(c.attrs?.["stroke-dasharray"]))), "段间续连桥应以虚线绘制");
  assert.ok(view.scene.used.has("duty_cont"), "出现段间虚线续连时应在图例中自动登记「原职续连」");
});

test("职事脉线/续连桥与编制胶囊均生成独立悬停命中层、跨段联动键与结构化浮窗信息", () => {
  const dutyRaw = {
    meta: { range: [960, 1010], case: { rootIds: ["E_A"], rootTitle: "盐铁勾院" } },
    orgs: [
      { id: "E_P", title: "三司", scopeRole: "external_parent", intervals: [{ start: 960, end: 1010, parents: [] }] },
      {
        id: "E_A", title: "盐铁勾院", scopeRole: "root",
        duties: [{ id: 1, text: "考校勾销盐铁部帐籍" }],
        intervals: [
          { start: 960, end: 970, parents: ["E_P"], exit: { semanticKind: "merge_synth" } },
          { start: 976, end: 982, parents: ["E_P"], exit: { semanticKind: "merge_synth" } },
          { start: 988, end: 994, parents: ["E_P"], exit: { semanticKind: "merge_synth" } },
        ],
      },
      {
        id: "E_B", title: "户部勾院", scopeRole: "related",
        duties: [{ id: 2, text: "考校勾销户部帐籍" }],
        intervals: [
          { start: 960, end: 970, parents: ["E_P"], exit: { semanticKind: "merge_synth" } },
          { start: 976, end: 982, parents: ["E_P"], exit: { semanticKind: "merge_synth" } },
          { start: 988, end: 994, parents: ["E_P"], exit: { semanticKind: "merge_synth" } },
        ],
      },
      {
        id: "E_M", title: "三司勾院", scopeRole: "related",
        duties: [{ id: 3, text: "统核诸司钱谷账籍" }],
        intervals: [
          { start: 970, end: 976, parents: ["E_P"], exit: { semanticKind: "split_whole" } },
          { start: 982, end: 988, parents: ["E_P"], exit: { semanticKind: "split_whole" } },
          { start: 994, end: 1010, parents: ["E_P"] },
        ],
      },
    ],
    links: [
      { id: "L1", eventId: 1, source: "E_A", target: "E_M", kind: "merge_synth", subtypeCode: 8, moment: 970 },
      { id: "L2", eventId: 1, source: "E_B", target: "E_M", kind: "merge_synth", subtypeCode: 8, moment: 970 },
      { id: "L3", eventId: 2, source: "E_M", target: "E_A", kind: "split_whole", subtypeCode: 5, moment: 976 },
      { id: "L4", eventId: 2, source: "E_M", target: "E_B", kind: "split_whole", subtypeCode: 5, moment: 976 },
      { id: "L5", eventId: 3, source: "E_A", target: "E_M", kind: "merge_synth", subtypeCode: 8, moment: 982 },
      { id: "L6", eventId: 3, source: "E_B", target: "E_M", kind: "merge_synth", subtypeCode: 8, moment: 982 },
      { id: "L7", eventId: 4, source: "E_M", target: "E_A", kind: "split_whole", subtypeCode: 5, moment: 988 },
      { id: "L8", eventId: 4, source: "E_M", target: "E_B", kind: "split_whole", subtypeCode: 5, moment: 988 },
      { id: "L9", eventId: 5, source: "E_A", target: "E_M", kind: "merge_synth", subtypeCode: 8, moment: 994 },
      { id: "L10", eventId: 5, source: "E_B", target: "E_M", kind: "merge_synth", subtypeCode: 8, moment: 994 },
    ],
    staff: [
      {
        id: "OFF_1_A", official: "OFF_1", org: "E_A", title: "三司勾覆官",
        intervals: [{ start: 960, end: 970, quota: 1 }, { start: 976, end: 982, quota: 1 }],
      },
      {
        id: "OFF_1_M", official: "OFF_1", org: "E_M", title: "三司勾覆官",
        intervals: [{ start: 970, end: 976, quota: 3 }, { start: 994, end: 1010, quota: 2 }],
      },
    ],
  };
  const dutyView = prepareTrackView(dutyRaw, { width: 760, plotLeft: 36, right: 24, channel: "duty" });
  const veinNodes = dutyView.scene.layers.labels.filter((n) => n.attrs?.class?.split(" ").includes("tv-vein"));
  assert.ok(veinNodes.length >= 6);
  for (const vn of veinNodes) {
    assert.ok(vn.attrs["data-duty-key"], "职事脉线应带 data-duty-key 供跨段联动高亮");
    assert.ok(vn.children.some((c) => c.attrs?.class === "tv-vein-hit" && Number(c.attrs?.["stroke-width"]) >= 10), "职事脉线应带透明宽命中路径");
    assert.ok(vn.meta?.title && vn.meta?.dutyHover?.keys?.length, "职事脉线应带完整标题与 dutyHover 联动元数据");
  }
  const bridgeNodes = dutyView.scene.layers.labels.filter((n) => n.attrs?.class?.includes("tv-vein-bridge"));
  assert.ok(bridgeNodes.length >= 2);
  for (const bn of bridgeNodes) {
    assert.ok(bn.attrs["data-duty-key"] && bn.meta?.dutyHover?.keys?.length, "段间虚线续连桥应支持独立悬停并与同职事脉线联动");
    assert.notEqual(bn.attrs["pointer-events"], "none", "段间续连桥不应屏蔽指针事件");
  }

  const staffView = prepareTrackView(dutyRaw, { width: 760, plotLeft: 36, right: 24, channel: "staff" });
  const staffNodes = staffView.scene.layers.labels.filter((n) => n.attrs?.class?.split(" ").includes("tv-staff"));
  assert.ok(staffNodes.length >= 4);
  const staffKeys = new Set();
  for (const sn of staffNodes) {
    const hostLin = sn.attrs["data-host-lineage"];
    const expectedKey = `${hostLin}:OFF_1`;
    staffKeys.add(expectedKey);
    assert.equal(sn.attrs["data-staff-key"], expectedKey, "编制胶囊应按「同机构:同官职」隔离 data-staff-key，悬停绝不跨机构串联");
    assert.ok(sn.children.some((c) => c.attrs?.class === "tv-staff-hit"), "编制胶囊应带透明宽命中路径");
    assert.ok(sn.meta?.title?.includes("三司勾覆官") && sn.meta?.staffHover?.keys?.includes(expectedKey), "编制胶囊应带完整官职名与本机构 staffHover 元数据");
  }
  assert.equal(staffKeys.size, 2, "不同机构的同名官职应拥有各自独立的悬停联动键");
  assert.ok(staffNodes.some((sn) => sn.meta?.tipLines?.some((line) => line.includes("员额演变：3员 → 2员"))), "本机构内跨段不同员额应汇总员额演变");
  const sameStaffBridges = staffView.scene.layers.labels.filter((n) => n.attrs?.class?.includes("tv-staff-bridge-same"));
  const crossStaffBridges = staffView.scene.layers.labels.filter((n) => n.attrs?.class?.includes("tv-staff-bridge-cross"));
  assert.equal(sameStaffBridges.length, 1, "仅相邻复置段生成同职横虚线，跳过未设该职中间运行段（如 E_M 982–988）不应强拉虚线跨越");
  assert.ok(sameStaffBridges.every((bn) => bn.attrs["data-staff-key"] === `${bn.attrs["data-host-lineage"]}:OFF_1` && bn.meta?.staffHover?.keys?.includes(bn.attrs["data-staff-key"])), "同职横虚线应仅与本机构同官职悬停联动");
  assert.equal(crossStaffBridges.length, 0, "不应绘制任何跨机构斜虚线");
  assert.ok(staffView.scene.used.has("staff_cont"), "出现同职虚线续连时应在图例自动登记「同职续连」");

  // 方案 A · 多支合分口：外轮廓保持实线贯通，内部分界线采用水墨渐隐梯度防硬断黑刺
  const portRibbons = dutyView.scene.layers.ribbons.filter((n) => n.attrs?.class?.includes("tv-port-flow"));
  assert.ok(portRibbons.length >= 6);
  const edgePaths = portRibbons.flatMap((n) => n.children.filter((c) => c.attrs?.class?.includes("tv-ribbon-edge")));
  const innerEdges = edgePaths.filter((c) => c.attrs?.class?.includes("tv-ribbon-inner-edge"));
  const outerEdges = edgePaths.filter((c) => !c.attrs?.class?.includes("tv-ribbon-inner-edge"));
  assert.ok(outerEdges.length >= 4 && outerEdges.every((c) => !String(c.attrs?.stroke || "").startsWith("url(")), "外轮廓边应保持实色贯通");
  assert.ok(innerEdges.length >= 4 && innerEdges.every((c) => String(c.attrs?.stroke || "").startsWith("url(#tv-rb-edge-")), "内部共享分界边应使用水墨渐隐渐变描边");
  assert.ok(String(dutyView.scene.extraDefs || "").includes("tv-rb-edge-") && String(dutyView.scene.extraDefs || "").includes('stop-opacity="0"'), "extraDefs 应包含归零渐隐渐变定义");
});

test("窄官职胶囊回退显示员额或简称不留空，且外框进出时同官职保持水平无折弯", () => {
  const raw = {
    meta: { range: [960, 1085] },
    roots: ["E_A"],
    externalParents: [
      { id: "E_TOP", title: "总署", intervals: [{ start: 960, end: 1085 }] },
      {
        id: "E_MID", title: "分部",
        intervals: [
          { start: 960, end: 980, parents: ["E_TOP"] },
          { start: 980, end: 990, parents: [] },
          { start: 990, end: 1000, parents: ["E_TOP"] },
          { start: 1000, end: 1008, parents: [] },
          { start: 1008, end: 1010, parents: ["E_TOP"] },
        ],
      },
    ],
    orgs: [
      {
        id: "E_A", title: "分部勾院", scopeRole: "root",
        intervals: [
          { start: 960, end: 978, parents: ["E_MID"], exit: { semanticKind: "merge_synth" } },
          { start: 982, end: 990, parents: ["E_MID"], exit: { semanticKind: "merge_synth" } },
          { start: 994, end: 1010, parents: ["E_MID"], exit: { semanticKind: "merge_synth" } },
        ],
      },
      {
        id: "E_M", title: "总署都勾院", scopeRole: "related",
        intervals: [
          { start: 978, end: 982, parents: ["E_TOP"], exit: { semanticKind: "split_whole" } },
          { start: 990, end: 994, parents: ["E_TOP"], exit: { semanticKind: "split_whole" } },
          { start: 1010, end: 1085, parents: ["E_TOP"] },
        ],
      },
    ],
    links: [
      { id: "L1", eventId: 1, source: "E_A", target: "E_M", kind: "merge_synth", subtypeCode: 8, moment: 978 },
      { id: "L2", eventId: 2, source: "E_M", target: "E_A", kind: "split_whole", subtypeCode: 5, moment: 982 },
      { id: "L3", eventId: 3, source: "E_A", target: "E_M", kind: "merge_synth", subtypeCode: 8, moment: 990 },
      { id: "L4", eventId: 4, source: "E_M", target: "E_A", kind: "split_whole", subtypeCode: 5, moment: 994 },
      { id: "L5", eventId: 5, source: "E_A", target: "E_M", kind: "merge_synth", subtypeCode: 8, moment: 1010 },
    ],
    staff: [
      {
        id: "S_A1", official: "OFF_G", org: "E_A", title: "勾覆官",
        intervals: [{ start: 960, end: 978, quota: 1 }, { start: 982, end: 990, quota: 1 }, { start: 994, end: 1010, quota: 1 }],
      },
      {
        id: "S_M1", official: "OFF_P", org: "E_M", title: "判都勾院公事",
        intervals: [{ start: 978, end: 982, quota: 1 }, { start: 990, end: 994, quota: 1 }, { start: 1010, end: 1085, quota: 1 }],
      },
      {
        id: "S_M2", official: "OFF_T", org: "E_M", title: "同提点都勾院公事",
        intervals: [{ start: 990, end: 994, quota: "" }, { start: 1010, end: 1085, quota: "" }],
      },
    ],
  };
  const view = prepareTrackView(raw, { width: 920, plotLeft: 36, right: 24, channel: "staff" });
  assert.equal(view.issues.length, 0);
  const aCaps = view.geo.capsules.filter((c) => c.host.id === "E_A");
  assert.equal(aCaps.length, 3);
  for (const c of aCaps) {
    assert.equal(c.bends, "", "外框进出总署时嵌套勾院内官职胶囊应保持水平无折弯");
    assert.ok(Math.abs(c.y - c.yEnd) < 0.01, "单段官职胶囊首尾纵坐标应平齐");
  }
  const aYs = new Set(aCaps.map((c) => Math.round(c.y * 10)));
  assert.equal(aYs.size, 1, "同一机构同一官职跨外框进出复置时应落在同一水平线上");
  for (const br of view.geo.staffBridges) {
    assert.ok(br.paths.every((d) => !/[CQSL]/.test(d)), "同水平线同职续连桥应为纯水平虚线");
  }
  const mNodes = view.scene.layers.labels.filter((n) => n.attrs?.class === "tv-staff" && n.attrs?.["data-host-lineage"] === "E_M");
  assert.equal(mNodes.length, 5);
  for (const n of mNodes) {
    const lbl = n.children.find((ch) => ch.attrs?.class === "tv-staff-label");
    assert.ok(lbl && lbl.text.length > 0, `窄段官职胶囊不应留白: ${n.meta?.title}`);
  }
  const pLabels = mNodes.filter((n) => n.attrs["data-staff-key"] === "E_M:OFF_P").map((n) => n.children.find((ch) => ch.attrs?.class === "tv-staff-label")?.text);
  assert.ok(pLabels.some((t) => t === "1员") && pLabels.some((t) => t.includes("判都勾院公事")), "连通链窄段应紧凑展示员额且保留最宽段官名锚点");
});

test("#24 兼容 V3 quota_min/max 载荷：24a 显宽窄对比与增减徽标、24b 立额不伪增粗、段内同额不重复立额", () => {
  const raw = {
    meta: { range: [960, 1085] },
    roots: ["E_ROOT"],
    orgs: [{ id: "E_ROOT", title: "三司", scopeRole: "root", intervals: [{ start: 960, end: 1085 }] }],
    staff: [
      {
        id: "S_PG", official: "O_PG", org: "E_ROOT", title: "三司判官",
        intervals: [{ start: 960, end: 993, quota: "" }, { start: 993, end: 1085, quota: 6 }],
      },
      {
        id: "S_TG", official: "O_TG", org: "E_ROOT", title: "三司推官",
        intervals: [{ start: 960, end: 978, quota: "" }, { start: 978, end: 993, quota: 5 }, { start: 993, end: 1085, quota: 3 }],
      },
      {
        id: "S_LR", official: "O_LR", org: "E_ROOT", title: "三司吏人",
        intervals: [{ start: 960, end: 1004, quota: 1000 }, { start: 1004, end: 1085, quota: 897 }],
      },
    ],
    atomicOperations: [
      { id: 1, eventId: 1, moment: 993, axis: "D", op: "UpdateAttr", edgeKind: "E_S", subtypeCode: 24, subtypeLabel: "员额增减", sourceIds: ["E_ROOT"], targetIds: ["O_PG"], payload: { quota_min: 6, quota_max: 6, quota_text: "判官六员" } },
      { id: 2, eventId: 2, moment: 978, axis: "D", op: "UpdateAttr", edgeKind: "E_S", subtypeCode: 24, subtypeLabel: "员额增减", sourceIds: ["E_ROOT"], targetIds: ["O_TG"], payload: { quota_min: 5, quota_max: 5, quota_text: "五人" } },
      { id: 3, eventId: 3, moment: 993, axis: "D", op: "UpdateAttr", edgeKind: "E_S", subtypeCode: 24, subtypeLabel: "员额增减", sourceIds: ["E_ROOT"], targetIds: ["O_TG"], payload: { quota_min: 3, quota_max: 3, quota_text: "三员" } },
      { id: 4, eventId: 4, moment: 1004, axis: "D", op: "UpdateAttr", edgeKind: "E_S", subtypeCode: 24, subtypeLabel: "员额增减", sourceIds: ["E_ROOT"], targetIds: ["O_LR"], payload: { quota_min: 897, quota_max: 897, quota_text: "897人" } },
      { id: 5, eventId: 5, moment: 1040, axis: "D", op: "UpdateAttr", edgeKind: "E_S", subtypeCode: 24, subtypeLabel: "员额增减", sourceIds: ["E_ROOT"], targetIds: ["O_TG"], payload: { quota_min: 3, quota_max: 3, quota_text: "三员" } },
    ],
  };
  const view = prepareTrackView(raw, { width: 1100, plotLeft: 36, right: 24, channel: "staff" });
  assert.equal(view.issues.length, 0);
  const pgCaps = view.geo.capsules.filter((c) => c.item.official === "O_PG");
  assert.equal(pgCaps[0].strokeWidth, undefined, "24b 单一定额立额前段不应画伪变粗");
  assert.equal(pgCaps[1].strokeWidth, undefined, "24b 单一定额立额后段保持标准宽度");
  const tgCaps = view.geo.capsules.filter((c) => c.item.official === "O_TG");
  assert.equal(tgCaps[0].strokeWidth, tgCaps[1].strokeWidth, "24b 立额 5员 未载前段应继承相邻 5员 宽度，绝不画假变粗斜坡");
  assert.ok((tgCaps[1].strokeWidth - tgCaps[2].strokeWidth) >= 2.0, "5员→3员 胶囊粗细差应肉眼可辨 (>=2px)");
  const lrCaps = view.geo.capsules.filter((c) => c.item.official === "O_LR");
  assert.ok((lrCaps[0].strokeWidth - lrCaps[1].strokeWidth) >= 2.0, "1000员→897员 大额裁减也应呈现肉眼可辨的收窄");
  const quotaCallouts = view.scene.layers.callouts.filter((n) => n.attrs?.["data-subtype"] === 24);
  const badges = quotaCallouts
    .map((n) => n.children.find((ch) => ch.attrs?.class === "tv-quota-badge-text")?.text)
    .filter(Boolean);
  assert.deepEqual(badges.sort(), ["1000↘897", "5↘3", "立额 5员", "立额 6员"].sort(), "应输出精确 24a/24b 徽标并过滤段内同额冗余点");
  const li5 = quotaCallouts.find((n) => n.children.some((ch) => ch.attrs?.class === "tv-quota-badge-text" && ch.text === "立额 5员"));
  const li5Rect = li5?.children?.find((ch) => ch.attrs?.class === "tv-quota-badge");
  assert.ok(li5Rect && !li5Rect.attrs?.["stroke-dasharray"], "精确单点 #24b 立额徽标应为实边，避免与方案 B 区间模糊虚窗混淆");
  assert.ok(li5?.meta?.snapMoment && Math.abs(li5.meta.snapMoment.moment - 978) < 1e-6, "精确单点 #24 徽标应携带 snapMoment 供悬停准星锁定事件年");
  assert.ok(String(li5?.meta?.tip || "").includes("978"), "#24 悬停提示应直接给出精确发生年份");
});

test("时间不确定性完备语法：编制/职事/机构同构呈现区间模糊、模糊见存、推定续存与年代未载官职托盘", () => {
  const raw = {
    meta: { range: [960, 1085] },
    roots: ["E_ROOT"],
    orgs: [{
      id: "E_ROOT", title: "三司", scopeRole: "root",
      intervals: [{ start: 960, end: 1082, startAttested: false, endAttested: true, exit: { semanticKind: "abolish" } }],
      duties: [
        { label: "掌全国财政收支大计", start: null, end: null, timeType: "bounded", rawTime: "宋初", yearStart: 960, yearEnd: 963 },
        { label: "掌理三司狱案", start: 975, end: null, timeType: "exact", rawTime: "开宝八年", yearStart: 975, yearEnd: 975 },
        { label: "催驱诸司账目", start: null, end: null, timeType: "undated", rawTime: "原文未载" },
      ],
    }],
    staff: [
      {
        id: "S_PAN", official: "O_PAN", org: "E_ROOT", title: "判三司事",
        existence: [{ start: 960, end: 963, state: "possible" }, { start: 963, end: 1056, state: "certain" }],
        intervals: [{ start: 960, end: 1056, quota: 1 }],
      },
      {
        id: "S_ATT", official: "O_ATT", org: "E_ROOT", title: "权三司盐铁副使",
        existence: [{ start: 960, end: 1082, state: "possible" }],
        intervals: [{ start: 960, end: 1082, quota: "" }],
      },
      {
        id: "S_PRE", official: "O_PRE", org: "E_ROOT", title: "三司判官",
        existence: [{ start: 960, end: 995, state: "certain" }, { start: 995, end: 1025, state: "presumed" }, { start: 1025, end: 1082, state: "weak" }],
        intervals: [{ start: 960, end: 1082, quota: 6 }],
      },
      ...Array.from({ length: 16 }, (_, idx) => ({
        id: `S_UND_${idx}`, official: `O_UND_${idx}`, org: "E_ROOT", title: `无年属官${idx + 1}`, undated: true,
        intervals: [{ start: 960, end: 1085, displayOnly: true, quota: 1 }],
      })),
    ],
    atomicOperations: [
      { id: 1, eventId: 1, moment: 960, time: "宋初", timeType: "bounded", yearStart: 960, yearEnd: 963, axis: "C", op: "Assign", edgeKind: "E_S", subtypeCode: 18, subtypeLabel: "增置职位", sourceIds: ["E_ROOT"], targetIds: ["O_PAN"], payload: {} },
      { id: 2, eventId: 2, moment: 1056, time: "至和年间", timeType: "bounded", yearStart: 1054, yearEnd: 1056, axis: "C", op: "Revoke", edgeKind: "E_S", subtypeCode: 19, subtypeLabel: "省罢职位", sourceIds: ["E_ROOT"], targetIds: ["O_PAN"], payload: {} },
    ],
  };

  const staffView = prepareTrackView(raw, { width: 1000, plotLeft: 36, right: 24, channel: "staff" });
  assert.equal(staffView.issues.length, 0);
  const panNode = staffView.scene.layers.labels.find((n) => n.attrs?.["data-staff-key"] === "E_ROOT:O_PAN");
  assert.ok(panNode.children.some((ch) => ch.attrs?.class?.includes("tv-bounded-window-start")), "bounded #18 增置应渲染方案 B 起始浅窗端帽");
  assert.ok(panNode.children.some((ch) => ch.attrs?.class?.includes("tv-bounded-window-stop")), "bounded #19 省罢应渲染方案 B 终止浅红窗端帽");
  assert.ok(panNode.children.some((ch) => ch.attrs?.class === "tv-staff-start-bounded"), "bounded #18 增置浅窗内应居中绘制虚外环「官」徽");
  assert.ok(panNode.children.some((ch) => ch.attrs?.class === "tv-staff-stop-bounded"), "bounded #19 省罢浅窗内应居中绘制空心红环 × 徽");
  assert.equal(panNode.meta?.boundedHover?.length, 2, "双端模糊的官职应向时间轴透传两条悬停区间范围");
  const attNode = staffView.scene.layers.labels.find((n) => n.attrs?.["data-staff-key"] === "E_ROOT:O_ATT");
  const attBorder = attNode.children.find((ch) => ch.attrs?.class?.includes("tv-staff-border"));
  assert.ok(attBorder && attBorder.attrs?.["data-existence"] === "possible", "纯模糊时期见存官职应保留 possible 语义标注");
  assert.ok(!attBorder.attrs?.["stroke-dasharray"], "模糊时期见存官职应改用同色左端平滑羽化，严禁画蚂蚁虚线外框");
  assert.ok(String(attBorder.attrs?.stroke || "").startsWith("url(#tv-cap-sg-"), "模糊时期见存官职边线应采用连续渐变平滑淡入");
  const preNode = staffView.scene.layers.labels.find((n) => n.attrs?.["data-staff-key"] === "E_ROOT:O_PRE");
  const preBorder = preNode.children.find((ch) => ch.attrs?.["data-existence"] === "presumed" && ch.attrs?.class?.includes("tv-staff-border"));
  assert.ok(preBorder && String(preBorder.attrs?.stroke || "").startsWith("url(#tv-cap-sg-"), "含推定续存段的官职应采用单条连续渐变平滑淡出，无生硬竖向断层");
  assert.ok(!preNode.children.some((ch) => ch.attrs?.["clip-path"]), "推定续存段不得再使用硬切 clipPath 制造竖向色阶墙");
  assert.equal(staffView.tm.undatedStaff.length, 16, "无纪年官职应完整保留在 undatedStaff 而不是被静默丢弃");
  assert.ok(staffView.scene.layers.cards.some((n) => n.attrs?.class?.includes("tv-undated-staff-more")), "无纪年官职超出单行时应渲染「查看全部 N 职」折叠胶囊");
  for (const key of ["bounded", "fuzzy_fade", "undated_tray"]) {
    assert.ok(staffView.scene.used.has(key), `图例应自动登记精简后的常识时间不确定性图例项: ${key}`);
  }
  for (const legacyKey of ["possible_span", "presumed_span", "open_end"]) {
    assert.ok(!staffView.scene.used.has(legacyKey), `旧版碎片化图例键应已合并移除: ${legacyKey}`);
  }

  const dutyView = prepareTrackView(raw, { width: 1000, plotLeft: 36, right: 24, channel: "duty" });
  assert.equal(dutyView.issues.length, 0);
  assert.ok(dutyView.scene.layers.labels.some((n) => n.attrs?.class?.includes("is-duty-bounded-attest") && n.meta?.boundedHover?.length), "模糊时期见存职事应带独立样式与时间轴区间悬停");
  assert.ok(dutyView.scene.layers.labels.some((n) => n.attrs?.class?.includes("is-duty-undated")), "时间未载职事应带降权样式且保留可见");
});

test("带内紧凑合行：跨改名头对头复用、同实体安全间距合行、同时刻禁贴脸与职级分带", () => {
  const raw = {
    meta: { range: [960, 1085] },
    roots: ["E1", "E2"],
    orgs: [
      {
        id: "E1", title: "三司", scopeRole: "root",
        intervals: [
          { start: 960, end: 993.8, startAttested: false, endAttested: true },
          { start: 994.9, end: 1082.4, startAttested: true, endAttested: true, exit: { semanticKind: "abolish" } },
        ],
        duties: [
          { label: "掌全国财政", start: null, end: null, entityId: "E1" },
          { label: "兼掌土木", start: null, end: null, entityId: "E1" },
        ],
      },
      {
        id: "E2", title: "总计司", scopeRole: "root",
        intervals: [{ start: 993.8, end: 994.9, startAttested: true, endAttested: true }],
        duties: [{ label: "总制十道财赋", start: null, end: null, entityId: "E2" }],
      },
    ],
    links: [
      { id: "L_R1", source: "E1", target: "E2", moment: 993.8, kind: "rename", subtypeCode: 22 },
      { id: "L_R2", source: "E2", target: "E1", moment: 994.9, kind: "rename", subtypeCode: 22 },
    ],
    staff: [
      { id: "S1", official: "O_SHI", org: "E1", title: "三司使", intervals: [{ start: 960, end: 993.8, quota: 1, type: "长官" }, { start: 994.9, end: 1082.4, quota: 1, type: "长官" }] },
      { id: "S2", official: "O_PAN", org: "E1", title: "判三司事", intervals: [{ start: 960, end: 982.2, quota: 1, type: "长官" }] },
      { id: "S3", official: "O_TP", org: "E1", title: "同判三司事", intervals: [{ start: 982.2, end: 983.2, quota: 1, type: "长官" }] },
      { id: "S4", official: "O_QUAN", org: "E1", title: "权三司使公事", intervals: [{ start: 1003, end: 1082.4, quota: 1, type: "长官" }] },
      { id: "S5", official: "O_ZJ_SHI", org: "E2", title: "三司总计度使", intervals: [{ start: 993.8, end: 994.9, quota: 1, type: "长官" }] },
      { id: "S6", official: "O_PG", org: "E1", title: "三司判官", intervals: [{ start: 960, end: 993.8, quota: 6, type: "属官" }, { start: 994.9, end: 1082.4, quota: 6, type: "属官" }] },
      { id: "S7", official: "O_ZJ_PG", org: "E2", title: "总计度司判官", intervals: [{ start: 993.8, end: 994.9, quota: 1, type: "属官" }] },
      { id: "S8", official: "O_LR", org: "E1", title: "三司吏人", intervals: [{ start: 960, end: 993.8, quota: 1000, type: "吏人" }, { start: 994.9, end: 1082.4, quota: 897, type: "吏人" }] },
    ],
  };

  const view = prepareTrackView(raw, { width: 1200, plotLeft: 36, right: 24, channel: "both" });
  assert.equal(view.issues.length, 0);
  const yOf = (offId) => view.geo.capsules.find((c) => c.item.official === offId)?.y;
  const veinY = (label) => view.geo.veins.find((v) => v.label === label)?.y0;

  assert.equal(veinY("总制十道财赋"), veinY("掌全国财政"), "跨改名界缝的独有职事应与前身常设职事头对头复用第 0 行");
  assert.equal(yOf("O_ZJ_SHI"), yOf("O_SHI"), "总计司长官应与三司使跨改名界缝同行头对头对齐");
  assert.equal(yOf("O_ZJ_PG"), yOf("O_PG"), "总计司属官应与三司判官跨改名界缝同行头对头对齐");
  assert.notEqual(yOf("O_PAN"), yOf("O_TP"), "982.2 同日一罢一设的不同官职绝不能贴脸合行");
  assert.equal(yOf("O_PAN"), yOf("O_QUAN"), "间隔二十余年的同职级非重叠官职应紧凑复用同行");
  assert.ok(yOf("O_SHI") < yOf("O_PG") && yOf("O_PG") < yOf("O_LR"), "长官 → 属官 → 吏人职级分带序应严格保持");
});

test("双通道 #16 官职职事子行零压字、Assign/Revoke 去重与 #18/#24 避让不挤偏上方官名", () => {
  const raw = {
    meta: { range: [960, 1085] },
    roots: ["E1"],
    orgs: [{
      id: "E1", title: "三司", scopeRole: "root",
      intervals: [{ start: 960, end: 1082.4, startAttested: false, endAttested: true, exit: { semanticKind: "abolish" } }],
      duties: [{ label: "掌全国财政", start: 960, end: 1082.4 }],
    }],
    staff: [
      {
        id: "S1", official: "O_SHI", org: "E1", title: "三司使",
        existence: [{ start: 960, end: 1003, state: "possible" }, { start: 1003, end: 1082.4, state: "certain" }],
        intervals: [{ start: 960, end: 1082.4, quota: 1, type: "长官" }],
      },
      { id: "S2", official: "O_TD", org: "E1", title: "提点三司公事", intervals: [{ start: 972, end: 1082.4, quota: 2, type: "长官" }] },
      { id: "S3", official: "O_TG", org: "E1", title: "三司推官", intervals: [{ start: 960, end: 1082.4, quota: 3, type: "属官" }] },
      { id: "S4", official: "O_LR", org: "E1", title: "三司吏人", intervals: [{ start: 960, end: 1004, quota: 1000, type: "吏人" }, { start: 1004, end: 1082.4, quota: 897, type: "吏人" }] },
    ],
    atomicOperations: [
      { id: 1, eventId: 1, moment: 1003, axis: "C", op: "Assign", edgeKind: "E_D", subtypeCode: 16, subtypeLabel: "官职职事变动", sourceIds: ["O_SHI"], targetIds: ["D_SHANG"], payload: { duty: "上殿奏事及议本司法度大事" } },
      { id: 2, eventId: 2, moment: 985, axis: "C", op: "Assign", edgeKind: "E_D", subtypeCode: 16, subtypeLabel: "官职职事变动", sourceIds: ["O_TG"], targetIds: ["D_QIAN"], payload: { duty: "与判官通签书本部符牒文书" } },
      { id: 3, eventId: 3, moment: 998, axis: "C", op: "Revoke", edgeKind: "E_D", subtypeCode: 16, subtypeLabel: "官职职事变动", sourceIds: ["O_TG"], targetIds: ["D_QIAN"], payload: { duty: "与判官通签书本部符牒文书" } },
      { id: 4, eventId: 4, moment: 1004, axis: "D", op: "UpdateAttr", edgeKind: "E_S", subtypeCode: 24, subtypeLabel: "员额增减", sourceIds: ["E1"], targetIds: ["O_LR"], payload: { quota_before: 1000, quota_after: 897 } },
    ],
  };

  const view = prepareTrackView(raw, { width: 1200, plotLeft: 36, right: 24, channel: "both" });
  assert.equal(view.issues.length, 0);

  const shiCap = view.geo.capsules.find((c) => c.item.official === "O_SHI");
  const tdCap = view.geo.capsules.find((c) => c.item.official === "O_TD");
  const tgCap = view.geo.capsules.find((c) => c.item.official === "O_TG");
  const lrCap = view.geo.capsules.find((c) => c.item.official === "O_LR");

  // B2 · 梅紫胶囊保持标准细条（绝不拉胖干扰 #24a 粗细语义），#16 在职事生效段下挂淡花青附属托屉
  const m16 = view.geo.ruleMarks.filter((m) => m.code === 16);
  const shangAnchor = m16.flatMap((m) => m.anchors).find((a) => a.domain === "duty" && a.id === "D_SHANG");
  assert.ok(shangAnchor.shelf, "双通道 #16 官职职事应生成 B2 淡花青下挂托屉");
  assert.ok(shangAnchor.shelf.top >= shiCap.y + 5.5, "托屉顶边应紧贴梅紫细胶囊外底边之下，绝不侵入胶囊文字");
  assert.ok(shangAnchor.lineY > shangAnchor.shelf.top && shangAnchor.lineY < shangAnchor.shelf.bot, "#16 蓝线应居中落在淡花青托屉内");
  assert.ok(shangAnchor.shelf.bot + 3 < tdCap.y - 5, "淡花青托屉底边与下方相邻官职胶囊之间必须留足呼吸空隙");
  const shiNode = view.scene.layers.labels.find((n) => n.attrs?.["data-staff-key"] === "E1:O_SHI");
  const shiBorder = shiNode.children.find((ch) => ch.attrs?.["data-existence"] === "possible" && ch.attrs?.class?.includes("tv-staff-border"));
  assert.ok(shiBorder && !shiBorder.attrs?.["stroke-dasharray"] && String(shiBorder.attrs?.stroke || "").startsWith("url(#tv-cap-sg-"), "复合胶囊前半段 possible 模糊见存应采用平滑同色渐入而非蚂蚁虚线外框");
  assert.equal(shiNode.children.filter((ch) => ch.text === "官").length, 1, "闭合起点胶囊左端应恰有 1 枚单环「官」身份标");
  const lrNode = view.scene.layers.labels.find((n) => n.attrs?.["data-staff-key"] === "E1:O_LR");
  assert.equal(lrNode.children.filter((ch) => ch.text === "吏").length, 1, "既存吏员胶囊（无 #18）左端也应带 1 枚单环「吏」身份标");
  const callout16Children = view.scene.layers.callouts
    .filter((n) => n.attrs?.["data-subtype"] === 16)
    .flatMap((n) => n.children || []);
  assert.ok(callout16Children.some((ch) => ch.attrs?.class === "tv-duty-shelf-fill"), "应渲染 B2 淡花青托屉填充");
  assert.ok(callout16Children.some((ch) => ch.attrs?.class === "tv-duty-inline-bg"), "托屉内 #16 职事文字应以同底色断线居中嵌于蓝线正中");

  // Assign + Revoke 配对不重印两遍相同职事文字，且托屉外墙对齐胶囊底边、蓝点与红杠均严格内收于托屉框内
  const qianTexts = view.scene.layers.callouts
    .filter((n) => n.attrs?.["data-subtype"] === 16)
    .flatMap((n) => n.children || [])
    .filter((ch) => ch.tag === "text" && String(ch.text || "").includes("与判官"));
  assert.equal(qianTexts.length, 1, "同职事紧邻 Assign/Revoke 配对只应绘制一次职事文字");
  const tgCallouts = view.scene.layers.callouts.filter((n) => n.attrs?.["data-subtype"] === 16 && (n.children || []).some((ch) => ch.attrs?.class === "tv-duty-shelf-border" && Number(ch.attrs.d.match(/^M([\d.-]+)/)?.[1]) >= tgCap.x0 - 0.5 && Number(ch.attrs.d.match(/^M([\d.-]+)/)?.[1]) <= tgCap.x1 + 0.5));
  assert.ok(tgCallouts.length >= 1, "三司推官应渲染紧贴平底的 B2 托屉");
  const tgShelfPath = tgCallouts[0].children.find((ch) => ch.attrs?.class === "tv-duty-shelf-fill")?.attrs?.d || "";
  const shelfMatch = tgShelfPath.match(/^M([\d.-]+),[\d.-]+ L([\d.-]+),/);
  assert.ok(shelfMatch, "应解析出托屉左右外墙坐标");
  const [, tgSx0Str, tgSx1Str] = shelfMatch;
  const tgSx0 = Number(tgSx0Str), tgSx1 = Number(tgSx1Str);
  assert.ok(tgSx0 >= tgCap.x0 - 0.01 && tgSx1 <= tgCap.x1 + 0.01, "托屉左右外墙绝不能越出上方胶囊平底 [cap.x0, cap.x1]");
  const tgDot = tgCallouts[0].children.find((ch) => ch.tag === "circle");
  assert.ok(tgDot && tgDot.attrs.cx >= tgSx0 + 3 && tgDot.attrs.cx <= tgSx1 - 3, "托屉左端增掌圆点 ● 应严格落在托屉内侧而非压在边框上");
  const tgStop = callout16Children.find((ch) => ch.tag === "path" && ch.attrs?.d?.includes("V") && Math.abs(Number(ch.attrs.d.match(/^M([\d.-]+)/)?.[1]) - tgSx1) <= 12);
  assert.ok(tgStop, "应渲染配对的罢掌红杠");
  const tgStopX = Number(tgStop.attrs.d.match(/^M([\d.-]+)/)[1]);
  assert.ok(tgStopX >= tgSx0 + 3 && tgStopX <= tgSx1 - 3, "托屉右端罢掌红杠 ┃ 应严格内收于托屉框内");

  // 底层 #24 调额徽标不能制造贯穿整带的隐形墙去把上方官名挤偏
  const tdMid = (tdCap.x0 + tdCap.x1) / 2;
  assert.ok(Math.abs(tdCap.labelX - tdMid) <= 10, `上方官名提点三司公事应自然居中（实际偏移 ${Math.abs(tdCap.labelX - tdMid).toFixed(1)}px）`);
  assert.ok(tgCap.y + 24 < lrCap.y, "带附属职事子行的三司推官行应向下预留空间不压三司吏人");

  // 若显式 #18 增置/复置之前仅有未确证的 possible 模糊前导，应裁去前导使 #18 双环「官」严格落于胶囊起始端
  const rawWithMid18 = structuredClone(raw);
  rawWithMid18.atomicOperations.push({
    id: 5, eventId: 5, moment: 1003, time: "咸平六年六月", timeType: "exact",
    axis: "C", op: "Assign", edgeKind: "E_S", subtypeCode: 18, subtypeLabel: "增置职位",
    sourceIds: ["E1"], targetIds: ["O_SHI"], payload: {},
  });
  const trimmedView = prepareTrackView(rawWithMid18, { width: 1200, plotLeft: 36, right: 24, channel: "both" });
  assert.equal(trimmedView.issues.length, 0);
  const trimmedShi = trimmedView.geo.capsules.find((c) => c.item.official === "O_SHI");
  assert.equal(Math.round(trimmedShi.t0), 1003, "#18 增置前的纯 possible 模糊前导应被裁去，胶囊直接起于 1003");
  assert.equal(trimmedShi.startAttested, true, "#18 双环「官」应严格落在胶囊起始位置");
  const mid18Undrawn = trimmedView.geo.ruleMarks
    .filter((m) => m.code === 18)
    .flatMap((m) => m.anchors)
    .filter((a) => a.domain === "staff" && !a.capDrawn);
  assert.equal(mid18Undrawn.length, 0, "不应在中段额外漂浮第二个「官」徽");

  // 吏员视觉编码：青灰胶囊、双环「吏」徽、青灰 #24 调额过渡颈与图例「吏员」项
  const rawWithClerk18 = structuredClone(raw);
  rawWithClerk18.atomicOperations.push({
    id: 6, eventId: 6, moment: 960, time: "建隆元年", timeType: "exact",
    axis: "C", op: "Assign", edgeKind: "E_S", subtypeCode: 18, subtypeLabel: "增置职位",
    sourceIds: ["E1"], targetIds: ["O_LR"], payload: {},
  });
  const clerkView = prepareTrackView(rawWithClerk18, { width: 1200, plotLeft: 36, right: 24, channel: "staff" });
  assert.equal(clerkView.issues.length, 0);
  const clerkNode = clerkView.scene.layers.labels.find((n) => n.attrs?.["data-staff-key"] === "E1:O_LR");
  assert.ok(clerkNode.attrs.class.includes("is-clerk"), "吏人胶囊应携带 is-clerk 类名");
  assert.ok(clerkNode.children.some((ch) => ch.text === "吏"), "吏人 #18 增置起徽应显示「吏」字而非「官」");
  assert.ok(clerkNode.children.some((ch) => ch.attrs?.stroke === "#5d7282"), "吏人胶囊描边应使用青灰色系");
  const clerkJoin = clerkView.scene.layers.callouts
    .filter((n) => n.attrs?.["data-subtype"] === 24 && n.attrs?.class?.includes("is-clerk"))
    .flatMap((n) => n.children || []);
  assert.ok(clerkJoin.some((ch) => ch.attrs?.class === "tv-quota-join-fill" && ch.attrs?.fill === "#e9eef2"), "吏人 #24 调额连接颈应匹配青灰填色");
  assert.ok(clerkView.scene.used.has("clerk"), "含吏人时图例应自动登记「吏员」项");
});
