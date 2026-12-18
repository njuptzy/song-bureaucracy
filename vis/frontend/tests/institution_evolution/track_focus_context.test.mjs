import test from "node:test";
import assert from "node:assert/strict";
import { buildInCanvasFocusRaw, prepareTrackView } from "../../src/institution_evolution/track_view/pipeline.js";
import { PAL, sceneToSvgString } from "../../src/institution_evolution/track_view/scene.js";

function buildLargeHubFixture() {
  // 母机构（960–1082 存续，993–995 改名，1082 职事移交外部户部）+ 16 个下属（含 1 组 3 院分合链、1 个含内嵌子机构的下属、4 个改隶太府寺下属、其余独立短期/常设下属）
  const orgs = [
    {
      id: 100,
      title: "三司母署",
      scopeRole: "root",
      intervals: [
        { start: 960, end: 993, parents: [] },
        { start: 995, end: 1082, parents: [], exit: { kind: "撤", semanticKind: "abolish" } },
      ],
      duties: [{ id: 1, label: "掌邦国财赋", start: 960, end: 1082 }],
      events: [{ id: 1, moment: 1082, time: "1082", type: "abolish", effect: "deactivate", event: "罢三司归户部" }],
    },
    {
      id: 101,
      title: "总计司",
      intervals: [{ start: 993, end: 995, parents: [] }],
      events: [],
    },
    // 分合链（201 + 202 -> 203）
    {
      id: 201,
      title: "户部勾院",
      intervals: [{ start: 960, end: 980, parents: [100], exit: { semanticKind: "merge_synth" } }],
      events: [],
    },
    {
      id: 202,
      title: "盐铁勾院",
      intervals: [{ start: 960, end: 980, parents: [100], exit: { semanticKind: "merge_synth" } }],
      events: [],
    },
    {
      id: 203,
      title: "三司都勾院",
      intervals: [{ start: 980, end: 1082, parents: [100], startAttested: true, exit: { semanticKind: "abolish" } }],
      events: [],
    },
    // 含内嵌三级子机构的下属（301 -> 302）
    {
      id: 301,
      title: "太学分署",
      intervals: [{ start: 1044, end: 1082, parents: [100], startAttested: true }],
      events: [],
    },
    {
      id: 302,
      title: "内设小学斋",
      intervals: [{ start: 1070, end: 1082, parents: [301], startAttested: true }],
      events: [],
    },
  ];

  // 4 个 1082 改隶外部太府寺 (902) 的下属
  for (let i = 0; i < 4; i += 1) {
    orgs.push({
      id: 400 + i,
      title: `改隶库务${i + 1}`,
      intervals: [
        { start: 965 + i * 3, end: 1082, parents: [100] },
        { start: 1082, end: 1160, parents: [902] },
      ],
      events: [],
    });
  }

  // 8 个不同起止年份的常规/短期下属（若全入焦会产生大量零散断点）
  const shortSpans = [
    [968, 990], [996, 1018], [1022, 1042], [1048, 1066],
    [972, 1082], [985, 1082], [1009, 1082], [1031, 1075],
  ];
  shortSpans.forEach(([s, e], idx) => {
    orgs.push({
      id: 500 + idx,
      title: `专署司局${idx + 1}`,
      intervals: [{ start: s, end: e, parents: [100], exit: { semanticKind: "abolish" } }],
      events: [],
    });
  });

  const externalParents = [
    { id: 901, title: "尚书省户部", intervals: [{ start: 1082, end: 1160, parents: [] }] },
    { id: 902, title: "太府寺", intervals: [{ start: 1082, end: 1160, parents: [901] }] },
  ];

  const links = [
    { id: 1, eventId: 10, source: 100, target: 101, moment: 993, kind: "rename", subtypeCode: 22 },
    { id: 2, eventId: 11, source: 101, target: 100, moment: 995, kind: "rename", subtypeCode: 22 },
    { id: 3, eventId: 20, source: 201, target: 203, moment: 980, kind: "merge", subtypeCode: 8 },
    { id: 4, eventId: 20, source: 202, target: 203, moment: 980, kind: "merge", subtypeCode: 8 },
  ];

  return {
    meta: { range: [960, 1160], case: { rootIds: [100, 101] } },
    orgs,
    externalParents,
    links,
  };
}

test("多下级机构默认启用原位 Focus + Context：屏蔽非焦点零散断点、同行拼排细带且零几何违规", () => {
  const raw = buildLargeHubFixture();
  const overview = prepareTrackView(raw, { width: 1200, selectedIds: new Set() });

  assert.equal(overview.tm.focusContext?.active, true);
  assert.equal(overview.tm.focusContext?.hasSubFocus, false);
  assert.equal(overview.tm.focusContext?.totalSubCount, 17);
  // 全景态下全局稳态片断点仅由母机构自身决定（960, 993, 995, 1082, 1160），不被 17 个下属零散年份切碎
  assert.ok(overview.geo.breaks.length <= 6, `expected <=6 breaks in overview, got ${overview.geo.breaks}`);
  assert.deepEqual(overview.issues, []);
  // 三级子机构 (302) 默认收折于未展开的二级父机构 (301) 细带内，顶层 Context 共 16 条直属下属
  assert.equal(overview.geo.contextLayout.items.length, 16);

  const svg = sceneToSvgString(overview.scene, {
    width: overview.width,
    height: overview.height,
    plotRight: overview.plotRight,
  });
  assert.match(svg, /tv-ctx-item/);
  assert.match(svg, /tv-ctx-inline-label/);
  assert.match(svg, /太学分署/);
  assert.match(svg, /tv-drill-pill/);
  assert.match(svg, /展开1司 ▾/);
});

