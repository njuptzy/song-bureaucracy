import test from "node:test";
import assert from "node:assert/strict";
import fs, { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyPossibleOutline, possibleOutlineRanges, cornerDashArray, contourEdgeLengths, rootNamePhases, rootEventMarkers } from "../../src/institution_evolution/renderer.js";
import { separateDutyComposition } from "../../src/domain/dictionary.js";
import { evolutionEventDetailPayload } from "../../src/domain/entity_detail.js";
import vm from "node:vm";

// ── browser_compat ──
await (async () => {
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
    const css = fs.readFileSync(path.join(frontendSrc, 'institution_evolution/institution_evolution.css'), 'utf8')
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
          10: [{ id: 1, raw_time: '北宋至道二年', event: '合置勾院', event_type: 'merge', lifecycle_effect: 'activate' }],
        },
        citations: {
          T1: [{ id: 1, quotation: '①太宗太平兴国五年置。②至道二年并三部勾院为一；寻复分。' }],
        },
        evidence: {},
      },
      focus: { entityId: 10, ids: [1] },
      selectedId: 10,
      entityMap: new Map([[10, { id: 10, title: '三司勾院' }]]),
    });
    const quoteSection = payload.sections.find(section => section.label === '原文：');
    assert.equal(quoteSection.value, '至道二年并三部勾院为一。');

    const isolated = evolutionEventDetailPayload({
      data: {
        timepoints: {
          174: [{ id: 4258, raw_time: '北宋康定元年十一月', event: '收回部分职事', event_type: 'duty_transfer', lifecycle_effect: 'preserve' }],
          2075: [{ id: 4310, raw_time: '北宋康定元年十一月十四日', event: '兼礼仪事', event_type: 'duty_transfer', lifecycle_effect: 'preserve' }],
        },
        timelineRelations: [
          { id: 3649, subject_id: 4258, object_id: 4310, relation_type: '编制隶属' },
        ],
        citations: { T4258: [{ id: 1, quotation: '康定元年十一月，太常寺从礼院收回部分职事。' }] },
        evidence: {},
      },
      focus: { entityId: 174, ids: [4258], relationIds: [] },
      selectedId: 174,
      entityMap: new Map([
        [174, { id: 174, title: '太常寺' }],
        [2075, { id: 2075, title: '判太常寺' }],
      ]),
    });
    assert.equal(isolated.sections.some(section => section.label === '牵涉关系：'), false);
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
})();

// ── hover_focus ──
await (async () => {
  const source = readFileSync(new URL('../../src/institution_evolution/renderer.js', import.meta.url), 'utf8');

  const start = source.indexOf('  const focusWithLinks =');

  const end = source.indexOf('\n  // 存在状态与层级图一致', start);

  function harness(selected = null, ids = []) {
    const calls = [];
    const layer = { remove() {}, selectAll() { return this; } };
    const sideState = { selected, focusIds: new Set(ids) };
    const context = vm.createContext({
      clearTimeout: id => calls.push(['cancel', id]), pendingReorder: true,
      runtime: { reorderTimer: 7, rowShift: () => 0, pauseHoverReorder: () => {}, restSelection: () => {} },
      externalLayer: layer, root: { select: () => layer }, clearHoverLinks() {},
      sideState,
      hovering: true, focusKeep: new Set(ids), farLinks: [],
      reorderRows: id => { calls.push(['reorder', id]); return true; },
      focusOrg: id => calls.push(['focus', id]),
      drawFocusMarks: id => calls.push(['marks', id]),
    });
    vm.runInContext(source.slice(start, end), context);
    return { context, calls, run: code => vm.runInContext(code, context) };
  }

  test('moving from an institution to staff cancels the previous delayed reorder and draws the current owner', () => {
    const h = harness();
    h.run('focusWithLinks(9, {reorder: false})');
    assert.deepEqual(h.calls, [['cancel', 7], ['focus', 9], ['marks', 9]]);
    assert.equal(h.context.pendingReorder, false);
  });

  test('temporary hover and restoration preserve multi-selection and its fixed layout', () => {
    const h = harness(2, [2, 4]);
    h.run('focusWithLinks(9); restSelection()');
    assert.deepEqual(h.calls.filter(call => call[0] === 'focus'), [['focus', 9], ['focus', 2]]);
    assert.equal(h.calls.some(call => call[0] === 'reorder'), false);
    assert.deepEqual([...h.context.sideState.focusIds], [2, 4]);
    assert.equal(h.context.hovering, false);
  });

  test('restore reads the current selection and cancels old queued work', () => {
    const h = harness(2, [2]);
    h.context.sideState.selected = 4;
    h.context.sideState.focusIds = new Set([4]);
    h.run('restSelection()');
    assert.deepEqual(h.calls, [['cancel', 7], ['reorder', 4], ['focus', 4]]);
  });
})();

