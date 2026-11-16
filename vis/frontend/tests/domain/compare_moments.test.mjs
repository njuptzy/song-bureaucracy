import assert from "node:assert/strict";
import test from "node:test";

import { compareStageOptions, momentText } from "../../src/domain/compare_moments.js";
import { intraYearFraction } from "../../src/domain/snapshot.js";

test("没有年内分段的年份年初即年末，只有“全年”一个截面", () => {
  assert.deepEqual(compareStageOptions(1000, []), [
    { key: "year", label: "全年", title: "该年观察机构无年内变化，年初至年末相同", moment: null },
  ]);
});

test("有年内分段时只列真实分段，最后一段记为年末", () => {
  const may = 993 + intraYearFraction(5, false, 21);
  const options = compareStageOptions(993, [
    { moment: 993, label: "年初", isYearStart: true },
    { moment: may, label: "五月二十一日", isYearStart: false },
    { moment: 993 + intraYearFraction(10, true, 25), label: "闰十月二十五日", isYearStart: false },
  ]);
  assert.deepEqual(options.map((option) => option.label), ["年初", "五月二十一日", "闰十月二十五日（至年末）"]);
  assert.deepEqual(options.map((option) => option.moment), [993, may, null]);
});

test("时刻文字", () => {
  assert.equal(momentText(993, null), "993年年末");
  assert.equal(momentText(993, 993), "993年年初");
  assert.equal(momentText(993, 993 + intraYearFraction(10, false, 25), "十月二十五日"), "993年十月二十五日");
});
