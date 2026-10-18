// 层级/编制画板左栏的统计：当前年份截面（未选年份时为全时段）中存续对象的类型与制度领域分布。
// 计数单位与总览一致：机构各计一次，官职按（机构, 官职）编制对计数，类型由 staff_role.js 的
// 共用证据规则判定（staffPairTypes）；制度领域按机构自身、编制对按所属机构的领域。

export const SUMMARY_KINDS = [
  { key: "institution", text: "机", label: "机构", fill: "#8b3a2e" },
  { key: "office", text: "官", label: "官", fill: "#3f5f7a" },
  { key: "clerk", text: "吏", label: "吏", fill: "#5d7a52" },
  { key: "unknown", text: "职", label: "官吏未定", fill: "#9a8b7a" },
];

export const SUMMARY_DOMAIN_COLORS = {
  中央机构: "#735632", 内廷机构: "#956e58", 路级机构: "#617864", 州县机构: "#697d87", 军队机构: "#89636b",
};

/**
 * entities: [{ id, type, category }]；entityIds: 截面中存续的实体 id（Set），null 表示全时段；
 * staffEdges: [{ org, official }]（截面内或全量）；pairTypes: staffPairTypes() 的结果；
 * collectiveIds: 统称实体（不计入）。
 */
export function summarizeLeftPanel({ entities = [], entityIds = null, staffEdges = [], pairTypes = new Map(), collectiveIds = new Set(), categoryOf = (entity) => entity.category || "未分类" }) {
  const byId = new Map(entities.map((entity) => [entity.id, entity]));
  const present = (id) => !collectiveIds.has(id) && (entityIds == null || entityIds.has(id));
  const kinds = new Map(SUMMARY_KINDS.map((kind) => [kind.key, 0]));
  const domains = new Map();
  const bump = (map, key) => map.set(key, (map.get(key) || 0) + 1);
  for (const entity of entities) {
    if (entity.type !== "机构" || !present(entity.id)) continue;
    bump(kinds, "institution");
    bump(domains, categoryOf(entity));
  }
  const counted = new Set();
  for (const edge of staffEdges) {
    const org = byId.get(edge.org), official = byId.get(edge.official);
    if (org?.type !== "机构" || official?.type !== "官职" || !present(org.id) || !present(official.id)) continue;
    const key = `${org.id}:${official.id}`;
    if (counted.has(key)) continue;
    counted.add(key);
    bump(kinds, pairTypes.get(key) || "unknown");
    bump(domains, categoryOf(org));
  }
  return {
    kinds: SUMMARY_KINDS.map((kind) => ({ ...kind, count: kinds.get(kind.key) || 0 })),
    domains: [...domains].map(([name, count]) => ({ name, count, fill: SUMMARY_DOMAIN_COLORS[name] || "#918069" }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh")),
  };
}