test("S1 本体精读、S2 同层聚焦与 S3 原位抽屉式套盒展开（零跳页原位撑开内部下辖）", () => {
  const raw = buildLargeHubFixture();

  // 0) S1 本体精读态（focusMode = 'self'）：全部 16 条直属下属压为 ~4.5px 静默背景灰线
  const selfFoc = prepareTrackView(raw, { width: 1200, focusMode: "self", selectedIds: new Set([100]) });
  assert.equal(selfFoc.tm.focusContext?.isSelfFocus, true);
  assert.equal(selfFoc.tm.focusContext?.hasSubFocus, false);
  assert.equal(selfFoc.tm.focusContext?.isCompressed, true);
  assert.ok(selfFoc.geo.contextLayout.laneH <= 5.5, "S1 self focus must compress all subordinates to background thin strips");
  assert.deepEqual(selfFoc.issues, []);

  // 1) S2 点选户部勾院 (201)，自动闭包同层盐铁勾院 (202) 与三司都勾院 (203) 并渲染 Port-Flow 合成流带
  const focBraid = prepareTrackView(raw, { width: 1200, focusMode: "peer", selectedIds: new Set([201]) });
  assert.equal(focBraid.tm.focusContext?.hasSubFocus, true);
  for (const id of [201, 202, 203]) {
    assert.ok(
      [...focBraid.tm.lineages.values()].some((l) => l.members.includes(id)),
      `expected lineage member ${id} promoted to Focus`,
    );
  }
  assert.ok(focBraid.geo.ribbons.length >= 2, "expected merge ribbons rendered for focused braid");
  assert.ok(focBraid.geo.contextLayout.laneH <= 5.5, "expected unfocused context rows compressed to ~5px");
  assert.deepEqual(focBraid.issues, []);
  const focSvg = sceneToSvgString(focBraid.scene, {
    width: focBraid.width,
    height: focBraid.height,
    plotRight: focBraid.plotRight,
  });
  assert.match(focSvg, /tv-ctx-hover-label/);

  // 2) S2 单击太学分署条带本体 (301)：只展开 301 本身，显示 [展开 1 司 ▾] 抽屉胶囊，不越级打开内部抽屉 (302)
  const focHubChild = prepareTrackView(raw, { width: 1200, focusMode: "peer", selectedIds: new Set([301]) });
  assert.ok([...focHubChild.tm.lineages.values()].some((l) => l.members.includes(301)), "301 itself must expand in Focus");
  assert.equal(
    [...focHubChild.tm.lineages.values()].some((l) => l.members.includes(302)),
    false,
    "Grandchild 302 must stay folded until drawer is opened",
  );
  const hubChildSvg = sceneToSvgString(focHubChild.scene, {
    width: focHubChild.width,
    height: focHubChild.height,
    plotRight: focHubChild.plotRight,
  });
  assert.match(hubChildSvg, /is-focus-pill/);
  assert.match(hubChildSvg, /展开 1 司 ▾/);
  assert.deepEqual(focHubChild.issues, []);

  // 3) S3 原位抽屉展开（expandedDrawerIds = {301}）：不换根机构，301 原位撑开并在其框内画出三级子机构 302，按钮变为 [收起 1 司 ▴]
  const drawerOpen = prepareTrackView(raw, {
    width: 1200,
    focusMode: "drawer",
    expandedDrawerIds: new Set([301]),
    selectedIds: new Set([301]),
  });
  assert.equal(drawerOpen.tm.rootLineageId, 100, "Root institution must remain unchanged (no page jump)");
  assert.ok([...drawerOpen.tm.lineages.values()].some((l) => l.members.includes(301)));
  assert.ok([...drawerOpen.tm.lineages.values()].some((l) => l.members.includes(302)), "Child 302 must expand inside 301's in-place drawer");
  const drawerSvg = sceneToSvgString(drawerOpen.scene, {
    width: drawerOpen.width,
    height: drawerOpen.height,
    plotRight: drawerOpen.plotRight,
  });
  assert.match(drawerSvg, /收起 1 司 ▴/);
  assert.deepEqual(drawerOpen.issues, []);
});

test("Overview 态零双画、定年条带 100% 直写名称，且纯借父泛期无确年下属收为底部紧凑虚线名签", () => {
  const raw = buildLargeHubFixture();
  // 追加 3 个无自身确切事件、仅借用母机构 [960, 1082] 泛期（possible）的静态下属，外加 1 条涉及未聚焦下属 (201) 的母机构兼领原子操作
  for (let i = 0; i < 3; i += 1) {
    raw.orgs.push({
      id: 700 + i,
      title: `泛期附属司${i + 1}`,
      intervals: [{ start: 960, end: 1082, parents: [100], startAttested: false, startTemporalStatus: "bounded" }],
      existence: [{ start: 960, end: 1082, state: "possible" }],
      events: [],
    });
  }
  raw.atomicOperations = [{
    id: 99,
    eventId: 99,
    subtypeCode: 15,
    variant: "shared",
    entityId: 100,
    moment: 1010,
    op: "Assign",
    sourceIds: [100, 201],
    targetIds: [1],
    edgeKind: "E_D",
  }];

  const ov = prepareTrackView(raw, { width: 1200, selectedIds: new Set() });
  const focusIds = new Set(ov.tm.lineages.keys());
  const ctxIds = new Set(ov.tm.focusContext.contextItems.map((i) => i.lineageId));
  for (const id of focusIds) {
    assert.equal(ctxIds.has(id), false, `lineage ${id} must not be double-drawn in both Focus and Context`);
  }
  assert.ok(ov.geo.contextLayout.laneH >= 14.5, "Overview dated rows must preserve readable height >= 14.5px");
  const inlineLabels = ov.scene.layers.labels.filter((n) => n.attrs?.class?.includes("tv-ctx-inline-label"));
  const labeledLineages = new Set(inlineLabels.map((n) => n.attrs?.["data-lineage"]));
  assert.equal(labeledLineages.size, ov.geo.contextLayout.items.length, "Every Overview dated bar must render a visible name");
  assert.ok(inlineLabels.length >= ov.geo.contextLayout.items.length, "Multi-piece split bars should also label their secondary readable segments");
  assert.equal(ov.geo.contextLayout.broadChipBlock?.cells.length, 3, "Purely borrowed broad-period items must pack into broadChipBlock");
  assert.deepEqual(ov.issues, []);
});

test("原位聚焦舱（In-Place Focus Bay）与关闭底部冗余文字墙（showFooterNotes=false）：保持点击处上下 Context 次序，无上级关联前身原位并入点击处相邻排布", () => {
  const raw = buildLargeHubFixture();
  // 新增一个无父框前身库 601 在 1015 并入母框中部的下属 504：
  // 504 必须留在原点击位置（上方仍有 aboveLanes、下方仍有 belowLanes），且 601 被原位拉入同一 Focus Bay 与 504 紧挨相邻！
  raw.orgs.push({
    id: 601,
    title: "未具名前身库",
    intervals: [{ start: 960, end: 1015, parents: [], startAttested: false }],
    events: [],
  });
  raw.links.push({
    id: 88,
    eventId: 88,
    kind: "merge",
    semanticKind: "merge_into",
    moment: 1015,
    time: "1015",
    source: 601,
    target: 504,
    text: "并入专署司局5",
  });

  const foc = prepareTrackView(raw, {
    width: 1200,
    selectedIds: new Set([504]),
    showFooterNotes: false,
  });
  assert.deepEqual(foc.issues, []);
  const aboveCtx = foc.geo.contextLayout.items.filter((e) => e.item.placement === "above");
  const belowCtx = foc.geo.contextLayout.items.filter((e) => e.item.placement === "below");
  assert.ok(aboveCtx.length > 0 && belowCtx.length > 0, "Focused child must remain in-place at clicked position between aboveCtx and belowCtx");
  const rgRoot = foc.geo.runGeoms.find((r) => r.band.lineage.id === 100);
  const rgChild = foc.geo.runGeoms.find((r) => r.band.lineage.id === 504);
  const rgPeer = foc.geo.runGeoms.find((r) => r.band.lineage.id === 601);
  assert.ok(rgRoot && rgChild && rgPeer);
  const rootTop = Math.min(...rgRoot.pieces.map((p) => p.y));
  const rootBot = Math.max(...rgRoot.pieces.map((p) => p.y + p.h));
  const peerTop = Math.min(...rgPeer.pieces.map((p) => p.y));
  const peerBot = Math.max(...rgPeer.pieces.map((p) => p.y + p.h));
  const childTop = Math.min(...rgChild.pieces.map((p) => p.y));
  const childBot = Math.max(...rgChild.pieces.map((p) => p.y + p.h));
  const edgeGap = Math.min(Math.abs(peerTop - childBot), Math.abs(childTop - peerBot));
  assert.ok(peerTop > rootTop && peerBot < rootBot, "Unparented connected peer must be hosted inside root's in-place Focus Bay");
  assert.ok(edgeGap <= 16, `Connected peer must sit immediately adjacent to clicked child (gap=${edgeGap})`);
  assert.equal(foc.scene.layers.callouts.some((n) => n.attrs?.class?.includes("tv-callout")), false);
  assert.equal(foc.scene.layers.callouts.some((n) => n.attrs?.class?.includes("tv-event-note")), false);
});

