import test from 'node:test';
import assert from 'node:assert/strict';
import { detailContentBinding, createDetailPanelHost } from '../../src/panels/detail_panel_host.js';

test('HTML detail bounds preserve artwork geometry through sidebar resize and vertical extension', () => {
  const sections = [{ label: '依据', value: '原文保持不变' }];
  const result = detailContentBinding({ sections }, { folded: false, shift: -133, narrow: 24, extra: -80, extension: 40 });
  assert.deepEqual(result.bounds, { x: 88, y: 379.80999999999995, width: 267, height: 404.4100000000001 });
  assert.equal(result.sections, sections);
  assert.equal(detailContentBinding({}, { folded: true }).bounds, null);
});

test('panel factory has only UI entrypoints and does not request evidence or mutate state on construction', () => {
  const fail = () => { throw new Error('not a render or user action'); };
  const host = createDetailPanelHost({ getGeometry: fail, badgeFor: fail, canCancel: fail, onCancel: fail, onScan: fail });
  assert.deepEqual(Object.keys(host), ['setupDetailPanel', 'layoutDetailHeader', 'appendDetailCancelAction', 'appendDictionaryScanAction']);
  host.appendDictionaryScanAction(null, 0, null);
  host.appendDetailCancelAction(null, 0);
});

test('scan and cancellation retain separate accessible actions and avoid each other', () => {
  class Element {
    constructor(tag) { this.tagName = tag; this.attrs = {}; this.children = []; this.listeners = {}; }
    setAttribute(k,v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k]; }
    appendChild(node) { this.children.push(node); return node; }
    append(...nodes) { nodes.forEach(n => this.appendChild(n)); }
    addEventListener(kind,fn) { this.listeners[kind] = fn; }
    querySelector(selector) {
      const className = selector.split('.').at(-1);
      return this.children.find(n => (n.attrs.class || '').split(' ').includes(className)) || null;
    }
  }
  const previous = globalThis.document;
  globalThis.document = { createElementNS: (_ns,tag) => new Element(tag) };
  try {
    const layer = new Element('g'), actions = [], entry = { title: '机构原文', imagePages: [12,13] };
    const host = createDetailPanelHost({ getGeometry: () => ({ actionRight: 343 }), badgeFor: () => '',
      canCancel: () => true, onCancel: () => actions.push('cancel'), onScan: value => actions.push(value) });
    host.appendDetailCancelAction(layer, 100);
    const cancel = layer.querySelector('.detail-cancel-action');
    assert.equal(cancel.attrs.transform, 'translate(343 0)');
    host.appendDictionaryScanAction(layer, 100, entry);
    assert.equal(cancel.attrs.transform, 'translate(267 0)');
    const scan = layer.querySelector('.detail-scan-action');
    assert.match(scan.attrs['aria-label'], /第12、13页/);
    const event = { key: 'Enter', preventDefault() {}, stopPropagation() {} };
    scan.listeners.keydown(event); cancel.listeners.keydown(event);
    assert.deepEqual(actions, [entry,'cancel']);
  } finally { globalThis.document = previous; }
});
