import assert from "node:assert/strict";
import test from "node:test";
import { highlightRanges, highlightSegments, splitVerticalColumns, verticalNodeLabel } from "../../src/text/labels.js";
import { linkedEvidenceSegments } from "../../src/utils/source_links.js";

// ── highlight ──
await (async () => {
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
})();

// ── vertical_label ──
await (async () => {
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
})();

// ── vertical_label_columns ──
await (async () => {
  const split = (text, count) => splitVerticalColumns([...text], count).map(column => column.join(''));

  test("竖排长名在顿号后分列，标点不落列首", () => {
    assert.deepEqual(split("提举三司帐司、勾院磨勘司", 2), ["提举三司帐司、", "勾院磨勘司"]);
    assert.deepEqual(split("三司都理欠、凭由司", 2), ["三司都理欠、", "凭由司"]);
    for (const count of [2, 3, 4]) {
      const columns = split("总领湖广、江西、京西路财赋、湖北京西军马钱粮、专一报发御前军马文字", count);
      assert.equal(columns.length, count);
      assert.equal(columns.join(""), "总领湖广、江西、京西路财赋、湖北京西军马钱粮、专一报发御前军马文字");
      assert.equal(columns.some((column) => /^[、，；]/.test(column)), false);
    }
  });

  test("没有标点时均分，单列原样返回", () => {
    assert.deepEqual(split("判三司开拆司公事", 2), ["判三司开", "拆司公事"]);
    assert.deepEqual(split("三司使", 1), ["三司使"]);
  });
})();
