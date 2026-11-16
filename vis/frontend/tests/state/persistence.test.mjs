import test from "node:test";
import assert from "node:assert/strict";
import { navigationDataIdentity, inheritNavigationDataIdentity, browserStorage, readText, writeText, readJSON, writeJSON, readMigrated, readLeftColumnExtra, readSourceSidebarWidth, readSectionSizes, readNodeChangeCache, writeNodeChangeCache, readDismissedPending, PREFERENCE_KEYS } from "../../src/state/persistence.js";

// ── navigation_data_identity ──
await (async () => {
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
})();

// ── persistence ──
await (async () => {
  const memory = (entries = {}) => {
    const values = new Map(Object.entries(entries));
    return { values, getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  };

  test('denied browser getter, missing storage and quota fail safely', () => {
    assert.equal(browserStorage('local', { get localStorage() { throw Error('denied'); } }), null);
    assert.equal(readText('key', 'fallback', null), 'fallback');
    assert.equal(writeText('key', 'value', null), false);
    assert.equal(writeJSON('key', {}, { setItem() { throw Error('quota'); } }), false);
    assert.deepEqual(readJSON('key', [], { getItem: () => '{bad' }), []);
    const circular = {}; circular.self = circular;
    assert.equal(writeJSON('key', circular, memory()), false);
  });

  test('legacy keys are removed only after verified migration', () => {
    const storage = memory({ old: '{"x":1}' });
    const options = { legacy: ['old'], decode: JSON.parse, encode: JSON.stringify };
    assert.deepEqual(readMigrated('new:v1', options, storage), { x: 1 });
    assert.equal(storage.values.has('old'), false);
    assert.equal(storage.values.get('new:v1'), '{"x":1}');
    for (const setItem of [() => { throw Error('quota'); }, () => {}]) {
      const blocked = memory({ old: '{"x":1}' }); blocked.setItem = setItem;
      assert.deepEqual(readMigrated('new:v1', options, blocked), { x: 1 });
      assert.equal(blocked.values.has('old'), true);
    }
  });

  test('new valid preferences take precedence and corrupt data falls back', () => {
    const storage = memory({ old: '2', 'new:v1': '3' });
    assert.equal(readMigrated('new:v1', { legacy: ['old'], decode: Number }, storage), 3);
    assert.equal(storage.values.has('old'), true);
    assert.equal(readLeftColumnExtra(memory({ 'song-left-column-extra': '100' })), 100);
    assert.equal(readLeftColumnExtra(memory({ 'song-left-column-extra': '-40' })), -80);
    assert.equal(readLeftColumnExtra(memory({ 'song-left-column-extra-v2': '-40' })), -40);
    assert.equal(readLeftColumnExtra(memory({ 'song-left-column-extra-v2': 'invalid' })), -80);
    assert.equal(readSourceSidebarWidth(memory()), 307.89);
    assert.deepEqual(readSectionSizes(memory()), { category: 0, filter: 0, detail: null });
  });

  test('cache migrates without treating a different dataset as a match', () => {
    const storage = memory({ 'song-bureaucracy:node-change-timeline': JSON.stringify({ signature: 'a', changes: [1] }) });
    assert.deepEqual(readNodeChangeCache('a', storage), [1]);
    assert.equal(readNodeChangeCache('b', storage), null);
    assert.equal(storage.values.has('song-bureaucracy:node-change-timeline'), false);
    assert.equal(writeNodeChangeCache('b', [2], storage), true);
    assert.deepEqual(readNodeChangeCache('b', storage), [2]);
    assert.equal(storage.values.has(PREFERENCE_KEYS.nodeChanges), true);
    const dismissed = memory({ 'song-timeline-pending-dismissed': '["T1","R2"]' });
    assert.deepEqual([...readDismissedPending(dismissed)], ['T1', 'R2']);
  });
})();
