import test from "node:test";
import assert from "node:assert/strict";
import {
  LAYER_THRESHOLDS,
  buildClusterActiveWarp,
  buildLayeredClusters,
  buildLayeredTimeMapping,
  decideInitialLayer,
  extractRootGovernancePhases,
  externalAffiliationSignature,
  layoutExpandedCluster,
} from "../../src/institution_evolution/layered_clusters.js";
import { measureLayeredView, renderBreadcrumbBar } from "../../src/institution_evolution/layered_renderer.js";
import { packRootStripRuns } from "../../src/institution_evolution/renderer.js";
import {
  buildBiArcEdgeSegment,
  computeBiArcParams,
  concentricBendControlX,
  endsWithReorganize,
  hasExplicitStartMark,
  splitPossiblePixelRanges,
} from "../../src/institution_evolution/evolution_encoding.js";
import { distribute, warpAt } from "../../src/institution_evolution/time_warp.js";

const mkOrg = (id, title, intervals, extra = {}) => ({
  id,
  title,
  entityType: "机构",
  scopeRole: extra.scopeRole ?? "descendant",
  hierarchyDepth: extra.hierarchyDepth ?? 1,
  intervals: intervals.map(([start, end, parents = [1], exit = null]) => ({
    start,
    end,
    parents,
    exit,
    startLabel: `${Math.floor(start)}年`,
    endLabel: `${Math.floor(end)}年`,
  })),
  events: extra.events || [],
  existence: extra.existence || [],
  undated: Boolean(extra.undated),
  ...(extra.externalAffiliations ? { externalAffiliations: extra.externalAffiliations } : {}),
});

const mkModel = (orgs, links = [], extra = {}) => ({
  meta: {
    range: extra.range || [960, 1280],
    case: { rootIds: [1], rootIdentityIds: extra.rootIdentityIds || [1], rootTitle: "甲司" },
    scope: { rootIdentityEvidence: extra.rootIdentityEvidence || [] },
  },
  orgs,
  links,
  externalParents: extra.externalParents || [],
  orgById: new Map(orgs.map((o) => [o.id, o])),
  staffByOrg: extra.staffByOrg || new Map(),
});

// ── 1. 入口默认层级门槛判定 ──
test("入口层级门槛严格遵守直属规模、去向轨数与预估高度三段规则", () => {
  assert.equal(decideInitialLayer({ datedDirectCount: 0, trackCount: 0, estimatedFullHeight: 200 }), "detail");
  assert.equal(decideInitialLayer({ datedDirectCount: 5, trackCount: 3, estimatedFullHeight: 720 }), "detail");
  assert.equal(decideInitialLayer({ datedDirectCount: 5, trackCount: 2, estimatedFullHeight: 721 }), "macro");
  assert.equal(decideInitialLayer({ datedDirectCount: 10, trackCount: 3, estimatedFullHeight: 760 }), "detail");
  assert.equal(decideInitialLayer({ datedDirectCount: 10, trackCount: 4, estimatedFullHeight: 600 }), "macro");
  assert.equal(decideInitialLayer({ datedDirectCount: 15, trackCount: 2, estimatedFullHeight: 761 }), "macro");
  assert.equal(decideInitialLayer({ datedDirectCount: 16, trackCount: 0, estimatedFullHeight: 500 }), "macro");
});

