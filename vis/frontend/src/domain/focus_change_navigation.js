/**
 * 观察焦点机构前后变化步进搜索引擎：基于紧凑事实缓存与依赖时刻剪枝，精确查找上一处/下一处结构、存废、改名或编制变化时刻。
 */
import { buildMomentSnapshot, timepointMoment, YEAR_END_FRACTION } from "./snapshot.js";
import { diffFocusFacts, focusFacts, focusLineage } from "./intra_year_stages.js";

// Keep the global sequence as a correctness oracle. Production queries use a
// conservative all-history dependency subsequence, including absent ancestors.
const candidateCache = new WeakMap();
const focusCache = new WeakMap();
const dependencyCache = new WeakMap();
const MAX_FOCUSES = 4;
const MAX_RANGES = 4;

/**
 * 在按时刻升序排列的候选时刻数组中二分查找首个 `>= moment` 的下标。
 * @param {Array<[number, any]>} candidates 候选时刻对数组
 * @param {number} moment 目标浮点时刻
 * @returns {number} 下界索引
 */
function lowerBound(candidates, moment) {
  let low = 0;
  let high = candidates.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (candidates[middle][0] < moment) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * 向受容量限制的 `Map` 写入键值并淘汰最旧条目（简易 LRU）。
 * @param {Map<any, any>} cache 缓存映射
 * @param {any} key 键
 * @param {any} value 值
 * @param {number} limit 容量上限
 * @returns {any} 写入的值
 */
function retainRecent(cache, key, value, limit) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > limit) cache.delete(cache.keys().next().value);
  return value;
}

/**
 * 提取并缓存数据集在给定年份区间内的全部候选变化时刻及阶段标签。
 * @param {object} data 核心数据集
 * @param {number} yearMin 起始年份
 * @param {number} yearMax 结束年份
 * @returns {Array<[number, string]>} 升序候选时刻与标签列表
 */
function candidatesFor(data, yearMin, yearMax) {
  if (!candidateCache.has(data)) candidateCache.set(data, new Map());
  const cache = candidateCache.get(data);
  const key = `${yearMin}:${yearMax}`;
  if (cache.has(key)) return cache.get(key);
  const labels = new Map();
  const add = (moment, label = "") => {
    if (!Number.isFinite(moment) || moment < yearMin || moment > yearMax + YEAR_END_FRACTION) return;
    if (!labels.has(moment) || (!labels.get(moment) && label)) labels.set(moment, label);
  };
  for (let year = yearMin; year <= yearMax; year += 1) add(year, "年初");
  for (const points of Object.values(data.timepoints || {})) {
    for (const point of points) {
      add(timepointMoment(point), `${point.month_text || ""}${point.day_text || ""}`);
      // Range existence can cease in the year following its upper boundary.
      if (Number.isFinite(point.year_end)) add(point.year_end + 1, "年初");
    }
  }
  for (const key of ["hierarchyEdges", "staffEdges", "evolutionEdges", "collectiveInstanceEdges"]) {
    for (const edge of data[key] || []) {
      for (const state of edge.states || []) {
        add(state.effective_moment);
        add(state.effective_year);
      }
      for (const period of edge.periods || []) {
        add(period.start);
        if (Number.isFinite(period.end)) add(period.end + 1, "年初");
      }
    }
  }
  const result = [...labels].sort((a, b) => a[0] - b[0]);
  return retainRecent(cache, key, result, MAX_RANGES);
}

// Conservative all-history dependency index, not the currently visible subtree.
// Ancestors can hide a whole branch; a future descendant or staffing endpoint
// must remain eligible even before it joins the observation scope.
/**
 * 收集与焦点机构及其同源改名链、上下级邻居和编制相关的候选变化时刻子集以加速跳跃核查。
 * @param {object} data 核心数据集
 * @param {number} focusId 焦点机构 ID
 * @param {Set<number>|number[]} lineage 同源演变实体集合
 * @returns {Set<number>} 相关时刻集合
 */
