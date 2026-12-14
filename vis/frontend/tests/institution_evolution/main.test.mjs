import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

// ── flip_animation ──
await (async () => {
  const source = fs.readFileSync(new URL('../../src/institution_evolution/main.js', import.meta.url), 'utf8');

  const flipSource = source.slice(source.indexOf('function flipFrom(prev) {'), source.indexOf('const FOCUS_ZOOM_MAX'));

  const drawSource = source.slice(source.indexOf('function draw(data) {'), source.indexOf('// 当前一屏缩放比例'));

  const matrix = { inverse() { return this; }, multiply() { return this; } };

  class Point {
    constructor(x, y) { this.x = x; this.y = y; }
    matrixTransform() { return this; }
  }

  function harness() {
    const log = [], changes = [], durations = [];
    let measurements = 0;
    const element = (owner, y = 10, classes = [], attrs = {}) => ({
      tagName: 'rect',
      classList: { contains: name => classes.includes(name) },
      getAttribute: key => key === 'data-entity-id' ? (owner == null ? null : String(owner)) : attrs[key] ?? null,
      hasAttribute: key => key === 'data-entity-id' && owner != null,
      getBBox() { measurements++; log.push('read'); return { x: 0, y, width: 4, height: 4 }; },
      getCTM() { log.push('read'); return matrix; },
      removeAttribute() {},
    });
    const layer = (children, type = '') => ({ children, classList: { contains: name => name === type } });
    const root = { children: [], getCTM() { log.push('read'); return matrix; } };
    const select = node => {
      const selection = {
        attr(key, value) { log.push('write'); changes.push({ node, key, value }); return this; },
        style() { log.push('write'); return this; },
        transition() { return this; }, duration(value) { durations.push(value); return this; },
        delay() { return this; }, ease() { return this; }, on() { return this; }, attrTween() { log.push('write'); return this; },
      };
      return selection;
    };
    const runtime = {
      renderInfo: { root, available: 100, plotLeft: 0, axisY: 100, rows: new Map([[1, { y: 20, y0: 0, y1: 40 }], [2, { y: 60, y0: 40, y1: 80 }]]) },
      lastModel: { orgById: new Map([[2, { id: 2 }]]) },
      directParentOf: org => org.id === 2 ? { id: 1 } : null,
      flipUntil: 0,
      hoverAnimTimer: 0,
      lastData: null,
      animateNext: false,
      zoom: { k: 1 },
    };
    const context = vm.createContext({
      runtime,
      currentScale: () => 1,
      DOMPoint: Point, performance: { now: () => 0 },
      clearTimeout() {},
      d3: { select, easeCubicInOut: () => {}, interpolateString: () => {} },
      svg: { node: () => ({ querySelector: () => null, classList: { remove() {} } }) },
    });
    vm.runInContext(flipSource, context);
    const prev = { scale: 1, available: 100, plotLeft: 0, axisY: 100, rows: new Map([[1, { y: 10 }]]), fans: new Map() };
    return { context, runtime, prev, log, changes, durations, root, element, layer, measurements: () => measurements };
  }

  test('FLIP measures all unowned geometry before applying any animation transform', () => {
    const h = harness();
    const tagged = Array.from({ length: 100 }, () => h.element(1));
    const child = h.element(2, 60);
    const unowned = [h.element(null), h.element(null, 60)];
    const grid = h.element(null);
    h.root.children = [h.layer([grid], 'grid-layer'), h.layer([...tagged, child, ...unowned])];
    h.context.flipFrom(h.prev);
    assert.equal(h.measurements(), 2, '100 tagged elements, new child and grid require no BBox lookup');
    const firstWrite = h.log.indexOf('write');
    assert.ok(firstWrite >= 0);
    assert.equal(h.log.slice(firstWrite).includes('read'), false, 'geometry must not be measured after animation writes');
    assert.equal(h.changes.find(change => change.node === tagged[0]).value, 'matrix(1,0,0,1,0,-10)');
    assert.equal(h.changes.find(change => change.node === child).value, 'matrix(1,0,0,1,0,-50)');
    assert.ok(h.durations.includes(420), 'existing animation duration is retained');
  });

  test('branch interpolation is deferred until unowned rows are measured', () => {
    const h = harness();
    const body = h.element(1, 10, ['parent-ribbon-body'], { y: '20', height: '40' });
    const fan = h.element(1, 10, ['hierarchy-join'], { d: 'M0,20L10,20Z' });
    fan.tagName = 'path';
    h.prev.rootBody = { y: 10, height: 30 };
    h.prev.fans.set(1, 'M0,10L10,10Z');
    h.root.children = [h.layer([body, fan], 'branch-layer'), h.layer([h.element(null)])];
    h.context.flipFrom(h.prev);
    const firstWrite = h.log.indexOf('write');
    assert.equal(h.log.slice(firstWrite).includes('read'), false);
    assert.ok(h.changes.some(change => change.node === body && change.key === 'height' && change.value === '40'));
    assert.ok(h.changes.some(change => change.node === fan && change.key === 'd' && change.value === 'M0,10L10,10Z'));
  });

  test('draw captures previous rows with one band query rather than one selector per row', () => {
    let queries = 0, snapshot;
    const bands = Array.from({ length: 100 }, (_, index) => ({
      getAttribute: () => String(index + 1), getCTM: () => matrix,
      classList: { contains: () => false },
    }));
    const context = vm.createContext({
      runtime: {
        lastData: null, hoverAnimTimer: 0, animateNext: true, zoom: { k: 1 },
        renderInfo: { rows: new Map(bands.map((_, index) => [index + 1, { y: index * 20 }])), root: {
          getCTM: () => matrix, querySelectorAll() { queries++; return bands; },
          querySelector(selector) { assert.equal(selector, '.parent-ribbon-body'); return null; },
        } },
      },
      clearTimeout() {},
      svg: { node: () => ({ classList: { remove() {} } }) },
      window: { matchMedia: () => ({ matches: false }) }, currentScale: () => 1,
      DOMPoint: Point, drawNow() {}, flipFrom: prev => { snapshot = prev; },
    });
    vm.runInContext(drawSource, context);
    context.draw({ orgs: [] });
    assert.equal(queries, 1);
    assert.equal(snapshot.rows.size, 100);
    assert.equal(snapshot.rows.get(100).y, 1980);
  });

  test('FLIP preserves screen Y when a cropped SVG changes scale or viewBox origin', () => {
    for (const [oldScale, newScale, oldOrigin, newOrigin] of [[1, .5, 18, 18], [.5, 1, 18, 18], [1, .75, 30, 12], [1, .5, 0, 0]]) {
      const h = harness();
      const band = h.element(1);
      h.root.children = [h.layer([band])];
      h.prev.scale = oldScale; h.prev.viewBoxY = oldOrigin;
      h.prev.rows = new Map([[1, { y: 200 }]]);
      h.runtime.renderInfo.rows = new Map([[1, { y: 360, y0: 350, y1: 400 }]]);
      h.context.currentScale = () => newScale;
      h.context.svg = { node: () => ({ getAttribute: () => `0 ${newOrigin} 100 500`, querySelector: () => null, classList: { remove() {} } }) };
      h.context.flipFrom(h.prev);
      const initial = h.changes.find(change => change.node === band && change.key === 'transform').value;
      const values = initial.match(/matrix\(([^)]+)\)/)[1].split(',').map(Number);
      const actualScreenY = newScale * (values[3] * 360 + values[5] - newOrigin);
      assert.ok(Math.abs(actualScreenY - oldScale * (200 - oldOrigin)) < 1e-9, `screen position must not jump: ${initial}`);
    }
  });

  test('root branch geometry receives the same cropped-origin correction', () => {
    const h = harness();
    const body = h.element(1, 10, ['parent-ribbon-body'], { y: '20', height: '40' });
    const fan = h.element(1, 10, ['hierarchy-join'], { d: 'M0,20L10,20Z' });
    fan.tagName = 'path';
    h.prev.rootBody = { y: 10, height: 30 }; h.prev.viewBoxY = 18;
    h.prev.fans.set(1, 'M0,10L10,10Z');
    h.context.currentScale = () => .5;
    h.context.svg = { node: () => ({ getAttribute: () => '0 18 100 500', querySelector: () => null, classList: { remove() {} } }) };
    h.root.children = [h.layer([body, fan], 'branch-layer')];
    h.context.flipFrom(h.prev);
    for (const node of [body, fan]) assert.equal(h.changes.find(change => change.node === node && change.key === 'transform').value, 'matrix(2,0,0,2,0,-18)');
  });

  test('draw captures in-flight hover position before removing its CSS transition class', () => {
    let hovering = true, snapshot;
    const reads = [];
    const node = {
      classList: { contains: () => false }, getAttribute: () => '1',
      getCTM() { reads.push('capture'); return { offset: hovering ? 7 : 30 }; },
    };
    class ScreenPoint {
      constructor(x, y) { this.x = x; this.y = y; }
      matrixTransform(transform) { return { x: this.x, y: this.y + transform.offset }; }
    }
    const context = vm.createContext({
      runtime: {
        lastData: null, hoverAnimTimer: 0, animateNext: true, zoom: { k: 1 },
        renderInfo: { rows: new Map([[1, { y: 100 }]]), root: {
          getCTM: () => ({ inverse: () => ({ multiply: other => other }) }),
          querySelectorAll: () => [node], querySelector: () => null,
        } },
      },
      clearTimeout() {},
      svg: { node: () => ({ getAttribute: () => '0 18 100 500', classList: { remove() { reads.push('remove'); hovering = false; } } }) },
      window: { matchMedia: () => ({ matches: false }) }, currentScale: () => 1,
      DOMPoint: ScreenPoint, drawNow() {}, flipFrom: prev => { snapshot = prev; },
    });
    vm.runInContext(drawSource, context); context.draw({ orgs: [] });
    assert.deepEqual(reads, ['capture', 'remove']);
    assert.equal(snapshot.rows.get(1).y, 107, 'capture current interpolated position, not final hover target at 130');
    assert.equal(snapshot.viewBoxY, 18);
  });

  test('draw and FLIP disable CSS hover transforms reopened by selection rendering', () => {
    const h = harness();
    const band = h.element(1);
    h.root.children = [h.layer([band])];
    h.root.querySelectorAll = () => [band];
    h.root.querySelector = () => null;
    let cssTransition = true;
    const events = [];
    h.context.svg = { node: () => ({
      getAttribute: () => '0 18 100 500', querySelector: () => null,
      classList: { remove() { cssTransition = false; events.push('disable CSS'); } },
    }) };
    const originalSelect = h.context.d3.select;
    h.context.d3.select = node => {
      const selection = originalSelect(node);
      const attr = selection.attr;
      selection.attr = (key, value) => {
        assert.equal(cssTransition, false, 'D3 FLIP attributes must never run under a CSS transform transition');
        events.push('D3 write'); return attr.call(selection, key, value);
      };
      return selection;
    };
    h.runtime.animateNext = true;
    Object.assign(h.context, {
      window: { matchMedia: () => ({ matches: false }) },
      drawNow() { cssTransition = true; events.push('selection reopens CSS'); },
    });
    vm.runInContext(drawSource, h.context);
    h.context.draw({ orgs: [] });
    const reopen = events.indexOf('selection reopens CSS');
    const write = events.indexOf('D3 write');
    assert.ok(reopen >= 0 && write > reopen);
    assert.equal(events[reopen + 1], 'disable CSS');
    assert.equal(h.runtime.flipUntil, 460, 'later hover calls wait for FLIP to finish');
  });
})();

