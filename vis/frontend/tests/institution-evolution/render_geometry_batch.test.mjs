import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../../src/institution-evolution/ribbon_overlays.js', import.meta.url), 'utf8');

test('missing labels measure all cells before writes and retain duplicate suppression and continuation rules', () => {
  const begin = source.indexOf('  {', source.indexOf('// 每一格都要有名字'));
  const end = source.indexOf('\n  tagByOrg', begin);
  const events = [], labels = [];
  const org = { id: 1, title: '机构甲' };
  const cells = [
    { x: 0, y: 0, width: 100, height: 20 },
    { x: 0, y: 0, width: 100, height: 20 },
    { x: 100, y: 0, width: 100, height: 20 },
    { x: 200, y: 0, width: 3, height: 20 },
  ];
  const group = { dataset: {}, querySelectorAll: () => cells.map((box, index) => ({ getBBox: () => { events.push(`read${index}`); return box; } })) };
  const continuation = { dataset: { continues: 'true' }, querySelectorAll: () => { throw Error('continuation must remain skipped'); } };
  const chain = { classed: () => chain, style: () => chain };
  vm.runInNewContext(source.slice(begin, end), {
    textLayer: { node: () => ({ querySelectorAll: () => [] }) },
    itemLayer: { node: () => ({ querySelectorAll: () => [group, continuation] }) },
    d3: { select: () => ({ datum: () => ({ org }) }) },
    itemByOrg: new Map([[1, { staffH: 0 }]]),
    fitItemLabel: () => ({ size: 12, lines: ['机构甲'] }),
    appendLabel: (_layer, args) => { events.push('write'); labels.push(args); return chain; },
    isFocusOrg: () => true, focusFont: () => 12, LEVEL_FONT_FAMILY: 'serif',
  });
  assert.deepEqual(events, ['read0', 'read1', 'read2', 'read3', 'write', 'write']);
  assert.deepEqual(labels.map(label => [label.x, label.cy]), [[2, 10], [102, 10]]);
});

test('row mover and family frame measurements finish before any class changes', () => {
  const begin = source.indexOf('  const movers = [];');
  const end = source.indexOf('  let shiftOfSlot = new Map();', begin);
  const events = [];
  const node = (id, height = 10) => ({
    getBBox: () => { events.push(`read:${id}`); return { y: 0, width: 20, height }; },
    classList: { contains: () => false, add: name => events.push(`write:${id}:${name}`) },
  });
  const a = node('a'), b = node('b'), frame = node('frame', 40);
  const context = vm.createContext({
    root: { node: () => ({ children: [{ matches: () => false, children: [a, b] }], querySelectorAll: () => [frame] }) },
    slotOf: () => 0, slotHeight: [20],
  });
  vm.runInContext(source.slice(begin, end), context);
  assert.deepEqual(events, ['read:a', 'read:b', 'read:frame', 'write:a:row-mover', 'write:b:row-mover']);
  assert.equal(vm.runInContext('movers.length', context), 2);
  assert.equal(vm.runInContext('fixedFamilySlots.has(0)', context), true);
});
