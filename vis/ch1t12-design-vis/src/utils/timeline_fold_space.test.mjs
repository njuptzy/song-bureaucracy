import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const source = readFileSync(new URL('../components/DesignTemplateCanvas.vue', import.meta.url), 'utf8');
const fn = source.match(/function timelineSpareHeight\([^]*?\n}/)[0];
for (const category of [false, true]) {
  for (const filter of [0, 77.2]) {
    test(`短时间线保留折叠释放空间：分类${category}，筛选${filter}`, () => {
      const ctx = vm.createContext({ categoryFolded: () => category, CATEGORY_FOLD: 117.4, filterReleasedHeight: () => filter });
      vm.runInContext(fn, ctx);
      const released = (category ? 117.4 : 0) + filter;
      const baseAvailable = 300, content = 120;
      const spare = ctx.timelineSpareHeight(baseAvailable + released, content);
      assert.ok(Math.abs(spare - 180) < 0.001, '详情得到的空白不因折叠增加');
      assert.ok(Math.abs(baseAvailable + released - spare - content - released) < 0.001);
      assert.equal(ctx.timelineSpareHeight(baseAvailable + released, 1000), 0);
    });
  }
}
