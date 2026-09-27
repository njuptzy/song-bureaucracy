const ORIGINAL_SECTION_ORDER = [
  ["origin", "职源与沿革"],
  ["duty", "职掌"],
  ["rank", "品位"],
  ["composition", "编制"],
  ["aliases", "简称与别名"],
  ["children", "下级机构"],
  ["office", "衙署"],
];

const SECTION_LABEL = new Map(ORIGINAL_SECTION_ORDER);

// 合写字段（如“职源与沿革、职掌”）服务端会填进它覆盖的每一栏，并在 mergedSections
// 记下与哪一栏合写；原文只出现一次，标题写出合写的全部栏名。
export function dictionaryEntryText(dictionary = {}) {
  const parts = [];
  const head = String(dictionary.text || "").trim();
  if (head) parts.push(head);
  const merged = dictionary.mergedSections || {};
  for (const [key, label] of ORIGINAL_SECTION_ORDER) {
    const value = String(dictionary[key] || "").trim();
    if (!value || merged[key]) continue;
    const labels = [label, ...ORIGINAL_SECTION_ORDER
      .filter(([other]) => merged[other]?.with === key)
      .map(([, otherLabel]) => otherLabel)];
    parts.push(`${labels.join("、")}：${value}`);
  }
  for (const [name, value] of dictionary.extraSections || []) {
    if (String(value || "").trim()) parts.push(`${name}：${String(value).trim()}`);
  }
  return parts.join("\n");
}

// 某一栏是否与前面的栏合写：返回“见‘职源与沿革’栏（原文合写）”，否则为空。
export function mergedSectionNote(dictionary = {}, key) {
  const merged = dictionary.mergedSections?.[key];
  if (!merged) return "";
  return `见“${SECTION_LABEL.get(merged.with) || merged.with}”栏（原文“${merged.key}”合写）。`;
}

// 出处只解析明确写出的词条名，例如《宋代官制辞典》第369页“布库”条 → 布库；不据引文内容推断词条。
const CITATION_ENTRY = /第\s*(\d+)\s*页\s*[“"]([^”"]+)[”"]\s*条/;

export function citationEntryTitle(citation) {
  const match = CITATION_ENTRY.exec(String(citation || ""));
  return match ? match[2].trim() : "";
}

function pageLabel(page) {
  const text = String(page ?? "").trim();
  return text ? `第${text}页` : "";
}

// 实体的辞典词条：先按同名词条；没有同名词条时，只沿该实体 BuildRecords
// 精确匹配出的来源词条（服务端 entityDictionarySources），不按名称猜测。
export function resolveEntityDictionary(data = {}, entity = {}) {
  const direct = data.dictionary?.[entity?.title];
  if (direct) return { entry: direct, via: null, sourceEntries: [], unmatchedSources: [] };
  const records = data.entityDictionarySources?.[String(entity?.id)] || [];
  const sourceEntries = [];
  const seen = new Set();
  records.forEach((record) => (record.entries || []).forEach((entry) => {
    const key = `${entry.id ?? ""}|${entry.title ?? ""}|${entry.page ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    sourceEntries.push(entry);
  }));
  const unmatchedSources = records
    .filter((record) => !(record.entries || []).length && record.sourceEntry)
    .map((record) => ({ title: record.sourceEntry, page: record.sourcePage || "" }));
  const entry = sourceEntries[0] || null;
  return {
    entry,
    via: entry ? { title: entry.title || "", page: entry.page ?? "" } : null,
    sourceEntries,
    unmatchedSources,
  };
}

export function entrySourceLabel(entry = {}) {
  const page = pageLabel(entry.page);
  return `《宋代官制辞典》${page}“${entry.title || "未题名词条"}”条`;
}

// 详情面板“词条原文”：同名词条直接给原文；借来源词条时逐条标明出自哪一条。
export function entityDictionaryOriginal(resolved = {}) {
  if (!resolved.via) return resolved.entry ? dictionaryEntryText(resolved.entry) : "";
  return resolved.sourceEntries.map((entry) => {
    const text = String(entry.originalText || dictionaryEntryText(entry)).trim();
    return text ? `【本实体无独立词条，见${entrySourceLabel(entry)}】\n${text}` : "";
  }).filter(Boolean).join("\n\n");
}
