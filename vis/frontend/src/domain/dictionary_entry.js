/**
 * 《中国历代职官辞典》词条解析、合写栏位拆分、参见词头提取与逐字原文组装工具。
 */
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
/**
 * 将结构化辞典条目的总述与各有序分栏拼接为完整正文文本。
 * @param {object} [dictionary={}] 辞典条目对象
 * @returns {string} 拼接后的辞典正文
 */
export function dictionaryEntryText(dictionary = {}) {
  const parts = [];
  const head = String(dictionary.text || "").trim();
  if (head) parts.push(head);
  if (Array.isArray(dictionary.orderedSections)) {
    for (const { label, text } of dictionary.orderedSections) {
      if (String(text || "").trim()) parts.push(`${label}：${String(text).trim()}`);
    }
    return parts.join("\n");
  }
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
/**
 * 生成辞典原文多栏合写（如“沿革职掌”合写）时的交叉指引提示文案。
 * @param {object} [dictionary={}] 辞典条目对象
 * @param {string} key 当前栏位键名
 * @returns {string} 合写说明文案
 */
export function mergedSectionNote(dictionary = {}, key) {
  const merged = dictionary.mergedSections?.[key];
  if (!merged) return "";
  return `见“${SECTION_LABEL.get(merged.with) || merged.with}”栏（原文“${merged.key}”合写）。`;
}

// 出处只解析明确写出的词条名，例如《宋代官制辞典》第369页“布库”条 → 布库；不据引文内容推断词条。
const CITATION_ENTRY = /第\s*(\d+)\s*页\s*[“"]([^”"]+)[”"]\s*条/;

/**
 * 从引用出处字符串中提取所引用的辞典词头名称。
 * @param {string} citation 引用出处字符串
 * @returns {string} 提取出的词头名
 */
export function citationEntryTitle(citation) {
  const match = CITATION_ENTRY.exec(String(citation || ""));
  return match ? match[2].trim() : "";
}

/**
 * 将辞典页码格式化为“第X页”文本。
 * @param {number|string|null} page 页码值
 * @returns {string} 页码标签
 */
function pageLabel(page) {
  const text = String(page ?? "").trim();
  return text ? `第${text}页` : "";
}

// 实体的辞典词条：先按同名词条；没有同名词条时，只沿该实体 BuildRecords
// 精确匹配出的来源词条（服务端 entityDictionarySources），不按名称猜测。
/**
 * 解析实体直接对应的辞典词条，无同名主词条时回退关联其引用来源词条与统称词条。
 * @param {object} [data={}] 核心数据集
 * @param {object} [entity={}] 目标实体对象
 * @returns {object} 解析出的主词条、间接来源词条与统称词条集合
 */
export function resolveEntityDictionary(data = {}, entity = {}) {
  const direct = data.dictionary?.[entity?.title];
  // 辞典按词头为键存放，条目本身不带词头；补上，供显示正文时标明是哪一条。
  if (direct) {
    const entry = direct.title ? direct : { ...direct, title: entity.title };
    return { entry, via: null, sourceEntries: [], unmatchedSources: [], decisions: [] };
  }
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
  // 构建记录写下的建实体依据（如“三司编制明确列子司三司都主辖支收司”）。
  const decisions = [...new Set(records.map((record) => String(record.decision || "").trim()).filter(Boolean))];
  return {
    entry,
    via: entry ? { title: entry.title || "", page: entry.page ?? "" } : null,
    sourceEntries,
    unmatchedSources,
    decisions,
  };
}

/**
 * 生成《宋代官制辞典》页码与词头标准出处署名文本。
 * @param {{ page?: number|string, title?: string }} [entry={}] 辞典词条对象
 * @returns {string} 标准出处标签
 */
export function entrySourceLabel(entry = {}) {
  const page = pageLabel(entry.page);
  return `《宋代官制辞典》${page}“${entry.title || "未题名词条"}”条`;
}

// 详情面板“词条原文”：同名词条直接给原文；借来源词条时逐条标明出自哪一条。
// 辞典正文按体例不重复词头（如“药蜜库”条正文只写“监当局名。隶三司百官案……”），
// 单独显示时须补回词头，否则看不出说的是哪个机构。
/**
 * 为辞典正文前置添加 `【词头】` 标识。
 * @param {string} title 词头名称
 * @param {string} text 正文文本
 * @returns {string} 带词头前缀的正文
 */
export function withHeadword(title, text) {
  const body = String(text || "").trim();
  const headword = String(title || "").trim();
  return body && headword ? `【${headword}】${body}` : body;
}

/**
 * 汇总实体对应的完整辞典逐字原文（含间接挂载于其他词条下的原文段落）。
 * @param {object} [resolved={}] `resolveEntityDictionary` 的解析结果
 * @returns {string} 完整辞典原文文本
 */
export function entityDictionaryOriginal(resolved = {}) {
  if (!resolved.via) return resolved.entry ? withHeadword(resolved.entry.title, dictionaryEntryText(resolved.entry)) : "";
  return resolved.sourceEntries.map((entry) => {
    const text = String(entry.originalText || dictionaryEntryText(entry)).trim();
    return text ? `【本实体无独立词条，见${entrySourceLabel(entry)}】\n${text}` : "";
  }).filter(Boolean).join("\n\n");
}

// 原文中本实体的写法：先用全名；再去掉与来源词条名相同的前缀（如“枢密院揭贴房”在
// “枢密院兵房”条中写作“揭贴房”），至少保留 2 字；再逐字去掉前缀，至少保留 4 字
// （如“三司都主辖支收司”在“三司”条中写作“都主辖支收司”）。太短会误中别的名称
// （“盐铁、户部勾院”削成“部勾院”会误中“《三部勾院》”）；被来源词条名本身包含的
// 写法也不算（“户部凭由司”削成“部凭由司”只是命中了“三部凭由司”这个条目名）。
const MIN_MENTION_LENGTH = 4;
const MIN_PREFIX_STRIPPED_LENGTH = 2;
/**
 * 生成子实体在母词条原文中可能使用的全称与省去公共前缀后的简称候选列表。
 * @param {string} [title=''] 目标实体名称
 * @param {string} [sourceTitle=''] 来源母词条名称
 * @returns {string[]} 提及名称候选列表
 */
export function mentionNames(title = "", sourceTitle = "") {
  const name = String(title).trim();
  const source = String(sourceTitle).trim();
  if (!name) return [];
  const names = [name];
  let common = 0;
  while (common < name.length && common < source.length && name[common] === source[common]) common += 1;
  if (common >= 2 && name.length - common >= MIN_PREFIX_STRIPPED_LENGTH) names.push(name.slice(common));
  for (let start = 1; name.length - start >= MIN_MENTION_LENGTH; start += 1) names.push(name.slice(start));
  return [...new Set(names)].filter((candidate) => candidate === name || !source.includes(candidate));
}

// OCR sometimes embeds an explicit 编制 heading in the 职掌 field.
// Split only that heading for display; preserve the stored transcription.
/**
 * 在不改动原字句的前提下识别并分离合写在“职掌”栏末尾的“编制”段落。
 * @param {object} [entry={}] 辞典条目对象
 * @returns {object} 补充分离后字段的条目副本
 */
export function separateDutyComposition(entry = {}) {
  const duty = String(entry.duty || "");
  const heading = /(?:^|([。；）)\n]))\s*编制(?:[：:]\s*|\s+)(?=设|置|官|吏|有)/u.exec(duty);
  if (!heading) return entry;
  const cut = heading.index + (heading[1] ? heading[1].length : 0);
  const tail = duty.slice(cut).replace(/^\s*编制[：:]?\s*/, "");
  return { ...entry, duty: duty.slice(0, cut).trim(),
    composition: [entry.composition, tail].filter(Boolean).join("\n") };
}

