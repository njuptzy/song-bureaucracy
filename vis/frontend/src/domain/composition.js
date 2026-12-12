import { timepointMoment, existenceStateOf } from "./snapshot.js";
import { hierarchyTimeState } from "./hierarchy_model.js";

/**
 * 编制关系边生效年份推算工具：遵循 `bounded` 模糊纪年到区间上界才确定已发生的截面规则。
 */
// 编制时间“晚挂”提示：机构在某年截面中已存续，却没有任何编制关系，
// 而它最早的一批编制关系锚定在更晚的年份。辞典常以概述句记载员额
// （如“设监官二人”），抽取时会借用词条中较晚的时间点作锚，截面上便
// 表现为机构长期“空无一官”。这里只找出这批后见编制，供视图以占位
// 方式提示，不改变截面本身的关系选择。

/**
 * 计算单段关系时期记录的确定生效公元年份。
 * @param {{ start?: number, end?: number, time_type?: string }} period 时期记录
 * @returns {number|null} 确定生效年份或 `null`
 */
function periodEffectiveYear(period) {
  if (!Number.isFinite(period?.start)) return null;
  // 与截面规则一致：bounded 纪年到区间上界才确定已发生。
  if (period.time_type === "bounded" && Number.isFinite(period.end)) return period.end;
  return period.start;
}

// 关系生效年取两端时间点中较晚者（与 snapshot.relationEffectiveYear 一致）。
/**
 * 取编制边各时期记录中最晚的确定生效年份。
 * @param {{ periods?: Array<object> }} edge 编制关系边
 * @returns {number|null} 生效年份或 `null`
 */
export function staffEdgeEffectiveYear(edge) {
  const years = (edge?.periods || []).map(periodEffectiveYear).filter(Number.isFinite);
  return years.length ? Math.max(...years) : null;
}

/**
 * @param {object} options
 * @param {number} options.orgId 机构实体 id
 * @param {number} options.year 当前截面年份
 * @param {number} [options.moment] 当前截面时刻（年 + 年内位置）；给出时按时刻比较，
 *   同一年内晚于当前时刻才设的编制也算“后见”（如十月十六日看闰十月二十五日始置的官）
 * @param {(edge) => number|null} [options.edgeMoment] 编制关系的生效时刻，与 moment 配合使用
 * @param {Array} options.currentStaffEdges 截面中该年已选出的编制关系（全部机构）
 * @param {Array} options.allStaffEdges 全量编制关系
 * @returns {Array} 该机构最早一批后见编制，附 deferredYear（及 deferredMoment）；机构当时已有编制时为空
 */
export function deferredStaffFor({
  orgId, year, moment = null, edgeMoment = null, currentStaffEdges, allStaffEdges,
}) {
  if (!Number.isFinite(year)) return [];
  if ((currentStaffEdges || []).some((edge) => edge.org === orgId)) return [];
  const byMoment = Number.isFinite(moment) && typeof edgeMoment === "function";
  const now = byMoment ? moment : year;
  let first = null;
  const future = [];
  for (const edge of allStaffEdges || []) {
    if (edge.org !== orgId) continue;
    const effective = byMoment ? edgeMoment(edge) : staffEdgeEffectiveYear(edge);
    if (effective == null || effective <= now) continue;
    future.push({ edge, effective });
    if (first == null || effective < first) first = effective;
  }
  const byOfficial = new Map();
  for (const { edge, effective } of future) {
    if (effective !== first) continue;
    const current = byOfficial.get(edge.official);
    if (!current || (!current.staff_quota && edge.staff_quota)) {
      byOfficial.set(edge.official, {
        ...edge,
        deferredYear: Math.floor(effective),
        ...(byMoment ? { deferredMoment: effective } : {}),
      });
    }
  }
  return [...byOfficial.values()];
}

