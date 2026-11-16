import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectiveLifecycleTimepoints } from '../../../shared/collective_lifecycle.js';

const tp = (id, year, event, event_type, lifecycle_effect = 'preserve') => ({
  id, year_start: year, year_end: year, raw_time: `${year}`, time_type: 'exact', event, event_type, lifecycle_effect,
});
const base = (collectiveTimepoints, instanceTimepoints = {}) => ({
  entities: [{ id: 1, title: '三司度支诸案' }, { id: 2, title: '发运案' }, { id: 3, title: '斛斗案' }],
  collectiveEntityIds: [1],
  collectiveInstanceEdges: [
    { collective: 1, instance: 2, periods: [{ start: 960 }] },
    { collective: 1, instance: 3, periods: [{ start: 960 }] },
  ],
  timepoints: { 1: collectiveTimepoints, ...instanceTimepoints },
});

test('统称整体罢废传到各实例', () => {
  const result = collectiveLifecycleTimepoints(base([tp(10, 1082, '诸案统罢', 'abolish')]));
  assert.deepEqual([...result.keys()].sort(), [2, 3]);
  const [derived] = result.get(2);
  assert.equal(derived.lifecycle_effect, 'deactivate');
  assert.equal(derived.year_start, 1082);
  assert.deepEqual(derived.inheritedFrom, { collectiveId: 1, timepointId: 10 });
  assert.equal(derived.id, '10@2');
});

test('实例自己已有同年罢废时不重复', () => {
  const result = collectiveLifecycleTimepoints(base(
    [tp(10, 1082, '诸案统罢', 'abolish')],
    { 2: [tp(20, 1082, '罢', 'abolish', 'deactivate')] },
  ));
  assert.deepEqual([...result.keys()], [3]);
});

test('改名、分合等形态变化与局部罢废不传', () => {
  assert.equal(collectiveLifecycleTimepoints(base([tp(10, 1082, '改名为某某诸案', 'rename', 'deactivate')])).size, 0);
  assert.equal(collectiveLifecycleTimepoints(base([tp(10, 1082, '改贴职名并罢职事官带职', 'abolish')])).size, 0);
});

test('罢字后点名部分实例时只传给被点名者', () => {
  const result = collectiveLifecycleTimepoints(base([tp(10, 1082, '罢发运案', 'abolish', 'deactivate')]));
  assert.deepEqual([...result.keys()], [2]);
});

test('统称复置传到各实例；归入统称晚于事件的实例不传', () => {
  const data = base([tp(10, 1082, '罢置', 'abolish', 'deactivate'), tp(11, 1100, '复置', 'restore', 'activate')]);
  data.collectiveInstanceEdges[1].periods = [{ start: 1090 }];
  const result = collectiveLifecycleTimepoints(data);
  assert.deepEqual(result.get(2).map((item) => item.lifecycle_effect), ['deactivate', 'activate']);
  assert.deepEqual(result.get(3).map((item) => item.lifecycle_effect), ['activate']);
});

test('罢废之后统称再设立（未标复置）也传下去，免得实例停在被罢状态', () => {
  const result = collectiveLifecycleTimepoints(base([
    tp(10, 1102, '罢置', 'abolish', 'deactivate'),
    tp(11, 1138, '复置，此后不废', 'establish', 'activate'),
  ]));
  assert.deepEqual(result.get(2).map((item) => item.lifecycle_effect), ['deactivate', 'activate']);
});

test('统称首次始置不传', () => {
  assert.equal(collectiveLifecycleTimepoints(base([tp(10, 960, '始置', 'establish', 'activate')])).size, 0);
});
