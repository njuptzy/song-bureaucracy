import assert from "node:assert/strict";
import test_1, { test } from "node:test";
import { collectiveLifecycleTimepoints } from "../../../shared/collective_lifecycle.js";
import { yearEndEntityExistence } from "../../src/domain/snapshot.js";
import { classifyExistenceEffect } from "../../../shared/entity_lifecycle.js";
import { governanceSeatEntityIds, hierarchyEdgesWithoutSeats, buildYearSnapshot, buildMomentSnapshot, augmentSnapshotWithUndated, existenceStateOf, classifyExistenceEffect as classifyExistenceEffect_4, hierarchyEdgesWithoutCollectives, intraYearFraction, filterSongData, splitOutChildIds, affiliationEffectiveYear } from "../../src/domain/snapshot.js";
import { computed, shallowReactive, toRaw } from "vue";
import { applyRevisionPreview } from "../../src/domain/revision_patch.js";
import { inheritNavigationDataIdentity } from "../../src/state/persistence.js";
import { createYearSnapshotCache } from "../../src/domain/transition_model.js";
import { buildInstitutionSkeleton } from "../../scripts/build_institution_evolution.mjs";

// ── collective_lifecycle ──
await (async () => {
  const tp = (id, year, event, event_type, lifecycle_effect = 'preserve') => ({
    id, year_start: year, year_end: year, raw_time: `${year}`, time_type: 'exact', event, event_type, lifecycle_effect,
  });

  const base = (collectiveTimepoints, instanceTimepoints = {}) => ({
    entities: [{ id: 1, title: '三司度支诸案' }, { id: 2, title: '发运案' }, { id: 3, title: '斛斗案' }],
    collectiveEntityIds: [1],
    collectiveInstanceEdges: [
      { collective: 1, instance: 2, periods: [{ start: 960 }] },
      { collective: 1, instance: 3, periods: [{ start: 960 }] },
    ],
    timepoints: { 1: collectiveTimepoints, ...instanceTimepoints },
  });

  test('统称整体罢废传到各实例', () => {
    const result = collectiveLifecycleTimepoints(base([tp(10, 1082, '诸案统罢', 'abolish')]));
    assert.deepEqual([...result.keys()].sort(), [2, 3]);
    const [derived] = result.get(2);
    assert.equal(derived.lifecycle_effect, 'deactivate');
    assert.equal(derived.year_start, 1082);
    assert.deepEqual(derived.inheritedFrom, { collectiveId: 1, timepointId: 10 });
    assert.equal(derived.id, '10@2');
  });

  test('实例自己已有同年罢废时不重复', () => {
    const result = collectiveLifecycleTimepoints(base(
      [tp(10, 1082, '诸案统罢', 'abolish')],
      { 2: [tp(20, 1082, '罢', 'abolish', 'deactivate')] },
    ));
    assert.deepEqual([...result.keys()], [3]);
  });

  test('改名、分合等形态变化与局部罢废不传', () => {
    assert.equal(collectiveLifecycleTimepoints(base([tp(10, 1082, '改名为某某诸案', 'rename', 'deactivate')])).size, 0);
    assert.equal(collectiveLifecycleTimepoints(base([tp(10, 1082, '改贴职名并罢职事官带职', 'abolish')])).size, 0);
  });

  test('罢字后点名部分实例时只传给被点名者', () => {
    const result = collectiveLifecycleTimepoints(base([tp(10, 1082, '罢发运案', 'abolish', 'deactivate')]));
    assert.deepEqual([...result.keys()], [2]);
  });

  test('统称复置传到各实例；归入统称晚于事件的实例不传', () => {
    const data = base([tp(10, 1082, '罢置', 'abolish', 'deactivate'), tp(11, 1100, '复置', 'restore', 'activate')]);
    data.collectiveInstanceEdges[1].periods = [{ start: 1090 }];
    const result = collectiveLifecycleTimepoints(data);
    assert.deepEqual(result.get(2).map((item) => item.lifecycle_effect), ['deactivate', 'activate']);
    assert.deepEqual(result.get(3).map((item) => item.lifecycle_effect), ['activate']);
  });

  test('罢废之后统称再设立（未标复置）也传下去，免得实例停在被罢状态', () => {
    const result = collectiveLifecycleTimepoints(base([
      tp(10, 1102, '罢置', 'abolish', 'deactivate'),
      tp(11, 1138, '复置，此后不废', 'establish', 'activate'),
    ]));
    assert.deepEqual(result.get(2).map((item) => item.lifecycle_effect), ['deactivate', 'activate']);
  });

  test('统称首次始置不传', () => {
    assert.equal(collectiveLifecycleTimepoints(base([tp(10, 960, '始置', 'establish', 'activate')])).size, 0);
  });
})();

// ── event_types ──
await (async () => {
  const test = test_1;
  test("存废影响只读数据库字段，不按 event 文字推断", () => {
    assert.equal(classifyExistenceEffect({ event: "始置礼院", lifecycle_effect: "preserve" }), "preserve");
    assert.equal(classifyExistenceEffect({ event: "行新制，罢礼院", lifecycleEffect: "deactivate" }), "deactivate");
    assert.equal(classifyExistenceEffect({ event: "始置礼院" }), "preserve");
  });
})();

// ── governance_seats ──
await (async () => {
  const test = test_1;
  test("时间点类别含“治所”的实体识别为治所", () => {
    const ids = governanceSeatEntityIds({
      430: [{ attr_category: "治所" }],
      1988: [{ attr_category: "宰属官治所" }],
      5241: [{ attr_category: "都知治所" }],
      3260: [{ attr_category: "中央布帛监当库" }],
      1017: [{ attr_category: "尚书省官署" }],
      9: [{ attr_category: null }],
    });
    assert.deepEqual([...ids].sort((a, b) => a - b), [430, 1988, 5241]);
  });

  test("层级边去掉以治所为端点的关系，其余不变", () => {
    const edges = [
      { parent: 406, child: 430 },
      { parent: 406, child: 3260 },
    ];
    assert.deepEqual(hierarchyEdgesWithoutSeats(edges, new Set([430])), [{ parent: 406, child: 3260 }]);
    assert.equal(hierarchyEdgesWithoutSeats(edges, new Set()), edges);
  });
})();

// ── hierarchy_draft_snapshot ──
await (async () => {
  const test = test_1;
  test('保存、撤销草稿即刻切换快照；不依赖post watcher且保留纯证据缓存', () => {
    const data = {
      entities: [1, 2, 3].map(id => ({id, title: `机构${id}`, type: '机构'})),
      timepoints: Object.fromEntries([1, 2, 3].map(id => [id, [{id: id * 10, time: '960年',
        year_start: 960, year_end: 960, time_type: 'exact', event: '设置', lifecycle_effect: 'activate'}]])),
      hierarchyEdges: [{id: 1, parent: 1, child: 2, periods: [{start: 960, end: 960, time_type: 'exact'}],
        states: [{id: 1, subject_timepoint_id: 10, object_timepoint_id: 20}]}],
    };
    const props = shallowReactive({data});
    let builds = 0;
    const cache = createYearSnapshotCache({
      build: (...args) => { builds++; return buildYearSnapshot(...args); },
    });
    const snapshot = computed(() => cache.get(toRaw(props.data), 960));
    assert.equal(snapshot.value.hierarchyEdges[0].parent, 1);
    assert.equal(snapshot.value.hierarchyEdges[0].parent, 1);
    const patch = {patch: {relationships: {upsert: [{id: 1, subject_id: 30, object_id: 20, relation_type: '上下级机构'}], delete: []}}};
    props.data = applyRevisionPreview(data, patch);
    assert.equal(snapshot.value.hierarchyEdges[0].parent, 3, '清拖动预览前必须已读到草稿上级');
    assert.equal(builds, 2);
    props.data = inheritNavigationDataIdentity(props.data, {...props.data, detailUpdateEntityId: 2});
    assert.equal(snapshot.value.hierarchyEdges[0].parent, 3);
    assert.equal(builds, 2, '只加载证据无需重新构建结构快照');
    props.data = data;
    assert.equal(snapshot.value.hierarchyEdges[0].parent, 1, '撤销草稿也必须立即还原');
    assert.equal(builds, 3);
  });
})();

