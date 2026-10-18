import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  aggregateTimescapeEvents,
  layoutTimescape,
  TIMESCAPE_GEOMETRY,
} from "./timescape_layout.js";

const object = (key, overrides = {}) => ({
  key,
  entityId: key,
  title: `机构${key}`,
  type: "institution",
  category: "中央机构",
  priority: 1,
  segments: [{ start: 960, end: 1280 }],
  events: [],
  ...overrides,
});

const options = { range: [960, 1280], width: 1000, height: 500, measureText: (text) => [...text].length * 15 };
const keys = (layout) => new Set(layout.items.map((item) => item.key));

function assertClear(layout) {
  const { labelHeight, labelOffset, labelPadding, linePadding } = TIMESCAPE_GEOMETRY;
  const rects = layout.items.flatMap((item) => [
    ...item.intervals.map((interval) => ({
      key: item.key,
      x1: interval.x1 - linePadding,
      x2: interval.x2 + linePadding,
      y1: item.y - linePadding,
      y2: item.y + linePadding,
    })),
    ...(item.markerXs || []).map((x) => ({
      key: item.key,
      x1: x - linePadding,
      x2: x + linePadding,
      y1: item.y - linePadding,
      y2: item.y + linePadding,
    })),
    {
      key: item.key,
      x1: item.labelX - labelPadding,
      x2: item.labelX + item.labelWidth + labelPadding,
      y1: item.y - labelOffset - labelHeight,
      y2: item.y - labelOffset + labelPadding,
    },
  ]);
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      const a = rects[i];
      const b = rects[j];
      if (a.key === b.key) continue;
      assert.ok(!(a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2), `overlap: ${a.key} / ${b.key}`);
    }
  }
  for (const item of layout.items) {
    assert.ok(item.y - labelOffset - labelHeight >= 0);
    assert.ok(item.y + linePadding <= layout.contentHeight);
    assert.ok(item.labelX >= 0);
    assert.ok(item.labelX + item.labelWidth <= layout.contentWidth);
  }
}

