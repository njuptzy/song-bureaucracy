import assert from "node:assert/strict";
import test from "node:test";
import { splitVerticalColumns } from '../../src/text/vertical_label.js';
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