test("B1 本体优先（showSubordinates=false）与按需辖属透视（subordinateMode='lens'）：默认零下属杂线、中等纠缠机构展开后也不炸乱麻", () => {
  // 构造类似「户部(三司分部)」的中等规模纠缠机构：仅 6 个直属下属（<=12），但带有外部跨部合成链与 1 个未载年下属
  const raw = {
    meta: { range: [960, 1082], case: { rootIds: [184] } },
    orgs: [
      {
        id: 184,
        title: "户部分部",
        scopeRole: "root",
        intervals: [{ start: 960, end: 1082, parents: [912], exit: { semanticKind: "abolish" } }],
        duties: [{ id: 1, label: "掌天下户口税赋", start: 960, end: 1082 }],
        events: [],
      },
      { id: 1, title: "户部勾院", intervals: [{ start: 960, end: 980, parents: [184] }], events: [] },
      { id: 2, title: "户部凭由司", intervals: [{ start: 960, end: 991, parents: [184] }], events: [] },
      { id: 3, title: "上供案", intervals: [{ start: 1003, end: 1082, parents: [184], startAttested: true }], events: [] },
      { id: 4, title: "衣粮案", intervals: [{ start: 1014, end: 1082, parents: [184], startAttested: true }], events: [] },
      { id: 5, title: "曲案", intervals: [{ start: 960, end: 1082, parents: [184] }], events: [] },
      { id: 6, title: "理欠司", intervals: [{ start: 985, end: 1082, parents: [184], startAttested: true }], events: [] },
      // 外部跨部合并目标与无上级前身
      { id: 70, title: "三司都勾院", intervals: [{ start: 980, end: 1082, parents: [912], startAttested: true }], events: [] },
      { id: 71, title: "三司都凭由司", intervals: [{ start: 991, end: 1082, parents: [912], startAttested: true }], events: [] },
      { id: 72, title: "东上供案", intervals: [{ start: 960, end: 1003, parents: [] }], events: [] },
      { id: 73, title: "西上供案", intervals: [{ start: 960, end: 1003, parents: [] }], events: [] },
      { id: 74, title: "仓案", intervals: [{ start: 960, end: 1014, parents: [] }], events: [] },
    ],
    externalParents: [
      { id: 912, title: "三司", intervals: [{ start: 960, end: 1082, parents: [] }] },
    ],
    links: [
      { id: 1, eventId: 101, source: 1, target: 70, moment: 980, kind: "merge", subtypeCode: 8 },
      { id: 2, eventId: 102, source: 2, target: 71, moment: 991, kind: "merge", subtypeCode: 8 },
      { id: 3, eventId: 103, source: 72, target: 3, moment: 1003, kind: "merge", subtypeCode: 8 },
      { id: 4, eventId: 103, source: 73, target: 3, moment: 1003, kind: "merge", subtypeCode: 8 },
      { id: 5, eventId: 104, source: 74, target: 4, moment: 1014, kind: "merge", subtypeCode: 8 },
    ],
  };
  const undated = [{ id: 999, title: "斗秤务(在京)" }];

  // 1) Level 0：默认纯本体（showSubordinates=false）→ 只画「户部分部」本体 + 外框「三司」，0 杂乱流带，隐去未载年下属，顶带附 [展开辖属 · 6 司 ▾]
  const selfOnly = prepareTrackView(raw, {
    width: 1200,
    showSubordinates: false,
    subordinateMode: "lens",
    undatedList: undated,
    showFooterNotes: false,
  });
  assert.equal(selfOnly.tm.focusContext?.focusMode, "self_only");
  assert.equal(selfOnly.tm.focusContext?.subordinatesHidden, true);
  assert.equal(selfOnly.tm.focusContext?.directSubCount, 6);
  assert.equal(selfOnly.tm.lineages.size, 2, "Pure Self must only keep root + external parent frame");
  assert.equal(selfOnly.scene.layers.ribbons.length, 0);
  assert.equal(selfOnly.tm.undatedSubs.length, 0, "Undated subordinates stay hidden in Pure Self mode");
  assert.deepEqual(selfOnly.issues, []);
  const selfSvg = sceneToSvgString(selfOnly.scene, {
    width: selfOnly.width,
    height: selfOnly.height,
    plotRight: selfOnly.plotRight,
  });
  assert.match(selfSvg, /tv-root-sub-toggle/);
  assert.match(selfSvg, /展开辖属 · 6 司 ▾/);

  // 2) Level 1：点击展开辖属（showSubordinates=true, subordinateMode="lens", channel="none"）→ 6 条干净水平条带（0 跨部交叉乱线、自动收起母机构职事/编制空带），顶带切换为 [收起辖属 ▴]
  const lensOv = prepareTrackView(raw, {
    width: 1200,
    channel: "none",
    showSubordinates: true,
    subordinateMode: "lens",
    undatedList: undated,
    showFooterNotes: false,
  });
  assert.equal(lensOv.tm.focusContext?.focusMode, "overview");
  assert.equal(lensOv.tm.focusContext?.subordinatesHidden, false);
  assert.equal(lensOv.geo.veins.length, 0, "Subordinate lens overview (channel='none') must hide root duty veins");
  assert.equal(lensOv.geo.capsules.length, 0, "Subordinate lens overview (channel='none') must hide root staff capsules");
  assert.equal(lensOv.geo.contextLayout.items.length, 6);
  assert.equal(lensOv.scene.layers.ribbons.length, 0, "Subordinate overview must never auto-dump cross-department spaghetti");
  assert.equal(lensOv.tm.undatedSubs.length, 1, "Undated subordinates appear once subordinates are expanded");
  assert.deepEqual(lensOv.issues, []);
  const ovSvg = sceneToSvgString(lensOv.scene, {
    width: lensOv.width,
    height: lensOv.height,
    plotRight: lensOv.plotRight,
  });
  assert.match(ovSvg, /收起辖属 ▴/);

  // 3) Level 2：单击「上供案 (3)」→ 仅展开东/西上供案 → 上供案单条分合链（不引入勾院/凭由司/仓案），0 几何违规
  const lensPeer = prepareTrackView(raw, {
    width: 1200,
    showSubordinates: true,
    subordinateMode: "lens",
    focusMode: "peer",
    selectedIds: new Set([3]),
    showFooterNotes: false,
  });
  assert.equal(lensPeer.tm.focusContext?.focusMode, "peer");
  const visibleMemberIds = new Set([...lensPeer.tm.lineages.values()].flatMap((l) => l.members));
  for (const id of [184, 3, 72, 73]) assert.ok(visibleMemberIds.has(id), `expected ${id} visible in focused peer chain`);
  for (const id of [1, 2, 70, 71, 74]) assert.equal(visibleMemberIds.has(id), false, `unrelated chain ${id} must stay collapsed`);
  assert.deepEqual(lensPeer.issues, []);
});

