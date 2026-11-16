import assert from 'node:assert/strict';
import test from 'node:test';
import { expandCollectiveLinks, inferLifecycleKinds } from '../../src/institution-evolution/relation_inference.js';

const org = (id, title, events = []) => ({ id, title, intervals: [], events });
const ev = (moment, effect, type = 'record') => ({ moment, effect, type });

test('连到统称的关系按统称与实例的对应展开到图中各实例', () => {
  const data = { orgs: [org(1, '甲院'), org(2, '乙院'), org(3, '左院')],
    links: [{ id: 9, source: 99, sourceTitle: '诸院', target: 3, targetTitle: '左院', moment: 10, kind: 'reorganize' }] };
  const { links } = expandCollectiveLinks(data, { 诸院: ['甲院', '乙院', '不在图中'] });
  assert.deepEqual(links.map((link) => [link.source, link.target, link.evidenceKey]), [[1, 3, 'R9'], [2, 3, 'R9']]);
});

test('只记作“记载”的演变按两端存废判定：几处并入一处为合并，一处分成几处为分出，几处改成几处为改置', () => {
  const orgs = [org(1, 'A', [ev(10, 'deactivate')]), org(2, 'B', [ev(10, 'deactivate')]), org(3, 'C', [ev(10, 'activate'), ev(20, 'deactivate')]),
    org(4, 'D', [ev(20, 'activate')]), org(5, 'E', [ev(20, 'activate')])];
  const links = [
    { id: 1, source: 1, target: 3, moment: 10, kind: 'record' }, { id: 2, source: 2, target: 3, moment: 10, kind: 'record' },
    { id: 3, source: 3, target: 4, moment: 20, kind: 'record' }, { id: 4, source: 3, target: 5, moment: 20, kind: 'record' },
  ];
  const kinds = inferLifecycleKinds({ orgs, links }).links.map((link) => [link.id, link.kind, link.inferredKind]);
  assert.deepEqual(kinds, [[1, 'merge', true], [2, 'merge', true], [3, 'split', true], [4, 'split', true]]);
  const many = inferLifecycleKinds({ orgs: [org(1, 'A', [ev(5, 'deactivate')]), org(2, 'B', [ev(5, 'deactivate')]),
    org(3, 'C', [ev(5, 'activate')]), org(4, 'D', [ev(5, 'activate')])],
    links: [1, 2].flatMap((s) => [3, 4].map((t) => ({ id: `${s}${t}`, source: s, target: t, moment: 5, kind: 'record' }))) });
  assert.ok(many.links.every((link) => link.kind === 'reorganize'));
});

test('两端没有同刻存废的不判定；写明类型的不改；据他书推定的时间标为推定', () => {
  const orgs = [org(1, 'A', [ev(10, 'preserve')]), org(2, 'B', [ev(10, 'activate')])];
  const result = inferLifecycleKinds({ orgs, links: [
    { id: 1, source: 1, target: 2, moment: 10, kind: 'record' },
    { id: 2, source: 1, target: 2, moment: 10, kind: 'split', event: '复分（复分时间辞典未载，据 CBDB 任官记录定在前后）' },
  ] }).links;
  assert.equal(result[0].kind, 'record');
  assert.equal(result[0].inferredKind, undefined);
  assert.equal(result[1].kind, 'split');
  assert.equal(result[1].inferredTime, true);
});
