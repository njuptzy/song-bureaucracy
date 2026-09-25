import { buildMomentSnapshot, timepointMoment, YEAR_END_FRACTION } from "./snapshot.js";
import { diffFocusFacts, focusFacts, focusLineage } from "./intra_year_stages.js";

// Global candidates are intentional: an ancestor's disappearance can change a
// focus snapshot even when that ancestor is outside its immediate neighborhood.
const candidateCache = new WeakMap();
const factsCache = new WeakMap();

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
  cache.set(key, result);
  return result;
}

function factsFor(data, focusId, moment, buildSnapshot) {
  if (!factsCache.has(data)) factsCache.set(data, new WeakMap());
  const builders = factsCache.get(data);
  if (!builders.has(buildSnapshot)) builders.set(buildSnapshot, new Map());
  const focuses = builders.get(buildSnapshot);
  if (!focuses.has(focusId)) focuses.set(focusId, new Map());
  const cache = focuses.get(focusId);
  if (cache.has(moment)) return cache.get(moment);
  const facts = focusFacts(buildSnapshot(data, moment), focusId, focusLineage(data, focusId));
  cache.set(moment, facts);
  // 子树事实还需保留全局存续/父级索引，以区分移出和撤销；限制缓存，
  // 避免连续扫描多年时留住数千个完整截面的索引。
  if (cache.size > 128) cache.delete(cache.keys().next().value);
  return facts;
}

function changeCount(changes) {
  return Object.entries(changes).reduce((sum, [key, values]) => (
    key === "disappearedFrom" ? sum : sum + values.length
  ), 0);
}

/** Nearest actual structural changes, ordered by moment rather than year.
 * total is the number of available navigation directions, not all-history events.
 * buildSnapshot injection is isolated in the cache, for tests and alternate data.
 */
export function focusChangeSummary(data, focusId, moment, {
  yearMin = 960, yearMax = 1279, buildSnapshot = buildMomentSnapshot,
} = {}) {
  const result = { past: null, current: null, future: null, total: 0 };
  if (!data || focusId == null || !Number.isFinite(moment)) return result;
  const candidates = candidatesFor(data, yearMin, yearMax);
  const inspect = (index) => {
    const [target, text] = candidates[index];
    // The first candidate is compared with its real preceding state, not an
    // empty snapshot: entities already present at the range start are not new.
    const previous = index ? candidates[index - 1][0] : target - 0.000001;
    const changes = diffFocusFacts(
      factsFor(data, focusId, previous, buildSnapshot),
      factsFor(data, focusId, target, buildSnapshot),
    );
    const count = changeCount(changes);
    return count ? {
      year: Math.floor(target), moment: target,
      label: target === Math.floor(target) ? "年初" : text || "年内变化",
      distance: Math.abs(Math.floor(target) - Math.floor(moment)), count, changes,
    } : null;
  };
  let split = candidates.findIndex(([candidate]) => candidate >= moment);
  if (split < 0) split = candidates.length;
  for (let i = split - 1; i >= 0; i -= 1) {
    result.past = inspect(i);
    if (result.past) break;
  }
  for (let i = split; i < candidates.length; i += 1) {
    if (candidates[i][0] <= moment) continue;
    result.future = inspect(i);
    if (result.future) break;
  }
  result.total = Number(Boolean(result.past)) + Number(Boolean(result.future));
  return result;
}
