#!/usr/bin/env node
/**
 * 本地只读视觉回归验收入口：采集或对比多视口、双浏览器内核（Chromium / WebKit）截图并输出差异报告。
 */
// Local, read-only visual regression. No application hooks or production writes.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { chromium, webkit } from 'playwright';
import { createVisualNetwork, DEFAULT_LOCAL_ORIGIN, localOrigin } from './lib/visual_network.mjs';
import { SCENARIOS, initialStorage } from './lib/visual_scenarios.mjs';
import { decodePng, encodePng, compareImages, joinImages } from './lib/visual_pixels.mjs';
import { writeVisualReport } from './lib/visual_report.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const repo = path.resolve(root, '../..');
const outputRoot = path.join(repo, 'tmp/visual-check');
const VIEWPORTS = [{ width: 1728, height: 1000 }, { width: 1440, height: 900 },
  { width: 390, height: 844 }, { width: 768, height: 1024 }];
const sha = data => createHash('sha256').update(data).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
const check = (ok, message) => { if (!ok) throw new Error(message); };

/**
 * 解析命令行参数并校验互斥选项。
 * @param {string[]} argv 命令行参数数组
 * @returns {Record<string, string|boolean>} 解析后的选项字典
 */
function options(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (['--baseline', '--help'].includes(key)) out[key.slice(2)] = true;
    else if (['--url', '--compare', '--out', '--entries-db', '--engines', '--viewports', '--scenes'].includes(key)) {
      if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`${key} 缺少参数`);
      out[key.slice(2)] = argv[++i];
    } else throw new Error(`未知参数 ${key}`);
  }
  if (out.baseline && out.compare) throw new Error('--baseline 与 --compare 不能并用');
  return out;
}

/**
 * 计算前端源码与服务端入口的 SHA-256 指纹字典，防止采集期间并发改动污染基准。
 * @returns {Promise<Record<string, string>>} 相对路径到 SHA-256 的映射
 */
async function protectedSources() {
  const result = {};
  async function walk(dir) {
    for (const item of await fs.readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, item.name);
      if (item.isDirectory()) await walk(p);
      else if (item.isFile()) result[path.relative(root, p)] = sha(await fs.readFile(p));
    }
  }
  for (const dir of ['src', 'public']) await walk(path.join(root, dir));
  result['vis/backend/server.py'] = sha(await fs.readFile(path.join(repo, 'vis/backend/server.py')));
  return result;
}

/**
 * 计算 SVG 或 HTML 元素的屏幕中心坐标并触发真实鼠标点击。
 * @param {import('playwright').Locator} locator 目标定位器
 * @returns {Promise<void>}
 */
async function click(locator) {
  await locator.first().waitFor({ state: 'visible', timeout: 15000 });
  const point = await locator.first().evaluate(el => {
    if (el instanceof SVGGraphicsElement) {
      const b = el.getBBox(), p = new DOMPoint(b.x + b.width / 2, b.y + b.height / 2).matrixTransform(el.getScreenCTM());
      return { x: p.x, y: p.y };
    }
    const b = el.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  });
  const page = locator.page(), viewport = page.viewportSize();
  check(point.x >= 0 && point.y >= 0 && point.x <= viewport.width && point.y <= viewport.height,
    `控件中心在视口外: ${JSON.stringify(point)}`);
  await page.mouse.click(point.x, point.y);
}

/**
 * 等待舞台挂载、Worker 缓存就绪、全部 iframe 字体加载及关键布局几何稳定。
 * @param {import('playwright').Page} page Playwright 页面实例
 * @param {{ active: number }} network 只读网络控制器
 * @returns {Promise<void>}
 */
