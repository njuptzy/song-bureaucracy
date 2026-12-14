import test from "node:test";
import assert from "node:assert/strict";
import { cases, fixtureFor } from "../../scripts/fixtures/evolution_rule_cases.mjs";
import { intraYearFraction } from "../../src/domain/snapshot.js";
import { prepareTrackView } from "../../src/institution_evolution/track_view/pipeline.js";
import { solvePortFlows } from "../../src/institution_evolution/track_view/port_flow.js";
import { classifyTransitionPortRule } from "../../src/institution_evolution/track_view/port_rules.js";
import { GEO } from "../../src/institution_evolution/track_view/layout.js";

test("已物化操作缺少必需端点时，不能仅凭空数组或单侧图元报可见", () => {
  for (const [key, side] of [["01","targetIds"], ["02","sourceIds"], ["03","targetIds"],
    ["07","sourceIds"], ["10","targetIds"], ["14+","targetIds"]]) {
    const raw = fixtureFor(cases.find(c => c.key === key));
    raw.allLinks = raw.links = [];
    raw.atomicOperations[0][side] = [];
    const view = prepareTrackView(raw, { width:750, channel:"both" });
    assert.equal(view.coverage[0].status, "unmatched", key);
    assert.ok(Object.values(view.scene.layers).flat().every(n => !n.attrs["data-operation-keys"]), key);
  }
});

test("已物化操作只有部分端点匹配时，所有候选图元都不得挂上完整事件的证据键", () => {
  for (const key of ["01","02","10","14+","18","19"]) {
    const raw = fixtureFor(cases.find(c => c.key === key));
    raw.allLinks = raw.links = [];
    raw.atomicOperations[0][key === "02" ? "sourceIds" : "targetIds"].push(999999);
    const view = prepareTrackView(raw, { width:750, channel:"both" });
    assert.equal(view.coverage[0].status, "unmatched", key);
    assert.ok(Object.values(view.scene.layers).flat().every(n => !n.attrs["data-operation-keys"]), key);
  }
});

test("合法的单侧设废按窗口裁剪，范围外不报缺失", () => {
  for (const key of ["01","02"]) {
    const raw = fixtureFor(cases.find(c => c.key === key));
    raw.allLinks = raw.links = [];
    const draw = range => prepareTrackView(raw, { width:750, channel:"both", range });
    assert.equal(draw([1010,1030]).coverage[0].status,"visible");
    const outside = draw(key === "01" ? [1021,1030] : [1010,1019]);
    assert.deepEqual(outside.coverage,[]);
    assert.deepEqual(outside.issues,[]);
  }
});

test("透视切片保留末年平月与闰月，宋末只用于完整朝代终点", () => {
  for (const year of [1279, 1120]) {
    const events = [false,true].map(leap => ({
      moment:year+intraYearFraction(2,leap,3), month:2, day:3, leap,
    }));
    const times = [year-1, ...events.map(e => e.moment), year+1];
    const intervals = [0,2].map(i => ({ start:times[i], end:times[i+1], parents:[] }));
    const orgs = [{ id:1, title:"甲司", scopeRole:"root", intervals, events }];
    const raw = { meta:{ range:[year-1, year+1] }, orgs, links:[], roots:[1] };
    const view = prepareTrackView(raw, { width:750, xray:true });
    assert.deepEqual(view.geo.xray.slices.map(s => s.label1),
      [year+".2", year+".闰2", year === 1279 ? "宋末" : String(year+1)]);
  }
});

test("并入预排顺序与实际纵序相反时，按最终来源端口接入上下两侧", () => {
  for (const sources of [["a","b"],["b","a"]]) {
    const lineages = new Map([...sources,"c"].map(id => [id,{ id, segments:[] }]));
    const transitions = sources.map(source => ({ key:source, shape:"merge_into", source, target:"c", moment:1 }));
    const st = {
      breaks:[0,1,2], activeSplits:[],
      activeMerges:transitions.map(tr => ({ tr, fromBelow:tr.source === "a", end:Infinity, start:1 })),
      segAt:(lin,t) => lin.id === "c" || t < 1 ? {} : null,
      posAt:(lin,t) => ({ y:{a:10,b:110,c:50}[lin.id], h:t<1 ? 20 : 44 }),
    };
    const [seam] = solvePortFlows({ lineages, transitions }, st, { x:t => 100*t, GEO }).portAuditSeams;
    const [top,bottom] = seam.flows.sort((a,b) => a.sTop-b.sTop);
    assert.ok(top.tBot < bottom.tTop);
    assert.equal(top.tTop,50);
    assert.equal(bottom.tBot,94);
    assert.equal(seam.rightAudit[0].ports[1].kind,"continuation");
  }
});

test("源止分拆指向未载起年虚线续存目标时走 split_join：目标不加厚且按真实纵序近侧汇入无穿带", () => {
  for (const shape of ["split_whole", "split_out"]) {
    const rule = classifyTransitionPortRule({ shape }, {
      srcAliveBefore: true, srcAliveAfter: false, tgtAliveBefore: true, tgtAliveAfter: true,
    });
    assert.equal(rule?.portMode, "split_join", shape);
    assert.equal(rule?.targetReserve, "none", shape);
  }
  const lineages = new Map(["a", "b", "c"].map((id) => [id, { id, segments: [] }]));
  const transitions = [
    { key: "a->c", shape: "split_whole", source: "a", target: "c", moment: 1 },
    { key: "b->c", shape: "split_out", source: "b", target: "c", moment: 1 },
  ];
  const st = {
    breaks: [0, 1, 2],
    activeSplits: [],
    activeMerges: [],
    segAt: (lin, t) => (lin.id === "c" || t < 1 ? {} : null),
    posAt: (lin) => ({ y: { a: 10, b: 40, c: 70 }[lin.id], h: 22 }),
  };
  const [seam] = solvePortFlows({ lineages, transitions }, st, { x: (t) => 100 * t, GEO }).portAuditSeams;
  assert.equal(seam.flows.length, 2);
  const ports = seam.rightAudit[0].ports;
  assert.equal(ports[0].kind, "split_join");
  assert.equal(ports[1].kind, "split_join");
  assert.equal(ports[2].kind, "continuation");
  assert.equal(ports[0].top, 70);
  assert.equal(ports[2].bot, 92);
});
