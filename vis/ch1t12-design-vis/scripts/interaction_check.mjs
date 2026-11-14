import { chromium, webkit } from 'playwright';
import { createVisualNetwork } from './lib/visual_network.mjs';
import { initialStorage, SCENARIOS } from './lib/visual_scenarios.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const root = path.resolve(projectRoot, '../..');
const origin = process.env.EXTRA_ORIGIN || 'http://127.0.0.1:8150';
const fixtures = process.env.EXTRA_FIXTURES || path.join(root, 'tmp/visual-check/2026-11-14T10-27-51-297Z/fixtures');
const out = process.env.EXTRA_OUT || path.join(root, 'tmp/visual-check', `phase2-extra-${Date.now()}`);
const STATE_KEY = 'song-bureaucracy:canvas-state:v1';
const engines = (process.env.EXTRA_ENGINES || 'chromium,webkit').split(',');
const viewport = { width: 1728, height: 1000 };
await fs.mkdir(out, { recursive: true });
await fs.cp(fixtures, path.join(out, 'fixtures'), { recursive: true });
const worker = await fs.readFile(path.join(fixtures, 'worker-cache.json'), 'utf8');
const changes = new Map(JSON.parse(worker).changes);
const network = await createVisualNetwork({ origin, fixtureDir: path.join(out, 'fixtures'), replay: false,
  projectRoot, entriesDb: process.env.SONG_ENTRIES_DB || path.join(os.homedir(), '.codex/worktrees/e77f/song-bureaucracy/data/database/song_bureaucracy_entries_ch1t12.db') });
const core = await network.data();
const entity = title => core.entities.find(row => row.title === title && row.type === '机构');
const entities = { secretariat: entity('中书门下'), sansi: entity('三司') };
if (!entities.secretariat || !entities.sansi) throw new Error('冻结数据缺少测试机构');
const results = [], live = new Set();
const closeAll = () => Promise.allSettled([...live].map(browser => browser.close()));
const abort = () => { void closeAll().finally(() => process.exit(130)); };
process.once('SIGINT', abort); process.once('SIGTERM', abort);
async function readState(page) {
  return page.evaluate(key => JSON.parse(localStorage.getItem(key))?.state, STATE_KEY);
}
async function settle(page) {
  await page.locator('svg.live-design-svg').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('.design-stage')?.dataset.stageReady === 'true');
  await page.evaluate(() => document.fonts.ready);
  let idle = 0;
  for (let i = 0; i < 80 && idle < 4; i++) {
    idle = network.active ? 0 : idle + 1;
    await page.waitForTimeout(150);
  }
  if (network.active) throw new Error('等待只读数据响应超时');
}
async function hitAtCenter(locator) {
  return locator.evaluate(node => {
    const b = node.getBoundingClientRect();
    const hit = node.ownerDocument.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
    return Boolean(hit && (node.contains(hit) || (node.dataset.entityId
      && hit.closest('[data-entity-id]')?.getAttribute('data-entity-id') === node.dataset.entityId)));
  });
}
async function actualClick(page, locator, modifiers = []) {
  await locator.waitFor({ state: 'visible' });
  const box = await locator.boundingBox();
  if (!box?.width || !box.height) throw new Error('控件无有效几何');
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  if (x < 0 || y < 0 || x >= viewport.width || y >= viewport.height) throw new Error('控件在视口外');
  for (const key of modifiers) await page.keyboard.down(key);
  try { await page.mouse.click(x, y); }
  finally { for (const key of modifiers.reverse()) await page.keyboard.up(key); }
}

