import test from 'node:test';
import assert from 'node:assert/strict';
import { isDirectExpanded, toggleDirectExpansion, revealDirectExpansion } from '../../src/institution-evolution/evolution_expansion.js';

const state = () => ({ expanded: new Set(), collapsed: new Set(), autoExpanded: new Set() });

test('selected automatic expansion can be explicitly collapsed and reopened', () => {
  const s = state();
  s.autoExpanded.add(68);
  assert.equal(isDirectExpanded(s, 68), true);
  toggleDirectExpansion(s, 68);
  assert.equal(isDirectExpanded(s, 68), false);
  assert.equal(s.collapsed.has(68), true);
  assert.equal(s.autoExpanded.has(68), true);
  toggleDirectExpansion(s, 68);
  assert.equal(isDirectExpanded(s, 68), true);
  assert.equal(s.expanded.has(68), true);
  assert.equal(s.collapsed.has(68), false);
});

test('ordinary nodes toggle independently without changing automatic selection', () => {
  const s = state();
  s.autoExpanded.add(87);
  assert.equal(isDirectExpanded(s, 68), false);
  toggleDirectExpansion(s, 68);
  assert.equal(isDirectExpanded(s, 68), true);
  toggleDirectExpansion(s, 68);
  assert.equal(isDirectExpanded(s, 68), false);
  assert.equal(s.expanded.has(68), false);
  assert.equal(isDirectExpanded(s, 87), true);
});

test('explicit collapse wins even when both expansion sources are present', () => {
  const s = state();
  s.expanded.add(68);
  s.autoExpanded.add(68);
  s.collapsed.add(68);
  assert.equal(isDirectExpanded(s, 68), false);
});

test('navigation reveal clears collapse and remains expanded after selection changes', () => {
  const s = state();
  s.collapsed.add(68);
  s.autoExpanded.add(68);
  revealDirectExpansion(s, 68);
  assert.equal(s.collapsed.has(68), false);
  assert.equal(isDirectExpanded(s, 68), true);
  s.autoExpanded.clear();
  assert.equal(isDirectExpanded(s, 68), true);
  revealDirectExpansion(s, 68);
  assert.deepEqual([...s.expanded], [68]);
});
