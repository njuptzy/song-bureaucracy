import test from "node:test";
import assert from "node:assert/strict";
import { fitHorizontalCompositionText } from "./composition_text.js";

const base = { title: "机构", staffText: "官员二人吏员三人", width: 80, height: 90, titleSize: 20, staffSize: 10 };
const measure = (text, role) => Array.from(text).length * (role === "title" ? 20 : 10);

test("横排编制自动换行，机构名和全文均在格内", () => {
  const fit = fitHorizontalCompositionText(base, measure);
  assert.equal(fit.showTitle, true);
  assert.equal(fit.staffLines.join(""), base.staffText);
  assert.ok(fit.staffLines.every((line) => measure(line, "staff") <= 70));
  assert.ok(fit.staffY + (fit.staffLines.length - 1) * fit.lineHeight + 5 <= base.height);
});

test("名称放不下时隐藏文字，不缩小字体或改变格子", () => {
  const input = Object.freeze({ ...base, width: 30 });
  const fit = fitHorizontalCompositionText(input, measure);
  assert.equal(fit.showTitle, false);
  assert.deepEqual(fit.staffLines, []);
  assert.equal(input.width, 30);
});

test("名称放得下但编制全文放不下时只显示名称", () => {
  const fit = fitHorizontalCompositionText({ ...base, height: 35 }, measure);
  assert.equal(fit.showTitle, true);
  assert.deepEqual(fit.staffLines, []);
});

test("可用高度不足时不显示名称，零面积不制造标签", () => {
  assert.equal(fitHorizontalCompositionText({ ...base, height: 29 }, measure).showTitle, false);
  assert.equal(fitHorizontalCompositionText({ ...base, width: 0, height: 0 }, measure).showTitle, false);
});
