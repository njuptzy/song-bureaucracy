import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source = fs.readFileSync(new URL('../../src/institution-evolution/ribbon_bridge.js', import.meta.url), 'utf8');
const start = source.indexOf('const readOrGeneratePhases = async');
const fn = source.slice(start, source.indexOf('      retryPhaseSummary =', start));
function harness(load) {
  let paints = 0;
  const context = vm.createContext({ phaseSummaryState: { status: 'idle', error: '' }, requestSerial: 0,
    controller: new AbortController(), rootOrg: { id: 60 }, data: {},
    draw: () => paints++, loadPhaseSummary: load, phaseProgressLabel: () => '读取中',
  });
  context.applyResult = () => { context.phaseSummaryState = { status: 'ready', error: '' }; };
  vm.runInContext(fn + '; globalThis.run = readOrGeneratePhases;', context);
  return { context, paints: () => paints };
}
test('no cached phases: no extra chart redraws or model generation', async () => {
  const h = harness(async (_id, options) => { assert.equal(options.allowGeneration, false); return { status: 'missing' }; });
  await h.context.run();
  assert.equal(h.paints(), 0);
});
test('cached phases redraw once to apply geometry', async () => {
  const h = harness(async () => ({ status: 'ready' }));
  await h.context.run();
  assert.equal(h.paints(), 1);
});
test('manual generation preserves loading and completion paints', async () => {
  const h = harness(async (_id, options) => { assert.equal(options.allowGeneration, true); return { status: 'ready' }; });
  await h.context.run(true);
  assert.equal(h.paints(), 2);
});
test('failed read still paints error, stale response does not repaint', async () => {
  const h = harness(async () => { throw new Error('读取失败'); });
  await h.context.run(); assert.equal(h.paints(), 1); assert.equal(h.context.phaseSummaryState.status, 'error');
  let finish;
  const stale = harness(() => new Promise(resolve => { finish = resolve; }));
  const pending = stale.context.run(); stale.context.requestSerial++; finish({ status: 'ready' });
  await pending; assert.equal(stale.paints(), 0);
});