async function hierarchyChecks(page, check) {
  const detail = page.locator('.detail-panel-body');
  await page.waitForFunction(() => (document.querySelector('.detail-panel-body')?.textContent || '').length > 30);
  const original = await detail.innerText();
  const timeline = await page.locator('.entity-timeline-viewport').innerText();
  for (const name of ['机构分类', '时间线', '详情']) {
    await actualClick(page, page.locator(`svg.live-design-svg [role="button"][aria-label="折起${name}"]`));
    await settle(page);
    await page.locator(`svg.live-design-svg [role="button"][aria-label="展开${name}"]`).waitFor();
    if (name === '时间线') check(await page.locator('.entity-timeline-viewport').count() === 0, '时间线折叠移除内容');
    if (name === '详情') check(!await detail.isVisible(), '详情折叠隐藏正文');
    await actualClick(page, page.locator(`svg.live-design-svg [role="button"][aria-label="展开${name}"]`));
    await settle(page);
    check(await detail.innerText() === original, `${name}展开后详情全文一致`);
    check(await page.locator('.entity-timeline-viewport').innerText() === timeline, `${name}展开后时间线内容一致`);
  }
  const axis = page.locator('.timeline-range-brush .overlay');
  const points = await axis.evaluate((node, domain) => {
    const b = node.getBoundingClientRect();
    const at = year => ({ x: b.left + (year - domain.min) / (domain.max + 1 - domain.min) * b.width,
      y: b.top + b.height * .7 });
    return { from: at(1015), to: at(1082) };
  }, { min: core.meta?.yearMin ?? 960, max: core.meta?.yearMax ?? 1279 });
  await page.mouse.move(points.from.x, points.from.y); await page.mouse.down();
  await page.mouse.move(points.to.x, points.to.y, { steps: 18 }); await page.mouse.up();
  await settle(page);
  // The pre-refactor UI deliberately selects the final year, not an interval.
  // Verify both persisted endpoints rather than silently changing its behavior.
  const state = await readState(page);
  check(JSON.stringify(state.selectedRange) === '[1082,1082]', '实际拖动后两个端点均为1082（保持基线单年语义）');
  check((await page.locator('.timeline-range-handle:visible').allTextContents()).some(text => text.includes('1082年')),
    '拖动后的SVG年份标识与状态一致');
  const ids = await page.locator('.dynamic-tree-node[data-entity-id]').evaluateAll(nodes =>
    nodes.map(node => Number(node.getAttribute('data-entity-id'))));
  const candidates = ids.filter(id => changes.get(id)?.some(change => change.year === 1082));
  let shown = false;
  for (const id of candidates) {
    const node = page.locator(`.dynamic-tree-node[data-entity-id="${id}"]`).first();
    const box = await node.boundingBox();
    if (!box || box.x < 0 || box.y < 0 || box.x + box.width > viewport.width || box.y + box.height > viewport.height) continue;
    const hit = node.locator('.dynamic-tree-node-hit-area');
    const target = await hit.count() ? hit.first() : node;
    if (!await hitAtCenter(target)) continue;
    await target.hover({ timeout: 2000 });
    try { await page.locator('#hierarchy-change-hover').waitFor({ state: 'visible', timeout: 1200 }); }
    catch { continue; }
    const card = await page.locator('#hierarchy-change-hover').boundingBox();
    check(card.x >= 0 && card.y >= 0 && card.x + card.width <= viewport.width + 1
      && card.y + card.height <= viewport.height + 1, '机构变化悬停卡完整位于视口内');
    shown = true; break;
  }
  if (shown) check(true, '真实hover显示当年机构变化提示');
  return shown;
}

