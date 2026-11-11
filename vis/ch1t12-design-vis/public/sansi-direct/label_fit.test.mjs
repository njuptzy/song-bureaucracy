import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('./sansi_ribbon.js', import.meta.url), 'utf8');
const context = vm.createContext({ LABEL_MIN: 9, textWidth: (text, size) => [...text].length * size });
vm.runInContext(source.slice(source.indexOf('function splitTwo('), source.indexOf('const fitItemLabel')), context);
test('焦点名称横向或纵向放不下时隐藏，足够空间时仍可显示', () => {
  assert.equal(context.fixedLabel('盐铁', 20, 20, 14), null);
  assert.equal(context.fixedLabel('盐铁', 40, 13, 14), null);
  assert.ok(context.fixedLabel('盐铁', 40, 16, 14));
  assert.equal(context.fixedLabel('三司开拆司', 42, 30, 14), null);
  assert.equal(context.fixedLabel('三司开拆司', 42, 31, 14).lines.length, 2);
});
test('普通名称字号下限和完整行高同时受条带空间约束', () => {
  assert.equal(context.fitLabel('盐铁', 100, 9, 14), null);
  assert.equal(context.fitLabel('三司开拆司', 8, 100, 14), null);
  for (const height of [10, 14, 24, 32]) {
    const fit = context.fitLabel('三司开拆司', 35, height, 14);
    if (!fit) continue;
    assert.ok(fit.lines.every(line => [...line].length * fit.size <= 35 + 1e-8));
    assert.ok(fit.size * fit.lines.length * 1.1 <= height + 1e-8);
  }
});
