import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createLeftPanelGeometry } from '../../src/panels/left_panel_geometry.js';
import { createLeftPanelController } from '../../src/panels/left_panel_controller.js';

const fixtures = JSON.parse(readFileSync(new URL('../../src/panels/fixtures/left-panel-baseline.json', import.meta.url), 'utf8'));
for (const fixture of fixtures.cases) {
  test(`sidebar geometry matches pre-refactor: ${fixture.name}`, () => {
    const geometry = createLeftPanelGeometry({ state: fixture.state, viewMode: { value: fixture.view },
      headerLayout: () => ({ compact: true, contentShift: -59, settingsY: 1 }), timelineAbsent: () => fixture.absent });
    const actual = Object.fromEntries(Object.keys(fixture.expected).map(key => [key,
      ['category', 'filter', 'detail'].includes(key) ? geometry.sectionOffset(key)
        : key === 'chars' ? geometry.detailCharsPerLine() : geometry[key]()]));
    assert.deepEqual(actual, fixture.expected);
  });
}

class Element {
  constructor(tag) { this.tagName = tag; this.children = []; this.attributes = {}; this.events = {}; this.style = {}; this.classList = { add() {} }; }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  getAttribute(key) { return this.attributes[key] ?? null; }
  appendChild(child) { this.children.push(child); child.parent = this; return child; }
  append(...children) { children.forEach(child => this.appendChild(child)); }
  get firstChild() { return this.children[0]; }
  addEventListener(name, callback) { this.events[name] = callback; }
  querySelector() { return null; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); }
}

test('folding and keyboard activation own only panel state; settings emissions are deduplicated', () => {
  const old = globalThis.document;
  globalThis.document = { createElementNS: (_, tag) => new Element(tag) };
  try {
    let renders = 0; const emissions = [];
    const panel = createLeftPanelController({ viewMode: { value: 'hierarchy' },
      headerLayout: () => ({ compact: true, contentShift: -59 }), timelineAbsent: () => false,
      designStageRef: { value: null }, searchBounds: { value: null },
      renderTemplate: () => renders++, onSettingsLayout: layout => emissions.push(layout),
      categoryHeading: () => ({}), position: () => ({ y: 98.41 }),
    });
    panel.emitSettingsLayout(); panel.emitSettingsLayout();
    assert.equal(emissions.length, 1);
    panel.state.entitySearchListOpen = true; panel.emitSettingsLayout();
    assert.equal(emissions.at(-1).visible, false);
    const svg = new Element('svg');
    panel.renderCategoryFoldToggle(svg);
    svg.children[0].events.keydown({ key: 'Enter', stopPropagation() {} });
    assert.equal(panel.state.categoryPanelCollapsed, true);
    assert.equal(renders, 1);
    panel.cancelResize(); // no listeners or mutable browser layout needed when idle
  } finally { globalThis.document = old; }
});

test('column drag converts through the stage once and cancels listeners without changing width', () => {
  const oldDocument = globalThis.document, oldWindow = globalThis.window;
  const listeners = new Map();
  globalThis.document = { createElementNS: (_, tag) => new Element(tag) };
  globalThis.window = { addEventListener: (name, callback) => listeners.set(name, callback),
    removeEventListener: (name, callback) => { if (listeners.get(name) === callback) listeners.delete(name); } };
  try {
    let renders = 0;
    const panel = createLeftPanelController({ viewMode: { value: 'hierarchy' },
      headerLayout: () => ({ compact: true, contentShift: -59 }), timelineAbsent: () => false,
      designStageRef: { value: { clientToDesign: point => ({ x: point.x / 2, y: point.y / 2 }) } },
      searchBounds: { value: null }, renderTemplate: () => renders++, onSettingsLayout() {},
      categoryHeading: () => ({}), position: () => ({ y: 98.41 }),
    });
    const svg = new Element('svg');
    panel.renderLeftColumnFold(svg);
    const resizer = svg.children.find(element => element.attributes.class === 'left-column-resizer');
    const event = { clientX: 1100, clientY: 300, preventDefault() {}, stopPropagation() {} };
    resizer.events.pointerdown(event);
    assert.equal(listeners.size, 3);
    listeners.get('pointermove')(event);
    panel.cancelResize();
    assert.equal(listeners.size, 0);
    assert.equal(panel.state.leftColumnExtra, -80);
    assert.equal(renders, 0);
    resizer.events.pointerdown(event);
    listeners.get('pointerup')(event);
    assert.equal(panel.state.leftColumnExtra, 83);
    assert.equal(renders, 1);
    assert.equal(listeners.size, 0);
  } finally { globalThis.document = oldDocument; globalThis.window = oldWindow; }
});