// ── 2. 根机构多阶段自动提取（无机构硬编码） ──
test("extractRootGovernancePhases 自动提取任意根机构的改置、改名、罢废与复置空档", () => {
  const rootA = mkOrg(1, "甲司", [[960, 993.8, []], [995, 1082.4, [], { kind: "终止", to: [{ id: 90, title: "户部" }] }]], {
    scopeRole: "root",
    hierarchyDepth: 0,
    events: [
      { id: 101, moment: 983.2, type: "reorganize", effect: "attest", time: "太平兴国八年三月", event: "分置三使，本司仍总三部" },
      { id: 102, moment: 993.8, type: "rename", effect: "deactivate", time: "淳化四年十月", event: "改为乙司" },
      { id: 103, moment: 995, type: "rename", effect: "activate", time: "淳化五年十二月", event: "复称甲司" },
      { id: 104, moment: 1003, type: "reorganize", effect: "attest", time: "咸平六年", event: "三部重合" },
      { id: 105, moment: 1082.4, type: "abolish", effect: "deactivate", time: "元丰五年五月", event: "罢甲司，职事归户部" },
    ],
  });
  const rootB = mkOrg(2, "乙司", [[993.8, 995, []]], {
    scopeRole: "root",
    hierarchyDepth: 0,
    events: [{ id: 201, moment: 993.8, type: "rename", effect: "activate", time: "淳化四年十月", event: "由甲司改名" }],
  });
  const model = mkModel([rootA, rootB], [], {
    range: [960, 1083],
    rootIdentityIds: [1, 2],
    rootIdentityEvidence: [
      { relationId: 501, source: 1, target: 2, moment: 993.8 },
      { relationId: 502, source: 2, target: 1, moment: 995 },
    ],
  });
  const gov = extractRootGovernancePhases(model, [rootA, rootB], [960, 1083]);
  assert.deepEqual(
    gov.segments.map((s) => [s.orgTitle, s.boundaryKind, s.label, s.endAbolished]),
    [
      ["甲司", "start", "甲司", false],
      ["甲司", "reorganize", "分置三使", false],
      ["乙司", "rename", "乙司", false],
      ["甲司", "rename", "甲司", false],
      ["甲司", "reorganize", "三部重合", true],
    ],
  );
  assert.equal(gov.terminalExit?.to[0]?.title, "户部");
});

