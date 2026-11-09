import { evidenceHighlightTerms } from "./evidence_highlight.js";
import { mentionNames } from "./dictionary_entry.js";

// 关系详情里的“依据段”：原文中字面点到关系另一端名称的整段（按原文换行分段，如正文、编制、别称各为一段），
// 只做名称匹配，
// 不做推断。名称沿用 mentionNames 的省称规则（去掉与所在词条相同的前缀等），另去掉“在京”“行在”
// 这类所在地前缀（“两税案”条把在京斗秤务写作“斗秤务”）。
const PLACE_PREFIX = /^(?:在京|行在)/;

export function relationMentionNames(title, sourceTitle = "") {
  const name = String(title || "").trim();
  if (!name) return [];
  const names = new Set(mentionNames(name, sourceTitle));
  const stripped = name.replace(PLACE_PREFIX, "");
  if (stripped !== name && stripped.length >= 2) names.add(stripped);
  return [...names];
}

export function basisParagraphs(text, names = []) {
  const terms = names.map((name) => String(name || "").trim()).filter(Boolean);
  if (!terms.length) return [];
  return String(text || "")
    .split("\n")
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph && !paragraph.startsWith("——") && terms.some((term) => paragraph.includes(term)));
}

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

// 时间点引文按该点的原始纪年选句，而不是把该点挂载的职责等全部引用上色。
export function timepointBasisHighlightTerms(text, point, quotations = [], { entityTitle = "", sourceTitle = "" } = {}) {
  const times = [point?.time, point?.raw_time].map(value => String(value || '').trim())
    .filter(value => value && !['未知', '未详', '不详', '宋代', '北宋', '南宋'].includes(value));
  const terms = [...new Set(times.flatMap(time => [time, time.replace(/^(?:北宋|南宋|宋朝)/, '')]).filter(Boolean))];
  return relationBasisHighlightTerms(text, terms, quotations)
    .filter(sentence => !entityTitle || sourceTitle === entityTitle || sentence.includes(entityTitle));
}