test("抽屉内聚焦跨部门分合子项（如三司→盐铁部抽屉→盐铁勾院）执行零截断 E_T 闭包并仅补薄父壳", () => {
  const orgs = [
    { id: 100, title: "三司", scopeRole: "root", intervals: [{ start: 960, end: 1082, parents: [] }], events: [] },
    { id: 201, title: "盐铁部", intervals: [{ start: 960, end: 1082, parents: [100] }], events: [] },
    { id: 202, title: "户部", intervals: [{ start: 960, end: 1082, parents: [100] }], events: [] },
    { id: 301, title: "盐铁勾院", intervals: [{ start: 960, end: 972, parents: [201] }, { start: 985, end: 1082, parents: [201] }], events: [] },
    { id: 302, title: "户部勾院", intervals: [{ start: 960, end: 972, parents: [202] }, { start: 985, end: 1082, parents: [202] }], events: [] },
    { id: 303, title: "盐铁、户部勾院", intervals: [{ start: 972, end: 985, parents: [100], startAttested: true }], events: [] },
  ];
  // 给盐铁部加 7 个无关案司（触发盐铁部抽屉二级全览），给户部加 3 个无关案司（验证绝不拖出户部无关案司）
  for (let i = 0; i < 7; i += 1) {
    orgs.push({ id: 400 + i, title: `盐铁杂案${i + 1}`, intervals: [{ start: 960, end: 1082, parents: [201] }], events: [] });
  }
  for (let i = 0; i < 3; i += 1) {
    orgs.push({ id: 500 + i, title: `户部杂案${i + 1}`, intervals: [{ start: 960, end: 1082, parents: [202] }], events: [] });
  }
  const raw = {
    meta: { range: [960, 1082], case: { rootIds: [100] } },
    orgs,
    externalParents: [],
    links: [
      { id: 1, eventId: 10, source: 301, target: 303, moment: 972, kind: "merge", subtypeCode: 8 },
      { id: 2, eventId: 10, source: 302, target: 303, moment: 972, kind: "merge", subtypeCode: 8 },
      { id: 3, eventId: 11, source: 303, target: 301, moment: 985, kind: "split_whole", subtypeCode: 5 },
      { id: 4, eventId: 11, source: 303, target: 302, moment: 985, kind: "split_whole", subtypeCode: 5 },
    ],
  };

  const v = prepareTrackView(raw, {
    width: 1200,
    showSubordinates: true,
    subordinateMode: "lens",
    focusMode: "drawer",
    expandedDrawerIds: new Set([201]),
    drawerSubSeedIds: new Set([301]),
    selectedIds: new Set([301]),
    showFooterNotes: false,
  });
  const drawnIds = new Set([...v.tm.lineages.values()].flatMap((l) => l.members));
  for (const mustHave of [100, 201, 202, 301, 302, 303]) {
    assert.ok(drawnIds.has(mustHave), `expected ${mustHave} in zero-truncation drawer closure`);
  }
  for (const mustHide of [400, 401, 500, 501, 502]) {
    assert.equal(drawnIds.has(mustHide), false, `unrelated sub ${mustHide} must stay collapsed`);
  }
  assert.ok(v.scene.layers.ribbons.length >= 4, `expected all 4 merge/split ribbons, got ${v.scene.layers.ribbons.length}`);
  assert.deepEqual(v.issues, []);
});

