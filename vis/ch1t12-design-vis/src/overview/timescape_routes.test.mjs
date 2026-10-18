import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { routeTimescapeRelation } from "./timescape_routes.js";

function assertRoute(result, input) {
  assert.ok(result, "a route should exist");
  assert.deepEqual(result.points[0], input.source);
  assert.deepEqual(result.points.at(-1), input.target);
  for (const point of result.points) {
    assert.ok(point.x >= 0 && point.x <= input.width);
    assert.ok(point.y >= 0 && point.y <= input.height);
  }
  for (let i = 1; i < result.points.length; i += 1) {
    const a = result.points[i - 1];
    const b = result.points[i];
    assert.ok(a.x === b.x || a.y === b.y, "segments must be orthogonal");
    for (const original of input.obstacles || []) {
      const rect = { x1: original.x1 - 1, x2: original.x2 + 1, y1: original.y1 - 1, y2: original.y2 + 1 };
      const crosses = a.x === b.x
        ? a.x > rect.x1 && a.x < rect.x2 && Math.max(Math.min(a.y, b.y), rect.y1) < Math.min(Math.max(a.y, b.y), rect.y2)
        : a.y > rect.y1 && a.y < rect.y2 && Math.max(Math.min(a.x, b.x), rect.x1) < Math.min(Math.max(a.x, b.x), rect.x2);
      assert.equal(crosses, false, `path crosses obstacle ${JSON.stringify(original)}`);
    }
  }
  assert.ok(result.path.startsWith(`M${input.source.x},${input.source.y}`));
}

describe("TimeScape orthogonal relation routing", () => {
  it("keeps exact fractional year endpoints and uses a direct unobstructed route", () => {
    const input = { source: { x: 17.125, y: 40 }, target: { x: 153.75, y: 40 }, width: 200, height: 100 };
    const route = routeTimescapeRelation(input);
    assertRoute(route, input);
    assert.deepEqual(route.points, [input.source, input.target]);
    assert.equal(route.length, 136.625);
  });

  it("routes around a label without moving the source or target year", () => {
    const input = {
      source: { x: 30, y: 20 }, target: { x: 30, y: 140 }, width: 180, height: 160,
      obstacles: [{ x1: 10, x2: 90, y1: 60, y2: 90 }],
    };
    const route = routeTimescapeRelation(input);
    assertRoute(route, input);
    assert.ok(route.bends >= 2);
    assert.ok(route.points.some((point) => point.x < 10 || point.x > 90));
  });

  it("avoids multiple overlapping labels and non-endpoint markers", () => {
    const input = {
      source: { x: 40, y: 20 }, target: { x: 140, y: 180 }, width: 210, height: 200,
      obstacles: [
        { x1: 5, x2: 120, y1: 40, y2: 65 },
        { x1: 85, x2: 180, y1: 60, y2: 90 },
        { x1: 120, x2: 175, y1: 110, y2: 165 },
        { x1: 25, x2: 55, y1: 100, y2: 130 },
      ],
    };
    assertRoute(routeTimescapeRelation(input), input);
  });

  it("uses declared outer space without crossing a source or target label", () => {
    const input = {
      source: { x: 100, y: 30 }, target: { x: 100, y: 180 }, width: 240, height: 210,
      obstacles: [
        { x1: 95, x2: 190, y1: 5, y2: 18 },
        { x1: 0, x2: 200, y1: 60, y2: 90 },
        { x1: 95, x2: 190, y1: 150, y2: 168 },
      ],
    };
    const route = routeTimescapeRelation(input);
    assertRoute(route, input);
    assert.ok(route.points.some((point) => point.x >= 201));
  });

  it("returns null for a sealed corridor instead of crossing a label or leaving the canvas", () => {
    const input = {
      source: { x: 20, y: 20 }, target: { x: 20, y: 150 }, width: 200, height: 180,
      obstacles: [{ x1: -10, x2: 210, y1: 70, y2: 90 }],
    };
    assert.equal(routeTimescapeRelation(input), null);
  });

  it("returns a zero-length path for identical clear endpoints and rejects covered endpoints", () => {
    const input = { source: { x: 60, y: 60 }, target: { x: 60, y: 60 }, width: 100, height: 100 };
    const route = routeTimescapeRelation(input);
    assertRoute(route, input);
    assert.equal(route.path, "M60,60");
    assert.equal(route.length, 0);
    assert.equal(route.bends, 0);
    assert.equal(routeTimescapeRelation({ ...input, obstacles: [{ x1: 55, x2: 65, y1: 55, y2: 65 }] }), null);
  });

  it("rejects invalid/out-of-bounds endpoints instead of clamping their coordinates", () => {
    assert.equal(routeTimescapeRelation({ source: { x: -1, y: 5 }, target: { x: 50, y: 5 }, width: 100, height: 100 }), null);
    assert.equal(routeTimescapeRelation({ source: { x: 1, y: 5 }, target: { x: 50, y: 5 }, width: Infinity, height: 100 }), null);
  });

  it("finds a deterministic route through 50 alternating barriers in milliseconds", () => {
    const input = {
      source: { x: 5, y: 30 }, target: { x: 990, y: 30 }, width: 1000, height: 300,
      obstacles: Array.from({ length: 50 }, (_, index) => ({
        x1: 20 + index * 18,
        x2: 28 + index * 18,
        y1: index % 2 ? 50 + index / 10 : 0,
        y2: index % 2 ? 300 : 245 - index / 10,
      })),
    };
    const started = performance.now();
    const route = routeTimescapeRelation(input);
    const elapsed = performance.now() - started;
    assertRoute(route, input);
    assert.ok(route.bends >= 40);
    assert.ok(elapsed < 1000, `50-obstacle route took ${elapsed.toFixed(1)}ms`);
    assert.deepEqual(routeTimescapeRelation(input), route);
  });
});
