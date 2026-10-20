import { timepointMoment } from "./snapshot.js";

// 官职角色的证据规则：总览（TimeScape）与主界面左栏统计共用，保证“官 / 吏 / 官吏未定”口径一致。

export function evidenceRole(texts, institutional = false) {
  // These are evidence phrases, never a list of favoured entity names. Keep the
  // matching quotation so the UI can explain an approximate display priority.
  const rules = institutional ? [
    ["head", 0.95, /(?:^|[。；])(?:本[司省寺监局院]?[，。]?|其)?(?:总领|总掌|统管|总辖|统领)(?:天下|全国|诸|各)/],
    ["specialist", 0.65, /(?:^|[。；])(?:本[司省寺监局院]?[，。]?|其)?(?:专掌|专管|专司)/],
  ] : [
    ["chief_clerk", 0.85, /吏人中地位最高|吏(?:员|人)之首|吏首|吏长/],
    ["deputy", 0.8, /副长官|副贰|佐贰|贰官/],
    ["head", 0.95, /^(?:最高|正)?长官$|(?:为|任|系|是)[^，。；]{0,12}(?:最高|正)?长官|(?:^|[，。；])(?:总领|总掌|统领|总辖)/],
    ["specialist", 0.65, /技术官|专掌|专管|专司/],
  ];
  for (const [role, score, pattern] of rules) {
    const evidence = texts.find(text => pattern.test(text));
    if (evidence) return { role, score, roleEvidence: evidence };
  }
  const clerk = texts.find(text => /(?:吏员|公吏|胥吏|人吏|书吏|吏额|^吏$)/.test(text));
  if (!institutional && clerk) return { role: "clerk", score: 0.5, roleEvidence: clerk };
  const officer = texts.find(text => /(?:职事官|差遣官|^官$)/.test(text));
  if (!institutional && officer) return { role: "officer", score: 0.5, roleEvidence: officer };
  return { role: "unknown", score: 0.5, roleEvidence: "" };
}

export const roleType = role => role === "clerk" || role === "chief_clerk" ? "clerk" : role === "unknown" ? "unknown" : "office";

/**
 * 按总览的同一流程判定每个（机构, 官职）编制对的类型：先用辞典概述，再用编制记录的
 * staff_type 与其端点时间点事件文字补充。返回 Map("org:official" → office | clerk | unknown)。
 */
export function staffPairTypes(core, { start = 960, end = 1279 } = {}) {
  const entities = new Map((core.entities || []).map(entity => [entity.id, entity]));
  const collectiveIds = new Set(core.collectiveEntityIds || []);
  const points = new Map();
  for (const items of Object.values(core.timepoints || {})) for (const point of items || []) points.set(point.id, point);
  const moment = point => { const value = timepointMoment(point); return Number.isFinite(value) ? value : null; };
  const inRange = point => { const value = moment(point); return value == null || value >= start && value < end + 1; };
  const pairs = new Map();
  for (const edge of core.staffEdges || []) {
    const org = entities.get(edge.org), official = entities.get(edge.official);
    if (!org || !official || org.type !== "机构" || official.type !== "官职" || collectiveIds.has(org.id) || collectiveIds.has(official.id)) continue;
    const key = `${org.id}:${official.id}`;
    if (!pairs.has(key)) pairs.set(key, evidenceRole([core.dictionaryDefinitions?.[official.title]?.summary || ""]));
    const current = pairs.get(key);
    const endpointEvidence = (edge.states || []).map(state => points.get(state.object_timepoint_id))
      .filter(point => point && inRange(point)).map(point => point.event || "");
    const role = evidenceRole([edge.staff_type || "", current.roleEvidence, ...endpointEvidence]);
    if (role.role !== "unknown" && (current.role === "unknown" || role.score > current.score)) pairs.set(key, role);
  }
  return new Map([...pairs].map(([key, role]) => [key, roleType(role.role)]));
}
