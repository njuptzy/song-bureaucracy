import test from 'node:test';
import assert from 'node:assert/strict';
import {historyNameFits} from '../../src/layout/history_labels.js';

test('compressed era slots hide names until the complete name fits', () => {
 assert.equal(historyNameFits('太平兴国', 30, 10), false);
 assert.equal(historyNameFits('太平兴国', 44, 10), true);
 assert.equal(historyNameFits('开宝', 23, 10), false);
 assert.equal(historyNameFits('开宝', 24, 10), true);
});
test('emperor labels reserve the same padding when resized', () => {
 assert.equal(historyNameFits('哲宗', 34, 14.26, 6), false);
 assert.equal(historyNameFits('哲宗', 35, 14.26, 6), true);
});
