import assert from "node:assert/strict";
import test from "node:test";

import {
  DYNAMIC_QUERY_PRESETS,
  createEmptyQuerySpec,
  evaluateDynamicQuery,
  formatQueryChipLabel,
  looksLikeNaturalLanguageQuery,
  normalizeQuerySpec,
  requestDynamicQueryPlan,
} from "../../src/domain/dynamic_query.js";
import {
  buildYearSnapshot,
  existenceStateOf,
  yearEndEntityExistence,
} from "../../src/domain/snapshot.js";

function makeFixtureData() {
  const entities = [
    { id: 1, title: "尚书省", type: "机构", category: "中央机构" },
    { id: 2, title: "户部", type: "机构", category: "中央机构" },
    { id: 3, title: "三司", type: "机构", category: "中央机构" },
    { id: 4, title: "左藏库", type: "机构", category: "中央机构" },
    { id: 5, title: "转运司", type: "机构", category: "路级机构" },
    { id: 6, title: "市舶司", type: "机构", category: "路级机构" },
    { id: 7, title: "三司使厅", type: "机构", category: "中央机构" }, // 治所，需自动排除
  ];
  const timepoints = {
    "1": [
      { id: 101, time: "元丰五年", raw_time: "元丰五年", year_start: 1082, year_end: 1082, time_type: "exact", event: "元丰改制重振尚书省", event_type: "reorganize", lifecycle_effect: "activate", change_group: "改名与改置", change_type: "改置", change_review_status: "已归类" },
    ],
    "2": [
      { id: 201, time: "元丰五年", raw_time: "元丰五年", year_start: 1082, year_end: 1082, time_type: "exact", event: "三司财赋归并户部", event_type: "incorporate", lifecycle_effect: "activate", change_group: "合并", change_type: "并入既有机构", change_review_status: "已归类" },
    ],
    "3": [
      { id: 301, time: "宋初", raw_time: "宋初", year_start: 960, year_end: 976, time_type: "bounded", event: "沿置三司掌邦计", event_type: "establish", lifecycle_effect: "activate", change_group: "存废变化", change_type: "始置", change_review_status: "已归类" },
      { id: 302, time: "元丰五年", raw_time: "元丰五年", year_start: 1082, year_end: 1082, time_type: "exact", event: "罢三司归户部", event_type: "abolish", lifecycle_effect: "deactivate", change_group: "存废变化", change_type: "罢废", change_review_status: "已归类" },
    ],
    "4": [
      { id: 401, time: "元丰五年", raw_time: "元丰五年", year_start: 1082, year_end: 1082, time_type: "exact", event: "左藏库改隶户部", event_type: "affiliation_change", lifecycle_effect: "preserve", change_group: "隶属变化", change_type: "改隶", change_review_status: "待核" },
      { id: 402, time: "熙宁间", raw_time: "熙宁间", year_start: 1068, year_end: 1077, time_type: "bounded", event: "左藏库库藏扩建", event_type: "record", lifecycle_effect: "attest", change_group: "待核", change_type: "待核", change_review_status: "待核" },
    ],
    "5": [
      { id: 501, time: "建隆间", raw_time: "建隆间", year_start: 960, year_end: 963, time_type: "bounded", event: "置转运司掌漕运钱谷", event_type: "establish", lifecycle_effect: "activate", change_group: "存废变化", change_type: "始置", change_review_status: "已归类" },
    ],
    "6": [
      { id: 601, time: "元丰三年", raw_time: "元丰三年", year_start: 1080, year_end: 1080, time_type: "exact", event: "暂罢市舶司", event_type: "abolish", lifecycle_effect: "deactivate", change_group: "存废变化", change_type: "罢废", change_review_status: "已归类" },
      { id: 602, time: "建炎元年", raw_time: "建炎元年", year_start: 1127, year_end: 1127, time_type: "exact", event: "南渡复置市舶司", event_type: "restore", lifecycle_effect: "activate", change_group: "存废变化", change_type: "复置", change_review_status: "已归类" },
    ],
    "7": [
      { id: 701, time: "宋初", raw_time: "宋初", year_start: 960, year_end: 976, time_type: "bounded", event: "治所", event_type: "record", lifecycle_effect: "attest", attr_category: "治所" },
    ],
  };
  const hierarchyEdges = [
    { id: 10, parent: 1, child: 2, periods: [{ start: 1082, end: 1279 }], states: [] },
    { id: 11, parent: 2, child: 4, periods: [{ start: 1082, end: 1279 }], states: [] },
    { id: 12, parent: 3, child: 4, periods: [{ start: 960, end: 1081 }], states: [] },
  ];
  const changeRelations = [
    {
      id: 90,
      relation_type: "前后演变",
      relation_subtype: "演变·并入",
      classification_status: "classified",
      display_relation_type: "演变·并入",
      source: 3,
      target: 2,
      source_timepoint_id: 302,
      target_timepoint_id: 201,
      source_time: { year_start: 1082, year_end: 1082, time_type: "exact", raw_time: "元丰五年" },
      target_time: { year_start: 1082, year_end: 1082, time_type: "exact", raw_time: "元丰五年" },
      change_group: "合并",
      change_type: "并入既有机构",
      change_review_status: "已归类",
    },
  ];
  const dictionaryDefinitions = {
    转运司: { page: "100", summary: "路级财赋机构，掌一路漕运、赋税与监察" },
    左藏库: { page: "200", summary: "中央府库，掌金银钱帛出纳" },
  };
  const data = {
    entities,
    timepoints,
    hierarchyEdges,
    evolutionEdges: [],
    changeRelations,
    collectiveEntityIds: [],
    dictionaryDefinitions,
  };
  const entityMap = new Map(entities.map((e) => [e.id, e]));
  const titleMap = new Map(entities.map((e) => [e.title, e]));
  const index = {
    entityMap,
    titleMap,
    seatEntityIds: new Set([7]),
    collectiveEntityIds: new Set(),
    timepointRowById: new Map(Object.values(timepoints).flat().map((tp) => [tp.id, tp])),
  };
  const snapshot1082 = {
    year: 1082,
    entityIds: new Set([1, 2, 4, 5]),
    possibleEntityIds: new Set([5]),
    presumedEntityIds: new Set([4]),
    weakPresumedEntityIds: new Set(),
  };
  return { data, index, snapshot1082 };
}

