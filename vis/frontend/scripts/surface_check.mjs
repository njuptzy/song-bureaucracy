#!/usr/bin/env node
/**
 * 跨浏览器内核（Chromium / WebKit）只读画板几何、SVG/HTML 共享表面与字体挂载时序核查脚本。
 */
// Read-only cross-engine checks of shared SVG/HTML surfaces and mount timing.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
import { createVisualNetwork, DEFAULT_LOCAL_ORIGIN, localOrigin } from './lib/visual_network.mjs';
import { initialStorage, SCENARIOS } from './lib/visual_scenarios.mjs';
import { measureSurface, surfaceFailures, surfaceDifference } from './lib/surface_assertions.mjs';

const project = fileURLToPath(new URL('..', import.meta.url));
const repo = path.resolve(project, '../..');
const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, index, all) => {
  if (index % 2 === 0) {
    if (!value.startsWith('--') || !all[index + 1]) throw Error('参数须使用 --key value');
    pairs.push([value.slice(2), all[index + 1]]);
  }
  return pairs;
}, []));
const origin = localOrigin(args.url || DEFAULT_LOCAL_ORIGIN);
const base = path.resolve(args.fixtures || path.join(repo, 'tmp/visual-check/2026-11-14T10-27-51-297Z/fixtures'));
const out = path.resolve(args.out || path.join(repo, 'tmp/visual-check/surface-' + new Date().toISOString().replace(/[:.]/g, '-')));
if (out === base || out.startsWith(base + path.sep)) throw Error('不能覆盖输入快照');
try { if ((await fs.readdir(out)).length) throw Error('输出目录必须为空'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
await fs.mkdir(out, { recursive: true });
await fs.cp(base, path.join(out, 'fixtures'), { recursive: true });
const entriesDb = args['entries-db'] || path.join(os.homedir(), '.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_entries_ch1t12.db');
const network = await createVisualNetwork({ origin, fixtureDir: path.join(out, 'fixtures'), replay: false, entriesDb, projectRoot: project });
const core = await network.data();
const target = core.entities.find(entity => entity.title === '中书门下' && entity.type === '机构');
if (!target) throw Error('固定场景缺少中书门下');
const state = SCENARIOS.find(scene => scene.id === 'composition').state({ secretariat: target });
state.viewMode = 'hierarchy'; state.selectedId = target.id;
state.hierarchyExpansion.expandedDetailId = null;
const worker = await fs.readFile(path.join(base, 'worker-cache.json'), 'utf8');
const viewports = (args.viewports || '1728x1000,1440x900,390x844,768x1024').split(',').map(size => {
  const [width, height] = size.split('x').map(Number);
  if (!(width > 0 && height > 0)) throw Error('无效视口');
  return { width, height };
});
const modes = (args.modes || 'normal,delayed-fonts,hidden-resume').split(',');
const engines = (args.engines || 'chromium,webkit').split(',');
if (modes.some(mode => !['normal', 'delayed-fonts', 'hidden-resume', 'failed-fonts', 'partial-fonts'].includes(mode))) throw Error('无效模式');
const report = { origin, target: target.id, captures: [], comparisons: [], failures: [] };
const active = new Set();
const close = async () => Promise.allSettled([...active].map(browser => browser.close()));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void close().finally(() => process.exit(130)); });
try {
  for (const engine of engines) {
    const driver = { chromium, webkit }[engine];
    if (!driver) throw Error('无效内核');
    const browser = await driver.launch({ headless: true, ...(engine === 'chromium' ? {
      executablePath: process.env.CHROME_EXECUTABLE || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    } : {}) });
    active.add(browser);
    try {
      for (const viewport of viewports) for (const mode of modes) {
        const id = `${engine}-${viewport.width}x${viewport.height}-${mode}`;
        const capture = { id, engine, viewport, mode, failures: [] };
        const context = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: 'zh-CN',
          serviceWorkers: 'block', reducedMotion: 'reduce' });
        await network.install(context);
        if (['delayed-fonts', 'failed-fonts', 'partial-fonts'].includes(mode)) {
          await context.route(/\.(?:otf|ttf|woff2?)(?:\?|$)/, async route => {
            if (mode === 'failed-fonts' || (mode === 'partial-fonts' && route.request().url().includes('adobe-song'))) {
              return route.abort('failed');
            }
            await new Promise(resolve => setTimeout(resolve, 3300)); await route.fallback();
          });
        }
        await context.addInitScript(({ storage, hidden }) => {
          for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value);
          if (hidden) {
            const hide = () => {
              const style = document.createElement('style'); style.id = 'surface-initial-hidden';
              style.textContent = '.design-stage{display:none!important}'; document.documentElement.appendChild(style);
            };
            if (document.documentElement) hide(); else document.addEventListener('DOMContentLoaded', hide, { once: true });
          }
        }, { storage: { ...initialStorage(state), 'song-bureaucracy:node-change-timeline:v1': worker }, hidden: mode === 'hidden-resume' });
        const page = await context.newPage(); page.setDefaultTimeout(30000);
        page.on('pageerror', error => capture.failures.push(error.message));
        try {
          const started = Date.now();
          await page.goto(origin, { waitUntil: 'commit' });
          await page.locator('.design-stage').waitFor({ state: 'attached' });
          if (mode === 'hidden-resume') {
            await page.waitForTimeout(3500);
            await page.evaluate(() => document.getElementById('surface-initial-hidden')?.remove());
          }
          await page.locator('svg.live-design-svg').waitFor({ state: 'visible' });
          capture.firstVisibleMs = Date.now() - started;
          await page.evaluate(() => document.fonts.ready);
          capture.fontsSettledMs = Date.now() - started;
          await page.locator('.detail-panel-content').waitFor({ state: 'visible' });
          await page.waitForTimeout(900);
          capture.sample = await page.evaluate(measureSurface);
          capture.failures.push(...surfaceFailures(capture.sample));
          await page.screenshot({ path: path.join(out, `${id}.png`) });
        } catch (error) {
          capture.failures.push(error.message);
          await page.screenshot({ path: path.join(out, `${id}-error.png`) }).catch(() => {});
        } finally { await context.close(); }
        report.captures.push(capture);
        console.log(JSON.stringify({ id, failures: capture.failures, scale: capture.sample?.scale,
          rootMatrix: capture.sample?.rootMatrix, legacy: capture.sample?.legacy }));
      }
    } finally { await browser.close(); active.delete(browser); }
  }
  const reference = report.captures.find(capture => capture.engine === 'chromium' && capture.mode === 'normal' && capture.sample);
  if (reference) for (const capture of report.captures.filter(row => row.sample && row !== reference)) {
    const differences = surfaceDifference(reference.sample, capture.sample);
    report.comparisons.push({ reference: reference.id, candidate: capture.id, differences });
    if (differences.length) capture.failures.push(...differences.map(text => `画板几何不一致：${text}`));
  }
} finally { await close(); await network.flush(); }
report.failures = report.captures.flatMap(capture => capture.failures.map(message => ({ id: capture.id, message })));
report.blocked = network.blocked; report.networkErrors = network.errors; report.verifiedAssets = network.verifiedAssets;
await fs.writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ out, captures: report.captures.length, failures: report.failures.length,
  blocked: network.blocked, networkErrors: network.errors }));
if (report.failures.length || network.blocked.length || network.errors.length) process.exitCode = 1;
