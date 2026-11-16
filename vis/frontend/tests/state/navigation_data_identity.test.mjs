import test from 'node:test';
import assert from 'node:assert/strict';
import { navigationDataIdentity, inheritNavigationDataIdentity } from '../../src/state/navigation_data_identity.js';

test('原文详情连续补全复用结构身份，重载和草稿修改仍失效', () => {
  const base = { timepoints: { 1: [{ id: 2 }] } };
  const detail = inheritNavigationDataIdentity(base, { ...base, quotation: '原文' });
  const relation = inheritNavigationDataIdentity(detail, { ...detail, relationshipSources: {} });
  assert.equal(navigationDataIdentity(detail), base);
  assert.equal(navigationDataIdentity(relation), base);
  const revision = { ...relation, revisionPreview: { active: true } };
  assert.equal(navigationDataIdentity(revision), revision);
  const reload = { ...base };
  assert.equal(navigationDataIdentity(reload), reload);
});