// ── snapshot ──
await (async () => {
  const test = test_1;
  const classifyExistenceEffect = classifyExistenceEffect_4;
  function timepoint(id, year, event, extra = {}) {
    return {
      id,
      year_start: year,
      year_end: year,
      time_type: "exact",
      event,
      prev_id: null,
      ...extra,
    };
  }

  function dataFor(entity, timepoints, hierarchyEdges = []) {
    return {
      entities: [entity, { id: 2, title: "下级机构", type: "机构" }],
      timepoints: {
        [entity.id]: timepoints,
        2: [timepoint(20, 1000, "始置")],
      },
      hierarchyEdges,
      staffEdges: [],
      evolutionEdges: [],
      collectiveInstanceEdges: [],
    };
  }

  test("统称实体即使被误建为层级端点也不进入机构树", () => {
    const edges = [
      { id: 30, parent: 1, child: 2 },
      { id: 31, parent: 2, child: 3 },
      { id: 32, parent: 3, child: 4 },
    ];
    assert.deepEqual(
      hierarchyEdgesWithoutCollectives(edges, [2]),
      [{ id: 32, parent: 3, child: 4 }],
    );
  });

  test("罢废后的普通记载不会自动复活实体", () => {
    const entity = { id: 1, title: "朝集院", type: "机构" };
    const snapshot = buildYearSnapshot(dataFor(entity, [
      timepoint(10, 1001, "始置于京师朱雀门外，房舍百余区，旋罢", { lifecycle_effect: "deactivate" }),
      timepoint(11, 1071, "朝集院房舍陆续拨归太学、律学、医学"),
    ]), 1071);
    assert.equal(snapshot.entityIds.has(1), false);
  });

  test("已有数值年的宋前时间仍不进入宋代截面", () => {
    const entity = { id: 1, title: "唐代机构", type: "机构" };
    const preSong = {
      ...timepoint(10, 618, "唐初设置"),
      time_type: "pre_song",
    };
    assert.equal(buildYearSnapshot(dataFor(entity, [preSong]), 1080).entityIds.has(1), false);
  });

  test("关系另一端有宋代年份时也不展示宋前端点", () => {
    const entity = { id: 1, title: "沿革机构", type: "机构" };
    const preSong = {
      ...timepoint(10, 618, "唐初设置"),
      time_type: "pre_song",
    };
    const hierarchyEdges = [{
      id: 30,
      parent: 1,
      child: 2,
      periods: [],
      states: [{ id: 30, subject_timepoint_id: 10, object_timepoint_id: 20 }],
    }];
    const snapshot = buildYearSnapshot(dataFor(entity, [preSong], hierarchyEdges), 1080);
    assert.equal(snapshot.entityIds.has(1), true);
    assert.equal(snapshot.currentTimepointByEntity.get(1), null);
  });

  test("前序模糊时间点上的关系证据不能越过后继废罢事件复活实体", () => {
    const entity = { id: 1, title: "编修所", type: "机构" };
    const hierarchyEdges = [{
      id: 30,
      parent: 1,
      child: 2,
      periods: [],
      states: [{ id: 30, subject_timepoint_id: 10, object_timepoint_id: 20 }],
    }];
    const data = dataFor(entity, [
      {
        ...timepoint(10, 1069, "编修法令"),
        year_end: 1077,
        time_type: "bounded",
        succ_id: 11,
      },
      timepoint(11, 1075, "废罢", { prev_id: 10, lifecycle_effect: "deactivate" }),
    ], hierarchyEdges);
    assert.equal(buildYearSnapshot(data, 1074).entityIds.has(1), true);
    assert.equal(buildYearSnapshot(data, 1074).possibleEntityIds.has(1), true);
    assert.equal(buildYearSnapshot(data, 1080).entityIds.has(1), false);
  });

  test("明确复置会重新激活此前罢废的实体", () => {
    const entity = { id: 1, title: "某院", type: "机构" };
    const snapshot = buildYearSnapshot(dataFor(entity, [
      timepoint(10, 1000, "始置", { lifecycle_effect: "activate" }),
      timepoint(11, 1010, "罢", { lifecycle_effect: "deactivate" }),
      timepoint(12, 1020, "复置", { lifecycle_effect: "activate" }),
    ]), 1020);
    assert.equal(snapshot.entityIds.has(1), true);
  });

  test("复置行在机构会恢复原机构", () => {
    const entity = { id: 1, title: "同文馆", type: "机构" };
    const data = dataFor(entity, [
      timepoint(10, 1074, "创置", { lifecycle_effect: "activate" }),
      timepoint(11, 1129, "罢废", { lifecycle_effect: "deactivate" }),
      timepoint(12, 1133, "复置行在同文馆", { lifecycle_effect: "activate" }),
    ]);
    assert.equal(buildYearSnapshot(data, 1129).entityIds.has(1), false);
    assert.equal(buildYearSnapshot(data, 1133).entityIds.has(1), true);
  });

  test("由旧名复改称为当前实体会重新激活", () => {
    const entity = { id: 1, title: "国子监", type: "机构" };
    const snapshot = buildYearSnapshot(dataFor(entity, [
      timepoint(10, 989, "改称国子学", { lifecycle_effect: "deactivate" }),
      timepoint(11, 994, "由国子学复改称国子监", { prev_id: 10, lifecycle_effect: "activate" }),
    ]), 1080);
    assert.equal(snapshot.entityIds.has(1), true);
  });

  test("拟复置未果不会重新激活实体", () => {
    const entity = { id: 1, title: "某院", type: "机构" };
    const snapshot = buildYearSnapshot(dataFor(entity, [
      timepoint(10, 1000, "始置", { lifecycle_effect: "activate" }),
      timepoint(11, 1010, "罢", { lifecycle_effect: "deactivate" }),
      timepoint(12, 1020, "诏拟复置，因台官谏阻未果", { lifecycle_effect: "ignore" }),
    ]), 1020);
    assert.equal(snapshot.entityIds.has(1), false);
  });

  test("同年设废先后缺证不按 ID 或派生链裁决，后续明确撤销仍生效", () => {
    for (const [offId, onId] of [[9, 3], [3, 9]]) {
      const entity = { id: 1, title: "某院", type: "机构" };
      const off = timepoint(offId, 1050, "罢", { lifecycle_effect: "deactivate" });
      const on = timepoint(onId, 1050, "复", { lifecycle_effect: "activate" });
      for (const [a, b] of [
        [off, on],
        [{ ...on, chain_source: "derived" }, { ...off, prev_id: onId, chain_source: "derived" }],
        [{ ...off, year_start: 1042, time_type: "bounded" }, { ...on, year_start: 1045, year_end: 1045 }],
      ]) {
        const data = dataFor(entity, [a, b, timepoint(11, 1054, "罢", { lifecycle_effect: "deactivate" })]);
        assert.equal(existenceStateOf(buildYearSnapshot(data, 1050), 1), "possible");
        assert.equal(yearEndEntityExistence(data, 1, 1050), "possible");
        assert.equal(yearEndEntityExistence(data, 1, 1054), null);
      }
      assert.equal(yearEndEntityExistence(dataFor(entity, [{ ...on, prev_id: offId }, off]), 1, 1050), "certain");
      assert.equal(yearEndEntityExistence(dataFor(entity, [on, { ...off, prev_id: onId }]), 1, 1050), null);
    }
  });

  test("模糊时段的存废变化到区间上界才保守生效", () => {
    const entity = { id: 1, title: "某院", type: "机构" };
    const data = dataFor(entity, [
      timepoint(10, 1000, "始置", { lifecycle_effect: "activate" }),
      {
        ...timepoint(11, 1010, "消亡", { lifecycle_effect: "deactivate" }),
        year_end: 1015,
        time_type: "bounded",
      },
    ]);
    assert.equal(buildYearSnapshot(data, 1014).entityIds.has(1), true);
    assert.equal(buildYearSnapshot(data, 1015).entityIds.has(1), false);
  });

  test("模糊时段普通见存从下界可能存在，到上界确认存在且保留原始精度", () => {
    const entity = { id: 1, title: "某院", type: "机构" };
    const data = dataFor(entity, [{
      ...timepoint(10, 1010, "掌管文书收发"),
      year_end: 1015,
      time_type: "bounded",
    }]);
    assert.equal(buildYearSnapshot(data, 1009).entityIds.has(1), false);
    for (const year of [1010, 1014]) {
      const possible = buildYearSnapshot(data, year);
      assert.equal(possible.entityIds.has(1), true);
      assert.equal(possible.possibleEntityIds.has(1), true);
    }
    const snapshot = buildYearSnapshot(data, 1015);
    assert.equal(snapshot.entityIds.has(1), true);
    assert.equal(snapshot.possibleEntityIds.has(1), false);
    assert.equal(snapshot.currentTimepointByEntity.get(1)?.time_type, "bounded");
  });

  test("熙宁间见存早于区间上界罢废时，罢前可能存在、罢后不复活", () => {
    const entity = { id: 1, title: "编修诸司敕式所", type: "机构" };
    const data = dataFor(entity, [
      timepoint(10, 1068, "编修诸司敕式", {
        time: "北宋熙宁间", year_end: 1077, time_type: "bounded",
        event_type: "record", lifecycle_effect: "preserve", succ_id: 11,
      }),
      timepoint(11, 1075, "废罢，并入详定一司敕令所", {
        time: "北宋熙宁八年九月", month: 9, prev_id: 10,
        event_type: "incorporate", lifecycle_effect: "deactivate",
      }),
    ]);
    assert.equal(buildYearSnapshot(data, 1067).entityIds.has(1), false);
    for (const moment of [1068, 1074.9999, 1075.5]) {
      const snapshot = buildMomentSnapshot(data, moment);
      assert.equal(snapshot.entityIds.has(1), true);
      assert.equal(snapshot.possibleEntityIds.has(1), true);
      assert.equal(snapshot.currentTimepointByEntity.get(1)?.id, 10);
    }
    for (const moment of [1075.9, 1077, 1080]) {
      const snapshot = buildMomentSnapshot(data, moment);
      assert.equal(snapshot.entityIds.has(1), false);
      assert.equal(snapshot.possibleEntityIds.has(1), false);
    }
    // 查询未来截面后回查旧年，缓存不得把确定或罢废状态带回可能存在期。
    for (const year of [1077, 1068, 1075, 1074, 1067, 1074]) {
      const snapshot = buildYearSnapshot(data, year);
      assert.equal(snapshot.entityIds.has(1), year >= 1068 && year < 1075);
      assert.equal(snapshot.possibleEntityIds.has(1), year >= 1068 && year < 1075);
    }
  });

  test("明确见存能提前确认存在，后续模糊见存不降级", () => {
    const data = dataFor({ id: 1, title: "某院", type: "机构" }, [
      timepoint(10, 1068, "掌管文书", { year_end: 1077, time_type: "bounded", succ_id: 11 }),
      timepoint(11, 1070, "记载编制", { prev_id: 10, succ_id: 12 }),
      timepoint(12, 1072, "仍掌文书", { prev_id: 11, year_end: 1079, time_type: "bounded" }),
    ]);
    assert.equal(buildYearSnapshot(data, 1069).possibleEntityIds.has(1), true);
    for (const year of [1070, 1072, 1077, 1079]) {
      const snapshot = buildYearSnapshot(data, year);
      assert.equal(snapshot.entityIds.has(1), true);
      assert.equal(snapshot.possibleEntityIds.has(1), false);
    }
    // 最后一条记载（1079）之后无罢废记载：仍显示，但只推定存在。
    assert.equal(buildYearSnapshot(data, 1080).entityIds.has(1), true);
    assert.equal(buildYearSnapshot(data, 1080).possibleEntityIds.has(1), true);
  });

  test("模糊设立从下界可能存在，到上界确认存在", () => {
    const data = dataFor({ id: 1, title: "某院", type: "机构" }, [
      timepoint(10, 1010, "始置", {
        year_end: 1015, time_type: "bounded", event_type: "establish", lifecycle_effect: "activate",
      }),
    ]);
    assert.equal(buildYearSnapshot(data, 1009).entityIds.has(1), false);
    assert.equal(buildYearSnapshot(data, 1010).possibleEntityIds.has(1), true);
    assert.equal(buildYearSnapshot(data, 1014).possibleEntityIds.has(1), true);
    const confirmed = buildYearSnapshot(data, 1015);
    assert.equal(confirmed.entityIds.has(1), true);
    assert.equal(confirmed.possibleEntityIds.has(1), false);
  });

  test("确切关系证据能确认此前仅可能存在的机构", () => {
    const data = dataFor({ id: 1, title: "某院", type: "机构" }, [
      timepoint(10, 1068, "掌管文书", { year_end: 1077, time_type: "bounded" }),
      timepoint(11, 1070, "下辖某局"),
    ], [{
      id: 30, parent: 1, child: 2, periods: [],
      states: [{ id: 30, subject_timepoint_id: 11, object_timepoint_id: 20 }],
    }]);
    data.timepoints[2] = [timepoint(20, 1070, "隶属某院")];
    assert.equal(buildYearSnapshot(data, 1069).possibleEntityIds.has(1), true);
    const confirmed = buildYearSnapshot(data, 1070);
    assert.equal(confirmed.entityIds.has(1), true);
    assert.equal(confirmed.possibleEntityIds.has(1), false);
    assert.equal(confirmed.hierarchyEdges.length, 1);
  });

  test("北宋初沿置从计算锚点见存，明确罢废后模糊普通记载不复活", () => {
    const entity = { id: 1, title: "吏部尚书铨", type: "机构" };
    const data = dataFor(entity, [
      timepoint(10, 960, "沿置，掌七品以下文臣选授", {
        time: "北宋初", time_type: "bounded", event_type: "record", lifecycle_effect: "preserve", succ_id: 11,
      }),
      timepoint(11, 981, "废罢，为差遣院所代", {
        prev_id: 10, succ_id: 12, event_type: "abolish", lifecycle_effect: "deactivate",
      }),
      timepoint(12, 990, "追述旧制掌选授之事", {
        prev_id: 11, time_type: "bounded", event_type: "record", lifecycle_effect: "preserve",
      }),
    ]);
    assert.equal(buildYearSnapshot(data, 959).entityIds.has(1), false);
    assert.equal(buildYearSnapshot(data, 960).entityIds.has(1), true);
    assert.equal(buildYearSnapshot(data, 960).possibleEntityIds.has(1), true);
    assert.equal(buildYearSnapshot(data, 980).entityIds.has(1), true);
    assert.equal(buildYearSnapshot(data, 980).possibleEntityIds.has(1), true);
    assert.equal(buildYearSnapshot(data, 981).entityIds.has(1), false);
    assert.equal(buildYearSnapshot(data, 990).entityIds.has(1), false);
  });

  test("首次普通的同时代记载仍可作为存在证据", () => {
    const entity = { id: 1, title: "某院", type: "机构" };
    const snapshot = buildYearSnapshot(dataFor(entity, [
      timepoint(10, 1000, "掌管文书收发"),
    ]), 1000);
    assert.equal(snapshot.entityIds.has(1), true);
  });

  test("端点实体罢废后对应关系也退出快照", () => {
    const entity = { id: 1, title: "上级机构", type: "机构" };
    const hierarchyEdges = [{
      id: 30,
      parent: 1,
      child: 2,
      periods: [],
      states: [{ id: 30, subject_timepoint_id: 10, object_timepoint_id: 20 }],
    }];
    const data = dataFor(entity, [
      timepoint(10, 1000, "始置", { lifecycle_effect: "activate" }),
      timepoint(11, 1010, "罢", { prev_id: 10, lifecycle_effect: "deactivate" }),
      timepoint(12, 1020, "旧址改作仓库", { prev_id: 11 }),
    ], hierarchyEdges);
    assert.equal(buildYearSnapshot(data, 1005).hierarchyEdges.length, 1);
    assert.equal(buildYearSnapshot(data, 1020).hierarchyEdges.length, 0);
  });

  test("有纪年的关系状态可证明无纪年上级在当年存在", () => {
    const parent = { id: 1, title: "上级机构", type: "机构" };
    const undatedParent = {
      id: 10,
      year_start: null,
      year_end: null,
      time_type: "undated",
      event: "下级机构的上级",
      prev_id: null,
    };
    const hierarchyEdges = [{
      id: 30,
      parent: 1,
      child: 2,
      periods: [],
      states: [{ id: 30, subject_timepoint_id: 10, object_timepoint_id: 20 }],
    }];
    const snapshot = buildYearSnapshot(dataFor(parent, [undatedParent], hierarchyEdges), 1000);
    assert.equal(snapshot.entityIds.has(1), true);
    assert.equal(snapshot.hierarchyEdges.length, 1);
  });

  test("关系存在证据不能越过同年或更晚的明确罢废", () => {
    const parent = { id: 1, title: "上级机构", type: "机构" };
    const hierarchyEdges = [{
      id: 30,
      parent: 1,
      child: 2,
      periods: [],
      states: [{ id: 30, subject_timepoint_id: 10, object_timepoint_id: 20 }],
    }];
    const data = dataFor(parent, [
      timepoint(10, 1000, "罢", { lifecycle_effect: "deactivate" }),
    ], hierarchyEdges);
    assert.equal(buildYearSnapshot(data, 1000).entityIds.has(1), false);
  });

  test("明确罢废后更晚的旧关系证据也不能复活实体", () => {
    const parent = { id: 1, title: "名存实废机构", type: "机构" };
    const hierarchyEdges = [{
      id: 30,
      parent: 1,
      child: 2,
      periods: [],
      states: [{ id: 30, subject_timepoint_id: 12, object_timepoint_id: 20 }],
    }];
    const data = dataFor(parent, [
      timepoint(10, 960, "实体官署实废", { lifecycle_effect: "deactivate" }),
      timepoint(12, 1009, "旧名义隶属记载", { prev_id: 10 }),
    ], hierarchyEdges);
    assert.equal(buildYearSnapshot(data, 1080).entityIds.has(1), false);
  });

  test("明确复置后关系证据可继续证明实体存在", () => {
    const parent = { id: 1, title: "重建机构", type: "机构" };
    const hierarchyEdges = [{
      id: 30,
      parent: 1,
      child: 2,
      periods: [],
      states: [{ id: 30, subject_timepoint_id: 12, object_timepoint_id: 20 }],
    }];
    const data = dataFor(parent, [
      timepoint(10, 960, "实体官署实废", { lifecycle_effect: "deactivate" }),
      timepoint(11, 1070, "复置", { prev_id: 10, lifecycle_effect: "activate" }),
      timepoint(12, 1071, "统领下属", { prev_id: 11 }),
    ], hierarchyEdges);
    assert.equal(buildYearSnapshot(data, 1080).entityIds.has(1), true);
    assert.equal(buildYearSnapshot(data, 1080).hierarchyEdges.length, 1);
  });

  test("临时机构只在原文明载的活动时间窗内显示", () => {
    const entity = { id: 1, title: "临时编修所", type: "机构" };
    const data = dataFor(entity, [
      timepoint(10, 1050, "始置", { attr_category: "临时机构", lifecycle_effect: "activate" }),
      timepoint(11, 1053, "继续参定", { prev_id: 10, attr_category: "临时机构" }),
    ]);
    assert.equal(buildYearSnapshot(data, 1052).entityIds.has(1), true);
    assert.equal(buildYearSnapshot(data, 1080).entityIds.has(1), false);
  });

  test("临时机构同月罢复缺日时只在当年保留可能窗口", () => {
    for (const attr_category of ["临时机构", "常设机构"]) {
      const off = timepoint(3, 1050, "罢", { attr_category, month: 3, day: 22, lifecycle_effect: "deactivate" });
      const on = timepoint(1, 1050, "复", { attr_category, month: 3, lifecycle_effect: "activate" });
      for (const points of [[on, off], [off, on]]) {
        const data = dataFor({ id: 1, title: "某院", type: "机构" }, points);
        assert.equal(yearEndEntityExistence(data, 1, 1050), "possible");
        assert.equal(existenceStateOf(buildYearSnapshot(data, 1050), 1), "possible");
        if (attr_category === "临时机构") assert.equal(yearEndEntityExistence(data, 1, 1051), null);
      }
    }
  });

  test("临时机构同年五月设九月罢，在设立后至罢废前按月可见", () => {
    const data = dataFor({ id: 1, title: "修政局", type: "机构" }, [
      timepoint(10, 1132, "置局", {
        month: 5, day: 27, attr_category: "临时机构", event_type: "establish",
        lifecycle_effect: "activate", succ_id: 11,
      }),
      timepoint(11, 1132, "因彗星出现而罢", {
        month: 9, day: 2, prev_id: 10, attr_category: "临时机构",
        event_type: "abolish", lifecycle_effect: "deactivate",
      }),
    ]);
    const at = (month, day = 1) => buildMomentSnapshot(data, 1132 + intraYearFraction(month, false, day));
    assert.equal(at(4).entityIds.has(1), false);
    assert.equal(at(5, 26).entityIds.has(1), false);
    assert.equal(at(5, 27).entityIds.has(1), true);
    for (const month of [6, 7, 8]) assert.equal(at(month).entityIds.has(1), true);
    assert.equal(at(9, 1).entityIds.has(1), true);
    assert.equal(at(9, 2).entityIds.has(1), false);
    assert.equal(at(10).entityIds.has(1), false);
    assert.equal(buildYearSnapshot(data, 1132).entityIds.has(1), false);
    // 查询年末后回查年内，不能把罢废状态带回先前有效月份。
    assert.equal(at(7).entityIds.has(1), true);
  });

  test("临时机构同月设罢仍保留两次变化之间的有效日段", () => {
    const data = dataFor({ id: 1, title: "尚书省详议司", type: "机构" }, [
      timepoint(10, 1126, "始置", {
        month: 4, day: 12, attr_category: "临时机构", lifecycle_effect: "activate", succ_id: 11,
      }),
      timepoint(11, 1126, "因臣僚反对而罢", {
        month: 4, day: 29, prev_id: 10, attr_category: "临时机构", lifecycle_effect: "deactivate",
      }),
    ]);
    const at = day => buildMomentSnapshot(data, 1126 + intraYearFraction(4, false, day));
    assert.equal(at(11).entityIds.has(1), false);
    assert.equal(at(12).entityIds.has(1), true);
    assert.equal(at(20).entityIds.has(1), true);
    assert.equal(at(28).entityIds.has(1), true);
    assert.equal(at(29).entityIds.has(1), false);
    assert.equal(buildYearSnapshot(data, 1126).entityIds.has(1), false);
  });

  test("临时机构跨年明确设罢延续到罢废时刻，罢后普通记载不复活", () => {
    const data = dataFor({ id: 1, title: "临时编修院", type: "机构" }, [
      timepoint(10, 1131, "置院", {
        month: 5, day: 10, attr_category: "临时机构", lifecycle_effect: "activate", succ_id: 11,
      }),
      timepoint(11, 1132, "事毕罢院", {
        month: 4, day: 20, prev_id: 10, attr_category: "临时机构", lifecycle_effect: "deactivate", succ_id: 12,
      }),
      timepoint(12, 1133, "追述编修旧事", {
        prev_id: 11, attr_category: "临时机构", lifecycle_effect: "preserve",
      }),
    ]);
    assert.equal(buildYearSnapshot(data, 1131).entityIds.has(1), true);
    assert.equal(buildMomentSnapshot(data, 1132 + intraYearFraction(3)).entityIds.has(1), true);
    assert.equal(buildMomentSnapshot(data, 1132 + intraYearFraction(4, false, 20)).entityIds.has(1), false);
    assert.equal(buildYearSnapshot(data, 1133).entityIds.has(1), false);
  });

  test("临时机构多次开设之间的空档不被连成连续存在期", () => {
    const entity = { id: 1, title: "临时实录院", type: "机构" };
    const data = dataFor(entity, [
      timepoint(10, 998, "临时开设", { attr_category: "临时机构" }),
      timepoint(11, 1082, "遇修实录临时开设", { prev_id: 10, attr_category: "临时机构" }),
    ]);
    assert.equal(buildYearSnapshot(data, 998).entityIds.has(1), true);
    assert.equal(buildYearSnapshot(data, 1080).entityIds.has(1), false);
    assert.equal(buildYearSnapshot(data, 1082).entityIds.has(1), true);
  });

  test("单次存在证据只证明机构在记载年份存在，不作为持续创建时间", () => {
    const entity = { id: 1, title: "接收机构", type: "机构" };
    const data = dataFor(entity, [
      timepoint(10, 1071, "接收某院职事", { attr_category: "办事机构；单次存在证据" }),
    ]);
    assert.equal(buildYearSnapshot(data, 1070).entityIds.has(1), false);
    assert.equal(buildYearSnapshot(data, 1071).entityIds.has(1), true);
    assert.equal(buildYearSnapshot(data, 1080).entityIds.has(1), false);
  });

  test("带月日的单次存在证据保留当年后续月份，不延长到下一年", () => {
    const data = dataFor({ id: 1, title: "接收机构", type: "机构" }, [
      timepoint(10, 1071, "接收某院职事", {
        month: 6, day: 10, attr_category: "办事机构；单次存在证据", lifecycle_effect: "preserve",
      }),
    ]);
    assert.equal(buildMomentSnapshot(data, 1071 + intraYearFraction(5)).entityIds.has(1), false);
    assert.equal(buildMomentSnapshot(data, 1071 + intraYearFraction(6, false, 10)).entityIds.has(1), true);
    assert.equal(buildMomentSnapshot(data, 1071 + intraYearFraction(9)).entityIds.has(1), true);
    assert.equal(buildYearSnapshot(data, 1071).entityIds.has(1), true);
    assert.equal(buildMomentSnapshot(data, 1072).entityIds.has(1), false);
  });

  test("分设下级时同一父端关系证明上级继续存在", () => {
    const entity = { id: 1, title: "内藏库", type: "机构" };
    const hierarchyEdges = [{
      id: 30,
      parent: 1,
      child: 2,
      periods: [],
      states: [{ id: 30, subject_timepoint_id: 10, object_timepoint_id: 20 }],
    }];
    const snapshot = buildYearSnapshot(dataFor(entity, [
      timepoint(10, 1015, "分为金银、珠玉香药、锦帛、钱四库", { lifecycle_effect: "deactivate", event_type: "split" }),
    ], hierarchyEdges), 1080);
    assert.equal(snapshot.entityIds.has(1), true);
    assert.equal(snapshot.entityIds.has(2), true);
    assert.equal(snapshot.hierarchyEdges.length, 1);
  });

  test("分设关系补在同一链后继节点时上级仍继续存在", () => {
    const entity = { id: 1, title: "左藏库", type: "机构" };
    const hierarchyEdges = [{
      id: 30,
      parent: 1,
      child: 2,
      periods: [],
      states: [{ id: 30, subject_timepoint_id: 11, object_timepoint_id: 20 }],
    }];
    for (const chain_source of [undefined, "derived"]) {
      const snapshot = buildYearSnapshot(dataFor(entity, [
        timepoint(10, 977, "分为三库", { chain_source, succ_id: 11, lifecycle_effect: "deactivate", event_type: "split" }),
        timepoint(11, 993, "下分四类库藏", { chain_source, prev_id: 10 }),
      ], hierarchyEdges), 1080);
      assert.equal(snapshot.entityIds.has(1), true);
      assert.equal(snapshot.hierarchyEdges.length, 1);
    }
  });

  test("有纪年后继生效后前序名称沿演变链全部退出", () => {
    const data = {
      entities: [
        { id: 1, title: "病坊", type: "机构" },
        { id: 2, title: "安乐坊", type: "机构" },
        { id: 3, title: "安济坊", type: "机构" },
      ],
      timepoints: {
        1: [timepoint(10, 1089, "始置", { lifecycle_effect: "activate" })],
        2: [{ id: 20, year_start: null, year_end: null, time_type: "undated", event: "由病坊改名", prev_id: null }],
        3: [timepoint(30, 1104, "由安乐坊赐名")],
      },
      hierarchyEdges: [],
      staffEdges: [],
      evolutionEdges: [
        { source: 1, target: 2, states: [{ subject_timepoint_id: 11, object_timepoint_id: 20 }] },
        { source: 2, target: 3, states: [{ subject_timepoint_id: 21, object_timepoint_id: 30 }] },
      ],
    };
    assert.deepEqual([...buildYearSnapshot(data, 1089).entityIds], [1]);
    assert.deepEqual([...buildYearSnapshot(data, 1104).entityIds], [3]);
  });

  test("前序实体在演变后有更晚明确复置时可以恢复", () => {
    const data = dataFor({ id: 1, title: "旧名机构", type: "机构" }, [
      timepoint(10, 1000, "始置", { lifecycle_effect: "activate" }),
      timepoint(11, 1020, "复置", { lifecycle_effect: "activate" }),
    ]);
    data.entities.push({ id: 3, title: "后继机构", type: "机构" });
    data.timepoints[3] = [timepoint(30, 1010, "改置后成立")];
    data.evolutionEdges = [{
      source: 1,
      target: 3,
      states: [{ subject_timepoint_id: 10, object_timepoint_id: 30 }],
    }];
    assert.equal(buildYearSnapshot(data, 1010).entityIds.has(1), false);
    assert.equal(buildYearSnapshot(data, 1020).entityIds.has(1), true);
  });

  test("有纪年演变形成复归循环时不会在恢复当年再次删除原实体", () => {
    const data = {
      entities: [
        { id: 1, title: "三司", type: "机构" },
        { id: 2, title: "盐铁", type: "机构" },
      ],
      timepoints: {
        1: [
          timepoint(10, 960, "沿旧制设置"),
          timepoint(11, 983, "分为盐铁等三部", { prev_id: 10, lifecycle_effect: "deactivate", event_type: "split" }),
          timepoint(12, 1003, "三部重合为三司", { prev_id: 11, lifecycle_effect: "activate" }),
        ],
        2: [
          timepoint(20, 983, "三司分部时置"),
          timepoint(21, 1003, "重合为三司", { prev_id: 20 }),
        ],
      },
      hierarchyEdges: [],
      staffEdges: [],
      evolutionEdges: [
        { source: 1, target: 2, states: [{ subject_timepoint_id: 11, object_timepoint_id: 20 }] },
        { source: 2, target: 1, states: [{ subject_timepoint_id: 21, object_timepoint_id: 12 }] },
      ],
    };
    assert.equal(buildYearSnapshot(data, 983).entityIds.has(1), false);
    assert.equal(buildYearSnapshot(data, 1003).entityIds.has(1), true);
    assert.equal(buildYearSnapshot(data, 1080).entityIds.has(1), true);
  });

  test("改隶后的新上级罢废时不会自动回退到旧上级，下级保留但不伪造隶属", () => {
    const data = {
      entities: [
        { id: 1, title: "旧上级", type: "机构" },
        { id: 2, title: "新上级", type: "机构" },
        { id: 3, title: "下级机构", type: "机构" },
      ],
      timepoints: {
        1: [timepoint(10, 1000, "始置", { lifecycle_effect: "activate" })],
        2: [
          timepoint(20, 1010, "始置", { lifecycle_effect: "activate" }),
          timepoint(21, 1020, "废罢", { prev_id: 20, lifecycle_effect: "deactivate" }),
        ],
        3: [timepoint(30, 1000, "始置", { lifecycle_effect: "activate" })],
      },
      hierarchyEdges: [
        { id: 40, parent: 1, child: 3, periods: [], states: [{ id: 40, subject_timepoint_id: 10, object_timepoint_id: 30 }] },
        { id: 41, parent: 2, child: 3, periods: [], states: [{ id: 41, subject_timepoint_id: 20, object_timepoint_id: 30 }] },
      ],
      staffEdges: [],
      evolutionEdges: [],
    };
    assert.equal(buildYearSnapshot(data, 1005).hierarchyEdges[0]?.parent, 1);
    assert.equal(buildYearSnapshot(data, 1015).hierarchyEdges[0]?.parent, 2);
    const detached = buildYearSnapshot(data, 1020);
    assert.equal(detached.hierarchyEdges.length, 0);
    assert.equal(detached.entityIds.has(3), true);
    assert.equal(detached.unparentedIds.has(3), true);
    assert.equal(detached.entityIds.has(1), true);
  });

  test("上级罢废不连带隐藏下级及后代，下级自身罢废仍生效", () => {
    const data = {
      entities: [
        { id: 1, title: "临时上级", type: "机构" },
        { id: 2, title: "断档下级", type: "机构" },
        { id: 3, title: "下下级", type: "机构" },
        { id: 4, title: "独立中央机构", type: "机构" },
      ],
      timepoints: {
        1: [
          timepoint(10, 1000, "始置", { lifecycle_effect: "activate" }),
          timepoint(11, 1010, "废罢", { prev_id: 10, lifecycle_effect: "deactivate" }),
        ],
        2: [
          timepoint(20, 1000, "始置", { lifecycle_effect: "activate" }),
          timepoint(21, 1020, "废罢", { prev_id: 20, lifecycle_effect: "deactivate" }),
        ],
        3: [timepoint(30, 1000, "始置", { lifecycle_effect: "activate" })],
        4: [timepoint(40, 1000, "始置", { lifecycle_effect: "activate" })],
      },
      hierarchyEdges: [
        { id: 50, parent: 1, child: 2, periods: [], states: [{ id: 50, subject_timepoint_id: 10, object_timepoint_id: 20 }] },
        { id: 51, parent: 2, child: 3, periods: [], states: [{ id: 51, subject_timepoint_id: 20, object_timepoint_id: 30 }] },
      ],
      staffEdges: [],
      evolutionEdges: [],
    };
    const snapshot = buildYearSnapshot(data, 1010);
    assert.equal(snapshot.entityIds.has(1), false);
    assert.equal(snapshot.entityIds.has(2), true);
    assert.equal(snapshot.entityIds.has(3), true);
    assert.equal(snapshot.entityIds.has(4), true);
    assert.deepEqual([...snapshot.unparentedIds], [2]);
    assert.deepEqual(snapshot.hierarchyEdges.map((edge) => [edge.parent, edge.child]), [[2, 3]]);
    const afterChildAbolition = buildYearSnapshot(data, 1020);
    assert.equal(afterChildAbolition.entityIds.has(2), false);
    assert.equal(afterChildAbolition.entityIds.has(3), true);
    assert.deepEqual([...afterChildAbolition.unparentedIds], [3]);
    assert.equal(afterChildAbolition.hierarchyEdges.length, 0);
  });

  test("同一通用官职可以同时作为多个机构的编制", () => {
    const data = {
      entities: [
        { id: 1, title: "尚书省", type: "机构" },
        { id: 2, title: "中书省", type: "机构" },
        { id: 3, title: "驱使官", type: "官职" },
      ],
      timepoints: {
        1: [timepoint(10, 960, "宋前期设置")],
        2: [timepoint(20, 960, "宋前期设置")],
        3: [
          timepoint(30, 960, "尚书省驱使官三人"),
          timepoint(31, 960, "中书省驱使官三人"),
        ],
      },
      hierarchyEdges: [],
      staffEdges: [
        {
          id: 40,
          org: 1,
          official: 3,
          staff_quota: 3,
          staff_type: "吏",
          periods: [],
          states: [{ id: 40, subject_timepoint_id: 10, object_timepoint_id: 30 }],
        },
        {
          id: 41,
          org: 2,
          official: 3,
          staff_quota: 3,
          staff_type: "吏",
          periods: [],
          states: [{ id: 41, subject_timepoint_id: 20, object_timepoint_id: 31 }],
        },
      ],
      evolutionEdges: [],
      collectiveInstanceEdges: [],
    };
    const snapshot = buildYearSnapshot(data, 1080);
    assert.deepEqual(
      snapshot.staffEdges.map((edge) => [edge.org, edge.official]).sort(),
      [[1, 3], [2, 3]],
    );
  });

  test("层级断档机构持续显示，新上级关系生效后恢复连线", () => {
    const data = {
      entities: [
        { id: 1, title: "旧上级", type: "机构" },
        { id: 2, title: "下级机构", type: "机构" },
        { id: 3, title: "新上级", type: "机构" },
      ],
      timepoints: {
        1: [
          timepoint(10, 1000, "始置", { lifecycle_effect: "activate" }),
          timepoint(11, 1010, "废罢", { prev_id: 10, lifecycle_effect: "deactivate" }),
        ],
        2: [
          timepoint(20, 1000, "始置", { lifecycle_effect: "activate" }),
          timepoint(21, 1020, "改隶新上级", { prev_id: 20 }),
        ],
        3: [timepoint(30, 1020, "始置", { lifecycle_effect: "activate" })],
      },
      hierarchyEdges: [
        { id: 40, parent: 1, child: 2, periods: [], states: [{ id: 40, subject_timepoint_id: 10, object_timepoint_id: 20 }] },
        { id: 41, parent: 3, child: 2, periods: [], states: [{ id: 41, subject_timepoint_id: 30, object_timepoint_id: 21 }] },
      ],
      staffEdges: [],
      evolutionEdges: [],
    };
    assert.equal(buildYearSnapshot(data, 1015).entityIds.has(2), true);
    assert.equal(buildYearSnapshot(data, 1015).unparentedIds.has(2), true);
    const restored = buildYearSnapshot(data, 1020);
    assert.equal(restored.entityIds.has(2), true);
    assert.equal(restored.hierarchyEdges[0]?.parent, 3);
  });

  test("存在未来上级关系的机构在关系生效前保留并标上级未载", () => {
    const data = {
      entities: [
        { id: 1, title: "中央机构", type: "机构" },
        { id: 2, title: "待归属机构", type: "机构" },
        { id: 3, title: "未来上级", type: "机构" },
      ],
      timepoints: {
        1: [timepoint(10, 1000, "始置", { lifecycle_effect: "activate" })],
        2: [timepoint(20, 1000, "始置", { lifecycle_effect: "activate" })],
        3: [timepoint(30, 1020, "始置", { lifecycle_effect: "activate" })],
      },
      hierarchyEdges: [
        { id: 40, parent: 3, child: 2, periods: [], states: [{ id: 40, subject_timepoint_id: 30, object_timepoint_id: 20 }] },
      ],
      staffEdges: [],
      evolutionEdges: [],
    };
    const beforeAffiliation = buildYearSnapshot(data, 1015);
    assert.equal(beforeAffiliation.entityIds.has(1), true);
    assert.equal(beforeAffiliation.entityIds.has(2), true);
    assert.equal(beforeAffiliation.unparentedIds.has(2), true);
    assert.equal(beforeAffiliation.hierarchyEdges.length, 0);
    assert.equal(beforeAffiliation.entityIds.has(3), false);

    const affiliated = buildYearSnapshot(data, 1020);
    assert.equal(affiliated.entityIds.has(2), true);
    assert.equal(affiliated.hierarchyEdges[0]?.parent, 3);
    assert.equal(affiliated.unparentedIds.has(2), false);
  });

  test("附属机构关系叠加于基本隶属且随临时上级退出", () => {
    const data = {
      entities: [
        { id: 1, title: "基本上级", type: "机构" },
        { id: 2, title: "临时提举司", type: "机构" },
        { id: 3, title: "催驱司", type: "机构" },
      ],
      timepoints: {
        1: [timepoint(10, 1000, "始置", { lifecycle_effect: "activate" })],
        2: [
          timepoint(20, 1010, "始置", { lifecycle_effect: "activate" }),
          timepoint(21, 1020, "废罢", { prev_id: 20, lifecycle_effect: "deactivate" }),
        ],
        3: [
          timepoint(30, 1000, "隶基本上级"),
          timepoint(31, 1010, "提举司附属机构", { prev_id: 30 }),
        ],
      },
      hierarchyEdges: [
        { id: 40, parent: 1, child: 3, periods: [], states: [{ id: 40, subject_timepoint_id: 10, object_timepoint_id: 30 }] },
        { id: 41, parent: 2, child: 3, periods: [], states: [{ id: 41, subject_timepoint_id: 20, object_timepoint_id: 31 }] },
      ],
      staffEdges: [],
      evolutionEdges: [],
    };
    assert.deepEqual(
      buildYearSnapshot(data, 1015).hierarchyEdges.map((edge) => edge.parent).sort(),
      [1, 2],
    );
    assert.deepEqual(
      buildYearSnapshot(data, 1020).hierarchyEdges.map((edge) => edge.parent),
      [1],
    );
  });

  test("演变分出后以仍为当前实体复归时重新进入截面", () => {
    const data = {
      entities: [
        { id: 1, title: "崇文院", type: "机构" },
        { id: 2, title: "崇文内院", type: "机构" },
      ],
      timepoints: {
        1: [
          timepoint(10, 978, "始以三馆为崇文院"),
          timepoint(11, 1015, "火灾后分建崇文内院", { prev_id: 10 }),
          timepoint(12, 1031, "内外院合并，仍为崇文院", { prev_id: 11, lifecycle_effect: "activate" }),
        ],
        2: [
          timepoint(20, 1015, "始置", { lifecycle_effect: "activate" }),
          timepoint(21, 1031, "并回崇文院", { prev_id: 20 }),
        ],
      },
      hierarchyEdges: [],
      staffEdges: [],
      evolutionEdges: [
        { source: 1, target: 2, states: [{ subject_timepoint_id: 11, object_timepoint_id: 20 }] },
        { source: 2, target: 1, states: [{ subject_timepoint_id: 21, object_timepoint_id: 12 }] },
      ],
    };
    assert.equal(buildYearSnapshot(data, 1020).entityIds.has(1), false);
    assert.equal(buildYearSnapshot(data, 1031).entityIds.has(1), true);
    assert.equal(buildYearSnapshot(data, 1080).entityIds.has(1), true);
  });

  test("统称改名时旧实例同步退出而新实例按自身时间点进入", () => {
    const data = {
      entities: [
        { id: 1, title: "南、北作坊", type: "机构" },
        { id: 2, title: "北作坊", type: "机构" },
        { id: 3, title: "东、西作坊", type: "机构" },
        { id: 4, title: "西作坊", type: "机构" },
      ],
      timepoints: {
        1: [timepoint(10, 976, "由作坊分为南作坊、北作坊"), timepoint(11, 1070, "改称东、西作坊", { prev_id: 10, lifecycle_effect: "deactivate" })],
        2: [timepoint(20, 976, "由作坊分置")],
        3: [timepoint(30, 1070, "由南、北作坊改称")],
        4: [timepoint(40, 1070, "东、西作坊所指实例")],
      },
      hierarchyEdges: [],
      staffEdges: [],
      evolutionEdges: [
        { source: 1, target: 3, states: [{ subject_timepoint_id: 11, object_timepoint_id: 30 }] },
      ],
      collectiveInstanceEdges: [
        { collective: 1, instance: 2, states: [{ subject_timepoint_id: 10, object_timepoint_id: 20 }] },
        { collective: 3, instance: 4, states: [{ subject_timepoint_id: 30, object_timepoint_id: 40 }] },
      ],
    };
    assert.equal(buildYearSnapshot(data, 1069).entityIds.has(2), true);
    const renamed = buildYearSnapshot(data, 1070);
    assert.equal(renamed.entityIds.has(2), false);
    assert.equal(renamed.entityIds.has(4), true);
  });

  test("统称不进树，其上级直接作为实例的上级（上级管到统称之后才挂）", () => {
    const data = {
      entities: [
        { id: 1, title: "军器监", type: "机构" },
        { id: 2, title: "东、西作坊", type: "机构" },
        { id: 3, title: "西作坊", type: "机构" },
      ],
      timepoints: {
        1: [timepoint(10, 1082, "元丰新制")],
        2: [timepoint(20, 1070, "始称"), timepoint(21, 1082, "隶军器监", { prev_id: 20 })],
        3: [timepoint(30, 1070, "东、西作坊所指实例")],
      },
      hierarchyEdges: [
        { id: 40, parent: 1, child: 2, states: [{ subject_timepoint_id: 10, object_timepoint_id: 21 }] },
      ],
      staffEdges: [],
      evolutionEdges: [],
      collectiveEntityIds: [2],
      collectiveInstanceEdges: [
        { collective: 2, instance: 3, states: [{ subject_timepoint_id: 20, object_timepoint_id: 30 }] },
      ],
    };
    assert.equal(buildYearSnapshot(data, 1080).entityIds.has(3), true);
    const affiliated = buildYearSnapshot(data, 1082);
    assert.equal(affiliated.entityIds.has(2), true);
    assert.equal(affiliated.entityIds.has(3), true);
    assert.deepEqual(affiliated.hierarchyEdges.map((edge) => [edge.parent, edge.child]), [[1, 3]]);
    assert.equal(buildYearSnapshot(data, 1080).hierarchyEdges.length, 0);
  });

  test("实例已有自己的上级时不派生统称上级", () => {
    const data = {
      entities: [
        { id: 1, title: "盐铁", type: "机构" },
        { id: 2, title: "三司盐铁诸案", type: "机构" },
        { id: 3, title: "兵刑案", type: "机构" },
        { id: 4, title: "司农寺", type: "机构" },
      ],
      timepoints: {
        1: [timepoint(10, 960, "宋初")],
        2: [timepoint(20, 960, "宋初")],
        3: [timepoint(30, 960, "宋初")],
        4: [timepoint(40, 960, "宋初")],
      },
      hierarchyEdges: [
        { id: 50, parent: 1, child: 2, states: [{ subject_timepoint_id: 10, object_timepoint_id: 20 }] },
      ],
      staffEdges: [],
      evolutionEdges: [],
      collectiveEntityIds: [2],
      collectiveInstanceEdges: [
        { collective: 2, instance: 3, states: [{ subject_timepoint_id: 20, object_timepoint_id: 30 }] },
      ],
    };
    assert.deepEqual(buildYearSnapshot(data, 970).hierarchyEdges.map((edge) => [edge.parent, edge.child]), [[1, 3]]);
    // 截面索引按数据对象缓存，换一份数据对象再算
    const withOwnParent = {
      ...data,
      hierarchyEdges: [...data.hierarchyEdges, { id: 51, parent: 4, child: 3, states: [{ subject_timepoint_id: 40, object_timepoint_id: 30 }] }],
    };
    assert.deepEqual(buildYearSnapshot(withOwnParent, 970).hierarchyEdges.map((edge) => [edge.parent, edge.child]), [[4, 3]]);
  });

  test("自身有明确起止的下级在上级罢废后仍在存续区间内保留，并标为上级未载", () => {
    // 三司勾院：980 年设，986 年撤；三司 983 年分为三部。
    const data = {
      entities: [
        { id: 1, title: "三司", type: "机构" },
        { id: 2, title: "三司勾院", type: "机构" },
        { id: 3, title: "三司推勘院", type: "机构" },
      ],
      timepoints: {
        1: [timepoint(10, 960, "始置", { lifecycle_effect: "activate" }), timepoint(11, 983, "废罢", { prev_id: 10, lifecycle_effect: "deactivate" })],
        2: [
          timepoint(20, 980, "三部勾院合而为一", { lifecycle_effect: "activate" }),
          timepoint(21, 986, "复分为三部勾院", { prev_id: 20, lifecycle_effect: "deactivate" }),
        ],
        3: [timepoint(30, 975, "始置", { lifecycle_effect: "activate" })],
      },
      hierarchyEdges: [
        { id: 40, parent: 1, child: 2, periods: [], states: [{ id: 40, subject_timepoint_id: 10, object_timepoint_id: 20 }] },
        { id: 41, parent: 1, child: 3, periods: [], states: [{ id: 41, subject_timepoint_id: 10, object_timepoint_id: 30 }] },
      ],
      staffEdges: [],
      evolutionEdges: [],
    };
    const during = buildYearSnapshot(data, 984);
    assert.equal(during.entityIds.has(1), false);
    assert.equal(during.entityIds.has(2), true);
    assert.equal(during.unparentedIds.has(2), true);
    // 上级撤销不能替代下级自身的撤销证据。
    assert.equal(during.entityIds.has(3), true);
    assert.equal(during.unparentedIds.has(3), true);
    // 到自身撤销时刻即退出。
    assert.equal(buildYearSnapshot(data, 986).entityIds.has(2), false);
    // 上级存续时不标上级未载。
    assert.equal(buildYearSnapshot(data, 981).unparentedIds.has(2), false);
  });

  test("随有界存续上级一同保留的下级不标上级未载", () => {
    const data = {
      entities: [
        { id: 1, title: "殿中省", type: "机构" },
        { id: 2, title: "尚食局", type: "机构" },
        { id: 3, title: "太官局", type: "机构" },
      ],
      timepoints: {
        1: [timepoint(10, 1000, "始置", { lifecycle_effect: "activate" }), timepoint(11, 1100, "废罢", { prev_id: 10, lifecycle_effect: "deactivate" })],
        2: [
          timepoint(20, 1050, "始置", { lifecycle_effect: "activate" }),
          timepoint(21, 1125, "废罢", { prev_id: 20, lifecycle_effect: "deactivate" }),
        ],
        3: [timepoint(30, 1050, "始置", { lifecycle_effect: "activate" })],
      },
      hierarchyEdges: [
        { id: 40, parent: 1, child: 2, periods: [], states: [{ id: 40, subject_timepoint_id: 10, object_timepoint_id: 20 }] },
        { id: 41, parent: 2, child: 3, periods: [], states: [{ id: 41, subject_timepoint_id: 20, object_timepoint_id: 30 }] },
      ],
      staffEdges: [],
      evolutionEdges: [],
    };
    const snapshot = buildYearSnapshot(data, 1110);
    assert.equal(snapshot.entityIds.has(2), true);
    assert.equal(snapshot.entityIds.has(3), true);
    assert.deepEqual([...snapshot.unparentedIds], [2]);
  });

  test("由上级拆分而独立的机构标为独立，不标上级未载", () => {
    const data = {
      entities: [
        { id: 1, title: "三司", type: "机构" },
        { id: 2, title: "度支", type: "机构" },
      ],
      timepoints: {
        1: [
          timepoint(10, 960, "始置", { lifecycle_effect: "activate" }),
          timepoint(11, 983, "分为盐铁、度支、户部三部", { prev_id: 10, lifecycle_effect: "deactivate" }),
        ],
        2: [
          timepoint(20, 960, "始置", { lifecycle_effect: "activate" }),
          timepoint(21, 983, "由三司分出，独立治事", { prev_id: 20 }),
        ],
      },
      hierarchyEdges: [
        { id: 40, parent: 1, child: 2, periods: [], states: [{ id: 40, subject_timepoint_id: 10, object_timepoint_id: 20 }] },
      ],
      staffEdges: [],
      evolutionEdges: [
        { source: 1, target: 2, states: [{ subject_timepoint_id: 11, object_timepoint_id: 21 }] },
      ],
    };
    const before = buildYearSnapshot(data, 982);
    assert.equal(before.independentIds.has(2), false);
    const after = buildYearSnapshot(data, 985);
    assert.equal(after.entityIds.has(2), true);
    assert.equal(after.independentIds.has(2), true);
    assert.equal(after.unparentedIds.has(2), false);
  });

  test("有明确始置记载时，早于始置的关系证据不能证明实体已存在", () => {
    // 三司都磨勘司：端拱二年（989）始置；隶属关系一端挂在三司“宋初”，另一端无纪年。
    const data = {
      entities: [
        { id: 1, title: "三司", type: "机构" },
        { id: 2, title: "三司都磨勘司", type: "机构" },
      ],
      timepoints: {
        1: [timepoint(10, 960, "沿五代之制", { lifecycle_effect: "activate" })],
        2: [
          { id: 20, year_start: null, year_end: null, time_type: "undated", event: "三司子司", prev_id: null },
          timepoint(21, 989, "始置三司都磨勘司", { event_type: "establish", lifecycle_effect: "activate" }),
        ],
      },
      hierarchyEdges: [
        { id: 40, parent: 1, child: 2, periods: [], states: [{ id: 40, subject_timepoint_id: 10, object_timepoint_id: 20 }] },
      ],
      staffEdges: [],
      evolutionEdges: [],
    };
    assert.equal(buildYearSnapshot(data, 960).entityIds.has(2), false);
    assert.equal(buildYearSnapshot(data, 988).entityIds.has(2), false);
    assert.equal(buildYearSnapshot(data, 990).entityIds.has(2), true);
  });

  test("上级缺席期间设立的下级不随上级连带隐去，标上级未载", () => {
    // 三司 983 年分为三部、1003 年复合；三司都磨勘司 989 年设立，无撤销记载。
    const data = {
      entities: [
        { id: 1, title: "三司", type: "机构" },
        { id: 2, title: "三司都磨勘司", type: "机构" },
        { id: 3, title: "三司推勘院", type: "机构" },
      ],
      timepoints: {
        1: [
          timepoint(10, 960, "沿置", { lifecycle_effect: "activate" }),
          timepoint(11, 983, "分为三部", { prev_id: 10, lifecycle_effect: "deactivate" }),
          timepoint(12, 1003, "三部重合为三司", { prev_id: 11, lifecycle_effect: "activate" }),
        ],
        2: [timepoint(20, 989, "始置", { event_type: "establish", lifecycle_effect: "activate" })],
        3: [timepoint(30, 975, "始置", { event_type: "establish", lifecycle_effect: "activate" })],
      },
      hierarchyEdges: [
        { id: 40, parent: 1, child: 2, periods: [], states: [{ id: 40, subject_timepoint_id: 10, object_timepoint_id: 20 }] },
        { id: 41, parent: 1, child: 3, periods: [], states: [{ id: 41, subject_timepoint_id: 10, object_timepoint_id: 30 }] },
      ],
      staffEdges: [],
      evolutionEdges: [],
    };
    const during = buildYearSnapshot(data, 995);
    assert.equal(during.entityIds.has(2), true);
    assert.equal(during.unparentedIds.has(2), true);
    // 无论下级设立时上级是否在场，都独立判断下级存续。
    assert.equal(during.entityIds.has(3), true);
    assert.equal(during.unparentedIds.has(3), true);
    const restored = buildYearSnapshot(data, 1005);
    assert.equal(restored.unparentedIds.has(2), false);
    assert.equal(restored.hierarchyEdges.some((edge) => edge.child === 2 && edge.parent === 1), true);
    assert.equal(buildYearSnapshot(data, 985).entityIds.has(2), false);
    // 上级再次罢废也不改变下级的自身存续。
    // 截面索引按数据对象缓存，改数据须用新对象。
    const later = {
      ...data,
      timepoints: {
        ...data.timepoints,
        1: [...data.timepoints[1], timepoint(13, 1082, "罢三司", { prev_id: 12, lifecycle_effect: "deactivate" })],
      },
    };
    assert.equal(buildYearSnapshot(later, 1090).entityIds.has(2), true);
    assert.equal(buildYearSnapshot(later, 1090).unparentedIds.has(2), true);
  });

  test("上级改名期间原下级挂到新名之下，旧名复称后挂回", () => {
    // 淳化四年十月三司改为总计司，五年十二月复为三司；开拆司无撤销记载。
    const data = {
      entities: [
        { id: 1, title: "三司", type: "机构" },
        { id: 2, title: "总计司", type: "机构" },
        { id: 3, title: "三司开拆司", type: "机构" },
      ],
      timepoints: {
        1: [
          timepoint(10, 960, "沿置", { lifecycle_effect: "activate" }),
          timepoint(11, 993, "改为总计司", { prev_id: 10, lifecycle_effect: "deactivate" }),
          timepoint(12, 994, "总计司复为三司", { prev_id: 11, event_type: "restore", lifecycle_effect: "activate", month: 12 }),
        ],
        2: [
          timepoint(20, 993, "由三司改名", { event_type: "rename", lifecycle_effect: "activate" }),
          timepoint(21, 994, "复为三司", { prev_id: 20, lifecycle_effect: "deactivate", month: 12 }),
        ],
        3: [timepoint(30, 960, "宋初已置")],
      },
      hierarchyEdges: [
        { id: 40, parent: 1, child: 3, periods: [], states: [{ id: 40, subject_timepoint_id: 10, object_timepoint_id: 30 }] },
      ],
      staffEdges: [],
      evolutionEdges: [
        { source: 1, target: 2, states: [{ subject_timepoint_id: 11, object_timepoint_id: 20 }] },
        { source: 2, target: 1, states: [{ subject_timepoint_id: 21, object_timepoint_id: 12 }] },
      ],
    };
    const renamed = buildMomentSnapshot(data, 994.5);
    assert.equal(renamed.entityIds.has(1), false);
    assert.equal(renamed.entityIds.has(3), true);
    assert.equal(renamed.unparentedIds.has(3), false);
    assert.deepEqual(
      renamed.hierarchyEdges.filter((edge) => edge.child === 3).map((edge) => [edge.parent, edge.carriedFrom]),
      [[2, 1]],
    );
    const restored = buildYearSnapshot(data, 995);
    assert.deepEqual(restored.hierarchyEdges.filter((edge) => edge.child === 3).map((edge) => edge.parent), [1]);
  });

  test("一对一演变不是改名时下级不转挂，旧名改名后又复置则不再沿用旧改名", () => {
    // 三司职事归户部（并入，不是改名）：下级保留，但不能自动转挂户部。
    const merged = {
      entities: [
        { id: 1, title: "三司", type: "机构" },
        { id: 2, title: "尚书省户部", type: "机构" },
        { id: 3, title: "三司开拆司", type: "机构" },
      ],
      timepoints: {
        1: [timepoint(10, 960, "沿置", { lifecycle_effect: "activate" }), timepoint(11, 1082, "罢三司", { prev_id: 10, lifecycle_effect: "deactivate" })],
        2: [timepoint(20, 1082, "三司职事归户部", { event_type: "duty_transfer", lifecycle_effect: "activate" })],
        3: [timepoint(30, 960, "宋初已置")],
      },
      hierarchyEdges: [
        { id: 40, parent: 1, child: 3, periods: [], states: [{ id: 40, subject_timepoint_id: 10, object_timepoint_id: 30 }] },
      ],
      staffEdges: [],
      evolutionEdges: [{ source: 1, target: 2, states: [{ subject_timepoint_id: 11, object_timepoint_id: 20 }] }],
    };
    assert.equal(buildYearSnapshot(merged, 1090).entityIds.has(3), true);
    assert.equal(buildYearSnapshot(merged, 1090).unparentedIds.has(3), true);
    assert.equal(buildYearSnapshot(merged, 1090).hierarchyEdges.length, 0);

    // 国子监 989 年改国子学、994 年复为国子监；1129 年并入礼部而退出时不能再挂到国子学。
    const school = {
      entities: [
        { id: 1, title: "国子监", type: "机构" },
        { id: 2, title: "国子学", type: "机构" },
        { id: 3, title: "国子监书库", type: "机构" },
      ],
      timepoints: {
        1: [
          timepoint(10, 960, "沿置", { lifecycle_effect: "activate" }),
          timepoint(11, 989, "改为国子学", { prev_id: 10, lifecycle_effect: "deactivate" }),
          timepoint(12, 994, "复为国子监", { prev_id: 11, event_type: "restore", lifecycle_effect: "activate" }),
          timepoint(13, 1129, "并入礼部", { prev_id: 12, lifecycle_effect: "deactivate" }),
        ],
        2: [timepoint(20, 989, "由国子监改名", { event_type: "rename", lifecycle_effect: "activate" })],
        3: [timepoint(30, 960, "宋初已置")],
      },
      hierarchyEdges: [
        { id: 40, parent: 1, child: 3, periods: [], states: [{ id: 40, subject_timepoint_id: 10, object_timepoint_id: 30 }] },
      ],
      staffEdges: [],
      evolutionEdges: [{ source: 1, target: 2, states: [{ subject_timepoint_id: 11, object_timepoint_id: 20 }] }],
    };
    assert.equal(buildYearSnapshot(school, 990).hierarchyEdges.some((edge) => edge.parent === 2 && edge.child === 3), true);
    assert.equal(buildYearSnapshot(school, 1130).entityIds.has(3), true);
    assert.equal(buildYearSnapshot(school, 1130).unparentedIds.has(3), true);
    assert.equal(buildYearSnapshot(school, 1130).hierarchyEdges.length, 0);
  });

  test("官职一对一改名后新名沿用旧名所在机构的编制，复旧名后回到旧名；换阶多对一不沿用", () => {
    const data = {
      entities: [
        { id: 1, title: "尚书省", type: "机构" },
        { id: 2, title: "尚书省左仆射", type: "官职" },
        { id: 3, title: "太宰", type: "官职" },
        { id: 4, title: "给事中", type: "官职" },
        { id: 5, title: "中书舍人", type: "官职" },
        { id: 6, title: "某大夫", type: "官职" },
      ],
      timepoints: {
        1: [timepoint(10, 1082, "元丰新制", { lifecycle_effect: "activate" })],
        2: [
          timepoint(20, 1082, "元丰新制"),
          timepoint(21, 1112, "改名太宰", { prev_id: 20, event_type: "rename", lifecycle_effect: "deactivate" }),
          timepoint(22, 1126, "复旧名", { prev_id: 21, event_type: "rename", lifecycle_effect: "activate" }),
        ],
        3: [
          timepoint(30, 1112, "由左仆射改名", { event_type: "rename", lifecycle_effect: "activate" }),
          timepoint(31, 1126, "复旧名", { prev_id: 30, event_type: "rename", lifecycle_effect: "deactivate" }),
        ],
        4: [timepoint(40, 1082, "元丰新制"), timepoint(41, 1090, "换阶", { prev_id: 40, event_type: "rename", lifecycle_effect: "deactivate" })],
        5: [timepoint(50, 1082, "元丰新制"), timepoint(51, 1090, "换阶", { prev_id: 50, event_type: "rename", lifecycle_effect: "deactivate" })],
        6: [timepoint(60, 1090, "换阶", { event_type: "rename", lifecycle_effect: "activate" })],
      },
      hierarchyEdges: [],
      staffEdges: [2, 4, 5].map((official) => ({
        id: 70 + official, org: 1, official, staff_quota: "1", staff_type: "",
        states: [{ id: 70 + official, subject_timepoint_id: 10, object_timepoint_id: official * 10 }],
      })),
      evolutionEdges: [
        { source: 2, target: 3, states: [{ subject_timepoint_id: 21, object_timepoint_id: 30 }] },
        { source: 3, target: 2, states: [{ subject_timepoint_id: 31, object_timepoint_id: 22 }] },
        { source: 4, target: 6, states: [{ subject_timepoint_id: 41, object_timepoint_id: 60 }] },
        { source: 5, target: 6, states: [{ subject_timepoint_id: 51, object_timepoint_id: 60 }] },
      ],
      collectiveInstanceEdges: [],
    };
    const officials = (year) => buildYearSnapshot(data, year).staffEdges
      .filter((edge) => edge.org === 1).map((edge) => [edge.official, edge.carriedFrom ?? null]);
    assert.deepEqual(officials(1115), [[3, 2]]);
    assert.deepEqual(officials(1127), [[2, null]]);
  });

  test("客省式无纪年上级关系不遮蔽自身有纪年的存续证据", () => {
    const data = {
      entities: [
        { id: 1, title: "台察", type: "机构" },
        { id: 2, title: "客省", type: "机构" },
      ],
      timepoints: {
        1: [
          timepoint(10, null, "客省隶台察", { time_type: "undated" }),
          timepoint(11, 1000, "见存", { lifecycle_effect: "preserve" }),
        ],
        2: [
          timepoint(20, null, "先后隶台察、中书省", { time_type: "undated" }),
          timepoint(21, 1058, "编制定额", { event_type: "staffing_change", lifecycle_effect: "preserve" }),
        ],
      },
      hierarchyEdges: [
        { id: 40, parent: 1, child: 2, periods: [], states: [{ id: 40, subject_timepoint_id: 10, object_timepoint_id: 20 }] },
      ],
      staffEdges: [],
      evolutionEdges: [],
    };
    assert.equal(buildYearSnapshot(data, 1057).entityIds.has(2), false);
    const snapshot = buildYearSnapshot(data, 1058);
    assert.equal(snapshot.entityIds.has(1), true);
    assert.equal(snapshot.entityIds.has(2), true);
    assert.equal(snapshot.unparentedIds.has(2), true);
    assert.equal(snapshot.independentIds.has(2), false);
    assert.equal(snapshot.hierarchyEdges.length, 0);

    // 上级实体未加载也不能抹去下级自身有纪年的证据。
    const missingParent = { ...data, entities: [data.entities[1]], timepoints: { 2: data.timepoints[2] } };
    const partial = buildYearSnapshot(missingParent, 1058);
    assert.equal(partial.entityIds.has(2), true);
    assert.equal(partial.unparentedIds.has(2), true);
    assert.equal(partial.hierarchyEdges.length, 0);
  });

  test("模糊时段罢废不越过其后已恢复的纪年记载", () => {
    const data = dataFor({ id: 1, title: "三衙", type: "机构" }, [
      timepoint(10, 960, "沿置", { succ_id: 11 }),
      timepoint(11, 1127, "体制几近废坏", {
        prev_id: 10, succ_id: 12, year_end: 1162, time_type: "bounded",
        event_type: "abolish", lifecycle_effect: "deactivate",
      }),
      timepoint(12, 1135, "渐次恢复", {
        prev_id: 11, event_type: "restore", lifecycle_effect: "activate",
      }),
    ]);
    assert.equal(buildYearSnapshot(data, 1100).entityIds.has(1), true);
    assert.equal(buildYearSnapshot(data, 1134).entityIds.has(1), false);
    for (const year of [1135, 1162, 1200]) assert.equal(buildYearSnapshot(data, year).entityIds.has(1), true);
  });

  test("本端无年份、年份借自对端事件的关系证据只算可能存在", () => {
    const data = dataFor({ id: 1, title: "鞍作", type: "机构" }, [
      timepoint(10, null, "后苑作生活所所属造作工坊", { time_type: "bounded" }),
    ], [{
      id: 30, parent: 2, child: 1, periods: [],
      states: [{ id: 30, subject_timepoint_id: 20, object_timepoint_id: 10 }],
    }]);
    assert.equal(buildYearSnapshot(data, 999).entityIds.has(1), false);
    const snapshot = buildYearSnapshot(data, 1000);
    assert.equal(snapshot.entityIds.has(1), true);
    assert.equal(snapshot.possibleEntityIds.has(1), true, "借来的年份不能确认存在");
    assert.equal(snapshot.presumedEntityIds.has(1), true, "借年按推定处理，不画虚线");
    // 对端自身有确切年份，仍为确定。
    assert.equal(snapshot.entityIds.has(2), true);
    assert.equal(snapshot.possibleEntityIds.has(2), false);
  });

  test("借年份的关系证据之后出现自身确切记载即转为确定", () => {
    const data = dataFor({ id: 1, title: "某作", type: "机构" }, [
      timepoint(10, null, "所属工坊", { time_type: "bounded", succ_id: 11 }),
      timepoint(11, 1010, "增置工匠", { prev_id: 10 }),
    ], [{
      id: 30, parent: 2, child: 1, periods: [],
      states: [{ id: 30, subject_timepoint_id: 20, object_timepoint_id: 10 }],
    }]);
    assert.equal(buildYearSnapshot(data, 1005).possibleEntityIds.has(1), true);
    assert.equal(buildYearSnapshot(data, 1010).possibleEntityIds.has(1), false);
  });

  test("最后一条记载后推定存在画虚线，南宋无记载也不截断", () => {
    const north = dataFor({ id: 1, title: "某司", type: "机构" }, [timepoint(10, 1050, "置")]);
    assert.equal(buildYearSnapshot(north, 1050).possibleEntityIds.has(1), false);
    assert.equal(buildYearSnapshot(north, 1051).possibleEntityIds.has(1), true);
    assert.equal(buildYearSnapshot(north, 1200).entityIds.has(1), true);
    assert.equal(buildYearSnapshot(north, 1200).possibleEntityIds.has(1), true);
  });

  test("推定存续分档：最后记载后 30 年内为推定，超过 30 年或跨过元丰改制、南渡为弱推定", () => {
    const data = dataFor({ id: 1, title: "某司", type: "机构" }, [timepoint(10, 1000, "置")]);
    const at = year => buildYearSnapshot(data, year);
    assert.equal(at(1000).weakPresumedEntityIds.has(1), false);
    assert.equal(at(1030).possibleEntityIds.has(1), true);
    assert.equal(at(1030).weakPresumedEntityIds.has(1), false);
    assert.equal(at(1031).weakPresumedEntityIds.has(1), true);
    // 1070 年的记载后，未满 30 年但跨过 1082 元丰改制即为弱推定。
    const reform = dataFor({ id: 1, title: "某司", type: "机构" }, [timepoint(10, 1070, "置")]);
    assert.equal(buildYearSnapshot(reform, 1081).weakPresumedEntityIds.has(1), false);
    assert.equal(buildYearSnapshot(reform, 1082).weakPresumedEntityIds.has(1), true);
    assert.equal(buildYearSnapshot(reform, 1082).entityIds.has(1), true, "只降档，不隐藏");
  });

  test("推定存在单独给出：最后一条记载之后进入推定集合，记载期内不在", () => {
    const data = dataFor({ id: 1, title: "某司", type: "机构" }, [timepoint(10, 1000, "置")]);
    assert.equal(buildYearSnapshot(data, 1000).presumedEntityIds.has(1), false);
    assert.equal(buildYearSnapshot(data, 1010).presumedEntityIds.has(1), true);
    assert.equal(buildYearSnapshot(data, 1010).weakPresumedEntityIds.has(1), false);
    assert.equal(buildYearSnapshot(data, 1040).presumedEntityIds.has(1), true);
    assert.equal(buildYearSnapshot(data, 1040).weakPresumedEntityIds.has(1), true);
    // 模糊时期未到终点只是“可能存在”，不是推定。
    const fuzzy = dataFor({ id: 1, title: "某院", type: "机构" }, [
      timepoint(10, 1068, "掌文书", { year_end: 1077, time_type: "bounded" }),
    ]);
    assert.equal(buildYearSnapshot(fuzzy, 1070).possibleEntityIds.has(1), true);
    assert.equal(buildYearSnapshot(fuzzy, 1070).presumedEntityIds.has(1), false);
  });
})();