async function settle(page, network) {
  await page.waitForSelector('svg.live-design-svg, .coarse-timeline svg', { timeout: 45000 });
  // 首屏 worker 完成会重建搜索框；几何尺寸不变并不代表可开始交互。
  await page.waitForFunction(() => !document.querySelector('svg.live-design-svg')
    || Boolean(localStorage.getItem('song-bureaucracy:node-change-timeline:v1')), null, { timeout: 60000 });
  for (const frame of page.frames()) {
    await frame.evaluate(async () => {
      await Promise.race([document.fonts.ready, new Promise((_, reject) => setTimeout(() => reject(new Error('字体等待超时')), 20000))]);
    });
  }
  const start = Date.now();
  let previous = '', stable = 0;
  while (Date.now() - start < 60000) {
    const sample = await page.evaluate(() => JSON.stringify([...document.querySelectorAll(
      '.dynamic-tree-node,.left-settings-section,.evolution-frame,.coarse-timeline,.dynamic-composition-layer,.template-message'
    )].map(el => { const b = el.getBoundingClientRect(); return [el.className?.baseVal ?? el.className,
      ...[b.x, b.y, b.width, b.height].map(v => Math.round(v * 100) / 100), el.childElementCount]; })));
    // An iframe may register its font faces after the first fonts.ready promise
    // resolves. Geometry alone can look stable while its glyphs still swap.
    const frames = page.frames();
    const fontsLoaded = (await Promise.all(frames.map(frame =>
      frame.evaluate(() => document.fonts.status === 'loaded')))).every(Boolean);
    stable = sample === previous && !network.active && fontsLoaded ? stable + 1 : 0;
    previous = sample;
    if (stable >= 4 && Date.now() - start > 650) {
      await Promise.all(frames.map(frame => frame.evaluate(() => Promise.race([
        document.fonts.ready,
        new Promise((_, reject) => setTimeout(() => reject(new Error('最终字体等待超时')), 20000)),
      ]))));
      // Hidden prewarm frames may suspend their own animation frames. One main
      // frame allows the now-loaded text to paint without waiting on a hidden rAF.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
      const currentFrames = page.frames();
      if (!network.active && currentFrames.length === frames.length
        && currentFrames.every(frame => frames.includes(frame))
        && (await Promise.all(currentFrames.map(frame =>
          frame.evaluate(() => document.fonts.status === 'loaded')))).every(Boolean)) return;
      stable = 0;
    }
    await page.waitForTimeout(120);
  }
  throw new Error(`布局或读取未稳定（待完成请求 ${network.active}）`);
}

/**
 * 执行视觉回归主流程：驱动多内核/多视口采集场景截图、像素比对并写入 HTML 与 JSON 报告。
 * @returns {Promise<void>}
 */
