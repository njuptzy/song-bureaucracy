import test from 'node:test';
import assert from 'node:assert/strict';
import { VIEW_REGISTRY, registeredView, createViewComponents } from '../../src/app/view_registry.js';

test('related canvas modes share one component instance; retired officer route falls back to hierarchy', () => {
  const components = createViewComponents(load => ({ load }));
  assert.equal(components.hierarchy, components.composition);
  assert.equal(components.hierarchy, components['institution-evolution']);
  assert.equal(components.hierarchy, components.sansi);
  assert.equal(components.evolution, undefined);
  assert.equal(registeredView('evolution'), VIEW_REGISTRY.hierarchy);
  assert.equal(registeredView('unknown'), VIEW_REGISTRY.hierarchy);
});

test('a new view is registered without modifying route dispatch', () => {
  const sample = { family: 'design', load: () => Promise.resolve({ name: 'Sample' }) };
  const registry = { ...VIEW_REGISTRY, sample };
  assert.equal(registeredView('sample', registry), sample);
  const components = createViewComponents(load => ({ load }), registry);
  assert.equal(components.sample.load, sample.load);
});
