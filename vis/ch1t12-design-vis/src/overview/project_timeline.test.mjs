import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeProjectRange,
  projectTimelineScale,
  projectTimelineBrushRange,
  projectTimelineLabelPlan,
} from "./project_timeline.js";

test("project axis preserves the shared real-year coordinates at every viewport", () => {
  for (const range of [[960, 1279], [980, 1000], [1078, 1085]]) {
    const scale = projectTimelineScale(range, 960);
    assert.equal(scale.x(range[0]), 0);
    assert.equal(scale.x(range[1]), 960);
    assert.equal(scale.x((range[0] + range[1]) / 2), 480);
    for (let year = range[0]; year <= range[1]; year++) {
      assert.ok(Math.abs(scale.year(scale.x(year)) - year) < 1e-8);
    }
  }
});

test("brushing is independent of direction and bounded by the current viewport", () => {
  assert.deepEqual(projectTimelineBrushRange(100, 300, [960, 1000], 400), [970, 990]);
  assert.deepEqual(projectTimelineBrushRange(300, 100, [960, 1000], 400), [970, 990]);
  assert.deepEqual(projectTimelineBrushRange(-100, 900, [960, 1000], 400), [960, 1000]);
  assert.deepEqual(projectTimelineBrushRange(399, 400, [960, 1000], 400), [999, 1000]);
});

test("invalid or zero-width ranges never produce NaN or escape the available years", () => {
  assert.deepEqual(normalizeProjectRange([1290, 950]), [960, 1279]);
  assert.deepEqual(normalizeProjectRange([1279, 1279]), [1278, 1279]);
  assert.deepEqual(normalizeProjectRange([NaN, 1000]), [960, 1279]);
  assert.deepEqual(normalizeProjectRange([1082, 1082], [1080, 1085]), [1082, 1083]);
});

test("original four-year era rule keeps short era space and the 960 boundary", () => {
  const meta = {
    eras: [{ name: "建隆", start: 960, end: 963 }, { name: "乾德", start: 963, end: 968 }, { name: "淳化", start: 990, end: 994 }],
    emperorReigns: [{ name: "太祖", start: 960, end: 976 }, { name: "太宗", start: 976, end: 997 }],
  };
  const plan = projectTimelineLabelPlan(meta, [960, 1000], 800);
  assert.equal(plan.eras[0].startX, 0);
  assert.equal(plan.eras[0].labelVisible, false);
  assert.equal(plan.eras[1].startX, 60);
  assert.equal(plan.eras[1].labelVisible, true);
  assert.equal(plan.eras[2].labelVisible, true);
  assert.equal(plan.reigns[0].startX, 0);
  assert.equal(plan.reigns[0].endX, 320);
  assert.equal(plan.reigns[1].startX, 320);
});

test("zoomed reign and era intervals stay clipped to the shared year domain", () => {
  const plan = projectTimelineLabelPlan({
    eras: [{ name: "熙宁", start: 1068, end: 1077 }, { name: "元丰", start: 1078, end: 1085 }],
    emperorReigns: [{ name: "神宗", start: 1067, end: 1085 }, { name: "哲宗", start: 1085, end: 1100 }],
  }, [1080, 1090], 400);
  assert.equal(plan.eras[0].labelVisible, false);
  assert.equal(plan.eras[1].startX, 0);
  assert.equal(plan.eras[1].endX, 240);
  assert.equal(plan.reigns[0].startX, 0);
  assert.equal(plan.reigns[0].endX, 200);
  assert.equal(plan.reigns[1].endX, 400);
});
