import test from 'node:test';
import assert from 'node:assert/strict';
import { focusIdsFromCanvas, focusRelationScope, uniqueFocusRelationGroups } from '../../src/layout/multi_focus_panels.js';
test('explicit cleared focus does not fall back to the retained details entity', () => {
  assert.deepEqual(focusIdsFromCanvas({ institutionEvolutionView: true, selectedId: 9, evolutionViewState: { focusIds: [] } }), []);
  assert.equal(focusIdsFromCanvas({ institutionEvolutionView: false, evolutionViewState: { focusIds: [9] } }), null);
  assert.equal(focusIdsFromCanvas({ institutionEvolutionView: true, evolutionViewState: {} }), null);
  assert.deepEqual(focusIdsFromCanvas({ institutionEvolutionView: true, evolutionViewState: { focusIds: [2, '2', 3, -1, NaN] } }), [2, 3]);
});
test('internal and external links classify by both endpoint identities, not titles', () => {
  assert.equal(focusRelationScope({ sourceId: 2, targetId: 3 }, [2, 3]), 'internal');
  assert.equal(focusRelationScope({ sourceId: 2, targetId: 4 }, [2, 3]), 'external');
  assert.equal(focusRelationScope({ sourceId: 2, targetId: null }, [2, 3]), 'unknown');
});
test('selected endpoint copies are deduplicated while distinct relationship evidence remains', () => {
  const rows = [{ id: 10, sourceId: 2, targetId: 3 }, { id: 11, sourceId: 2, targetId: 3 }];
  const input = [{ id: 2, rows }, { id: 3, rows: [{ ...rows[0], id: '10' }] }];
  const result = uniqueFocusRelationGroups(input, [2, 3]);
  assert.deepEqual(result.map(g => g.rows.map(r => r.id)), [[10, 11], []]);
  assert.equal(result[0].rows[0].focusScope, 'internal');
  assert.equal(input[0].rows[0].focusScope, undefined);
});