// ── possible_outline ──
await (async () => {
  const box = { x: 0, y: 10, width: 107, height: 30 };

  const interval = { start: 960, end: 1060 };

  const x = year => year - 960;

  test('可能覆盖整段真实轮廓，包括时间终点之外的尖头及边线', () => {
    assert.deepEqual(possibleOutlineRanges([{ start: 960, end: 1060, state: 'possible' }], interval, box, x),
      { dashed: [[-2, 109]], solid: [] });
  });

  test('同一条带的确定与可能按时间分开，不新画竖向接缝', () => {
    const result = possibleOutlineRanges([
      { start: 960, end: 1000, state: 'certain' }, { start: 1000, end: 1060, state: 'possible' },
    ], interval, box, x);
    assert.deepEqual(result, { dashed: [[40, 109]], solid: [[-2, 40]] });
  });

  test('其他状态不改线型，多次复置各段独立裁剪', () => {
    const parts = [{ start: 960, end: 980, state: 'possible' }, { start: 980, end: 1000, state: 'possible' },
      { start: 1040, end: 1060, state: 'weak' }];
    assert.deepEqual(possibleOutlineRanges(parts, { start: 1040, end: 1060 }, { ...box, x: 80, width: 27 }, x).dashed, []);
  });

  class Node {
    constructor(tagName, attrs = {}) {
      this.tagName = tagName; this.attrs = { ...attrs }; this.children = []; this.styles = {};
      this.style = { setProperty: (k, v) => { this.styles[k] = v; } };
      this.ownerDocument = { createElementNS: (_, tag) => new Node(tag) };
    }
    getBBox() { return box; }
    getAttribute(k) { return this.attrs[k] ?? null; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    removeAttribute(k) { delete this.attrs[k]; }
    appendChild(n) { this.children.push(n); n.parentNode = this; }
    insertBefore(n, sibling) { const i = this.children.indexOf(sibling); this.children.splice(i < 0 ? this.children.length : i, 0, n); n.parentNode = this; }
    get nextSibling() { return this.parentNode?.children[this.parentNode.children.indexOf(this) + 1] ?? null; }
    cloneNode() { const n = new Node(this.tagName, this.attrs); Object.assign(n.styles, this.styles); return n; }
  }

  test('下级尖头路径按时段改成完整虚线，保留填色、嵌套遮罩与文字', () => {
    const group = new Node('g'), defs = new Node('defs');
    const path = new Node('path', { d: 'M0,10 H100 L107,25 L100,40 H0 Z', mask: 'url(#family-mask)', 'clip-path': 'url(#original)', class: 'band-shape' });
    path.__data__ = { id: 9 };
    group.appendChild(path); group.appendChild(new Node('text'));
    applyPossibleOutline(group, [{ start: 1000, end: 1060, state: 'possible' }], interval, x, defs, 'test');
    const paths = group.children.filter(n => n.tagName === 'path');
    assert.equal(paths.length, 2);
    assert.equal(group.children.filter(n => n.tagName === 'text').length, 1);
    assert.equal(paths[1].attrs.d, path.attrs.d);
    assert.equal(paths[1].attrs.mask, 'url(#family-mask)');
    assert.equal(paths[1].styles['stroke-dasharray'], cornerDashArray(contourEdgeLengths(path)));
    assert.equal(paths[1].styles['stroke-dashoffset'], '0');
    assert.equal(Number(paths[1].styles['fill-opacity']), 1, 'possible segment keeps solid fill (no opacity washout)');
    assert.ok(paths[1].attrs.class.includes('possible-outline'));
    assert.equal(path.styles['stroke-dasharray'], undefined);
    assert.equal(paths[1].__data__, path.__data__);
    assert.ok(defs.children.every(clip => clip.children.every(node => node.tagName === 'rect')),
      'clipPath must contain supported SVG geometry directly; a g makes mixed-state bands disappear');
    assert.deepEqual(defs.children.map(n => n.children[0].attrs['clip-path']), ['url(#original)', 'url(#original)']);
  });

  test('跨可能与确定的长色带：裁剪几何覆盖从左端到右端，后半段填色不丢失', () => {
    const group = new Node('g'), defs = new Node('defs');
    const rect = new Node('rect', { x: 0, y: 10, width: 107, height: 30, fill: '#918069' });
    group.appendChild(rect);
    applyPossibleOutline(group, [
      { start: 960, end: 997, state: 'possible' },
      { start: 997, end: 1060, state: 'certain' },
    ], interval, x, defs, 'long-band');
    assert.equal(group.children.length, 2);
    assert.ok(group.children.every(node => node.attrs.fill === '#918069'));
    const clips = defs.children.map(clip => {
      assert.equal(clip.attrs.clipPathUnits, 'userSpaceOnUse');
      assert.ok(clip.children.every(node => node.tagName === 'rect'));
      return clip.children.map(node => [Number(node.attrs.x), Number(node.attrs.x) + Number(node.attrs.width)]);
    });
    assert.deepEqual(clips, [[[37, 109]], [[-2, 37]]]);
    assert.equal(rect.styles['stroke-dasharray'], undefined);
  });

  test('整段可能直接修改原图形，不增加重叠填色或额外命中对象', () => {
    const frame = new Node('path'), defs = new Node('defs');
    applyPossibleOutline(frame, [{ start: 960, end: 1060, state: 'possible' }], interval, x, defs, 'frame');
    assert.equal(frame.styles['stroke-dasharray'], '4 3');
    assert.equal(Number(frame.styles['fill-opacity']), 1, 'possible keeps 100% solid fill with dashed contour');
    assert.equal(defs.children.length, 0);
  });

  test('推定、弱推定和确定均保留原来的实线，不套用可能状态的虚线', () => {
    for (const state of ['presumed', 'weak', 'certain']) {
      const frame = new Node('path'), defs = new Node('defs');
      applyPossibleOutline(frame, [{ start: 960, end: 1060, state }], interval, x, defs, 'frame');
      assert.equal(frame.styles['stroke-dasharray'], undefined, state);
      assert.equal(frame.styles['fill-opacity'], undefined, state);
      assert.equal(defs.children.length, 0, state);
    }
    assert.deepEqual(possibleOutlineRanges([
      { start: 960, end: 1000, state: 'possible' }, { start: 1000, end: 1060, state: 'presumed' },
    ], interval, box, x), { dashed: [[-2, 40]], solid: [[40, 109]] });
  });

  test('末盐案的可能与确定交替，只在可能阶段对完整轮廓使用虚线', () => {
    const parts = [
      { start: 960, end: 993.7884615384615, state: 'possible' },
      { start: 993.7884615384615, end: 994.9519230769231, state: 'certain' },
      { start: 994.9519230769231, end: 997, state: 'possible' },
      { start: 997, end: 1082, state: 'certain' },
    ];
    const { dashed, solid } = possibleOutlineRanges(parts, { start: 960, end: 1082 }, { ...box, width: 122 }, x);
    assert.deepEqual(dashed, [[-2, x(parts[0].end)], [x(parts[2].start), 37]]);
    assert.deepEqual(solid, [[x(parts[1].start), x(parts[1].end)], [37, 124]]);
  });

  function isPainted(runs, distance) {
    let cursor = 0;
    for (let i = 0; i < runs.length; i++) {
      if (distance < cursor + runs[i] - 1e-8) return i % 2 === 0;
      cursor += runs[i];
    }
    return true;
  }

  test('矩形、双尖头和凹口的每个转角两侧都有实线，周长和轮廓不变', () => {
    for (const shape of [
      new Node('rect', { width: 117.3, height: 31 }),
      new Node('path', { d: 'M0,0 H117.3 V0 L124.3,15 L117.3,30 L124.3,45 L117.3,60 H0 V60 L7,45 L0,30 L7,15 L0,0 Z' }),
    ]) {
      const lengths = contourEdgeLengths(shape);
      assert.ok(lengths.length >= 4);
      const runs = cornerDashArray(lengths).split(' ').map(Number);
      const perimeter = lengths.reduce((a, b) => a + b, 0);
      assert.ok(Math.abs(runs.reduce((a, b) => a + b, 0) - perimeter) < 1e-7);
      assert.ok(runs.some((length, i) => i % 2 === 1 && length === 3));
      let corner = 0;
      for (const length of lengths) {
        corner += length;
        for (const delta of [-0.5, 0.5]) assert.ok(isPainted(runs, (corner + delta + perimeter) % perimeter));
      }
    }
  });

  test('短边连续绘制，曲线轮廓保留原有虚线方式', () => {
    assert.equal(cornerDashArray([2, 3, 2, 3]), '10 0');
    assert.deepEqual(contourEdgeLengths(new Node('path', { d: 'M0,0 C0,10 20,10 20,0 Z' })), []);
  });
})();

// ── render_geometry_batch ──
await (async () => {
  const source = fs.readFileSync(new URL('../../src/institution_evolution/renderer.js', import.meta.url), 'utf8');

  test('missing labels measure all cells before writes and retain duplicate suppression and continuation rules', () => {
    const begin = source.indexOf('  {', source.indexOf('// 每一格都要有名字'));
    const end = source.indexOf('\n  tagByOrg', begin);
    const events = [], labels = [];
    const org = { id: 1, title: '机构甲' };
    const cells = [
      { x: 0, y: 0, width: 100, height: 20 },
      { x: 0, y: 0, width: 100, height: 20 },
      { x: 100, y: 0, width: 100, height: 20 },
      { x: 200, y: 0, width: 3, height: 20 },
    ];
    const group = { dataset: {}, querySelectorAll: () => cells.map((box, index) => ({ getBBox: () => { events.push(`read${index}`); return box; } })) };
    const continuation = { dataset: { continues: 'true' }, querySelectorAll: () => { throw Error('continuation must remain skipped'); } };
    const chain = { classed: () => chain, style: () => chain };
    vm.runInNewContext(source.slice(begin, end), {
      textLayer: { node: () => ({ querySelectorAll: () => [] }) },
      itemLayer: { node: () => ({ querySelectorAll: () => [group, continuation] }) },
      d3: { select: () => ({ datum: () => ({ org }) }) },
      itemByOrg: new Map([[1, { staffH: 0 }]]),
      fitItemLabel: () => ({ size: 12, lines: ['机构甲'] }),
      appendLabel: (_layer, args) => { events.push('write'); labels.push(args); return chain; },
      isFocusOrg: () => true, focusFont: () => 12, LEVEL_FONT_FAMILY: 'serif',
    });
    assert.deepEqual(events, ['read0', 'read1', 'read2', 'read3', 'write', 'write']);
    assert.deepEqual(labels.map(label => [label.x, label.cy]), [[2, 10], [102, 10]]);
  });

  test('row mover and family frame measurements finish before any class changes', () => {
    const begin = source.indexOf('  const movers = [];');
    const end = source.indexOf('  let shiftOfSlot = new Map();', begin);
    const events = [];
    const node = (id, height = 10) => ({
      getBBox: () => { events.push(`read:${id}`); return { y: 0, width: 20, height }; },
      classList: { contains: () => false, add: name => events.push(`write:${id}:${name}`) },
    });
    const a = node('a'), b = node('b'), frame = node('frame', 40);
    const context = vm.createContext({
      root: { node: () => ({ children: [{ matches: () => false, children: [a, b] }], querySelectorAll: () => [frame] }) },
      slotOf: () => 0, slotHeight: [20],
    });
    vm.runInContext(source.slice(begin, end), context);
    assert.deepEqual(events, ['read:a', 'read:b', 'read:frame', 'write:a:row-mover', 'write:b:row-mover']);
    assert.equal(vm.runInContext('movers.length', context), 2);
    assert.equal(vm.runInContext('fixedFamilySlots.has(0)', context), true);
  });
})();

// ── root_history_header ──
await (async () => {
  const renameA = 1112 + 9 / 13, renameB = 1120 + 11 / 13 + 9 / 416;

  function fixture(selected = 892) {
    return { meta: { case: { start: 960, end: 1121, rootIds: [selected], rootIdentityIds: [selected, 892, 893, 894] },
      scope: { rootIdentityEvidence: [{ source: 892, target: 893, moment: renameA }, { source: 893, target: 894, moment: renameB }] } },
    orgs: [{ id: 892, title: '都堂' }, { id: 893, title: '公相厅' }, { id: 894, title: '都厅' }] };
  }

  const notes = [
    { moment: renameA, text: '改名公相厅', event: { time: '政和二年九月', type: 'rename' } },
    { moment: renameA, text: '由都堂改名', event: { time: '政和二年九月', type: 'rename' } },
    { moment: renameB, text: '改名都厅', event: { time: '宣和二年十一月九日', type: 'rename' } },
  ];

  const markers = (phases, configured = false, entries = notes) => rootEventMarkers({ phases, notes: entries,
    configured, start: 960, end: 1121, endMoment: 1121, endText: '展示范围止' });

  test('都堂根名称依精确改名证据分段，日期与后继入口顺序无关', () => {
    const expected = [
      { from: 960, to: renameA, name: '都堂', sub: '名称沿革' },
      { from: renameA, to: renameB, name: '公相厅', sub: '名称沿革' },
      { from: renameB, to: 1121, name: '都厅', sub: '名称沿革' },
    ];
    for (const id of [892, 893, 894]) assert.deepEqual(rootNamePhases(fixture(id)), expected);
    const reversed = fixture(); reversed.meta.scope.rootIdentityEvidence.reverse();
    assert.deepEqual(rootNamePhases(reversed), expected);
  });

  test('不从普通演变、未定年或矛盾的改名顺序推断阶段', () => {
    const data = fixture(); delete data.meta.scope.rootIdentityEvidence;
    assert.deepEqual(rootNamePhases(data), []);
    data.meta.scope.rootIdentityEvidence = [{ source: 892, target: 893, moment: null }];
    assert.deepEqual(rootNamePhases(data), []);
    data.meta.scope.rootIdentityEvidence = [{ source: 892, target: 893, moment: 1100 }, { source: 892, target: 894, moment: 1110 }];
    assert.deepEqual(rootNamePhases(data), []);
  });

  test('显示范围从改名后开始时使用当时名称，并保留显式复名', () => {
    const data = fixture(); data.meta.case.start = 1115;
    assert.equal(rootNamePhases(data)[0].name, '公相厅');
    data.meta.case.end = 1130;
    data.meta.scope.rootIdentityEvidence.push({ source: 894, target: 892, moment: 1127 });
    assert.equal(rootNamePhases(data).at(-1).name, '都堂');
  });

  test('根事件在真实年月位置，不收进起点；同一时刻双端证据合用标记', () => {
    const result = markers(rootNamePhases(fixture()));
    assert.equal(result.length, 2);
    assert.ok(result.every(item => item.notes.length > 0));
    assert.equal(result.filter(item => item.moment === renameA).length, 1);
    assert.equal(result.find(item => item.moment === renameA).notes.length, 2);
    assert.equal(result.find(item => item.moment === renameB).notes[0].event.time, '宣和二年十一月九日');
  });

  test('模型更改阶段后，根事件仍保留自身日期，同年不同月不混成一次变化', () => {
    const extra = { moment: 1112 + 11 / 13, text: '又改置', event: { type: 'reorganize', time: '政和二年十一月' } };
    const result = markers([{ from: 960, to: 1100, name: '前期' }, { from: 1100, to: 1121, name: '后期' }], false, [...notes, extra]);
    assert.equal(result.some(item => item.moment === 1100), false);
    for (const moment of [renameA, renameB, extra.moment]) assert.ok(result.some(item => item.moment === moment && item.notes.length));
  });

  test('三司等人工配置保留原阶段标记与按期收纳证据的规则', () => {
    const result = markers([{ from: 960, to: 1121, name: '人工阶段' }], true);
    assert.equal(result.length, 2);
    assert.equal(result[0].moment, 960);
    assert.deepEqual(result[0].notes, notes);
    assert.equal(result[1].terminal, true);
  });

  test('通用配置名称分段不冒充人工配置，不阻断后续模型阶段请求', async () => {
    const oldFetch = globalThis.fetch, oldLocation = globalThis.location;
    globalThis.location = { search: '?entity=893' };
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: fixture(893), entries: {} }) });
    try {
      const { default: config } = await import('../../src/institution_evolution/config.js?root-name-header-fixture');
      assert.equal(config.hasConfiguredPhases, false);
      assert.equal(config.rootLabel, '公相厅');
      assert.deepEqual(config.phases.map(p => p.name), ['都堂', '公相厅', '都厅']);
    } finally {
      globalThis.fetch = oldFetch;
      if (oldLocation === undefined) delete globalThis.location; else globalThis.location = oldLocation;
    }
  });

  test('年初显示起点不与十一月设置并列为两个事件，显示截止也不画三角', () => {
    const moment = 992 + 11 / 13;
    const result = rootEventMarkers({phases: [{from:992,to:1080,name:'马军专勾司'}],
      notes:[{moment,text:'始置',event:{type:'establish'}}], start:992,end:1080,endMoment:1080,endText:'展示范围止',configured:false});
    assert.equal(result.length,1);
    assert.equal(result[0].moment,moment);
    assert.equal(result[0].text,'设置');
  });

  test('没有真实事件时不产生空三角', () => {
    assert.deepEqual(markers([{from:960,to:1121,name:'默认区段'}],false,[]),[]);
  });
})();