test("统一语义配色与同画布原位聚焦降格（buildInCanvasFocusRaw）：上级永为青绿框、主角永为暖米基准、参演伙伴永为浅宣纸且图例自解释", () => {
  const raw = {
    meta: { range: [960, 1082], case: { rootIds: [912], rootTitle: "三司" } },
    orgs: [
      { id: 912, title: "三司", scopeRole: "root", intervals: [{ start: 960, end: 1082, parents: [] }], events: [] },
      { id: 184, title: "户部(三司分部)", intervals: [{ start: 960, end: 1082, parents: [912] }], events: [] },
      { id: 1691, title: "盐铁部", intervals: [{ start: 960, end: 1082, parents: [912] }], events: [] },
      { id: 1692, title: "度支部", intervals: [{ start: 960, end: 1082, parents: [912] }], events: [] },
      { id: 1758, title: "户部勾院", intervals: [{ start: 960, end: 980, parents: [184] }, { start: 991, end: 1082, parents: [184] }], events: [] },
      { id: 1752, title: "盐铁勾院", intervals: [{ start: 960, end: 980, parents: [1691] }, { start: 991, end: 1082, parents: [1691] }], events: [] },
      { id: 1873, title: "三司勾院", intervals: [{ start: 980, end: 991, parents: [912], startAttested: true }], events: [] },
    ],
    externalParents: [],
    links: [
      { id: 1, eventId: 10, source: 1758, target: 1873, moment: 980, kind: "merge", subtypeCode: 8 },
      { id: 2, eventId: 10, source: 1752, target: 1873, moment: 980, kind: "merge", subtypeCode: 8 },
      { id: 3, eventId: 11, source: 1873, target: 1758, moment: 991, kind: "split_whole", subtypeCode: 5 },
      { id: 4, eventId: 11, source: 1873, target: 1752, moment: 991, kind: "split_whole", subtypeCode: 5 },
    ],
    // 同一母图内，另一分署的官职合并不应把该分署拉入当前焦点。
    staff: [81, 82, 83].map(official => ({
      id: String(official), official, org: 1691, title: "官" + official,
      intervals: [official === 83 ? { start: 1003, end: 1082 } : { start: 960, end: 1003 }],
    })),
    atomicOperations: [{
      id: "op-staff-merge", eventId: 900, subtypeCode: 9, op: "Transform", edgeKind: "E_T",
      moment: 1003, sourceIds: [81, 82], targetIds: [83], entityId: 81,
    }],
  };

  // 1) 在三司画布内原位聚焦户部(三司分部)：三司必须严格降格为青绿外部上级框（frame），绝不拖入盐铁部/度支部
  const staffView = prepareTrackView(buildInCanvasFocusRaw(raw, 1691), {
    width: 1200, showSubordinates: false, channel: "staff", subordinateMode: "lens",
  });
  assert.ok(staffView.tm.ruleEvents.some(ev => ev.code === 9 && ev.eventId === 900));
  const effHubu = buildInCanvasFocusRaw(raw, 184, "户部(三司分部)");
  const vHubu = prepareTrackView(effHubu, { width: 1200, showSubordinates: false, subordinateMode: "lens", showFooterNotes: false });
  assert.deepEqual([...vHubu.tm.lineages.keys()].sort((a, b) => a - b), [184, 912]);
  assert.equal(vHubu.tm.lineages.get(912).role, "frame", "三司 must be green external frame when focusing 户部");
  assert.equal(vHubu.tm.lineages.get(184).role, "root", "户部 must be root");
  const fillByLin = (scene) => {
    const map = new Map();
    for (const n of scene.layers.bands) {
      const lid = Number(n.attrs?.["data-lineage"]);
      const p = (n.children || []).find((c) => c.attrs?.class === "tv-fill");
      if (Number.isFinite(lid) && p?.attrs?.fill) map.set(lid, p.attrs.fill);
    }
    return map;
  };
  const hubuFills = fillByLin(vHubu.scene);
  assert.equal(hubuFills.get(912), PAL.frameL0, "Top external parent 三司 must use Song celadon frameL0");
  assert.equal(hubuFills.get(184), PAL.band, "Focus hero 户部 must use warm parchment band");
  const hubuLegendText = vHubu.scene.layers.legend.filter((n) => n.tag === "text").map((n) => n.text);
  assert.ok(hubuLegendText.includes("当前焦点") && hubuLegendText.includes("外部上级"), "Legend must explain warm hero vs green external parent");
  assert.deepEqual(vHubu.issues, []);

  // 2) 在三司画布内原位聚焦户部勾院：主角为 #e8dfd1、参演伙伴统一为 #f2ebe0、上级三司/户部/盐铁部均为青绿外框
  const effGouyuan = buildInCanvasFocusRaw(raw, 1758, "户部勾院");
  const vGouyuan = prepareTrackView(effGouyuan, { width: 1200, showSubordinates: false, subordinateMode: "lens", showFooterNotes: false });
  const gyFills = fillByLin(vGouyuan.scene);
  assert.equal(gyFills.get(912), PAL.frameL0, "L0 parent 三司 must use frameL0");
  assert.equal(gyFills.get(184), PAL.frameL1, "L1 parent 户部 must use frameL1");
  assert.equal(gyFills.get(1691), PAL.frameL1, "L1 parent 盐铁部 must use frameL1");
  assert.equal(gyFills.get(1758), PAL.band, "Hero 户部勾院 must stay PAL.band (#e8dfd1)");
  assert.equal(gyFills.get(1752), PAL.peer, "Peer 盐铁勾院 must use unified PAL.peer (#f2ebe0)");
  assert.equal(gyFills.get(1873), PAL.peer, "Peer 三司勾院 must use unified PAL.peer (#f2ebe0)");
  const gyLegendText = vGouyuan.scene.layers.legend.filter((n) => n.tag === "text").map((n) => n.text);
  assert.ok(
    gyLegendText.includes("当前焦点") && gyLegendText.includes("参演机构") && gyLegendText.includes("外部上级"),
    "Legend must show hero, peer, and external parent swatches",
  );
  assert.deepEqual(vGouyuan.issues, []);
});

test("大型枢纽无叠卡全展开总览：变化团全部置顶原生 Port-Flow、其余直属平铺展开，抽屉展开零灰线", () => {
  const raw = buildLargeHubFixture();
  // 1) 全展开总览态：不做叠卡折叠，L1 变化团（201+202->203）直接置顶画原生 Port-Flow 流带，其余全部直属平铺展示
  const ov = prepareTrackView(raw, {
    width: 1120,
    channel: "none",
    showSubordinates: true,
    subordinateMode: "lens",
    showFooterNotes: false,
  });
  assert.deepEqual(ov.issues, []);
  const clusters = ov.tm.focusContext?.overviewClusters;
  assert.ok(clusters, "Large hub in lens mode must build overviewClusters");
  assert.equal(clusters.hasExternalReceivers, false, "external-destination bucketing must be disabled");
  assert.equal(ov.tm.focusContext.isCompressed, false, "all-expanded overview must never compress siblings into 4px gray stripes");
  assert.ok(ov.geo.ribbons.length >= 2, `L1 change group 201+202->203 must render native Port-Flow directly in overview, got ${ov.geo.ribbons.length}`);

  const svgOv = sceneToSvgString(ov.scene, { width: ov.width, height: ov.height, plotRight: ov.plotRight });
  assert.doesNotMatch(svgOv, /tv-ov-cluster-card|tv-ov-receiver-frame|tv-ov-flow-ribbon/, "must NOT render opaque stacked cluster cards or external receiver corridor");
  assert.ok(
    ov.geo.contextLayout.items.length >= 12,
    `all non-topology L1 subordinates must be directly visible as flat bars, got ${ov.geo.contextLayout.items.length}`,
  );

  // 2) 单击平铺直属条带：停留在总览画布内选中并呈现「详图 ↗」入口，绝不跳走
  const sampleFlat = ov.geo.contextLayout.items[0];
  assert.ok(sampleFlat, "expected flat subordinate bars");
  const ovSel = prepareTrackView(raw, {
    width: 1120,
    channel: "none",
    showSubordinates: true,
    subordinateMode: "lens",
    focusMode: "overview",
    selectedIds: new Set([sampleFlat.item.entityId]),
    showFooterNotes: false,
  });
  assert.deepEqual(ovSel.issues, []);
  const svgOvSel = sceneToSvgString(ovSel.scene, { width: ovSel.width, height: ovSel.height, plotRight: ovSel.plotRight });
  assert.match(svgOvSel, /tv-ov-focus-pill/, "selected flat bar in overview must show inline 详图 ↗ chip");

  // 3) 打开子机构抽屉 [展开N司 ▾]（301 太学分署 → 302 内设小学斋）：保留顶部全部变化团原生 Port-Flow 与下方全部平铺条带，零灰线
  const expDrawer = prepareTrackView(raw, {
    width: 1120,
    channel: "none",
    showSubordinates: true,
    subordinateMode: "lens",
    focusMode: "drawer",
    expandedDrawerIds: new Set([301]),
    selectedIds: new Set([301]),
    showFooterNotes: false,
  });
  assert.deepEqual(expDrawer.issues, []);
  assert.equal(expDrawer.tm.focusContext.isCompressed, false, "sub-office drawer inside overview must NOT compress siblings into 4px gray stripes");
  assert.ok(expDrawer.geo.runGeoms.some((rg) => rg.band.lineage.members.includes(301)), "drawer host 301 must render as native band");
  assert.ok(expDrawer.geo.runGeoms.some((rg) => rg.band.lineage.members.includes(302)), "drawer child 302 must render inside 301");
  assert.ok(expDrawer.geo.ribbons.length >= 2, "L1 change group Port-Flow ribbons must remain visible while sub-office drawer is open");
  assert.ok(expDrawer.geo.contextLayout.items.length >= 10, "remaining flat subordinate bars must stay visible while drawer is open");
});