// ── snapshot_performance ──
await (async () => {
  const test = test_1;
  function fixture() {
    const point = (id, year, event, extra = {}) => ({ id, year_start: year, year_end: year, time_type: 'exact', event, ...extra });
    return {
      entities: [{ id: 1, title: '本司', type: '机构' }, { id: 2, title: '子库', type: '机构' }, { id: 3, title: '临时机构', type: '机构' }],
      timepoints: {
        1: [
          point(10, 980, '始置', { lifecycle_effect: 'activate' }),
          point(11, 990, '分为四库', { prev_id: 10, event_type: 'split', lifecycle_effect: 'deactivate' }),
          point(12, 1005, '废止', { prev_id: 11, lifecycle_effect: 'deactivate' }),
        ],
        2: [point(20, 990, '始置', { lifecycle_effect: 'activate' })],
        3: [point(30, 985, '始置', { attr_category: '临时', year_end: 988, lifecycle_effect: 'activate' })],
      },
      hierarchyEdges: [{ id: 1, parent: 1, child: 2, states: [{ id: 1, effective_year: 995, subject_timepoint_id: 11, object_timepoint_id: 20 }] }],
      staffEdges: [], evolutionEdges: [], collectiveInstanceEdges: [],
    };
  }

  test('局部状态跨时刻复用仍处理迟到父端证据、临时期限和逆向查询', () => {
    const data = fixture();
    for (const moment of [990, 995, 985, 1006, 988, 989, 994, 996, 980, 995]) {
      assert.deepEqual(buildMomentSnapshot(data, moment), buildMomentSnapshot(structuredClone(data), moment));
    }
    assert.equal(buildMomentSnapshot(data, 994).entityIds.has(1), false);
    assert.equal(buildMomentSnapshot(data, 995).entityIds.has(1), true);
    assert.equal(buildMomentSnapshot(data, 988).entityIds.has(3), true);
    assert.equal(buildMomentSnapshot(data, 989).entityIds.has(3), false);
  });

  test('同一实体的事件修订通过新数据对象隔离局部状态缓存', () => {
    const data = fixture();
    assert.equal(buildMomentSnapshot(data, 1006).entityIds.has(1), false);
    const edited = structuredClone(data);
    Object.assign(edited.timepoints[1][2], { event: '复置', lifecycle_effect: 'activate' });
    assert.equal(buildMomentSnapshot(edited, 1006).entityIds.has(1), true);
    assert.equal(buildMomentSnapshot(data, 1006).entityIds.has(1), false);
  });

  test('重复查询不会重新读取实体事件并分类', () => {
    const data = fixture();
    let reads = 0;
    Object.defineProperty(data.timepoints[1][0], 'lifecycle_effect', { get() { reads += 1; return 'activate'; }, enumerable: true });
    buildMomentSnapshot(data, 980);
    const afterColdQuery = reads;
    assert.ok(afterColdQuery > 0);
    for (const moment of [980.1, 981, 982, 980.5]) buildMomentSnapshot(data, moment);
    assert.equal(reads, afterColdQuery);
  });

  test('关系有效时刻只索引一次，跨年查询不重新遍历原始关系状态', () => {
    const data = fixture();
    let reads = 0;
    Object.defineProperty(data.hierarchyEdges[0].states[0], 'effective_year', {
      get() { reads += 1; return 995; }, enumerable: true,
    });
    buildMomentSnapshot(data, 980);
    const initialReads = reads;
    assert.ok(initialReads > 0);
    for (const moment of [995, 981, 1006, 996, 980]) buildMomentSnapshot(data, moment);
    assert.equal(reads, initialReads);
  });

  test('关系索引保留乱序状态的首次可见顺序及同刻去重，逆向查询不污染结果', () => {
    const data = {
      entities: [1, 2, 3, 4].map(id => ({ id, title: `机构${id}`, type: '机构' })),
      timepoints: Object.fromEntries([1, 2, 3, 4].map(id => [id, [{
        id, year_start: 960, year_end: 960, time_type: 'exact', event: '始置',
      }]])),
      hierarchyEdges: [
        { id: 1, parent: 1, child: 2, states: [{ id: 11, effective_year: 990 }] },
        { id: 2, parent: 1, child: 3, periods: [{ start: 970, end: 971 }] },
        { id: 3, parent: 4, child: 2, states: [{ id: 30, effective_year: 975 }, { id: 31, effective_year: 995 }, { id: 32, effective_year: 995 }] },
      ],
      staffEdges: [], evolutionEdges: [], collectiveInstanceEdges: [],
    };
    const edgesAt = moment => buildMomentSnapshot(data, moment).hierarchyEdges.map(edge => [edge.id, edge.parent, edge.child]);
    assert.deepEqual(edgesAt(980), [[2, 1, 3], [30, 4, 2]]);
    assert.deepEqual(edgesAt(990), [[11, 1, 2], [2, 1, 3]]);
    assert.deepEqual(edgesAt(995), [[32, 4, 2], [2, 1, 3]]);
    const snapshot = buildMomentSnapshot(data, 995);
    snapshot.hierarchyEdges[0].parent = 999;
    assert.deepEqual(edgesAt(995), [[32, 4, 2], [2, 1, 3]]);
    assert.deepEqual(edgesAt(980), [[2, 1, 3], [30, 4, 2]]);
  });
})();

