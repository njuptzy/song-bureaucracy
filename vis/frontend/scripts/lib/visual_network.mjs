import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export const DEFAULT_LOCAL_ORIGIN =
  process.env.SONG_ORIGIN ||
  process.env.EXTRA_ORIGIN ||
  `http://127.0.0.1:${process.env.SONG_PORT || '8150'}`;

export function localOrigin(value = DEFAULT_LOCAL_ORIGIN) {
  const url = new URL(value);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('视觉验收仅允许本机 HTTP 服务');
  }
  return url.origin;
}

export function requestPolicy(method, input) {
  const url = new URL(input), p = url.pathname;
  if (!['GET', 'HEAD'].includes(method)) return 'block-write';
  if ([...url.searchParams].some(([k]) => /^(generate|force|retry)$/i.test(k))) return 'block-write';
  if (p.startsWith('/api/revisions/')) return 'revision-mock';
  if (/\/phases(?:\/calls)?$/.test(p) || /evidence-review/.test(p)) return 'model-mock';
  if (p.startsWith('/api/cbdb/')) return 'cbdb-mock';
  if (/^\/api\/institution-evolution\/\d+$/.test(p)) return 'institution-fixture';
  if (/^\/api\/(version|details\/(entity|relation)\/\d+|dictionary\/entry|composite-events|source-links)$/.test(p)
      || p === '/data/song-bureaucracy-core.json') return 'data-fixture';
  if (p.startsWith('/api/') && !p.startsWith('/api/design/')) return 'block-unknown';
  return 'static';
}

export function fixtureKey(input) {
  const url = new URL(input);
  url.searchParams.delete('v');
  url.searchParams.sort();
  return `${url.pathname}${url.search}`;
}

const emptyState = { head: 'visual', baseline: 'visual', edit_locked: false, lock_reason: '',
  draft: { group_count: 0, total_group_count: 0, cursor: 0, can_undo: false, can_redo: false, groups: [] } };
export function mockPayload(policy, url) {
  if (policy === 'revision-mock') {
    if (url.pathname.endsWith('/commits')) return { commits: [] };
    if (url.pathname.endsWith('/preview')) return { state: emptyState, patch: {}, differences: [],
      affected_entity_ids: [], affected_years: [], validation: { valid: true, errors: [] } };
    return emptyState;
  }
  if (policy === 'cbdb-mock') return { entityId: Number(url.pathname.split('/').at(-1)), enabled: false, postings: [] };
  return { status: 'missing', calls: [], hasResult: false, phases: [], messages: [],
    rootEntityId: Number(url.pathname.split('/')[3]), sourceVersion: 'visual-fixture' };
}