// ── focus_measurement ──
await (async () => {
  const source = [fs.readFileSync(new URL('../../src/institution_evolution/time_warp.js', import.meta.url), 'utf8'), fs.readFileSync(new URL('../../src/institution_evolution/main.js', import.meta.url), 'utf8')].join('\n');

  const drawSource = source.slice(source.indexOf('function drawNow(data) {'), source.indexOf('let standaloneChangeRecords;'));

  function harness({ focused = true, embedded = true, height = () => 400, availHeight = 600, width = 1000, natural = 100, contextRows = [18, 18] } = {}) {
    const calls = [], posted = [], prepared = [];
    let builds = 0, parents = 0;
    const attrs = {};
    const node = { style: {}, getAttribute: name => attrs[name], classList: { contains: () => { throw new Error('sizing must not read painted selection'); } } };
    const scroll = { clientWidth: width, getBoundingClientRect: () => ({ top: 0 }) };
    const runtime = {
      FIT_SCREEN: true, EMBED: embedded, EMBED_AXIS: embedded ? { left: 0, right: width } : null,
      EMBED_SCALE: 1, FOCUS_ZOOM: 1, ALL_ROW_EXTRA: 0, CTX_ROW: 4,
      FOCUS_ROW_COUNT: 0, FOCUS_NAT: 0, CTX_ROWS: [], CTX_LANE_COUNT: 0, CTX_SUMMARY_LANE: 6,
      sideState: { selected: focused ? 1 : null }, CURRENT_WARP: null, lastWarpKey: '',
      SHOWN_START: null, lastCaseMessage: null, lastSentStart: null,
      config: { root: ['三司'] }, lastModel: { orgByTitle: new Map([['三司', { id: 406 }]]) },
      directState: { undatedHidden: [], undatedShown: false },
    };
    const context = vm.createContext({
      runtime,
      svg: { node: () => node }, document: { getElementById: () => scroll },
      window: { location: { origin: 'http://localhost' }, innerHeight: availHeight + 4, parent: { postMessage: message => posted.push(message) } },
      FOCUS_ZOOM_MAX: 2.5, CTX_MAX: 12, ROW2: 18,
      d3: { sum: (values, fn) => values.reduce((sum, value) => sum + fn(value), 0) },
      prepareBase: data => { builds++; const model = { ...data, orgs: [] }; prepared.push(model); return model; },
      createDisplayParentResolver: () => { parents++; return () => null; },
    });
    context.render = (data, renderWidth, options = {}) => {
      runtime.FOCUS_ROW_COUNT = focused ? 1 : 0;
      runtime.FOCUS_NAT = focused ? natural : 0;
      runtime.CTX_ROWS = focused ? contextRows : [];
      const metrics = { width: renderWidth ?? width, height: height(renderWidth ?? width, runtime), selected: focused };
      calls.push({ width: renderWidth, measureOnly: !!options.measureOnly, preparedContext: options.preparedContext,
        scale: runtime.EMBED_SCALE, focus: runtime.FOCUS_ZOOM, ctx: runtime.CTX_ROW, extra: runtime.ALL_ROW_EXTRA, ...metrics });
      if (!options.measureOnly) { attrs.width = metrics.width; attrs.height = metrics.height; }
      return options.measureOnly ? metrics : undefined;
    };
    vm.runInContext(drawSource, context);
    return { context, runtime, calls, node, builds: () => builds, parents: () => parents, posted };
  }

  test('focus sizing paints once after fitting, and builds indexes only once per draw', () => {
    const h = harness({ height: (_width, state) => 400 + 100 * (state.FOCUS_ZOOM - 1) + 2 * (state.CTX_ROW - 4) + 3 * state.ALL_ROW_EXTRA });
    h.context.drawNow({});
    assert.equal(h.calls.filter(call => !call.measureOnly).length, 1);
    assert.equal(h.calls.filter(call => call.measureOnly).length, 2);
    assert.equal(h.calls.at(-1).focus, 2.5);
    assert.equal(h.calls.at(-1).ctx, 18);
    assert.equal(h.calls.at(-1).extra, 7);
    assert.equal(h.calls.at(-1).height, 599);
    assert.equal(h.node.style.height, '599px');
    assert.equal(h.builds(), 1); assert.equal(h.parents(), 1);
    assert.ok(h.calls.every(call => call.preparedContext === h.calls[0].preparedContext));
    h.context.drawNow({});
    assert.equal(h.builds(), 2, 'a new draw rebuilds indexes to observe data corrections');
  });

  test('embedded convergence preserves the stable fit but paints only final width', () => {
    const h = harness({ focused: false, height: () => 1200 });
    h.context.drawNow({});
    assert.deepEqual(h.calls.map(call => [call.width, call.measureOnly]), [[1000, true], [2000, true], [2000, false]]);
    assert.equal(h.runtime.EMBED_SCALE, 0.5);
    assert.equal(h.node.style.width, '1000px');
    assert.equal(h.node.style.height, '600px');
  });

  test('standalone overflow uses the original aspect-fit width without painting a discarded tree', () => {
    const h = harness({ focused: false, embedded: false, height: () => 1200 });
    h.context.drawNow({});
    assert.deepEqual(h.calls.map(call => [call.width, call.measureOnly]), [[1100, true], [2000, true], [2000, false]]);
    assert.equal(h.node.style.width, '1000px');
    assert.equal(h.node.style.height, '600px');
  });

  test('hidden containers retain the single-render fallback', () => {
    const h = harness({ width: 20 });
    h.context.drawNow({});
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].measureOnly, false);
    assert.equal(h.builds(), 1);
  });

  test('measure-only render stops before tooltip, SVG writes or DOM measurements', () => {
    const begin = source.indexOf('function render(raw,');
    const end = source.indexOf('  const defs = svg.append', begin);
    const fn = source.slice(begin, end) + '}';
    const rootOrg = { id: 1, title: '根', intervals: [] };
    const model = { orgs: [], links: [], orgById: new Map(), orgByTitle: new Map([['根', rootOrg]]), rootHistoryIds: [] };
    const context = vm.createContext({
      runtime: {
        EMBED: false, EMBED_AXIS: null, EMBED_SCALE: 1, START: 960, END: 1083,
        config: { root: ['根'], hasConfiguredPhases: false }, PHASES: [],
        BANDS: [{ key: 'trunk', lanes: ['根'], items: [], trunk: true }], ORIGINAL_BANDS: null,
        TRUNK_TITLES: new Set(['根']), FOCUS_ZOOM: 1, ROOT_BAND_IDS: new Set(),
        SHOWN_START: 960, lastModel: null, directParentOf: null, CTX_COLLAPSED: null,
        sideState: { focusIds: new Set(), selected: null, staffOpen: false },
        directState: { expanded: new Set(), collapsed: new Set(), autoExpanded: new Set(), showUndated: false, hidden: new Map(), undatedHidden: [], undatedShown: false, urlExpandDone: true },
        FOCUS_IDS: null, FOCUS_ROW_COUNT: 0, FOCUS_NAT: 0, CTX_ROWS: [], CTX_LANE_COUNT: 0, CTX_SUMMARY_LANE: 6, CURRENT_WARP: null,
        viewRange: [960, 1083],
      },
      EPS: 1e-6, FONT: { level1: 20, level2: 14 }, ROOT_FRAME_PAD: 5,
      isDirectExpanded: () => false, isUndatedMember: () => false,
      buildDirectFocus: () => null, buildDirectGroups: () => [], songStartAttested: () => false,
      staffHeightOf: () => 0, textWidth: () => 10,
      buildTimeScale: (_model, width) => ({ width, x: year => year, invert: x => x }),
      labelConstraints: () => [], layout: () => ({ bands: [], itemByOrg: new Map(), laneBand: new Map(), bottom: 300 }),
      svg: new Proxy({}, { get: () => { throw new Error('measurement touched SVG'); } }),
      hideTooltip: () => { throw new Error('measurement touched tooltip'); },
      prepareBase: () => { throw new Error('prepared model was not reused'); },
    });
    vm.runInContext(fn, context);
    const metrics = context.render({ orgs: [] }, 1000, { measureOnly: true, preparedContext: { model, parentOf: () => null } });
    assert.deepEqual(JSON.parse(JSON.stringify(metrics)), { width: 1000, height: 505, selected: false });

    // 使用与页面相同的单体分支，确保没有为关闭的宏观视图预计算聚类。
    const r = context.runtime;
    r.layeredState = { activeLayer: 'detail' };
    r.lastModel = model;
    model.orgById.set(2, { id: 2, title: '子司' });
    Object.assign(r.sideState, { focusedSubEntityId: 2, focusedSubShowSubs: true, focusMode: 'drawer',
      expandedDrawerIds: [3], drawerSubSeedId: 4 });
    vm.runInContext('runtime.sideState.expandedDrawerIds = new Set(runtime.sideState.expandedDrawerIds)', context);
    let options;
    context.LAYERED_MACRO_ENABLED = false;
    context.buildLayeredClusters = () => { throw Error('legacy clusters computed'); };
    context.buildInCanvasFocusRaw = raw => ({ ...raw, meta: { case: { rootIds: [2] } } });
    context.prepareTrackView = (raw, opts) => {
      options = opts;
      return { tm: { staff: [], monthDetails: [] }, height: 333, range: [960, 1083] };
    };
    const track = context.render({ orgs: [] }, 1000, { measureOnly: true, preparedContext: { model, parentOf: () => null } });
    assert.equal(track.height, 333);
    assert.equal(options.focusMode, 'drawer');
    assert.equal(options.showSubordinates, true);
    assert.deepEqual([...options.expandedDrawerIds], [3]);
    assert.deepEqual([...options.drawerSubSeedIds], [4]);
  });

  test('oscillating fits keep the existing four-iteration cap with only one DOM commit', () => {
    const h = harness({ focused: false, height: width => width < 1500 ? 1200 : 400 });
    h.context.drawNow({});
    assert.deepEqual(h.calls.map(call => [call.width, call.measureOnly]), [[1000, true], [2000, true], [1000, true], [2000, true], [1000, true], [1000, false]]);
    assert.equal(h.runtime.EMBED_SCALE, 1);
    assert.equal(h.builds(), 1); assert.equal(h.parents(), 1);
  });

  test('embedded footer receives the current undated expansion state after each draw', () => {
    const h = harness();
    h.runtime.directState.undatedHidden = [{ id: 430 }];
    h.context.drawNow({});
    let state = h.posted.filter(message => message.type === 'evolution:undated-state').at(-1);
    assert.equal(state.rootId, 406);
    assert.equal(state.available, true);
    assert.equal(state.shown, false);
    h.runtime.directState.undatedHidden = [];
    h.runtime.directState.undatedShown = true;
    h.context.drawNow({});
    state = h.posted.filter(message => message.type === 'evolution:undated-state').at(-1);
    assert.equal(state.available, true);
    assert.equal(state.shown, true);
  });
})();

