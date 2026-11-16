import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {DEFAULT_LOCAL_ORIGIN, localOrigin, requestPolicy, fixtureKey, mockPayload, createVisualNetwork} from '../../../scripts/lib/visual_network.mjs';

test('visual checks cannot target production or authenticated origins', () => {
  for (const url of ['https://bureaucracy.pkuvis.cn', 'http://localhost.evil/', 'http://u:p@localhost/', 'file:///tmp']) {
    assert.throws(() => localOrigin(url));
  }
  assert.equal(DEFAULT_LOCAL_ORIGIN, 'http://127.0.0.1:8150');
  assert.equal(localOrigin(), DEFAULT_LOCAL_ORIGIN);
  assert.equal(localOrigin('http://127.0.0.1:8150/?view=sansi'), 'http://127.0.0.1:8150');
});
test('all write methods and implicit generation flags are denied before mocks', () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'])
    assert.equal(requestPolicy(method, 'http://localhost/api/revisions/commit'), 'block-write');
  assert.equal(requestPolicy('GET', 'http://localhost/api/institution-evolution/406/phases?generate=true'), 'block-write');
});
test('model and revision reads are also isolated; unknown APIs fail closed', () => {
  assert.equal(requestPolicy('GET', 'http://localhost/api/institution-evolution/406/phases/calls'), 'model-mock');
  assert.equal(requestPolicy('GET', 'http://localhost/api/revisions/draft/preview'), 'revision-mock');
  assert.equal(requestPolicy('GET', 'http://localhost/api/institution-evolution/406'), 'institution-fixture');
  assert.equal(requestPolicy('GET', 'http://localhost/api/new-unsafe-route'), 'block-unknown');
  assert.equal(requestPolicy('GET', 'http://localhost/api/details/entity/406'), 'data-fixture');
});
test('version cache busting is removed but query semantics remain distinct', () => {
  assert.equal(fixtureKey('http://localhost/api/details/entity/4?v=old'), '/api/details/entity/4');
  assert.notEqual(fixtureKey('http://localhost/api/composite-events?year=1080'), fixtureKey('http://localhost/api/composite-events?year=1015'));
});
test('empty draft mock does not mask formal records with a replacement dataset', () => {
  const mock = mockPayload('revision-mock', new URL('http://localhost/api/revisions/draft/preview'));
  assert.equal(mock.state.draft.group_count, 0);
  assert.equal(mock.state.edit_locked, false);
  assert.deepEqual(mock.patch, {});
  assert.equal('data' in mock, false);
});