// ── 3. 严格外部归属去向分簇：单机构不堆叠、多跳区分、同刻并列用顿号、不拼假框 ──
test("buildLayeredClusters 严格按外部去向序列聚类，单机构保持普通条带，>=2 才聚为堆叠簇", () => {
  const root = mkOrg(1, "甲司", [[960, 1082, []]], { scopeRole: "root", hierarchyDepth: 0 });
  const orgs = [
    root,
    // 仅隶属甲司（3 个）
    mkOrg(10, "直属甲", [[960, 1082]]),
    mkOrg(11, "直属乙", [[970, 1050]]),
    mkOrg(12, "直属丙", [[990, 1082]]),
    // 同去向 太府寺（2 个 -> stacked_cluster）
    mkOrg(20, "库甲", [[960, 1082]], {
      externalAffiliations: [{ parentId: 608, parentTitle: "太府寺", start: 1082, phase: "post_exit", time: "1082年", relationIds: [1] }],
    }),
    mkOrg(21, "库乙", [[960, 1082]], {
      externalAffiliations: [{ parentId: 608, parentTitle: "太府寺", start: 1082, phase: "post_exit", time: "1082年", relationIds: [2] }],
    }),
    // 单一机构独有去向 军器监（1 个 -> single_ribbon，绝不堆叠）
    mkOrg(30, "弓弩院", [[976, 1077]], {
      externalAffiliations: [{ parentId: 532, parentTitle: "军器监", start: 1077, phase: "post_exit", time: "1077年", relationIds: [3] }],
    }),
    // 多跳去向 提举司 -> 将作监（2 个 -> stacked_cluster）
    mkOrg(40, "场甲", [[960, 1005]], {
      externalAffiliations: [
        { parentId: 227, parentTitle: "提举库务司", start: 1005, phase: "post_exit", time: "1005年", relationIds: [4] },
        { parentId: 1999, parentTitle: "将作监", start: 1082, phase: "post_exit", time: "1082年", relationIds: [5] },
      ],
    }),
    mkOrg(41, "场乙", [[960, 1005]], {
      externalAffiliations: [
        { parentId: 227, parentTitle: "提举库务司", start: 1005, phase: "post_exit", time: "1005年", relationIds: [6] },
        { parentId: 1999, parentTitle: "将作监", start: 1082, phase: "post_exit", time: "1082年", relationIds: [7] },
      ],
    }),
    // 同时刻双外部上级用顿号（不伪造先后箭头）
    mkOrg(50, "左藏库", [[960, 1016]], {
      externalAffiliations: [
        { parentId: 608, parentTitle: "太府寺", start: 1082, phase: "post_exit", time: "1082年", relationIds: [8] },
        { parentId: 1368, parentTitle: "尚书省户部", start: 1082, phase: "post_exit", time: "1082年", relationIds: [9] },
      ],
    }),
    // 未定年机构独立保管，不伪造起止
    {
      id: 60,
      title: "未定年库",
      entityType: "机构",
      scopeRole: "descendant",
      hierarchyDepth: 1,
      undated: true,
      intervals: [{ start: 960, end: 1083, parents: [], displayParents: [1], displayOnly: true }],
      events: [],
    },
  ];
  const model = mkModel(orgs, [], {
    range: [960, 1083],
    externalParents: [
      { id: 608, title: "太府寺", spans: [{ start: 960, end: 1083 }] },
      { id: 532, title: "军器监", spans: [{ start: 960, end: 1083 }] },
      { id: 227, title: "提举库务司", spans: [{ start: 1005, end: 1083 }] },
      { id: 1999, title: "将作监", spans: [{ start: 960, end: 1083 }] },
      { id: 1368, title: "尚书省户部", spans: [{ start: 960, end: 1083 }] },
    ],
  });
  const parentOf = (org) => (org.id === 1 ? null : root);
  const res = buildLayeredClusters(model, { rootIds: [1], parentOf, range: [960, 1083], rootTitle: "甲司" });

  assert.equal(res.datedDirectCount, 9);
  assert.equal(res.undatedDirect.length, 1);
  assert.equal(res.defaultLayer, "macro", "9 个直属但有 4 条外部去向轨（>3）应进入第 1 层宏观");
  assert.equal(res.trackByKey.get("ext:532").kind, "single_ribbon");
  assert.equal(res.trackByKey.get("ext:608").kind, "stacked_cluster");
  assert.equal(res.trackByKey.get("ext:608").count, 2);
  assert.equal(res.trackByKey.get("ext:227>1999").label, "提举库务司 → 将作监");
  assert.equal(res.trackByKey.get("ext:608>1368").label, "太府寺、尚书省户部");
  assert.equal(res.trackByKey.get("ext:608>1368").kind, "single_ribbon");
  // 同刻并列「太府寺、尚书省户部」锚定到共享度更高的「太府寺」套框，绝不裂出多余假框或错判中段套框
  assert.deepEqual(res.externalSleeves.map((s) => s.title).sort(), ["军器监", "太府寺", "将作监"].sort());
  assert.deepEqual(res.midSleeves.map((s) => s.title), ["提举库务司"]);
  assert.deepEqual(res.trackByKey.get("ext:608>1368").finalStageTitles, ["太府寺", "尚书省户部"]);
});

// ── 4. 转入前旧上级（pre_entry）区分语义 ──
test("仅含迁入前旧上级（pre_entry）的轨迹标为源自某机构而非迁出系", () => {
  const org = mkOrg(10, "祗候库", [[1082, 1280]], {
    externalAffiliations: [{ parentId: 406, parentTitle: "三司", start: 960, phase: "pre_entry", time: "宋初", relationIds: [1] }],
  });
  const sig = externalAffiliationSignature(org, mkModel([org]), new Set([1, 10]), { rootTitle: "太府寺" });
  assert.equal(sig.label, "源自三司");
  assert.equal(sig.isPreEntry, true);
});