// ── phase_redraw ──
await (async () => {
  const source = fs.readFileSync(new URL('../../src/institution_evolution/main.js', import.meta.url), 'utf8');

  const start = source.indexOf('const readOrGeneratePhases = async');

  const fn = source.slice(start, source.indexOf('      runtime.retryPhaseSummary =', start));

  function harness(load) {
    let paints = 0;
    const runtime = { phaseSummaryState: { status: 'idle', error: '' } };
    const context = vm.createContext({
      runtime, requestSerial: 0,
      controller: new AbortController(), rootOrg: { id: 60 }, data: {},
      draw: () => paints++, loadPhaseSummary: load, phaseProgressLabel: () => '读取中',
    });
    context.applyResult = () => { runtime.phaseSummaryState = { status: 'ready', error: '' }; };
    vm.runInContext(fn + '; globalThis.run = readOrGeneratePhases;', context);
    return { context, runtime, paints: () => paints };
  }

  test('no cached phases: no extra chart redraws or model generation', async () => {
    const h = harness(async (_id, options) => { assert.equal(options.allowGeneration, false); return { status: 'missing' }; });
    await h.context.run();
    assert.equal(h.paints(), 0);
  });

  test('cached phases redraw once to apply geometry', async () => {
    const h = harness(async () => ({ status: 'ready' }));
    await h.context.run();
    assert.equal(h.paints(), 1);
  });

  test('manual generation preserves loading and completion paints', async () => {
    const h = harness(async (_id, options) => { assert.equal(options.allowGeneration, true); return { status: 'ready' }; });
    await h.context.run(true);
    assert.equal(h.paints(), 2);
  });

  test('failed read still paints error, stale response does not repaint', async () => {
    const h = harness(async () => { throw new Error('读取失败'); });
    await h.context.run(); assert.equal(h.paints(), 1); assert.equal(h.runtime.phaseSummaryState.status, 'error');
    let finish;
    const stale = harness(() => new Promise(resolve => { finish = resolve; }));
    const pending = stale.context.run(); stale.context.requestSerial++; finish({ status: 'ready' });
    await pending; assert.equal(stale.paints(), 0);
  });
})();
