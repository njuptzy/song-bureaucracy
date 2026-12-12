/**
 * AI 动态查询确定性执行引擎与 QuerySpec 规范化模块。
 *
 * 设计分工：
 * - 外层（AI / 规则编译或预设）只负责生成受控的 `QuerySpec` 与建议展示的动态控件列表；
 * - 本模块（内层）完全在前端已加载数据（含草稿实时预览）上执行 0ms 确定性求值，
 *   输出命中实体集、当前截面命中与口径排除差集、按年命中密度直方图（Scented Histogram）
 *   以及可供探索或校勘步进的有序队列（Queue），全程无网络请求且可全量单元测试。
 */

import {
  CHANGE_GROUPS,
  CHANGE_RELATION_TYPES,
  CHANGE_SUBTYPES,
  normalizeChangeType,
  normalizeEventType,
  normalizeRelationType,
  splitChangeTypes,
} from "../../../shared/change_taxonomy.js";
import {
  buildYearSnapshot,
  classifyExistenceEffect,
  compareHistoricalOrder,
  createYearEndExistenceReader,
  createYearEndHierarchyLiteReader,
  effectiveCalendarYear,
  existenceStateOf,
  historicalOrder,
  subdivisionKeepsParent,
} from "./snapshot.js";

export const QUERY_SPEC_VERSION = 1;
export const DEFAULT_EXISTENCE_STATES = Object.freeze(["certain", "possible", "presumed", "weak"]);
export const CONTROL_AXES = Object.freeze(["temporal", "compare", "topology", "taxonomy", "semantic", "epistemic", "audit"]);
export const COMPARE_MODES = Object.freeze(["changed", "added", "removed", "reparented", "persisted"]);
export const TEMPORAL_PATTERNS = Object.freeze([
  { id: "abolish_then_restore", labelKey: "vue.dynamicQuery.patternAbolishThenRestore" },
  { id: "multi_reparent", labelKey: "vue.dynamicQuery.patternMultiReparent" },
]);

const ALLOWED_CATEGORY_SET = new Set(["内廷机构", "中央机构", "路级机构", "州县机构", "军队机构"]);
const ALLOWED_GROUP_SET = new Set(CHANGE_GROUPS.map((group) => group.label));
const ALLOWED_SUBTYPE_SET = new Set(CHANGE_SUBTYPES);
const ALLOWED_EXISTENCE_SET = new Set(DEFAULT_EXISTENCE_STATES);
const ALLOWED_CONTROL_SET = new Set(CONTROL_AXES);
const ALLOWED_COMPARE_MODE_SET = new Set(COMPARE_MODES);
const ALLOWED_PATTERN_SET = new Set(["", "abolish_then_restore", "multi_reparent"]);

/**
 * 面向宋代官制探索与校勘双环的内置快捷预设（零模型依赖、立即可演示）。
 */
export const DYNAMIC_QUERY_PRESETS = Object.freeze([
  {
    id: "yuanfeng-compare",
    titleKey: "vue.dynamicQuery.presetYuanfengCompareTitle",
    subtitleKey: "vue.dynamicQuery.presetYuanfengCompareDesc",
    querySpec: {
      version: 1,
      rawQuery: "元丰改制前后（1080↔1082）中央机构结构对照",
      label: "元丰改制对照 · 1080↔1082",
      temporal: { startYear: 1080, endYear: 1082, yearActive: false, eraLabel: "元丰改制" },
      compare: { enabled: true, baseYear: 1080, targetYear: 1082, mode: "changed" },
      topology: { categories: ["中央机构"], ancestorIds: [], ancestorNames: [], relatedEntityIds: [], relatedEntityNames: [], entityTypes: ["机构"] },
      taxonomy: { groups: [], subtypes: [], temporalPattern: "" },
      semantic: { keywords: [], conceptLabel: "", matchMode: "any" },
      epistemic: {
        existenceStates: ["certain", "possible", "presumed", "weak"],
        includeBounded: true,
        includeUndated: false,
        dutyStates: [],
        onlyPendingReview: false,
        onlyBounded: false,
        onlyUnclassified: false,
      },
      visibleControls: ["compare", "epistemic"],
    },
  },
  {
    id: "nandu-compare",
    titleKey: "vue.dynamicQuery.presetNanduCompareTitle",
    subtitleKey: "vue.dynamicQuery.presetNanduCompareDesc",
    querySpec: {
      version: 1,
      rawQuery: "北宋末与南宋初（1125↔1130）机构结构对照",
      label: "南渡前后对照 · 1125↔1130",
      temporal: { startYear: 1125, endYear: 1130, yearActive: false, eraLabel: "南渡前后" },
      compare: { enabled: true, baseYear: 1125, targetYear: 1130, mode: "changed" },
      topology: { categories: [], ancestorIds: [], ancestorNames: [], relatedEntityIds: [], relatedEntityNames: [], entityTypes: ["机构"] },
      taxonomy: { groups: [], subtypes: [], temporalPattern: "" },
      semantic: { keywords: [], conceptLabel: "", matchMode: "any" },
      epistemic: {
        existenceStates: ["certain", "possible", "presumed", "weak"],
        includeBounded: true,
        includeUndated: false,
        dutyStates: [],
        onlyPendingReview: false,
        onlyBounded: false,
        onlyUnclassified: false,
      },
      visibleControls: ["compare", "epistemic"],
    },
  },
  {
    id: "yuanfeng-restructure",
    titleKey: "vue.dynamicQuery.presetYuanfengTitle",
    subtitleKey: "vue.dynamicQuery.presetYuanfengDesc",
    querySpec: {
      version: 1,
      rawQuery: "元丰改制前后并入或改隶的中央机构",
      label: "元丰改制 · 并入／改隶",
      temporal: { startYear: 1080, endYear: 1086, yearActive: true, eraLabel: "元丰改制" },
      topology: { categories: ["中央机构"], ancestorIds: [], ancestorNames: [], relatedEntityIds: [], relatedEntityNames: [], entityTypes: ["机构"] },
      taxonomy: { groups: [], subtypes: ["并入既有机构", "改隶"], temporalPattern: "" },
      semantic: { keywords: [], conceptLabel: "", matchMode: "any" },
      epistemic: {
        existenceStates: ["certain", "possible", "presumed", "weak"],
        includeBounded: true,
        includeUndated: false,
        dutyStates: [],
        onlyPendingReview: false,
        onlyBounded: false,
        onlyUnclassified: false,
      },
      visibleControls: ["taxonomy", "topology", "epistemic"],
    },
  },
  {
    id: "abolish-then-restore",
    titleKey: "vue.dynamicQuery.presetRestoreTitle",
    subtitleKey: "vue.dynamicQuery.presetRestoreDesc",
    querySpec: {
      version: 1,
      rawQuery: "全宋先撤后复的机构",
      label: "先撤后复机构",
      temporal: { startYear: 960, endYear: 1279, yearActive: false, eraLabel: "" },
      topology: { categories: [], ancestorIds: [], ancestorNames: [], relatedEntityIds: [], relatedEntityNames: [], entityTypes: ["机构"] },
      taxonomy: { groups: [], subtypes: [], temporalPattern: "abolish_then_restore" },
      semantic: { keywords: [], conceptLabel: "", matchMode: "any" },
      epistemic: {
        existenceStates: ["certain", "possible", "presumed", "weak"],
        includeBounded: true,
        includeUndated: false,
        dutyStates: [],
        onlyPendingReview: false,
        onlyBounded: false,
        onlyUnclassified: false,
      },
      visibleControls: ["taxonomy", "epistemic"],
    },
  },
  {
    id: "nandu-transition",
    titleKey: "vue.dynamicQuery.presetNanduTitle",
    subtitleKey: "vue.dynamicQuery.presetNanduDesc",
    querySpec: {
      version: 1,
      rawQuery: "南渡前后存废与隶属发生变动的机构",
      label: "南渡前后 · 存废／隶属",
      temporal: { startYear: 1126, endYear: 1135, yearActive: true, eraLabel: "南渡前后" },
      topology: { categories: [], ancestorIds: [], ancestorNames: [], relatedEntityIds: [], relatedEntityNames: [], entityTypes: ["机构"] },
      taxonomy: { groups: ["存废变化", "隶属变化"], subtypes: [], temporalPattern: "" },
      semantic: { keywords: [], conceptLabel: "", matchMode: "any" },
      epistemic: {
        existenceStates: ["certain", "possible", "presumed", "weak"],
        includeBounded: true,
        includeUndated: false,
        dutyStates: [],
        onlyPendingReview: false,
        onlyBounded: false,
        onlyUnclassified: false,
      },
      visibleControls: ["taxonomy", "epistemic"],
    },
  },
  {
    id: "audit-pending-bounded",
    titleKey: "vue.dynamicQuery.presetAuditTitle",
    subtitleKey: "vue.dynamicQuery.presetAuditDesc",
    querySpec: {
      version: 1,
      rawQuery: "待核或模糊纪年记录校勘队列",
      label: "待核校勘队列",
      temporal: { startYear: 960, endYear: 1279, yearActive: false, eraLabel: "" },
      topology: { categories: [], ancestorIds: [], ancestorNames: [], relatedEntityIds: [], relatedEntityNames: [], entityTypes: ["机构"] },
      taxonomy: { groups: [], subtypes: [], temporalPattern: "" },
      semantic: { keywords: [], conceptLabel: "", matchMode: "any" },
      epistemic: {
        existenceStates: ["certain", "possible", "presumed", "weak"],
        includeBounded: true,
        includeUndated: true,
        dutyStates: [],
        onlyPendingReview: true,
        onlyBounded: false,
        onlyUnclassified: false,
      },
      visibleControls: ["audit", "epistemic"],
    },
  },
]);