/** Reads current dataset/index snapshots on demand; owns no DOM or navigation. */
export function createCompositionModel({ getData, getIndex, getSnapshot, getStepReveal, getObservedEntityId }) {
  function displayStaffFor(entityId) {
    const byOfficial = new Map();
    for (const edge of (getSnapshot()?.staffEdges || getData().staffEdges || []).filter(edge => edge.org === entityId)) {
      const official = getIndex().entityMap.get(edge.official);
      if (!official?.title?.trim() || official.type !== "官职") continue;
      const current = byOfficial.get(edge.official);
      if (!current || (!current.staff_quota && edge.staff_quota)) {
        byOfficial.set(edge.official, edge);
      }
    }
    // 观察对象及任意层下属机构，本步撤去的编制都保留虚影书脊。
    const changes = getStepReveal()?.changes;
    const removed = [
      ...(entityId === getObservedEntityId() ? changes?.staffRemoved || [] : []),
      ...(changes?.descendantStaffChanges || []).filter((item) => item.org === entityId && item.kind === 'removed')
        .map((item) => ({ official: item.official, quota: item.from })),
    ]
        .filter((item) => !byOfficial.has(item.official) && getIndex().entityMap.get(item.official)?.title?.trim())
        .map((item) => ({ org: entityId, official: item.official, staff_quota: item.quota, ghostRemoved: true }));
    return [...byOfficial.values(), ...deferredStaffForView(entityId), ...removed];
  }

  function stepCompositionOfficials(entityId) {
    if (getStepReveal()?.closedCompositionIds?.includes(entityId)) return new Set();
    const changes = getStepReveal()?.changes;
    const officials = new Set();
    if (!changes) return officials;
    if (entityId === getObservedEntityId()) {
      for (const item of [...changes.staffAdded, ...changes.staffRemoved, ...changes.staffChanged]) officials.add(item.official);
    }
    for (const item of changes.descendantStaffChanges || []) {
      if (item.org === entityId) officials.add(item.official);
    }
    const endpoints = new Set((changes.relationChanges || []).flatMap(item => [item.source, item.target]));
    for (const edge of getSnapshot()?.staffEdges || []) {
      if (edge.org === entityId && endpoints.has(edge.official)) officials.add(edge.official);
    }
    return officials;
  }

  function staffEdgeMomentInfo(edge) {
    let best = null;
    for (const state of edge.states || []) {
      let stateBest = null;
      for (const id of [state.subject_timepoint_id, state.object_timepoint_id]) {
        const timepoint = getIndex().timepointRowById.get(id);
        const moment = timepointMoment(timepoint);
        if (moment != null && (!stateBest || moment > stateBest.moment)) stateBest = { moment, timepoint };
      }
      if (stateBest && (!best || stateBest.moment < best.moment)) best = stateBest;
    }
    return best;
  }

  function deferredStaffForView(entityId) {
    const snapshot = getSnapshot();
    if (!snapshot) return [];
    return deferredStaffFor({
      orgId: entityId,
      year: snapshot.year,
      moment: snapshot.moment,
      edgeMoment: (edge) => staffEdgeMomentInfo(edge)?.moment ?? null,
      currentStaffEdges: snapshot.staffEdges,
      allStaffEdges: getData().staffEdges,
    }).filter((edge) => {
      const official = getIndex().entityMap.get(edge.official);
      return official?.title?.trim() && official.type === "官职";
    }).map((edge) => {
      // 同一年内晚设的写月份（书脊上）与月日（提示里），跨年的写年份。
      const timepoint = staffEdgeMomentInfo(edge)?.timepoint;
      const sameYear = edge.deferredYear === snapshot.year;
      const monthText = timepoint?.month_text || "";
      return {
        ...edge,
        deferredShort: sameYear ? (monthText || "年内") : String(edge.deferredYear),
        deferredSuffix: sameYear ? "始见" : "年始见",
        deferredText: sameYear
          ? `${edge.deferredYear}年${monthText}${timepoint?.day_text || ""}`
          : `${edge.deferredYear}年`,
      };
    });
  }
  return { displayStaffFor, stepCompositionOfficials, staffEdgeMomentInfo, deferredStaffForView };
}

/**
 * 编制视图数据建模工具：完成同官职编制边去重、官吏分类、员额汉数字格式化及机构-下属编制树组装。
 */
// 编制视图（画板 4-02）的数据 join 模型。
// 设计稿语义：焦点机构只作为全图大号标题，不生成重复外框；它的直属机构
// （如尚书省吏部）各自成框，每列描边框 = 一个更下级机构，列内是竖排
// 机构名与按官职类型分轨的编制文本（如“郎中一人，书令史三十五人”）。
// 本模块只做纯数据组装，不碰 DOM、不算坐标（坐标见 composition_layout.js）。
// 各层机构一律按数据原本的顺序排列：先按辞典条目行序（source_order），
// 同一条目内抽出的多个机构再按实体 id（即抽取时在原文中的先后），
// 不按名称或制度次序另排。

/**
 * 提取实体的史料原文出现次序编号（缺省返回 `Infinity`）。
 * @param {object|null} entity 实体对象
 * @returns {number} 原文排序序号
 */
