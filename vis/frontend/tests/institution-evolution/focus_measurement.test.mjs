import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = [fs.readFileSync(new URL('../../src/institution-evolution/ribbon_warp.js', import.meta.url), 'utf8'), fs.readFileSync(new URL('../../src/institution-evolution/ribbon_bridge.js', import.meta.url), 'utf8')].join('\n');
const drawSource = source.slice(source.indexOf('function drawNow(data) {'), source.indexOf('renderLegend();\nloadTimelineBootstrap'));
function harness({ focused = true, embedded = true, height = () => 400, availHeight = 600, width = 1000, natural = 100, contextRows = [18, 18] } = {}) {
  const calls = [], posted = [], prepared = [];
  let builds = 0, parents = 0;
  const attrs = {};
  const node = { style: {}, getAttribute: name => attrs[name], classList: { contains: () => { throw new Error('sizing must not read painted selection'); } } };
  const scroll = { clientWidth: width, getBoundingClientRect: () => ({ top: 0 }) };
  const context = vm.createContext({
    svg: { node: () => node }, document: { getElementById: () => scroll },
    window: { location: { origin: 'http://localhost' }, innerHeight: availHeight + 4, parent: { postMessage: message => posted.push(message) } },
    FIT_SCREEN: true, EMBED: embedded, EMBED_AXIS: embedded ? { left: 0, right: width } : null,
    EMBED_SCALE: 1, FOCUS_ZOOM: 1, ALL_ROW_EXTRA: 0, CTX_ROW: 4,
    FOCUS_ROW_COUNT: 0, FOCUS_NAT: 0, CTX_ROWS: [], CTX_LANE_COUNT: 0, CTX_SUMMARY_LANE: 6, FOCUS_ZOOM_MAX: 2.5, CTX_MAX: 12, ROW2: 18,
    sideState: { selected: focused ? 1 : null }, CURRENT_WARP: null, lastWarpKey: '',
    SHOWN_START: null, lastCaseMessage: null, lastSentStart: null,
    CONFIG: { root: ['三司'] }, lastModel: { orgByTitle: new Map([['三司', { id: 406 }]]) },
    directState: { undatedHidden: [], undatedShown: false },
    d3: { sum: (values, fn) => values.reduce((sum, value) => sum + fn(value), 0) },
    prepareBase: data => { builds++; const model = { ...data, orgs: [] }; prepared.push(model); return model; },
    createDisplayParentResolver: () => { parents++; return () => null; },
  });
  context.render = (data, renderWidth, options = {}) => {
    context.FOCUS_ROW_COUNT = focused ? 1 : 0;
    context.FOCUS_NAT = focused ? natural : 0;
    context.CTX_ROWS = focused ? contextRows : [];
    const metrics = { width: renderWidth ?? width, height: height(renderWidth ?? width, context), selected: focused };
    calls.push({ width: renderWidth, measureOnly: !!options.measureOnly, preparedContext: options.preparedContext,
      scale: context.EMBED_SCALE, focus: context.FOCUS_ZOOM, ctx: context.CTX_ROW, extra: context.ALL_ROW_EXTRA, ...metrics });
    if (!options.measureOnly) { attrs.width = metrics.width; attrs.height = metrics.height; }
    return options.measureOnly ? metrics : undefined;
  };
  vm.runInContext(drawSource, context);
  return { context, calls, node, builds: () => builds, parents: () => parents, posted };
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
  assert.equal(h.context.EMBED_SCALE, 0.5);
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
    EMBED: false, EMBED_AXIS: null, START: 960, END: 1083, EPS: 1e-6,
    CONFIG: { root: ['根'], hasConfiguredPhases: false }, PHASES: [], FONT: { level1: 20, level2: 14 },
    BANDS: [{ key: 'trunk', lanes: ['根'], items: [], trunk: true }], ORIGINAL_BANDS: null,
    TRUNK_TITLES: new Set(['根']), ROOT_FRAME_PAD: 5, FOCUS_ZOOM: 1, ROOT_BAND_IDS: new Set(),
    SHOWN_START: 960, lastModel: null, directParentOf: null, CTX_COLLAPSED: null,
    sideState: { focusIds: new Set(), selected: null, staffOpen: false },
    directState: { expanded: new Set(), collapsed: new Set(), autoExpanded: new Set(), showUndated: false, hidden: new Map(), undatedHidden: [], undatedShown: false, urlExpandDone: true },
    FOCUS_IDS: null, FOCUS_ROW_COUNT: 0, FOCUS_NAT: 0, CTX_ROWS: [], CTX_LANE_COUNT: 0, CTX_SUMMARY_LANE: 6, CURRENT_WARP: null,
    viewRange: [960, 1083],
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
});

test('oscillating fits keep the existing four-iteration cap with only one DOM commit', () => {
  const h = harness({ focused: false, height: width => width < 1500 ? 1200 : 400 });
  h.context.drawNow({});
  assert.deepEqual(h.calls.map(call => [call.width, call.measureOnly]), [[1000, true], [2000, true], [1000, true], [2000, true], [1000, true], [1000, false]]);
  assert.equal(h.context.EMBED_SCALE, 1);
  assert.equal(h.builds(), 1); assert.equal(h.parents(), 1);
});

test('embedded footer receives the current undated expansion state after each draw', () => {
  const h = harness();
  h.context.directState.undatedHidden = [{ id: 430 }];
  h.context.drawNow({});
  let state = h.posted.filter(message => message.type === 'evolution:undated-state').at(-1);
  assert.equal(state.rootId, 406);
  assert.equal(state.available, true);
  assert.equal(state.shown, false);
  h.context.directState.undatedHidden = [];
  h.context.directState.undatedShown = true;
  h.context.drawNow({});
  state = h.posted.filter(message => message.type === 'evolution:undated-state').at(-1);
  assert.equal(state.available, true);
  assert.equal(state.shown, true);
});
