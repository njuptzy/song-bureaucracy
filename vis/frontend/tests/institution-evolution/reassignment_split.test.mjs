import assert from 'node:assert/strict';
import test from 'node:test';
import { splitReassignedSegments } from '../../src/institution-evolution/reassignment_split.js';

const span = (start, end, parents = []) => ({ start, end, parents });
const org = (id, title, intervals, events = []) => ({ id, title, intervals, events });
const root = org(1, '根', [span(0, 100)]);
const frame = org(2, '上级', [span(10, 90, [1])]);

test('离开图内上级的框、改隶根机构：改隶前拆成显示分身，写明去向', () => {
  const child = org(3, '下级', [span(20, 40, [2]), span(40, 80, [1])], [{ moment: 20 }, { moment: 40 }]);
  const { orgs } = splitReassignedSegments({ orgs: [root, frame, child] }, [1]);
  const pieces = orgs.filter(entry => entry.title === '下级');
  assert.equal(pieces.length, 2);
  const [stub, rest] = pieces;
  assert.equal(stub.displayOf, 3);
  assert.deepEqual(stub.intervals.map(s => [s.start, s.end]), [[20, 40]]);
  assert.deepEqual(stub.intervals[0].exit.to, [{ id: 1, title: '根' }]);
  assert.deepEqual(stub.events.map(e => e.moment), [20]);
  assert.equal(rest.id, 3);
  assert.deepEqual(rest.intervals.map(s => [s.start, s.end]), [[40, 80]]);
  // 本机构的记载保持完整
  assert.deepEqual(rest.events.map(e => e.moment), [20, 40]);
});

test('只是加挂新上级、原框照旧的不拆；去向只写新挂的上级', () => {
  const added = org(4, '加挂', [span(20, 40, [1]), span(40, 80, [1, 2])]);
  assert.equal(splitReassignedSegments({ orgs: [root, frame, added] }, [1]).orgs.filter(e => e.title === '加挂').length, 1);
  const other = org(5, '另一上级', [span(10, 90, [1])]);
  const moved = org(6, '转隶', [span(20, 40, [1, 2]), span(40, 80, [1, 5])]);
  const stub = splitReassignedSegments({ orgs: [root, frame, other, moved] }, [1]).orgs.find(e => e.displayOf === 6);
  assert.deepEqual(stub.intervals.at(-1).exit.to, [{ id: 5, title: '另一上级' }]);
});

test('中间断开（撤后复置）与根机构本身都不拆', () => {
  const revived = org(7, '复置', [span(20, 30, [2]), span(50, 80, [1])]);
  const result = splitReassignedSegments({ orgs: [root, frame, revived] }, [1]).orgs;
  assert.equal(result.filter(e => e.title === '复置').length, 1);
  assert.equal(result.filter(e => e.title === '根').length, 1);
});