test("single-year canvas matching excludes events from other years while histogram spans full Song", () => {
  const { data, index, snapshot1082 } = makeFixtureData();
  // 在市舶司(6) 上加一条 1127 年改隶，验证它在 1082 年绝不会“借亮”
  data.timepoints["6"].push({
    id: 603, time: "建炎元年", raw_time: "建炎元年", year_start: 1127, year_end: 1127,
    time_type: "exact", event: "市舶司改隶转运司", event_type: "affiliation_change",
    lifecycle_effect: "preserve", change_group: "隶属变化", change_type: "改隶", change_review_status: "已归类",
  });
  snapshot1082.entityIds.add(6);

  const spec = createEmptyQuerySpec();
  spec.taxonomy = { groups: [], subtypes: ["并入既有机构", "改隶"], temporalPattern: "" };

  const result1082 = evaluateDynamicQuery(data, index, spec, { snapshot: snapshot1082, year: 1082 });
  assert.equal(result1082.active, true);
  assert.equal(result1082.activeYear, 1082);
  // 1082 年发生并入/改隶且当年在树上的只有户部(2)、左藏库(4)；市舶司(6)是1127年改隶，1082年不得点亮！
  assert.deepEqual([...result1082.snapshotMatchedEntityIds].sort((a, b) => a - b), [2, 4]);
  assert.ok(!result1082.snapshotMatchedEntityIds.has(6));
  // 底部密度条同时覆盖 1082 与 1127 两年，方便一键点击跳转
  const histYears = result1082.yearHistogram.map((b) => b.year);
  assert.ok(histYears.includes(1082));
  assert.ok(histYears.includes(1127));
  assert.equal(result1082.peakYears[0], 1082);
  assert.equal(result1082.categoryCounts["中央机构"], 2);
  assert.ok(!result1082.matchedEntityIds.has(7));
});