function dependencyMoments(data, focusId, lineage) {
  if (!dependencyCache.has(data)) dependencyCache.set(data, new Map());
  const cache = dependencyCache.get(data);
  if (cache.has(focusId)) return cache.get(focusId);
  const children = new Map();
  const parents = new Map();
  const link = (map, a, b) => {
    if (!map.has(a)) map.set(a, new Set());
    map.get(a).add(b);
  };
  for (const edge of data.hierarchyEdges || []) {
    link(children, edge.parent, edge.child);
    link(parents, edge.child, edge.parent);
  }
  const expand = (ids, adjacency) => {
    const queue = [...ids];
    for (let i = 0; i < queue.length; i += 1) {
      for (const next of adjacency.get(queue[i]) || []) {
        if (ids.has(next)) continue;
        ids.add(next);
        queue.push(next);
      }
    }
  };
  const scope = new Set([focusId, ...lineage]);
  expand(scope, children);
  const dependencies = new Set(scope);
  for (const edge of data.staffEdges || []) if (scope.has(edge.org)) dependencies.add(edge.official);
  expand(dependencies, parents);
  const moments = new Set();
  const pointsById = new Map();
  const add = (value) => { if (Number.isFinite(value)) moments.add(value); };
  const addPoint = (point) => {
    add(timepointMoment(point));
    add(point.year_start);
    // Single-evidence / temporary institutions can expire the following year,
    // even when the source supplies only a year_start and no year_end.
    if (Number.isFinite(point.year_start)) add(point.year_start + 1);
    if (Number.isFinite(point.year_end)) add(point.year_end + 1);
  };
  for (const [id, points] of Object.entries(data.timepoints || {})) {
    for (const point of points) {
      pointsById.set(point.id, point);
      if (dependencies.has(Number(id))) addPoint(point);
    }
  }
  for (const [key, source, target] of [
    ["hierarchyEdges", "parent", "child"], ["staffEdges", "org", "official"],
    ["evolutionEdges", "source", "target"], ["collectiveInstanceEdges", "collective", "instance"],
  ]) {
    for (const edge of data[key] || []) {
      // Keep ALL evolution/collective moments. A multi-hop successor path can
      // release a child from an absent ancestor, beyond its immediate endpoints.
      if ((key === "hierarchyEdges" || key === "staffEdges")
        && !dependencies.has(edge[source]) && !dependencies.has(edge[target])) continue;
      for (const state of edge.states || []) {
        add(state.effective_moment);
        add(state.effective_year);
        for (const id of [state.subject_timepoint_id, state.object_timepoint_id]) {
          const point = pointsById.get(id);
          if (point) addPoint(point);
        }
      }
      for (const period of edge.periods || []) {
        add(period.start);
        if (Number.isFinite(period.end)) add(period.end + 1);
      }
    }
  }
  return retainRecent(cache, focusId, moments, MAX_FOCUSES);
}

/**
 * 获取或初始化指定数据集、快照构建函数与焦点机构的事实缓存上下文。
 * @param {object} data 核心数据集
 * @param {number} focusId 焦点机构 ID
 * @param {Function} buildSnapshot 时刻快照构建函数
 * @returns {object} 焦点缓存上下文
 */
function contextFor(data, focusId, buildSnapshot) {
  if (!focusCache.has(data)) focusCache.set(data, new WeakMap());
  const builders = focusCache.get(data);
  if (!builders.has(buildSnapshot)) builders.set(buildSnapshot, new Map());
  const focuses = builders.get(buildSnapshot);
  const context = focuses.get(focusId) || {
    facts: new Map(), ranges: new Map(), candidates: new Map(), lineage: focusLineage(data, focusId),
  };
  return retainRecent(focuses, focusId, context, MAX_FOCUSES);
}

/**
 * 读取或计算指定时刻下焦点机构的子树、上级、存续与编制紧凑事实快照。
 * @param {object} data 核心数据集
 * @param {number} focusId 焦点机构 ID
 * @param {number} moment 浮点时刻
 * @param {Function} buildSnapshot 时刻快照构建函数
 * @param {object} context 焦点缓存上下文
 * @returns {object} 紧凑事实对象
 */
