import assert from 'node:assert/strict';
import test from 'node:test';
import { createModelCallMonitor, modelCallError, modelCallPrompt, modelCallStatusText } from '../../src/state/model_call_monitor.js';

const reply = (value, status = 200) => ({ ok: status < 400, status, json: async () => value });
const flush = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const context = (entityId = 42) => ({ entityId, configured: false, ready: true });
const payload = (rootEntityId = 42, status = 'missing') => ({ rootEntityId, status, calls: [] });

test('context starts only a read; explicit retry sends force and emits the matching result', async () => {
  const requests = [], results = [];
  const monitor = createModelCallMonitor({ pollMs: 100000, fetcher: async (url, options) => {
    requests.push({ url, ...options });
    return reply(options.method === 'POST' ? { rootEntityId: 42, status: 'ready', phases: [] } : payload());
  }, onResult: value => results.push(value) });
  try {
    monitor.setContext(context()); await flush();
    assert.deepEqual(requests.map(r => r.method), ['GET']);
    assert.equal(await monitor.retry(), true); await flush();
    const post = requests.find(r => r.method === 'POST');
    assert.equal(post.url, '/api/institution-evolution/42/phases');
    assert.deepEqual(JSON.parse(post.body), { force: true });
    assert.equal(results[0].entityId, 42);
    assert.equal(results[0].result.status, 'ready');
  } finally { monitor.stop(); }
});

test('late GET from old institution cannot overwrite the new institution', async () => {
  const old = deferred(), states = [];
  const monitor = createModelCallMonitor({ pollMs: 100000, onState: s => states.push(s), fetcher: async url =>
    url.includes('/42/') ? old.promise : reply(payload(43, 'ready')) });
  try {
    monitor.setContext(context()); monitor.setContext(context(43)); await flush();
    old.resolve(reply(payload(42, 'error'))); await flush();
    assert.equal(states.at(-1).payload.rootEntityId, 43);
    assert.equal(states.at(-1).payload.status, 'ready');
  } finally { monitor.stop(); }
});

test('institution switch invalidates an in-flight manual response', async () => {
  const old = deferred(), results = [];
  const monitor = createModelCallMonitor({ pollMs: 100000, onResult: v => results.push(v), fetcher: async (url, options) =>
    options.method === 'POST' ? old.promise : reply(payload(url.includes('/42/') ? 42 : 43)) });
  try {
    monitor.setContext(context()); await flush();
    const pending = monitor.retry(); monitor.setContext(context(43));
    old.resolve(reply({ rootEntityId: 42, status: 'ready' }));
    assert.equal(await pending, false); await flush();
    assert.deepEqual(results, []);
  } finally { monitor.stop(); }
});

test('configured, loading institution, and server pending states cannot start generation', async () => {
  const requests = [];
  const monitor = createModelCallMonitor({ pollMs: 100000, fetcher: async (url, options) => {
    requests.push(options.method); return reply(payload(42, 'pending'));
  } });
  try {
    monitor.setContext({ ...context(), configured: true }); await flush();
    assert.equal(await monitor.retry(), false);
    monitor.setContext({ ...context(), ready: false }); await flush();
    assert.equal(await monitor.retry(), false);
    monitor.setContext(context()); await flush();
    assert.equal(await monitor.retry(), false);
    assert.ok(requests.every(method => method === 'GET'));
  } finally { monitor.stop(); }
});

test('duplicate clicks do not issue a second POST', async () => {
  const call = deferred(); let posts = 0;
  const monitor = createModelCallMonitor({ pollMs: 100000, fetcher: async (url, options) => {
    if (options.method === 'POST') { posts += 1; return call.promise; }
    return reply(payload());
  } });
  try {
    monitor.setContext(context()); await flush();
    const pending = monitor.retry();
    assert.equal(await monitor.retry(), false); assert.equal(posts, 1);
    call.resolve(reply({ rootEntityId: 42, status: 'ready' }));
    assert.equal(await pending, true);
  } finally { monitor.stop(); }
});

