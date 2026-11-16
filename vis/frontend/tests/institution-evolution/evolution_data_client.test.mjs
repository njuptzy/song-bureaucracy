import test from 'node:test';
import assert from 'node:assert/strict';
import { loadInstitutionEvolution } from '../../src/institution-evolution/evolution_data_client.js';

const response = (status, payload) => ({ ok: status >= 200 && status < 300, status, json: async () => payload });
const changed = () => response(409, { code: 'source_changed', retryable: true, error: '生成期间数据已更新' });

test('读取成功只调用 GET，返回原始数据，并清理请求信号', async () => {
  const payload = { data: { orgs: [] }, entries: {} };
  let call;
  assert.equal(await loadInstitutionEvolution(42, { fetcher: async (...args) => {
    call = args; return response(200, payload);
  } }), payload);
  assert.equal(call[0], '/api/institution-evolution/42');
  assert.equal(call[1].method, 'GET');
  assert.equal(call[1].cache, 'no-store');
  assert.equal(call[1].signal.aborted, true);
});

test('source_changed 409 只重试一次，所有尝试共享同一取消信号', async () => {
  const calls = [];
  const payload = { data: { updated: true } };
  const result = await loadInstitutionEvolution(42, { fetcher: async (_, options) => {
    calls.push(options); return calls.length === 1 ? changed() : response(200, payload);
  } });
  assert.equal(result, payload);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].signal, calls[1].signal);
  assert.ok(calls.every(call => call.method === 'GET'));
  let count = 0;
  await assert.rejects(loadInstitutionEvolution(42, { fetcher: async () => { count += 1; return changed(); } }), /数据已更新/);
  assert.equal(count, 2);
});

test('普通失败和不可重试冲突不重新请求', async () => {
  for (const [status, payload] of [
    [400, { error: '不是机构' }], [404, { error: '机构不存在' }],
    [500, { error: '生成失败', retryable: true }],
    [409, { error: '冲突', code: 'other_conflict', retryable: true }],
    [409, { error: '冲突', code: 'source_changed', retryable: false }],
  ]) {
    let count = 0;
    await assert.rejects(loadInstitutionEvolution(42, { fetcher: async () => { count += 1; return response(status, payload); } }), { message: payload.error });
    assert.equal(count, 1);
  }
});

test('连接永不返回也会超时，不要求 fetch 实现响应 abort', async () => {
  let requestSignal;
  await assert.rejects(loadInstitutionEvolution(42, { timeoutMs: 10, fetcher: (_, options) => {
    requestSignal = options.signal; return new Promise(() => {});
  } }), /读取机构沿革超时/);
  assert.equal(requestSignal.aborted, true);
});

test('响应体读取与 source_changed 重试也受同一个总截止约束', async () => {
  let count = 0;
  await assert.rejects(loadInstitutionEvolution(42, { timeoutMs: 10, fetcher: async () => {
    count += 1;
    return count === 1 ? changed() : { ok: true, status: 200, json: () => new Promise(() => {}) };
  } }), /读取机构沿革超时/);
  assert.equal(count, 2);
});

test('切换页面取消进行中的请求，取消后迟到响应不能启动重试', async () => {
  const controller = new AbortController();
  let finish, count = 0;
  const pending = loadInstitutionEvolution(42, { signal: controller.signal, fetcher: () => {
    count += 1; return new Promise(resolve => { finish = resolve; });
  } });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  finish(changed());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(count, 1);
});

test('已取消的入口不会发出请求', async () => {
  const controller = new AbortController(); controller.abort();
  let count = 0;
  await assert.rejects(loadInstitutionEvolution(42, { signal: controller.signal, fetcher: () => { count += 1; } }), { name: 'AbortError' });
  assert.equal(count, 0);
});

test('网络失败和损坏响应提供可读错误，不无限重试', async () => {
  await assert.rejects(loadInstitutionEvolution(42, { fetcher: async () => { throw new TypeError('Failed to fetch'); } }), /连接失败/);
  await assert.rejects(loadInstitutionEvolution(42, { fetcher: async () => ({ ok: true, json: async () => { throw new SyntaxError('bad JSON'); } }) }), /返回格式无效/);
});

test('config 入口在 pagehide 中止加载并移除监听', async () => {
  const old = { fetch: globalThis.fetch, location: globalThis.location,
    addEventListener: globalThis.addEventListener, removeEventListener: globalThis.removeEventListener };
  let pagehide, removed = false;
  let started;
  const start = new Promise(resolve => { started = resolve; });
  globalThis.location = { search: '?entity=42' };
  globalThis.addEventListener = (type, listener) => { if (type === 'pagehide') pagehide = listener; };
  globalThis.removeEventListener = (type, listener) => { if (type === 'pagehide' && pagehide === listener) removed = true; };
  globalThis.fetch = () => { started(); return new Promise(() => {}); };
  try {
    const pending = import('../../src/institution-evolution/config.js?cancel-institution-entry');
    await start;
    pagehide();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(removed, true);
  } finally {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
  }
});