const SENTENCE_END = /[。；]/;

// 从来源词条中摘出提到本实体的整句（句首到句号或分号，不截断），按所在栏目归类
// （本机构无独立词条时使用）。不把来源词条讲别的机构的整段沿革、职掌挪给本机构。
/**
 * 从间接来源母词条各分栏中筛选提及目标实体的句子片段。
 * @param {object} [entry={}] 来源辞典词条
 * @param {string} [title=''] 目标实体名称
 * @returns {{ origin: string[], duty: string[], composition: string[], other: string[] }} 各栏匹配原句列表
 */
export function sourceMentions(entry = {}, title = "") {
  entry = separateDutyComposition(entry);
  const result = { origin: [], duty: [], composition: [], other: [] };
  const names = mentionNames(title, entry.title);
  const fields = [
    ["other", String(entry.text || "")],
    ["origin", String(entry.origin || "")],
    ["duty", String(entry.duty || "")],
    ["composition", String(entry.composition || "")],
    ["other", String(entry.aliases || "")],
    ["other", String(entry.children || "")],
    ["other", String(entry.office || "")],
  ];
  for (const [bucket, text] of fields) {
    if (!text) continue;
    const name = names.find((candidate) => text.includes(candidate));
    if (!name) continue;
    // 同一句中的多处提及只摘一次。
    const sentences = [];
    for (let index = text.indexOf(name); index >= 0; index = text.indexOf(name, index + name.length)) {
      let start = index;
      while (start > 0 && !SENTENCE_END.test(text[start - 1])) start -= 1;
      let end = index + name.length;
      while (end < text.length && !SENTENCE_END.test(text[end])) end += 1;
      if (end < text.length) end += 1;
      if (sentences.at(-1)?.start !== start) sentences.push({ start, end });
    }
    for (const { start, end } of sentences) result[bucket].push(text.slice(start, end).trim());
  }
  return result;
}