async function localFixtureServer(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'song-visual-network-test-'));
  const fixtureDir = path.join(folder, 'fixtures');
  const requests = [];
  let payload = JSON.stringify({entities: [{id: 1, title: '测试机构'}]});
  const server = http.createServer((request, response) => {
    requests.push({method: request.method, url: request.url});
    response.writeHead(200, {'Content-Type': 'application/json; charset=utf-8'});
    response.end(payload);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await fs.rm(folder, {recursive: true, force: true});
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {folder, fixtureDir, origin, requests, setPayload(value) {payload = value;},
    network: options => createVisualNetwork({origin, fixtureDir, projectRoot: folder, ...options})};
}

async function routeHarness(network) {
  let handler;
  await network.install({route(pattern, callback) {assert.equal(pattern, '**/*'); handler = callback;}});
  return async (url, method = 'GET') => {
    const result = {fulfillments: []};
    await handler({
      request: () => ({url: () => url, method: () => method}),
      fulfill: async value => {result.fulfillments.push(value);},
      abort: async reason => {result.aborted = reason;},
      continue: async () => {result.continued = true;},
    });
    return result;
  };
}

test('record deduplicates concurrent reads, flush persists bytes, replay ignores live changes', async t => {
  const h = await localFixtureServer(t), recorded = await h.network();
  const url = `${h.origin}/data/song-bureaucracy-core.json`;
  const [first, second] = await Promise.all([recorded.record(`${url}?v=first`), recorded.record(`${url}?v=second`)]);
  assert.equal(h.requests.length, 1);
  assert.deepEqual(first.body, second.body);
  assert.equal(first.status, 200);
  assert.equal(first.contentType, 'application/json; charset=utf-8');
  await recorded.flush();
  const index = JSON.parse(await fs.readFile(path.join(h.fixtureDir, 'index.json'), 'utf8'));
  const entry = index['/data/song-bureaucracy-core.json'];
  assert.match(entry.sha256, /^[a-f\d]{64}$/);
  assert.deepEqual(await fs.readFile(path.join(h.fixtureDir, entry.file)), first.body);
  h.setPayload('{"entities":[{"id":999,"title":"新的实时数据"}]}');
  const replay = await h.network({replay: true});
  const output = await replay.record(`${url}?v=different-build`);
  assert.deepEqual(output.body, first.body);
  assert.deepEqual(await replay.data(), JSON.parse(first.body));
  assert.equal(h.requests.length, 1, '回放不能再向当前服务取数');
});

test('missing replay fixture fails closed without contacting server or invoking builder', async t => {
  const h = await localFixtureServer(t), recorded = await h.network();
  await recorded.record(`${h.origin}/data/song-bureaucracy-core.json`);
  await recorded.flush();
  const replay = await h.network({replay: true});
  let builderCalled = false;
  await assert.rejects(replay.record(`${h.origin}/api/details/entity/987`, async () => {
    builderCalled = true; throw new Error('不可调用实时构造器');
  }), /基准数据快照缺少/);
  assert.equal(builderCalled, false);
  assert.equal(h.requests.length, 1);
  const route = await routeHarness(replay);
  const result = await route(`${h.origin}/api/details/entity/987`);
  assert.equal(result.fulfillments[0].status, 502);
  assert.match(JSON.parse(result.fulfillments[0].body).error, /基准数据快照缺少/);
  assert.equal(replay.errors.length, 1); assert.equal(replay.active, 0);
  assert.equal(h.requests.length, 1);
});

test('tampered fixture bytes are rejected rather than used or silently downloaded again', async t => {
  const h = await localFixtureServer(t), recorded = await h.network();
  const url = `${h.origin}/data/song-bureaucracy-core.json`;
  await recorded.record(url); await recorded.flush();
  const file = recorded.manifest()['/data/song-bureaucracy-core.json'].file;
  await fs.writeFile(path.join(h.fixtureDir, file), '{"entities":[]}');
  const replay = await h.network({replay: true});
  await assert.rejects(replay.record(url), /数据快照校验失败/);
  assert.equal(h.requests.length, 1);
});

test('installed routing blocks writes and external requests while revision/model reads remain mocks', async t => {
  const h = await localFixtureServer(t), network = await h.network(), route = await routeHarness(network);
  for (const resource of ['/api/revisions/draft/preview', '/api/institution-evolution/1/phases/calls', '/api/cbdb/entity/1']) {
    const result = await route(h.origin + resource);
    assert.equal(result.fulfillments[0].status, 200);
    assert.ok(network.mocked.has(resource));
  }
  const write = await route(`${h.origin}/api/revisions/commit`, 'POST');
  assert.equal(write.fulfillments[0].status, 403);
  const unknown = await route(`${h.origin}/api/unknown`);
  assert.equal(unknown.fulfillments[0].status, 403);
  const external = await route('https://example.invalid/api/details/entity/1');
  assert.equal(external.aborted, 'blockedbyclient');
  assert.deepEqual(network.blocked.map(item => item.reason), ['block-write', 'block-unknown', 'external']);
  assert.equal(network.active, 0); assert.equal(network.errors.length, 0);
  assert.equal(h.requests.length, 0, 'mock及拦截不应接触HTTP服务');
});

test('served assets must equal the local build before routing reports success', async t => {
  const h = await localFixtureServer(t);
  await fs.mkdir(path.join(h.folder, 'dist', 'assets'), {recursive: true});
  await fs.writeFile(path.join(h.folder, 'dist', 'index.html'), '<html>同一构建</html>');
  h.setPayload('<html>同一构建</html>');
  const network = await h.network(), route = await routeHarness(network);
  const index = await route(h.origin + '/');
  assert.equal(index.fulfillments[0].status, 200);
  assert.match(network.verifiedAssets['index.html'], /^[a-f\d]{64}$/);
  await fs.writeFile(path.join(h.folder, 'dist', 'assets', 'app.js'), 'local-build');
  h.setPayload('stale-server-build');
  const asset = await route(h.origin + '/assets/app.js');
  assert.equal(asset.fulfillments[0].status, 502);
  assert.match(JSON.parse(asset.fulfillments[0].body).error, /本地构建与实际服务不同/);
  assert.equal(network.verifiedAssets['assets/app.js'], undefined);
  assert.equal(network.errors.length, 1); assert.equal(network.active, 0);
});
