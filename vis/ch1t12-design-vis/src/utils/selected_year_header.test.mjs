import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../components/DesignTemplateCanvas.vue', import.meta.url), 'utf8');
const populate = source.match(/function populateCenter\(svg\) \{[^]*?\n\}/)[0];
for (const mode of ['hierarchy', 'composition', 'evolution']) {
  test(`${mode}没有机构内容时仍刷新所选年份标题`, () => {
    const svg = {};
    const calls = [];
    const context = vm.createContext({
      viewMode: { value: mode },
      renderDynamicHierarchy() { calls.push('hierarchy'); },
      renderDynamicComposition() { calls.push('composition'); },
      renderDynamicEvolution() { calls.push('evolution'); },
      renderSelectedYearHeader(target) { assert.equal(target, svg); calls.push('year'); },
    });
    vm.runInContext(populate, context);
    context.populateCenter(svg);
    assert.deepEqual(calls, [mode, 'year']);
  });
}