test("epistemic caliber toggle tracks excluded entities live", () => {
  const { data, index, snapshot1082 } = makeFixtureData();
  const spec = createEmptyQuerySpec();
  spec.temporal = { startYear: 1080, endYear: 1086, yearActive: true, eraLabel: "元丰" };
  spec.taxonomy = { groups: ["合并", "隶属变化"], subtypes: [], temporalPattern: "" };
  spec.epistemic.existenceStates = ["certain"];

  const result = evaluateDynamicQuery(data, index, spec, { snapshot: snapshot1082 });
  // 户部(2)为 certain 保留；左藏库(4)在 snapshot1082 中为 presumed，被口径收紧排除
  assert.deepEqual([...result.snapshotMatchedEntityIds], [2]);
  assert.deepEqual([...result.excludedByEpistemicIds], [4]);
  assert.equal(result.stats.excludedByEpistemic, 1);
  assert.match(formatQueryChipLabel(spec, result), /不含推定/);
});

test("evaluates cross-period abolish_then_restore and transitive ancestor topology", () => {
  const { data, index } = makeFixtureData();

  const restoreSpec = createEmptyQuerySpec();
  restoreSpec.taxonomy.temporalPattern = "abolish_then_restore";
  const restoreRes = evaluateDynamicQuery(data, index, restoreSpec);
  assert.deepEqual([...restoreRes.matchedEntityIds], [6]);
  assert.match(restoreRes.queueItems[0].matchReasons.join(" "), /先撤\(1080\)后复\(1127\)/);

  const ancSpec = createEmptyQuerySpec();
  ancSpec.topology.ancestorNames = ["尚书省"];
  const ancRes = evaluateDynamicQuery(data, index, ancSpec);
  // 尚书省(1) -> 户部(2) -> 左藏库(4)
  assert.deepEqual([...ancRes.matchedEntityIds].sort((a, b) => a - b), [1, 2, 4]);
});

function queryRestoration(deactivate, activate, epistemic = {}, options = {}) {
  const { data } = makeFixtureData();
  const [before, after] = data.timepoints[6];
  const year = options.year ?? 1010;
  const points = [
    { ...before, year_start: year, year_end: year, ...deactivate },
    { ...after, year_start: year, year_end: year, ...activate },
  ];
  const spec = createEmptyQuerySpec();
  spec.taxonomy.temporalPattern = "abolish_then_restore";
  Object.assign(spec.epistemic, epistemic);
  const entity = { ...data.entities[5], title: options.title || "甲司" };
  return evaluateDynamicQuery({
    entities: [entity], timepoints: { 6: options.reverse ? points.reverse() : points },
    hierarchyEdges: options.hierarchyEdges || [], staffEdges: [], evolutionEdges: [],
  }, null, spec, { year: 1090 });
}

test("先撤后复按已知月、平闰与日序，全宋检索不随输入顺序、名称、ID 或截面年改变", () => {
  for (const [early, late] of [
    [{ month: 3 }, { month: 4 }],
    [{ month: 4, day: 29 }, { month: 4, is_leap_month: 1, day: 1 }],
    [{ month: 4, day: 10 }, { month: 4, day: 11 }],
  ]) {
    for (const reverse of [true, false]) {
      const opt = reverse ? { reverse, year: 1045, title: "乙院" } : {};
      const a = { ...early, id: reverse ? 8 : 3 };
      const b = { ...late, id: reverse ? 3 : 8 };
      const result = queryRestoration(a, b, {}, opt);
      assert.deepEqual([...result.matchedEntityIds], [6]);
      assert.deepEqual(result.queueItems.map(item => item.recordId), [a.id, b.id]);
      assert.equal(queryRestoration(b, a, {}, opt).matchedEntityIds.size, 0);
    }
  }
});

