import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

test('新请求中止旧扫描，已完成结果仅对应最新请求', async () => {
  const messages = [], timers = [], scanned = [];
  let clock = 0;
  const state = vm.createContext({
    self: { postMessage: value => messages.push(value) },
    performance: { now: () => (clock += 9) },
    setTimeout: callback => timers.push(callback),
    focusChangeSteps: function* (_, focusId) {
      for (let i = 0; i < 3; i++) { scanned.push(focusId); yield; }
      return { focusId };
    },
  });
  const source = readFileSync(new URL('../../src/workers/focus_changes.worker.js', import.meta.url), 'utf8')
    .replace(/^import .*;$/m, '');
  vm.runInContext(source, state);
  await state.self.onmessage({ data: { type: 'init', payload: {} } });
  const old = state.self.onmessage({ data: { token: 1, focusId: 10 } });
  const latest = state.self.onmessage({ data: { token: 2, focusId: 20 } });
  while (timers.length) { timers.shift()(); await Promise.resolve(); }
  await Promise.all([old, latest]);
  assert.equal(scanned.filter(id => id === 10).length, 1);
  assert.equal(messages.some(item => item.token === 1 && item.cancelled), true);
  assert.equal(messages.some(item => item.token === 1 && item.summary), false);
  assert.equal(messages.find(item => item.token === 2 && item.summary).summary.focusId, 20);
});
