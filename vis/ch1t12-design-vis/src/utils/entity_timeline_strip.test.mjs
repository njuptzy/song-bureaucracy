import assert from 'node:assert/strict';
import { test } from 'node:test';
import { presenceSegments } from './entity_timeline_strip.js';

test('presence segments follow appear and disappear years', () => {
  const changes = [
    { year: 983, kinds: ['disappear'] },
    { year: 994, kinds: ['appear'] },
    { year: 1000, kinds: ['reparent'] },
    { year: 1082, kinds: ['disappear'] },
  ];
  assert.deepEqual(presenceSegments({ initiallyPresent: true, changes, yearMin: 960, yearMax: 1279 }),
    [{ start: 960, end: 983 }, { start: 994, end: 1082 }]);
  assert.deepEqual(presenceSegments({ initiallyPresent: false, changes: [{ year: 1005, kinds: ['appear'] }], yearMin: 960, yearMax: 1279 }),
    [{ start: 1005, end: 1280 }]);
  assert.deepEqual(presenceSegments({ initiallyPresent: false, changes: [], yearMin: 960, yearMax: 1279 }), []);
});