test("无序见存插入明确的撤复链，不改变年末快照和队列先后", () => {
  const a = { id: 3, event_type: "abolish", lifecycle_effect: "deactivate", succ_id: 1 };
  const b = { id: 1, event_type: "restore", lifecycle_effect: "activate" };
  const c = { id: 2, event_type: "record", lifecycle_effect: "attest" };
  const spec = createEmptyQuerySpec();
  spec.taxonomy.temporalPattern = "abolish_then_restore";
  for (const order of [[a,b,c],[a,c,b],[b,a,c],[b,c,a],[c,a,b],[c,b,a]]) {
    const data = {
      entities: [{ id: 6, title: "甲司", type: "机构" }],
      timepoints: { 6: order.map(tp => ({ ...tp, year_start: 1050, year_end: 1050, time_type: "exact" })) },
      hierarchyEdges: [], staffEdges: [], evolutionEdges: [],
    };
    const result = evaluateDynamicQuery(data, null, spec, { year: 1050 });
    assert.deepEqual([...result.matchedEntityIds], [6]);
    for (const queue of [result.queueItems, result.currentYearQueueItems]) {
      const ids = queue.map(item => item.recordId);
      assert.ok(ids.indexOf(a.id) < ids.indexOf(b.id));
    }
    assert.equal(yearEndEntityExistence(data, 6, 1050), "certain");
    assert.equal(existenceStateOf(buildYearSnapshot(data, 1050), 6), "certain");
  }
});

test("同年日期不足只认明确链；派生、循环链和同日无序均不足以判定先撤", () => {
  assert.equal(queryRestoration({ id: 12 }, { id: 10, prev_id: 12 }).matchedEntityIds.size, 1);
  for (const [a, b] of [
    [{}, {}],
    [{ month: 1 }, { month: 1, day: 18 }],
    [{ month: 3, day: 6 }, { month: 3, day: 6 }],
    [{ chain_source: "derived" }, { prev_id: 601, chain_source: "derived" }],
    [{ prev_id: 602 }, { prev_id: 601 }],
    [{ time_type: "unresolved", year_start: 990 }, {}],
  ]) assert.equal(queryRestoration(a, b).matchedEntityIds.size, 0);
});

test("先撤后复先筛纪年口径，重叠区间与单年锚点不推断先后，命中保留区间", () => {
  const bounded = { time_type: "bounded", year_start: 1000, year_end: 1008 };
  assert.equal(queryRestoration(bounded, {}, { includeBounded: false }).matchedEntityIds.size, 0);
  assert.equal(queryRestoration({}, { time_type: "bounded", year_end: 1020 }).matchedEntityIds.size, 0);
  assert.equal(queryRestoration({ ...bounded, year_end: 1000 }, {}).matchedEntityIds.size, 0);
  const result = queryRestoration(bounded, {});
  assert.deepEqual([...result.matchedEntityIds], [6]);
  assert.match(result.queueItems[0].matchReasons.join(" "), /先撤\(1000–1008\)后复\(1010\)/);
});

test("复置、罢废分类不能越过本主体存续标记，普通见存和受并方不算先撤后复", () => {
  assert.equal(queryRestoration({}, { lifecycle_effect: "attest", year_start: 1012, year_end: 1012 }).matchedEntityIds.size, 0);
  assert.equal(queryRestoration({
    event_type: "incorporate", lifecycle_effect: "activate", change_type: "并入既有机构",
    year_start: 1000, year_end: 1000,
  }, {}).matchedEntityIds.size, 0);
  assert.equal(queryRestoration({
    event_type: "split", year_start: 1000, year_end: 1000,
  }, {}, {}, {
    hierarchyEdges: [{ parent: 6, child: 7, states: [{ subject_timepoint_id: 601 }] }],
  }).matchedEntityIds.size, 0);
});

test("evaluates audit curation loop and responds immediately to draft status edits", () => {
  const { data, index, snapshot1082 } = makeFixtureData();
  const auditSpec = createEmptyQuerySpec();
  auditSpec.epistemic.onlyPendingReview = true;

  const before = evaluateDynamicQuery(data, index, auditSpec, { snapshot: snapshot1082 });
  assert.deepEqual([...before.matchedEntityIds], [4]);
  assert.equal(before.queueItems.length, 2);
  assert.equal(before.stats.pendingItems, 2);

  // 模拟校勘草稿把时间点 401 改为“已归类”
  const draftData = structuredClone(data);
  draftData.timepoints["4"][0].change_review_status = "已归类";
  const after = evaluateDynamicQuery(draftData, index, auditSpec, { snapshot: snapshot1082 });
  assert.equal(after.queueItems.length, 1);
  assert.equal(after.queueItems[0].recordId, 402);
  assert.equal(after.queueItems[0].isBounded, true);
});

