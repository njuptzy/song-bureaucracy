// TimeScape 式左右栏的计算：左栏交叉筛选（各项计数只受其他筛选影响），右栏上下文相关度。
// 只用模型已有的字段（类型、制度领域、所属机构、显示优先级、存续段、变化记载、演变关系），不推断史实。

export const KIND_ORDER = ["institution", "office", "clerk", "unknown"];
export const kindOf = (object) => (KIND_ORDER.includes(object.type) ? object.type : "unknown");
// 所属机构：机构归自身，编制归其所属机构。
export const orgOf = (object) => (object.type === "institution" ? object.entityId : object.orgId ?? null);

export function emptyFilters() {
  return { keyword: "", priority: null, kinds: new Set(), categories: new Set(), orgs: new Set() };
}

export function filtersActive(filters) {
  return Boolean(filters.keyword.trim() || filters.priority || filters.kinds.size || filters.categories.size || filters.orgs.size);
}

/**
 * 判断对象是否通过筛选；except 指定的那一项不参与判断（用于计算该项自身的计数）。
 * searchText(object) 返回对象名称、所属与变化记载的小写文字。
 */
export function passesFilters(object, filters, { except = null, searchText = (o) => String(o.title || "") } = {}) {
  const keyword = filters.keyword.trim().toLowerCase();
  if (except !== "keyword" && keyword && !searchText(object).includes(keyword)) return false;
  if (except !== "priority" && filters.priority) {
    const value = Number(object.priority ?? 0);
    if (value < filters.priority[0] || value > filters.priority[1]) return false;
  }
  if (except !== "kinds" && filters.kinds.size && !filters.kinds.has(kindOf(object))) return false;
  if (except !== "categories" && filters.categories.size && !filters.categories.has(object.category || "未分类")) return false;
  if (except !== "orgs" && filters.orgs.size && !filters.orgs.has(orgOf(object))) return false;
  return true;
}