// 按已保存词条的原始字段顺序供详情绘制；没有独立词条时只保留提到本实体的句子。
/**
 * 组装左栏详情区按分栏展示的本词条原文、间接出处摘录与统称群体词条段落。
 * @param {object} [resolved={}] 辞典解析结果
 * @param {string} [entityTitle=''] 当前实体名称
 * @returns {Array<object>} 详情区原文分节列表
 */
export function entityOriginalSections(resolved = {}, entityTitle = "") {
  const ownEntries = resolved.via ? (resolved.sourceEntries || []) : (resolved.entry ? [resolved.entry] : []);
  const collectiveEntries = (resolved.collectiveEntries || []).filter(entry => !ownEntries.some(own => own.title === entry.title && own.page === entry.page));
  const entries = [...ownEntries, ...collectiveEntries];
  const result = [];
  for (const entry of entries) {
    const collective = collectiveEntries.includes(entry);
    const sections = [{ label: "", text: entry.text || "" }, ...(entry.orderedSections || [])];
    const blocks = sections.flatMap(({ label, text }) => {
      const body = String(text || "").trim();
      if (!body) return [];
      const shown = resolved.via && !collective
        ? sourceMentions({ title: entry.title, text: body }, entityTitle).other.join("\n")
        : body;
      return shown ? [{ label: String(label || ""), text: shown, entry }] : [];
    });
    if (!blocks.length) continue;
    if (resolved.via || collective) result.push({ label: "", text: collective ? `“${entry.title}”条原文：` : `据“${entry.title}”条：`, entry });
    result.push(...blocks);
    result.push({ label: "出处", text: entrySourceLabel(entry), entry, source: true });
  }
  return result;
}

// 原文中“参‘某’条”“见‘某’条”“据‘某’条”之类的互见：返回被参词条名（去重，排除本条自身）。
const CROSS_REFERENCE = /(?:参见|参看|详见|另见|参|见|据)\s*[“"]([^”"\n]{1,24})[”"]\s*条/g;
/**
 * 提取辞典正文内“参见‘某某’条 / 见‘某某’”等交叉引用词头列表。
 * @param {string[]} [texts=[]] 待扫描文本数组
 * @param {string} [ownTitle=''] 当前词条自身标题（排除自引）
 * @returns {string[]} 去重后的参见词头列表
 */
export function crossReferencedTitles(texts = [], ownTitle = "") {
  const own = String(ownTitle || "").trim();
  const titles = [];
  for (const text of texts) {
    for (const match of String(text || "").matchAll(CROSS_REFERENCE)) {
      const title = match[1].trim();
      if (title && title !== own && !titles.includes(title)) titles.push(title);
    }
  }
  return titles;
}
