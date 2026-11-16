import assert from 'node:assert/strict';
import test from 'node:test';
import { layoutInlineComposition, INLINE_COMPOSITION } from '../../src/layout/inline_composition.js';
const staff = Array.from({ length: 8 }, (_, official) => ({ official }));
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} != ${b}`);
test('manual card width is capped and the last opened page stays inside its scroll window', () => {
  const result = layoutInlineComposition({ entityId: 1, staff, changedOfficials: new Set(),
    expandedDetailId: 1, inlineDetailOfficialId: 7, scrollOffset: 0 });
  assert.equal(result.selectedIndex, 7);
  assert.equal(result.panelWidth, 330);
  near(result.totalContentWidth, 463.68);
  near(result.scrollOffset, 121.68);
  const pageRight = result.barX(7) + INLINE_COMPOSITION.pageXOffset + INLINE_COMPOSITION.pageWidth;
  near(pageRight - result.scrollOffset, INLINE_COMPOSITION.panelX + result.panelWidth);
});
test('automatic reveal shows only changed officers and does not inherit another card selection', () => {
  const result = layoutInlineComposition({ entityId: 2,
    staff: [...staff, { official: 50, deferredYear: 1100 }, { official: 51, ghostRemoved: true }],
    changedOfficials: new Set([0, 50, 51]), expandedDetailId: 1, inlineDetailOfficialId: 0, scrollOffset: 99 });
  assert.deepEqual(result.staff.map(edge => edge.official), [0, 51]);
  assert.equal(result.selectedIndex, -1);
  assert.equal(result.scrollOffset, 0);
  assert.equal(result.panelWidth, result.totalContentWidth);
});