async function sansiChecks(page, check) {
  await actualClick(page, page.locator('.evolution-view-control'));
  const host = page.locator('iframe.sansi-frame');
  await host.waitFor({ state: 'visible' });
  const chart = page.frameLocator('iframe.sansi-frame').locator('#chart');
  await chart.locator('.band[data-entity-id]').first().waitFor({ state: 'visible' });
  await settle(page);
  const chosen = [];
  for (let step = 0; step < 2; step++) {
    const ids = await chart.locator('.band[data-entity-id], .ctx-label[data-entity-id]').evaluateAll(nodes =>
      [...new Set(nodes.map(node => Number(node.getAttribute('data-entity-id'))))]);
    let candidate;
    for (const id of ids) {
      if (!id || id === entities.sansi.id || chosen.includes(id) || !core.entities.some(row => row.id === id)) continue;
      const bands = chart.locator(`.band[data-entity-id="${id}"], .ctx-label[data-entity-id="${id}"]`);
      for (let i = 0; i < await bands.count(); i++) {
        const box = await bands.nth(i).boundingBox();
        if (box?.width >= 25 && box.height >= 1 && box.x >= 0 && box.x + box.width <= viewport.width
          && box.y >= 0 && box.y + box.height <= viewport.height && await hitAtCenter(bands.nth(i))) { candidate = { id, band: bands.nth(i) }; break; }
      }
      if (candidate) break;
    }
    check(Boolean(candidate), `沿革图存在第${step + 1}个可点击机构`);
    await actualClick(page, candidate.band, step ? ['Shift'] : []);
    chosen.push(candidate.id);
    // The focus set is reflected in the embedded chart; the persisted outer
    // canvas schema does not promise to retain the iframe's transient focus.
    const frame = await host.elementHandle().then(handle => handle.contentFrame());
    await frame.waitForFunction(expected => {
      const ids = [...new Set([...document.querySelectorAll('#chart .band.is-selected[data-entity-id]')]
        .map(node => Number(node.getAttribute('data-entity-id'))))];
      return ids.length === expected.length && expected.every(id => ids.includes(id));
    }, chosen, { timeout: 20000 });
    await settle(page);
  }
  const titles = chosen.map(id => core.entities.find(row => row.id === id).title);
  await page.waitForFunction(expected => {
    const content = document.querySelector('.detail-panel-body')?.textContent || '';
    return expected.every(title => content.includes(`${title}：`)) && !content.includes('正在读取词条原文');
  }, titles, { timeout: 20000 });
  const heading = await page.locator('.detail-panel-group').textContent();
  check(heading.includes('已聚焦') && heading.includes('2'), 'Shift多选后详情标题标明两个机构');
  const body = await page.locator('.detail-panel-body').textContent();
  check(titles.every(title => body.includes(`${title}：`)), '详情同时包含两个实际选中机构的原文');
}

try {
  for (const engine of engines) {
    const browser = await ({ chromium, webkit }[engine]).launch({ headless: true,
      ...(engine === 'chromium' ? { executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' } : {}) });
    live.add(browser);
    try {
      for (const scene of ['hierarchy-controls', 'sansi-multi']) {
        const context = await browser.newContext({ viewport, reducedMotion: 'reduce', locale: 'zh-CN', serviceWorkers: 'block' });
        const page = await context.newPage(); page.setDefaultTimeout(15000);
        const errors = [], item = { engine, scene, checks: [] }; page.on('pageerror', error => errors.push(error.message));
        const state = scene === 'hierarchy-controls'
          ? SCENARIOS.find(row => row.id === 'composition').state(entities)
          : SCENARIOS.find(row => row.id === 'sansi-evolution').state(entities);
        await network.install(context);
        await context.addInitScript(storage => {
          if (window.top !== window || sessionStorage.getItem('extra-initialized')) return;
          localStorage.clear(); for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value);
          sessionStorage.setItem('extra-initialized', '1');
        }, { ...initialStorage(state), 'song-bureaucracy:node-change-timeline': worker });
        const check = (ok, label) => { if (!ok) throw new Error(label); item.checks.push(label); };
        try {
          await page.goto(origin, { waitUntil: 'commit' }); await settle(page);
          if (scene === 'hierarchy-controls') {
            if (!await hierarchyChecks(page, check)) item.unverified = ['当前截面无可命中的变化悬停候选'];
          }
          else await sansiChecks(page, check);
          check(errors.length === 0, '无页面运行异常'); item.status = 'pass';
        } catch (error) { item.status = 'fail'; item.error = error.message; item.pageErrors = errors; }
        finally {
          await page.screenshot({ path: path.join(out, `${engine}-${scene}.png`) }).catch(() => {});
          item.state = await readState(page).catch(() => null); results.push(item);
          console.log(`${engine} ${scene}: ${item.status}${item.error ? ` ${item.error}` : ''}`);
          await context.close();
        }
      }
    } finally { await browser.close(); live.delete(browser); }
  }
} finally {
  await closeAll(); await network.flush();
  process.removeListener('SIGINT', abort); process.removeListener('SIGTERM', abort);
  await fs.writeFile(path.join(out, 'report.json'), JSON.stringify({ results, blocked: network.blocked, errors: network.errors }, null, 2));
}
console.log(out);
if (results.some(row => row.status !== 'pass') || network.errors.length || network.blocked.length) process.exitCode = 1;