// ── song_scope ──
await (async () => {
  const test = test_1;
  test("主系统只向界面保留宋代时间点及有宋代证据的关系", () => {
    const data = filterSongData({
      entities: [{ id: 1 }, { id: 2 }, { id: 3 }],
      timepoints: {
        1: [{ id: 10, time_type: "pre_song" }],
        2: [{ id: 20, time_type: "exact" }],
        3: [{ id: 30, time_type: "pre_song" }],
      },
      hierarchyEdges: [{
        parent: 1,
        child: 2,
        states: [{ subject_timepoint_id: 10, object_timepoint_id: 20 }],
        periods: [],
      }],
      staffEdges: [],
      collectiveInstanceEdges: [{
        id: 42,
        collective: 1,
        instance: 2,
        states: [{ subject_timepoint_id: 10, object_timepoint_id: 20 }],
        periods: [],
      }],
      evolutionEdges: [
        {
          id: 40,
          source: 1,
          target: 3,
          states: [{ subject_timepoint_id: 10, object_timepoint_id: 30 }],
          periods: [],
        },
        {
          id: 41,
          source: 1,
          target: 2,
          states: [{ subject_timepoint_id: 10, object_timepoint_id: 20 }],
          periods: [],
        },
      ],
      changeRelations: [
        {
          id: 50,
          source: 1,
          target: 3,
          source_timepoint_id: 10,
          target_timepoint_id: 30,
        },
        {
          id: 51,
          source: 1,
          target: 2,
          source_timepoint_id: 10,
          target_timepoint_id: 20,
        },
      ],
    });
    assert.deepEqual(data.entities.map((entity) => entity.id), [1, 2]);
    assert.equal(data.timepoints[1].length, 0);
    assert.deepEqual(data.preSongTimepoints[1].map((item) => item.id), [10]);
    assert.equal(data.hierarchyEdges.length, 1);
    assert.equal(data.collectiveInstanceEdges.length, 1);
    assert.deepEqual(data.evolutionEdges.map((edge) => edge.id), [41]);
    assert.equal(data.evolutionEdges[0].states.length, 1);
    assert.deepEqual(data.changeRelations.map((relation) => relation.id), [51]);
    assert.equal(data.changeRelations[0].source_time_visible, false);
    assert.equal(data.changeRelations[0].target_time_visible, true);
  });
})();

