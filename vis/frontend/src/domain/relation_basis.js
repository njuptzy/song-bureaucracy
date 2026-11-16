/**
 * @module relation_basis
 * 关系与时间点详情中的词条原文“依据段”筛选与精确引文句子高亮提取模块。
 * 严格基于字面名称（含合规省称与去所在地前缀）和引文分句匹配，不做推断扩写。
 */

import { evidenceHighlightTerms } from "./evidence_highlight.js";
import { mentionNames } from "./dictionary_entry.js";

// 关系详情里的“依据段”：原文中字面点到关系另一端名称的整段（按原文换行分段，如正文、编制、别称各为一段），
// 只做名称匹配，
// 不做推断。名称沿用 mentionNames 的省称规则（去掉与所在所在词条相同的前缀等），另去掉“在京”“行在”
// 这类所在地前缀（“两税案”条把在京斗秤务写作“斗秤务”）。
const PLACE_PREFIX = /^(?:在京|行在)/;

/**
 * 生成实体在来源词条中可能出现的名称与省称列表（含去除“在京”“行在”前缀的简称）。
 * @param {string} title - 目标实体名称
 * @param {string} [sourceTitle=""] - 所在来源词条标题（用于计算共同前缀省称）
 * @returns {string[]} 可用于字面匹配的候选名称数组
 */
export function relationMentionNames(title, sourceTitle = "") {
  const name = String(title || "").trim();
  if (!name) return [];
  const names = new Set(mentionNames(name, sourceTitle));
  const stripped = name.replace(PLACE_PREFIX, "");
  if (stripped !== name && stripped.length >= 2) names.add(stripped);
  return [...names];
}

/**
 * 从词条原文中筛选出字面包含任一候选名称的自然段（排除破折号出处行）。
 * @param {string} text - 词条完整原文文本
 * @param {string[]} [names=[]] - 待匹配的候选名称列表
 * @returns {string[]} 命中的原文自然段数组
 */
export function basisParagraphs(text, names = []) {
  const terms = names.map((name) => String(name || "").trim()).filter(Boolean);
  if (!terms.length) return [];
  return String(text || "")
    .split("\n")
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph && !paragraph.startsWith("——") && terms.some((term) => paragraph.includes(term)));
}

/**
 * 在关系记录自身的引文分句中提取同时出现在原文里且命中目标名称的高亮片段。
 * @param {string} text - 待高亮展示的词条原文
 * @param {string[]} [names=[]] - 关系对端实体的候选名称列表
 * @param {string[]} [quotations=[]] - 当前关系记录挂载的引文列表
 * @returns {string[]} 供原文精确高亮的句子片段数组
 */
// 摘录范围可以是整段，高亮范围必须独立：仅在选中记录的引文中找命中词的句子。
// 不因正文出现实体名就整段上色，也不把一条引文中的其他机构/年代一起高亮。
export function relationBasisHighlightTerms(text, names = [], quotations = []) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  const terms = names.map(name => String(name || '').trim()).filter(Boolean);
  if (!terms.length) return [];
  const sentences = quotations.flatMap(quotation => String(quotation || '').match(/[^。！？；\n]+[。！？；]?/g) || []);
  return evidenceHighlightTerms(sentences)
    .filter(sentence => normalized.includes(sentence) && terms.some(term => sentence.includes(term)));
}

/**
 * 提取时间点记录在原文中按原始纪年匹配的高亮句子片段（避免把同点挂载的无纪年泛论一并上色）。
 * @param {string} text - 待高亮展示的词条原文
 * @param {{time?: string, raw_time?: string}|null|undefined} point - 时间点对象
 * @param {string[]} [quotations=[]] - 该时间点关联的引文列表
 * @param {{entityTitle?: string, sourceTitle?: string}} [options={}] - 实体标题与来源词条标题过滤条件
 * @returns {string[]} 供原文精确高亮的句子片段数组
 */
// 时间点引文按该点的原始纪年选句，而不是把该点挂载的职责等全部引用上色。
export function timepointBasisHighlightTerms(text, point, quotations = [], { entityTitle = "", sourceTitle = "" } = {}) {
  const times = [point?.time, point?.raw_time].map(value => String(value || '').trim())
    .filter(value => value && !['未知', '未详', '不详', '宋代', '北宋', '南宋'].includes(value));
  const terms = [...new Set(times.flatMap(time => [time, time.replace(/^(?:北宋|南宋|宋朝)/, '')]).filter(Boolean))];
  return relationBasisHighlightTerms(text, terms, quotations)
    .filter(sentence => !entityTitle || sourceTitle === entityTitle || sentence.includes(entityTitle));
}