function sourceOrderOf(entity) {
  const value = Number(entity?.source_order);
  return Number.isInteger(value) && value > 0 ? value : Infinity;
}

/**
 * 按史料原文出现次序及实体 ID 升序比较两个实体。
 * @param {object} first 实体 A
 * @param {object} second 实体 B
 * @returns {number} 比较差值
 */
function compareByDataOrder(first, second) {
  const orderA = sourceOrderOf(first);
  const orderB = sourceOrderOf(second);
  if (orderA !== orderB) return orderA < orderB ? -1 : 1;
  return Number(first?.id) - Number(second?.id);
}

// staff_type 中属于"吏"序列的值，排序时排在官序列之后（设计稿先官额后吏额）。
const CLERK_TYPES = new Set(["吏", "公吏"]);

const CN_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];

/**
 * 将员额数值或原文字段格式化为带“人”单位的规范标签（1–10 转为汉字数字）。
 * @param {number|string|null} quota 原始员额值
 * @returns {string} 格式化后的员额文本
 */
export function quotaLabel(quota) {
  if (quota == null || quota === "") return "";
  const num = Number(quota);
  if (Number.isInteger(num) && num >= 1 && num <= 10) return `${CN_DIGITS[num]}人`;
  if (Number.isInteger(num) && num > 10) return `${num}人`;
  const text = String(quota).trim();
  if (!text) return "";
  return /员|人$/.test(text) ? text : `${text}人`;
}

// 原设计稿右下角只定义了四种官职视觉编码。数据库里大量 staff_type 仅写作
// “官”或直接写具体差遣名称，不能擅自把它们归为职事官；无法从原值确认时
// 使用 neutral，仍显示原始文字，但不冒充四类中的任何一类。
/**
 * 根据编制类型字符串归类为职事官、差遣、阶官、吏员或中性未标类。
 * @param {string} [staffType] 编制性质文本
 * @returns {'clerk'|'dispatch'|'rank'|'office'|'neutral'} 官职性质分类标识
 */
export function officialKindOf(staffType) {
  const value = String(staffType || "").trim();
  if (!value) return "neutral";
  if (/胥|吏/.test(value)) return "clerk";
  if (/差遣/.test(value)) return "dispatch";
  if (/阶官|散官|寄禄/.test(value)) return "rank";
  if (/职事官/.test(value)) return "duty";
  return "neutral";
}

// 同一官职可能因多个时间点出现多条编制隶属边：一个官职只占一个槽，
// 优先保留带员额的边（与 BureaucracyCanvas.displayStaffFor 同规则）。
/**
 * 对同一机构下指向同一官职实体的多条编制边去重合并（优先保留信息更完整的记录）。
 * @param {Array<object>} edges 原始编制边数组
 * @param {Map<number, object>} entityMap 实体映射表
 * @returns {Array<object>} 去重后的有效官职编制边
 */
export function dedupeStaffEdges(edges, entityMap) {
  const byOfficial = new Map();
  for (const edge of edges || []) {
    const official = entityMap.get(edge.official);
    if (!official?.title?.trim() || official.type !== "官职") continue;
    const current = byOfficial.get(edge.official);
    if (!current || (!current.staff_quota && edge.staff_quota)) {
      byOfficial.set(edge.official, edge);
    }
  }
  return [...byOfficial.values()];
}

/**
 * 生成编制边排序比较器（官员排在胥吏之前，同类中按史料序与名称排序）。
 * @param {Map<number, object>} entityMap 实体映射表
 * @param {(id: number) => string} titleOf 实体名称读取函数
 * @returns {(a: object, b: object) => number} 排序比较函数
 */
function compareStaffEdges(entityMap, titleOf) {
  return (a, b) => {
    const clerkA = CLERK_TYPES.has(a.staff_type) ? 1 : 0;
    const clerkB = CLERK_TYPES.has(b.staff_type) ? 1 : 0;
    if (clerkA !== clerkB) return clerkA - clerkB;
    const quotaA = Number(a.staff_quota);
    const quotaB = Number(b.staff_quota);
    const numA = Number.isFinite(quotaA) ? quotaA : -1;
    const numB = Number.isFinite(quotaB) ? quotaB : -1;
    if (numA !== numB) return numB - numA;
    return titleOf(a.official).localeCompare(titleOf(b.official), "zh");
  };
}

