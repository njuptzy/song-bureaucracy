import assert from "node:assert/strict";
import { test } from "node:test";
import { recordQuotations, quotationSourceTitles, quotationSources, dictionarySourceKey, locateQuotations, layeredSegments } from "../../src/domain/quote_locate.js";
import { linkedEvidenceSegments } from "../../src/utils/source_links.js";

const data = {
  citations: {
    T1: [
      { citation: "《宋代官制辞典》第83页“宰相”条", quotation: "宋初沿唐制，以同中书门下平章事为宰相之职。" },
      { citation: "《宋代官制辞典》第86页\"左相、右相\"条", quotation: "首相、次相可别称左相、右相。" },
      { citation: "《宋代官制辞典》第83页“宰相”条", quotation: "宋初沿唐制，以同中书门下平章事为宰相之职。" },
    ],
    T2: [],
  },
};

test("记载引文按证据键取出并去重，没有引用表记录时退回记载自带引文", () => {
  assert.deepEqual(recordQuotations(data, ["T1"]), ["宋初沿唐制，以同中书门下平章事为宰相之职。", "首相、次相可别称左相、右相。"]);
  assert.deepEqual(recordQuotations(data, ["T2"], "  自带引文。 "), ["自带引文。"]);
  assert.deepEqual(recordQuotations(data, ["T9"]), []);
});

test("从出处中取出所引词条名（兼容中英文引号）", () => {
  const titles = quotationSourceTitles(data, ["T1"]);
  assert.deepEqual(titles.get("宋初沿唐制，以同中书门下平章事为宰相之职。"), ["宰相"]);
  assert.deepEqual(titles.get("首相、次相可别称左相、右相。"), ["左相、右相"]);
});

test("同名词条按出处页码区分：两条“太官令”各自带页码，没有页码时只用词条名", () => {
  const homonyms = { citations: { T5: [
    { citation: '《宋代官制辞典》第289页"太官令"条', quotation: "崇宁二年二月殿中省尚食局太官局置五人。" },
    { citation: '《宋代官制辞典》第327页"太官令"条（职源与沿革字段）', quotation: "西晋改属光禄勋" },
    { citation: '《辞典》605页 "诸州"条', quotation: "诸州置。" },
    { citation: "某书“无页码”条", quotation: "无页码引文" },
  ] } };
  const sources = quotationSources(homonyms, ["T5"]);
  assert.deepEqual(sources.get("西晋改属光禄勋"), [{ title: "太官令", page: "327" }]);
  assert.deepEqual(sources.get("崇宁二年二月殿中省尚食局太官局置五人。"), [{ title: "太官令", page: "289" }]);
  assert.deepEqual(sources.get("诸州置。"), [{ title: "诸州", page: "605" }]);
  assert.deepEqual(sources.get("无页码引文"), [{ title: "无页码", page: "" }]);
  assert.equal(dictionarySourceKey("太官令", "327"), "太官令@327");
  assert.equal(dictionarySourceKey("太官令", ""), "太官令");
  assert.deepEqual(quotationSourceTitles(homonyms, ["T5"]).get("西晋改属光禄勋"), ["太官令"]);
});

test("逐字定位引文：整句命中给出原文下标，空白不参与比对但区间落在原字符上", () => {
  const text = "官称。②宋初沿唐制，以同中书门下\n平章事为宰相之职。其后改制。";
  const result = locateQuotations([text], ["宋初沿唐制，以同中书门下平章事为宰相之职。"]);
  assert.deepEqual(result.found, [0]);
  assert.deepEqual(result.missing, []);
  const [range] = result.ranges[0];
  assert.equal(text.slice(range.start, range.end), "宋初沿唐制，以同中书门下\n平章事为宰相之职");
});

test("整句不连续时按分句逐字标出；完全找不到的列入 missing，不静默", () => {
  const texts = ["无关段落。", "元丰改制，罢三司使。后置户部尚书。"];
  const result = locateQuotations(texts, ["元丰改制，罢三司使……后置户部尚书", "这句话原文没有"]);
  assert.deepEqual(result.found, [0]);
  assert.deepEqual(result.partial, [0]);
  assert.deepEqual(result.missing, [1]);
  assert.deepEqual(result.ranges[0], []);
  assert.deepEqual(result.ranges[1].map(({ start, end }) => texts[1].slice(start, end)), ["元丰改制，罢三司使", "后置户部尚书"]);
});

test("多条引文各自定位并保留序号，供详情栏切换", () => {
  const text = "甲事始置。乙事复置。";
  const result = locateQuotations([text], ["乙事复置。", "甲事始置。"]);
  assert.deepEqual(result.found, [0, 1]);
  assert.deepEqual(result.ranges[0].map(range => [range.quote, text.slice(range.start, range.end)]), [[0, "乙事复置"], [1, "甲事始置"]]);
});

test("名称高亮与引文定位叠加切分，文字原样拼回，古籍链接保留定位标记", () => {
  const text = "据《宋史》卷一六一，置三司使。";
  const quoteRanges = [{ start: 0, end: 10, quote: 0 }];
  const parts = layeredSegments(text, ["三司使"], quoteRanges);
  assert.equal(parts.map(part => part.text).join(""), text);
  assert.equal(parts.filter(part => part.located).map(part => part.text).join(""), "据《宋史》卷一六一，");
  assert.equal(parts.filter(part => part.highlighted).map(part => part.text).join(""), "三司使");
  const linked = linkedEvidenceSegments(parts);
  assert.equal(linked.map(part => part.text).join(""), text);
  assert.ok(linked.filter(part => part.reference).every(part => part.located && part.quote === 0));
});

test("兼容「某」条引号与全案变化附加引文（extraQuotes）解析出处与页码", () => {
  const extraQuotes = [
    { text: "咸平元年(998)五月五日始置有职事太庙宫闱令", source: "《宋代官制辞典》第303页「太庙宫闱令」条" },
  ];
  assert.deepEqual(
    recordQuotations({ citations: {} }, ["T4412"], "", extraQuotes),
    ["咸平元年(998)五月五日始置有职事太庙宫闱令"],
  );
  const sources = quotationSources({ citations: {} }, ["T4412"], extraQuotes);
  assert.deepEqual(
    sources.get("咸平元年(998)五月五日始置有职事太庙宫闱令"),
    [{ title: "太庙宫闱令", page: "303" }],
  );
});
