import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  aggregateTimescapeEvents,
  layoutTimescape,
  timescapeFontSize,
  timescapeLabelObstacles,
  TIMESCAPE_GEOMETRY,
} from "./timescape_layout.js";
import { routeTimescapeRelation } from "./timescape_routes.js";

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
  const { labelPadding, linePadding, lifelinePadding } = TIMESCAPE_GEOMETRY;
  // Verify complete objects: every repeated identity, event and true period.
  const rects = layout.items.flatMap((item) => [
    ...item.intervals.map(interval => ({
      key: item.key,
      kind: "line",
      x1: interval.x1,
      x2: interval.x2,
      y1: item.y - lifelinePadding,
      y2: item.y + lifelinePadding,
    })),
    ...(item.showMarkers ? item.markerXs : []).map((x) => ({
      key: item.key,
      kind: "marker",
      x1: x - linePadding,
      x2: x + linePadding,
      y1: item.y - linePadding,
      y2: item.y + linePadding,
    })),
    ...item.labels.map(({box}) => ({
      key: item.key,
      kind: "label",
      x1: box.x1 - labelPadding,
      x2: box.x2 + labelPadding,
      y1: box.y1 - labelPadding,
      y2: box.y2 + labelPadding,
    })),
  ]);
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      const a = rects[i];
      const b = rects[j];
      // Nearby events on one object are clustered by the renderer. Its own
      // name must still avoid its event glyphs, unlike the old blanket skip.
      if (a.key === b.key && a.kind !== "label" && b.kind !== "label") continue;
      assert.ok(!(a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2), `overlap: ${a.key} / ${b.key}`);
    }
  }
  for (const item of layout.items) {
    assert.ok(item.labels.every(label => label.box.y1 >= 0));
    assert.ok(item.labels.every(label => label.box.y2 < item.y), "the object's own text must remain above its lifespan");
    assert.ok(item.y + linePadding <= layout.contentHeight);
    assert.ok(item.labelX >= 0);
    assert.ok(item.labelX + item.labelWidth <= layout.contentWidth);
    for (const label of item.labels) {
      assert.ok(label.x >= 0 && label.box.x2 <= layout.contentWidth);
      assert.equal(label.box.x1, label.x);
      assert.equal(label.y, item.labelY);
    }
    assert.equal(item.labelX, item.labels[0].x);
    assert.equal(item.labelBox, item.labels[0].box);
    assert.ok(item.intervals.every(interval => Number.isInteger(interval.labelIndex) && item.labels[interval.labelIndex]));
  }
}

function assertBoundedFill(strict, filled) {
  const filledByKey = new Map(filled.items.map(item => [item.key, item]));
  for (const original of strict.items) {
    assert.deepEqual(filledByKey.get(original.key), original, "strictly accepted objects and pins must remain exactly unchanged");
  }
  assert.equal(filled.contentHeight, strict.contentHeight, "gap filling must not grow the canvas");
  assert.equal(filled.contentWidth, strict.contentWidth);
  assert.equal(filled.timeWidth, strict.timeWidth);
  assert.equal(filled.totalCandidates, strict.totalCandidates);
  for (const item of filled.items) {
    const original = strict.positionsByKey.get(item.key);
    const originalRects = timescapeLabelObstacles(original);
    const objectHeight = Math.max(...originalRects.map(rect => rect.y2)) - Math.min(...originalRects.map(rect => rect.y1));
    const offset = item.verticalOffset;
    assert.ok(Math.abs(offset) <= objectHeight + 1e-8);
    assert.equal(item.referenceY, original.y);
    assert.equal(item.y, original.y + offset);
    assert.equal(item.labelY, original.labelY + offset);
    assert.equal(item.row, original.row);
    assert.deepEqual(item.intervals, original.intervals);
    assert.deepEqual(item.markerXs, original.markerXs);
    assert.deepEqual(item.labelXs, original.labelXs);
    assert.equal(item.labelX, original.labelX);
    assert.equal(item.labels.length, original.labels.length);
    for (let i = 0; i < item.labels.length; i++) {
      assert.deepEqual(item.labels[i], {
        ...original.labels[i],
        y: original.labels[i].y + offset,
        box: { ...original.labels[i].box, y1: original.labels[i].box.y1 + offset, y2: original.labels[i].box.y2 + offset },
      }, "all period identities must move rigidly with their object");
    }
    assert.equal(filled.positionsByKey.get(item.key), item);
    assert.ok(timescapeLabelObstacles(item).every(rect => rect.y1 >= -1e-8 && rect.y2 <= filled.contentHeight + 1e-8));
  }
  assertClear(filled);
}

