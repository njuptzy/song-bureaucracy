import assert from "node:assert/strict";
import test from "node:test";

import { citationEntryTitle, dictionaryEntryText } from "./dictionary_entry.js";

test("词条原文按辞典分栏顺序组合且不混入事件引文", () => {
  assert.equal(dictionaryEntryText({
    text: "官司名。",
    origin: "宋初沿置。",
    duty: "掌礼乐制度。",
    rank: "官品未定。",
    composition: "判院四人。",
    aliases: "简称礼院。",
    event: "不应进入词条原文",
    quotation: "不应进入词条原文",
  }), [
    "官司名。",
    "职源与沿革：宋初沿置。",
    "职掌：掌礼乐制度。",
    "品位：官品未定。",
    "编制：判院四人。",
    "简称与别名：简称礼院。",
  ].join("\n"));
});

test("没有匹配辞典内容时返回空文本", () => {
  assert.equal(dictionaryEntryText({}), "");
});

test("出处里的词条名按原样解析，不做推断", () => {
  assert.equal(citationEntryTitle("《宋代官制辞典》第369页“布库”条"), "布库");
  assert.equal(citationEntryTitle('《宋代官制辞典》第369页"布库"条'), "布库");
  assert.equal(citationEntryTitle("《宋代官制辞典》第 125 页 “三司” 条"), "三司");
  assert.equal(citationEntryTitle("《宋会要·食货》52之33、34《布库》"), "");
  assert.equal(citationEntryTitle(""), "");
  assert.equal(citationEntryTitle(null), "");
});

test("有同名词条时直接使用，不读取来源词条", async () => {
  const { resolveEntityDictionary } = await import("./dictionary_entry.js");
  const direct = { text: "三司子司名。" };
  const resolved = resolveEntityDictionary({
    dictionary: { 勾院: direct },
    entityDictionarySources: { 549: [{ entries: [{ title: "别的" }] }] },
  }, { id: 549, title: "勾院" });
  assert.equal(resolved.entry, direct);
  assert.equal(resolved.via, null);
});

test("无同名词条时沿构建记录来源词条取原文并标明出处", async () => {
  const { resolveEntityDictionary, entityDictionaryOriginal } = await import("./dictionary_entry.js");
  const data = {
    dictionary: {},
    entityDictionarySources: {
      550: [{
        sourceEntry: "勾院",
        sourcePage: "135",
        entries: [{ id: 1067, title: "勾院", page: "135", origin: "开宝五年合并。", originalText: "三司子司名。\n职源与沿革：开宝五年合并。" }],
      }],
    },
  };
  const resolved = resolveEntityDictionary(data, { id: 550, title: "盐铁、户部勾院" });
  assert.deepEqual(resolved.via, { title: "勾院", page: "135" });
  assert.equal(resolved.entry.origin, "开宝五年合并。");
  const original = entityDictionaryOriginal(resolved);
  assert.match(original, /本实体无独立词条，见《宋代官制辞典》第135页“勾院”条/);
  assert.match(original, /开宝五年合并/);
});

test("来源记录未匹配到词条时不猜测，只保留来源标注", async () => {
  const { resolveEntityDictionary, entityDictionaryOriginal } = await import("./dictionary_entry.js");
  const resolved = resolveEntityDictionary({
    entityDictionarySources: { 7: [{ sourceEntry: "某条", sourcePage: "9", entries: [] }] },
  }, { id: 7, title: "某机构" });
  assert.equal(resolved.entry, null);
  assert.deepEqual(resolved.unmatchedSources, [{ title: "某条", page: "9" }]);
  assert.equal(entityDictionaryOriginal(resolved), "");
});

test("合写字段在原文中只出现一次，额外字段原样保留", async () => {
  const { dictionaryEntryText, mergedSectionNote } = await import("./dictionary_entry.js");
  const dictionary = {
    text: "官司名，隶三司。",
    origin: "参“勾院”条。",
    duty: "参“勾院”条。",
    mergedSections: { duty: { key: "职源与沿革、职掌", with: "origin" } },
    extraSections: [["reason", "说明。"]],
  };
  assert.equal(dictionaryEntryText(dictionary), [
    "官司名，隶三司。",
    "职源与沿革、职掌：参“勾院”条。",
    "reason：说明。",
  ].join("\n"));
  assert.equal(mergedSectionNote(dictionary, "duty"), "见“职源与沿革”栏（原文“职源与沿革、职掌”合写）。");
  assert.equal(mergedSectionNote(dictionary, "origin"), "");
});
