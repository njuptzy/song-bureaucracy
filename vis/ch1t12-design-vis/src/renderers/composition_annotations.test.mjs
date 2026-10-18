import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { layoutComposition } from '../utils/composition_layout.js';

// Exercise the production geometry helpers without starting a browser.
const source = readFileSync(new URL('../components/DesignTemplateCanvas.vue', import.meta.url), 'utf8');
const begin = source.indexOf('function compositionTextRect(');
const end = source.indexOf('function stampCompositionItem(', begin);
const prepare = new Function(`${source.slice(begin, end)}; return prepareCompositionAnnotations;`)();
const node = (id, quota, children = []) => ({ id, title: `机构${id}`, staff: quota == null ? [] : [{ staff_quota: quota }], children });
const overlaps = (a, b) => a && b && a.width > 0 && b.width > 0 && a.height > 0 && b.height > 0
  && a.x < b.x + b.width - 1e-6 && b.x < a.x + a.width - 1e-6
  && a.y < b.y + b.height - 1e-6 && b.y < a.y + a.height - 1e-6;
const layoutFor = (sections) => layoutComposition({ focus: node(1), selfColumn: node(1), sections }, { layoutAlgorithm: 'squarify-sorted', maxWidth: 800, maxHeight: 500 });

test('all-unrecorded institutions remain inside the parent without covering its title', () => {
  const layout = layoutFor([node(2), node(3)]);
  prepare(layout);
  assert.equal(layout.markers.length, 2);
  assert.equal(overlaps(layout.markersViewport, layout.focusLabel.labelRect), false);
  assert.ok(layout.markersViewport.height > 20);
});

test('nested annotations avoid ancestor annotations without changing quota rectangles', () => {
  const layout = layoutFor([{ ...node(2), columns: [node(3, null, [node(4, 10), node(5)]), node(6, 20), node(7)] }, node(8)]);
  const before = JSON.stringify(layout.blocks.map(b => [b.rect, b.items.map(i => [i.rect, i.children?.map(c => c.rect)])]));
  prepare(layout);
  assert.equal(JSON.stringify(layout.blocks.map(b => [b.rect, b.items.map(i => [i.rect, i.children?.map(c => c.rect)])])), before);
  const inspect = (owner, ancestors) => {
    if (owner.markersViewport) {
      for (const ancestor of ancestors) assert.equal(overlaps(owner.markersViewport, ancestor), false);
      ancestors = [...ancestors, owner.markersViewport];
    }
    for (const child of owner.items || owner.children || []) inspect(child, ancestors);
  };
  for (const block of layout.blocks) inspect(block, [layout.markersViewport, layout.focusLabel.labelRect].filter(Boolean));
});