function clampYear(value, fallback, yearMin = 960, yearMax = 1279) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(yearMin, Math.min(yearMax, Math.round(num)));
}

function dedupe(list) {
  const out = [];
  const seen = new Set();
  for (const item of list || []) {
    if (item == null || item === "" || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

/**
 * 构造一个干净的默认 `QuerySpec` 对象。
 * @param {{ yearMin?: number, yearMax?: number, rawQuery?: string }} [options]
 * @returns {object}
 */
export function createEmptyQuerySpec({ yearMin = 960, yearMax = 1279, rawQuery = "" } = {}) {
  return {
    version: QUERY_SPEC_VERSION,
    rawQuery: String(rawQuery || "").trim(),
    label: "",
    temporal: {
      startYear: yearMin,
      endYear: yearMax,
      yearActive: false,
      eraLabel: "",
    },
    compare: {
      enabled: false,
      baseYear: null,
      targetYear: null,
      mode: "changed",
    },
    topology: {
      categories: [],
      ancestorIds: [],
      ancestorNames: [],
      relatedEntityIds: [],
      relatedEntityNames: [],
      entityTypes: ["机构"],
    },
    taxonomy: {
      groups: [],
      subtypes: [],
      temporalPattern: "",
    },
    semantic: {
      keywords: [],
      conceptLabel: "",
      matchMode: "any",
    },
    epistemic: {
      existenceStates: [...DEFAULT_EXISTENCE_STATES],
      includeBounded: true,
      includeUndated: false,
      dutyStates: [],
      onlyPendingReview: false,
      onlyBounded: false,
      onlyUnclassified: false,
    },
    visibleControls: ["temporal", "taxonomy", "epistemic"],
  };
}

/**
 * 深度归一化任意 `QuerySpec`（含名称向 ID 解析、年份裁剪与白名单过滤）。
 * @param {object|null|undefined} raw
 * @param {{ yearMin?: number, yearMax?: number, titleMap?: Map<string, object> }} [options]
 * @returns {object}
 */
export function normalizeQuerySpec(raw, { yearMin = 960, yearMax = 1279, titleMap = null } = {}) {
  const base = createEmptyQuerySpec({ yearMin, yearMax });
  if (!raw || typeof raw !== "object") return base;

  const rawTemporal = raw.temporal && typeof raw.temporal === "object" ? raw.temporal : {};
  let startYear = clampYear(rawTemporal.startYear, yearMin, yearMin, yearMax);
  let endYear = clampYear(rawTemporal.endYear, yearMax, yearMin, yearMax);
  if (startYear > endYear) [startYear, endYear] = [endYear, startYear];
  const yearActive = Boolean(rawTemporal.yearActive) || startYear > yearMin || endYear < yearMax;

  const rawTopology = raw.topology && typeof raw.topology === "object" ? raw.topology : {};
  const categories = dedupe((rawTopology.categories || []).map((c) => String(c || "").trim()))
    .filter((c) => ALLOWED_CATEGORY_SET.has(c));
  const entityTypes = dedupe((rawTopology.entityTypes || []).map((t) => String(t || "").trim()))
    .filter((t) => t === "机构" || t === "官职");

  const resolveIds = (ids, names) => {
    const cleanIds = dedupe((ids || []).map((id) => Number(id)).filter((id) => Number.isSafeInteger(id) && id > 0));
    const cleanNames = dedupe((names || []).map((name) => String(name || "").trim()).filter(Boolean));
    if (titleMap) {
      for (const name of cleanNames) {
        const entity = titleMap.get(name);
        if (entity?.id != null && !cleanIds.includes(entity.id)) cleanIds.push(entity.id);
      }
    }
    return { ids: cleanIds, names: cleanNames };
  };
  const ancestors = resolveIds(rawTopology.ancestorIds, rawTopology.ancestorNames);
  const related = resolveIds(rawTopology.relatedEntityIds, rawTopology.relatedEntityNames);

  const rawTaxonomy = raw.taxonomy && typeof raw.taxonomy === "object" ? raw.taxonomy : {};
  const groups = dedupe((rawTaxonomy.groups || []).map((g) => String(g || "").trim()))
    .filter((g) => ALLOWED_GROUP_SET.has(g));
  const subtypes = dedupe((rawTaxonomy.subtypes || []).map((s) => String(s || "").trim()))
    .filter((s) => ALLOWED_SUBTYPE_SET.has(s));
  const temporalPattern = ALLOWED_PATTERN_SET.has(String(rawTaxonomy.temporalPattern || "").trim())
    ? String(rawTaxonomy.temporalPattern || "").trim()
    : "";

  const rawSemantic = raw.semantic && typeof raw.semantic === "object" ? raw.semantic : {};
  const keywords = dedupe((rawSemantic.keywords || []).map((k) => String(k || "").trim()).filter(Boolean)).slice(0, 8);
  const matchMode = rawSemantic.matchMode === "all" ? "all" : "any";

  const rawEpistemic = raw.epistemic && typeof raw.epistemic === "object" ? raw.epistemic : {};
  const rawStates = Array.isArray(rawEpistemic.existenceStates)
    ? dedupe(rawEpistemic.existenceStates.map((s) => String(s || "").trim())).filter((s) => ALLOWED_EXISTENCE_SET.has(s))
    : [...DEFAULT_EXISTENCE_STATES];
  const existenceStates = rawStates.length ? rawStates : [...DEFAULT_EXISTENCE_STATES];
  const dutyStates = dedupe((rawEpistemic.dutyStates || []).map((d) => String(d || "").trim()).filter(Boolean));

  const rawCompare = raw.compare && typeof raw.compare === "object" ? raw.compare : {};
  const compareEnabled = Boolean(rawCompare.enabled);
  const compareMode = ALLOWED_COMPARE_MODE_SET.has(String(rawCompare.mode || "").trim())
    ? String(rawCompare.mode).trim()
    : "changed";
  const compare = compareEnabled
    ? {
      enabled: true,
      baseYear: clampYear(rawCompare.baseYear, 1080, yearMin, yearMax),
      targetYear: clampYear(rawCompare.targetYear, 1082, yearMin, yearMax),
      mode: compareMode,
    }
    : {
      enabled: false,
      baseYear: null,
      targetYear: null,
      mode: "changed",
    };

  const visibleControls = dedupe((raw.visibleControls || []).map((c) => String(c || "").trim()))
    .filter((c) => ALLOWED_CONTROL_SET.has(c));
  if (compare.enabled && !visibleControls.includes("compare")) {
    visibleControls.unshift("compare");
  }

  return {
    version: QUERY_SPEC_VERSION,
    rawQuery: String(raw.rawQuery || "").trim(),
    label: String(raw.label || "").trim(),
    temporal: {
      startYear,
      endYear,
      yearActive,
      eraLabel: String(rawTemporal.eraLabel || "").trim(),
    },
    compare,
    topology: {
      categories,
      ancestorIds: ancestors.ids,
      ancestorNames: ancestors.names,
      relatedEntityIds: related.ids,
      relatedEntityNames: related.names,
      entityTypes: entityTypes.length ? entityTypes : ["机构"],
    },
    taxonomy: {
      groups,
      subtypes,
      temporalPattern,
    },
    semantic: {
      keywords,
      conceptLabel: String(rawSemantic.conceptLabel || "").trim(),
      matchMode,
    },
    epistemic: {
      existenceStates,
      includeBounded: rawEpistemic.includeBounded !== false,
      includeUndated: Boolean(rawEpistemic.includeUndated),
      dutyStates,
      onlyPendingReview: Boolean(rawEpistemic.onlyPendingReview),
      onlyBounded: Boolean(rawEpistemic.onlyBounded),
      onlyUnclassified: Boolean(rawEpistemic.onlyUnclassified),
    },
    visibleControls: visibleControls.length ? visibleControls : ["temporal", "taxonomy", "epistemic"],
  };
}

/**
 * 判断一条搜索框输入更像是自然语言/复合动态查询，还是简单机构/官职字面名称。
 * @param {string} input
 * @param {Array<object>} [literalMatches=[]]
 * @returns {boolean}
 */
export function looksLikeNaturalLanguageQuery(input, literalMatches = []) {
  const text = String(input || "").trim();
  if (!text) return false;
  if (literalMatches.some((item) => item?.title === text)) return false;
  if (text.length >= 6 && !literalMatches.length) return true;
  if (/(9[6-9]\d|1[0-2]\d{2})/.test(text)) return true;
  if (/(元丰|熙宁|南渡|宋初|北宋|南宋|庆历|绍兴|建炎|靖康|并入|改隶|分拆|合并|先撤后复|复置|罢废|始置|待核|模糊|bounded|推定|未归类|下属|职掌|哪些|什么|找出|筛选|对比|比较|对照|相比|差集|新增|裁撤|断绝|延续)/i.test(text)) {
    return true;
  }
  return !literalMatches.length && text.length >= 3;
}

/**
 * 判断规范中是否存在至少一项激活的筛选/口径条件。
 * @param {object|null} spec
 * @returns {boolean}
 */
export function hasStructuredQueryFilters(spec) {
  if (!spec) return false;
  return Boolean(
    spec.compare?.enabled
    || spec.temporal?.yearActive
    || spec.topology?.categories?.length
    || spec.topology?.ancestorIds?.length
    || spec.topology?.relatedEntityIds?.length
    || spec.taxonomy?.groups?.length
    || spec.taxonomy?.subtypes?.length
    || spec.taxonomy?.temporalPattern
    || spec.semantic?.keywords?.length
    || (spec.epistemic?.existenceStates?.length && spec.epistemic.existenceStates.length < DEFAULT_EXISTENCE_STATES.length)
    || spec.epistemic?.includeBounded === false
    || spec.epistemic?.dutyStates?.length
    || spec.epistemic?.onlyPendingReview
    || spec.epistemic?.onlyBounded
    || spec.epistemic?.onlyUnclassified
  );
}

/** 提取一条时间点在统一 7×25 分类体系下的大类与细类集合。 */
function timepointTaxonomy(tp) {
  const groups = new Set();
  const subtypes = new Set();
  let unclassified = false;
  const rawChangeType = String(tp?.change_type || "").trim();
  const rawChangeGroup = String(tp?.change_group || "").trim();

  if (rawChangeType) {
    for (const token of splitChangeTypes(rawChangeType)) {
      if (token === "未细分") {
        unclassified = true;
        for (const g of splitChangeTypes(rawChangeGroup)) {
          if (ALLOWED_GROUP_SET.has(g)) groups.add(g);
        }
        continue;
      }
      const norm = normalizeChangeType(token);
      if (ALLOWED_GROUP_SET.has(norm.group)) groups.add(norm.group);
      if (ALLOWED_SUBTYPE_SET.has(norm.type)) subtypes.add(norm.type);
      if (norm.coarse || norm.type === "未细分" || norm.group === "待核") unclassified = true;
    }
  } else {
    const et = String(tp?.event_type || "").trim();
    if (et && et !== "record") {
      const norm = normalizeEventType(et);
      if (ALLOWED_GROUP_SET.has(norm.group)) groups.add(norm.group);
      if (ALLOWED_SUBTYPE_SET.has(norm.type)) subtypes.add(norm.type);
      if (norm.coarse || norm.type === "未细分") unclassified = true;
    }
  }
  for (const g of splitChangeTypes(rawChangeGroup)) {
    if (ALLOWED_GROUP_SET.has(g)) groups.add(g);
  }
  return { groups, subtypes, unclassified };
}

/** 提取一条演变/变更关系边在统一 7×25 分类体系下的大类与细类集合。 */
function relationTaxonomy(rel) {
  const groups = new Set();
  const subtypes = new Set();
  let unclassified = rel?.classification_status === "unclassified";
  const rawChangeType = String(rel?.change_type || "").trim();
  const rawChangeGroup = String(rel?.change_group || "").trim();

  if (rawChangeType) {
    for (const token of splitChangeTypes(rawChangeType)) {
      if (token === "未细分") {
        unclassified = true;
        continue;
      }
      const norm = normalizeChangeType(token);
      if (ALLOWED_GROUP_SET.has(norm.group)) groups.add(norm.group);
      if (ALLOWED_SUBTYPE_SET.has(norm.type)) subtypes.add(norm.type);
      if (norm.coarse || norm.type === "未细分" || norm.group === "待核") unclassified = true;
    }
  } else {
    const norm = normalizeRelationType(rel?.relation_type, rel?.relation_subtype);
    if (ALLOWED_GROUP_SET.has(norm.group)) groups.add(norm.group);
    if (ALLOWED_SUBTYPE_SET.has(norm.type)) subtypes.add(norm.type);
    if (norm.coarse || norm.type === "未细分" || norm.group === "待核") unclassified = true;
  }
  for (const g of splitChangeTypes(rawChangeGroup)) {
    if (ALLOWED_GROUP_SET.has(g)) groups.add(g);
  }
  return { groups, subtypes, unclassified };
}

/** 提取时间点或关系端点的年度覆盖区间与时间精度类型。 */
function recordTimeBounds(tp) {
  if (!tp) return { start: null, end: null, anchor: null, timeType: "undated" };
  const timeType = String(tp.time_type || "undated").trim() || "undated";
  const start = tp.year_start != null && tp.year_start !== "" && Number.isFinite(Number(tp.year_start))
    ? Number(tp.year_start)
    : null;
  const end = tp.year_end != null && tp.year_end !== "" && Number.isFinite(Number(tp.year_end))
    ? Number(tp.year_end)
    : start;
  const anchor = effectiveCalendarYear(tp) ?? start;
  return { start, end, anchor, timeType };
}

function periodOverlapsWindow(bounds, startYear, endYear) {
  if (bounds.start == null && bounds.end == null) return false;
  const s = bounds.start ?? bounds.end;
  const e = bounds.end ?? bounds.start;
  return s <= endYear && e >= startYear;
}

/** 计算给定祖先机构集合在查询时间窗内（或全宋）的所有下属实体集合（含自身）。 */
function descendantClosure(ancestorIds, hierarchyEdges, temporal) {
  const childrenByParent = new Map();
  for (const edge of hierarchyEdges || []) {
    if (temporal.yearActive && (edge.periods || []).length) {
      const touches = edge.periods.some((p) => {
        const s = p.start ?? p.end;
        const e = p.end ?? p.start;
        return s != null && s <= temporal.endYear && (e ?? s) >= temporal.startYear;
      });
      if (!touches) continue;
    }
    if (!childrenByParent.has(edge.parent)) childrenByParent.set(edge.parent, []);
    childrenByParent.get(edge.parent).push(edge.child);
  }
  const visited = new Set();
  const queue = [...ancestorIds];
  while (queue.length) {
    const current = queue.shift();
    if (visited.has(current)) continue;
    visited.add(current);
    for (const child of childrenByParent.get(current) || []) {
      if (!visited.has(child)) queue.push(child);
    }
  }
  return visited;
}

/** 计算与指定目标实体存在层级、演变或变更关系关联的实体集合（含目标实体自身）。 */
function relatedEntitySet(targetIds, data, temporal) {
  const targets = new Set(targetIds);
  const related = new Set(targetIds);
  const edgeTouches = (periods) => {
    if (!temporal.yearActive || !periods?.length) return true;
    return periods.some((p) => {
      const s = p.start ?? p.end;
      const e = p.end ?? p.start;
      return s != null && s <= temporal.endYear && (e ?? s) >= temporal.startYear;
    });
  };
  for (const edge of data.hierarchyEdges || []) {
    if (!edgeTouches(edge.periods)) continue;
    if (targets.has(edge.parent)) related.add(edge.child);
    if (targets.has(edge.child)) related.add(edge.parent);
  }
  for (const edge of data.evolutionEdges || []) {
    if (!edgeTouches(edge.periods)) continue;
    if (targets.has(edge.source)) related.add(edge.target);
    if (targets.has(edge.target)) related.add(edge.source);
  }
  for (const rel of data.changeRelations || []) {
    const sBounds = recordTimeBounds(rel.source_time);
    const tBounds = recordTimeBounds(rel.target_time);
    if (temporal.yearActive) {
      const hasTime = sBounds.start != null || tBounds.start != null;
      if (hasTime && !periodOverlapsWindow(sBounds, temporal.startYear, temporal.endYear)
        && !periodOverlapsWindow(tBounds, temporal.startYear, temporal.endYear)) {
        continue;
      }
    }
    if (targets.has(rel.source)) related.add(rel.target);
    if (targets.has(rel.target)) related.add(rel.source);
  }
  return related;
}

function patternDate(tp) {
  if (tp.time_type !== "bounded") return String(tp.year_start);
  return tp.year_end > tp.year_start ? `${tp.year_start}–${tp.year_end}` : "模糊纪年";
}

/** 跨期模式扫描全宋；当前截面只影响高亮和直方图。 */
function matchesTemporalPattern(pattern, entityId, timepoints, hierarchyEdges, epistemic) {
  if (!pattern) return { matched: true, anchorYear: null, reason: "" };
  if (pattern === "abolish_then_restore") {
    const dated = timepoints.filter(tp => effectiveCalendarYear(tp) != null
      && (epistemic.includeBounded || tp.time_type !== "bounded")
      && (!epistemic.onlyBounded || tp.time_type === "bounded"));
    const off = dated.filter(tp => classifyExistenceEffect(tp) === "deactivate");
    const on = dated.filter(tp => classifyExistenceEffect(tp) === "activate"
      && (["establish", "restore"].includes(tp.event_type)
        || [...timepointTaxonomy(tp).subtypes].some(s => s === "始置" || s === "复置")));
    if (!off.length || !on.length) return { matched: false };
    const byId = new Map(timepoints.map(tp => [tp.id, tp]));
    let parents;
    let match;
    for (const a of off) {
      if (a.event_type === "split") {
        parents ??= new Set((hierarchyEdges || []).filter(edge => edge.parent === entityId)
          .flatMap(edge => (edge.states || []).map(state => state.subject_timepoint_id)));
        if (subdivisionKeepsParent(a, parents, byId)) continue;
      }
      for (const b of on) {
        if (compareHistoricalOrder(a, b, byId) >= 0) continue;
        const reason = `先撤(${patternDate(a)})后复(${patternDate(b)})`;
        const anchorYear = effectiveCalendarYear(b);
        if (!match || anchorYear < match.anchorYear || (anchorYear === match.anchorYear && reason < match.reason)) {
          match = { matched: true, anchorYear, reason };
        }
      }
    }
    return match ?? { matched: false };
  }

  if (pattern === "multi_reparent") {
    const parents = new Set();
    let latestYear = null;
    for (const edge of hierarchyEdges || []) {
      if (edge.child !== entityId) continue;
      parents.add(edge.parent);
      for (const p of edge.periods || []) {
        if (p.start != null && (latestYear == null || p.start > latestYear)) latestYear = p.start;
      }
    }
    if (parents.size >= 2) {
      return { matched: true, anchorYear: latestYear, reason: `历属 ${parents.size} 个不同上级` };
    }
    const reparentTps = (timepoints || []).filter((tp) => {
      const tax = timepointTaxonomy(tp);
      return tax.subtypes.has("改隶") || tp.event_type === "affiliation_change";
    });
    if (reparentTps.length >= 2) {
      const anchor = recordTimeBounds(reparentTps.at(-1)).anchor;
      return { matched: true, anchorYear: anchor, reason: `多次改隶记载（${reparentTps.length} 次）` };
    }
    return { matched: false, anchorYear: null, reason: "" };
  }

  return { matched: true, anchorYear: null, reason: "" };
}

function recordMatchesYear(bounds, targetYear) {
  if (targetYear == null) return true;
  if (bounds.anchor === targetYear) return true;
  if (bounds.start != null && bounds.end != null && bounds.start <= targetYear && bounds.end >= targetYear) {
    // 区间长度超过 15 年的极宽泛朝代/模糊区间只按锚点年触发，防止整朝每一年的图都被点亮
    return (bounds.end - bounds.start) <= 15;
  }
  return false;
}

function recordMatchedYears(bounds, yearMin, yearMax) {
  const years = new Set();
  if (bounds.anchor != null && bounds.anchor >= yearMin && bounds.anchor <= yearMax) {
    years.add(Math.round(bounds.anchor));
  }
  if (bounds.start != null && bounds.end != null && (bounds.end - bounds.start) <= 15) {
    const lo = Math.max(yearMin, Math.round(bounds.start));
    const hi = Math.min(yearMax, Math.round(bounds.end));
    for (let y = lo; y <= hi; y += 1) years.add(y);
  }
  return years;
}

function entityCategoryOf(entity) {
  return entity?.type === "机构" ? (entity.category || "中央机构") : "";
}

function buildSnapshotParentMap(snap, validEntityIds) {
  const parents = new Map();
  for (const edge of snap?.hierarchyEdges || []) {
    if (!validEntityIds.has(edge.parent) || !validEntityIds.has(edge.child)) continue;
    if (!parents.has(edge.child)) parents.set(edge.child, new Set());
    parents.get(edge.child).add(edge.parent);
  }
  const sorted = new Map();
  for (const [childId, set] of parents.entries()) {
    sorted.set(childId, [...set].sort((a, b) => a - b));
  }
  return sorted;
}

function sameSortedIdList(a = [], b = []) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

const compareHistogramCache = new WeakMap();

function getCachedCompareHistogram(data, cacheKey, builder) {
  let byKey = compareHistogramCache.get(data);
  if (!byKey) {
    byKey = new Map();
    compareHistogramCache.set(data, byKey);
  }
  if (byKey.has(cacheKey)) return byKey.get(cacheKey);
  const built = builder();
  if (byKey.size >= 24) {
    const oldest = byKey.keys().next().value;
    if (oldest !== undefined) byKey.delete(oldest);
  }
  byKey.set(cacheKey, built);
  return built;
}

/**
 * 双年结构对照 / 差集求值引擎：
 * 严格比较 `baseYear` 与 `targetYear` 两年截面（遵循当前存续口径），计算每个机构属于
 * 新增(`added`) / 裁撤(`removed`) / 改隶(`reparented`) / 延续(`persisted`)，并生成
 * 960–1279 逐年相对 `baseYear` 的柱图分布与可步进队列。
 */
function evaluateCompareDynamicQuery({
  data,
  index,
  spec,
  snapshot,
  activeYear,
  activeCategory,
  yearMin,
  yearMax,
}) {
  const entityMap = index?.entityMap || new Map((data.entities || []).map((entity) => [entity.id, entity]));
  const seatIds = index?.seatEntityIds || new Set();
  const collectiveIds = index?.collectiveEntityIds || new Set(data.collectiveEntityIds || []);
  const allowedTypes = new Set(spec.topology.entityTypes);
  const allowedCategories = new Set(spec.topology.categories);
  const allowedExistence = new Set(spec.epistemic.existenceStates);

  const baseYear = clampYear(spec.compare.baseYear, Math.max(yearMin, (activeYear ?? 1082) - 2), yearMin, yearMax);
  const targetYear = activeYear ?? clampYear(spec.compare.targetYear, 1082, yearMin, yearMax);
  const mode = spec.compare.mode || "changed";

  const baseSnapshot = buildYearSnapshot(data, baseYear);
  const targetSnapshot = (snapshot && activeYear === targetYear)
    ? snapshot
    : buildYearSnapshot(data, targetYear);

  const aliveWithCaliber = (snap, entityId) => {
    if (!snap?.entityIds?.has(entityId)) return false;
    const state = existenceStateOf(snap, entityId);
    return !state || allowedExistence.has(state);
  };

  const validBaseIds = new Set();
  const validTargetIds = new Set();
  for (const entity of data.entities || []) {
    if (entity.type !== "机构" || seatIds.has(entity.id) || collectiveIds.has(entity.id)) continue;
    if (aliveWithCaliber(baseSnapshot, entity.id)) validBaseIds.add(entity.id);
    if (aliveWithCaliber(targetSnapshot, entity.id)) validTargetIds.add(entity.id);
  }
  const baseParentsMap = buildSnapshotParentMap(baseSnapshot, validBaseIds);
  const targetParentsMap = buildSnapshotParentMap(targetSnapshot, validTargetIds);

  const ancestorSet = spec.topology.ancestorIds.length
    ? descendantClosure(
      spec.topology.ancestorIds,
      [...(baseSnapshot.hierarchyEdges || []), ...(targetSnapshot.hierarchyEdges || [])],
      { yearActive: false, startYear: yearMin, endYear: yearMax },
    )
    : null;
  const relatedSet = spec.topology.relatedEntityIds.length
    ? relatedEntitySet(spec.topology.relatedEntityIds, data, { yearActive: false, startYear: yearMin, endYear: yearMax })
    : null;

  const titleOf = (id) => entityMap.get(id)?.title || `#${id}`;
  const modeIncludesKind = (kind) => (
    mode === "changed"
      ? (kind === "added" || kind === "removed" || kind === "reparented")
      : mode === kind
  );

  const matchedEntityIds = new Set();
  const snapshotMatchedEntityIds = new Set();
  const excludedByEpistemicIds = new Set();
  const categoryCounts = {};
  const diffByEntityId = new Map();
  const addedIds = new Set();
  const removedIds = new Set();
  const reparentedIds = new Set();
  const persistedIds = new Set();
  const visibleRemovedGhosts = [];
  const candidateEntities = [];

  const counts = { changed: 0, added: 0, removed: 0, reparented: 0, persisted: 0 };
  const totalCounts = { changed: 0, added: 0, removed: 0, reparented: 0, persisted: 0 };
  const queueItems = [];
  const currentYearQueueItems = [];

  for (const entity of data.entities || []) {
    if (!allowedTypes.has(entity.type)) continue;
    if (seatIds.has(entity.id) || collectiveIds.has(entity.id)) continue;
    const entityCat = entityCategoryOf(entity);
    if (allowedCategories.size && entity.type === "机构" && !allowedCategories.has(entityCat)) continue;
    if (ancestorSet && !ancestorSet.has(entity.id)) continue;
    if (relatedSet && !relatedSet.has(entity.id)) continue;

    if (spec.semantic.keywords.length) {
      const entityTimepoints = data.timepoints?.[String(entity.id)] || [];
      const dictSummary = data.dictionaryDefinitions?.[entity.title]?.summary || "";
      const corpus = [
        entity.title,
        dictSummary,
        ...entityTimepoints.map((tp) => `${tp.event || ""} ${tp.attr_category || ""} ${tp.attr_nature || ""} ${tp.attr_system || ""}`),
      ].join(" ");
      const hits = spec.semantic.keywords.filter((kw) => corpus.includes(kw));
      const semanticOk = spec.semantic.matchMode === "all"
        ? hits.length === spec.semantic.keywords.length
        : hits.length > 0;
      if (!semanticOk) continue;
    }

    const inBaseRaw = Boolean(baseSnapshot?.entityIds?.has(entity.id));
    const inTargetRaw = Boolean(targetSnapshot?.entityIds?.has(entity.id));
    const inBase = aliveWithCaliber(baseSnapshot, entity.id);
    const inTarget = aliveWithCaliber(targetSnapshot, entity.id);

    const inSelectedCategory = activeCategory == null || entityCat === activeCategory;
    if (inSelectedCategory) {
      candidateEntities.push({ entity, entityCat, inBase });
    }

    if ((inBaseRaw && !inBase) || (inTargetRaw && !inTarget)) {
      if (!inBase && !inTarget) {
        excludedByEpistemicIds.add(entity.id);
        continue;
      }
    }
    if (!inBase && !inTarget) continue;

    let kind = "persisted";
    const baseParents = baseParentsMap.get(entity.id) || [];
    const targetParents = targetParentsMap.get(entity.id) || [];
    if (!inBase && inTarget) {
      kind = "added";
      addedIds.add(entity.id);
    } else if (inBase && !inTarget) {
      kind = "removed";
      removedIds.add(entity.id);
    } else if (!sameSortedIdList(baseParents, targetParents)) {
      kind = "reparented";
      reparentedIds.add(entity.id);
    } else {
      kind = "persisted";
      persistedIds.add(entity.id);
    }

    const fromTitles = baseParents.map(titleOf);
    const toTitles = targetParents.map(titleOf);
    const diffInfo = {
      kind,
      baseParents,
      fromParents: baseParents,
      toParents: targetParents,
      fromTitles,
      toTitles,
    };
    diffByEntityId.set(entity.id, diffInfo);

    totalCounts[kind] += 1;
    if (kind !== "persisted") totalCounts.changed += 1;
    if (inSelectedCategory) {
      counts[kind] += 1;
      if (kind !== "persisted") counts.changed += 1;
    }

    if (!modeIncludesKind(kind)) continue;

    matchedEntityIds.add(entity.id);
    if (entityCat) {
      categoryCounts[entityCat] = (categoryCounts[entityCat] || 0) + 1;
    }

    if (kind === "removed") {
      visibleRemovedGhosts.push({
        id: entity.id,
        title: entity.title,
        category: entityCat,
        baseParents,
        fromTitles,
      });
    } else {
      snapshotMatchedEntityIds.add(entity.id);
    }

    const summary = kind === "added"
      ? `${baseYear}年无 → ${targetYear}年新增${toTitles.length ? `（隶${toTitles.join("、")}）` : ""}`
      : kind === "removed"
        ? `${baseYear}年存在${fromTitles.length ? `（原隶${fromTitles.join("、")}）` : ""} → ${targetYear}年已裁撤`
        : kind === "reparented"
          ? `改隶：${fromTitles.length ? fromTitles.join("、") : "无上级"} → ${toTitles.length ? toTitles.join("、") : "独立/无上级"}`
          : `${baseYear}↔${targetYear} 持续存续`;
    const reasonTag = kind === "added"
      ? "新增"
      : kind === "removed"
        ? "裁撤"
        : kind === "reparented"
          ? "改隶"
          : "延续";
    const rec = {
      key: `cmp:${kind}:${entity.id}`,
      entityId: entity.id,
      title: entity.title,
      category: entityCat,
      year: targetYear,
      rawTime: `${baseYear}↔${targetYear}`,
      timeType: "exact",
      changeType: reasonTag,
      diffKind: kind,
      reviewStatus: "",
      kind: "compare",
      recordId: null,
      summary,
      matchReasons: [reasonTag],
      isPending: false,
      isBounded: false,
    };
    queueItems.push(rec);
    if (inSelectedCategory) currentYearQueueItems.push(rec);
  }

  // 960–1279 逐年相对 baseYear 的变化柱图（按 baseYear/模式/大类/口径缓存，使用与单年截面完全同源的存续+隶属计算，消除选中年虚假尖峰）
  const histogramCacheKey = [
    baseYear,
    mode,
    activeCategory || "*",
    spec.epistemic.existenceStates.join(","),
    spec.topology.categories.join(","),
    spec.topology.ancestorIds.join(","),
    spec.topology.ancestorIds.length ? targetYear : "*",
    spec.topology.relatedEntityIds.join(","),
    spec.semantic.matchMode,
    spec.semantic.keywords.join(","),
    yearMin,
    yearMax,
  ].join("|");
  const baseHistogram = getCachedCompareHistogram(data, histogramCacheKey, () => {
    const needsParents = mode === "changed" || mode === "reparented" || mode === "persisted";
    const readYearLite = needsParents ? createYearEndHierarchyLiteReader(data) : null;
    const readYearEndExistence = needsParents ? null : createYearEndExistenceReader(data);
    const allInstIds = needsParents
      ? (data.entities || [])
        .filter((e) => e.type === "机构" && !seatIds.has(e.id) && !collectiveIds.has(e.id))
        .map((e) => e.id)
      : null;
    const candidateIdSet = new Set(candidateEntities.map((item) => item.entity.id));
    const baseParentsByCandidate = new Map(
      candidateEntities.map((item) => [item.entity.id, baseParentsMap.get(item.entity.id) || []]),
    );
    const out = [];
    for (let y = yearMin; y <= yearMax; y += 1) {
      let count = 0;
      const sampleTitles = [];
      if (needsParents) {
        const snapY = readYearLite(y);
        const validY = new Set();
        for (const eid of allInstIds) {
          if (aliveWithCaliber(snapY, eid)) validY.add(eid);
        }
        const parentsY = new Map();
        for (const edge of snapY.hierarchyEdges) {
          if (!candidateIdSet.has(edge.child) || !validY.has(edge.parent) || !validY.has(edge.child)) continue;
          if (!parentsY.has(edge.child)) parentsY.set(edge.child, new Set());
          parentsY.get(edge.child).add(edge.parent);
        }
        for (const item of candidateEntities) {
          const eid = item.entity.id;
          const inY = validY.has(eid);
          if (!item.inBase && !inY) continue;
          let kind = "persisted";
          if (!item.inBase && inY) kind = "added";
          else if (item.inBase && !inY) kind = "removed";
          else {
            const pSet = parentsY.get(eid);
            const curParents = pSet ? [...pSet].sort((a, b) => a - b) : [];
            const prevParents = baseParentsByCandidate.get(eid) || [];
            kind = sameSortedIdList(prevParents, curParents) ? "persisted" : "reparented";
          }
          if (modeIncludesKind(kind)) {
            count += 1;
            if (sampleTitles.length < 4) sampleTitles.push(item.entity.title);
          }
        }
      } else {
        for (const item of candidateEntities) {
          const ex = readYearEndExistence(item.entity.id, y);
          const inY = ex != null && allowedExistence.has(ex);
          const hit = mode === "added" ? (!item.inBase && inY) : (item.inBase && !inY);
          if (hit) {
            count += 1;
            if (sampleTitles.length < 4) sampleTitles.push(item.entity.title);
          }
        }
      }
      if (count > 0) {
        out.push({
          year: y,
          count,
          categoryEntityCount: count,
          otherCategoryEntityCount: 0,
          entityCount: count,
          vanishedCount: 0,
          entityIds: [],
          pendingCount: 0,
          sampleTitles,
        });
      }
    }
    return out;
  });

  const targetCount = counts[mode] ?? 0;
  const targetSample = currentYearQueueItems.slice(0, 4).map((item) => item.title);
  const yearHistogram = [];
  let targetInserted = false;
  for (const bucket of baseHistogram) {
    if (bucket.year === targetYear) {
      targetInserted = true;
      if (targetCount > 0 || targetYear === baseYear) {
        yearHistogram.push({
          year: targetYear,
          count: targetCount,
          categoryEntityCount: targetCount,
          otherCategoryEntityCount: Math.max(0, (totalCounts[mode] ?? 0) - targetCount),
          entityCount: totalCounts[mode] ?? targetCount,
          vanishedCount: 0,
          entityIds: [],
          pendingCount: 0,
          sampleTitles: targetSample,
        });
      }
    } else {
      yearHistogram.push(bucket);
    }
  }
  if (!targetInserted && (targetCount > 0 || targetYear === baseYear)) {
    yearHistogram.push({
      year: targetYear,
      count: targetCount,
      categoryEntityCount: targetCount,
      otherCategoryEntityCount: Math.max(0, (totalCounts[mode] ?? 0) - targetCount),
      entityCount: totalCounts[mode] ?? targetCount,
      vanishedCount: 0,
      entityIds: [],
      pendingCount: 0,
      sampleTitles: targetSample,
    });
    yearHistogram.sort((a, b) => a.year - b.year);
  }

  const diffOrder = { added: 0, reparented: 1, removed: 2, persisted: 3 };
  const sortCompareQueue = (items) => items.sort((a, b) => (
    (diffOrder[a.diffKind] ?? 9) - (diffOrder[b.diffKind] ?? 9)
    || String(a.title).localeCompare(String(b.title), "zh")
  ));
  sortCompareQueue(queueItems);
  sortCompareQueue(currentYearQueueItems);

  const histogramMax = yearHistogram.reduce((max, item) => Math.max(max, item.count), 0);
  const peakYears = [...yearHistogram]
    .filter((b) => b.count > 0)
    .sort((a, b) => b.count - a.count || a.year - b.year)
    .slice(0, 5)
    .map((b) => b.year);

  const currentCategoryCount = counts[mode] ?? 0;
  const totalModeCount = totalCounts[mode] ?? 0;

  return {
    active: true,
    activeYear: targetYear,
    selectedCategory: activeCategory,
    spec: {
      ...spec,
      compare: {
        ...spec.compare,
        enabled: true,
        baseYear,
        targetYear,
        mode,
      },
    },
    compare: {
      active: true,
      baseYear,
      targetYear,
      mode,
      counts,
      totalCounts,
      diffByEntityId,
      addedIds,
      removedIds,
      reparentedIds,
      persistedIds,
      visibleRemovedGhosts,
    },
    matchedEntityIds,
    snapshotMatchedEntityIds,
    currentYearEventEntityIds: new Set(),
    excludedByEpistemicIds,
    categoryCounts,
    yearHistogram,
    peakYears,
    windowPeakYears: peakYears,
    queueItems,
    currentYearQueueItems,
    stats: {
      totalEntities: totalModeCount,
      snapshotEntities: totalModeCount,
      currentYearEntities: totalModeCount,
      currentCategoryEntities: currentCategoryCount,
      currentCategoryVanishedEntities: 0,
      excludedByEpistemic: excludedByEpistemicIds.size,
      activeYears: yearHistogram.filter((b) => b.count > 0).length,
      histogramMode: "compare",
      histogramMax,
      totalEvents: totalModeCount,
      pendingItems: 0,
      boundedItems: 0,
    },
  };
}

/**
 * 确定性执行动态查询（单年截面与按年柱图 100% 统一口径）：
 * - 画布高亮/裁剪严格对应底部时间轴选中的单年 `activeYear`（绝不把其他年份的变化错标到当前截面年）；
 * - 当 `spec.compare.enabled` 开启时，切换至双年结构对照引擎（计算新增／裁撤／改隶／延续）；
 * - 底部时间轴柱状图（`yearHistogram`）每一年的柱高严格等于：
 *   「点到这一年时，上方当前大类（`selectedCategory`）层级树里实际高亮的机构个数（按机构去重，严格遵循当前存续口径）」。
 * @param {object} data `props.data`（含草稿预览融合后的实体、时间点、关系与辞典摘要）
 * @param {object} index `dataModel.index`（含 `entityMap`、`titleMap`、`seatEntityIds`、`collectiveEntityIds`）
 * @param {object|null} rawSpec 动态查询规格 `QuerySpec`
 * @param {{ snapshot?: object|null, year?: number|null, selectedCategory?: string|null, yearMin?: number, yearMax?: number }} [options]
 * @returns {object}
 */
export function evaluateDynamicQuery(
  data,
  index,
  rawSpec,
  { snapshot = null, year = null, selectedCategory = null, yearMin = 960, yearMax = 1279 } = {},
) {
  const activeYear = year != null && year !== "" && Number.isFinite(Number(year))
    ? Math.round(Number(year))
    : (snapshot?.year != null && snapshot.year !== "" && Number.isFinite(Number(snapshot.year))
      ? Math.round(Number(snapshot.year))
      : null);
  const activeCategory = typeof selectedCategory === "string" && selectedCategory.trim()
    ? selectedCategory.trim()
    : null;
  const emptyResult = {
    active: false,
    activeYear,
    selectedCategory: activeCategory,
    spec: null,
    compare: null,
    matchedEntityIds: new Set(),
    snapshotMatchedEntityIds: new Set(),
    currentYearEventEntityIds: new Set(),
    excludedByEpistemicIds: new Set(),
    categoryCounts: {},
    yearHistogram: [],
    peakYears: [],
    windowPeakYears: [],
    queueItems: [],
    currentYearQueueItems: [],
    stats: {
      totalEntities: 0,
      snapshotEntities: 0,
      currentYearEntities: 0,
      currentCategoryEntities: 0,
      currentCategoryVanishedEntities: 0,
      excludedByEpistemic: 0,
      activeYears: 0,
      histogramMode: "event",
      histogramMax: 0,
      totalEvents: 0,
      pendingItems: 0,
      boundedItems: 0,
    },
  };
  if (!data || !rawSpec) return emptyResult;

  const spec = normalizeQuerySpec(rawSpec, { yearMin, yearMax, titleMap: index?.titleMap });
  if (spec.compare?.enabled) {
    return evaluateCompareDynamicQuery({
      data,
      index,
      spec,
      snapshot,
      activeYear,
      activeCategory,
      yearMin,
      yearMax,
    });
  }
  const entityMap = index?.entityMap || new Map((data.entities || []).map((entity) => [entity.id, entity]));
  const seatIds = index?.seatEntityIds || new Set();
  const collectiveIds = index?.collectiveEntityIds || new Set(data.collectiveEntityIds || []);
  const readYearEndExistence = createYearEndExistenceReader(data);

  const allowedTypes = new Set(spec.topology.entityTypes);
  const allowedCategories = new Set(spec.topology.categories);
  const allowedGroups = new Set(spec.taxonomy.groups);
  const allowedSubtypes = new Set(spec.taxonomy.subtypes);
  const allowedExistence = new Set(spec.epistemic.existenceStates);
  const dutyFilterSet = new Set(spec.epistemic.dutyStates);

  const hasTaxonomyConstraint = allowedGroups.size > 0 || allowedSubtypes.size > 0;
  const hasAuditConstraint = spec.epistemic.onlyPendingReview || spec.epistemic.onlyBounded || spec.epistemic.onlyUnclassified;
  const hasDutyConstraint = dutyFilterSet.size > 0;
  // 记录级条件：要求在某一年确有符合条件的变化/审校/职事记录发生
  const hasRecordLevelConstraint = hasTaxonomyConstraint || hasAuditConstraint || hasDutyConstraint;

  // 拓扑按当前单年截面优先（无单年时按全宋）计算，避免把无关朝代隶属混进当年
  const topoTemporal = activeYear != null
    ? { yearActive: false, startYear: activeYear, endYear: activeYear }
    : { yearActive: false, startYear: yearMin, endYear: yearMax };
  const ancestorSet = spec.topology.ancestorIds.length
    ? descendantClosure(spec.topology.ancestorIds, snapshot?.hierarchyEdges?.length ? snapshot.hierarchyEdges : data.hierarchyEdges, topoTemporal)
    : null;
  const relatedSet = spec.topology.relatedEntityIds.length
    ? relatedEntitySet(spec.topology.relatedEntityIds, data, { yearActive: false, startYear: yearMin, endYear: yearMax })
    : null;

  const timepointById = new Map();
  const timepointOwnerById = new Map();
  for (const [eidStr, list] of Object.entries(data.timepoints || {})) {
    const eid = Number(eidStr);
    for (const tp of list || []) {
      timepointById.set(tp.id, tp);
      timepointOwnerById.set(tp.id, { entityId: eid, tp });
    }
  }
  if (!timepointById.size && index?.timepointRowById?.size) {
    for (const [id, tp] of index.timepointRowById.entries()) timepointById.set(id, tp);
  }

  const changeRelsByEntity = new Map();
  const seenRelIds = new Set();
  const attachChangeRel = (rel) => {
    if (rel.id != null) {
      if (seenRelIds.has(rel.id)) return;
      seenRelIds.add(rel.id);
    }
    if (rel.source != null) {
      if (!changeRelsByEntity.has(rel.source)) changeRelsByEntity.set(rel.source, []);
      changeRelsByEntity.get(rel.source).push(rel);
    }
    if (rel.target != null && rel.target !== rel.source) {
      if (!changeRelsByEntity.has(rel.target)) changeRelsByEntity.set(rel.target, []);
      changeRelsByEntity.get(rel.target).push(rel);
    }
  };
  for (const rel of data.changeRelations || []) {
    attachChangeRel(rel);
  }
  // 补齐 change_taxonomy.CHANGE_RELATION_TYPES 中未进入 changeRelations 的关系（如 timelineRelations 中的「兼管」关系）
  for (const rel of data.timelineRelations || []) {
    if (!CHANGE_RELATION_TYPES.has(rel?.relation_type)) continue;
    if (rel.id != null && seenRelIds.has(rel.id)) continue;
    const subj = timepointOwnerById.get(rel.subject_id);
    const obj = timepointOwnerById.get(rel.object_id);
    if (!subj && !obj) continue;
    attachChangeRel({
      ...rel,
      source: subj?.entityId ?? null,
      target: obj?.entityId ?? null,
      source_timepoint_id: rel.subject_id ?? null,
      target_timepoint_id: rel.object_id ?? null,
      source_time: subj?.tp ?? null,
      target_time: obj?.tp ?? null,
      display_relation_type: rel.change_type || rel.relation_subtype || rel.relation_type || "",
    });
  }

  const matchedEntityIds = new Set();
  const snapshotMatchedEntityIds = new Set();
  const currentYearEventEntityIds = new Set();
  const excludedByEpistemicIds = new Set();
  const categoryCounts = {};
  const yearBuckets = new Map();
  const queueItems = [];
  const currentYearQueueItems = [];
  let totalEvents = 0;
  let pendingItems = 0;
  let boundedItems = 0;

  const getBucket = (hitYear) => {
    let bucket = yearBuckets.get(hitYear);
    if (!bucket) {
      bucket = {
        year: hitYear,
        entityIds: new Set(),
        categoryEntityIds: new Set(),
        otherCategoryEntityIds: new Set(),
        vanishedCategoryEntityIds: new Set(),
        categoryPendingEntityIds: new Set(),
        sampleTitles: [],
      };
      yearBuckets.set(hitYear, bucket);
    }
    return bucket;
  };

  const existenceInYear = (entityId, targetYear) => {
    if (snapshot && activeYear != null && targetYear === activeYear) {
      if (!snapshot.entityIds?.has(entityId)) return null;
      return existenceStateOf(snapshot, entityId) || "certain";
    }
    return readYearEndExistence(entityId, targetYear);
  };

  for (const entity of data.entities || []) {
    if (!allowedTypes.has(entity.type)) continue;
    if (seatIds.has(entity.id) || collectiveIds.has(entity.id)) continue;
    const entityCat = entityCategoryOf(entity);
    if (allowedCategories.size && entity.type === "机构" && !allowedCategories.has(entityCat)) continue;
    if (ancestorSet && !ancestorSet.has(entity.id)) continue;
    if (relatedSet && !relatedSet.has(entity.id)) continue;

    const entityTimepoints = data.timepoints?.[String(entity.id)] || [];
    const entityChangeRels = changeRelsByEntity.get(entity.id) || [];

    // 语义/文本关键词过滤（透明标注为语义/文本匹配）
    let semanticHits = [];
    if (spec.semantic.keywords.length) {
      const dictSummary = data.dictionaryDefinitions?.[entity.title]?.summary || "";
      const corpus = [
        entity.title,
        dictSummary,
        ...entityTimepoints.map((tp) => `${tp.event || ""} ${tp.attr_category || ""} ${tp.attr_nature || ""} ${tp.attr_system || ""}`),
      ].join(" ");
      semanticHits = spec.semantic.keywords.filter((kw) => corpus.includes(kw));
      const semanticOk = spec.semantic.matchMode === "all"
        ? semanticHits.length === spec.semantic.keywords.length
        : semanticHits.length > 0;
      if (!semanticOk) continue;
    }

    // 跨期模式（先撤后复 / 多次改隶，全宋扫描）
    const patternCheck = matchesTemporalPattern(
      spec.taxonomy.temporalPattern,
      entity.id,
      entityTimepoints,
      data.hierarchyEdges,
      spec.epistemic,
    );
    if (!patternCheck.matched) continue;

    // 扫描全宋满足非时间条件的记录（供队列与按年高亮柱图共用）
    const matchedRecords = [];
    const matchedRecordsInActiveYear = [];
    const eventYearFlags = new Map(); // year -> { hasPending: boolean }

    for (const tp of entityTimepoints) {
      const bounds = recordTimeBounds(tp);
      const isBounded = bounds.timeType === "bounded";
      const isUndated = bounds.timeType === "undated" || bounds.timeType === "unresolved" || bounds.start == null;
      if (!spec.epistemic.includeBounded && isBounded) continue;
      if (isUndated && !spec.epistemic.includeUndated && !hasAuditConstraint) continue;

      const tax = timepointTaxonomy(tp);
      if (hasTaxonomyConstraint) {
        const hitGroup = [...tax.groups].some((g) => allowedGroups.has(g));
        const hitSubtype = [...tax.subtypes].some((s) => allowedSubtypes.has(s));
        if (!hitGroup && !hitSubtype) continue;
      }

      const reviewStatus = String(tp.change_review_status || "").trim();
      const isPending = reviewStatus === "待核";
      if (spec.epistemic.onlyPendingReview && !isPending) continue;
      if (spec.epistemic.onlyBounded && !isBounded) continue;
      if (spec.epistemic.onlyUnclassified && !tax.unclassified) continue;

      if (hasDutyConstraint) {
        const ds = String(tp.duty_state || "").trim();
        if (!ds || ![...dutyFilterSet].some((want) => ds.includes(want))) continue;
      }

      const reasons = [];
      if (tax.subtypes.size) reasons.push([...tax.subtypes].join("、"));
      else if (tax.groups.size) reasons.push([...tax.groups].join("、"));
      if (isPending) reasons.push("待核");
      if (isBounded) reasons.push("模糊纪年");
      if (semanticHits.length) reasons.push(`语义匹配：${semanticHits.join("、")}`);
      if (patternCheck.reason) reasons.push(patternCheck.reason);

      const rec = {
        key: `tp:${entity.id}:${tp.id}`,
        entityId: entity.id,
        title: entity.title,
        category: entityCat,
        year: bounds.anchor,
        rawTime: tp.raw_time || tp.time || "",
        timeType: bounds.timeType,
        changeType: [...tax.subtypes][0] || [...tax.groups][0] || tp.event_type || "",
        reviewStatus,
        kind: "timepoint",
        recordId: tp.id,
        summary: String(tp.event || "").trim() || `${entity.title}（${tp.raw_time || tp.time || "未载纪年"}）`,
        matchReasons: reasons,
        isPending,
        isBounded,
      };
      matchedRecords.push(rec);
      if (recordMatchesYear(bounds, activeYear)) matchedRecordsInActiveYear.push(rec);
      if (hasRecordLevelConstraint) {
        for (const y of recordMatchedYears(bounds, yearMin, yearMax)) {
          const prev = eventYearFlags.get(y);
          eventYearFlags.set(y, { hasPending: Boolean(prev?.hasPending || isPending) });
        }
      }
    }

    for (const rel of entityChangeRels) {
      const relTp = timepointById.get(rel.source === entity.id ? rel.source_timepoint_id : rel.target_timepoint_id)
        || timepointById.get(rel.source_timepoint_id)
        || timepointById.get(rel.target_timepoint_id);
      const timeObj = (rel.source === entity.id ? rel.source_time : rel.target_time) || rel.source_time || rel.target_time || relTp;
      const bounds = recordTimeBounds(timeObj);
      const isBounded = bounds.timeType === "bounded";
      const isUndated = bounds.timeType === "undated" || bounds.timeType === "unresolved" || bounds.start == null;
      if (!spec.epistemic.includeBounded && isBounded) continue;
      if (isUndated && !spec.epistemic.includeUndated && !hasAuditConstraint) continue;

      const tax = relationTaxonomy(rel);
      if (hasTaxonomyConstraint) {
        const hitGroup = [...tax.groups].some((g) => allowedGroups.has(g));
        const hitSubtype = [...tax.subtypes].some((s) => allowedSubtypes.has(s));
        if (!hitGroup && !hitSubtype) continue;
      }

      const reviewStatus = String(rel.change_review_status || "").trim();
      const isPending = reviewStatus === "待核";
      if (spec.epistemic.onlyPendingReview && !isPending) continue;
      if (spec.epistemic.onlyBounded && !isBounded) continue;
      if (spec.epistemic.onlyUnclassified && !tax.unclassified) continue;
      if (hasDutyConstraint) continue;

      const otherId = rel.source === entity.id ? rel.target : rel.source;
      const otherTitle = entityMap.get(otherId)?.title || `#${otherId}`;
      const directionSummary = rel.source === entity.id
        ? `${entity.title} → ${otherTitle}`
        : `${otherTitle} → ${entity.title}`;
      const reasons = [];
      if (tax.subtypes.size) reasons.push([...tax.subtypes].join("、"));
      else if (tax.groups.size) reasons.push([...tax.groups].join("、"));
      if (isPending) reasons.push("待核");
      if (isBounded) reasons.push("模糊纪年");
      if (semanticHits.length) reasons.push(`语义匹配：${semanticHits.join("、")}`);

      const rec = {
        key: `rel:${entity.id}:${rel.id}`,
        entityId: entity.id,
        title: entity.title,
        category: entityCat,
        year: bounds.anchor,
        rawTime: timeObj?.raw_time || relTp?.time || "",
        timeType: bounds.timeType,
        changeType: [...tax.subtypes][0] || [...tax.groups][0] || rel.display_relation_type || "",
        reviewStatus,
        kind: "relation",
        recordId: rel.id,
        summary: `${directionSummary}（${rel.display_relation_type || rel.relation_type || "演变"}）`,
        matchReasons: reasons,
        isPending,
        isBounded,
      };
      matchedRecords.push(rec);
      if (recordMatchesYear(bounds, activeYear)) matchedRecordsInActiveYear.push(rec);
      if (hasRecordLevelConstraint) {
        for (const y of recordMatchedYears(bounds, yearMin, yearMax)) {
          const prev = eventYearFlags.get(y);
          eventYearFlags.set(y, { hasPending: Boolean(prev?.hasPending || isPending) });
        }
      }
    }

    if (hasRecordLevelConstraint && !matchedRecords.length) continue;

    matchedEntityIds.add(entity.id);

    // 1. 当前单年截面匹配（严格 1:1 决定上方层级树哪些机构高亮）
    const qualifiedForCurrentYear = hasRecordLevelConstraint
      ? matchedRecordsInActiveYear.length > 0
      : true;

    if (qualifiedForCurrentYear) {
      if (hasRecordLevelConstraint) currentYearEventEntityIds.add(entity.id);
      if (snapshot) {
        if (snapshot.entityIds?.has(entity.id)) {
          const exState = existenceStateOf(snapshot, entity.id);
          if (!exState || allowedExistence.has(exState)) {
            snapshotMatchedEntityIds.add(entity.id);
            if (entityCat) {
              categoryCounts[entityCat] = (categoryCounts[entityCat] || 0) + 1;
            }
          } else {
            excludedByEpistemicIds.add(entity.id);
          }
        }
      } else if (entityCat) {
        categoryCounts[entityCat] = (categoryCounts[entityCat] || 0) + 1;
      }
    }

    // 2. 全宋按年柱图计数：与点到该年时上方层级树实际高亮的机构完全同口径！
    const inSelectedCategory = activeCategory == null || entityCat === activeCategory;
    const tallyYear = (y, hasPending = false) => {
      const exState = existenceInYear(entity.id, y);
      if (exState != null) {
        if (!allowedExistence.has(exState)) return;
        const bucket = getBucket(y);
        bucket.entityIds.add(entity.id);
        if (inSelectedCategory) {
          if (!bucket.categoryEntityIds.has(entity.id)) {
            bucket.categoryEntityIds.add(entity.id);
            if (bucket.sampleTitles.length < 4) bucket.sampleTitles.push(entity.title);
          }
          if (hasPending) bucket.categoryPendingEntityIds.add(entity.id);
        } else {
          bucket.otherCategoryEntityIds.add(entity.id);
        }
      } else if (hasRecordLevelConstraint && inSelectedCategory) {
        // 当年发生了符合条件的变动，但机构年末已并罢离树：不计入树上高亮柱高，保留计数供悬停透明说明
        const bucket = getBucket(y);
        bucket.vanishedCategoryEntityIds.add(entity.id);
      }
    };

    if (hasRecordLevelConstraint) {
      for (const [y, flag] of eventYearFlags.entries()) {
        tallyYear(y, flag.hasPending);
      }
    } else {
      for (let y = yearMin; y <= yearMax; y += 1) {
        tallyYear(y, false);
      }
    }

    if (matchedRecords.length) {
      totalEvents += matchedRecords.length;
      for (const rec of matchedRecords) {
        if (rec.isPending) pendingItems += 1;
        if (rec.isBounded) boundedItems += 1;
        queueItems.push(rec);
      }
      for (const rec of matchedRecordsInActiveYear) {
        currentYearQueueItems.push(rec);
      }
    } else {
      const anchorYear = patternCheck.anchorYear
        ?? entityTimepoints.map((tp) => recordTimeBounds(tp).anchor).find((y) => y != null)
        ?? null;
      const reasons = [];
      if (patternCheck.reason) reasons.push(patternCheck.reason);
      if (semanticHits.length) reasons.push(`语义匹配：${semanticHits.join("、")}`);
      if (spec.topology.ancestorNames.length) reasons.push(`隶属：${spec.topology.ancestorNames.join("、")}`);
      if (spec.topology.relatedEntityNames.length) reasons.push(`关联：${spec.topology.relatedEntityNames.join("、")}`);
      const entRec = {
        key: `ent:${entity.id}`,
        entityId: entity.id,
        title: entity.title,
        category: entityCat,
        year: anchorYear,
        rawTime: anchorYear != null ? `${anchorYear}年` : "",
        timeType: anchorYear != null ? "exact" : "undated",
        changeType: patternCheck.reason || "",
        reviewStatus: "",
        kind: "entity",
        recordId: null,
        summary: data.dictionaryDefinitions?.[entity.title]?.summary || entity.title,
        matchReasons: reasons,
        isPending: false,
        isBounded: false,
      };
      queueItems.push(entRec);
      if (snapshotMatchedEntityIds.has(entity.id)) {
        currentYearQueueItems.push(entRec);
      }
    }
  }

  const yearHistogram = [...yearBuckets.values()]
    .filter((bucket) => bucket.categoryEntityIds.size > 0 || bucket.otherCategoryEntityIds.size > 0 || bucket.vanishedCategoryEntityIds.size > 0)
    .sort((a, b) => a.year - b.year)
    .map((bucket) => ({
      year: bucket.year,
      // count 严格等于当前大类层级树当年高亮的去重机构数（与上方树 1:1 一致）
      count: bucket.categoryEntityIds.size,
      categoryEntityCount: bucket.categoryEntityIds.size,
      otherCategoryEntityCount: bucket.otherCategoryEntityIds.size,
      entityCount: bucket.entityIds.size,
      vanishedCount: bucket.vanishedCategoryEntityIds.size,
      entityIds: [...bucket.categoryEntityIds],
      pendingCount: bucket.categoryPendingEntityIds.size,
      sampleTitles: bucket.sampleTitles,
    }));

  const hasAnyCategoryHits = yearHistogram.some((b) => b.categoryEntityCount > 0);
  const sortByPeak = (list) => [...list]
    .filter((b) => (hasAnyCategoryHits ? b.categoryEntityCount > 0 : b.entityCount > 0))
    .sort((a, b) => (hasAnyCategoryHits
      ? (b.categoryEntityCount - a.categoryEntityCount || b.entityCount - a.entityCount || a.year - b.year)
      : (b.entityCount - a.entityCount || a.year - b.year)))
    .slice(0, 5)
    .map((item) => item.year);

  const peakYears = sortByPeak(yearHistogram);
  const windowPeakYears = spec.temporal.yearActive
    ? sortByPeak(yearHistogram.filter((b) => b.year >= spec.temporal.startYear && b.year <= spec.temporal.endYear))
    : peakYears;

  const compareQueue = (a, b) => {
    if (spec.epistemic.onlyPendingReview || spec.epistemic.onlyBounded || spec.epistemic.onlyUnclassified) {
      if (a.isPending !== b.isPending) return a.isPending ? -1 : 1;
      if (a.isBounded !== b.isBounded) return a.isBounded ? -1 : 1;
    }
    const ay = a.year ?? 9999;
    const by = b.year ?? 9999;
    if (ay !== by) return ay - by;
    return String(a.title).localeCompare(String(b.title), "zh") || String(a.key).localeCompare(String(b.key));
  };
  const sortQueue = (items) => {
    items.sort(compareQueue);
    const slots = new Map();
    const audit = spec.epistemic.onlyPendingReview || spec.epistemic.onlyBounded || spec.epistemic.onlyUnclassified;
    items.forEach((item, i) => {
      if (item.kind !== "timepoint") return;
      const key = `${item.entityId}:${item.year}:${audit && item.isPending}:${audit && item.isBounded}`;
      if (!slots.has(key)) slots.set(key, []);
      slots.get(key).push(i);
    });
    for (const positions of slots.values()) {
      if (positions.length < 2) continue;
      const ordered = historicalOrder(positions.map(i => items[i]), timepointById, item => timepointById.get(item.recordId));
      positions.forEach((i, j) => { items[i] = ordered[j]; });
    }
  };
  sortQueue(queueItems);
  sortQueue(currentYearQueueItems);

  const activeBucket = activeYear != null ? yearHistogram.find((b) => b.year === activeYear) : null;
  const currentCategoryEntities = activeCategory
    ? (categoryCounts[activeCategory] || 0)
    : snapshotMatchedEntityIds.size;
  const histogramMax = yearHistogram.reduce((max, item) => Math.max(max, item.count), 0);
  const categoryActiveYears = yearHistogram.filter((item) => item.count > 0).length;

  return {
    active: true,
    activeYear,
    selectedCategory: activeCategory,
    spec,
    matchedEntityIds,
    snapshotMatchedEntityIds,
    currentYearEventEntityIds,
    excludedByEpistemicIds,
    categoryCounts,
    yearHistogram,
    peakYears,
    windowPeakYears,
    queueItems,
    currentYearQueueItems,
    stats: {
      totalEntities: matchedEntityIds.size,
      snapshotEntities: snapshotMatchedEntityIds.size,
      currentYearEntities: snapshotMatchedEntityIds.size,
      currentCategoryEntities,
      currentCategoryVanishedEntities: activeBucket?.vanishedCount || 0,
      excludedByEpistemic: excludedByEpistemicIds.size,
      activeYears: categoryActiveYears,
      histogramMode: hasRecordLevelConstraint ? "event" : "presence",
      histogramMax,
      totalEvents,
      pendingItems,
      boundedItems,
    },
  };
}

/**
 * 为探索书签（Query Chip）生成简洁可读的标签。
 * @param {object} spec
 * @param {object|null} evaluation
 * @returns {string}
 */
export function formatQueryChipLabel(spec, evaluation = null) {
  if (!spec) return "";
  const parts = [];
  if (spec.label) {
    parts.push(spec.label);
  } else {
    if (spec.temporal?.yearActive) {
      parts.push(spec.temporal.eraLabel || `${spec.temporal.startYear}–${spec.temporal.endYear}`);
    }
    if (spec.taxonomy?.subtypes?.length) parts.push(spec.taxonomy.subtypes.slice(0, 2).join("／"));
    else if (spec.taxonomy?.groups?.length) parts.push(spec.taxonomy.groups.slice(0, 2).join("／"));
  }
  const ex = spec.epistemic?.existenceStates || DEFAULT_EXISTENCE_STATES;
  if (ex.length < DEFAULT_EXISTENCE_STATES.length && !ex.includes("presumed")) {
    parts.push("不含推定");
  }
  if (spec.epistemic?.onlyPendingReview && !parts.some((p) => p.includes("待核"))) {
    parts.push("待核");
  }
  const base = parts.join(" · ") || spec.rawQuery || "动态查询";
  const count = evaluation?.stats?.totalEntities;
  return count != null ? `${base} (${count})` : base;
}

/**
 * 调用后端只读 `POST /api/query-plan` 将自然语言编译为 `QuerySpec`。
 * @param {string} query
 * @param {object} [context={}]
 * @param {{ fetcher?: Function, mode?: "auto"|"llm"|"local" }} [options]
 * @returns {Promise<object>}
 */
export async function requestDynamicQueryPlan(query, context = {}, { fetcher = globalThis.fetch, mode = "auto" } = {}) {
  const response = await fetcher("/api/query-plan", {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: String(query || "").trim(), context, mode }),
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }
  if (!response.ok) {
    const error = new Error(payload?.error || `查询解析失败（${response.status}）`);
    error.code = payload?.code || "QUERY_PLAN_ERROR";
    error.status = response.status;
    throw error;
  }
  return payload;
}
