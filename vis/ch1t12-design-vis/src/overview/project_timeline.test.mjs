import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeProjectRange,
  projectTimelineScale,
  projectTimelineBrushRange,
  projectTimelinePanRange,
  projectTimelineKeyboardRange,
  projectTimelineLabelPlan,
  createProjectTimeline,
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

test("panning retains the complete time interval at both dynasty boundaries", () => {
  assert.deepEqual(projectTimelinePanRange([970, 990], -40), [960, 980]);
  assert.deepEqual(projectTimelinePanRange([1250, 1270], 100), [1260, 1280]);
  assert.deepEqual(projectTimelinePanRange([960, 1280], 30), [960, 1280]);
  assert.deepEqual(projectTimelinePanRange([980, 1000], 10), [990, 1010]);
  assert.deepEqual(projectTimelinePanRange([980, 1000], NaN), [980, 1000]);
});

test("axis keyboard navigates intervals and never a selected single year", () => {
  assert.deepEqual(projectTimelineKeyboardRange("ArrowRight", [980, 1000]), [982, 1002]);
  assert.deepEqual(projectTimelineKeyboardRange("ArrowLeft", [980, 1000]), [978, 998]);
  assert.deepEqual(projectTimelineKeyboardRange("Home", [980, 1000]), [960, 1280]);
  assert.deepEqual(projectTimelineKeyboardRange("+", [980, 1000]), [983, 997]);
  assert.deepEqual(projectTimelineKeyboardRange("-", [983, 997]), [980, 1000]);
  assert.deepEqual(projectTimelineKeyboardRange("+", [980, 983]), [980, 983]);
  assert.deepEqual(projectTimelineKeyboardRange("-", [960, 1280]), [960, 1280]);
  assert.equal(projectTimelineKeyboardRange("Enter", [980, 1000]), null);
});

test("axis pointer click leaves the overview unchanged; drag and keys select ranges", async t => {
  // A minimal event target verifies the controller contract without launching a
  // browser or rendering SVG. Loading is held until destroy aborts the request.
  t.mock.method(globalThis, "fetch", (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
  }));
  const listeners = new Map();
  const ranges = [];
  const container = {
    ownerDocument: { defaultView: {} },
    clientWidth: 400,
    style: {},
    setAttribute() {},
    replaceChildren() {},
    getBoundingClientRect: () => ({ left: 0, width: 400 }),
    addEventListener: (type, callback) => listeners.set(type, callback),
    removeEventListener: type => listeners.delete(type),
  };
  const axis = createProjectTimeline(container, { onRangeChange: range => ranges.push(range) });
  const pointer = clientX => ({ button: 0, clientX, pointerId: 1, preventDefault() {} });
  try {
    axis.update({ range: [960, 1000], width: 400 });
    listeners.get("pointerdown")(pointer(100));
    listeners.get("pointerup")(pointer(100));
    assert.deepEqual(ranges, [], "a click must not select a year or narrow the period");
    listeners.get("pointerdown")(pointer(100));
    listeners.get("pointermove")(pointer(300));
    listeners.get("pointerup")(pointer(300));
    assert.deepEqual(ranges, [[970, 990]]);
    listeners.get("keydown")({ key: "ArrowRight", preventDefault() {} });
    assert.deepEqual(ranges.at(-1), [964, 1004]);
    listeners.get("dblclick")(pointer(200));
    assert.deepEqual(ranges.at(-1), [960, 1280]);
  } finally {
    axis.destroy();
    await axis.ready;
  }
  assert.equal(listeners.size, 0);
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
