import assert from 'node:assert/strict';
import test from 'node:test';
import { highlightRanges, highlightSegments } from '../../src/text/highlight.js';
import { linkedEvidenceSegments } from '../../src/utils/source_links.js';

test('精确高亮保留原文空白、换行、标点及异体字', () => {
  const text = '  先隸三司，\r\n\t後改隸太府寺。  ';
  const parts = highlightSegments(text, ['改隸太府寺', '先隶三司']);
  assert.equal(parts.map(part => part.text).join(''), text);
  assert.deepEqual(parts.filter(part => part.highlighted), [{ text: '改隸太府寺', highlighted: true }]);
  assert.deepEqual(highlightRanges('三司  使', ['三司 使']), []);
  assert.deepEqual(highlightSegments('前\n  三司  後', ['\n  三司  ']), [
    { text: '前', highlighted: false }, { text: '\n  三司  ', highlighted: true }, { text: '後', highlighted: false },
  ]);
});

test('重叠、相邻和重复的匹配合成完整高亮区段', () => {
  assert.deepEqual(highlightSegments('哈哈哈；三司使；三司', ['哈哈', '三司', '司使', '三司']), [
    { text: '哈哈哈', highlighted: true }, { text: '；', highlighted: false },
    { text: '三司使', highlighted: true }, { text: '；', highlighted: false }, { text: '三司', highlighted: true },
  ]);
});

test('增补汉字和 emoji 前后偏移不切断 Unicode 字符', () => {
  const text = '𠮷司🙂；𠮷司';
  assert.deepEqual(highlightSegments(text, ['𠮷司']), [
    { text: '𠮷司', highlighted: true }, { text: '🙂；', highlighted: false }, { text: '𠮷司', highlighted: true },
  ]);
});

test('无匹配与空输入不添加占位文案，HTML 字符保持原样', () => {
  assert.deepEqual(highlightSegments(null, ['三司']), []);
  assert.deepEqual(highlightSegments('0<&>\n', [null, '', '  ']), [{ text: '0<&>\n', highlighted: false }]);
  assert.deepEqual(highlightSegments(0), [{ text: '0', highlighted: false }]);
});

test('史料链接跨越高亮边界仍保留完整出处和上下文', () => {
  const text = '据《宋史》卷一百六十一，置三司使。';
  const parts = linkedEvidenceSegments(highlightSegments(text, ['宋史', '三司使']));
  assert.equal(parts.map(part => part.text).join(''), text);
  assert.equal(parts.filter(part => part.reference).map(part => part.text).join(''), '《宋史》卷一百六十一');
  assert.deepEqual([...new Set(parts.filter(part => part.reference).map(part => part.reference.label))], ['《宋史》卷一百六十一']);
  assert.equal(parts.filter(part => part.highlighted).map(part => part.text).join(''), '宋史三司使');
});