const denseObjects = () => Array.from({ length: 400 }, (_, index) => {
  const start = 960 + (index * 31) % 230;
  return object(`dense:${index}`, {
    priority: (400 - index) / 400,
    title: `测试机构${index}`,
    category: ["中央机构", "内廷机构", "州县机构", "未知"][index % 4],
    type: ["institution", "office", "clerk", "unknown"][index % 4],
    segments: [{ start, end: Math.min(1280, start + 20 + index % 70) }],
    markerYears: [start],
  });
});

describe("TimeScape interval layout", () => {
  it("maps priority monotonically to the reference's readable 12 to 25 px font range", () => {
    const sizes = [0, 0.1, 0.25, 0.5, 0.75, 1].map(priority => timescapeFontSize(priority, 0, 1));
    assert.equal(sizes[0], 12);
    assert.equal(sizes.at(-1), 25);
    assert.deepEqual(sizes, sizes.slice().sort((a, b) => a - b));
    assert.ok(sizes.every(size => size >= 12 && size <= 25));
    assert.equal(timescapeFontSize(-2, 0, 1), 12);
    assert.equal(timescapeFontSize(2, 0, 1), 25);
    const tied = timescapeFontSize(0.8, 0.8, 0.8);
    assert.ok(Number.isFinite(tied) && tied >= 12 && tied <= 25);
  });

  it("measures each name and affiliation with its actual font size before reserving its box", () => {
    const measured = [];
    const result = layoutTimescape([
      object("high", { title: "尚书省", priority: 1, contextTitle: "中央机构" }),
      object("low", { title: "小机构", priority: 0 }),
    ], {
      ...options,
      pinnedKeys: ["high", "low"],
      measureText: (text, candidate) => {
        measured.push({ text, fontSize: candidate.fontSize });
        return [...text].length * candidate.fontSize;
      },
    });
    assert.deepEqual(measured, [
      { text: "尚书省", fontSize: 25 },
      { text: "中央机构", fontSize: 11 },
      { text: "小机构", fontSize: 12 },
    ]);
    const high = result.items.find(item => item.key === "high");
    const low = result.items.find(item => item.key === "low");
    assert.equal(high.textWidth, 75);
    assert.equal(high.contextWidth, 44);
    assert.equal(high.labelWidth, 25 + 3 + 75 + 6 + 44);
    assert.equal(low.labelWidth, 12 + 3 + 36);
    assert.equal(high.labelBox.x2 - high.labelBox.x1, high.labelWidth);
    assert.ok(high.labelBox.y2 - high.labelBox.y1 > low.labelBox.y2 - low.labelBox.y1);
    assertClear(result);
  });

  it("keeps its own selected event circle clear of every font size and leaves relation endpoints routable", () => {
    const data = [0, 0.5, 1].map((priority, index) => object(`event:${index}`, {
      priority, markerYears: [1000], segments: [{ start: 1000, end: 1120 }],
    }));
    const result = layoutTimescape(data, { ...options, height: 54, pinnedKeys: data.map(item => item.key) });
    assert.equal(result.items.length, 3);
    assert.equal(Math.min(...result.items.map(item => item.fontSize)), 12);
    assert.equal(Math.max(...result.items.map(item => item.fontSize)), 25);
    const labelObstacles = result.items.map(item => ({
      x1: item.labelBox.x1 - 2, x2: item.labelBox.x2 + 2,
      y1: item.labelBox.y1 - 2, y2: item.labelBox.y2 + 2,
    }));
    for (const item of result.items) {
      assert.ok(item.labelBox.y2 + 3 < item.y - 7, "expanded text obstacle must stay above the selected circle");
      assert.ok(item.labelBox.y1 - TIMESCAPE_GEOMETRY.labelPadding >= 0, "large first-row names must not be clipped");
    }
    for (let index = 1; index < result.items.length; index++) {
      const previous = result.items[index - 1], next = result.items[index];
      const route = routeTimescapeRelation({
        source: { x: previous.markerXs[0], y: previous.y },
        target: { x: next.markerXs[0], y: next.y },
        obstacles: labelObstacles, width: result.contentWidth, height: result.contentHeight,
      });
      assert.ok(route, "the objects' own names must not reject a valid relation at their first event");
      assert.deepEqual(route.points[0], { x: previous.markerXs[0], y: previous.y });
      assert.deepEqual(route.points.at(-1), { x: next.markerXs[0], y: next.y });
    }
    assertClear(result);
  });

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

  it("labels every separated visible existence period without inventing continuity", () => {
    const result = layoutTimescape([object("restored", {
      title: "复设机构", segments: [{start:960,end:980},{start:1200,end:1280}],
    })], options);
    const [item] = result.items;
    assert.equal(item.labels.length, 2);
    assert.deepEqual(item.intervals.map(interval => interval.labelIndex), [0, 1]);
    assert.deepEqual(item.intervals.map(interval => [interval.x1, interval.x2]), [[0, 62.5], [750, 1000]]);
    assert.equal(item.labels[0].x, 2);
    assert.equal(item.labels[1].x, 752);
    assertClear(result);
  });

  it("lets nearby periods share one non-overlapping identity while preserving each real gap", () => {
    const result = layoutTimescape([object("nearby", {
      title: "短暂撤复机构", segments: [{start:960,end:961},{start:962,end:964},{start:1200,end:1280}],
    })], options);
    const [item] = result.items;
    assert.equal(item.labels.length, 2);
    assert.deepEqual(item.intervals.map(interval => interval.labelIndex), [0, 0, 1]);
    assert.equal(item.intervals.length, 3);
    assert.ok(item.intervals[0].x2 < item.intervals[1].x1);
    assertClear(result);
  });

  it("includes the later period's name in whole-object sampling, not only the first name", () => {
    const result = layoutTimescape([
      object("restored", { priority:1, segments:[{start:960,end:980},{start:1200,end:1280}] }),
      object("late", { priority:0, segments:[{start:1200,end:1280}] }),
    ], {...options,height:54});
    assert.equal(result.totalCandidates, 2);
    assert.deepEqual(keys(result), new Set(["restored"]));
    assert.equal(result.items[0].labels.length, 2);
    assertClear(result);
  });

  it("keeps every pinned restored object and all its distinct names and events clear", () => {
    const data = Array.from({length:16}, (_,index) => object(`restored:${index}`, {
      priority:index/16, title:`复设机构${index}`, contextTitle:"所属机构",
      segments:[{start:960,end:961},{start:962,end:980},{start:1200,end:1280}],
      markerYears:[960,962,1200],
    }));
    const result = layoutTimescape(data, {...options,height:54,pinnedKeys:data.map(item=>item.key)});
    assert.equal(result.items.length, data.length);
    assert.ok(result.items.every(item => item.labels.length === 2 && item.showMarkers));
    assert.ok(result.items.every(item => item.intervals.map(interval=>interval.labelIndex).join() === "0,0,1"));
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
    ], { ...options, fillGaps: false });
    // 全局对象只覆盖三年，在宽窗口内压缩后长标签仍参与采样，不能硬画重叠的第二条。
    assert.equal(longLabel.items.length, 1);
    assertClear(longLabel);
  });

  it("keeps all pinned event endpoints and grows vertically instead of hiding them", () => {
    const data = Array.from({ length: 90 }, (_, index) => object(`pin:${index}`, { priority: index / 90 }));
    const result = layoutTimescape(data, { ...options, height: 64, pinnedKeys: data.map((item) => item.key) });
    assert.equal(result.items.length, data.length);
    assert.equal(result.omittedCount, 0);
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
    const result = layoutTimescape(data, { ...options, height: 90, showMarkers: true });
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
    assert.equal(result.items[0].labels.length, 1);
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

  it("samples whole objects across the full period and adds readable objects with more space", () => {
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
      assert.equal(result.totalCandidates, data.length);
      assert.equal(result.items.length + result.omittedCount, data.length);
      assert.equal(result.positionsByKey.size, data.length, "unselected positions remain available to preserve a zoom anchor");
      assert.ok(result.items.every(item => result.positionsByKey.get(item.key) === item));
      assert.ok(result.items.length < data.length);
      assert.ok(common.pinnedKeys.every(key => keys(result).has(key)));
      for (const item of result.items) {
        assert.ok(item.title && item.intervals.length, "accepted objects retain both the name and true lifespan");
      }
    }
    assert.ok(zoomed.items.length > small.items.length);
    assert.equal(small.referenceRowCount, taller.referenceRowCount);
    assert.equal(small.referenceRowCount, zoomed.referenceRowCount);
    const smallByKey = new Map(small.items.map(item => [item.key, item]));
    for (const result of [taller, zoomed]) {
      for (const item of result.items) {
        const before = smallByKey.get(item.key);
        if (before) assert.equal(item.row, before.row);
      }
    }
    [small, taller, zoomed].forEach(assertClear);
    assert.deepEqual(layoutTimescape(data.slice().reverse(), common), layoutTimescape(data, common));
  });

  it("keeps reference rows and y positions stable when the time window narrows", () => {
    const data = Array.from({ length: 90 }, (_, index) => object(`stable:${index}`, {
      priority: 1 - index / 100,
      segments: [{ start: 960 + index * 2, end: 1100 + index * 2 }],
      markerYears: [970 + index, 1100 + index],
    }));
    const broad = layoutTimescape(data, { ...options, height: 1500, fillGaps: false });
    const narrow = layoutTimescape(data, { ...options, height: 1500, range: [1060, 1100], fillGaps: false });
    assert.equal(broad.referenceRowCount, narrow.referenceRowCount);
    const before = new Map(broad.items.map((item) => [item.key, item]));
    let checked = 0;
    for (const item of narrow.items) {
      if (!before.has(item.key)) continue;
      assert.equal(item.row, before.get(item.key).row);
      assert.equal(item.y, before.get(item.key).y);
      assert.equal(item.fontSize, before.get(item.key).fontSize);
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
    assert.equal(result.items[0].textWidth, 420);
    assert.ok(result.items[0].labelWidth > 420, "icon and its gap belong to the same object box");
    assert.ok(result.contentWidth >= result.items[0].labelWidth);
    assert.equal(result.timeWidth, 100);
    assert.equal(result.items[0].intervals[0].x2, 100);
    assertClear(result);
  });

  it("reserves only a thin stroke for long lifelines, not a label-height horizontal band", () => {
    const result = layoutTimescape([
      object("early", { title: "早期", priority: 1, segments: [{ start: 960, end: 1160 }] }),
      object("late", { title: "后期", priority: 0.5, segments: [{ start: 1120, end: 1280 }] }),
    ], { ...options, height: 60 });
    assert.equal(result.items.length, 2);
    const [a, b] = result.items;
    assert.ok(Math.abs(a.y - b.y) < TIMESCAPE_GEOMETRY.linePadding * 2);
    assert.ok(a.intervals[0].x1 < b.intervals[0].x2 && b.intervals[0].x1 < a.intervals[0].x2);
    assert.ok(result.items.every(item => timescapeLabelObstacles(item).length === 2), "one name plus one thin true period");
    for (const item of result.items) {
      const line = timescapeLabelObstacles(item)[0];
      assert.equal(line.y2-line.y1, 3);
    }
    assertClear(result);
  });

  it("rejects a complete object when its real line would cut through another accepted name", () => {
    const result = layoutTimescape([
      object("higher", { title: "先显示", priority: 1, segments: [{start:1120,end:1280}] }),
      object("lower", { title: "后来机构", priority: 0, segments: [{start:960,end:1280}] }),
    ], {...options,height:70,fillGaps:false});
    assert.equal(result.totalCandidates, 2);
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].key, "higher");
    assert.deepEqual(result.items[0].intervals.map(interval => [interval.start,interval.end]), [[1120,1280]]);
    assertClear(result);
  });

  it("considers early extinct and late established objects without choosing a current year", () => {
    const result = layoutTimescape([
      object("early", { segments: [{ start: 960, end: 980 }] }),
      object("late", { segments: [{ start: 1200, end: 1280 }] }),
      object("undated", { segments: [] }),
    ], options);
    assert.equal(result.totalCandidates, 2);
    assert.deepEqual(keys(result), new Set(["early", "late"]));
    assert.deepEqual(result.items.find(item => item.key === "early").intervals.map(s => [s.start, s.end]), [[960, 980]]);
    assert.deepEqual(result.items.find(item => item.key === "late").intervals.map(s => [s.start, s.end]), [[1200, 1280]]);
    assertClear(result);
  });

  it("fills free space after strict sampling without replacing or moving any accepted object or pin", () => {
    const data = denseObjects();
    const config = { ...options, height: 380, pinnedKeys: ["dense:20", "dense:82"], focusKey: "dense:115", relatedKeys: ["dense:118"] };
    const strict = layoutTimescape(data, { ...config, fillGaps: false });
    const filled = layoutTimescape(data, config);
    assert.ok(filled.items.length > strict.items.length, "bounded local shifts should recover additional complete objects");
    assert.deepEqual(filled, layoutTimescape(data, { ...config, fillGaps: true }), "gap filling must be enabled by default");
    assert.deepEqual(filled, layoutTimescape(data.slice().reverse(), config), "input iteration order must not alter priority or geometry");
    assertBoundedFill(strict, filled);
    const added = filled.items.filter(item => !keys(strict).has(item.key));
    assert.ok(added.every(item => item.verticalOffset !== 0 && !item.pinned));
    assert.ok(filled.items.filter(item => item.pinned).every(item => item.verticalOffset === 0));
  });

  it("moves every repeated name and visible event rigidly while using the nearest available gap", () => {
    const data = [
      object("high", { priority: 1, title: "完整高优先级名称", segments: [{ start: 960, end: 961 }, { start: 1200, end: 1201 }], markerYears: [960, 1200] }),
      object("low", { priority: 0, title: "后设", segments: [{ start: 962, end: 963 }, { start: 1202, end: 1203 }], markerYears: [962, 1202] }),
    ];
    const config = { ...options, showMarkers: true };
    const strict = layoutTimescape(data, { ...config, fillGaps: false });
    const filled = layoutTimescape(data, config);
    assert.equal(strict.items.length, 1);
    assert.equal(filled.items.length, 2);
    assertBoundedFill(strict, filled);
    const extra = filled.items.find(item => item.key === "low");
    const original = strict.positionsByKey.get("low");
    assert.equal(extra.labels.length, 2);
    assert.equal(extra.showMarkers, true);
    // Independently sample every closer tenth pixel to establish that the
    // boundary search did not choose a distant legal displacement arbitrarily.
    const blockers = strict.items.flatMap(timescapeLabelObstacles);
    const base = timescapeLabelObstacles(original);
    for (let distance = 0; distance < Math.abs(extra.verticalOffset) - 0.1; distance += 0.1) {
      for (const sign of [-1, 1]) {
        const moved = base.map(rect => ({ ...rect, y1: rect.y1 + sign * distance, y2: rect.y2 + sign * distance }));
        const inside = moved.every(rect => rect.y1 >= 0 && rect.y2 <= strict.contentHeight)
          && original.y + sign * distance + TIMESCAPE_GEOMETRY.bottom <= strict.contentHeight;
        const collides = moved.some(rect => blockers.some(other => rect.x1 < other.x2 && other.x1 < rect.x2 && rect.y1 < other.y2 && other.y1 < rect.y2));
        assert.ok(!inside || collides, "a closer legal vertical position was skipped");
      }
    }
  });

  it("keeps reference coordinates stable across windows and bounds added objects at every zoom", () => {
    const data = denseObjects();
    const configs = [
      { ...options, width: 620, height: 360 },
      { ...options, width: 1200, height: 1000, range: [1000, 1160] },
      { ...options, width: 620, height: 360, range: [1000, 1160], zoom: 2 },
    ];
    for (const config of configs) {
      const strict = layoutTimescape(data, { ...config, fillGaps: false });
      const filled = layoutTimescape(data, config);
      const fullWindow = layoutTimescape(data, { ...config, range: [960, 1280], fillGaps: false });
      assertBoundedFill(strict, filled);
      for (const item of filled.items) {
        const reference = fullWindow.positionsByKey.get(item.key);
        assert.equal(item.referenceY, reference.y);
        assert.equal(item.row, reference.row);
      }
    }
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
    assert.equal(result.omittedCount + result.items.length, 6000);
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

import { timescapeBlend, timescapeSingleRows, timescapeCombinedRows } from './timescape_layout.js';
const test = it;

test('TimeScape blend maps vertical zoom [1, Ky] onto [0, 1] through 1/ky', () => {
  assert.equal(timescapeBlend(1, 4), 0);
  assert.equal(timescapeBlend(4, 4), 1);
  assert.equal(timescapeBlend(8, 4), 1);
  assert.ok(Math.abs(timescapeBlend(2, 4) - (1 - 1 / 2) / (1 - 1 / 4)) < 1e-9);
  assert.equal(timescapeBlend(3, 1), 0);
});

test('single layout pulls related objects toward the focus without crossing sides or overlapping in a row', () => {
  const o = (key, row, start, end) => ({ key, referenceRow: row, intervals: [{ start, end }] });
  const objects = [o('a', 0, 960, 1000), o('b', 2, 960, 1000), o('f', 5, 1000, 1100), o('c', 9, 1000, 1050), o('d', 8, 1020, 1040), o('x', 4, 960, 1280)];
  const rows = timescapeSingleRows(objects, 'f', new Map([['a', 1], ['b', .5], ['c', .9], ['d', .2]]), 10);
  assert.equal(rows.get('a'), 4); // 上方最近一行
  assert.equal(rows.get('b'), 3); // 同在上方，下一行
  assert.equal(rows.get('c'), 6); // 原在下方，仍在下方
  assert.equal(rows.get('d'), 7); // 与 c 在 6 行重叠，顺延
  assert.ok(!rows.has('x'));     // 不相关对象不动
  assert.ok([...rows.values()].every((row) => row >= 0 && row < 10));
});

test('a related object never moves farther than its global row, and multi-selection blends by viewport proximity', () => {
  const o = (key, row) => ({ key, referenceRow: row, intervals: [{ start: 960, end: 1000 }] });
  const objects = [o('p', 4), o('f', 5), o('g', 0), o('q', 9)];
  // p 已紧邻 f，但同一时段 4 行没有被占，保持 4 行。
  assert.equal(timescapeSingleRows(objects, 'f', new Map([['p', 1]]), 10).get('p'), 4);
  const combined = timescapeCombinedRows(objects, [
    { key: 'f', relevance: new Map([['q', 1]]) },
    { key: 'g', relevance: new Map([['q', 1]]) },
  ], { rowCount: 10, centerRow: 5 });
  // 视口中心在 f 处：f 的单体布局（q→6 行）权重高于远处 g 的单体布局（q→1 行），合成结果更靠近 6。
  assert.ok(combined.get('q') > 3.5 && combined.get('q') < 6, String(combined.get('q')));
  const atG = timescapeCombinedRows(objects, [
    { key: 'f', relevance: new Map([['q', 1]]) },
    { key: 'g', relevance: new Map([['q', 1]]) },
  ], { rowCount: 10, centerRow: 0 });
  assert.ok(atG.get('q') < combined.get('q'));
});

test('selections keep the global layout stable and only move related objects as zoom grows', () => {
  const objects = Array.from({ length: 30 }, (_, i) => ({ key: `o${i}`, title: `对象${i}`, priority: 1 - i / 40, segments: [{ start: 960 + (i % 5) * 60, end: 1020 + (i % 5) * 60 }] }));
  const base = { range: [960, 1280], width: 900, height: 600, measureText: (t, o) => t.length * o.fontSize };
  const plain = layoutTimescape(objects, base);
  const selections = [{ key: 'o3', relevance: new Map([['o20', 1], ['o25', .6]]) }];
  const atOverview = layoutTimescape(objects, { ...base, pinnedKeys: ['o3'], relatedKeys: ['o20', 'o25'], selections, verticalZoom: 1 });
  const zoomed = layoutTimescape(objects, { ...base, height: 600 * 6, pinnedKeys: ['o3'], relatedKeys: ['o20', 'o25'], selections, verticalZoom: 6, fullBlendZoom: 4 });
  assert.equal(atOverview.blend, 0);
  assert.equal(zoomed.blend, 1);
  const rowOf = (layout, key) => layout.positionsByKey.get(key)?.row;
  // 全局行号与无选中时一致（心智地图不变）。
  for (const key of ['o3', 'o10', 'o20']) assert.equal(rowOf(atOverview, key), rowOf(plain, key));
  const focusY = zoomed.positionsByKey.get('o3').y;
  const relatedGap = Math.abs(zoomed.positionsByKey.get('o20').y - focusY);
  const plainZoomed = layoutTimescape(objects, { ...base, height: 600 * 6 });
  const plainGap = Math.abs(plainZoomed.positionsByKey.get('o20').y - plainZoomed.positionsByKey.get('o3').y);
  assert.ok(relatedGap < plainGap, `${relatedGap} < ${plainGap}`);
});
