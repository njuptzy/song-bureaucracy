import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderTimescapeGlyphs } from './timescape_glyphs.js';

const object = (overrides = {}) => ({
  key: 'i:1', title: '三司', accessibleTitle: '三司', labelX: 20, labelY: 45,
  fontSize: 25, iconSize: 25, textWidth: 50, labelWidth: 78,
  labelBox: { x1: 20, x2: 98, y1: 22.5, y2: 47.5 }, y: 50,
  intervals: [{ x1: 20, x2: 120 }], ...overrides,
});

test('Vite percent-encoded SVG icon URLs survive the image URL guard', () => {
  const href = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0L1 1"/></svg>')}`;
  const { labels } = renderTimescapeGlyphs([object()], { iconFor: () => href });
  assert.match(labels, /<image href="data:image\/svg\+xml,/);
  assert.ok(labels.includes(encodeURIComponent('<svg')));
  assert.ok(!renderTimescapeGlyphs([object()], { iconFor: () => 'data:text/html,<script>alert(1)</script>' }).labels.includes('<image'));
});

test('name and icon share the priority size and baseline with no label card', () => {
  const { lines, labels } = renderTimescapeGlyphs([object()], { iconFor: () => '/assets/institution.svg' });
  assert.match(labels, /x="20" y="22.5" width="25" height="25"/);
  assert.match(labels, /<text x="48" y="45" style="font-size:25px">三司<\/text>/);
  assert.ok(!labels.includes('<rect'));
  assert.match(lines, /d="M20,50H120"/);
  assert.ok(!lines.includes('<circle'));
  assert.ok(!lines.includes('tabindex'));
  assert.match(labels, /role="button" tabindex="0"/);
});

test('historical intervals stay continuous and only actual temporal gaps separate them', () => {
  const { lines } = renderTimescapeGlyphs([
    object({ intervals: [{ x1: 0, x2: 40 }, { x1: 70, x2: 100 }] }),
    object({ key: 'blocker', labelBox: { x1: 20, x2: 30, y1: 40, y2: 60 }, intervals: [] }),
  ]);
  assert.match(lines, /class="life" d="M0,50H40"/);
  assert.match(lines, /d="M70,50H100"/);
  assert.equal((lines.match(/class="life"/g) || []).length, 2);
  assert.equal((lines.match(/ov-lifespan/g) || []).length, 2);
  assert.ok(!lines.includes('M40,50H70'));
  assert.ok(!lines.includes('M0,50H100'));
});

test('uncertain endcaps change style without dropping any part of the historical interval', () => {
  const { lines } = renderTimescapeGlyphs([
    object({ intervals: [{ x1: 0, x2: 100, uncertainStart: true, uncertainEnd: true }] }),
    object({ key: 'blocker', labelBox: { x1: 4, x2: 6, y1: 40, y2: 60 }, intervals: [] }),
  ]);
  assert.match(lines, /class="life" d="M12,50H88"/);
  assert.match(lines, /class="life uncertain" d="M0,50H12"/);
  assert.match(lines, /class="life uncertain" d="M88,50H100"/);
  assert.equal((lines.match(/class="life(?: uncertain)?"/g) || []).length, 3);
  assert.equal((lines.match(/ov-lifespan/g) || []).length, 1);
  assert.match(lines, /class="ov-life-hit" d="M0,50H100"/);
  assert.match(lines, /stroke-dasharray:3 4/);
});

test('two separate periods have two complete labels and matching clickable line groups', () => {
  const { lines, labels } = renderTimescapeGlyphs([object({
    title: '判官', accessibleTitle: '三司 · 判官', contextTitle: '三司',
    labels: [{ x: 0, y: 45 }, { x: 200, y: 45 }],
    intervals: [{ x1: 0, x2: 80, labelIndex: 0 }, { x1: 200, x2: 300, labelIndex: 1 }],
  })], { iconFor: () => '/assets/functional.svg' });
  assert.equal((labels.match(/ov-name/g) || []).length, 2);
  assert.equal((labels.match(/<image/g) || []).length, 2);
  assert.equal((labels.match(/>判官<\/text>/g) || []).length, 2);
  assert.equal((labels.match(/>三司<\/text>/g) || []).length, 2);
  for (const index of [0, 1]) {
    assert.match(lines, new RegExp(`ov-lifespan" data-object="i:1" data-label-index="${index}"`));
    assert.match(labels, new RegExp(`ov-name" data-object="i:1" data-label-index="${index}" role="button" tabindex="0"`));
  }
  assert.match(labels, /<image[^>]+x="200"/);
  assert.match(lines, /class="life" d="M0,50H80"/);
  assert.match(lines, /class="life" d="M200,50H300"/);
});

test('nearby restored periods can share one label while preserving their true gap', () => {
  const { lines, labels } = renderTimescapeGlyphs([object({
    labels: [{ x: 0, y: 45 }],
    intervals: [{ x1: 0, x2: 40, labelIndex: 0 }, { x1: 45, x2: 100, labelIndex: 0 }],
  })]);
  assert.equal((labels.match(/ov-name/g) || []).length, 1);
  assert.equal((lines.match(/data-label-index="0"/g) || []).length, 2);
  assert.match(lines, /class="life" d="M0,50H40"/);
  assert.match(lines, /class="life" d="M45,50H100"/);
  assert.ok(!lines.includes('M0,50H100'));
});

test('legacy label fields and intervals without a label index use primary label zero', () => {
  const { lines, labels } = renderTimescapeGlyphs([object()]);
  assert.match(lines, /data-object="i:1" data-label-index="0"/);
  assert.match(labels, /data-object="i:1" data-label-index="0"/);
  assert.match(labels, /<text x="48" y="45"/);
});

test('selection raises line emphasis without adding ordinary endpoint dots', () => {
  const normal = renderTimescapeGlyphs([object()]);
  assert.match(normal.lines, /stroke-width:1.2;stroke-opacity:0.6/);
  const selected = renderTimescapeGlyphs([object()], { selectedKeys: new Set(['i:1']), hasSelection: true });
  assert.match(selected.lines, /is-selected/);
  assert.match(selected.lines, /stroke-width:2.1;stroke-opacity:0.9/);
  assert.equal((selected.lines.match(/<circle/g) || []).length, 2);
  const dimmed = renderTimescapeGlyphs([object()], { hasSelection: true });
  assert.match(dimmed.labels, /is-dimmed/);
});

test('complete name remains accessible and office context stays visually secondary', () => {
  const { labels } = renderTimescapeGlyphs([object({
    title: '判官', accessibleTitle: '三司 · 判官', contextTitle: '三司', contextFontSize: 11,
    fontSize: 18, iconSize: 18, textWidth: 36,
  })]);
  assert.match(labels, /aria-label="三司 · 判官"/);
  assert.match(labels, /<title>三司 · 判官<\/title>/);
  assert.match(labels, /font-size:18px">判官/);
  assert.match(labels, /class="ov-object-context" x="83" y="45" style="font-size:11px;opacity:.7">三司/);
});

test('only supplied glyphs are drawn and repeated labels do not duplicate event markers', () => {
  const calls = [];
  const { lines, labels } = renderTimescapeGlyphs([object(), object({
    key: 'i:2', showMarkers: true, labels: [{ x: 20, y: 45 }, { x: 200, y: 45 }],
  })], {
    markersFor: item => { calls.push(item.key); return '<g class="event-marker"/>'; },
  });
  assert.deepEqual(calls, ['i:2']);
  assert.equal((lines.match(/data-object=/g) || []).length, 2);
  assert.equal((labels.match(/ov-name/g) || []).length, 3);
  assert.equal((labels.match(/class="event-marker"/g) || []).length, 1);
  assert.match(labels, /class="ov-object ov-events" data-object="i:2"><g class="event-marker"/);
  assert.ok(!lines.includes('data-context-object'));
  assert.ok(!labels.includes('i:3'));
});

test('titles, object keys and asset URLs cannot inject SVG attributes or markup', () => {
  const { lines, labels } = renderTimescapeGlyphs([object({ key: '\" onclick=\"bad', title: '<script>', accessibleTitle: 'A&B', contextTitle: '<x>' })], {
    iconFor: () => '/asset.svg?x=" onclick="bad', colorFor: () => '" onload="bad',
  });
  assert.match(labels, /data-object="&quot; onclick=&quot;bad"/);
  assert.match(labels, /&lt;script&gt;/);
  assert.match(labels, /aria-label="A&amp;B"/);
  assert.match(labels, /href="\/asset.svg\?x=&quot; onclick=&quot;bad"/);
  assert.match(lines, /stroke="&quot; onload=&quot;bad"/);
  assert.ok(!labels.includes('<script>'));
  assert.ok(!renderTimescapeGlyphs([object()], { iconFor: () => 'javascript:alert(1)' }).labels.includes('<image'));
});

test('type badge draws a colored square with one escaped character instead of the image icon', () => {
  const { labels } = renderTimescapeGlyphs([object()], {
    iconFor: () => '/assets/institution.svg',
    badgeFor: () => ({ text: '机', fill: '#8b3a2e' }),
  });
  assert.ok(!labels.includes('<image'));
  assert.match(labels, /<rect x="20" y="22.5" width="25" height="25" rx="4" fill="#8b3a2e"\/>/);
  assert.match(labels, /<text x="32.5" y="35" text-anchor="middle" dominant-baseline="central" style="font-size:18.5px">机<\/text>/);
  assert.match(labels, /<text x="48" y="45" style="font-size:25px">三司<\/text>/);
  const hostile = renderTimescapeGlyphs([object()], { badgeFor: () => ({ text: '<b>', fill: '" onload="bad' }) }).labels;
  assert.ok(!hostile.includes('<b>') && !hostile.includes('" onload'));
});

test('relevance bars and opacity encode each selected object association', () => {
  const { labels, lines } = renderTimescapeGlyphs([object()], {
    barsFor: () => [{ color: '#a05343', value: 1 }, { color: '#3f5f7a', value: .5 }],
    opacityFor: () => .6,
  });
  assert.equal((labels.match(/class="ov-relevance-bar"/g) || []).length, 2);
  assert.match(labels, /fill="#a05343"/);
  assert.match(labels, /style="opacity:0\.600"/);
  assert.match(lines, /style="opacity:0\.600"/);
  assert.ok(!renderTimescapeGlyphs([object()]).labels.includes('ov-relevance-bar'));
  // 不设透明度（null）时不能被当成 0 而隐藏对象。
  assert.ok(!renderTimescapeGlyphs([object()], { opacityFor: () => null }).labels.includes('opacity:'));
});
