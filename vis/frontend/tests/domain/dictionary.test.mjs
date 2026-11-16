import test, { test as test_4 } from "node:test";
import assert from "node:assert/strict";
import { collectiveDictionaryTitles, entityOriginalSections, citationEntryTitle, dictionaryEntryText, evidenceHighlightTerms, evidenceLineSegments, uniqueEvidenceCitations, evidenceReviewButtonLabel, evidenceReviewDictionaryHighlights, evidenceReviewKey, evidenceReviewQuotationHighlights, evidenceReviewSections, requestCachedEvidenceReview, requestEvidenceReview, relevanceSummary } from "../../src/domain/dictionary.js";

// ── collective_dictionary ──
await (async () => {
  test('北作坊只取明确所属统称，不混入相似名或其他实例',()=>{
    const data={entities:[{id:1,title:'南、北作坊'},{id:2,title:'东、西作坊'}],collectiveInstanceEdges:[{collective:1,instance:3},{collective:1,instance:3},{collective:2,instance:4}]};
    assert.deepEqual(collectiveDictionaryTitles(data,3),['南、北作坊']);
  });

  test('合写条开头未重复北作坊名称仍完整显示隶属句和独立页码',()=>{
    const entry={title:'南、北作坊',page:'404',text:'职局名。并在开封兴国坊。先后隶三司、提举在京诸司库务司。'};
    const blocks=entityOriginalSections({via:{title:'作坊'},sourceEntries:[{title:'作坊',page:'403',text:'分作坊为南作坊、北作坊。'}],collectiveEntries:[entry]},'北作坊');
    assert.ok(blocks.some(b=>b.text===entry.text));
    assert.ok(blocks.some(b=>b.source&&b.text.includes('第404页')&&b.text.includes('南、北作坊')));
  });

  test('已是主来源的统称条不重复追加',()=>{
    const entry={title:'南、北作坊',page:404,text:'先后隶三司。'};
    assert.equal(entityOriginalSections({entry,collectiveEntries:[entry]},'南、北作坊').filter(b=>b.text===entry.text).length,1);
  });
})();

// ── dictionary_entry ──
await (async () => {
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
    const { resolveEntityDictionary } = await import("../../src/domain/dictionary.js");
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
    const { resolveEntityDictionary, entityDictionaryOriginal } = await import("../../src/domain/dictionary.js");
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
    const { resolveEntityDictionary, entityDictionaryOriginal } = await import("../../src/domain/dictionary.js");
    const resolved = resolveEntityDictionary({
      entityDictionarySources: { 7: [{ sourceEntry: "某条", sourcePage: "9", entries: [] }] },
    }, { id: 7, title: "某机构" });
    assert.equal(resolved.entry, null);
    assert.deepEqual(resolved.unmatchedSources, [{ title: "某条", page: "9" }]);
    assert.equal(entityDictionaryOriginal(resolved), "");
  });

  test("合写字段在原文中只出现一次，额外字段原样保留", async () => {
    const { dictionaryEntryText, mergedSectionNote } = await import("../../src/domain/dictionary.js");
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
    const { sourceMentions, mentionNames } = await import("../../src/domain/dictionary.js");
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
    const { resolveEntityDictionary, entityDictionaryOriginal, withHeadword } = await import("../../src/domain/dictionary.js");
    assert.equal(withHeadword("药蜜库", "监当局名。隶三司百官案。"), "【药蜜库】监当局名。隶三司百官案。");
    assert.equal(withHeadword("药蜜库", ""), "");
    // 接口返回的条目以词头为键、条目本身不带 title。
    const data = { dictionary: { 药蜜库: { text: "监当局名。隶三司百官案。" } }, buildRecords: {} };
    const resolved = resolveEntityDictionary(data, { id: 1, title: "药蜜库" });
    assert.ok(entityDictionaryOriginal(resolved).startsWith("【药蜜库】监当局名"));
  });

  test('原文栏目顺序采用词条自身顺序，保留合写标题和非常规字段', async () => {
    const { entityOriginalSections } = await import('../../src/domain/dictionary.js');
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
    const { entityOriginalSections } = await import('../../src/domain/dictionary.js');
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
    const { sourceMentions, separateDutyComposition } = await import('../../src/domain/dictionary.js');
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
    const { crossReferencedTitles } = await import('../../src/domain/dictionary.js');
    assert.deepEqual(crossReferencedTitles(['北宋京师四大御花园之一。参“四园苑”条。', '详见“三司”条；又见“四园苑”条。'], '琼林苑'), ['四园苑', '三司']);
    assert.deepEqual(crossReferencedTitles(['参“琼林苑”条'], '琼林苑'), []);
  });

  test('互见：“据‘某’条”同样识别', async () => {
    const { crossReferencedTitles } = await import('../../src/domain/dictionary.js');
    assert.deepEqual(crossReferencedTitles(['据“在京斗秤务”条：吏额有都料、专知官'], '都料'), ['在京斗秤务']);
  });
})();