test("严格分层 + 抽屉内单击原位跨部流带（总览不越层拉入二级司；抽屉内单击二级司原位亮出真实父壳与并分流带，零灰线）", () => {
  const raw = buildLargeHubFixture();
  // 在三司母署(100) 下增加两个真实中层分部 310/311，以及分别隶属二者的二级勾院 320/321 与合置后直属三司的 322/323
  raw.orgs.push(
    { id: 310, title: "盐铁分部", intervals: [{ start: 960, end: 1082, parents: [100] }], events: [] },
    { id: 311, title: "度支分部", intervals: [{ start: 960, end: 1082, parents: [100] }], events: [] },
    { id: 320, title: "盐铁专勾院", intervals: [{ start: 960, end: 990, parents: [310] }], events: [] },
    { id: 321, title: "度支专勾院", intervals: [{ start: 960, end: 990, parents: [311] }], events: [] },
    { id: 322, title: "合置总勾院", intervals: [{ start: 990, end: 1040, parents: [100] }], events: [] },
    { id: 323, title: "再合都勾院", intervals: [{ start: 1040, end: 1082, parents: [100] }], events: [] },
  );
  // 给盐铁分部(310) 补 6 个无关杂案（共 7 司 > 6），确保抽屉触发二级全览与原位跨部展开
  for (let i = 0; i < 6; i += 1) {
    raw.orgs.push({ id: 330 + i, title: `盐铁杂案${i + 1}`, intervals: [{ start: 960, end: 1082, parents: [310] }], events: [] });
  }
  raw.links.push(
    { id: 901, eventId: 901, source: 320, target: 322, moment: 990, kind: "merge", subtypeCode: 8 },
    { id: 902, eventId: 901, source: 321, target: 322, moment: 990, kind: "merge", subtypeCode: 8 },
    { id: 903, eventId: 902, source: 322, target: 323, moment: 1040, kind: "reorganize", subtypeCode: 3 },
  );

  // 1) 一级总览全展开：322+323 作为纯 L1 变化团直接置顶画出，绝不越层拉入隶属 310/311 的二级勾院 320/321
  const ov = prepareTrackView(raw, {
    width: 1200,
    channel: "none",
    showSubordinates: true,
    subordinateMode: "lens",
    showFooterNotes: false,
  });
  assert.deepEqual(ov.issues, []);
  const l1VisibleIds = new Set([...ov.tm.lineages.values()].flatMap((l) => l.members));
  assert.ok(l1VisibleIds.has(322) && l1VisibleIds.has(323), "L1 change group must render its own L1 members 322/323 directly in overview");
  assert.equal(l1VisibleIds.has(320), false, "L1 overview must NEVER pull cross-layer L2 child 320 out of parent 310");
  assert.equal(l1VisibleIds.has(321), false, "L1 overview must NEVER pull cross-layer L2 child 321 out of parent 311");

  // 2) 效果 A：打开 310 抽屉并在抽屉内单击 320（盐铁专勾院）→ 停留在三司画布内原位展开 310/311 真实薄父壳 + 320/321/322/323 完整并分流带，零灰线且保留下方平铺兄弟
  const expDrawerSub = prepareTrackView(raw, {
    width: 1200,
    channel: "none",
    showSubordinates: true,
    subordinateMode: "lens",
    focusMode: "drawer",
    expandedDrawerIds: new Set([310]),
    drawerSubSeedIds: new Set([320]),
    selectedIds: new Set([320]),
    showFooterNotes: false,
  });
  assert.deepEqual(expDrawerSub.issues, []);
  assert.equal(expDrawerSub.tm.focusContext.isCompressed, false, "in-place drawer sub-click must never compress siblings into 4px gray stripes");
  const lin320 = [...expDrawerSub.tm.lineages.values()].find((l) => l.members.includes(320));
  const lin321 = [...expDrawerSub.tm.lineages.values()].find((l) => l.members.includes(321));
  const lin310 = [...expDrawerSub.tm.lineages.values()].find((l) => l.members.includes(310));
  const lin311 = [...expDrawerSub.tm.lineages.values()].find((l) => l.members.includes(311));
  assert.ok(lin310 && lin311 && lin320 && lin321, "drawer sub-click must render real parent shells 310/311 and partners 320/321");
  assert.equal(lin320.segments[0].container, lin310.id, "320 must remain nested inside its true parent 310");
  assert.equal(lin321.segments[0].container, lin311.id, "321 must remain nested inside its true parent 311");
  assert.equal(expDrawerSub.geo.contextLayout.topologyFocusBay?.isDrawerSubFocus, true, "must emit drawer-sub return header pill");
  assert.ok(expDrawerSub.geo.contextLayout.items.length >= 10, "unrelated sibling flat bars must stay visible below");
  const svgDrawerSub = sceneToSvgString(expDrawerSub.scene, {
    width: expDrawerSub.width,
    height: expDrawerSub.height,
    plotRight: expDrawerSub.plotRight,
  });
  assert.match(svgDrawerSub, /返回盐铁分部/, "must provide one-click return pill back to open department drawer");
});

