import test from "node:test";
import assert from "node:assert/strict";
import {
  buildPageGroups,
  collectActiveQuotes,
  compressDocumentSegments,
  connectorTone,
  extractFocusClaimIds,
  filterClaims,
  formatAuditMarkdown,
  formatDocPageSpan,
  groupDocumentParagraphs,
  matchActiveContext,
  orderDocuments,
  selectReaderPages,
} from "../../src/dictionary_verify/verify_model.js";

test("extractFocusClaimIds normalizes numeric and prefixed timepoint/relation ids", () => {
  assert.deepEqual(extractFocusClaimIds(null), []);
  assert.deepEqual(
    extractFocusClaimIds({
      timepointIds: [101, "T101", "202"],
      relationIds: [55, "R55"],
      claimIds: ["T303", "T101"],
    }),
    ["T303", "T101", "T202", "R55"],
  );
});

test("matchActiveContext maps chart event/relation focus to claims and linked docs", () => {
  const claims = [
    { claimId: "T10", linkedDocIds: ["D1", "D2"] },
    { claimId: "R20", linkedDocIds: ["D2", "D3"] },
    { claimId: "T30", linkedDocIds: ["D4"] },
  ];
  const matched = matchActiveContext(claims, { timepointIds: [10], relationIds: ["20"] });
  assert.deepEqual([...matched.activeClaimIds], ["T10", "R20"]);
  assert.deepEqual([...matched.activeDocIds], ["D1", "D2", "D3"]);
  assert.equal(matched.matchedClaims.length, 2);
});

test("orderDocuments supports summary-guided focus, source-guided page order, pinning, and force-visible mention", () => {
  const docs = [
    { docId: "D1", dictId: 1, tier: "primary", pageNum: 214, linkedClaimIds: ["T1"], unlinkedMentionCount: 0 },
    { docId: "D2", dictId: 2, tier: "evidence", pageNum: 105, linkedClaimIds: ["T1", "T2"], unlinkedMentionCount: 1 },
    { docId: "D3", dictId: 3, tier: "cross_ref", pageNum: 300, linkedClaimIds: [], unlinkedMentionCount: 0 },
    { docId: "D4", dictId: 4, tier: "mention", pageNum: 88, linkedClaimIds: ["T9"], unlinkedMentionCount: 2 },
  ];

  // Summary-guided floats D4 (even though mention is hidden by default) because activeDocIds includes it
  const summaryOrdered = orderDocuments(docs, {
    layout: "summary-guided",
    activeDocIds: ["D4"],
    visibleTiers: ["primary", "evidence", "cross_ref"],
  });
  assert.deepEqual(summaryOrdered.map((d) => d.docId), ["D4", "D1", "D2", "D3"]);

  // Pinning stays ahead of summary-guided hit
  const pinnedOrdered = orderDocuments(docs, {
    layout: "summary-guided",
    activeDocIds: ["D2"],
    pinnedDocIds: ["D3"],
    visibleTiers: ["primary", "evidence", "cross_ref"],
  });
  assert.deepEqual(pinnedOrdered.map((d) => d.docId), ["D3", "D2", "D1"]);

  // Source-guided sorts strictly by pageNum (excluding hidden mention)
  const pageOrdered = orderDocuments(docs, {
    layout: "source-guided",
    visibleTiers: ["primary", "evidence", "cross_ref"],
  });
  assert.deepEqual(pageOrdered.map((d) => d.docId), ["D2", "D1", "D3"]);

  // onlyUnlinked keeps docs with unlinked mentions plus force-visible active docs
  const unlinkedOnly = orderDocuments(docs, {
    layout: "summary-guided",
    activeDocIds: ["D1"],
    visibleTiers: ["primary", "evidence", "cross_ref", "mention"],
    onlyUnlinked: true,
  });
  assert.deepEqual(unlinkedOnly.map((d) => d.docId), ["D1", "D2", "D4"]);
});