// ── evidence_highlight ──
await (async () => {
  test("关系逐字引文去重并优先匹配较长证据", () => {
    assert.deepEqual(evidenceHighlightTerms(["改隶太府寺", "改隶", "改隶太府寺"]), [
      "改隶太府寺",
      "改隶",
    ]);
  });

  test("原文只高亮关系证据片段且保留前后文本", () => {
    assert.deepEqual(
      evidenceLineSegments("先隶提举司，后改隶太府寺。", ["改隶太府寺"]),
      [
        { text: "先隶提举司，后", highlighted: false },
        { text: "改隶太府寺", highlighted: true },
        { text: "。", highlighted: false },
      ],
    );
  });
})();

// ── evidence_review ──
await (async () => {
  test("review key separates citation rows on one timepoint", () => {
    assert.notEqual(evidenceReviewKey(2, 3), evidenceReviewKey(2, 4));
  });

  test("supported result keeps each verbatim excerpt separate", () => {
    const sections = evidenceReviewSections({
      verdict: "supported",
      concise_quotations: ["甲", "乙"],
      reason: "两段共同支持。",
      suggestion: "无需修改。",
      checks: {
        event_type: { verdict: "supported", concise_quotations: ["置"], reason: "事件类型明确。", suggestion: "无需修改。" },
        time_type: { verdict: "supported", concise_quotations: ["年"], reason: "时间明确。", suggestion: "无需修改。" },
        lifecycle_effect: { verdict: "supported", concise_quotations: ["置"], reason: "存续明确。", suggestion: "无需修改。" },
      },
    });
    assert.deepEqual(sections.map((item) => item.label), [
      "核验结论：", "支持片段：", "支持片段：", "事件判断理由：", "事件修改建议：",
      "事件类型核验：", "事件类型相关片段：", "事件类型判断理由：", "事件类型修改建议：",
      "时间类型核验：", "时间类型相关片段：", "时间类型判断理由：", "时间类型修改建议：",
      "机构状态核验：", "机构状态相关片段：", "机构状态判断理由：", "机构状态修改建议：",
    ]);
    assert.equal(sections[0].reviewTone, "green");
    assert.equal(sections[1].reviewTone, "green");
  });

  test("all related verdicts highlight only exact excerpts inside the original quotation", () => {
    const result = {
      verdict: "supported",
      concise_quotations: ["甲司改隶乙司", "不在原文", "甲司改隶乙司"],
      checks: {
        event_type: { verdict: "supported", concise_quotations: ["改隶"] },
        time_type: { verdict: "supported", concise_quotations: ["某年"] },
        lifecycle_effect: { verdict: "supported", concise_quotations: ["改隶"] },
      },
    };
    assert.deepEqual(
      evidenceReviewQuotationHighlights(result, "某年，甲司改隶乙司。"),
      ["甲司改隶乙司", "改隶", "某年"],
    );
    assert.deepEqual(
      evidenceReviewQuotationHighlights({ ...result, verdict: "not_supported" }, "某年，甲司改隶乙司。"),
      ["甲司改隶乙司", "改隶", "某年"],
    );
    assert.deepEqual(
      evidenceReviewQuotationHighlights({ ...result, verdict: "contradicted" }, "某年，甲司改隶乙司。"),
      ["甲司改隶乙司", "改隶", "某年"],
    );
    assert.deepEqual(
      evidenceReviewQuotationHighlights({ ...result, verdict: "irrelevant" }, "某年，甲司改隶乙司。"),
      ["改隶", "某年"],
    );
  });

  test("dictionary highlights use model-selected semantic matches from dictionary original", () => {
    const original = "职源与沿革：南宋继续设置太常寺，但建炎三年至绍兴十年间不设主簿。";
    const result = {
      verdict: "supported",
      concise_quotations: ["南宋沿置，仅建炎三年至绍兴十年间省太常寺主簿不置"],
      dictionary_quotations: ["南宋继续设置太常寺，但建炎三年至绍兴十年间不设主簿", "不存在的片段"],
    };
    assert.deepEqual(
      evidenceReviewDictionaryHighlights(result, original),
      ["南宋继续设置太常寺，但建炎三年至绍兴十年间不设主簿"],
    );
  });

  test("evidence verdicts expose distinct severity and excerpt labels", () => {
    const insufficient = evidenceReviewSections({
      verdict: "not_supported", concise_quotations: ["只记甲司"], reason: "缺少改隶对象。", suggestion: "改为一般记载。",
    });
    assert.equal(insufficient[0].reviewTone, "amber");
    assert.equal(insufficient[1].label, "相关片段：");

    const contradicted = evidenceReviewSections({
      verdict: "contradicted", concise_quotations: ["仍隶甲司"], reason: "与改隶乙司冲突。", suggestion: "改为隶属变化。",
    });
    assert.equal(contradicted[0].reviewTone, "red");
    assert.equal(contradicted[1].label, "冲突片段：");

    const irrelevant = evidenceReviewSections({
      verdict: "irrelevant", concise_quotations: [], reason: "没有相关内容。", suggestion: "人工复核。",
    });
    assert.equal(irrelevant[0].reviewTone, "critical");
    assert.equal(irrelevant.length, 3);
  });

  test("runtime error is neutral rather than red evidence verdict", () => {
    const sections = evidenceReviewSections({ status: "error" });
    assert.equal(sections[0].reviewTone, "neutral");
    assert.match(sections[1].value, /重试/);
  });

  test("persistent review lookup restores a result without invoking model generation", async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = async () => new Response(JSON.stringify({
        verdict: "supported",
        concise_quotations: ["甲司改隶乙司"],
        reason: "支持。",
        suggestion: "无需修改。",
        checks: {
          event_type: { verdict: "supported", concise_quotations: ["改隶"], reason: "类型明确。", suggestion: "无需修改。" },
          time_type: { verdict: "supported", concise_quotations: ["某年"], reason: "明确。", suggestion: "无需修改。" },
          lifecycle_effect: { verdict: "supported", concise_quotations: ["改隶"], reason: "变化。", suggestion: "无需修改。" },
        },
        timepoint_id: 2,
        citation_row_id: 3,
        cached: true,
      }), { status: 200, headers: { "Content-Type": "application/json" } });
      const restored = await requestCachedEvidenceReview(2, 3);
      assert.equal(restored.cached, true);

      globalThis.fetch = async () => new Response("{}", { status: 404 });
      assert.equal(await requestCachedEvidenceReview(2, 4), null);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("旧版联合去重保留不同出处和不同校勘说明", () => {
    const rows = [
      {id:1,citation:"三司",quotation:"十月改名",note:""},
      {id:2,citation:"三司",quotation:"十月改名",note:""},
      {id:3,citation:"另一条",quotation:"十月改名",note:""},
      {id:4,citation:"三司",quotation:"十月改名",note:"存疑"},
    ];
    assert.deepEqual(uniqueEvidenceCitations(rows).map(row=>row.id),[1,3,4]);
  });

  test("共享核验按钮沿用旧版状态文案", () => {
    assert.equal(evidenceReviewButtonLabel(null),"引文核验");
    assert.equal(evidenceReviewButtonLabel({status:"loading"}),"核验中…");
    assert.equal(evidenceReviewButtonLabel({status:"error"}),"重试");
    assert.equal(evidenceReviewButtonLabel({verdict:"supported"}),"已核验");
  });

  test("关系引文先出现时去重仍保留时间点核验配对", () => {
    const rows = uniqueEvidenceCitations([
      {id:1842,citation:"三司",quotation:"十月改名",reviewTimepointId:null},
      {id:1816,citation:"三司",quotation:"十月改名",reviewTimepointId:791},
      {id:1840,citation:"三司",quotation:"十月改名",reviewTimepointId:806},
    ]);
    assert.equal(rows.length,1);
    assert.equal(rows[0].id,1816);
    assert.equal(rows[0].reviewTimepointId,791);
  });

  test("新事件核验请求使用独立接口和事件ID", async () => {
   const original=globalThis.fetch,calls=[];
   globalThis.fetch=async(url,options)=>{calls.push([url,options]);return {ok:true,status:200,json:async()=>({timeline_event_id:16397,citation_row_id:1842})};};
   try {
    await requestEvidenceReview(16397,1842,undefined,true);
    await requestCachedEvidenceReview(16397,1842,undefined,true);
    assert.equal(calls[0][0],'/api/timeline-evidence-review');
    assert.deepEqual(JSON.parse(calls[0][1].body),{timeline_event_id:16397,citation_row_id:1842});
    assert.match(calls[1][0],/timeline_event_id=16397/);
    assert.doesNotMatch(calls[1][0],/timepoint_id/);
   } finally {globalThis.fetch=original;}
  });

  test("字段改动后沿用旧结论时按钮提示重核改动字段", async () => {
    const { evidenceReviewButtonLabel } = await import("../../src/domain/dictionary.js");
    assert.equal(evidenceReviewButtonLabel({ verdict: "supported" }), "已核验");
    assert.equal(evidenceReviewButtonLabel({ verdict: "supported", partial: true }), "核验改动字段");
    assert.equal(evidenceReviewButtonLabel({ status: "loading" }), "核验中…");
    assert.equal(evidenceReviewButtonLabel(null), "引文核验");
  });
})();

// ── source_relevance ──
await (async () => {
  const test = test_4;
  test('flatten overlapping windows by source position and rank globally', async () => {
    const { rankedParagraphs } = await import('../../src/domain/dictionary.js');
    const a = { document_id: 'doc', passage_start: 100, paragraph_scores: [{start:0,end:2,text:'甲乙',score:.1},{start:2,end:4,text:'丙丁',score:.7}] };
    const b = { document_id: 'doc', passage_start: 102, paragraph_scores: [{start:0,end:2,text:'丙丁',score:.7},{start:2,end:4,text:'甲乙',score:.2}] };
    const item = { candidates: [a,b] };
    assert.deepEqual(rankedParagraphs(item).map(p => p.score), [.7,.2,.1]);
    assert.equal(relevanceSummary(item, 0).total, 3);
    assert.equal(relevanceSummary(item, 50).visible, 1);
  });
})();
