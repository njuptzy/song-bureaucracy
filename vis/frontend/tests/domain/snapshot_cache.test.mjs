import assert from 'node:assert/strict';
import test from 'node:test';
import { createYearSnapshotCache } from '../../src/domain/snapshot_cache.js';
import { inheritNavigationDataIdentity } from '../../src/state/navigation_data_identity.js';

test('preview changes cannot reuse a stale snapshot before watcher invalidation', () => {
  const builds = [];
  const cache = createYearSnapshotCache({ build: (data, year) => { const result = { parent: data.parent, year }; builds.push(result); return result; } });
  const original = { parent: 1 };
  const before = cache.get(original, 1080);
  assert.equal(cache.get(original, 1080), before);
  const preview = { parent: 2, revisionPreview: {} };
  assert.equal(cache.get(preview, 1080).parent, 2);
  assert.equal(cache.get(original, 1080).parent, 1);
  assert.equal(builds.length, 3);
});
test('evidence-only enrichment retains cache but a new dataset does not', () => {
  const data = {};
  const cache = createYearSnapshotCache({ build: () => ({}) });
  const first = cache.get(data, 1080);
  const enriched = inheritNavigationDataIdentity(data, { detailUpdateEntityId: 1 });
  assert.equal(cache.get(enriched, 1080), first);
  assert.notEqual(cache.get({}, 1080), first);
});
test('LRU preserves recently revisited years and targeted invalidation keeps earlier years', () => {
  const cache = createYearSnapshotCache({ capacity: 2, build: (_, year) => ({ year }) });
  const data = {};
  const old = cache.get(data, 1000), later = cache.get(data, 1080);
  cache.get(data, 1000); cache.get(data, 1100);
  assert.equal(cache.size, 2);
  assert.equal(cache.get(data, 1000), old);
  assert.notEqual(cache.get(data, 1080), later);
  cache.invalidateFrom(1080);
  assert.equal(cache.size, 1);
  assert.equal(cache.get(data, 1000), old);
  cache.clear();
  assert.equal(cache.size, 0);
});