test("evaluates semantic keywords with transparent semantic match annotation", () => {
  const { data, index } = makeFixtureData();
  const spec = createEmptyQuerySpec();
  spec.semantic = { keywords: ["漕运"], conceptLabel: "漕运", matchMode: "any" };

  const result = evaluateDynamicQuery(data, index, spec);
  assert.deepEqual([...result.matchedEntityIds], [5]);
  assert.ok(result.queueItems[0].matchReasons.some((r) => r.includes("语义匹配：漕运")));
});

test("built-in presets normalize and evaluate cleanly; natural language detector distinguishes literal titles", () => {
  const { data, index, snapshot1082 } = makeFixtureData();
  for (const preset of DYNAMIC_QUERY_PRESETS) {
    const normalized = normalizeQuerySpec(preset.querySpec, { titleMap: index.titleMap });
    const res = evaluateDynamicQuery(data, index, normalized, { snapshot: snapshot1082 });
    assert.equal(res.active, true);
    assert.ok(Array.isArray(res.yearHistogram));
  }

  assert.equal(looksLikeNaturalLanguageQuery("尚书省", [{ title: "尚书省" }]), false);
  assert.equal(looksLikeNaturalLanguageQuery("元丰改制前后改隶的机构", []), true);
  assert.equal(looksLikeNaturalLanguageQuery("1082年待核", []), true);
});

test("requestDynamicQueryPlan calls POST /api/query-plan and surfaces errors cleanly", async () => {
  const calls = [];
  const okRes = await requestDynamicQueryPlan("元丰改制并入", { year: 1082 }, {
    fetcher: async (url, options) => {
      calls.push({ url, options });
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, source: "rule_fallback", querySpec: createEmptyQuerySpec() }),
      };
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/query-plan");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(okRes.source, "rule_fallback");

  await assert.rejects(
    () => requestDynamicQueryPlan("bad", {}, {
      fetcher: async () => ({
        ok: false,
        status: 400,
        json: async () => ({ error: "查询内容不能为空", code: "empty_query" }),
      }),
    }),
    /查询内容不能为空/,
  );
});

test("yearEndEntityExistence matches buildYearSnapshot existenceStateOf exactly", () => {
  const { data } = makeFixtureData();
  for (const year of [960, 963, 976, 1080, 1082, 1127, 1160]) {
    const snap = buildYearSnapshot(data, year);
    for (const entity of data.entities) {
      assert.equal(
        yearEndEntityExistence(data, entity.id, year),
        existenceStateOf(snap, entity.id),
        `mismatch for entity ${entity.id} in year ${year}`,
      );
    }
  }
});

test("histogram bar height strictly equals selectedCategory tree highlights and tracks vanished & epistemic shifts", () => {
  const { data, index, snapshot1082 } = makeFixtureData();
  // 在市舶司(6, 路级机构) 添加 1127 年改隶
  data.timepoints["6"].push({
    id: 603, time: "建炎元年", raw_time: "建炎元年", year_start: 1127, year_end: 1127,
    time_type: "exact", event: "市舶司改隶转运司", event_type: "affiliation_change",
    lifecycle_effect: "preserve", change_group: "隶属变化", change_type: "改隶", change_review_status: "已归类",
  });

  const spec = createEmptyQuerySpec();
  spec.taxonomy = { groups: [], subtypes: ["并入既有机构", "改隶"], temporalPattern: "" };

  // 1. 当前大类 = 中央机构：1082 年树上高亮户部(2)、左藏库(4) 共 2 家（三司(3)当年并罢离树，不混进柱高）
  const centralRes = evaluateDynamicQuery(data, index, spec, {
    snapshot: snapshot1082,
    year: 1082,
    selectedCategory: "中央机构",
  });
  const b1082 = centralRes.yearHistogram.find((b) => b.year === 1082);
  const b1127 = centralRes.yearHistogram.find((b) => b.year === 1127);
  assert.equal(b1082.count, 2);
  assert.equal(b1082.categoryEntityCount, 2);
  assert.equal(b1082.vanishedCount, 1); // 三司(3)
  assert.equal(centralRes.stats.currentCategoryEntities, 2);
  assert.equal(centralRes.stats.histogramMode, "event");
  assert.equal(b1127.count, 0);
  assert.equal(b1127.otherCategoryEntityCount, 1); // 市舶司(6) 在路级机构

  // 2. 切换当前大类 = 路级机构：1127 年柱高变为 1（市舶司），1082 年柱高变为 0（其余大类 2 家）
  const circuitRes = evaluateDynamicQuery(data, index, spec, {
    snapshot: snapshot1082,
    year: 1082,
    selectedCategory: "路级机构",
  });
  assert.equal(circuitRes.yearHistogram.find((b) => b.year === 1127).count, 1);
  assert.equal(circuitRes.yearHistogram.find((b) => b.year === 1082).count, 0);
  assert.equal(circuitRes.yearHistogram.find((b) => b.year === 1082).otherCategoryEntityCount, 2);

  // 3. 关掉 presumed（左藏库(4) 在 snapshot1082 中为 presumed）：1082 年中央机构柱高立刻从 2 降为 1
  spec.epistemic.existenceStates = ["certain", "possible"];
  const strictRes = evaluateDynamicQuery(data, index, spec, {
    snapshot: snapshot1082,
    year: 1082,
    selectedCategory: "中央机构",
  });
  assert.equal(strictRes.yearHistogram.find((b) => b.year === 1082).count, 1);
  assert.equal(strictRes.stats.currentCategoryEntities, 1);
});

