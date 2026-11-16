import assert from "node:assert/strict";
import test from "node:test";
import { relationshipSourceOriginal, mergedRelationshipEntries } from "../../src/domain/relationship_source.js";

test("关系来源显示 BuildRecords 匹配到的完整词条原文", () => {
  const result = relationshipSourceOriginal({
    relationshipSources: {
      11: [{
        sourceEntry: "同中书门下平章事",
        sourcePage: "85",
        entries: [{
          id: 7,
          title: "同中书门下平章事",
          page: 85,
          text: "宋前期宰相名。",
          originalText: "宋前期宰相名。\n职源与沿革：这是未截断的完整词条原文。",
        }],
      }],
    },
  }, ["R11", "T9"]);
  assert.equal(result.status, "matched");
  assert.equal(result.count, 1);
  assert.match(result.text, /同中书门下平章事/);
  assert.match(result.text, /这是未截断的完整词条原文/);
  assert.match(result.text, /【来源词条1】/);
});

test("关系来源未加载时不用 quotation 冒充", () => {
  const result = relationshipSourceOriginal({}, ["R11"]);
  assert.equal(result.status, "loading");
  assert.match(result.text, /正在读取/);
});

test("汇总来源无法匹配词条时明确说明", () => {
  const result = relationshipSourceOriginal({
    relationshipSources: {
      12: [{ sourceEntry: "第二编关系汇总", sourcePage: "88-92", entries: [] }],
    },
  }, ["R12"]);
  assert.equal(result.status, "unmatched");
  assert.match(result.text, /第二编关系汇总/);
  assert.match(result.text, /未匹配/);
});

test("多份关系来源以独立词条段落展示", () => {
  const result = relationshipSourceOriginal({
    relationshipSources: {
      5845: [
        { entries: [{ id: 1, title: "诸司专勾司", page: 376, originalText: "第一份完整原文。" }] },
        { entries: [{ id: 2, title: "都大提举在京诸司库务司", page: 110, originalText: "第二份完整原文。" }] },
      ],
    },
  }, ["R5845"]);
  assert.equal(result.count, 2);
  assert.match(result.text, /来源词条1/);
  assert.match(result.text, /来源词条2/);
  assert.match(result.text, /下一条来源词条/);
});

test("来源与端点的同篇词条只显示一次并保留角色",()=>{
 const result=mergedRelationshipEntries({relationshipSources:{11:[{entries:[{id:1,title:'三司',page:125,originalText:'完整原文'}]},{entries:[{id:1,title:'三司',page:125,originalText:'完整原文'}]}]}},['R11'],[{id:406,title:'三司',page:125,text:'另一种格式'},{id:410,title:'总计司',text:'另一词条'}]);
 assert.equal(result.length,2);
 assert.deepEqual(result[0].roles,['关系来源','端点']);
 assert.equal(result[0].text,'完整原文');
});
test("同名但明确不同页的词条不混并",()=>{
 assert.equal(mergedRelationshipEntries({},[],[{title:'同名',page:1,text:'甲'},{title:'同名',page:2,text:'乙'}]).length,2);
});

test('plain 模式不加来源词条标题行，正文末尾注出自哪一条', () => {
  const data = { relationshipSources: { 7: [{ entries: [{ id: 1, title: '甲案', page: '135', text: '隶三司度支部。' }] }],
    8: [{ entries: [{ id: 2, title: '乙案', page: '134', text: '诸案统罢。' }] }] } };
  const result = relationshipSourceOriginal(data, ['R7', 'R8'], { plain: true });
  assert.equal(result.count, 2);
  assert.equal(result.text, '隶三司度支部。\n——《宋代官制辞典》第135页“甲案”条\n\n诸案统罢。\n——《宋代官制辞典》第134页“乙案”条');
});

test('plain 模式下词条有分项时正文标“正文：”', () => {
  const data = { relationshipSources: { 9: [{ entries: [{ id: 3, title: '两税案', page: '135',
    text: '隶三司户部。', originalText: '隶三司户部。\n别称：户税案。' }] }] } };
  assert.equal(relationshipSourceOriginal(data, ['R9'], { plain: true }).text,
    '正文：隶三司户部。\n别称：户税案。\n——《宋代官制辞典》第135页“两税案”条');
});
