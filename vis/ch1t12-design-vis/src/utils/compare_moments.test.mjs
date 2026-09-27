import assert from "node:assert/strict";
import test from "node:test";

import { compareMonthOptions, momentMonth, momentText, monthEndMoment } from "./compare_moments.js";
import { intraYearFraction } from "./snapshot.js";

test("月末时刻包含该月及其闰月的全部日期，早于下月", () => {
  const end = monthEndMoment(993, 5);
  assert.ok(end > 993 + intraYearFraction(5, false, 30));
  assert.ok(end > 993 + intraYearFraction(5, true, 30));
  assert.ok(end < 993 + intraYearFraction(6, false, 0));
  assert.equal(momentMonth(end), 5);
});

test("月份选项：年初、十一个月末、十二月即年末，并标出变化所在月份", () => {
  const stages = [
    { moment: 993, label: "年初", isYearStart: true, changes: { appeared: [] } },
    { moment: 993 + intraYearFraction(5, false, 21), label: "五月二十一日", isYearStart: false, changes: {} },
    { moment: 993 + intraYearFraction(10, true, 25), label: "闰十月二十五日", isYearStart: false, changes: {} },
  ];
  const options = compareMonthOptions(993, stages);
  assert.equal(options.length, 13);
  assert.deepEqual(options[0], { key: "start", label: "年初", short: "年初", moment: 993, changeLabels: [] });
  assert.equal(options[11].short, "十一");
  assert.deepEqual(options[5].changeLabels, ["五月二十一日"]);
  assert.deepEqual(options[10].changeLabels, ["闰十月二十五日"]);
  assert.equal(options[12].moment, null);
  assert.equal(options[12].label, "年末");
});

test("年初分段本身有变化时标在年初", () => {
  const options = compareMonthOptions(994, [
    { moment: 994, label: "年初", isYearStart: true, changes: { appeared: [1] } },
  ]);
  assert.deepEqual(options[0].changeLabels, ["年初"]);
});

test("时刻文字", () => {
  assert.equal(momentText(993, null), "993年年末");
  assert.equal(momentText(993, 993), "993年年初");
  assert.equal(momentText(993, monthEndMoment(993, 5)), "993年五月末");
  assert.equal(momentText(993, 993 + intraYearFraction(10, false, 25), "十月二十五日"), "993年十月二十五日");
});