test("compressDocumentSegments collapses irrelevant runs and marks multi-claim active matches", () => {
  const segments = [
    { segId: "s0", section: "正文", text: "无关句一", linkedClaimIds: [], mentionsEntity: false, unlinkedMention: false },
    { segId: "s1", section: "正文", text: "无关句二", linkedClaimIds: [], mentionsEntity: false, unlinkedMention: false },
    { segId: "s2", section: "正文", text: "元丰五年并入太常寺。", linkedClaimIds: ["T10"], mentionsEntity: true, unlinkedMention: false },
    { segId: "s3", section: "正文", text: "无关句三", linkedClaimIds: [], mentionsEntity: false, unlinkedMention: false },
    { segId: "s4", section: "正文", text: "无关句四", linkedClaimIds: [], mentionsEntity: false, unlinkedMention: false },
    { segId: "s5", section: "正文", text: "太常礼院亦掌礼乐。", linkedClaimIds: [], mentionsEntity: true, unlinkedMention: true },
  ];

  const compressed = compressDocumentSegments(segments, { activeClaimIds: ["T10"], expanded: false });
  assert.equal(compressed.length, 4);
  assert.equal(compressed[0].collapsed, true);
  assert.equal(compressed[0].count, 2);
  assert.equal(compressed[1].collapsed, false);
  assert.equal(compressed[1].isActiveMatch, true);
  assert.equal(compressed[2].collapsed, true);
  assert.equal(compressed[2].count, 2);
  assert.equal(compressed[3].segment.unlinkedMention, true);

  const expanded = compressDocumentSegments(segments, { activeClaimIds: ["T10"], expanded: true });
  assert.equal(expanded.length, 6);
  assert.equal(expanded[2].isActiveMatch, true);
});

test("connectorTone, filterClaims, and formatAuditMarkdown handle pending, conflict, and empty states", () => {
  const claims = [
    { claimId: "T1", kind: "timepoint", time: "宋初", event: "沿置", changeReviewStatus: "已归类", timeType: "bounded" },
    { claimId: "R2", kind: "relationship", relationType: "前后演变", peerTitle: "太常寺", hasConflict: true },
    { claimId: "T3", kind: "timepoint", time: "元丰五年", event: "并入太常寺", changeReviewStatus: "待核", timeType: "exact" },
  ];
  assert.equal(connectorTone(claims[0]), "pending");
  assert.equal(connectorTone(claims[1]), "conflict");
  assert.equal(connectorTone(claims[2]), "pending");
  assert.equal(connectorTone(claims[2], { status: "error" }), "conflict");

  assert.deepEqual(filterClaims(claims, { filter: "pending" }).map((c) => c.claimId), ["R2", "T3"]);
  assert.deepEqual(filterClaims(claims, { filter: "evolution" }).map((c) => c.claimId), ["R2"]);
  assert.deepEqual(filterClaims(claims, { searchText: "元丰" }).map((c) => c.claimId), ["T3"]);

  const emptyMd = formatAuditMarkdown({ id: 173, title: "太常礼院" }, claims, {});
  assert.match(emptyMd, /尚无人工标记记录/);
});

test("buildPageGroups deduplicates shared scanned pages while preserving hit priority and unpaged fallback", () => {
  const docs = [
    { docId: "D1", title: "太常礼院", imagePages: [105, 106], unlinkedMentionCount: 1 },
    { docId: "D2", title: "同判太常礼院", imagePages: [106], unlinkedMentionCount: 0 },
    { docId: "D3", title: "太常寺", imagePages: [297, 298], unlinkedMentionCount: 0 },
    { docId: "D4", title: "无页码词条", imagePages: [], unlinkedMentionCount: 0 },
  ];
  const { pages, unpagedDocs } = buildPageGroups(docs, { activeDocIds: ["D2"] });
  assert.deepEqual(pages.map((p) => p.page), [105, 106, 297, 298]);
  assert.deepEqual(pages[1].docs.map((d) => d.title), ["太常礼院", "同判太常礼院"]);
  assert.equal(pages[1].hasActiveHit, true);
  assert.equal(pages[0].hasActiveHit, false);
  assert.equal(unpagedDocs.length, 1);
  assert.equal(unpagedDocs[0].docId, "D4");
});