test("方案 A：同父容器内可见 1 对 1 实流衔接的异机构自动错行不粘连，多分支合分叉仍保持紧凑", () => {
  const raw = {
    meta: { range: [960, 1080], case: { rootIds: [1], rootTitle: "三司", start: 960, end: 1080 } },
    orgs: [
      { id: 1, title: "三司", scopeRole: "root", intervals: [{ start: 960, end: 1080, parents: [], startAttested: true }], events: [] },
      // 1 对 1 可见实流合并（另一来源未展开）：972-980 盐铁、户部勾院 -> 980-986 三司勾院
      { id: 10, title: "盐铁、户部勾院", scopeRole: "subordinate", intervals: [{ start: 972, end: 980, parents: [1], startAttested: true }], events: [] },
      { id: 11, title: "三司勾院", scopeRole: "subordinate", intervals: [{ start: 980, end: 986, parents: [1], startAttested: true }], events: [] },
      // 2 合 1 多分支合分叉：马军 + 步军 -> 马步军
      { id: 20, title: "马军粮料院", scopeRole: "subordinate", intervals: [{ start: 980, end: 983, parents: [1] }, { start: 987, end: 1060, parents: [1] }], events: [] },
      { id: 21, title: "步军粮料院", scopeRole: "subordinate", intervals: [{ start: 980, end: 983, parents: [1] }, { start: 987, end: 1060, parents: [1] }], events: [] },
      { id: 22, title: "马步军粮料院", scopeRole: "subordinate", intervals: [{ start: 983, end: 987, parents: [1] }], events: [] },
    ],
    links: [
      { id: 100, eventId: 100, source: 10, target: 11, moment: 980, kind: "merge_synth", subtypeCode: 8 },
      { id: 101, eventId: 101, source: 20, target: 22, moment: 983, kind: "merge_synth", subtypeCode: 8 },
      { id: 102, eventId: 101, source: 21, target: 22, moment: 983, kind: "merge_synth", subtypeCode: 8 },
      { id: 103, eventId: 102, source: 22, target: 20, moment: 987, kind: "split_whole", subtypeCode: 5 },
      { id: 104, eventId: 102, source: 22, target: 21, moment: 987, kind: "split_whole", subtypeCode: 5 },
    ],
  };
  const view = prepareTrackView(raw, {
    width: 1100,
    channel: "none",
    showSubordinates: true,
    subordinateMode: "lens",
    focusMode: "overview",
    showFooterNotes: false,
  });
  assert.deepEqual(view.issues, []);
  const pieceOf = (eid) => view.geo.runGeoms.find((r) => r.band.lineage.members.includes(eid))?.pieces[0];
  const yOf = (eid) => pieceOf(eid)?.y;
  const centerYOf = (eid) => {
    const p = pieceOf(eid);
    return p ? p.y + p.h / 2 : NaN;
  };
  assert.ok(Math.abs(yOf(10) - yOf(11)) > 8, "1-to-1 visible merge_synth pair (10 -> 11) must be placed on separate lanes");
  // Multi-branch 2-into-1 fork (20 + 21 -> 22) should still pack compactly into 2 centered rows
  const rowCentersFork = new Set([Math.round(centerYOf(20)), Math.round(centerYOf(21)), Math.round(centerYOf(22))]);
  assert.equal(rowCentersFork.size, 2, "2-into-1 multi-branch fork should stay compact in 2 rows");
});

test("关联演变机构的下属绝不越权在单体或母机构 overview 默认展开（无论其是下属分立还是外部后继）", () => {
  const raw = {
    meta: { range: [960, 1127], case: { rootIds: [1, 2], rootTitle: "总署", start: 960, end: 1127 } },
    orgs: [
      {
        id: 1,
        title: "总署",
        scopeRole: "root",
        intervals: [{ start: 960, end: 993, parents: [] }, { start: 1003, end: 1082, parents: [] }],
        events: [],
      },
      {
        id: 2,
        title: "总计署",
        intervals: [{ start: 993, end: 995, parents: [] }],
        events: [],
      },
      // 下属分署 10/11：既曾隶属总署，又与总计署存在整体拆分演变边，且 10 自己下辖 3 个二级子司 101/102/103
      {
        id: 10,
        title: "甲分部",
        scopeRole: "subordinate",
        intervals: [
          { start: 960, end: 993, parents: [1] },
          { start: 995, end: 1003, parents: [] },
          { start: 1003, end: 1082, parents: [1] },
        ],
        events: [],
      },
      {
        id: 11,
        title: "乙分部",
        scopeRole: "subordinate",
        intervals: [
          { start: 960, end: 993, parents: [1] },
          { start: 995, end: 1003, parents: [] },
          { start: 1003, end: 1082, parents: [1] },
        ],
        events: [],
      },
      { id: 101, title: "甲部一案", scopeRole: "subordinate", intervals: [{ start: 960, end: 1082, parents: [10] }], events: [] },
      { id: 102, title: "甲部二案", scopeRole: "subordinate", intervals: [{ start: 960, end: 1082, parents: [10] }], events: [] },
      { id: 103, title: "甲部三案", scopeRole: "subordinate", intervals: [{ start: 960, end: 1082, parents: [10] }], events: [] },
      // 外部改置后继 20（非总署下属）及其下属 201
      { id: 20, title: "新置省部", intervals: [{ start: 1082, end: 1127, parents: [] }], events: [] },
      { id: 201, title: "新置省部属司", intervals: [{ start: 1082, end: 1127, parents: [20] }], events: [] },
    ],
    links: [
      { id: 1, eventId: 1, source: 1, target: 2, moment: 993, kind: "rename", subtypeCode: 22 },
      { id: 2, eventId: 2, source: 2, target: 10, moment: 995, kind: "split_whole", subtypeCode: 5 },
      { id: 3, eventId: 2, source: 2, target: 11, moment: 995, kind: "split_whole", subtypeCode: 5 },
      { id: 4, eventId: 3, source: 1, target: 20, moment: 1082, kind: "reorganize", subtypeCode: 3 },
    ],
  };

  // 1) 单体模式（showSubordinates = false）：10/11 与 20 作为自身 1 跳演变伙伴可见，但它们的下属 101/102/103/201 绝不出现
  const selfView = prepareTrackView(raw, {
    width: 1200,
    showSubordinates: false,
    subordinateMode: "lens",
    showFooterNotes: false,
  });
  assert.deepEqual(selfView.issues, []);
  const selfRendered = new Set([...selfView.tm.lineages.values()].flatMap((l) => l.members));
  assert.equal(selfRendered.has(10), true);
  assert.equal(selfRendered.has(20), true);
  for (const hiddenId of [101, 102, 103, 201]) {
    assert.equal(selfRendered.has(hiddenId), false, `level-0 self view must not render evolved partner child ${hiddenId}`);
  }

  // 2) 辖属总览（showSubordinates = true, focusMode = overview）：
  //    甲分部 (10) 必须保留为可折叠抽屉（展开 3 司），其下属 101/102/103 绝不被提级默认展开；外部后继下属 201 绝不出现
  const ovView = prepareTrackView(raw, {
    width: 1200,
    showSubordinates: true,
    subordinateMode: "lens",
    focusMode: "overview",
    showFooterNotes: false,
  });
  assert.deepEqual(ovView.issues, []);
  const badge10 = [...ovView.tm.focusContext.drillBadgesByLin.values()].find((b) => b.entityId === 10);
  assert.ok(badge10, "甲分部 must expose a collapsible drawer badge in overview");
  assert.equal(badge10.count, 3);
  assert.equal(badge10.expanded, false);
  assert.equal(ovView.tm.selfTrunkIds.has(badge10.lineageId), false, "subordinate 甲分部 must not be absorbed into selfTrunkIds");
  const ovLinMembers = new Set([...ovView.tm.lineages.values()].flatMap((l) => l.members));
  const ovCtxItems = ovView.geo.contextLayout?.items || [];
  const ovCtxIds = new Set(ovCtxItems.flatMap((entry) => entry.item?.members || [entry.item?.entityId]));
  assert.equal(ovLinMembers.has(10) || ovCtxIds.has(10), true, "甲分部 (10) must be visible in overview");
  for (const hiddenId of [101, 102, 103, 201]) {
    assert.equal(ovLinMembers.has(hiddenId), false, `overview lineages must keep grandchild/successor-child ${hiddenId} folded`);
    assert.equal(ovCtxIds.has(hiddenId), false, `overview context items must keep grandchild/successor-child ${hiddenId} folded`);
  }
  const ovSvg = sceneToSvgString(ovView.scene, {
    width: ovView.width,
    height: ovView.height,
    plotRight: ovView.plotRight,
  });
  assert.match(ovSvg, /甲分部/);
  assert.match(ovSvg, /展开\s*3\s*司 ▾/);
  assert.doesNotMatch(ovSvg, /甲部一案|甲部二案|甲部三案|新置省部属司/);

  // 3) 显式点开甲分部抽屉（expandedDrawerIds = {10}）：101/102/103 按需在抽屉内展开，外部后继下属 201 仍不出现
  const openDrawer = prepareTrackView(raw, {
    width: 1200,
    showSubordinates: true,
    subordinateMode: "lens",
    expandedDrawerIds: new Set([10]),
    showFooterNotes: false,
  });
  assert.deepEqual(openDrawer.issues, []);
  const openRendered = new Set([...openDrawer.tm.lineages.values()].flatMap((l) => l.members));
  for (const id of [101, 102, 103]) {
    assert.equal(openRendered.has(id), true, `opening 甲分部 drawer must reveal child ${id}`);
  }
  assert.equal(openRendered.has(201), false, "external successor child 201 must still stay hidden");
});