/** Frozen formal records; browser contexts never contact revision/model stores. */
export async function createVisualNetwork({ origin, fixtureDir, replay = false, entriesDb, projectRoot }) {
  origin = localOrigin(origin);
  await fs.mkdir(fixtureDir, { recursive: true });
  const indexPath = path.join(fixtureDir, 'index.json');
  let index = {};
  try { index = JSON.parse(await fs.readFile(indexPath, 'utf8')); }
  catch (e) { if (replay || e.code !== 'ENOENT') throw e; }
  const pending = new Map(), staticCache = new Map(), blocked = [], errors = [], mocked = new Set(), verifiedAssets = {};
  let active = 0;
  async function fetchRead(url, { allowNotFound = false } = {}) {
    const response = await fetch(url, { signal: AbortSignal.timeout(60000), redirect: 'error' });
    if (!response.ok && !(allowNotFound && response.status === 404)) throw new Error(`${response.status}: ${new URL(url).pathname}`);
    return { status: response.status, contentType: response.headers.get('content-type') || 'application/octet-stream',
      body: Buffer.from(await response.arrayBuffer()) };
  }
  async function record(url, builder) {
    const key = fixtureKey(url);
    if (pending.has(key)) return pending.get(key);
    const task = (async () => {
      if (index[key]) {
        const info = index[key], body = await fs.readFile(path.join(fixtureDir, info.file));
        if (digest(body) !== info.sha256) throw new Error(`数据快照校验失败: ${key}`);
        return { ...info, body };
      }
      if (replay) throw new Error(`基准数据快照缺少 ${key}，禁止用当前数据静默替代`);
      // 辞典无对应条目是原有数据状态，保留真实404供界面展示，不伪造为空内容。
      const value = await (builder ? builder() : fetchRead(url, { allowNotFound: new URL(url).pathname === '/api/dictionary/entry' }));
      const file = `${digest(key)}.bin`;
      await fs.writeFile(path.join(fixtureDir, file), value.body);
      index[key] = { file, status: value.status, contentType: value.contentType, sha256: digest(value.body) };
      return value;
    })();
    pending.set(key, task);
    return task;
  }
  async function institution(url) {
    return record(url, async () => {
      const core = await record(`${origin}/data/song-bureaucracy-core.json`);
      const entity = new URL(url).pathname.split('/').at(-1);
      const corePath = path.join(fixtureDir, 'institution-core.json');
      const output = path.join(fixtureDir, `institution-${entity}.json`);
      await fs.writeFile(corePath, core.body);
      await exec(process.env.PYTHON || 'python3', [path.join(projectRoot, 'scripts/visual_institution_fixture.py'),
        '--core', corePath, '--entries-db', entriesDb, '--origin', origin, '--entity', entity, '--output', output],
      { timeout: 120000, maxBuffer: 4 * 1024 * 1024 });
      const body = await fs.readFile(output);
      return { status: 200, contentType: 'application/json', body };
    });
  }
  async function install(context) {
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (!['http:', 'https:'].includes(url.protocol)) return route.continue();
      if (url.origin !== origin) {
        blocked.push({ method: request.method(), path: url.pathname, reason: 'external' });
        return route.abort('blockedbyclient');
      }
      const policy = requestPolicy(request.method(), url);
      active++;
      try {
        if (policy.startsWith('block-')) {
          blocked.push({ method: request.method(), path: url.pathname, reason: policy });
          return await route.fulfill({ status: 403, contentType: 'application/json', body: '{"error":"visual check: blocked"}' });
        }
        if (policy.endsWith('-mock')) {
          mocked.add(url.pathname);
          return await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(mockPayload(policy, url)) });
        }
        let result;
        if (policy === 'institution-fixture') result = await institution(url.href);
        else if (policy === 'data-fixture') result = await record(url.href);
        else {
          // 不缓存API数据到静态缓存，避免把后来数据误作旧基准。
          const key = url.href;
          if (!staticCache.has(key)) staticCache.set(key, (async () => {
            const asset = await fetchRead(key);
            if (url.pathname === '/' || url.pathname.startsWith('/assets/')) {
              const relative = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
              const file = path.resolve(projectRoot, 'dist', relative);
              if (!file.startsWith(path.join(projectRoot, 'dist') + path.sep)) throw new Error('非法静态路径');
              const expected = await fs.readFile(file);
              if (!expected.equals(asset.body)) throw new Error(`本地构建与实际服务不同: ${relative}`);
              verifiedAssets[relative] = digest(asset.body);
            }
            return asset;
          })());
          result = await staticCache.get(key);
        }
        await route.fulfill({ status: result.status, contentType: result.contentType, body: result.body });
      } catch (error) {
        errors.push({ path: url.pathname, message: error.message });
        await route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: error.message }) }).catch(() => {});
      } finally { active--; }
    });
  }
  return { install, record, blocked, errors, mocked, verifiedAssets,
    get active() { return active; },
    async flush() { await fs.writeFile(indexPath, JSON.stringify(index, null, 2) + '\n'); },
    async data() { return JSON.parse((await record(`${origin}/data/song-bureaucracy-core.json`)).body); },
    manifest() { return index; },
  };
}
