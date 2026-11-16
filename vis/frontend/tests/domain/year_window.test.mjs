import test from "node:test";
import assert from "node:assert/strict";
import { yearExtent, zoomWindow, panWindow, isFullWindow, yearTicks, assignLanes } from "../../src/domain/year_window.js";

test("默认范围取数据首末年并留边，不拉到 1279", () => {
  const [lo, hi] = yearExtent([980, 1071, 1003]);
  assert.ok(lo < 980 && lo > 975);
  assert.ok(hi > 1072 && hi < 1077);
  assert.equal(yearExtent([]), null);
});

test("单年数据至少留 8 年跨度", () => {
  const [lo, hi] = yearExtent([1014]);
  assert.equal(hi - lo, 8);
  assert.ok(lo < 1014 && hi > 1015);
});

test("缩放以光标年份为锚，且不越出默认范围", () => {
  const extent = [1000, 1100];
  const zoomed = zoomWindow(extent, extent, 0.5, 1025);
  assert.deepEqual(zoomed, [1012.5, 1062.5]);
  assert.deepEqual(zoomWindow(zoomed, extent, 4, 1025), [1000, 1100]);
  assert.ok(isFullWindow(zoomWindow(zoomed, extent, 4, 1025), extent));
  const tiny = zoomWindow(extent, extent, 0.001, 1050);
  assert.equal(tiny[1] - tiny[0], 3);
});

test("平移夹在默认范围内", () => {
  const extent = [1000, 1100];
  assert.deepEqual(panWindow([1010, 1030], extent, -50), [1000, 1020]);
  assert.deepEqual(panWindow([1010, 1030], extent, 500), [1080, 1100]);
});

test("刻度不多于给定个数", () => {
  assert.deepEqual(yearTicks([976, 1076]), [1000, 1025, 1050, 1075]);
  assert.deepEqual(yearTicks([1010, 1022]), [1010, 1015, 1020]);
});

test("重叠任职分行，超出行数叠在末行", () => {
  const spans = [{ start: 1000, end: 1005 }, { start: 1003, end: 1004 }, { start: 1006, end: 1008 }, { start: 1001, end: 1002 }];
  assert.deepEqual(assignLanes(spans), [0, 1, 0, 2]);
  assert.deepEqual(assignLanes(spans, 2), [0, 1, 0, 1]);
});