// ── split_out_children ──
await (async () => {
  const test = test_1;
  const latestHierarchyStates = [{ parent: 1, child: 2, effective_moment: 960 }];

  const split983 = { sourceEntityId: 1, targetEntityId: 2, effectiveYear: 983.2 };

  const rename993 = { sourceEntityId: 1, targetEntityId: 3, effectiveYear: 993.8 };

  const split994 = { sourceEntityId: 3, targetEntityId: 2, effectiveYear: 994.9 };

  const run = (moment, transitions, activations = {}) => splitOutChildIds({
    latestHierarchyStates,
    entityIds: new Set([2]),
    transitions,
    moment,
    lastActivation: (id) => activations[id] ?? -Infinity,
  });

  test("上级不在、且由上级经前后演变分出的下级视为独立机构", () => {
    assert.deepEqual([...run(990, [split983])], [2]);
  });

  test("分出尚未生效，或上级在分出后重新设立，都不算独立", () => {
    assert.deepEqual([...run(982, [split983])], []);
    assert.deepEqual([...run(993.9, [split983, rename993], { 1: 993.4 })], []);
  });

  test("由上级演变成的后继机构再分出，同样视为独立", () => {
    assert.deepEqual([...run(995, [split983, rename993, split994], { 1: 993.4 })], [2]);
  });

  test("上级仍在时不处理；与上级无演变关系的来源不算", () => {
    assert.deepEqual([...splitOutChildIds({
      latestHierarchyStates,
      entityIds: new Set([1, 2]),
      transitions: [split983],
      moment: 990,
      lastActivation: () => -Infinity,
    })], []);
    assert.deepEqual([...run(990, [{ sourceEntityId: 9, targetEntityId: 2, effectiveYear: 983 }])], []);
  });
})();

