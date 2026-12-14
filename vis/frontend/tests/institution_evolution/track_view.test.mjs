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