test('read timeout exits even when fetch ignores cancellation', async () => {
  const states = [];
  const monitor = createModelCallMonitor({ pollMs: 100000, readTimeoutMs: 5,
    fetcher: () => new Promise(() => {}), onState: state => states.push(state) });
  try {
    monitor.setContext(context()); await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(states.at(-1).loading, false);
    assert.match(states.at(-1).error, /超时/);
  } finally { monitor.stop(); }
});

test('wrong root and HTTP errors are visible rather than accepted as status', async () => {
  let state;
  const monitor = createModelCallMonitor({ pollMs: 100000, onState: value => { state = value; }, fetcher: async () => reply(payload(43)) });
  try {
    monitor.setContext(context()); await flush();
    assert.match(state.error, /不一致/); assert.equal(state.payload, null);
  } finally { monitor.stop(); }
  const second = createModelCallMonitor({ pollMs: 100000, onState: value => { state = value; }, fetcher: async () => reply({ error: '服务不可用' }, 503) });
  try { second.setContext(context()); await flush(); assert.equal(state.error, '服务不可用'); }
  finally { second.stop(); }
});

test('failure formatting preserves provider-safe messages', () => {
  assert.equal(modelCallStatusText('pending'), '正在分析');
  assert.equal(modelCallStatusText('error'), '调用失败');
  assert.equal(modelCallError({ message: '分析超时' }), '分析超时');
  assert.equal(modelCallError('证据不足'), '证据不足');
});

test('POST error survives successful status refresh and resets on a new action', async () => {
  let state, fail = true;
  const monitor = createModelCallMonitor({ pollMs: 100000, onState: value => { state = value; },
    fetcher: async (url, options) => options.method === 'POST'
      ? fail ? reply({ error: '模型请求失败' }, 503) : reply({ rootEntityId: 42, status: 'ready' })
      : reply(payload(42, 'ready')) });
  try {
    monitor.setContext(context()); await flush();
    assert.equal(await monitor.retry(), false); await flush();
    assert.equal(state.payload.status, 'ready');
    assert.equal(state.error, ''); assert.equal(state.actionError, '模型请求失败');
    await monitor.refresh(); assert.equal(state.actionError, '模型请求失败');
    fail = false; assert.equal(await monitor.retry(), true); await flush();
    assert.equal(state.actionError, '');
    monitor.setContext(context(43)); assert.equal(state.actionError, '');
  } finally { monitor.stop(); }
});

test('prompt provenance distinguishes sent, assembled, current preview and missing historical evidence', () => {
  const messages = [{ role: 'user', content: '记录中的输入' }];
  const prepared = [{ role: 'user', content: '当前输入' }];
  assert.match(modelCallPrompt({ messages, requestSent: true }, prepared).label, /实际发送/);
  assert.match(modelCallPrompt({ messages, requestSent: false }, prepared).label, /未发送/);
  assert.match(modelCallPrompt({ messages }, prepared).label, /发送状态未记录/);
  const current = modelCallPrompt({ messages: [], status: 'error', historical: false }, prepared);
  assert.deepEqual(current.messages, prepared); assert.match(current.label, /当前待发送/);
  assert.deepEqual(modelCallPrompt({ messages: [], historical: true }, prepared).messages, []);
  assert.deepEqual(modelCallPrompt(null, prepared).messages, prepared);
});

const phaseResult = (callId = 'new') => ({ rootEntityId: 42, status: 'ready', callId,
  fingerprint: 'fp', promptVersion: 'v1', model: 'model', sourceVersion: 'source1', phases: [] });
const cachedPayload = (result, status = 'ready') => ({ ...payload(42, status),
  fingerprint: 'fp', promptVersion: 'v1', model: 'model', cachedResult: result });

