import { separateDutyComposition, sourceMentions, entrySourceLabel, mergedSectionNote } from './dictionary_entry.js';

/** Evidence presentation model. Historical text is never replaced by generated event summaries. */
export function buildInlineDetailValues({ entity, data, resolvedDictionary, timepoints,
  snapshotPresent, year, timepointActive, staff, children, titleOf, quotaText }) {
  const via = resolvedDictionary.via;
  // 没有独立词条时借用来源词条：只摘出其中提到本实体的句子，按所在栏目放置并标明
  // 出处；来源词条讲的往往是别的机构（如“三司”条之于三司都主辖支收司），不能把它
  // 整段沿革、职掌挪给本实体。
  const dictionary = via ? {} : separateDutyComposition(resolvedDictionary.entry || {});
  const mentions = { origin: [], duty: [], composition: [], other: [] };
  for (const entry of via ? resolvedDictionary.sourceEntries : []) {
    const found = sourceMentions(entry, entity.title);
    for (const key of Object.keys(mentions)) {
      mentions[key].push(...found[key].map((text) => `据“${entry.title}”条：${text}`));
    }
  }
  const mentionText = (...keys) => keys.flatMap((key) => mentions[key]).join("\n");
  const detailTimepoints = (data.timepoints[String(entity.id)] || [])
    .filter((timepoint) => Object.keys(timepoint).some((key) => key.startsWith("detail_")))
    .filter((timepoint) => (
      snapshotPresent
        ? timepoint.year_start <= year
        : timepointActive(timepoint)
    ))
    .sort((a, b) => a.year_start - b.year_start || a.id - b.id);
  const currentTimepoint = detailTimepoints.at(-1) || timepoints.at(-1) || {};
  const events = timepoints
    .map((item) => `${item.time || "时间未明"}：${item.event || item.quotation || "未载事件"}`)
    .join("；");
  const page = String(dictionary.page || "");
  const viaSources = resolvedDictionary.sourceEntries.map((entry) => (
    `本实体无独立词条，见${entrySourceLabel(entry)}${entry.catalog ? `（${entry.catalog}）` : ""}`
  ));
  const buildBasis = via && resolvedDictionary.decisions.length
    ? [`构建依据：${resolvedDictionary.decisions.join("；")}`]
    : [];
  const unmatchedSources = resolvedDictionary.unmatchedSources.map((item) => (
    `构建记录标注来源为“${item.title}”${item.page ? `（第${item.page}页）` : ""}，未匹配到辞典词条`
  ));
  // 有同名词条时写明条目名，如“《宋代官制辞典》第369页“药蜜库”条（九、太府寺门）”，
  // 只写页码和门类容易被读成没有这一条。
  const ownEntry = via ? null : resolvedDictionary.entry;
  const ownEntryLabel = ownEntry && page && !page.startsWith("《")
    ? `${entrySourceLabel(ownEntry)}${dictionary.catalog ? `（${dictionary.catalog}）` : ""}`
    : "";
  const source = [
    ownEntryLabel || (page ? (page.startsWith("《") ? page : `《宋代官制辞典》第${page}页`) : ""),
    ownEntryLabel ? "" : dictionary.catalog || "",
    ...viaSources,
    ...buildBasis,
    ...(viaSources.length ? [] : unmatchedSources),
    currentTimepoint.detail_source || dictionary.source || "",
  ].filter(Boolean).join("；");
  const hasDictionary = Boolean(resolvedDictionary.entry);
  // 事件摘要是抽取结果而非辞典原文：只在完全没有词条时放进沿革栏并注明，
  // 绝不填进“职掌”。
  const eventOrigin = !hasDictionary && events ? `（无辞典原文，以下为抽取的事件摘要）${events}` : "";
  // 词条开头释义单独显示在名称下方；沿革栏仅保留原书的沿革字段。
  const lead = String(dictionary.text || "").trim();
  const dictionaryOrigin = String(dictionary.origin || "").trim();
  const merged = (key) => mergedSectionNote(dictionary, key);
  return {
    definition: lead,
    source: source || "当前实体未匹配到辞典词条。",
    origin: currentTimepoint.detail_origin || dictionaryOrigin
      || mentionText("other", "origin")
      || eventOrigin || "原文未单列职源与沿革。",
    aliases: merged("aliases") || dictionary.aliases || "原文未单列简称与别名。",
    duty: currentTimepoint.detail_duty || merged("duty") || dictionary.duty
      || mentionText("duty")
      || "原文未载明确职掌。",
    children: children.length
      ? children.map((edge) => titleOf(edge.child)).join("、")
      : merged("children") || dictionary.children || "当前年份未载明确下级机构。",
    office: currentTimepoint.detail_office || merged("office") || dictionary.office || "原文未单列衙署。",
    composition: currentTimepoint.detail_composition || merged("composition") || dictionary.composition
      || mentionText("composition")
      || (staff.length ? staff.map(quotaText).join("；") : "当前年份未载明确编制。"),
  };
}
