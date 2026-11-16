import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTimelineBootstrap } from '../../src/institution-evolution/timeline_bootstrap.js';

const config = { data: { orgs: '/orgs.json', entries: '/entries.json' } };
const response = payload => ({ ok: true, status: 200, json: async () => payload, text: async () => payload });
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('standalone data, original entries and both axis resources start concurrently', async () => {
  const pending = new Map();
  const result = loadTimelineBootstrap({ config, fetcher: (url, options) => {
    const request = deferred(); pending.set(url, { ...request, options }); return request.promise;
  } });
  assert.equal(pending.size, 4, 'all reads start before any response resolves');
  assert.equal(pending.get('/orgs.json').options.cache, 'no-store');
  assert.equal(pending.get('/entries.json').options.cache, 'no-store');
  const orgs = [{ id: 1 }], entries = { institution: [{ text: 'original' }] }, meta = { reigns: [] };
  pending.get('/entries.json').resolve(response(entries));
  pending.get('./shared-timeline/timeline-meta.json').resolve(response(meta));
  pending.get('./shared-timeline/hierarchy-history.svg').resolve(response('<svg/>'));
  pending.get('/orgs.json').resolve(response({ orgs }));
  assert.deepEqual(await result, { data: { orgs, entries }, history: { svg: '<svg/>', meta } });
});

test('embedded inline institution bundle needs no extra fetches and is not mutated', async () => {
  const inlineData = { orgs: [{ id: 1 }], entries: { old: [] } }, inlineEntries = {};
  let calls = 0;
  const result = await loadTimelineBootstrap({ config: { ...config, inlineData, inlineEntries }, embedded: true,
    fetcher: () => { calls++; throw new Error('unexpected request'); } });
  assert.equal(calls, 0);
  assert.deepEqual(result.history, { svg: null, meta: null });
  assert.equal(result.data.orgs, inlineData.orgs);
  assert.equal(result.data.entries, inlineEntries);
  assert.deepEqual(inlineData.entries, { old: [] });
});

test('embedded static cases still load both data files but skip both axis files', async () => {
  const calls = [];
  await loadTimelineBootstrap({ config, embedded: true, fetcher: async url => {
    calls.push(url); return response(url === '/orgs.json' ? { orgs: [] } : {});
  } });
  assert.deepEqual(calls, ['/orgs.json', '/entries.json']);
});

test('optional entries and history failures degrade independently', async () => {
  const result = await loadTimelineBootstrap({ config, fetcher: async url => {
    if (url === '/orgs.json') return response({ orgs: [{ id: 1 }] });
    if (url.endsWith('.svg')) return { ok: false, status: 404 };
    if (url.endsWith('timeline-meta.json')) return response({ reigns: [1] });
    throw new Error('entries unavailable');
  } });
  assert.deepEqual(result, { data: { orgs: [{ id: 1 }], entries: {} }, history: { svg: null, meta: { reigns: [1] } } });
});

test('required institution HTTP or JSON failure rejects rather than rendering empty data', async () => {
  await assert.rejects(loadTimelineBootstrap({ config, embedded: true, fetcher: async () => ({ ok: false, status: 503 }) }), /HTTP 503/);
  await assert.rejects(loadTimelineBootstrap({ config, embedded: true, fetcher: async url => url === '/orgs.json'
    ? { ok: true, json: async () => { throw new Error('invalid JSON'); } } : response({}) }), /invalid JSON/);
});
