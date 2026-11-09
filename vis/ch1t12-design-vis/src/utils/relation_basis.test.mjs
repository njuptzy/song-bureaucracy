import assert from 'node:assert/strict';
import { test } from 'node:test';
import { basisParagraphs, relationMentionNames } from './relation_basis.js';

test('依据段：取点到另一端名称的整段（按换行分段）', () => {
  const text = '【三司】官署名。\n编制：下设盐铁、度支、户部三部。景德元年裁定897人：都磨勘司三十四人。\n别名：计司。';
  assert.deepEqual(basisParagraphs(text, ['都磨勘司']), ['编制：下设盐铁、度支、户部三部。景德元年裁定897人：都磨勘司三十四人。']);
});