test("attribute/semantic query histogram renders multi-year hierarchy survival curve sensitive to epistemic switches", () => {
  const { data, index } = makeFixtureData();
  const spec = createEmptyQuerySpec();
  spec.semantic = { keywords: ["漕运"], conceptLabel: "漕运", matchMode: "any" };

  // 转运司(5, 路级机构) 建隆间(960–963 bounded)始置：960-962 possible, 963 certain, 964-993 presumed, 994-1279 weak
  const fullRes = evaluateDynamicQuery(data, index, spec, { selectedCategory: "路级机构" });
  assert.equal(fullRes.stats.histogramMode, "presence");
  assert.equal(fullRes.yearHistogram.filter((b) => b.count > 0).length, 320); // 960..1279 每年 1 家

  // 关闭 presumed 与 weak 后，仅保留 960–963 共 4 年有柱子
  spec.epistemic.existenceStates = ["certain", "possible"];
  const strictRes = evaluateDynamicQuery(data, index, spec, { selectedCategory: "路级机构" });
  assert.deepEqual(
    strictRes.yearHistogram.filter((b) => b.count > 0).map((b) => b.year),
    [960, 961, 962, 963],
  );
});

test("matches 兼管 relations in timelineRelations under 隶属变化 / 多头统属／兼管", () => {
  const { data, index, snapshot1082 } = makeFixtureData();
  data.timelineRelations = [
    {
      id: 9001,
      relation_type: "兼管",
      subject_id: 201, // 户部 1082
      object_id: 401,  // 左藏库 1082
      change_group: "隶属变化",
      change_type: "多头统属／兼管",
      change_review_status: "已归类",
    },
  ];
  const spec = createEmptyQuerySpec();
  spec.taxonomy = { groups: [], subtypes: ["多头统属／兼管"], temporalPattern: "" };
  const res = evaluateDynamicQuery(data, index, spec, {
    snapshot: snapshot1082,
    year: 1082,
    selectedCategory: "中央机构",
  });
  assert.deepEqual([...res.snapshotMatchedEntityIds].sort((a, b) => a - b), [2, 4]);
  assert.equal(res.yearHistogram.find((b) => b.year === 1082).count, 2);
});