// ── staff_reveal ──
await (async () => {
  const source = readFileSync(new URL('../../src/institution_evolution/renderer.js', import.meta.url), 'utf8');

  const start = source.indexOf('          const label = g.append("text").attr("class", "staff-text")');

  const end = source.indexOf('\n          // 编制变化：', start);

  class Selection {
    children = []; attrs = {}; styles = {}; handlers = {};
    element = { getCTM: () => null };
    append(tag) { const child = new Selection(); child.tag = tag; this.children.push(child); return child; }
    attr(key, value) { this.attrs[key] = value; return this; }
    style(key, value) { this.styles[key] = value; return this; }
    text(value) { this.content = value; return this; }
    on(key, handler) { this.handlers[key] = handler; return this; }
    node() { return this.element; }
    remove() { this.removed = true; }
  }

  test('truncated staff text reveals full text in an undimmed overlay without scheduling layout', () => {
    const root = new Selection(), g = new Selection();
    const hoverDetails = new WeakMap();
    const calls = [];
    const context = { root, g, hoverDetails, name: '官员：勾当公事、主管文字', quota: '', text: '官员：勾当…',
      x0: 30, top: 30, width: 500, right: 10, plotLeft: 10, TOP_TRIM: 0,
      axisY: 200, STAFF_LINE: 14, org: { id: 123 },
      pauseHoverReorder: id => calls.push(['pause', id]), hideTooltip: () => {},
      textWidth: text => text.length * 11 };
    vm.runInNewContext(source.slice(start, end), context);
    const detail = hoverDetails.get(g.node());
    detail.enter();
    const reveal = root.children[0];
    assert.ok(reveal.attrs.class.split(' ').includes('overlay-layer'), 'full text and backing must bypass focus dimming');
    assert.equal(reveal.styles['pointer-events'], 'none', 'overlay cannot interrupt the row hover');
    assert.equal(reveal.children[1].children.map(t => t.content).join(''), context.name);
    assert.equal(g.children[0].styles.visibility, 'hidden');
    assert.deepEqual(calls, [['pause', 123]]);
    assert.equal(g.handlers['mouseleave.staff'], undefined, 'layout-generated leave cannot close the full text');
    detail.leave();
    assert.equal(reveal.removed, true);
    assert.equal(g.children[0].styles.visibility, null);
    assert.deepEqual(calls, [['pause', 123]], 'closing local text must not restore the global selection');
  });
})();
