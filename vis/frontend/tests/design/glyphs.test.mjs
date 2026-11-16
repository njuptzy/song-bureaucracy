import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createInstitutionGlyphs, createCategoryGlyph, INSTITUTION_GLYPH_BOUNDS } from '../../src/design/glyphs/institution.js';
const doc = { createElementNS(_ns, tag) { return { tag, attrs: {}, dataset: {}, children: [], setAttribute(k, v) { this.attrs[k] = v; }, appendChild(child) { this.children.push(child); } }; } };
test('institution glyphs are isolated instances with existing geometry', () => {
  const a = createInstitutionGlyphs(doc), b = createInstitutionGlyphs(doc);
  assert.notEqual(a.templateGroup, b.templateGroup);
  assert.deepEqual(a.templatePolygonBounds, INSTITUTION_GLYPH_BOUNDS);
  assert.equal(a.emperorRect.attrs.width, '60.84');
  assert.equal(a.templateGroup.children[0].attrs['font-size'], '17.14px');
  assert.equal(a.templateGroup.children[1].attrs['stroke-width'], '2px');
});
test('category identity is explicit rather than inferred from labels', () => {
  assert.equal(createCategoryGlyph('中央机构', doc).dataset.category, '中央机构');
  assert.throws(() => createCategoryGlyph('not-a-category', doc));
});
test('extracted artwork contains no example facts, full-page images or SVG vertical writing', () => {
  const raw = readFileSync(new URL('../../src/design/glyphs/artwork.json', import.meta.url), 'utf8');
  for (const forbidden of ['尚书省', '元丰', '皇帝', 'writing-mode', 'data:image', 'http://127.0.0.1']) assert.equal(raw.includes(forbidden), false, forbidden);
});