describe("TimeScape interval layout", () => {
  it("clips exclusive year intervals and preserves a real abolition/restoration gap", () => {
    const source = Object.freeze(object("restored", {
      segments: Object.freeze([
        Object.freeze({ start: 950, end: 983, uncertainStart: true }),
        Object.freeze({ start: 993, end: 1300, uncertainEnd: true }),
      ]),
    }));
    const result = layoutTimescape([source, object("outside", { segments: [{ start: 1280, end: 1300 }] })], options);
    const [item] = result.items;
    assert.equal(result.totalCandidates, 1);
    assert.equal(item.intervals.length, 2);
    assert.equal(item.intervals[0].start, 960);
    assert.equal(item.intervals[0].end, 983);
    assert.equal(item.intervals[1].start, 993);
    assert.equal(item.intervals[1].end, 1280);
    assert.equal(item.intervals[0].uncertainStart, true);
    assert.equal(item.intervals[1].clippedEnd, true);
    assert.ok(item.intervals[0].x2 < item.intervals[1].x1);
    assert.equal(source.segments[0].start, 950);
    assertClear(result);
  });

  it("reuses a row for disjoint objects but includes the full label in collision geometry", () => {
    const disjoint = layoutTimescape([
      object("a", { title: "甲", segments: [{ start: 960, end: 980 }] }),
      object("b", { title: "乙", segments: [{ start: 1100, end: 1120 }] }),
    ], options);
    assert.equal(disjoint.items.length, 2);
    assert.equal(disjoint.referenceRowCount, 1);
    assertClear(disjoint);
    const longLabel = layoutTimescape([
      object("a", { title: "这是一个不允许截断的完整机构名称", segments: [{ start: 960, end: 961 }] }),
      object("b", { title: "乙", segments: [{ start: 962, end: 963 }] }),
    ], options);
    // 全局对象只覆盖三年，在宽窗口内压缩后长标签仍参与采样，不能硬画重叠的第二条。
    assert.equal(longLabel.items.length, 1);
    assertClear(longLabel);
  });

  it("keeps all pinned event endpoints and grows vertically instead of hiding them", () => {
    const data = Array.from({ length: 90 }, (_, index) => object(`pin:${index}`, { priority: index / 90 }));
    const result = layoutTimescape(data, { ...options, height: 64, pinnedKeys: data.map((item) => item.key) });
    assert.equal(result.items.length, data.length);
    assert.equal(result.unlabelledCount, 0);
    assert.ok(result.contentHeight > 90 * 30);
    assert.ok(result.items.every((item) => item.pinned));
    assertClear(result);
  });

  it("keeps pinned unknown/out-of-range objects as labels without inventing life intervals", () => {
    const result = layoutTimescape([
      object("future", { segments: [{ start: 1300, end: 1340 }] }),
      object("unknown", { segments: [{ start: null, end: 1280 }] }),
    ], { ...options, pinnedKeys: ["future", "unknown"] });
    assert.equal(result.items.length, 2);
    assert.ok(result.items.every((item) => item.outOfRange && item.intervals.length === 0));
    assertClear(result);
  });

  it("includes exact event markers outside life intervals in row and sampling collision geometry", () => {
    const data = [
      object("early", { title: "早期机构", segments: [{ start: 960, end: 980 }], markerYears: [1100] }),
      object("late", { title: "后期机构", segments: [{ start: 1100, end: 1120 }] }),
    ];
    const result = layoutTimescape(data, { ...options, height: 72 });
    assert.equal(result.items.length, 2);
    assert.notEqual(result.items[0].row, result.items[1].row);
    assert.deepEqual(result.items.find((item) => item.key === "early").markerXs, [437.5]);
    assertClear(result);
    const pinned = layoutTimescape(data, { ...options, height: 36, pinnedKeys: ["early", "late"] });
    assert.equal(pinned.items.length, 2);
    assertClear(pinned);
  });

  it("shows marker-only candidates without inventing a life interval or dropping repeated events", () => {
    const result = layoutTimescape([
      object("marker-only", { segments: [{ start: 960, end: 980 }], markerYears: [1090, 1100, 1100, 1120] }),
    ], { ...options, range: [1080, 1120] });
    assert.equal(result.totalCandidates, 1);
    assert.equal(result.items.length, 1);
    assert.deepEqual(result.items[0].intervals, []);
    assert.deepEqual(result.items[0].markerXs, [250, 500]);
    assert.equal(result.items[0].outOfRange, false);
    assert.equal(result.items[0].noVisibleLife, true);
    assert.deepEqual(result.items[0].markerYears, [1090, 1100, 1100, 1120]);
    assertClear(result);
  });

  it("clusters related objects around a pinned focus without changing any time coordinate", () => {
    const data = Array.from({ length: 36 }, (_, index) => object(`org:${index}`, { priority: 1 - index / 36 }));
    const baseline = layoutTimescape(data, { ...options, height: 2000 });
    const focused = layoutTimescape(data, {
      ...options,
      height: 2000,
      focusKey: "org:0",
      relatedKeys: ["org:7", "org:12", "org:19"],
    });
    const cluster = focused.items.filter((item) => ["org:0", "org:7", "org:12", "org:19"].includes(item.key));
    assert.equal(cluster.length, 4);
    const rows = cluster.map((item) => item.row);
    assert.equal(Math.max(...rows) - Math.min(...rows), 3);
    for (const item of focused.items) {
      assert.deepEqual(item.intervals, baseline.items.find((before) => before.key === item.key).intervals);
    }
    assert.equal(focused.items.find((item) => item.key === "org:0").pinned, true);
    assertClear(focused);
  });

  it("retains every context line while expanding readable labels through height and zoom", () => {
    const data = Array.from({ length: 400 }, (_, index) => {
      const start = 960 + (index * 31) % 230;
      return object(`org:${index}`, {
        priority: (400 - index) / 400,
        category: ["中央机构", "内廷机构", "州县机构", "未知"][index % 4],
        type: ["institution", "office", "clerk", "unknown"][index % 4],
        segments: [{ start, end: Math.min(1280, start + 20 + index % 70) }],
      });
    });
    const common = { ...options, pinnedKeys: ["org:20", "org:82", "org:115"] };
    const small = layoutTimescape(data, { ...common, height: 200 });
    const taller = layoutTimescape(data, { ...common, height: 500 });
    const zoomed = layoutTimescape(data, { ...common, height: 500, zoom: 2 });
    for (const result of [small, taller, zoomed]) {
      assert.deepEqual(new Set(result.contextItems.map(item => item.key)), new Set(data.map(item => item.key)));
      assert.ok(common.pinnedKeys.every(key => keys(result).has(key)));
    }
    assert.ok(zoomed.items.length > small.items.length);
    [small, taller, zoomed].forEach(assertClear);
    assert.deepEqual(layoutTimescape(data.slice().reverse(), common), layoutTimescape(data, common));
  });

  it("keeps reference rows and y positions stable when the time window narrows", () => {
    const data = Array.from({ length: 90 }, (_, index) => object(`stable:${index}`, {
      priority: 1 - index / 100,
      segments: [{ start: 960 + index * 2, end: 1100 + index * 2 }],
      markerYears: [970 + index, 1100 + index],
    }));
    const broad = layoutTimescape(data, { ...options, height: 1500 });
    const narrow = layoutTimescape(data, { ...options, height: 1500, range: [1060, 1100] });
    assert.equal(broad.referenceRowCount, narrow.referenceRowCount);
    const before = new Map(broad.items.map((item) => [item.key, item]));
    let checked = 0;
    for (const item of narrow.items) {
      if (!before.has(item.key)) continue;
      assert.equal(item.row, before.get(item.key).row);
      assert.equal(item.y, before.get(item.key).y);
      checked += 1;
    }
    assert.ok(checked > 5);
    assertClear(broad);
    assertClear(narrow);
  });

  it("separates pinned labels even when their reference intervals shared a row", () => {
    const result = layoutTimescape([
      object("first", { title: "前一个完整机构名称", segments: [{ start: 960, end: 961 }] }),
      object("second", { title: "后一个完整机构名称", segments: [{ start: 962, end: 963 }] }),
    ], { ...options, height: 36, pinnedKeys: ["first", "second"] });
    assert.equal(result.referenceRowCount, 1);
    assert.equal(result.items.length, 2);
    assert.ok(result.items[0].y !== result.items[1].y);
    assertClear(result);
  });

  it("does not promote a low-priority domain representative over a higher-priority object", () => {
    const data = [
      object("high:1", { priority: 0.9 }),
      object("high:2", { priority: 0.8 }),
      object("low:1", { priority: 0.1, category: "路级机构" }),
      object("unknown", { priority: 0.85, category: null }),
    ];
    const result = layoutTimescape(data, { ...options, height: 32 });
    assert.deepEqual([...keys(result)], ["high:1"]);
    assertClear(result);
  });

  it("uses the measured width of a long label and provides horizontal space for it", () => {
    const result = layoutTimescape([object("long", { title: "完整名称" })], {
      ...options,
      width: 100,
      measureText: () => ({ width: 420 }),
    });
    assert.equal(result.items[0].labelWidth, 420);
    assert.ok(result.contentWidth >= 420);
    assert.equal(result.timeWidth, 100);
    assert.equal(result.items[0].intervals[0].x2, 100);
    assertClear(result);
  });

  it("handles 6000 objects with indexed geometry rather than an all-pairs layout", () => {
    const data = Array.from({ length: 6000 }, (_, index) => {
      const start = 960 + index % 180;
      return object(`large:${index}`, {
        priority: (6000 - index) / 6000,
        segments: [{ start, end: Math.min(1280, start + 30 + index % 90) }],
      });
    });
    const started = performance.now();
    const result = layoutTimescape(data, options);
    assert.equal(result.totalCandidates, 6000);
    assert.equal(result.unlabelledCount + result.items.length, 6000);
    assert.equal(result.contextItems.length, 6000);
    assert.ok(performance.now() - started < 5000, "6000-object layout exceeded 5 seconds");
    assertClear(result);
  });
});