/**
 * 生成单个机构经去重排序后的编制边、展示项数组与汇总文本。
 * @param {Array<object>} edges 编制边列表
 * @param {Map<number, object>} entityMap 实体映射表
 * @param {(id: number) => string} titleOf 名称查询函数
 * @param {string} [emptyText='编制未载'] 无编制记录时的占位文案
 * @returns {{ staff: Array<object>, items: Array<object>, text: string }} 机构编制汇总结构
 */
export function staffTextOf(edges, entityMap, titleOf, emptyText = "编制未载") {
  const staff = dedupeStaffEdges(edges, entityMap).sort(compareStaffEdges(entityMap, titleOf));
  const items = staff.map((edge) => {
    const quota = quotaLabel(edge.staff_quota);
    return {
      officialId: edge.official,
      title: titleOf(edge.official),
      quota,
      text: `${titleOf(edge.official)}${quota}`,
      kind: officialKindOf(edge.staff_type),
      staffType: edge.staff_type || "",
    };
  });
  return {
    staff,
    items,
    text: items.length ? items.map((item) => item.text).join("，") : emptyText,
  };
}

// focus 机构的编制视图模型：
// - selfColumn：focus 自身的直属编制（有编制才出现，设计稿里紧随大号标题）；
// - sections：焦点的全部直接下级机构（有无下级皆然），每个分节只把直接孩子
//   作为 columns，没有下级时 columns 为空；
// - focusDirectLeaves：保留字段供旧调用方读取，恒为空；
// - column.children：更深后代递归保留在直接父列内部，绝不 DFS 展平为同层列。
// 同一实体只进入第一个命中的层级位置（与 hierarchyLevels 的去重规则一致）。
/**
 * 围绕指定焦点机构递归组装自身与下属机构的完整编制视图领域模型。
 * @param {object} options 焦点机构 ID、实体映射、子机构查询与编制边查询函数
 * @returns {object|null} 编制视图模型对象
 */
export function buildCompositionModel({
  focusId,
  entityMap,
  childrenFor,
  staffFor,
  titleOf,
  emptyStaffText = "编制未载",
}) {
  const focus = entityMap.get(focusId);
  if (!focus) return null;

  const columnOf = (id) => {
    const { staff, items, text } = staffTextOf(
      staffFor(id), entityMap, titleOf, emptyStaffText
    );
    return { id, title: titleOf(id), staff, staffItems: items, staffText: text };
  };

  const childEdgesOf = (id) => {
    const byChild = new Map();
    for (const edge of childrenFor(id) || []) {
      const child = entityMap.get(edge.child);
      if (child?.type !== "机构" || byChild.has(edge.child)) continue;
      byChild.set(edge.child, edge);
    }
    return [...byChild.values()].sort((a, b) => compareByDataOrder(
      entityMap.get(a.child), entityMap.get(b.child),
    ));
  };

  const sections = [];
  const focusDirectLeaves = [];

  const buildInstitutionNode = (edge, depth, parentId, parentPathKey, ancestors) => {
    const id = edge.child;
    if (ancestors.has(id)) return null;
    const pathKey = `${parentPathKey}/${edge.id ?? `${parentId}-${id}`}`;
    const node = {
      ...columnOf(id),
      edgeId: edge.id ?? null,
      depth,
      parentId,
      parentPathKey,
      pathKey,
      children: [],
    };
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(id);
    for (const childEdge of childEdgesOf(id)) {
      const child = buildInstitutionNode(childEdge, depth + 1, id, pathKey, nextAncestors);
      if (child) node.children.push(child);
    }
    return node;
  };

  const focusPathKey = `focus:${focusId}`;
  for (const childEdge of childEdgesOf(focusId)) {
    const node = buildInstitutionNode(
      childEdge, 0, focusId, focusPathKey, new Set([focusId])
    );
    if (!node) continue;
    // 焦点的直接下级一律同级成块，不因数据里有无下级而区别对待。
    sections.push({
      ...node,
      columns: node.children,
    });
  }

  const selfStaff = staffTextOf(staffFor(focusId), entityMap, titleOf, emptyStaffText);
  const selfColumn = selfStaff.staff.length
    ? {
      id: focusId,
      title: focus.title,
      staff: selfStaff.staff,
      staffItems: selfStaff.items,
      staffText: selfStaff.text,
    }
    : null;

  return {
    focus: { id: focusId, title: focus.title },
    selfColumn,
    focusDirectLeaves,
    // 兼容旧调用方读取；语义已改为焦点附属列，不再各自生成机构块。
    looseColumns: focusDirectLeaves,
    sections,
  };
}

/**
 * 机构编制状态历时聚合与快照索引缓存工具。
 */
