import assert from "node:assert/strict";
import test from "node:test";

import { citationEntryTitle, dictionaryEntryText } from "../../src/domain/dictionary_entry.js";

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
  const { resolveEntityDictionary } = await import("../../src/domain/dictionary_entry.js");
  const direct = { text: "三司子司名。" };
  const resolved = resolveEntityDictionary({
    dictionary: { 勾院: direct },
    entityDictionarySources: { 549: [{ entries: [{ title: "别的" }] }] },
  }, { id: 549, title: "勾院" });
  // 直接使用同名词条的内容，并补上词头。
  assert.deepEqual(resolved.entry, { ...direct, title: "勾院" });
  assert.equal(resolved.via, null);
});

test("无同名词条时沿构建记录来源词条取原文并标明出处", async () => {
  const { resolveEntityDictionary, entityDictionaryOriginal } = await import("../../src/domain/dictionary_entry.js");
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
  const { resolveEntityDictionary, entityDictionaryOriginal } = await import("../../src/domain/dictionary_entry.js");
  const resolved = resolveEntityDictionary({
    entityDictionarySources: { 7: [{ sourceEntry: "某条", sourcePage: "9", entries: [] }] },
  }, { id: 7, title: "某机构" });
  assert.equal(resolved.entry, null);
  assert.deepEqual(resolved.unmatchedSources, [{ title: "某条", page: "9" }]);
  assert.equal(entityDictionaryOriginal(resolved), "");
});