test("groupDocumentParagraphs merges consecutive segments of the same section into continuous prose", () => {
  const segments = [
    { section: "释义", text: "官司名。", linkedClaimIds: [], unlinkedMention: false },
    { section: "释义", text: "名义上隶太常寺。", linkedClaimIds: ["R1"], unlinkedMention: false },
    { section: "职源与沿革", text: "宋初沿置。", linkedClaimIds: ["T1"], unlinkedMention: false },
    { section: "职源与沿革", text: "元丰五年罢。", linkedClaimIds: [], unlinkedMention: true },
  ];
  const paragraphs = groupDocumentParagraphs(segments, { activeClaimIds: ["T1"] });
  assert.equal(paragraphs.length, 2);
  assert.equal(paragraphs[0].section, "释义");
  assert.equal(paragraphs[0].spans.length, 2);
  assert.equal(paragraphs[1].section, "职源与沿革");
  assert.equal(paragraphs[1].spans[0].isActiveMatch, true);
  assert.equal(paragraphs[1].spans[1].unlinkedMention, true);
});

test("selectReaderPages strictly narrows to active evidence pages when focused, and exposes all pages when showAll is true", () => {
  const docs = [
    { docId: "D1", dictId: 1, tier: "primary", title: "太常礼院", pageNum: 105, imagePages: [105, 106], linkedClaimIds: ["T1"] },
    { docId: "D2", dictId: 2, tier: "evidence", title: "太常寺", pageNum: 297, imagePages: [297, 298], linkedClaimIds: ["R1"] },
    { docId: "D3", dictId: 3, tier: "mention", title: "审官西院", pageNum: 112, imagePages: [112], linkedClaimIds: ["T9"] },
  ];

  // Focused on R1 -> ONLY 太常寺 (297, 298), NEVER 105/106
  const narrowed = selectReaderPages(docs, {
    activeDocIds: ["D2"],
    hasActiveFocus: true,
    showAll: false,
    scope: "core",
  });
  assert.equal(narrowed.focusFiltered, true);
  assert.deepEqual(narrowed.pages.map((p) => p.page), [297, 298]);
  assert.equal(narrowed.totalPageCount, 4);

  // Focused with empty hit -> returns 0 pages rather than silently showing unrelated pages
  const emptyHit = selectReaderPages(docs, {
    activeDocIds: [],
    hasActiveFocus: true,
    showAll: false,
    scope: "core",
  });
  assert.equal(emptyHit.focusFiltered, true);
  assert.deepEqual(emptyHit.pages, []);
  assert.equal(emptyHit.totalPageCount, 4);

  // showAll=true restores full core set
  const expanded = selectReaderPages(docs, {
    activeDocIds: ["D2"],
    hasActiveFocus: true,
    showAll: true,
    scope: "core",
  });
  assert.equal(expanded.focusFiltered, false);
  assert.deepEqual(expanded.pages.map((p) => p.page), [297, 298, 105, 106]);
  assert.equal(formatDocPageSpan({ imagePages: [299, 300] }), "第 299–300 页");
  assert.equal(formatDocPageSpan({ imagePages: [303] }), "第 303 页");
  assert.equal(formatDocPageSpan({ imagePages: [], page: "" }), "页码未录");
});

test("collectActiveQuotes prioritizes matched claim citations, appends focus quotes, and falls back to linked segments", () => {
  const fromClaims = collectActiveQuotes(
    [{ claimId: "T4258", citations: [{ quotation: "康定元年十一月收回部分职事。" }] }],
    { quotes: ["康定元年十一月收回部分职事。", "附带引文。"] },
    { segments: [{ text: "兜底句段。", linkedClaimIds: ["T4258"] }] },
    new Set(["T4258"]),
  );
  assert.deepEqual(fromClaims, ["康定元年十一月收回部分职事。", "附带引文。"]);

  const fallbackSeg = collectActiveQuotes(
    [{ claimId: "T1", citations: [] }],
    null,
    { segments: [{ text: "命中句段。", linkedClaimIds: ["T1"] }, { text: "未命中。", linkedClaimIds: ["T2"] }] },
    new Set(["T1"]),
  );
  assert.deepEqual(fallbackSeg, ["命中句段。"]);
});
