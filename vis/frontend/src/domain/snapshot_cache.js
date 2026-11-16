import { buildYearSnapshot } from './snapshot.js';
import { navigationDataIdentity } from '../state/navigation_data_identity.js';

/**
 * Dataset-scoped bounded LRU. Revision previews invalidate synchronously on the
 * next get, while evidence-only enrichments may explicitly share an identity.
 * Callers unwrap Vue data before entering this domain boundary.
 */
export function createYearSnapshotCache({ capacity = 16, build = buildYearSnapshot,
  identityOf = navigationDataIdentity } = {}) {
  const entries = new Map();
  let identity = null;
  function get(data, year) {
    const nextIdentity = identityOf(data);
    if (identity !== nextIdentity) {
      entries.clear();
      identity = nextIdentity;
    }
    if (entries.has(year)) {
      const snapshot = entries.get(year);
      entries.delete(year);
      entries.set(year, snapshot);
      return snapshot;
    }
    const snapshot = build(data, year);
    entries.set(year, snapshot);
    if (entries.size > Math.max(1, capacity)) entries.delete(entries.keys().next().value);
    return snapshot;
  }
  function invalidateFrom(earliest) {
    for (const year of entries.keys()) if (year >= earliest) entries.delete(year);
  }
  return { get, clear: () => entries.clear(), invalidateFrom, get size() { return entries.size; } };
}
