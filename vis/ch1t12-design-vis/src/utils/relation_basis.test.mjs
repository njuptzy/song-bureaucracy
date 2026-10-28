import assert from 'node:assert/strict';
import { test } from 'node:test';
import { basisParagraphs, basisSentences, relationMentionNames } from './relation_basis.js';

test('依据句：只取字面点到另一端名称的句子', () => {
  const text = '盐铁部所领吏人办事机构。大中祥符七年后定为八案：赏给案、钱帛案，一员判官通领；发运案、斛斗案、百官案，一员判官通领；粮料院、常平案、骑案，一员判官通领（《分纪》卷13《三司》）。\n——《宋代官制辞典》第134页“三司度支诸案”条';
  assert.deepEqual(basisSentences(text, ['钱帛案']), ['大中祥符七年后定为八案：赏给案、钱帛案，一员判官通领；']);
  assert.deepEqual(basisSentences(text, ['三司度支诸案']), []);
});

test('名称去掉在京前缀：两税案条“所辖司局有斗秤务”', () => {
  const names = relationMentionNames('在京斗秤务', '两税案');
  assert.ok(names.includes('斗秤务'));
  assert.deepEqual(basisSentences('正文：隶三司户部。掌夏税、秋税的收纳。所辖司局有斗秤务（《宋会要·仪制》3之38）。', names),
    ['所辖司局有斗秤务（《宋会要·仪制》3之38）。']);
});

test('依据段：取点到另一端名称的整段（按换行分段）', () => {
  const text = '【三司】官署名。\n编制：下设盐铁、度支、户部三部。景德元年裁定897人：都磨勘司三十四人。\n别名：计司。';
  assert.deepEqual(basisParagraphs(text, ['都磨勘司']), ['编制：下设盐铁、度支、户部三部。景德元年裁定897人：都磨勘司三十四人。']);
});