// 交叉筛选计数：每一项的计数基于“除本项外的全部筛选”。
export function facetCounts(objects, filters, options = {}) {
  const count = (facet, keyOf) => {
    const counts = new Map();
    for (const object of objects) {
      if (!passesFilters(object, filters, { ...options, except: facet })) continue;
      const key = keyOf(object);
      if (key == null) continue;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  };
  const priorities = objects.filter((object) => passesFilters(object, filters, { ...options, except: "priority" }))
    .map((object) => Number(object.priority ?? 0));
  return {
    kinds: count("kinds", kindOf),
    categories: count("categories", (object) => object.category || "未分类"),
    orgs: count("orgs", orgOf),
    priorities,
    total: objects.filter((object) => passesFilters(object, filters, options)).length,
  };
}

export function histogramBins(values, { bins = 24, min = null, max = null } = {}) {
  const lo = min ?? Math.min(...values, 0);
  const hi = max ?? Math.max(...values, lo + 1e-9);
  const width = (hi - lo) / bins || 1;
  const counts = new Array(bins).fill(0);
  for (const value of values) {
    const index = Math.min(bins - 1, Math.max(0, Math.floor((value - lo) / width)));
    counts[index] += 1;
  }
  return { lo, hi, width, counts };
}

const segmentYears = (segments, from = -Infinity, to = Infinity) => (segments || []).reduce((sum, segment) => (
  sum + Math.max(0, Math.min(to, segment.end) - Math.max(from, segment.start))
), 0);

// 两组存续段的重叠年数。
export function overlapYears(a = [], b = []) {
  let total = 0;
  for (const x of a) for (const y of b) total += Math.max(0, Math.min(x.end, y.end) - Math.max(x.start, y.start));
  return total;
}

const normalize = (values) => {
  const max = Math.max(0, ...values);
  return values.map((value) => (max > 0 ? value / max : 0));
};

export const CONTEXT_COMPONENTS = {
  overview: [
    { key: "priority", label: "优先级" },
    { key: "time", label: "存续" },
    { key: "change", label: "变化" },
  ],
  focus: [
    { key: "priority", label: "优先级" },
    { key: "time", label: "同期" },
    { key: "affiliation", label: "隶属" },
    { key: "evolution", label: "演变" },
    { key: "shared", label: "同事件" },
  ],
};

/**
 * 未选中对象时：当前时段内对象按优先级、存续覆盖与变化数排序（对应 TimeScape 的历史上下文）。
 * 选中对象时：与它有隶属、演变关系或同一事件的对象，按各分量加权排序（对应人物上下文）。
 * 返回 { mode, components, rows: [{ object, parts: {key: 0..1}, score }] }。
 */
export function contextRows({ objects, focus = null, range, eventsByKey = new Map(), relations = [], weights = {}, limit = 40 }) {
  const [from, to] = range;
  const span = Math.max(1, to - from);
  const weightOf = (key) => (Number.isFinite(weights[key]) ? weights[key] : 1);
  const inRange = (event) => event.year != null && Number(event.year) >= from && Number(event.year) < to;
  if (!focus) {
    const candidates = objects.filter((object) => segmentYears(object.segments, from, to) > 0);
    const time = candidates.map((object) => Math.min(1, segmentYears(object.segments, from, to) / span));
    const change = normalize(candidates.map((object) => Math.log1p((eventsByKey.get(object.key) || []).filter(inRange).length)));
    const priority = normalize(candidates.map((object) => Number(object.priority ?? 0)));
    const rows = candidates.map((object, index) => {
      const parts = { priority: priority[index], time: time[index], change: change[index] };
      const score = Object.entries(parts).reduce((sum, [key, value]) => sum + weightOf(key) * value, 0);
      return { object, parts, score };
    });
    return { mode: "overview", components: CONTEXT_COMPONENTS.overview, rows: rank(rows, limit) };
  }
  const byKey = new Map(objects.map((object) => [object.key, object]));
  const evolution = new Map();
  for (const relation of relations) {
    const keys = new Set([...(relation.sourceKeys || []), ...(relation.targetKeys || [])]);
    if (!keys.has(focus.key)) continue;
    for (const key of keys) if (key !== focus.key) evolution.set(key, (evolution.get(key) || 0) + 1);
  }
  const shared = new Map();
  for (const event of eventsByKey.get(focus.key) || []) {
    for (const key of new Set(event.objectKeys || [])) if (key !== focus.key) shared.set(key, (shared.get(key) || 0) + 1);
  }
  const affiliation = new Set();
  for (const object of objects) {
    if (object.key === focus.key) continue;
    if (focus.type === "institution" && object.orgId === focus.entityId) affiliation.add(object.key);
    if (focus.orgId != null && object.type === "institution" && object.entityId === focus.orgId) affiliation.add(object.key);
  }
  const keys = [...new Set([...affiliation, ...evolution.keys(), ...shared.keys()])].filter((key) => byKey.has(key));
  const candidates = keys.map((key) => byKey.get(key));
  const focusYears = Math.max(1, segmentYears(focus.segments));
  const time = candidates.map((object) => Math.min(1, overlapYears(object.segments, focus.segments) / focusYears));
  const priority = normalize(candidates.map((object) => Number(object.priority ?? 0)));
  const evo = normalize(candidates.map((object) => evolution.get(object.key) || 0));
  const sha = normalize(candidates.map((object) => shared.get(object.key) || 0));
  const rows = candidates.map((object, index) => {
    const parts = {
      priority: priority[index],
      time: time[index],
      affiliation: affiliation.has(object.key) ? 1 : 0,
      evolution: evo[index],
      shared: sha[index],
    };
    const score = Object.entries(parts).reduce((sum, [key, value]) => sum + weightOf(key) * value, 0);
    return { object, parts, score };
  });
  return { mode: "focus", components: CONTEXT_COMPONENTS.focus, rows: rank(rows, limit) };
}

function rank(rows, limit) {
  return rows.sort((a, b) => b.score - a.score || String(a.object.key).localeCompare(String(b.object.key))).slice(0, limit);
}
