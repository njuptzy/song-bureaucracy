import assert from "node:assert/strict";
import test from "node:test";
import { cases, fixtureFor } from "../../scripts/fixtures/evolution_rule_cases.mjs";
import { buildInCanvasFocusRaw, prepareTrackView } from "../../src/institution_evolution/track_view/pipeline.js";

const options = { width: 1410, subordinateMode: "lens", showSubordinates: false, focusMode: "overview", channel: "both", showFooterNotes: false };
const overview = { ...options, showSubordinates: true, channel: "none" };
const org = (id, parent, start = 1000, end = 1040) => ({
  id, title: "机构" + id, intervals: [{ start, end, parents: parent ? [parent] : [], startAttested: true }], events: [],
});
const rawHub = n => ({
  meta: { range: [1000, 1040], case: { rootIds: [1] } },
  orgs: [org(1), ...Array.from({ length: n }, (_,i) => org(i+2,1))], links: [],
});

test("全 25 类按不同主体直接进入和原位聚焦，应得到相同操作、编制和图元证据", () => {
  const visibleCodes = new Set();
  for (const c of cases) for (const id of c.roots) {
    const raw = fixtureFor(c, id);
    for (const item of raw.orgs) for (const span of item.intervals) if (!span.parents.length) span.parents = [99];
    const parent = org(99);
    const direct = { ...raw, allOrgs: raw.orgs, allLinks: raw.links, externalParents: [parent] };
    const allOrgs = [parent, ...raw.orgs.map(o => ({ ...o, scopeRole: "descendant" }))];
    const host = { ...raw, roots: [99], meta: { ...raw.meta, case: { rootIds: [99] } }, orgs: allOrgs, allOrgs, allLinks: raw.links };
    const a = prepareTrackView(direct, options);
    const b = prepareTrackView(buildInCanvasFocusRaw(host, id), options);
    const label = c.key + " / " + id;
    assert.equal(b.tm.primaryRootId, id, label);
    assert.deepEqual(b.coverage, a.coverage, label);
    assert.deepEqual(b.tm.staff, a.tm.staff, label);
    assert.deepEqual([...b.tm.lineages.keys()].sort(), [...a.tm.lineages.keys()].sort(), label);
    const painted = new Set(Object.values(b.scene.layers).flat().flatMap(node => JSON.parse(node.attrs["data-operation-keys"] || "[]")));
    // 纯本体时允许隐藏仅用于说明下属归属的关系，按子机构视角仍须有图元。
    if ([10,11,12,13].includes(c.code) && c.key !== "13b" && !c.ops.some(op => op.targetIds.includes(id))) continue;
    assert.ok(b.coverage.length, label);
    for (const ev of b.coverage) {
      assert.equal(ev.status, "visible", label);
      assert.ok(painted.has(ev.key), label);
      visibleCodes.add(ev.code);
    }
  }
  assert.equal(visibleCodes.size, 25);
});

test("收起辖属后保留参与本体职事、编制的直属，隐藏无关下属", () => {
  for (const key of ["15a", "15b", "17a", "17b", "20a", "20b", "21"]) {
    const raw = fixtureFor(cases.find(c => c.key === key),1);
    raw.orgs[1].intervals[0].parents = [1];
    raw.orgs.push(org(100,1));
    const v = prepareTrackView({ ...raw, allOrgs: raw.orgs, allLinks: raw.links }, options);
    assert.equal(v.coverage[0]?.status, "visible", key);
    assert.ok(v.tm.lineages.has(2) && !v.tm.lineages.has(100), key);
    assert.ok(!v.tm.focusContext.contextIds.has(2), key);
  }
});

test("无关直属数量不能改变同一合成事件的两个来源", () => {
  for (const n of [3,10,11,20]) {
    const raw = rawHub(n);
    for (const id of [2,3]) {
      Object.assign(raw.orgs[id-1].intervals[0], { end: 1020, exit: { semanticKind: "merge_synth" } });
      raw.links.push({ id, eventId: 5, source: id, target: 4, subtypeCode: 8, moment: 1020 });
    }
    raw.orgs[3].intervals[0].start = 1020;
    const v = prepareTrackView(raw, overview);
    assert.deepEqual(v.tm.transitions.map(t => [t.source,t.target]), [[2,4],[3,4]]);
    assert.equal(v.geo.ribbons.length, 2);
  }
});

test("外部见存不推定改隶，改隶记录也不能抹掉独立罢废端点", () => {
  const raw = rawHub(2);
  const child = raw.orgs[1];
  child.intervals[0].exit = { semanticKind:"abolish" };
  const project = record => {
    child.affiliationRecords = [{ parent: 998, parentTitle:"外署", ...record }];
    return prepareTrackView(raw, overview).tm.focusContext.contextItems.find(i => i.entityId === 2);
  };
  for (const targetMoment of [1021,1022,1040,1050]) {
    const item = project({targetMoment});
    assert.equal(item.destTitle, null);
    assert.ok(item.abolished);
  }
  assert.equal(project({edgeAction:"attest",sequenceHint:"改隶"}).destTitle, null);
  const undated = project({sequenceHint:"改隶"});
  assert.equal(undated.destTitle, "外署");
  assert.equal(undated.destMoment, null);
  assert.ok(undated.abolished);
});

test("聚焦后的未定年名录不带入原母图的兄弟机构", () => {
  const raw = rawHub(2);
  const undatedList = [org(7,2),org(8,1)];
  for (const o of undatedList) o.intervals[0].displayOnly = true;
  raw.orgs.push(...undatedList);
  const v = prepareTrackView(buildInCanvasFocusRaw(raw,2), {...overview, undatedList});
  assert.deepEqual(v.tm.undatedSubs.map(o=>o.id),[7]);
});

test("撤下一方、静态见存及转为独立均不等于改隶", () => {
  for (const [before, after] of [[[1,3],[3]],[[1],[3]],[[1],[]]]) {
    const raw = rawHub(1);
    raw.externalParents = [org(3)];
    raw.orgs[1].intervals = [
      { start: 1000, end: 1020, parents: before },
      { start: 1020, end: 1040, parents: after },
    ];
    raw.orgs[1].affiliationRecords = [{ parent:3, edgeAction:"attest", targetMoment:1020 }];
    const item = prepareTrackView(raw, overview).tm.focusContext.contextItems[0];
    assert.equal(item.destTitle, null);
    assert.equal(item.lastEnd, 1020);
  }
  const example = fixtureFor(cases.find(c => c.key === "12"), 1);
  const child = prepareTrackView(example, overview).tm.focusContext.contextItems[0];
  assert.equal(child.destEntityId, 2);
  assert.equal(child.destMoment, 1020);
});

test("有据合成关系不因变化群超过八个成员而消失", () => {
  for (const n of [7,8,11]) {
    const raw = rawHub(n+1);
    raw.orgs.at(-1).intervals[0].start = 1020;
    for (const item of raw.orgs.slice(1,-1)) {
      Object.assign(item.intervals[0], { end:1020, exit:{semanticKind:"merge_synth"} });
      raw.links.push({ id:item.id, eventId:5, source:item.id, target:n+2, subtypeCode:8, moment:1020 });
    }
    const v = prepareTrackView(raw,overview);
    assert.equal(v.tm.transitions.length, n);
    assert.equal(v.geo.ribbons.length, n);
    assert.deepEqual(v.issues, []);
  }
});