function factsFor(data, focusId, moment, buildSnapshot, context) {
  const cache = context.facts;
  if (cache.has(moment)) return cache.get(moment);
  const facts = focusFacts(buildSnapshot(data, moment), focusId, context.lineage);
  cache.set(moment, facts);
  // 子树事实还需保留全局存续/父级索引，以区分移出和撤销；限制缓存，
  // 避免连续扫描多年时留住数千个完整截面的索引。
  if (cache.size > 128) cache.delete(cache.keys().next().value);
  return facts;
}

/**
 * 统计两次紧凑事实对比结果中的有效变更条目总数。
 * @param {object} changes 差异分类对象
 * @returns {number} 变更总项数
 */
function changeCount(changes) {
  return Object.entries(changes).reduce((sum, [key, values]) => (
    key === "disappearedFrom" ? sum : sum + values.length
  ), 0);
}

/** Nearest actual structural changes, ordered by moment rather than year.
 * total is the number of available navigation directions, not all-history events.
 * buildSnapshot injection is isolated in the cache, for tests and alternate data.
 */
export function* focusChangeSteps(data, focusId, moment, {
  yearMin = 960, yearMax = 1279, buildSnapshot = buildMomentSnapshot,
  candidateMode = "dependency",
} = {}) {
  const result = { past: null, current: null, future: null, total: 0 };
  if (!data || focusId == null || !Number.isFinite(moment)) return result;
  const globalCandidates = candidatesFor(data, yearMin, yearMax);
  const context = contextFor(data, focusId, buildSnapshot);
  // Arbitrary injected builders may depend on data outside the production graph
  // contract. Keep exhaustive candidates for those and for the validation oracle.
  const relevant = candidateMode === "global" || buildSnapshot !== buildMomentSnapshot
    ? null : dependencyMoments(data, focusId, context.lineage);
  const rangeKey = `${yearMin}:${yearMax}:${relevant ? "dependency" : "global"}`;
  // Neighboring dependency candidates have identical focus facts between them.
  // Comparing consecutive relevant states reuses the previous evaluation rather
  // than building an extra global snapshot immediately before every candidate.
  // Evolution/collective events remain in this sequence even outside the scope,
  // so entering a scope never bundles earlier relation events into a new change.
  const candidates = relevant
    ? retainRecent(context.candidates, rangeKey, context.candidates.get(rangeKey)
      || globalCandidates.filter(([target], index) => index === 0 || relevant.has(target)), MAX_RANGES)
    : globalCandidates;
  // Keep the compact verdict (including no change) after its expensive snapshot
  // facts are evicted. Revisiting a blank century must not rebuild every year.
  const verdicts = retainRecent(context.ranges, rangeKey,
    context.ranges.get(rangeKey) || new Map(), MAX_RANGES);
  const inspect = (index) => {
    const [target, text] = candidates[index];
    if (verdicts.has(index)) {
      const verdict = verdicts.get(index);
      return verdict ? { ...verdict, distance: Math.abs(Math.floor(target) - Math.floor(moment)) } : null;
    }
    // The first candidate is compared with its real preceding state, not an
    // empty snapshot: entities already present at the range start are not new.
    const previous = index ? candidates[index - 1][0] : target - 0.000001;
    const changes = diffFocusFacts(
      factsFor(data, focusId, previous, buildSnapshot, context),
      factsFor(data, focusId, target, buildSnapshot, context),
    );
    const count = changeCount(changes);
    const verdict = count ? {
      year: Math.floor(target), moment: target,
      label: target === Math.floor(target) ? "年初" : text || "年内变化",
      count, changes,
    } : null;
    verdicts.set(index, verdict);
    return verdict ? { ...verdict, distance: Math.abs(Math.floor(target) - Math.floor(moment)) } : null;
  };
  const split = lowerBound(candidates, moment);
  for (let i = split - 1; i >= 0; i -= 1) {
    result.past = inspect(i);
    yield;
    if (result.past) break;
  }
  for (let i = split; i < candidates.length; i += 1) {
    if (candidates[i][0] <= moment) continue;
    result.future = inspect(i);
    yield;
    if (result.future) break;
  }
  result.total = Number(Boolean(result.past)) + Number(Boolean(result.future));
  return result;
}