test('poll completion emits cached result once and shares deduplication with retry', async () => {
  const results = [], methods = []; let status = 'pending', result = phaseResult();
  const monitor = createModelCallMonitor({ pollMs: 100000, onResult: value => results.push(value),
    fetcher: async (_url, options) => {
      methods.push(options.method);
      return reply(options.method === 'POST' ? { ...result, cached: false } : cachedPayload({ ...result, cached: true }, status));
    } });
  try {
    monitor.setContext({ ...context(), sourceVersion: 'source1' }); await flush();
    assert.equal(results.length, 0);
    status = 'ready'; await monitor.refresh(); await monitor.refresh();
    assert.equal(results.length, 1); assert.deepEqual(methods, ['GET', 'GET', 'GET']);
    assert.equal(await monitor.retry(), true); await flush();
    assert.equal(results.length, 1);
    result = phaseResult('next'); assert.equal(await monitor.retry(), true); await flush();
    assert.equal(results.length, 2);
  } finally { monitor.stop(); }
});

test('cached results reject old source versions, mismatched cache metadata and roots', async () => {
  const results = []; let result = { ...phaseResult(), sourceVersion: 'old' };
  const monitor = createModelCallMonitor({ pollMs: 100000, onResult: value => results.push(value),
    fetcher: async () => reply(cachedPayload(result)) });
  try {
    monitor.setContext({ ...context(), sourceVersion: 'source1' }); await flush();
    result = { ...phaseResult(), fingerprint: 'old' }; await monitor.refresh();
    result = { ...phaseResult(), rootEntityId: 43 }; await monitor.refresh();
    assert.equal(results.length, 0);
    result = phaseResult(); await monitor.refresh(); assert.equal(results.length, 1);
    monitor.setContext({ ...context(), sourceVersion: 'source2' }); await flush();
    assert.equal(results.length, 1);
  } finally { monitor.stop(); }
});

test('pending and failed force generation never reapply an old cache', async () => {
  const results = []; let status = 'pending';
  const monitor = createModelCallMonitor({ pollMs: 100000, onResult: value => results.push(value),
    fetcher: async () => reply(cachedPayload(phaseResult('old'), status)) });
  try {
    monitor.setContext(context()); await flush();
    status = 'error'; await monitor.refresh();
    assert.deepEqual(results, []);
  } finally { monitor.stop(); }
});

test('a read begun during retry cannot overwrite its completed result', async () => {
  const post = deferred(), read = deferred(), results = []; let reads = 0;
  const monitor = createModelCallMonitor({ pollMs: 100000, onResult: value => results.push(value),
    fetcher: async (_url, options) => options.method === 'POST' ? post.promise
      : ++reads === 1 ? reply(payload()) : read.promise });
  try {
    monitor.setContext(context()); await flush();
    const retry = monitor.retry(), refresh = monitor.refresh();
    post.resolve(reply(phaseResult('new'))); assert.equal(await retry, true);
    read.resolve(reply(cachedPayload(phaseResult('old')))); await refresh;
    assert.deepEqual(results.map(value => value.result.callId), ['new']);
  } finally { monitor.stop(); }
});

test('late ready cache from a previous context cannot emit a result', async () => {
  const old = deferred(), results = [];
  const monitor = createModelCallMonitor({ pollMs: 100000, onResult: value => results.push(value),
    fetcher: async url => url.includes('/42/') ? old.promise : reply(payload(43)) });
  try {
    monitor.setContext(context()); monitor.setContext(context(43)); await flush();
    old.resolve(reply(cachedPayload(phaseResult()))); await flush();
    assert.deepEqual(results, []);
  } finally { monitor.stop(); }
});


test('canvas context version checks the phases database sourceVersion', async () => {
  const results = []; let result = phaseResult();
  const monitor = createModelCallMonitor({ pollMs: 100000, onResult: value => results.push(value),
    fetcher: async () => reply(cachedPayload(result)) });
  try {
    monitor.setContext({ ...context(), version: 'source1' }); await flush();
    assert.equal(results.length, 1);
    monitor.setContext({ ...context(), version: 'source2' }); await flush();
    assert.equal(results.length, 1);
    result = { ...phaseResult('updated'), sourceVersion: 'source2' };
    await monitor.refresh(); assert.equal(results.length, 2);
  } finally { monitor.stop(); }
});