test("two-year structural compare classifies added, removed, reparented, persisted and reacts to swap & caliber", () => {
  const { data, index } = makeFixtureData();
  const spec = createEmptyQuerySpec();
  spec.compare = { enabled: true, baseYear: 1080, targetYear: 1082, mode: "changed" };
  spec.topology.categories = ["中央机构"];

  // 在 fixture 中：
  // 1080 年中央机构：三司(3, 960起)、左藏库(4, 1068起，隶三司)
  // 1082 年中央机构：尚书省(1, 1082设)、户部(2, 1082设)、左藏库(4, 改隶户部)；三司(3)于1082年罢废
  const res = evaluateDynamicQuery(data, index, spec, { year: 1082, selectedCategory: "中央机构" });
  assert.equal(res.compare.active, true);
  assert.equal(res.compare.baseYear, 1080);
  assert.equal(res.compare.targetYear, 1082);
  assert.deepEqual([...res.compare.addedIds].sort((a, b) => a - b), [1, 2]);
  assert.deepEqual([...res.compare.removedIds], [3]);
  assert.deepEqual([...res.compare.reparentedIds], [4]);
  assert.equal(res.compare.counts.changed, 4);
  assert.equal(res.compare.counts.added, 2);
  assert.equal(res.compare.counts.removed, 1);
  assert.equal(res.compare.counts.reparented, 1);
  assert.equal(res.compare.visibleRemovedGhosts.length, 1);
  assert.equal(res.compare.visibleRemovedGhosts[0].id, 3);
  assert.equal(res.yearHistogram.find((b) => b.year === 1082).count, 4);

  // 切换到 removed 模式：仅保留裁撤虚影 三司(3)，不再把新增/改隶放入 snapshotMatchedEntityIds
  spec.compare.mode = "removed";
  const remRes = evaluateDynamicQuery(data, index, spec, { year: 1082, selectedCategory: "中央机构" });
  assert.equal(remRes.snapshotMatchedEntityIds.size, 0);
  assert.deepEqual(remRes.compare.visibleRemovedGhosts.map((g) => g.id), [3]);
  assert.equal(remRes.stats.currentCategoryEntities, 1);

  // 互换基准年与目标年（1082 ↔ 1080）：原来的新增(1,2)变成裁撤，原来的裁撤(3)变成新增
  spec.compare = { enabled: true, baseYear: 1082, targetYear: 1080, mode: "changed" };
  const swapped = evaluateDynamicQuery(data, index, spec, { year: 1080, selectedCategory: "中央机构" });
  assert.deepEqual([...swapped.compare.addedIds], [3]);
  assert.deepEqual([...swapped.compare.removedIds].sort((a, b) => a - b), [1, 2]);
  assert.deepEqual([...swapped.compare.reparentedIds], [4]);

  // 连续拖动目标年滑块（同一 baseYear 复用 320 年缓存曲线，但目标年柱子仍精确回填含改隶计数）
  const repSpec = createEmptyQuerySpec();
  repSpec.compare = { enabled: true, baseYear: 1080, targetYear: 1082, mode: "reparented" };
  repSpec.topology.categories = ["中央机构"];
  const rep1082 = evaluateDynamicQuery(data, index, repSpec, { year: 1082, selectedCategory: "中央机构" });
  assert.equal(rep1082.compare.counts.reparented, 1);
  assert.equal(rep1082.yearHistogram.find((b) => b.year === 1082)?.count, 1);

  const rep1080 = evaluateDynamicQuery(data, index, repSpec, { year: 1080, selectedCategory: "中央机构" });
  assert.equal(rep1080.compare.counts.reparented, 0);
  assert.equal(rep1080.yearHistogram.find((b) => b.year === 1080)?.count, 0);
  // 切回 1082 后不残留 1080 的缓存污染；同时 1083（非选中年）在 reparented 模式下也真实统计改隶，不出现仅选中年单点尖峰
  const rep1082Again = evaluateDynamicQuery(data, index, repSpec, { year: 1082, selectedCategory: "中央机构" });
  assert.equal(rep1082Again.yearHistogram.find((b) => b.year === 1082)?.count, 1);
  assert.equal(rep1082Again.yearHistogram.find((b) => b.year === 1083)?.count, 1);
});

test("yuanfeng-compare preset keeps requested targetYear 1082 independent of active canvas year", () => {
  const { data, index } = makeFixtureData();
  const preset = DYNAMIC_QUERY_PRESETS.find((p) => p.id === "yuanfeng-compare");
  assert.ok(preset);
  const spec = normalizeQuerySpec(preset.querySpec, { titleMap: index.titleMap });
  assert.equal(spec.compare.enabled, true);
  assert.equal(spec.compare.baseYear, 1080);
  assert.equal(spec.compare.targetYear, 1082);
  // 即使在 1129 年求值，输入 spec.compare.targetYear 仍不被原地篡改
  evaluateDynamicQuery(data, index, spec, { year: 1129, selectedCategory: "中央机构" });
  assert.equal(spec.compare.targetYear, 1082);
});