async function main() {
  const opt = options(process.argv.slice(2));
  if (opt.help) {
    console.log('npm run visual -- --baseline | --compare <基准目录> [--url http://127.0.0.1:8150] [--scenes default,search] [--viewports 1728x1000] [--engines chromium,webkit] [--entries-db <只读主库>]');
    return;
  }
  await fs.mkdir(outputRoot, { recursive: true });
  let baseline = opt.compare ? path.resolve(opt.compare) : null;
  if (!opt.baseline && !baseline) {
    try { baseline = (await fs.readFile(path.join(outputRoot, 'baseline.txt'), 'utf8')).trim(); }
    catch { throw new Error('请先运行 npm run visual -- --baseline'); }
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const out = path.resolve(opt.out || path.join(outputRoot, stamp));
  if (baseline) check(out !== baseline && !out.startsWith(baseline + path.sep), '不能覆盖基准目录或向其中写入报告');
  try { check((await fs.readdir(out)).length === 0, '输出目录必须为空，避免覆盖已有报告'); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
  await fs.mkdir(out, { recursive: true });
  const fixtureDir = baseline ? path.join(baseline, 'fixtures') : path.join(out, 'fixtures');
  const workerCachePath = path.join(fixtureDir, 'worker-cache.json');
  let workerCache = null;
  try { workerCache = await fs.readFile(workerCachePath, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const before = await protectedSources();
  const origin = localOrigin(opt.url || DEFAULT_LOCAL_ORIGIN);
  const liveVersion = async () => (await (await fetch(`${origin}/api/version`, { signal: AbortSignal.timeout(10000) })).json()).version;
  const versionBefore = baseline ? null : await liveVersion();
  const entriesDb = opt['entries-db'] || process.env.SONG_ENTRIES_DB
    || path.join(os.homedir(), '.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_entries_ch1t12.db');
  const network = await createVisualNetwork({ origin, fixtureDir, entriesDb, projectRoot: root, replay: Boolean(baseline) });
  const core = await network.data();
  const entity = (title, type) => {
    const values = core.entities.filter(e => e.title === title && e.type === type);
    check(values.length === 1, `固定场景实体 ${title} 不唯一/缺失`);
    return values[0];
  };
  const entities = { sansi: entity('三司', '机构'), secretariat: entity('秘书省', '机构'), official: entity('秘书郎', '官职') };
  const scenarios = SCENARIOS.filter(s => !opt.scenes || opt.scenes.split(',').includes(s.id));
  const viewports = VIEWPORTS.filter(v => !opt.viewports || opt.viewports.split(',').includes(`${v.width}x${v.height}`));
  const engines = (opt.engines || 'chromium,webkit').split(',');
  check(new Set(engines).size === engines.length, '内核参数不能重复');
  check(scenarios.length && viewports.length && engines.every(e => ['chromium', 'webkit'].includes(e)), '场景/视口/内核参数无效');
  const report = { schemaVersion: 1, generatedAt: new Date().toISOString(), origin, baseline,
    mode: opt.baseline ? 'baseline' : 'comparison', git: { branch: git('branch', '--show-current'), head: git('rev-parse', 'HEAD'), status: git('status', '--short') },
    sourceHashes: before, entities, scenarios: scenarios.map(s => ({ id: s.id, label: s.label })), viewports,
    environment: { platform: process.platform, arch: process.arch, node: process.version, playwright: JSON.parse(await fs.readFile(path.join(root, 'node_modules/playwright/package.json'))).version },
    captures: [], pairs: [], comparisons: [], warnings: [], mocks: [], failures: [] };
  const index = await fs.readFile(path.join(root, 'dist/index.html'), 'utf8');
  report.build = {};
  for (const [,name] of index.matchAll(/(?:src|href)="\.\/(assets\/[^" ]+)"/g)) {
    const bytes = await fs.readFile(path.join(root, 'dist', name));
    report.build[name] = { bytes: bytes.length, gzipBytes: gzipSync(bytes).length, sha256: sha(bytes) };
  }
  const live = new Set();
  const closeAll = async () => { await Promise.allSettled([...live].map(b => b.close())); };
  const abort = () => { void closeAll().finally(() => process.exit(130)); };
  process.once('SIGINT', abort); process.once('SIGTERM', abort);
  try {
    // 同时驱动多个内核会争夺 macOS 的输入焦点；每次只运行一个内核。
    for (const engine of engines) {
      const executable = process.env.CHROME_EXECUTABLE || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
      const launch = engine === 'chromium' && await fs.access(executable).then(() => true, () => false) ? { executablePath: executable } : {};
      const browser = await ({ chromium, webkit }[engine]).launch({ headless: true, ...launch });
      live.add(browser); report.environment[engine] = browser.version();
      try {
        for (const viewport of viewports) for (const scenario of scenarios) {
          const size = `${viewport.width}x${viewport.height}`, id = `${scenario.id}-${size}-${engine}`;
          const item = { id, scene: scenario.id, viewport: size, engine, label: scenario.label, image: `${id}.png`, assertions: [] };
          const context = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
            colorScheme: 'light', reducedMotion: 'reduce', serviceWorkers: 'block' });
          const page = await context.newPage();
          page.setDefaultTimeout(15000);
          const pageErrors = []; page.on('pageerror', e => pageErrors.push(e.message));
          page.on('response', res => {
            if (res.status() >= 400 && new URL(res.url()).pathname !== '/api/dictionary/entry') {
              pageErrors.push(`HTTP ${res.status()} ${new URL(res.url()).pathname}`);
            }
          });
          page.on('console', message => {
            if (message.type() !== 'error') return;
            const text = message.text();
            if (/^Failed to load resource: the server responded with a status of 404\b/.test(text)) return;
            pageErrors.push(text);
          });
          await network.install(context);
          const state = typeof scenario.state === 'function' ? scenario.state(entities) : scenario.state;
          await context.addInitScript(storage => {
            if (window.top !== window || sessionStorage.getItem('visual-initialized')) return;
            localStorage.clear();
            for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value);
            sessionStorage.setItem('visual-initialized', '1');
          }, { ...initialStorage(state), ...(workerCache ? { 'song-bureaucracy:node-change-timeline:v1': workerCache } : {}) });
          const started = Date.now();
          try {
            const suffix = typeof scenario.url === 'function' ? scenario.url(entities) : scenario.url || '/';
            await page.goto(new URL(suffix, origin).href, { waitUntil: 'commit', timeout: 45000 });
            await settle(page, network);
            if (!baseline && !workerCache) {
              workerCache = await page.evaluate(() => localStorage.getItem('song-bureaucracy:node-change-timeline:v1'));
              if (workerCache) await fs.writeFile(workerCachePath, workerCache);
            }
            await scenario.run?.({ page, entities, core, click, settle: p => settle(p, network), check: (ok, message) => { check(ok, message); item.assertions.push(message); } });
            if (!scenario.keepHover) await page.mouse.move(2, 2);
            await settle(page, network);
            await scenario.finalCheck?.({ page, check: (ok, message) => { check(ok, message); item.assertions.push(message); } });
            item.state = await page.evaluate(() => ({ url: location.href,
              localStorage: Object.fromEntries(Object.entries(localStorage).filter(([k]) => k !== 'song-bureaucracy:node-change-timeline:v1')),
              fonts: [...document.fonts].map(f => ({ family: f.family, status: f.status })) }));
            check(!item.state.fonts.some(f => f.status === 'error'), '网页字体加载失败');
            check(!pageErrors.length, `页面异常: ${pageErrors.join('; ')}`);
            item.status = 'pass';
          } catch (error) {
            item.status = 'fail'; item.error = error.message;
            report.failures.push({ id, message: error.message });
          } finally {
            item.elapsedMs = Date.now() - started;
            await page.screenshot({ path: path.join(out, item.image), animations: 'disabled', caret: 'hide', timeout: 15000 }).catch(e => {
              item.screenshotError = e.message; item.status = 'fail';
              report.failures.push({ id, message: `截图失败: ${e.message}` });
            });
            report.captures.push(item);
            await context.close();
            console.log(`[${engine} ${size}] ${scenario.id}: ${item.status}${item.error ? ' · ' + item.error : ''}`);
          }
        }
      } finally { await browser.close(); live.delete(browser); }
    }
  } catch (error) { report.failures.push({ id: 'runner', message: error.stack }); }
  finally {
    await closeAll(); process.removeListener('SIGINT', abort); process.removeListener('SIGTERM', abort);
    if (!baseline) await network.flush();
  }
  for (const scene of scenarios) for (const v of viewports) {
    const size = `${v.width}x${v.height}`, prefix = `${scene.id}-${size}`;
    const a = report.captures.find(c => c.id === `${prefix}-chromium`), b = report.captures.find(c => c.id === `${prefix}-webkit`);
    if (a && b && !a.screenshotError && !b.screenshotError) {
      const left = decodePng(await fs.readFile(path.join(out, a.image))), right = decodePng(await fs.readFile(path.join(out, b.image)));
      const {diff, ...metrics} = compareImages(left, right);
      await fs.writeFile(path.join(out, `${prefix}-pair.png`), encodePng(joinImages(left, right)));
      await fs.writeFile(path.join(out, `${prefix}-engine-diff.png`), encodePng(diff));
      report.pairs.push({ scene: scene.id, viewport: size, image: `${prefix}-pair.png`, diff: `${prefix}-engine-diff.png`, ...metrics });
    }
  }
  if (baseline) for (const item of report.captures.filter(c => !c.screenshotError)) {
    try {
      const a = decodePng(await fs.readFile(path.join(baseline, item.image))), b = decodePng(await fs.readFile(path.join(out, item.image)));
      const {diff, ...metrics} = compareImages(a, b);
      const image = `${item.id}-baseline-diff.png`;
      await fs.writeFile(path.join(out, image), encodePng(diff));
      report.comparisons.push({ id: item.id, image, ...metrics, classification: metrics.changedPixels ? '待确认' : '一致' });
    } catch (error) { report.failures.push({ id: item.id, message: `基准对比失败: ${error.message}` }); }
  }
  report.mocks = [...network.mocked]; report.blocked = network.blocked; report.networkErrors = network.errors;
  report.verifiedAssets = network.verifiedAssets;
  if (network.errors.length || network.blocked.length) report.failures.push({ id: 'network', message: '存在未预期请求或读取失败，见networkErrors/blocked' });
  const after = await protectedSources();
  report.concurrentChanges = Object.keys({ ...before, ...after }).filter(p => before[p] !== after[p]);
  if (report.concurrentChanges.length) report.failures.push({ id: 'source-changed', message: `检查期间源码发生变化，需停止: ${report.concurrentChanges.join(', ')}` });
  report.fixtures = network.manifest();
  report.completeMatrix = report.captures.filter(c => !c.screenshotError).length === scenarios.length * viewports.length * engines.length;
  report.dataVersion = { before: versionBefore, after: baseline ? null : await liveVersion() };
  if (!baseline && report.dataVersion.before !== report.dataVersion.after) report.failures.push({ id: 'data-changed', message: '采集期间数据版本变化，基准无效' });
  report.needsReview = report.comparisons.filter(c => c.changedPixels > 0).map(c => c.id);
  await fs.writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  await writeVisualReport(out, report);
  if (opt.baseline && !report.failures.length && report.completeMatrix && scenarios.length === SCENARIOS.length && viewports.length === 4 && engines.length === 2) {
    await fs.writeFile(path.join(outputRoot, 'baseline.txt'), out + '\n');
  }
  console.log(`报告: ${path.join(out, 'index.html')}\n截图 ${report.captures.length}，失败 ${report.failures.length}`);
  if (report.failures.length) process.exitCode = 1;
  else if (report.needsReview.length) process.exitCode = 2;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
