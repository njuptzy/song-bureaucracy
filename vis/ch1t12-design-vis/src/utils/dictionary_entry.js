const ORIGINAL_SECTION_ORDER = [
  ["origin", "职源与沿革"],
  ["duty", "职掌"],
  ["rank", "品位"],
  ["composition", "编制"],
  ["aliases", "简称与别名"],
  ["children", "下级机构"],
  ["office", "衙署"],
];

export function dictionaryEntryText(dictionary = {}) {
  const parts = [];
  const head = String(dictionary.text || "").trim();
  if (head) parts.push(head);
  for (const [key, label] of ORIGINAL_SECTION_ORDER) {
    const value = String(dictionary[key] || "").trim();
    if (value) parts.push(`${label}：${value}`);
  }
  return parts.join("\n");
}

// 出处只解析明确写出的词条名，例如《宋代官制辞典》第369页“布库”条 → 布库；不据引文内容推断词条。
const CITATION_ENTRY = /第\s*(\d+)\s*页\s*[“"]([^”"]+)[”"]\s*条/;

export function citationEntryTitle(citation) {
  const match = CITATION_ENTRY.exec(String(citation || ""));
  return match ? match[2].trim() : "";
}
