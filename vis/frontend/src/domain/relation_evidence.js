/**
 * 关系证据与判定依据组装模块：聚合关系自身的逐字引文、出处、端点时间点纪年与辞典页码（不以主体整条原文替代关系证据）。
 */
import { basisParagraphs, relationMentionNames, relationBasisHighlightTerms, timepointBasisHighlightTerms } from './relation_basis.js';
import { entityDictionaryOriginal } from './dictionary_entry.js';
import { relationshipSourceOriginal } from './relationship_source.js';
import { evidenceHighlightTerms } from './evidence_highlight.js';
import { uniqueEvidenceCitations } from './evidence_review.js';

/**
 * 按引用键列表去重提取逐字引文、文献出处与批注说明行。
 * @param {object} data 核心数据集
 * @param {string[]} keys 引用表查询键数组（如 `R12`、`T34`）
 * @param {string} [fallbackQuotation=''] 无独立引文时的兜底引文
 * @returns {object} 去重后的引文、出处与批注结构
 */
export function evidenceLinesForKeys(data, keys, fallbackQuotation = "") {
  const citations = uniqueEvidenceCitations((keys || []).flatMap(key => data.citations?.[key] || []));
  const uniqueValues = (field) => [...new Set(
    citations.map((item) => item[field]).filter(Boolean),
  )];
  const quotation = uniqueValues("quotation").join("；") || fallbackQuotation;
  const source = uniqueValues("citation").join("；");
  const note = uniqueValues("note").join("；");
  return {
    quotation: quotation || "当前记录没有可展示的逐字引文。",
    quotations: evidenceHighlightTerms([
      ...uniqueValues("quotation"),
      ...(fallbackQuotation ? [fallbackQuotation] : []),
    ]),
    source: source || "当前记录没有单列出处。",
    note: note || "无补充校勘说明。",
  };
}

/**
 * 组装画布选中层级/编制连线的完整关系证据核查载荷。
 * @param {object} target 连线两端实体、中转节点、关系 ID 列表与关系标签
 * @param {object} context 核心数据集、实体/时间点映射与当前年份上下文
 * @returns {object|null} 供详情与侧栏展示的关系依据载荷
 */
export function relationBasisPayload({ source: parent, target: child, via = null, relationIds, relationLabel, timeEvidence = null }, { data, entityMap, timepointRowById, timepointOwner, entityDictionary, year }) {
  if (!parent && !child) return null;
  const keys = relationIds.map((id) => `R${id}`);
  const parties = [parent, child, via].filter(Boolean);
  const pointIds = new Set();
  for (const row of data.timelineRelations || []) {
    if (!relationIds.some(id => String(id) === String(row.id))) continue;
    for (const pointId of [row.subject_id, row.object_id]) {
      if (pointId != null) pointIds.add(pointId);
    }
  }
  const quotationsFor = key => (data.citations?.[key] || []).map(citation => citation.quotation).filter(Boolean);
  const relationQuotations = keys.flatMap(quotationsFor);
  const highlightsFor = (text, sourceTitle = "") => [
    ...relationBasisHighlightTerms(text, parties.flatMap(entity => relationMentionNames(entity.title, sourceTitle)), relationQuotations),
    ...[...pointIds].flatMap(id => {
      const ownerId = timepointOwner(id);
      const entityTitle = (entityMap.get(ownerId) || entityMap.get(Number(ownerId)))?.title || "";
      return timepointBasisHighlightTerms(text, timepointRowById.get(id), quotationsFor(`T${id}`), { entityTitle, sourceTitle });
    }),
  ];
  const sourceEntries = [];
  const seen = new Set();
  for (const id of relationIds) {
    for (const record of data.relationshipSources?.[String(id)] || []) {
      for (const entry of record.entries || []) {
        const key = `${entry.id || ""}|${entry.title || ""}|${entry.page || ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        sourceEntries.push(entry);
      }
    }
  }
  const loaded = relationIds.every((id) => Object.prototype.hasOwnProperty.call(data.relationshipSources || {}, String(id)));
  // 出自 ownTitle 词条（或属于 ownEntity）的原文，依据段是点到其余各方名称的整段
  const paragraphsFor = (text, ownTitle, ownEntity = null) => basisParagraphs(text, parties
    .filter((entity) => entity !== ownEntity && entity.title !== ownTitle)
    .flatMap((entity) => relationMentionNames(entity.title, ownTitle)));
  const excerptHighlights = [];
  const excerpts = sourceEntries.map((entry) => {
    const text = String(entry.originalText || entry.text || "").trim();
    const own = parties.find((entity) => entity.title === entry.title) || null;
    const paragraphs = paragraphsFor(text, entry.title, own);
    excerptHighlights.push(...highlightsFor(text, entry.title));
    const page = entry.page == null || entry.page === "" ? "" : `第${entry.page}页`;
    return `${paragraphs.length ? paragraphs.join("\n") : text}\n——《宋代官制辞典》${page}“${entry.title || "未题名词条"}”条`;
  }).filter(Boolean);
  const excerptText = excerpts.length
    ? excerpts.join("\n\n")
    : loaded
      ? relationshipSourceOriginal(data, keys, { plain: true }).text
      : "正在读取该关系的来源词条原文…";
  const originalSection = (entity) => {
    if (!entity) return [];
    const resolved = entityDictionary(entity);
    const text = entityDictionaryOriginal(resolved);
    const highlights = text ? highlightsFor(text, resolved.via?.title || entity.title) : [];
    return [{
      label: `${entity.title}原文：`,
      value: text || "未匹配到辞典词条。",
      ...(highlights.length ? { highlightTerms: highlights, highlightStyle: "name" } : {}),
    }];
  };
  return {
    title: `${parent?.title || "未知"} → ${child?.title || "未知"}`,
    endpoints: parent && child ? [parent, child] : null,
    year: `${year}年截面`,
    yearBelowTitle: true,
    sections: [
      { label: "关系：", value: relationLabel },
      ...(timeEvidence ? [{ label: "纪年依据：", value: timeEvidence }] : []),
      { label: "依据原文：", value: excerptText, highlightTerms: excerptHighlights, highlightStyle: "name" },
      ...(excerpts.length || !loaded ? [] : [{ label: "出处：", value: evidenceLinesForKeys(data, keys).source }]),
      ...originalSection(parent),
      ...originalSection(child),
      ...originalSection(via),
    ],
  };
}
