import test from "node:test";
import assert from "node:assert/strict";
import { parentRenameBoundaries, continuousRectDash } from "./parent_rename_continuity.js";

const links = [{ source: 1, target: 2, kind: "rename", moment: 993.75 }];
const org = (before = [1], after = [2]) => ({
  intervals: [{ start: 991, end: 993.75, parents: before }, { start: 993.75, end: 996, parents: after }],
  events: [],
});
const edges = (value, relations = links) => [...parentRenameBoundaries(value, relations)];

test("上级同日改名时下级连续，重复证据不重复制造边界", () => {
  assert.deepEqual(edges(org()), [1]);
  assert.deepEqual(edges(org(), [...links, ...links]), [1]);
});

test("共同上级不变时允许其余上级一对一改名；集合顺序无意义", () => {
  assert.deepEqual(edges(org([1, 3], [3, 2])), [1]);
  assert.deepEqual(edges(org([1, 3], [3, 1])), []);
});

test("真实改隶、父项增减和部分改名仍保留边界", () => {
  assert.deepEqual(edges(org(), [{ ...links[0], kind: "affiliation_change" }]), []);
  assert.deepEqual(edges(org([1], [2, 3])), []);
  assert.deepEqual(edges(org([1, 3], [2])), []);
  assert.deepEqual(edges(org([1, 3], [2, 4])), []);
});

test("仅同年不足以证明改名，反向或歧义对应也不取消边界", () => {
  assert.deepEqual(edges(org(), [{ ...links[0], moment: 993.76 }]), []);
  assert.deepEqual(edges(org(), [{ ...links[0], source: 2, target: 1 }]), []);
  const ambiguous = [1, 3].flatMap((source) => [2, 4].map((target) => ({ ...links[0], source, target })));
  assert.deepEqual(edges(org([1, 3], [2, 4]), ambiguous), []);
});

test("断档、重叠、未定年和机构自身的变化不被抹平", () => {
  for (const end of [993.5, 994]) {
    const value = org(); value.intervals[0].end = end;
    assert.deepEqual(edges(value), []);
  }
  assert.deepEqual(edges({ ...org(), undated: true }), []);
  for (const type of ["restore", "abolish", "affiliation_change", "staffing_change"]) {
    assert.deepEqual(edges({ ...org(), events: [{ moment: 993.75, type, effect: "preserve" }] }), []);
  }
  const value = org(); value.intervals[0].exit = { kind: "撤" };
  assert.deepEqual(edges(value), []);
});

test("连续两次上级改名均被识别，机构原始区间不改写", () => {
  const value = org(); value.intervals[1].end = 994.9;
  value.intervals.push({ start: 994.9, end: 996, parents: [1] });
  const raw = structuredClone(value);
  assert.deepEqual(edges(value, [...links, { source: 2, target: 1, kind: "rename", moment: 994.9 }]), [1, 2]);
  assert.deepEqual(value, raw);
});

test("连续条带的两侧共享竖边均省去，上下边与外侧起止边保留", () => {
  // 在四条边中点采样，避免描边端点误差；非等宽高防止只对方形有效。
  function paintedEdges(left, right) {
    const w = 120, h = 18;
    const dash = continuousRectDash(w, h, left, right)?.split(" ").map(Number);
    return [w / 2, w + h / 2, w + h + w / 2, 2 * w + h + h / 2].map((position) => {
      if (!dash) return true;
      for (let i = 0; i < dash.length; i += 1) {
        if (position < dash[i]) return i % 2 === 0;
        position -= dash[i];
      }
      throw new Error("描边长度未覆盖矩形");
    });
  }
  assert.deepEqual(paintedEdges(false, false), [true, true, true, true]);
  assert.deepEqual(paintedEdges(false, true), [true, false, true, true]);
  assert.deepEqual(paintedEdges(true, true), [true, false, true, false]);
  assert.deepEqual(paintedEdges(true, false), [true, true, true, false]);
});

test("不等高家族框只消去共享竖段，较高框多出的外轮廓仍保留", () => {
  const dash = continuousRectDash(120, 60, 20, 30).split(" ").map(Number);
  const painted = (position) => {
    for (let i = 0; i < dash.length; i += 1) {
      if (position < dash[i]) return i % 2 === 0;
      position -= dash[i];
    }
    throw new Error("超出轮廓");
  };
  assert.equal(painted(120 + 15), false);
  assert.equal(painted(120 + 45), true);
  assert.equal(painted(300 + 10), true);
  assert.equal(painted(300 + 50), false);
});