test("母机构含罢废复设空档时：无变化常设司不误入阶段耦合变化群，且空档期合分机构与母框内伙伴保持水平对齐", () => {
  const raw = {
    meta: { range: [960, 1082], case: { rootIds: [1, 2], rootTitle: "三司", start: 960, end: 1082 } },
    orgs: [
      {
        id: 1,
        title: "三司",
        scopeRole: "root",
        intervals: [
          { start: 960, end: 983.2, parents: [] },
          { start: 993.4, end: 993.8, parents: [] },
          { start: 1003.5, end: 1082, parents: [] },
        ],
        events: [],
      },
      { id: 2, title: "总计司", intervals: [{ start: 993.8, end: 994.9, parents: [] }], events: [] },
      // 真正跨 993.8 内部改名缝互补交替的阶段耦合分部（10/11 <-> 12/13）
      { id: 10, title: "盐铁部", scopeRole: "subordinate", intervals: [{ start: 960, end: 983.2, parents: [1] }, { start: 993.4, end: 993.8, parents: [1] }, { start: 1003.5, end: 1082, parents: [1] }], events: [] },
      { id: 11, title: "度支部", scopeRole: "subordinate", intervals: [{ start: 960, end: 983.2, parents: [1] }, { start: 993.4, end: 993.8, parents: [1] }, { start: 1003.5, end: 1082, parents: [1] }], events: [] },
      { id: 12, title: "左计司", scopeRole: "subordinate", intervals: [{ start: 993.8, end: 994.9, parents: [2] }], events: [] },
      { id: 13, title: "右计司", scopeRole: "subordinate", intervals: [{ start: 993.8, end: 994.9, parents: [2] }], events: [] },
      // 独立演变家族：粮料院 -> 马军/步军，并在 983.0-989.0（横跨三司 983.2-993.4 罢废空档）合为马步军粮料院
      { id: 20, title: "马军粮料院", scopeRole: "subordinate", intervals: [{ start: 980, end: 983.0, parents: [1] }, { start: 993.4, end: 994.9, parents: [1] }, { start: 1003.5, end: 1082, parents: [1] }], events: [] },
      { id: 21, title: "步军粮料院", scopeRole: "subordinate", intervals: [{ start: 980, end: 983.0, parents: [1] }, { start: 993.4, end: 994.9, parents: [1] }, { start: 1003.5, end: 1082, parents: [1] }], events: [] },
      { id: 22, title: "马步军粮料院", scopeRole: "subordinate", intervals: [{ start: 983.0, end: 983.2, parents: [1] }, { start: 983.2, end: 989.0, parents: [] }], events: [] },
      // 无结构演变的常设下属（跨 993.8 连续续存）
      { id: 30, title: "布库", scopeRole: "subordinate", intervals: [{ start: 960, end: 983.2, parents: [1] }, { start: 993.4, end: 994.9, parents: [1] }, { start: 1003.5, end: 1082, parents: [1] }], events: [] },
      { id: 31, title: "祗候库", scopeRole: "subordinate", intervals: [{ start: 960, end: 983.2, parents: [1] }, { start: 993.4, end: 994.9, parents: [1] }, { start: 1003.5, end: 1082, parents: [1] }], events: [] },
    ],
    links: [
      { id: 1, eventId: 1, source: 1, target: 2, moment: 993.8, kind: "rename", subtypeCode: 22 },
      { id: 2, eventId: 2, source: 20, target: 22, moment: 983.0, kind: "merge_synth", subtypeCode: 8 },
      { id: 3, eventId: 2, source: 21, target: 22, moment: 983.0, kind: "merge_synth", subtypeCode: 8 },
    ],
  };

  const view = prepareTrackView(raw, {
    width: 1200,
    channel: "none",
    showSubordinates: true,
    subordinateMode: "lens",
    focusMode: "overview",
    showFooterNotes: false,
  });
  assert.deepEqual(view.issues, []);

  // 1) 无变化常设机构布库(30)/祗候库(31)绝不误入顶部变化群，留在下方平铺上下文区
  const cg = view.tm.focusContext.changeGroupKeyByLin;
  assert.equal(cg.has(30), false, "steady 布库 must not be captured into stage-coupled change group");
  assert.equal(cg.has(31), false, "steady 祗候库 must not be captured into stage-coupled change group");
  // 2) 阶段耦合群 (10/11/12/13) 与粮料院变化群 (20/21/22) 分别归属独立变化群
  assert.equal(cg.get(10), cg.get(12));
  assert.notEqual(cg.get(20), cg.get(10), "independent 粮料院 group must be separate from stage-coupled group");
  assert.equal(cg.get(20), cg.get(21));
  assert.equal(cg.get(20), cg.get(22));
  // 3) 马步军粮料院(22)在三司空档期 (983.2-989.0) 的自由段必须与母框内衔接段同高水平延续，绝不飞升至画布顶端
  const run22 = view.geo.runGeoms.find((r) => r.band.lineage.members.includes(22));
  assert.ok(run22 && run22.pieces.length >= 2);
  const innerY = run22.pieces.find((p) => p.seg?.container != null)?.y;
  const gapY = run22.pieces.find((p) => p.seg?.container == null)?.y;
  assert.ok(Number.isFinite(innerY) && Number.isFinite(gapY));
  assert.ok(Math.abs(gapY - innerY) <= 1, `gap segment y=${gapY} must stay horizontally aligned with nested y=${innerY}`);
});
