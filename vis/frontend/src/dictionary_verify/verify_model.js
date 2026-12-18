/**
 * SVS 多词条空间对读核验纯逻辑模块：负责左栏断言筛选、Summary-Guided / Source-Guided 空间排布、
 * 无关句段压缩、连线语义配色与核查笔记导出。
 */

export const TIER_ORDER = {
  primary: 0,
  evidence: 1,
  cross_ref: 2,
  mention: 3,
};

export const TIME_TYPE_LABELS = {
  exact: "精确",
  range: "区间",
  bounded: "推算/界限",
  pre_song: "宋前源流",
  undated: "未载时间",
  unresolved: "未解析",
};

export const DUTY_STATE_LABELS = {
  full: "正常行职",
  residual: "仅存残职",
  none: "名存实废",
  added: "新增职事",
};

/**
 * 筛选左栏原子沿革核验条目。
 * @param {Array<object>} claims 全部原子断言（时间点 + 关系）
 * @param {{ filter?: string, searchText?: string }} [options]
 * @returns {Array<object>}
 */
export function filterClaims(claims = [], { filter = "all", searchText = "" } = {}) {
  const q = String(searchText || "").trim().toLowerCase();
  return claims.filter((claim) => {
    if (filter === "pending") {
      if (claim.changeReviewStatus !== "待核" && !claim.hasConflict) return false;
    } else if (filter === "timepoint") {
      if (claim.kind !== "timepoint") return false;
    } else if (filter === "evolution") {
      if (claim.kind !== "relationship" || !["前后演变", "兼管"].includes(claim.relationType)) return false;
    } else if (filter === "structure") {
      if (claim.kind !== "relationship" || !["上下级机构", "编制隶属"].includes(claim.relationType)) return false;
    }
    if (!q) return true;
    const hay = [
      claim.claimId,
      claim.time,
      claim.event,
      claim.changeGroup,
      claim.changeType,
      claim.relationType,
      claim.peerTitle,
      ...(claim.citations || []).map((c) => c.quotation),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
}

/**
 * 从主画布（沿革图事件焦点或层级图选中事实）提取对应的原子断言 ID 列表（如 `T123`、`R456`）。
 * @param {{ timepointIds?: Array<number|string>, relationIds?: Array<number|string>, claimIds?: Array<string> }|null} focus
 * @returns {string[]}
 */
export function extractFocusClaimIds(focus = null) {
  if (!focus || typeof focus !== "object") return [];
  const ids = [];
  const push = (id) => {
    if (id && !ids.includes(id)) ids.push(id);
  };
  for (const cid of focus.claimIds || []) {
    const clean = String(cid || "").trim();
    if (clean) push(clean);
  }
  for (const tid of focus.timepointIds || []) {
    const raw = String(tid ?? "").trim();
    if (!raw) continue;
    push(raw.startsWith("T") ? raw : `T${raw}`);
  }
  for (const rid of focus.relationIds || []) {
    const raw = String(rid ?? "").trim();
    if (!raw) continue;
    push(raw.startsWith("R") ? raw : `R${raw}`);
  }
  for (const daid of focus.dutyAssignmentIds || []) {
    const raw = String(daid ?? "").trim();
    if (!raw) continue;
    push(raw.startsWith("DA") ? raw : `DA${raw}`);
  }
  return ids;
}

/**
 * 将画布当前选中的事件/关系焦点匹配到 `/api/dictionary/verify/<id>` 返回的断言与辞典词条集合。
 * @param {Array<object>} claims 后端返回的原子断言列表
 * @param {{ timepointIds?: Array<number|string>, relationIds?: Array<number|string>, claimIds?: Array<string> }|null} focus
 * @returns {{ activeClaimIds: Set<string>, activeDocIds: Set<string>, matchedClaims: Array<object> }}
 */
export function matchActiveContext(claims = [], focus = null, documents = []) {
  const focusIds = new Set(extractFocusClaimIds(focus));
  const focusDictIds = new Set((focus?.dictEntryIds || []).map(Number).filter(Number.isSafeInteger));
  if (!focusIds.size && !focusDictIds.size) {
    return { activeClaimIds: new Set(), activeDocIds: new Set(), matchedClaims: [] };
  }
  const matchedClaims = focusIds.size ? claims.filter((claim) => focusIds.has(claim.claimId)) : [];
  const activeClaimIds = new Set(matchedClaims.map((claim) => claim.claimId));
  const activeDocIds = new Set();
  for (const claim of matchedClaims) {
    for (const docId of claim.linkedDocIds || []) {
      activeDocIds.add(docId);
    }
  }
  if (focusDictIds.size && Array.isArray(documents)) {
    for (const doc of documents) {
      if (focusDictIds.has(Number(doc.dictId))) activeDocIds.add(doc.docId);
    }
  }
  return { activeClaimIds, activeDocIds, matchedClaims };
}

/**
 * 按 SVS 空间策略排序右侧辞典词条卡片。
 * - `summary-guided`：支撑当前选中沿革条目或图上事件/关系的词条自动聚拢置顶，其次按置顶/层级/关联度排序；
 * - `source-guided`：严格按《宋代官制辞典》真实页码顺序并排（置顶卡片仍优先）。
 * @param {Array<object>} documents 召回的辞典词条列表
 * @param {{
 *   layout?: 'summary-guided'|'source-guided'|'custom',
 *   activeClaim?: object|null,
 *   activeDocIds?: Set<string>|Array<string>,
 *   visibleTiers?: Set<string>|Array<string>,
 *   onlyUnlinked?: boolean,
 *   pinnedDocIds?: Set<string>|Array<string>,
 *   customOrder?: Array<string>,
 * }} [options]
 * @returns {Array<object>}
 */
export function orderDocuments(
  documents = [],
  {
    layout = "summary-guided",
    activeClaim = null,
    activeDocIds = [],
    visibleTiers = ["primary", "evidence", "cross_ref"],
    onlyUnlinked = false,
    pinnedDocIds = [],
    customOrder = [],
  } = {},
) {
  const tierSet = visibleTiers instanceof Set ? visibleTiers : new Set(visibleTiers);
  const pinnedSet = pinnedDocIds instanceof Set ? pinnedDocIds : new Set(pinnedDocIds);
  const activeLinked = new Set([
    ...(activeClaim?.linkedDocIds || []),
    ...(activeDocIds instanceof Set ? [...activeDocIds] : activeDocIds || []),
  ]);
  const customRank = new Map(customOrder.map((id, idx) => [id, idx]));

  const filtered = documents.filter((doc) => {
    // 若当前选中条目明确链接到该词条（哪怕属于 mention），始终保留可见以保证溯源不断线
    const forceVisible = activeLinked.has(doc.docId) || pinnedSet.has(doc.docId);
    if (!forceVisible && !tierSet.has(doc.tier)) return false;
    if (onlyUnlinked && !forceVisible && !(doc.unlinkedMentionCount > 0)) return false;
    return true;
  });

  return [...filtered].sort((a, b) => {
    const aPin = pinnedSet.has(a.docId) ? 0 : 1;
    const bPin = pinnedSet.has(b.docId) ? 0 : 1;
    if (aPin !== bPin) return aPin - bPin;

    if (customRank.size > 0 && layout === "custom") {
      const ra = customRank.has(a.docId) ? customRank.get(a.docId) : 999999;
      const rb = customRank.has(b.docId) ? customRank.get(b.docId) : 999999;
      if (ra !== rb) return ra - rb;
    }

    if (layout === "source-guided") {
      const pa = a.pageNum ?? 999999;
      const pb = b.pageNum ?? 999999;
      return pa - pb || (TIER_ORDER[a.tier] ?? 9) - (TIER_ORDER[b.tier] ?? 9) || a.dictId - b.dictId;
    }

    // summary-guided
    const aHit = activeLinked.has(a.docId) ? 0 : 1;
    const bHit = activeLinked.has(b.docId) ? 0 : 1;
    if (aHit !== bHit) return aHit - bHit;
    const aTier = TIER_ORDER[a.tier] ?? 9;
    const bTier = TIER_ORDER[b.tier] ?? 9;
    if (aTier !== bTier) return aTier - bTier;
    const linkDiff = (b.linkedClaimIds?.length || 0) - (a.linkedClaimIds?.length || 0);
    if (linkDiff !== 0) return linkDiff;
    return (a.pageNum ?? 999999) - (b.pageNum ?? 999999) || a.dictId - b.dictId;
  });
}

/**
 * 计算左栏断言到右侧词条卡片之间的溯源连线语义级别。
 * @param {object} claim
 * @param {{ status?: 'ok'|'error', note?: string }|null} [verdict]
 * @returns {'conflict'|'pending'|'support'}
 */
export function connectorTone(claim, verdict = null) {
  if (verdict?.status === "error" || claim?.hasConflict) return "conflict";
  if (
    claim?.changeReviewStatus === "待核" ||
    claim?.timeType === "bounded" ||
    claim?.timeType === "undated" ||
    claim?.timeType === "unresolved" ||
    (claim?.modelUncertains?.length || 0) > 0
  ) {
    return "pending";
  }
  return "support";
}

/**
 * SVS 上下文压缩：未展开全文时，仅保留命中当前选中断言集合、命中任意断言或含「疑似漏抽」的句段，
 * 将连续无关句段折叠为 `{ collapsed: true, count, sections }` 占位块。
 * @param {Array<object>} segments 词条句段列表
 * @param {{ activeClaimId?: string|null, activeClaimIds?: Set<string>|Array<string>, expanded?: boolean }} [options]
 * @returns {Array<object>}
 */
export function compressDocumentSegments(
  segments = [],
  { activeClaimId = null, activeClaimIds = [], expanded = false } = {},
) {
  const activeSet = new Set([
    ...(activeClaimId ? [activeClaimId] : []),
    ...(activeClaimIds instanceof Set ? [...activeClaimIds] : activeClaimIds || []),
  ]);
  const matchesActive = (seg) =>
    activeSet.size > 0 && (seg.linkedClaimIds || []).some((cid) => activeSet.has(cid));

  if (expanded || segments.length <= 4) {
    return segments.map((seg) => ({
      collapsed: false,
      segment: seg,
      isActiveMatch: matchesActive(seg),
    }));
  }
  const keepFlags = segments.map((seg) => {
    const linked = seg.linkedClaimIds || [];
    return Boolean(
      matchesActive(seg) ||
      linked.length > 0 ||
      seg.unlinkedMention ||
      seg.mentionsEntity,
    );
  });
  // 若全文没有命中任何关键句，保留前 3 句以免卡片为空
  if (!keepFlags.some(Boolean)) {
    for (let i = 0; i < Math.min(3, keepFlags.length); i += 1) keepFlags[i] = true;
  }

  const out = [];
  let hiddenRun = [];
  const flushHidden = () => {
    if (!hiddenRun.length) return;
    if (hiddenRun.length === 1) {
      out.push({ collapsed: false, segment: hiddenRun[0], isActiveMatch: false });
    } else {
      out.push({
        collapsed: true,
        count: hiddenRun.length,
        sections: [...new Set(hiddenRun.map((s) => s.section))],
      });
    }
    hiddenRun = [];
  };

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (keepFlags[i]) {
      flushHidden();
      out.push({
        collapsed: false,
        segment: seg,
        isActiveMatch: matchesActive(seg),
      });
    } else {
      hiddenRun.push(seg);
    }
  }
  flushHidden();
  return out;
}

/**
 * 将排序后的辞典词条按《宋代官制辞典》原书页码去重归并：
 * 同一扫描页被多个相关词条共享时只渲染一张原书页图，并保留该页收录的全部相关词条与命中状态。
 * @param {Array<object>} orderedDocuments 已按优先级排好序的词条列表
 * @param {{ activeDocIds?: Set<string>|Array<string> }} [options]
 * @returns {{ pages: Array<{ page: number, docs: Array<object>, hasActiveHit: boolean, hasUnlinked: boolean }>, unpagedDocs: Array<object> }}
 */
export function buildPageGroups(orderedDocuments = [], { activeDocIds = [] } = {}) {
  const activeSet = activeDocIds instanceof Set ? activeDocIds : new Set(activeDocIds || []);
  const byPage = new Map();
  const pageOrder = [];
  const unpagedDocs = [];

  for (const doc of orderedDocuments) {
    const pages = Array.isArray(doc.imagePages) ? doc.imagePages.filter((p) => Number.isFinite(Number(p))) : [];
    if (!pages.length) {
      unpagedDocs.push(doc);
      continue;
    }
    const isHit = activeSet.has(doc.docId);
    const hasUnlinked = (doc.unlinkedMentionCount || 0) > 0;
    for (const rawPage of pages) {
      const page = Number(rawPage);
      let group = byPage.get(page);
      if (!group) {
        group = { page, docs: [], hasActiveHit: false, hasUnlinked: false };
        byPage.set(page, group);
        pageOrder.push(page);
      }
      if (!group.docs.some((d) => d.docId === doc.docId)) {
        group.docs.push(doc);
      }
      if (isHit) group.hasActiveHit = true;
      if (hasUnlinked) group.hasUnlinked = true;
    }
  }

  return {
    pages: pageOrder.map((page) => byPage.get(page)),
    unpagedDocs,
  };
}

/**
 * 格式化单个辞典词条的页码跨度标签（如 `[299, 300]` → `"第 299–300 页"`，`[303]` → `"第 303 页"`）。
 * @param {object} doc 辞典词条对象
 * @returns {string}
 */
export function formatDocPageSpan(doc = null) {
  const pages = Array.isArray(doc?.imagePages)
    ? [...new Set(doc.imagePages.map(Number).filter(Number.isFinite))].sort((a, b) => a - b)
    : [];
  if (pages.length > 1) return `第 ${pages[0]}–${pages[pages.length - 1]} 页`;
  if (pages.length === 1) return `第 ${pages[0]} 页`;
  return doc?.page ? `第 ${doc.page} 页` : "页码未录";
}

/**
 * 根据当前是否处于「点击事件/关系/全案变化聚焦态」，决定右侧辞典对读按词条聚焦展示哪些词条（同一词条跨页自动合并）。
 * @param {Array<object>} documents 实体召回的全部词条
 * @param {{
 *   activeDocIds?: Set<string>|Array<string>,
 *   hasActiveFocus?: boolean,
 *   showAll?: boolean,
 *   scope?: 'core'|'all',
 * }} [options]
 * @returns {{
 *   focusFiltered: boolean,
 *   documents: Array<object>,
 *   totalDocCount: number,
 *   pages: Array<{ page: number, docs: Array<object>, hasActiveHit: boolean, hasUnlinked: boolean }>,
 *   unpagedDocs: Array<object>,
 *   totalPageCount: number,
 * }}
 */
export function selectReaderPages(
  documents = [],
  { activeDocIds = [], hasActiveFocus = false, showAll = false, scope = "core" } = {},
) {
  const activeSet = activeDocIds instanceof Set ? activeDocIds : new Set(activeDocIds || []);
  const visibleTiers =
    scope === "all"
      ? ["primary", "evidence", "cross_ref", "mention"]
      : ["primary", "evidence", "cross_ref"];
  const allOrdered = orderDocuments(documents, {
    layout: "summary-guided",
    activeDocIds: activeSet,
    visibleTiers,
  });
  const allGrouped = buildPageGroups(allOrdered, { activeDocIds: activeSet });

  const focusFiltered = Boolean(hasActiveFocus && !showAll);
  if (!focusFiltered) {
    return {
      focusFiltered: false,
      documents: allOrdered,
      totalDocCount: allOrdered.length,
      pages: allGrouped.pages,
      unpagedDocs: allGrouped.unpagedDocs,
      totalPageCount: allGrouped.pages.length,
    };
  }

  // 严格只保留命中当前所选事件/关系/全案变化的辞典词条（跨 tier 也保留），不再把无关词条混进来
  const hitDocs = orderDocuments(
    documents.filter((doc) => activeSet.has(doc.docId)),
    {
      layout: "summary-guided",
      activeDocIds: activeSet,
      visibleTiers: ["primary", "evidence", "cross_ref", "mention"],
    },
  );
  const hitGrouped = buildPageGroups(hitDocs, { activeDocIds: activeSet });
  return {
    focusFiltered: true,
    documents: hitDocs,
    totalDocCount: allOrdered.length,
    pages: hitGrouped.pages,
    unpagedDocs: hitGrouped.unpagedDocs,
    totalPageCount: allGrouped.pages.length,
  };
}

/**
 * 将单个辞典词条的句段按原书栏目（释义 / 职源与沿革 / 职掌 / 编制等）重新拼回连贯整段，
 * 不切碎句子、不重复段头，仅保留行内高亮状态供荧光笔标亮。
 * @param {Array<object>} segments 词条句段列表
 * @param {{ activeClaimIds?: Set<string>|Array<string> }} [options]
 * @returns {Array<{ section: string, spans: Array<{ text: string, isActiveMatch: boolean, unlinkedMention: boolean }> }>}
 */
export function groupDocumentParagraphs(segments = [], { activeClaimIds = [] } = {}) {
  const activeSet = activeClaimIds instanceof Set ? activeClaimIds : new Set(activeClaimIds || []);
  const paragraphs = [];
  for (const seg of segments) {
    const section = seg.section || "正文";
    const span = {
      text: seg.text || "",
      isActiveMatch: activeSet.size > 0 && (seg.linkedClaimIds || []).some((cid) => activeSet.has(cid)),
      unlinkedMention: Boolean(seg.unlinkedMention),
    };
    const last = paragraphs[paragraphs.length - 1];
    if (last && last.section === section) {
      last.spans.push(span);
    } else {
      paragraphs.push({ section, spans: [span] });
    }
  }
  return paragraphs;
}

/**
 * 汇总当前选中焦点需要在扫描页上划出的逐字引文列表（优先采用匹配断言的 verbatim 引文，其次补充焦点附带引文与命中句段）。
 * @param {Array<object>} matchedClaims
 * @param {object|null} activeFocus
 * @param {object|null} currentDoc
 * @param {Set<string>|Array<string>} activeClaimIds
 * @returns {string[]}
 */
export function collectActiveQuotes(matchedClaims = [], activeFocus = null, currentDoc = null, activeClaimIds = []) {
  const quotes = [];
  const push = (text) => {
    const clean = String(text || "").trim();
    if (clean && !quotes.includes(clean)) quotes.push(clean);
  };
  for (const claim of matchedClaims || []) {
    for (const cit of claim?.citations || []) {
      push(cit?.quotation);
    }
  }
  for (const q of activeFocus?.quotes || []) {
    if (typeof q === "string") push(q);
    else push(q?.text || q?.quotation);
  }
  if (!quotes.length && currentDoc) {
    const activeSet = activeClaimIds instanceof Set ? activeClaimIds : new Set(activeClaimIds || []);
    if (activeSet.size > 0) {
      for (const seg of currentDoc.segments || []) {
        if ((seg.linkedClaimIds || []).some((cid) => activeSet.has(cid))) {
          push(seg.text);
        }
      }
    }
  }
  return quotes;
}

/**
 * 生成可供复制或下载的 Markdown 核查笔记。
 * @param {object} entity
 * @param {Array<object>} claims
 * @param {Record<string, { status?: string, note?: string }>} verdicts
 * @returns {string}
 */
export function formatAuditMarkdown(entity, claims = [], verdicts = {}) {
  const lines = [`# ${entity?.title || "机构"}（E${entity?.id ?? ""}）辞典空间对读核查记录\n`];
  const entries = claims
    .map((claim) => ({ claim, v: verdicts[claim.claimId] }))
    .filter(({ v }) => v && (v.status || (v.note && v.note.trim())));
  if (!entries.length) {
    lines.push("（尚无人工标记记录）");
    return lines.join("\n");
  }
  const okCount = entries.filter(({ v }) => v.status === "ok").length;
  const errCount = entries.filter(({ v }) => v.status === "error").length;
  lines.push(`- 已标记：共 ${entries.length} 条（确认正确 ${okCount} 条 / 标记有误 ${errCount} 条）\n`);
  for (const { claim, v } of entries) {
    const badge = v.status === "error" ? "[有误]" : v.status === "ok" ? "[正确]" : "[备注]";
    const cls = [claim.changeReviewStatus, claim.changeGroup, claim.changeType].filter(Boolean).join("｜") || claim.relationType || claim.eventType;
    lines.push(`- ${badge} \`${claim.claimId}\` ${claim.time || "时间未载"} · ${claim.event}（${cls}）`);
    if (v.note && v.note.trim()) {
      lines.push(`  - 意见：${v.note.trim()}`);
    }
  }
  return lines.join("\n");
}