test("合写字段在原文中只出现一次，额外字段原样保留", async () => {
  const { dictionaryEntryText, mergedSectionNote } = await import("../../src/domain/dictionary_entry.js");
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

test("来源词条只摘出提到本实体的句子，并按栏目归类", async () => {
  const { sourceMentions, mentionNames } = await import("../../src/domain/dictionary_entry.js");
  assert.deepEqual(mentionNames("三司都主辖支收司", "三司").slice(0, 2), ["三司都主辖支收司", "都主辖支收司"]);
  // 去掉与来源词条名相同的前缀，可短到 2 字。
  assert.ok(mentionNames("枢密院揭贴房", "枢密院兵房").includes("揭贴房"));
  // 被来源词条名本身包含的写法不算提及。
  assert.ok(!mentionNames("户部凭由司", "三部凭由司").includes("部凭由司"));
  const sansi = {
    text: "官署名。中央最高财政机构。",
    origin: "唐天祐三年三月，始有盐铁、度支、户部三司之名。",
    duty: "总掌全国财政收支之大计。",
    composition: "三司吏额一千多人。景德元年裁定897人：三部勾院一百人，都磨勘司三十四人，都主辖支收司二十三人，拘收司四十人。三司子司有：勾院、都磨勘司、都主辖支收司、拘收司等。",
  };
  const mentions = sourceMentions(sansi, "三司都主辖支收司");
  assert.deepEqual(mentions.origin, []);
  assert.deepEqual(mentions.duty, []);
  // 两处提及分属两句，各成一段；每段都是完整句子，不带省略号。
  assert.deepEqual(mentions.composition, [
    "景德元年裁定897人：三部勾院一百人，都磨勘司三十四人，都主辖支收司二十三人，拘收司四十人。",
    "三司子司有：勾院、都磨勘司、都主辖支收司、拘收司等。",
  ]);
  // 同一句内相邻的提及合并为一段，不重复摘录。
  const dense = sourceMentions({ composition: "甲都主辖支收司一，乙都主辖支收司二，丙。" }, "都主辖支收司");
  assert.deepEqual(dense.composition, ["甲都主辖支收司一，乙都主辖支收司二，丙。"]);
  // 整句摘录，不因句子长而截断。
  const long = `${"前文".repeat(40)}，都主辖支收司二十三人，${"后文".repeat(40)}。`;
  assert.deepEqual(sourceMentions({ composition: long }, "都主辖支收司").composition, [long]);
  const gouyuan = { origin: "①宋初，三部各置勾院。②开宝五年（972）十二月，盐铁、户部二勾院合并为盐铁、户部勾院，度支勾院仍为一院。③太平兴国五年，三部勾院合而为一。" };
  assert.deepEqual(sourceMentions(gouyuan, "盐铁、户部勾院").origin, ["②开宝五年（972）十二月，盐铁、户部二勾院合并为盐铁、户部勾院，度支勾院仍为一院。"]);
  // 去前缀至少保留 4 字：“部勾院”不能误中“《三部勾院》”。
  assert.deepEqual(sourceMentions({ duty: "纠察三司钱谷（《宋史·职官志》2《三部勾院》）。" }, "盐铁、户部勾院").duty, []);
});

test("单独显示辞典正文时补回词头", async () => {
  const { resolveEntityDictionary, entityDictionaryOriginal, withHeadword } = await import("../../src/domain/dictionary_entry.js");
  assert.equal(withHeadword("药蜜库", "监当局名。隶三司百官案。"), "【药蜜库】监当局名。隶三司百官案。");
  assert.equal(withHeadword("药蜜库", ""), "");
  // 接口返回的条目以词头为键、条目本身不带 title。
  const data = { dictionary: { 药蜜库: { text: "监当局名。隶三司百官案。" } }, buildRecords: {} };
  const resolved = resolveEntityDictionary(data, { id: 1, title: "药蜜库" });
  assert.ok(entityDictionaryOriginal(resolved).startsWith("【药蜜库】监当局名"));
});

test('原文栏目顺序采用词条自身顺序，保留合写标题和非常规字段', async () => {
  const { entityOriginalSections } = await import('../../src/domain/dictionary_entry.js');
  const entry = {
    title: '某官', page: 1, text: '官名。', origin: '旧映射不应重复出现。',
    orderedSections: [
      { label: '品位', text: '正五品。' },
      { label: '职掌、沿革', text: '掌某事，宋初设置。' },
      { label: '附考', text: '另见某书。' },
    ],
  };
  const sections = entityOriginalSections({ entry }, '某官');
  assert.deepEqual(sections.map(x => x.label), ['', '品位', '职掌、沿革', '附考', '出处']);
  assert.equal(sections[0].text, '官名。');
  assert.equal(dictionaryEntryText(entry), '官名。\n品位：正五品。\n职掌、沿革：掌某事，宋初设置。\n附考：另见某书。');
  assert.equal(sections.filter(x => x.text.includes('掌某事')).length, 1);
});

test('借用来源词条仍按来源栏目顺序摘句，不展示整条或补空栏目', async () => {
  const { entityOriginalSections } = await import('../../src/domain/dictionary_entry.js');
  const entry = { title: '三司', text: '机构名。', orderedSections: [
    { label: '编制', text: '三司使一人。主辖支收司掌某事。' },
    { label: '职掌', text: '机构总掌财政。' },
    { label: '附考', text: '主辖支收司后罢。' },
  ] };
  const sections = entityOriginalSections({ via: {}, sourceEntries: [entry] }, '三司主辖支收司');
  assert.deepEqual(sections.map(x => x.label), ['', '编制', '附考', '出处']);
  assert.equal(sections[1].text, '主辖支收司掌某事。');
  assert.equal(sections.some(x => x.text.includes('机构总掌')), false);
});

test("职掌内混入的明确编制标题不作为岗位职掌", async () => {
  const { sourceMentions, separateDutyComposition } = await import('../../src/domain/dictionary_entry.js');
  const entry = { title: '在京斗秤务', duty: '掌监制斗、秤。编制 设监斗秤务官二人。吏额有都料、专知官（《宋会要·职官》27之2）。' };
  const split = separateDutyComposition(entry);
  assert.equal(split.duty, '掌监制斗、秤。');
  assert.match(split.composition, /都料/);
  assert.deepEqual(sourceMentions(entry, '都料').duty, []);
  assert.equal(sourceMentions(entry, '都料').composition.length, 1);
  assert.match(entry.duty, /编制/);
  assert.equal(separateDutyComposition({ duty: '掌编制文书。' }).duty, '掌编制文书。');
});

test('互见：识别“参‘某’条”“见‘某’条”，排除本条', async () => {
  const { crossReferencedTitles } = await import('../../src/domain/dictionary_entry.js');
  assert.deepEqual(crossReferencedTitles(['北宋京师四大御花园之一。参“四园苑”条。', '详见“三司”条；又见“四园苑”条。'], '琼林苑'), ['四园苑', '三司']);
  assert.deepEqual(crossReferencedTitles(['参“琼林苑”条'], '琼林苑'), []);
});

test('互见：“据‘某’条”同样识别', async () => {
  const { crossReferencedTitles } = await import('../../src/domain/dictionary_entry.js');
  assert.deepEqual(crossReferencedTitles(['据“在京斗秤务”条：吏额有都料、专知官'], '都料'), ['在京斗秤务']);
});