// 编制（机构设某官）在截面中的确定程度，与机构框、演变图色带同一套四级状态：
// certain 确定、presumed 推定、possible 可能、weak 弱推定。
// 一格编制同时表示“机构存在、官职存在、此关系已成立、此关系仍在延续”，取四者中最弱的。

const STRENGTH = { certain: 4, presumed: 3, possible: 2, weak: 1, undated: 0 };
const STRONG_YEARS = 30;
const BREAKPOINTS = [1082, 1127];

/** 两个状态中较弱的一个；null 表示该项不参与。 */
export const weakerState = (a, b) => (a == null ? b : b == null ? a : STRENGTH[a] <= STRENGTH[b] ? a : b);

const indexCache = new WeakMap();
/**
 * 构建并按数据集 `WeakMap` 缓存全部时间点与原始关系的快速查找索引。
 * @param {object} data 核心数据集
 * @returns {{ points: Map<string, object>, owners: Map<string, string>, relations: Map<string, object> }} 编制状态依赖索引
 */
function staffIndex(data) {
  if (indexCache.has(data)) return indexCache.get(data);
  const points = new Map();
  for (const [owner, rows] of Object.entries(data.timepoints || {})) {
    for (const row of rows || []) if (row?.id != null) points.set(row.id, row.entity_id == null ? { ...row, entity_id: Number(owner) } : row);
  }
  const relations = new Map((data.timelineRelations || []).map((row) => [String(row.id), row]));
  const entities = new Map((data.entities || []).map((entity) => [entity.id, entity]));
  const orgsByOfficial = new Map();
  const evidenceByPair = new Map();
  // 模糊时期的记载自区间起点算作见存，与截面中隶属、编制关系的生效时刻一致。
  const momentOf = (row) => (row?.time_type === 'bounded' ? row.year_start : timepointMoment(row));
  for (const edge of data.staffEdges || []) {
    if (!orgsByOfficial.has(edge.official)) orgsByOfficial.set(edge.official, new Set());
    orgsByOfficial.get(edge.official).add(edge.org);
    const key = `${edge.org}:${edge.official}`;
    if (!evidenceByPair.has(key)) evidenceByPair.set(key, []);
    for (const state of edge.states || []) {
      const moments = [state.subject_timepoint_id, state.object_timepoint_id]
        .map((id) => momentOf(points.get(id))).filter(Number.isFinite);
      if (moments.length) evidenceByPair.get(key).push(Math.max(...moments));
    }
  }
  for (const list of evidenceByPair.values()) list.sort((a, b) => a - b);
  const index = { points, relations, entities, orgsByOfficial, evidenceByPair };
  indexCache.set(data, index);
  return index;
}

/** 本机构此官职自己的记载新旧：记载之间确定；最后一条之后推定，超过 30 年或跨过元丰改制、南渡为弱推定。 */
function recordAgeState(evidence, year) {
  let lo = 0, hi = evidence.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (evidence[mid] <= year) lo = mid + 1;
    else hi = mid;
  }
  if (lo === 0) return null;
  const last = evidence[lo - 1];
  if (year < Math.floor(last) + 1) return 'certain';
  let weakFrom = Math.floor(last) + STRONG_YEARS + 1;
  for (const breakpoint of BREAKPOINTS) if (breakpoint > last && breakpoint < weakFrom) weakFrom = breakpoint;
  return year >= weakFrom ? 'weak' : 'presumed';
}

/** 截面中一条编制关系的状态。 */
export function staffEdgeStateOf(data, snapshot, edge) {
  const { points, relations, orgsByOfficial, evidenceByPair } = staffIndex(data);
  const year = snapshot.moment ?? snapshot.year;
  const sourceOfficial = edge.carriedFrom ?? edge.official;
  // 关系时间：模糊时期未到终点为可能；一端年份借自对端为推定。
  const timing = hierarchyTimeState(edge, points, relations, year);
  // 只在本机构设置的官职，官职本身的存续即是这格编制的存续；通用官职（判官、推官等）要看本机构这条编制自己的记载。
  const exclusive = (orgsByOfficial.get(sourceOfficial)?.size ?? 0) <= 1;
  const age = exclusive ? null : recordAgeState(evidenceByPair.get(`${edge.org}:${sourceOfficial}`) || [], year);
  return [existenceStateOf(snapshot, edge.org), existenceStateOf(snapshot, edge.official), timing, age]
    .reduce(weakerState, null) ?? 'certain';
}