// ── 5. 超过 12 条外部去向轨时的无假框兜底（前 10 实框 + 其他去向 ×N） ──
test("超过 12 条外部去向轨时仅保留前 10 大真实外部套框，其余零星去向收进无假框的「其他去向」尾簇", () => {
  const root = mkOrg(1, "枢纽司", [[960, 1280, []]], { scopeRole: "root", hierarchyDepth: 0 });
  const orgs = [root];
  let nextId = 10;
  // 生成 14 条不同外部去向轨：前 10 条各 2 个机构，后 4 条各 1 个机构
  for (let i = 1; i <= 14; i += 1) {
    const extId = 1000 + i;
    const count = i <= 10 ? 2 : 1;
    for (let k = 0; k < count; k += 1) {
      orgs.push(mkOrg(nextId++, `属司${i}-${k}`, [[960, 1082]], {
        externalAffiliations: [{ parentId: extId, parentTitle: `外司${i}`, start: 1082, phase: "post_exit", time: "1082年", relationIds: [] }],
      }));
    }
  }
  const model = mkModel(orgs, [], { range: [960, 1280] });
  const res = buildLayeredClusters(model, { rootIds: [1], parentOf: (o) => (o.id === 1 ? null : root), range: [960, 1280], rootTitle: "枢纽司" });
  assert.equal(res.externalTrackCount, 14);
  assert.equal(res.externalSleeves.length, LAYER_THRESHOLDS.TOP_EXTERNAL_SLEEVES);
  const tail = res.trackByKey.get("ext:other");
  assert.ok(tail);
  assert.equal(tail.isTailOverflow, true);
  assert.equal(tail.label, "其他去向");
  assert.equal(tail.count, 4);
  assert.equal(tail.kind, "stacked_cluster");
  // 外部套框列表不含「其他去向」假框
  assert.equal(res.externalSleeves.some((s) => s.title === "其他去向"), false);
});

// ── 6. 第 2 层原地一次展开：零二次折叠、演变链邻接、短命打包、活跃期拉伸 ──
test("layoutExpandedCluster 原位一次展开全部 28 个成员（零二次折叠），演变链邻接且短命条带水平打包", () => {
  const root = mkOrg(1, "甲司", [[960, 1082, []]], { scopeRole: "root", hierarchyDepth: 0 });
  const orgs = [root];
  // 演变链 4 个：10 -> 11 & 12（分设），11 & 12 -> 13（合并）
  orgs.push(mkOrg(10, "粮料院", [[960, 980]]));
  orgs.push(mkOrg(11, "马军粮料院", [[980, 1079]]));
  orgs.push(mkOrg(12, "步军粮料院", [[980, 1079]]));
  orgs.push(mkOrg(13, "诸军粮料院", [[1079, 1082]]));
  // 6 个互不重叠短命机构（可打包到更少行）
  for (let i = 0; i < 6; i += 1) {
    orgs.push(mkOrg(20 + i, `短司${i}`, [[965 + i * 18, 975 + i * 18]]));
  }
  // 18 个贯穿全期的常规机构
  for (let i = 0; i < 18; i += 1) {
    orgs.push(mkOrg(40 + i, `常司${i}`, [[960, 1082]]));
  }
  const links = [
    { source: 10, target: 11, moment: 980, kind: "split" },
    { source: 10, target: 12, moment: 980, kind: "split" },
    { source: 11, target: 13, moment: 1079, kind: "merge" },
    { source: 12, target: 13, moment: 1079, kind: "merge" },
  ];
  const model = mkModel(orgs, links, { range: [960, 1280] });
  const clusters = buildLayeredClusters(model, { rootIds: [1], parentOf: (o) => (o.id === 1 ? null : root), range: [960, 1280], rootTitle: "甲司" });
  const cluster = clusters.trackByKey.get("root:only");
  assert.equal(cluster.count, 28);

  const x = (m) => 40 + ((m - 960) / 320) * 1200;
  const layout = layoutExpandedCluster(cluster, model, x);
  // 零二次折叠：全部 28 个成员均获得明确排布位置
  assert.equal(layout.itemPosById.size, 28);
  assert.equal(layout.chainGroups.length, 1);
  assert.equal(layout.chainGroups[0].memberIds.length, 4);
  // 6 个短命机构成功水平打包，总行数显著少于 28 行
  assert.ok(layout.rows.length < 26, `expected packed rows < 26, got ${layout.rows.length}`);

  // 活跃期（960–1082 在 960–1280 全窗中仅占 38%）自动拉伸至接近 77%
  const warp = buildClusterActiveWarp(cluster, model, [960, 1280], 1200, distribute);
  assert.ok(warp, "expected active-period warp");
  assert.equal(warp.fr[0], 0);
  assert.equal(warp.fr.at(-1), 1);
  const idx1082 = warp.years.findIndex((y) => y >= 1082);
  assert.ok(idx1082 > 0 && warp.fr[idx1082] > 0.65, `active window should get majority width, got ${warp.fr[idx1082]}`);
});

