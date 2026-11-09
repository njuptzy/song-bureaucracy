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

// 名称匹配以外，当前关系及其端点时间的逐字引文也属于定位依据。
// 只保留能在这份原文找到的引文，不把其他时间点或模型意见混入。
export function relationBasisHighlightTerms(text, names = [], quotations = []) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim();
  return evidenceHighlightTerms([
    ...basisParagraphs(text, names),
    ...quotations,
  ]).filter(term => normalized.includes(term));
}
