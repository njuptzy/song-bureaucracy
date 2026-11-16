import test from 'node:test';
import assert from 'node:assert/strict';
import { createRenderCoordinator } from '../../src/app/render_coordinator.js';

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('only the newest preparation commits, regardless of resolution order', async () => {
  for (const olderFirst of [true, false]) {
    const coordinator = createRenderCoordinator(), older = deferred(), newer = deferred();
    const calls = [];
    const run = (label, preparation) => coordinator.run({
      prepare: () => preparation.promise,
      commit: value => calls.push(['commit', label, value]),
      onSettled: () => calls.push(['settled', label]),
    });
    const first = run('old', older), second = run('new', newer);
    assert.equal(coordinator.isPending(), true);
    if (olderFirst) {
      older.resolve(1);
      assert.deepEqual(await first, { status: 'superseded' });
      assert.equal(coordinator.isPending(), true);
    }
    newer.resolve(2);
    assert.deepEqual(await second, { status: 'committed' });
    assert.equal(coordinator.isPending(), false);
    if (!olderFirst) {
      older.resolve(1);
      assert.deepEqual(await first, { status: 'superseded' });
    }
    assert.deepEqual(calls, [['commit', 'new', 2], ['settled', 'new']]);
  }
});

test('an obsolete failure is consumed without changing the current error/loading state', async () => {
  const coordinator = createRenderCoordinator(), older = deferred(), newer = deferred();
  const calls = [];
  const first = coordinator.run({ prepare: () => older.promise,
    commit: () => calls.push('old commit'), onError: () => calls.push('old error'),
    onSettled: () => calls.push('old settled') });
  const second = coordinator.run({ prepare: () => newer.promise,
    commit: () => calls.push('new commit'), onSettled: () => calls.push('new settled') });
  older.reject(new Error('obsolete download'));
  assert.deepEqual(await first, { status: 'superseded' });
  assert.equal(coordinator.isPending(), true);
  newer.resolve();
  await second;
  assert.deepEqual(calls, ['new commit', 'new settled']);
});

test('invalidation discards prepared values without disposing the coordinator', async () => {
  const coordinator = createRenderCoordinator(), preparation = deferred();
  const calls = [];
  const first = coordinator.run({ prepare: () => preparation.promise,
    commit: () => calls.push('obsolete'), onSettled: () => calls.push('obsolete settled') });
  coordinator.invalidate();
  assert.equal(coordinator.isPending(), false);
  preparation.resolve();
  assert.deepEqual(await first, { status: 'superseded' });
  assert.deepEqual(await coordinator.run({ prepare: () => 42, commit: value => calls.push(value) }),
    { status: 'committed' });
  assert.deepEqual(calls, [42]);
});

test('disposal consumes outstanding successes/failures and rejects future work without callbacks', async () => {
  for (const reject of [false, true]) {
    const coordinator = createRenderCoordinator(), preparation = deferred();
    const unexpected = () => assert.fail('disposed render called application code');
    const running = coordinator.run({ prepare: () => preparation.promise,
      commit: unexpected, onError: unexpected, onSettled: unexpected });
    coordinator.dispose();
    assert.equal(coordinator.isPending(), false);
    if (reject) preparation.reject(new Error('finished after unmount'));
    else preparation.resolve();
    assert.deepEqual(await running, { status: 'disposed' });
    assert.deepEqual(await coordinator.run({ prepare: unexpected, commit: unexpected }), { status: 'disposed' });
  }
});

test('current preparation and commit failures report once and allow a later retry', async () => {
  for (const phase of ['prepare', 'commit']) {
    const coordinator = createRenderCoordinator(), calls = [], error = new Error(phase);
    const result = await coordinator.run({
      prepare: () => { if (phase === 'prepare') throw error; return 42; },
      commit: () => { assert.equal(coordinator.isPending(), false); throw error; },
      onError: reason => { assert.equal(reason, error); calls.push('error'); },
      onSettled: () => calls.push('settled'),
    });
    assert.deepEqual(result, { status: 'failed' });
    assert.equal(coordinator.isPending(), false);
    assert.deepEqual(calls, ['error', 'settled']);
    const retried = await coordinator.run({ prepare: () => 7, commit: value => calls.push(value) });
    assert.deepEqual(retried, { status: 'committed' });
    assert.deepEqual(calls, ['error', 'settled', 7]);
  }
});

test('a commit that starts a newer render cannot settle or clear that render', async () => {
  const coordinator = createRenderCoordinator(), preparation = deferred(), calls = [];
  let nested;
  const first = await coordinator.run({ prepare: () => 'first', commit: value => {
    assert.equal(coordinator.isPending(), false);
    calls.push(value);
    nested = coordinator.run({ prepare: () => preparation.promise,
      commit: () => calls.push('second'), onSettled: () => calls.push('second settled') });
  }, onSettled: () => calls.push('first settled') });
  assert.deepEqual(first, { status: 'committed' });
  assert.equal(coordinator.isPending(), true);
  preparation.resolve();
  assert.deepEqual(await nested, { status: 'committed' });
  assert.deepEqual(calls, ['first', 'second', 'second settled']);
});

test('retry from an error callback owns its own pending and settled state', async () => {
  const coordinator = createRenderCoordinator(), preparation = deferred(), calls = [];
  let nested;
  assert.deepEqual(await coordinator.run({ prepare: () => { throw new Error('retry'); },
    commit: () => assert.fail('failed preparation committed'),
    onError: () => {
      nested = coordinator.run({ prepare: () => preparation.promise,
        commit: () => calls.push('retry'), onSettled: () => calls.push('retry settled') });
    }, onSettled: () => calls.push('failed settled') }), { status: 'failed' });
  assert.equal(coordinator.isPending(), true);
  preparation.resolve();
  await nested;
  assert.deepEqual(calls, ['retry', 'retry settled']);
});

test('a commit that invalidates or disposes cannot publish obsolete settlement', async () => {
  for (const action of ['invalidate', 'dispose']) {
    const coordinator = createRenderCoordinator();
    const result = await coordinator.run({ prepare: () => 1,
      commit: () => coordinator[action](), onSettled: () => assert.fail('obsolete settlement') });
    assert.deepEqual(result, { status: 'committed' });
    assert.equal(coordinator.isPending(), false);
  }
});

test('notification errors are contained and never leave the coordinator pending', async () => {
  const coordinator = createRenderCoordinator();
  const result = await coordinator.run({ prepare: () => { throw new Error('prepare'); },
    commit: () => {}, onError: () => { throw new Error('error reporter'); },
    onSettled: () => { throw new Error('settled reporter'); } });
  assert.deepEqual(result, { status: 'failed' });
  assert.equal(coordinator.isPending(), false);
});