describe("TimeScape full-data event aggregation", () => {
  it("deduplicates IDs and bins all exact events independently of line visibility", () => {
    const result = aggregateTimescapeEvents([
      { id: 1, year: 960, timeType: "exact", category: "structure" },
      { id: "1", year: 960, timeType: "exact", category: "structure" },
      { id: 2, year: 969, timeType: "exact", category: "staff" },
      { id: 3, year: 970, timeType: "exact", category: "name" },
      { id: 4, year: 979, timeType: "exact", category: "duty" },
      { id: 5, year: 980, timeType: "exact", category: "structure" },
    ], { range: [960, 980], binYears: 10 });
    assert.deepEqual(result.bins.map((bin) => [bin.start, bin.end, bin.total]), [[960, 970, 2], [970, 980, 2]]);
    assert.deepEqual(result.bins[0].counts, { name: 0, structure: 1, staff: 1, duty: 0 });
    assert.deepEqual(result.bins[1].counts, { name: 1, structure: 0, staff: 0, duty: 1 });
    assert.equal(result.exactCount, 4);
    assert.equal(result.uncertainCount, 0);
  });

  it("keeps uncertain records separate, never distributes a count across years", () => {
    const result = aggregateTimescapeEvents([
      { id: "bounded", year: 965, endYear: 968, timeType: "bounded", category: "structure" },
      { id: "range", year: 950, endYear: 970, timeType: "range", category: "staff" },
      { id: "unknown", year: null, timeType: "undated", category: "duty" },
      { id: "outside", year: 990, endYear: 995, timeType: "bounded", category: "name" },
      { id: "no-type", year: 966, category: "name" },
      { id: "inconsistent", year: 963, endYear: 967, timeType: "exact", category: "structure" },
    ], { range: [960, 980] });
    assert.equal(result.exactCount, 0);
    assert.equal(result.uncertainCount, 5);
    assert.ok(result.bins.every((bin) => bin.total === 0));
    assert.ok(result.uncertainEvents.some((event) => event.id === "unknown"));
  });

  it("uses the complete bounded interval even when year stores its upper anchor", () => {
    const event = {
      id: "reform-after", year: 1082, startYear: 1078, endYear: 1082,
      timeType: "bounded", category: "structure",
    };
    const result = aggregateTimescapeEvents([event], { range: [1078, 1080] });
    assert.equal(result.exactCount, 0);
    assert.equal(result.uncertainCount, 1);
    assert.deepEqual(result.uncertainEvents, [event]);
    assert.ok(result.bins.every((bin) => bin.total === 0));
    assert.equal(aggregateTimescapeEvents([event], { range: [1070, 1078] }).uncertainCount, 0);
  });

  it("uses fixed calendar bins for fractional zoom ranges without repeated year labels", () => {
    const events = [1000, 1001, 1002, 1003, 1004].map((year) => ({
      id: `year:${year}`, year, timeType: "exact", category: "structure",
    }));
    const result = aggregateTimescapeEvents(events, { range: [1000.5, 1003.5], binYears: 1 });
    assert.deepEqual(result.bins.map((bin) => [bin.start, bin.end]), [
      [1000.5, 1001], [1001, 1002], [1002, 1003], [1003, 1003.5],
    ]);
    assert.deepEqual(result.bins.map((bin) => [bin.labelStart, bin.labelEnd]), [
      [1000, 1000], [1001, 1001], [1002, 1002], [1003, 1003],
    ]);
    assert.deepEqual(result.bins.map((bin) => bin.total), [0, 1, 1, 1]);
    assert.equal(result.bins[0].clippedStart, true);
    assert.equal(result.bins.at(-1).clippedEnd, true);
    assert.equal(result.exactCount, 3);
    assert.equal(result.bins.reduce((sum, bin) => sum + bin.total, 0), 3);
    assert.deepEqual(result.bins.flatMap((bin) => bin.eventIds), ["year:1001", "year:1002", "year:1003"]);
  });

  it("keeps multi-year calendar boundaries stable while counting only the window intersection", () => {
    const events = Array.from({ length: 13 }, (_, index) => ({
      id: index, year: 999 + index, timeType: "exact", category: "staff",
    }));
    const fractional = aggregateTimescapeEvents(events, { range: [1000.5, 1010], binYears: 5 });
    assert.deepEqual(fractional.bins.map((bin) => [bin.labelStart, bin.labelEnd]), [[1000, 1004], [1005, 1009]]);
    assert.deepEqual(fractional.bins.map((bin) => [bin.start, bin.end, bin.total]), [[1000.5, 1005, 4], [1005, 1010, 5]]);
    assert.equal(fractional.exactCount, 9);
    assert.equal(fractional.bins.reduce((sum, bin) => sum + bin.total, 0), 9);
    const exact = aggregateTimescapeEvents(events, { range: [1000, 1010], binYears: 5 });
    assert.deepEqual(exact.bins.map((bin) => bin.total), [5, 5]);
    assert.ok(exact.bins.every((bin) => !bin.clippedStart && !bin.clippedEnd));
    assert.equal(exact.exactCount, 10);
    assert.ok(!exact.bins.flatMap((bin) => bin.eventIds).includes(11), "event exactly at the exclusive end must not be counted");
  });

  it("supports pre-Song exact years and category filtering without treating null as year zero", () => {
    const result = aggregateTimescapeEvents([
      { id: 1, year: 950, timeType: "pre_song", category: "structure" },
      { id: 2, year: 951, timeType: "exact", category: "staff" },
      { id: 3, year: null, timeType: "exact", category: "structure" },
    ], { range: [940, 960], category: "structure" });
    assert.equal(result.exactCount, 1);
    assert.equal(result.uncertainCount, 1);
    assert.equal(result.bins.reduce((sum, bin) => sum + bin.total, 0), 1);
  });

  it("rejects invalid ranges and fractional/zero bin sizes", () => {
    assert.throws(() => layoutTimescape([], { range: [1080, 1080] }), RangeError);
    assert.throws(() => aggregateTimescapeEvents([], { binYears: 0 }), RangeError);
    assert.throws(() => aggregateTimescapeEvents([], { binYears: 1.5 }), RangeError);
  });
});
