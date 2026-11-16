import test from 'node:test';
import assert from 'node:assert/strict';
import { splitVerticalColumns, verticalNodeLabel } from '../../src/text/vertical_label.js';
const split = (text, count) => splitVerticalColumns([...text], count).map(x => x.join(''));
test('vertical column breaks preserve punctuation and complete source text', () => {
  assert.deepEqual(split('提举三司帐司、勾院磨勘司', 2), ['提举三司帐司、', '勾院磨勘司']);
  assert.deepEqual(split('三司都理欠、凭由司', 2), ['三司都理欠、', '凭由司']);
  const title = '总领湖广、江西、京西路财赋、湖北京西军马钱粮、专一报发御前军马文字';
  for (const n of [1, 2, 3, 4]) assert.equal(split(title, n).join(''), title);
  assert.deepEqual(split('判三司开拆司公事', 2), ['判三司开', '拆司公事']);
});
test('short labels stay centered; longer labels use two columns without truncation', () => {
  const bounds = { x: 747.3, y: 160.96, width: 33.22, height: 126.85 };
  const short = verticalNodeLabel('三司', bounds);
  assert.equal(short.fontSize, 17.14);
  assert.ok(short.glyphs.every(g => g.x === 0));
  const title = '提举三司帐司、勾院磨勘司';
  const long = verticalNodeLabel(title, bounds);
  assert.equal(long.glyphs.map(g => g.text).join(''), title);
  assert.ok(long.glyphs[0].x > 0 && long.glyphs.at(-1).x < 0);
  assert.ok(long.fontSize * 2 <= bounds.width - 4);
});
test('Unicode supplementary characters occupy one row', () => {
  const result = verticalNodeLabel('𠮷司', { x: 0, y: 0, width: 34, height: 100 });
  assert.equal(result.glyphs.length, 2);
});