// ── 7. 顶部面包屑导航 DOM 与纯几何测量 ──
test("renderBreadcrumbBar 按第 1/2/3 层正确渲染与隐显，点击上游面包屑触发精确回调", () => {
  class FakeEl {
    constructor(tag) {
      this.tagName = tag;
      this.className = "";
      this.textContent = "";
      this.hidden = false;
      this.attrs = {};
      this.children = [];
      this.listeners = {};
      this.ownerDocument = { createElement: (t) => new FakeEl(t) };
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    appendChild(c) { this.children.push(c); return c; }
    replaceChildren(...items) { this.children = [...items]; }
    addEventListener(type, fn) { this.listeners[type] = fn; }
    click() { this.listeners.click?.({ stopPropagation() {} }); }
    findAll(cls) {
      const hits = [];
      const walk = (n) => {
        if ((n.className || "").split(/\s+/).includes(cls)) hits.push(n);
        for (const c of n.children) walk(c);
      };
      walk(this);
      return hits;
    }
  }

  const host = new FakeEl("nav");
  // 普通小机构直入第 3 层（无上游面包屑）：自动隐藏
  renderBreadcrumbBar({ container: host, layer: "detail", rootTitle: "左藏库", breadcrumbTrail: [] });
  assert.equal(host.hidden, true);

  // 从三司 -> 太府寺系 钻入左藏库第 3 层：显示完整路径且两级祖先均可点返回
  const returns = [];
  renderBreadcrumbBar({
    container: host,
    layer: "detail",
    rootTitle: "左藏库",
    breadcrumbTrail: [{ entityId: 406, title: "三司", directCount: 53, expandedClusterKey: "ext:608", expandedClusterLabel: "太府寺系（×5）" }],
    onReturnCrumb: (idx, key) => returns.push([idx, key]),
  });
  assert.equal(host.hidden, false);
  const buttons = host.findAll("evo-crumb-btn");
  assert.equal(buttons.length, 2);
  buttons[0].click(); // 点「← 三司（53 直属）」回到第 1 层
  buttons[1].click(); // 点「太府寺系（×5）」回到第 2 层展开态
  assert.deepEqual(returns, [[0, null], [0, "ext:608"]]);

  // 第 2 层测量结果高度严格大于第 1 层，且不触碰任何 DOM
  const root = mkOrg(1, "甲司", [[960, 1082, []]], { scopeRole: "root", hierarchyDepth: 0 });
  const members = Array.from({ length: 18 }, (_, i) => mkOrg(10 + i, `属机构${i}`, [[960, 1082]]));
  const model = mkModel([root, ...members], [], { range: [960, 1083] });
  const cm = buildLayeredClusters(model, { rootIds: [1], parentOf: (o) => (o.id === 1 ? null : root), range: [960, 1083], rootTitle: "甲司" });
  const x = (m) => 36 + ((m - 960) / 123) * 1200;
  const macroGeo = measureLayeredView({ model, clusterModel: cm, expandedClusterKey: null, x, plotLeft: 36, plotRight: 1236, width: 1260 });
  const expandedGeo = measureLayeredView({ model, clusterModel: cm, expandedClusterKey: "root:only", x, plotLeft: 36, plotRight: 1236, width: 1260 });
  assert.ok(expandedGeo.height > macroGeo.height + 300, `expanded (${expandedGeo.height}) should be much taller than macro (${macroGeo.height})`);
});

// ── 8. 右侧独立去向区时间延展、套框零重叠与 1280 根行内套框几何校验 ──
test("buildLayeredTimeMapping 与 measureLayeredView 保证右侧独立套框零重叠且短阶段保留可读宽度", () => {
  const rootA = mkOrg(1, "甲司", [[960, 993.8, []], [995, 1082.4, []]], {
    scopeRole: "root",
    hierarchyDepth: 0,
    events: [
      { id: 1, moment: 983.2, type: "reorganize", effect: "attest", time: "983年", event: "分置三使" },
      { id: 2, moment: 1082.4, type: "abolish", effect: "deactivate", time: "1082年", event: "罢甲司" },
    ],
  });
  const rootB = mkOrg(2, "乙司", [[993.8, 995, []]], { scopeRole: "root", hierarchyDepth: 0 });
  const orgs = [
    rootA,
    rootB,
    mkOrg(10, "直属甲", [[960, 1082]]),
    mkOrg(11, "直属乙", [[960, 1082]]),
    mkOrg(20, "外甲1", [[960, 1082]], { externalAffiliations: [{ parentId: 532, parentTitle: "军器监", start: 1077, phase: "post_exit", time: "1077年", relationIds: [] }] }),
    mkOrg(21, "外甲2", [[960, 1005]], {
      externalAffiliations: [
        { parentId: 227, parentTitle: "提举司", start: 1005, phase: "post_exit", time: "1005年", relationIds: [] },
        { parentId: 532, parentTitle: "军器监", start: 1082, phase: "post_exit", time: "1082年", relationIds: [] },
      ],
    }),
    mkOrg(22, "外乙1", [[960, 1082]], { externalAffiliations: [{ parentId: 608, parentTitle: "太府寺", start: 1082, phase: "post_exit", time: "1082年", relationIds: [] }] }),
    mkOrg(23, "外乙2", [[960, 1082]], { externalAffiliations: [{ parentId: 608, parentTitle: "太府寺", start: 1082, phase: "post_exit", time: "1082年", relationIds: [] }] }),
  ];
  const model = mkModel(orgs, [], { range: [960, 1083], rootIdentityIds: [1, 2] });
  const parentOf = (o) => (o.id <= 2 ? null : rootA);
  const cm = buildLayeredClusters(model, { rootIds: [1, 2], parentOf, range: [960, 1083], rootTitle: "甲司" });
  const rootPhases = extractRootGovernancePhases(model, [rootA, rootB], [960, 1083]);
  const mapping = buildLayeredTimeMapping({
    clusterModel: cm,
    rootPhases,
    baseRange: [960, 1083],
    available: 1300,
    distributeFn: distribute,
  });
  assert.equal(mapping.hasRightDestZone, true);
  assert.deepEqual(mapping.displayRange, [960, 1280]);
  assert.ok(mapping.warp, "should build nonlinear warp for root era + right destination zone");
  const x = (m) => 36 + warpAt(mapping.warp, m) * 1300;
  // 短暂改名期（993.8–995）至少保留 >= 40px 宽度，避免顶部年份与阶段名重叠
  assert.ok(x(995) - x(993.8) >= 40, `narrow rename phase width too small: ${x(995) - x(993.8)}`);

  const geo = measureLayeredView({
    model,
    clusterModel: cm,
    rootPhases,
    rootEnd: mapping.rootEnd,
    hasRightDestZone: mapping.hasRightDestZone,
    x,
    plotLeft: 36,
    plotRight: x(1280),
    width: 1360,
  });
  assert.equal(geo.sleeveLayouts.length, 2, "同归军器监的两条轨应合并进同一连续套框");
  assert.ok(geo.destX0 > geo.rootRightX);
  for (let i = 0; i < geo.sleeveLayouts.length; i += 1) {
    const s = geo.sleeveLayouts[i];
    assert.ok(s.y1 > s.y0, `sleeve ${s.sleeve.title} must have positive height`);
    if (i > 0) assert.ok(s.y0 >= geo.sleeveLayouts[i - 1].y1, "adjacent external sleeves must never overlap");
  }
  // 展开本根簇后，右侧套框仍必须严格落在 rootRightX 右侧（不反超、不挤瘪）
  const expRoot = cm.trackByKey.get("root:only");
  const expMap = buildLayeredTimeMapping({
    clusterModel: cm,
    rootPhases,
    expandedCluster: expRoot,
    baseRange: [960, 1083],
    available: 1300,
    distributeFn: distribute,
  });
  const expX = (m) => 36 + warpAt(expMap.warp, m) * 1300;
  const expGeo = measureLayeredView({
    model,
    clusterModel: cm,
    expandedClusterKey: "root:only",
    rootPhases,
    rootEnd: expMap.rootEnd,
    hasRightDestZone: expMap.hasRightDestZone,
    x: expX,
    plotLeft: 36,
    plotRight: expX(1280),
    width: 1360,
  });
  assert.ok(expGeo.destX0 > expGeo.rootRightX + 20, `destX0 (${expGeo.destX0}) must stay strictly right of rootRightX (${expGeo.rootRightX})`);
  assert.ok(expX(1280) - expGeo.destX0 >= 140, "right destination column must keep readable width even when expanding root cluster");
  // 展开态下，其余未展开上下文轨压缩为紧凑行高（16px），大幅提升纵向空间利用率
  const ctxTracks = expGeo.tracksLayout.filter((r) => !r.isExpanded);
  assert.ok(ctxTracks.length > 0 && ctxTracks.every((r) => r.isCompactContext && r.h <= 16));
  // 贯穿 960–1280 的根机构不触发右侧延展，改为使用互不重叠的行内左右外部套框
  const fullRoot = mkOrg(1, "太府寺", [[960, 1280, []]], { scopeRole: "root", hierarchyDepth: 0 });
  const fullOrgs = [
    fullRoot,
    mkOrg(30, "源自甲", [[1082, 1280]], { externalAffiliations: [{ parentId: 406, parentTitle: "三司", start: 960, phase: "pre_entry", time: "960年", relationIds: [] }] }),
    mkOrg(31, "迁出乙", [[960, 1070]], { externalAffiliations: [{ parentId: 1998, parentTitle: "少府监", start: 1070, phase: "post_exit", time: "1070年", relationIds: [] }] }),
  ];
  const fullModel = mkModel(fullOrgs, [], { range: [960, 1280] });
  const fullCm = buildLayeredClusters(fullModel, { rootIds: [1], parentOf: (o) => (o.id === 1 ? null : fullRoot), range: [960, 1280], rootTitle: "太府寺" });
  const fullPhases = extractRootGovernancePhases(fullModel, [fullRoot], [960, 1280]);
  const fullMap = buildLayeredTimeMapping({ clusterModel: fullCm, rootPhases: fullPhases, baseRange: [960, 1280], available: 1300, distributeFn: distribute });
  assert.equal(fullMap.hasRightDestZone, false);
  const fullX = (m) => 36 + ((m - 960) / 320) * 1300;
  const fullGeo = measureLayeredView({
    model: fullModel,
    clusterModel: fullCm,
    rootPhases: fullPhases,
    rootEnd: 1280,
    hasRightDestZone: false,
    x: fullX,
    plotLeft: 36,
    plotRight: fullX(1280),
    width: 1360,
  });
  assert.deepEqual(fullGeo.inlineSleeveLayouts.map((s) => s.side), ["left", "right"]);
});

// ── 9. 统一视觉编码辅助与主带并行分合自动分道（零机构硬编码） ──
test("packRootStripRuns 自动为并行分设主带分道居中，evolution_encoding 精确判定起止与 possible 段", () => {
  // 单线改名：保持 1 道
  const renameA = mkOrg(1, "旧名司", [[960, 1000, []]]);
  const renameB = mkOrg(2, "新名司", [[1000, 1080, []]]);
  const singlePacked = packRootStripRuns([renameA, renameB]);
  assert.equal(singlePacked.laneCount, 1);

  // 并行三分合（如三司勾院 ↔ 三部勾院）：3 个并发分支自动分占 0/1/2 道，独存合体段居中于第 1 道
  const merged = mkOrg(10, "总勾院", [[980, 986, []], [1003, 1016, []]], {
    events: [
      { type: "establish", moment: 980 },
      { type: "restore", moment: 1003 },
      { type: "reorganize", moment: 1016 },
    ],
    existence: [
      { start: 980, end: 982, state: "possible" },
      { start: 982, end: 986, state: "certain" },
    ],
  });
  const branch1 = mkOrg(11, "盐铁勾院", [[986, 1003, []], [1016, 1074, []]]);
  const branch2 = mkOrg(12, "度支勾院", [[986, 1003, []], [1016, 1074, []]]);
  const branch3 = mkOrg(13, "户部勾院", [[986, 1003, []], [1016, 1074, []]]);
  const multiPacked = packRootStripRuns([merged, branch1, branch2, branch3]);
  assert.equal(multiPacked.laneCount, 3);
  const soloRuns = multiPacked.runs.filter((r) => r.org.id === 10);
  assert.equal(soloRuns.length, 2);
  assert.ok(soloRuns.every((r) => r.lane === 1), "独存合体段应居中于 3 道的中间道（lane=1）");
  // 同一分支在二次分设时复用原道，不跳道交叉
  const b1Lanes = new Set(multiPacked.runs.filter((r) => r.org.id === 11).map((r) => r.lane));
  assert.equal(b1Lanes.size, 1);

  assert.equal(hasExplicitStartMark(merged, merged.intervals[0], 0), true);
  assert.equal(hasExplicitStartMark(branch1, branch1.intervals[0], 0), false);
  assert.equal(endsWithReorganize(merged, merged.intervals[1]), true);
  assert.equal(endsWithReorganize(merged, merged.intervals[0]), false);
  const split = splitPossiblePixelRanges(merged.existence, merged.intervals[0], (m) => (m - 980) * 10, 0, 60);
  assert.deepEqual(split, { dashed: [[0, 20]], solid: [[20, 60]] });

  // 严格等宽同心双圆弧：同一组内上下边共享圆心，左弧外半径 = R + h/2，内半径 = R - h/2，无斜段压扁
  const bi = computeBiArcParams(74, 40, 10);
  assert.equal(bi.straight, false);
  assert.ok(bi.R > 36);
  const topArc = buildBiArcEdgeSegment(100, 174, 100, 140, { groupCenterY0: 110, groupDy: 40, params: bi });
  const botArc = buildBiArcEdgeSegment(100, 174, 120, 160, { groupCenterY0: 110, groupDy: 40, params: bi });
  assert.ok(topArc.includes("A") && botArc.includes("A"));
  assert.ok(topArc.endsWith("174,140") && botArc.endsWith("174,160"));
  assert.equal(concentricBendControlX(100, 164, 0, -10), 132);
  assert.ok(concentricBendControlX(100, 164, 40, -10) > 132);
  assert.ok(concentricBendControlX(100, 164, 40, 10) < 132);
  assert.ok(concentricBendControlX(100, 164, -40, -10) < 132);
  assert.ok(concentricBendControlX(100, 164, -40, 10) > 132);
});
