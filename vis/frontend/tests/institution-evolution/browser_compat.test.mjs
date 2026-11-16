import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyPossibleOutline } from '../../src/institution-evolution/visual_primitives.js';
import { separateDutyComposition } from '../../src/domain/dictionary_entry.js';
import { evolutionEventDetailPayload } from '../../src/domain/evolution_event_detail.js';

const frontendSrc = fileURLToPath(new URL('../../src', import.meta.url));
const repoRoot = path.resolve(frontendSrc, '../../..');

function collectJsFiles(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  return entries.flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return collectJsFiles(full);
    return /\.(m?js|vue)$/.test(entry.name) ? [full] : [];
  });
}

test('institution_evolution.css avoids WebKit fixed-background jank, local() font hijacking, and CSS path d transitions', () => {
  const css = fs.readFileSync(path.join(frontendSrc, 'institution-evolution/institution_evolution.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/\bfixed\b/.test(css.replace(/position:\s*fixed/g, '')), false, 'background-attachment: fixed must not be used');
  assert.equal(css.includes('local('), false, '@font-face must not hijack custom fonts with machine-dependent local()');
  assert.equal(/transition:[^;]*\bd\s+\d/.test(css), false, 'SVG path d must not rely on CSS property transitions');
  assert.equal(css.includes('font-synthesis: none;'), true, 'root must disable inconsistent browser faux-bold synthesis');
});

test('frontend sources avoid WebKit-incompatible regex lookbehind and SVG style.d writes', () => {
  for (const file of collectJsFiles(frontendSrc)) {
    const text = fs.readFileSync(file, 'utf8');
    const rel = path.relative(frontendSrc, file);
    assert.equal(/\(\?<[=!]/.test(text), false, `${rel} must not contain regex lookbehind (?<= or (?<!`);
    assert.equal(/\.style\.d\s*=/.test(text), false, `${rel} must write SVG d attribute instead of style.d`);
  }
});

test('applyPossibleOutline tolerates Firefox NS_ERROR_FAILURE on hidden SVG getBBox()', () => {
  const hiddenRect = {
    tagName: 'rect',
    getBBox() { throw new Error('NS_ERROR_FAILURE'); },
  };
  assert.doesNotThrow(() => {
    applyPossibleOutline(
      hiddenRect,
      [{ start: 960, end: 1000, state: 'possible' }],
      { start: 960, end: 1000 },
      year => year,
      { appendChild() { throw new Error('must skip hidden shape'); } },
      'hidden-test',
    );
  });
});

test('lookbehind-free text splitters preserve exact Chinese punctuation and heading boundaries', () => {
  const split = separateDutyComposition({
    duty: '掌天下财赋之账籍。编制：设判官一人，主簿二人。',
  });
  assert.equal(split.duty, '掌天下财赋之账籍。');
  assert.equal(split.composition, '设判官一人，主簿二人。');

  const splitNewline = separateDutyComposition({
    duty: '掌出纳。\n  编制 置监官二人。',
    composition: '原有吏三人。',
  });
  assert.equal(splitNewline.duty, '掌出纳。');
  assert.equal(splitNewline.composition, '原有吏三人。\n置监官二人。');

  const payload = evolutionEventDetailPayload({
    data: {
      timepoints: {
        10: [{ id: 1, raw_time: '北宋至道二年', event: '合置勾院', event_type: 'merge', lifecycle_effect: 'activate', quotation: '①太宗太平兴国五年置。②至道二年并三部勾院为一；寻复分。' }],
      },
      evidence: {},
    },
    focus: { entityId: 10, ids: [1] },
    selectedId: 10,
    entityMap: new Map([[10, { id: 10, title: '三司勾院' }]]),
  });
  const quoteSection = payload.sections.find(section => section.label === '原文：');
  assert.equal(quoteSection.value, '至道二年并三部勾院为一。');
});

test('backend http_server.py serves strict standard MIME types for ESM, WebAssembly, and fonts', () => {
  const py = fs.readFileSync(path.join(repoRoot, 'vis/backend/http_server.py'), 'utf8');
  for (const [ext, mime] of [
    ['.mjs', 'text/javascript; charset=utf-8'],
    ['.wasm', 'application/wasm'],
    ['.ttf', 'font/ttf'],
    ['.otf', 'font/otf'],
    ['.woff', 'font/woff'],
    ['.woff2', 'font/woff2'],
  ]) {
    assert.ok(py.includes(`"${ext}": "${mime}"`), `CONTENT_TYPES must map ${ext} -> ${mime}`);
  }
});