// ── undated_evolution_cycle ──
await (async () => {
  const test = test_1;
  function fixture() {
    const point = (id, entity_id, year, event_type, lifecycle_effect) => ({
      id, entity_id, year_start: year, year_end: year,
      time_type: year == null ? 'undated' : 'exact', time: year == null ? '南宋' : `${year}年`,
      event: event_type === 'rename' ? '改名' : '始置', event_type, lifecycle_effect,
      prev_id: null, quotation: '测试证据',
    });
    const timepoints = {
      1: [point(10, 1, 1082, 'establish', 'activate'), point(11, 1, 1112, 'rename', 'deactivate'), point(12, 1, null, 'rename', 'preserve')],
      2: [point(20, 2, 1112, 'rename', 'preserve'), point(21, 2, 1120, 'rename', 'deactivate')],
      3: [point(30, 3, 1120, 'rename', 'preserve'), point(31, 3, null, 'rename', 'deactivate')],
    };
    const edge = (id, source, target, a, b) => ({ id, source, target, periods: [], states: [{ id, subject_timepoint_id: a, object_timepoint_id: b }] });
    return { entities: [1, 2, 3].map(id => ({ id, title: `名称${id}`, type: '机构' })), timepoints,
      evolutionEdges: [edge(1, 1, 2, 11, 20), edge(2, 2, 3, 21, 30), edge(3, 3, 1, 31, 12)],
      hierarchyEdges: [], staffEdges: [], collectiveInstanceEdges: [], collectiveEntityIds: [], changeRelations: [] };
  }

  test('主前端：未定年复名不能提前删除未来后继或提前复活原名', () => {
    const core = fixture();
    for (const [year, ids] of [[1111, [1]], [1112, [2]], [1119, [2]], [1120, [3]], [1121, [3]]]) {
      assert.deepEqual([...buildYearSnapshot(core, year).entityIds], ids, `${year}`);
    }
  });

  test('通用机构沿革保留末次有纪年改名后的根机构区间', () => {
    const out = buildInstitutionSkeleton(fixture(), 1);
    assert.deepEqual(out.meta.case.rootIdentityIds, [1, 2, 3]);
    const last = out.orgs.find(org => org.id === 3);
    assert.equal(last.displayOmission, null);
    assert.ok(last.intervals.some(span => span.start === 1120 && span.end > 1120));
  });

  test('非罢废的职掌移交与改隶类前后演变边不会提前截断来源机构存续', () => {
    const core = {
      entities: [
        { id: 1, title: '太常礼院', type: '机构' },
        { id: 2, title: '太常寺', type: '机构' },
        { id: 3, title: '审官西院', type: '机构' },
      ],
      timepoints: {
        1: [
          { id: 10, entity_id: 1, time: '宋初', year_start: 960, year_end: 997, time_type: 'bounded', event_type: 'record', lifecycle_effect: 'attest', event: '沿置' },
          { id: 11, entity_id: 1, time: '北宋康定元年十一月', year_start: 1040, year_end: 1040, month: 11, time_type: 'exact', event_type: 'duty_transfer', lifecycle_effect: 'attest', event: '太常寺收回部分职事' },
          { id: 12, entity_id: 1, time: '北宋熙宁三年', year_start: 1070, year_end: 1070, time_type: 'exact', event_type: 'affiliation_change', lifecycle_effect: 'attest', event: '礼院归太常寺置局' },
          { id: 13, entity_id: 1, time: '北宋元丰五年五月', year_start: 1082, year_end: 1082, month: 5, time_type: 'exact', event_type: 'abolish', lifecycle_effect: 'deactivate', event: '罢礼院' },
        ],
        2: [
          { id: 20, entity_id: 2, time: '宋初', year_start: 960, year_end: 997, time_type: 'bounded', event_type: 'record', lifecycle_effect: 'attest', event: '沿置' },
          { id: 21, entity_id: 2, time: '北宋康定元年十一月', year_start: 1040, year_end: 1040, month: 11, time_type: 'exact', event_type: 'duty_transfer', lifecycle_effect: 'attest', event: '收回部分职事' },
          { id: 22, entity_id: 2, time: '北宋元丰五年五月', year_start: 1082, year_end: 1082, month: 5, time_type: 'exact', event_type: 'duty_transfer', lifecycle_effect: 'attest', event: '礼院职事罢归' },
        ],
        3: [
          { id: 30, entity_id: 3, time: '北宋熙宁三年五月', year_start: 1070, year_end: 1070, month: 5, time_type: 'exact', event_type: 'establish', lifecycle_effect: 'activate', event: '始置' },
        ],
      },
      hierarchyEdges: [],
      staffEdges: [],
      evolutionEdges: [
        { id: 101, source: 1, target: 2, relation_type: '前后演变', relation_subtype: '职掌·移交', states: [{ id: 101, subject_timepoint_id: 11, object_timepoint_id: 21, relation_subtype: '职掌·移交', effective_year: 1040 }] },
        { id: 102, source: 1, target: 3, relation_type: '前后演变', relation_subtype: '演变·改置', states: [{ id: 102, subject_timepoint_id: 12, object_timepoint_id: 30, relation_subtype: '演变·改置', effective_year: 1070 }] },
        { id: 103, source: 1, target: 2, relation_type: '前后演变', relation_subtype: '职掌·移交', states: [{ id: 103, subject_timepoint_id: 13, object_timepoint_id: 22, relation_subtype: '职掌·移交', effective_year: 1082 }] },
      ],
      timelineRelations: [
        { id: 101, relation_type: '前后演变', relation_subtype: '职掌·移交' },
        { id: 102, relation_type: '前后演变', relation_subtype: '演变·改置' },
        { id: 103, relation_type: '前后演变', relation_subtype: '职掌·移交' },
      ],
    };
    assert.equal(buildYearSnapshot(core, 1050).entityIds.has(1), true, '1040年非罢废职掌移交后太常礼院仍存');
    assert.equal(buildYearSnapshot(core, 1075).entityIds.has(1), true, '1070年改隶见存后太常礼院仍存');
    assert.equal(buildYearSnapshot(core, 1083).entityIds.has(1), false, '1082年罢废后太常礼院退出');
  });

  test("augmentSnapshotWithUndated 以未载年不确定编码补全全部无年份实体与隶属/编制关系且不污染有纪年语义", () => {
    const core = {
      entities: [
        { id: 1, title: "三司", type: "机构" },
        { id: 2, title: "衣料案", type: "机构" },
        { id: 3, title: "左藏库", type: "机构" },
        { id: 4, title: "太府寺", type: "机构" },
        { id: 5, title: "三司无年官", type: "官职" },
        { id: 6, title: "孤立无年司", type: "机构" },
      ],
      timepoints: {
        1: [
          { id: 10, entity_id: 1, time: "宋初", year_start: 960, year_end: 997, time_type: "bounded", event_type: "record", lifecycle_effect: "attest", event: "沿置" },
          { id: 11, entity_id: 1, time: "元丰五年", year_start: 1082, year_end: 1082, time_type: "exact", event_type: "abolish", lifecycle_effect: "deactivate", event: "罢三司" },
          { id: 12, entity_id: 1, time: "原文未载", year_start: null, year_end: null, time_type: "undated", event_type: "record", lifecycle_effect: "attest", event: "隶属" },
        ],
        2: [
          { id: 20, entity_id: 2, time: "原文未载", year_start: null, year_end: null, time_type: "undated", event_type: "record", lifecycle_effect: "attest", event: "隶三司" },
        ],
        3: [
          { id: 30, entity_id: 3, time: "宋初", year_start: 960, year_end: 997, time_type: "bounded", event_type: "record", lifecycle_effect: "attest", event: "沿置" },
          { id: 31, entity_id: 3, time: "原文未载", year_start: null, year_end: null, time_type: "undated", event_type: "record", lifecycle_effect: "attest", event: "隶三司" },
          { id: 32, entity_id: 3, time: "元丰八年", year_start: 1085, year_end: 1085, time_type: "exact", event_type: "affiliation_change", lifecycle_effect: "preserve", event: "隶太府寺" },
        ],
        4: [
          { id: 40, entity_id: 4, time: "宋初", year_start: 960, year_end: 997, time_type: "bounded", event_type: "record", lifecycle_effect: "attest", event: "沿置" },
          { id: 41, entity_id: 4, time: "元丰八年", year_start: 1085, year_end: 1085, time_type: "exact", event_type: "affiliation_change", lifecycle_effect: "preserve", event: "领左藏库" },
        ],
        5: [
          { id: 50, entity_id: 5, time: "原文未载", year_start: null, year_end: null, time_type: "undated", event_type: "record", lifecycle_effect: "attest", event: "编制" },
        ],
        6: [
          { id: 60, entity_id: 6, time: "原文未载", year_start: null, year_end: null, time_type: "undated", event_type: "record", lifecycle_effect: "attest", event: "见存" },
        ],
      },
      hierarchyEdges: [
        { id: 100, parent: 1, child: 2, periods: [], states: [{ id: 100, subject_timepoint_id: 12, object_timepoint_id: 20 }] },
        { id: 101, parent: 1, child: 3, periods: [], states: [{ id: 101, subject_timepoint_id: 12, object_timepoint_id: 31 }] },
        { id: 102, parent: 4, child: 3, periods: [{ start: 1085 }], states: [{ id: 102, subject_timepoint_id: 41, object_timepoint_id: 32 }] },
      ],
      staffEdges: [
        { id: 200, org: 1, official: 5, staff_quota: "", staff_type: "", states: [{ id: 200, subject_timepoint_id: 12, object_timepoint_id: 50 }] },
      ],
      evolutionEdges: [],
      collectiveInstanceEdges: [],
    };

    // 1050 年：三司存续，衣料案（无年子机构）、左藏库（无年隶属三司）、三司无年官、孤立无年司全部可见且标 undated
    const base1050 = buildYearSnapshot(core, 1050);
    assert.equal(base1050.entityIds.has(2), false, "原始 buildYearSnapshot 不被污染");
    const aug1050 = augmentSnapshotWithUndated(core, base1050);
    assert.equal(aug1050.entityIds.has(2), true);
    assert.equal(aug1050.undatedEntityIds.has(2), true);
    assert.equal(existenceStateOf(aug1050, 2), "undated");
    assert.equal(aug1050.hierarchyEdges.some((e) => e.parent === 1 && e.child === 2 && e.undated === true), true);
    assert.equal(aug1050.hierarchyEdges.some((e) => e.parent === 1 && e.child === 3 && e.undated === true), true);
    assert.equal(aug1050.unparentedIds.has(3), false);
    assert.equal(aug1050.staffEdges.some((e) => e.org === 1 && e.official === 5 && e.undated === true), true);
    assert.equal(aug1050.undatedEntityIds.has(5), true);
    assert.equal(aug1050.entityIds.has(6), true);
    assert.equal(aug1050.undatedEntityIds.has(6), true);

    // 1085 年：三司已罢废，衣料案不漂浮到顶层；左藏库已有明确 1085 太府寺上级，不误挂旧三司无年边！
    const aug1085 = augmentSnapshotWithUndated(core, buildYearSnapshot(core, 1085));
    assert.equal(aug1085.entityIds.has(1), false);
    assert.equal(aug1085.entityIds.has(2), false, "上级已罢废时无年子机构不漂浮为根");
    assert.equal(aug1085.hierarchyEdges.some((e) => e.parent === 4 && e.child === 3 && !e.undated), true);
    assert.equal(aug1085.hierarchyEdges.some((e) => e.parent === 1 && e.child === 3), false);
    assert.equal(aug1085.entityIds.has(6), true, "全库无任何上级的纯无年机构仍可见");
  });

  test("bounded 解除关系（revoke/detach）按区间上界生效，与 deactivate / 原子操作对齐而不提前在起点罢废", () => {
    const bounded = { time_type: "bounded", year_start: 1054, year_end: 1056, raw_time: "至和年间" };
    const tpMap = new Map();
    assert.equal(affiliationEffectiveYear({ edge_action: "assign", time: bounded }, tpMap), 1054);
    assert.equal(affiliationEffectiveYear({ edge_action: "attach", time: bounded }, tpMap), 1054);
    assert.equal(affiliationEffectiveYear({ edge_action: "revoke", time: bounded }, tpMap), 1056);
    assert.equal(affiliationEffectiveYear({ edge_action: "detach", time: bounded }, tpMap), 1056);
  });
})();
