/**
 * 统称群体（如“三司二十四案”“诸路转运司”）关联辞典词头反查工具。
 */
// 只沿明确保存的统称与实例关系查词条，不按名称相似猜测。
/**
 * 查询指定实例实体所属全部统称群体的去重辞典词条名称列表。
 * @param {object} data 核心数据集
 * @param {number} entityId 实例实体 ID
 * @returns {string[]} 关联的统称词条标题列表
 */
export function collectiveDictionaryTitles(data, entityId) {
  const entities = new Map((data.entities || []).map(entity => [entity.id, entity]));
  return [...new Set((data.collectiveInstanceEdges || [])
    .filter(edge => edge.instance === entityId && edge.collective !== entityId)
    .map(edge => entities.get(edge.collective)?.title).filter(Boolean))];
}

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
  // 身份待核的记录只认本条来源，不能借同名词头补齐正文。
  const local = entity?.identityStatus === "local";
  const direct = !local && data.dictionary?.[entity?.title];
  // 辞典按词头为键存放，条目本身不带词头；补上，供显示正文时标明是哪一条。
  if (direct) {
    const entry = direct.title ? direct : { ...direct, title: entity.title };
    return { entry, via: null, sourceEntries: [], unmatchedSources: [], decisions: [] };
  }
  const records = data.entityDictionarySources?.[String(entity?.id)] || [];
  const sourceEntries = [];
  const seen = new Set();
  records.forEach((record) => (record.entries || []).forEach((entry) => {
    if (local && entity.sourceEntryId != null && String(entry.id) !== String(entity.sourceEntryId)) return;
    const key = `${entry.id ?? ""}|${entry.title ?? ""}|${entry.page ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    sourceEntries.push(entry);
  }));
  const unmatchedSources = records
    .filter((record) => !(record.entries || []).length && record.sourceEntry)
    .map((record) => ({ title: record.sourceEntry, page: record.sourcePage || "" }));
  const entry = sourceEntries[0] || null;
  if (local && entry?.title === entity.title) {
    return { entry, via: null, sourceEntries: [], unmatchedSources: [], decisions: [] };
  }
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

/**
 * 计算检索项在指定严格度滑块百分比下的可见段落数与最高分摘要。
 * @param {object} item 原文检索结果项
 * @param {number} [strictness=50] `0–100` 严格度百分比
 * @returns {object} 过滤后的可见段落与统计摘要
 */
/**
 * 古籍原文候选段落相关性重排、校勘异文对齐与严格度阈值统计工具。
 */
export function relevanceSummary(item, strictness = 50) {
  return summarizeParagraphs(rankedParagraphs(item), strictness);
}
/**
 * 按相对于最高得分的百分比阈值过滤已排序段落列表并输出统计指标。
 * @param {Array<object>} paragraphs 已排序候选段落数组
 * @param {number} [strictness=50] `0–100` 严格度阈值
 * @returns {{ paragraphs: Array<object>, total: number, shown: number, threshold: number }} 过滤结果与统计摘要
 */
export function summarizeParagraphs(paragraphs, strictness = 50) {
  const maximum = paragraphs.reduce((max, p) => Math.max(max, p.score), 0);
  const threshold = maximum * Math.min(100, Math.max(0, Number(strictness) || 0)) / 100;
  const visible = paragraphs.filter(p => p.score >= threshold).length;
  return { maximum, threshold, total: paragraphs.length, visible };
}


/**
 * 对同一检索项下的候选古籍段落去重、校正异文偏移并按匹配分降序排列。
 * @param {object|null} item 原文检索项
 * @returns {Array<object>} 去重排序后的候选段落列表
 */
export function rankedParagraphs(item) {
  const unique = new Map();
  for (const [index, candidate] of (item?.candidates || []).entries()) {
    let editEnd = Infinity, editDelta = 0;
    if (candidate.original_raw && candidate.raw !== candidate.original_raw) {
      let suffix = 0;
      while (suffix < Math.min(candidate.raw.length, candidate.original_raw.length)
        && candidate.raw[candidate.raw.length - 1 - suffix] === candidate.original_raw[candidate.original_raw.length - 1 - suffix]) suffix++;
      editEnd = candidate.raw.length - suffix;
      editDelta = candidate.original_raw.length - candidate.raw.length;
    }
    for (const [paragraphIndex, paragraph] of (candidate.paragraph_scores || []).entries()) {
      if (!Number.isFinite(paragraph.score)) continue;
      let offset = paragraph.start;
      if (offset >= editEnd) offset += editDelta;
      const located = candidate.document_id && Number.isFinite(candidate.passage_start) && Number.isFinite(offset);
      const key = located ? `${candidate.document_id}:${candidate.passage_start + offset}` : `${index}:${paragraphIndex}`;
      const record = { ...paragraph, key, candidate };
      const previous = unique.get(key);
      if (!previous || (paragraph.text || '').length > (previous.text || '').length) unique.set(key, record);
    }
  }
  return [...unique.values()].sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
}

/**
 * 折叠连续空白并去除首尾空格。
 * @param {string} value 输入文本
 * @returns {string} 规整后的单行文本
 */
/**
 * 引文证据多关键词字符级掩码高亮工具：支持长词优先匹配与不改写原文的连续高亮片段切分。
 */
function normalizeInlineText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

/**
 * 去重、清洗并按长度降序排列待高亮关键词列表。
 * @param {string[]} [values=[]] 原始关键词数组
 * @returns {string[]} 排序后的有效关键词数组
 */
export function evidenceHighlightTerms(values = []) {
  const seen = new Set();
  return (values || [])
    .map(normalizeInlineText)
    .filter((value) => {
      if (!value || seen.has(value)) return false;
      seen.add(value);
      return true;
    })
    .sort((first, second) => second.length - first.length);
}

/**
 * 生成与原文等长的布尔高亮掩码数组。
 * @param {string} text 原始引文文本
 * @param {string[]} [terms=[]] 待高亮词列表
 * @returns {boolean[]} 逐字符高亮布尔掩码
 */
export function evidenceHighlightMask(text, terms = []) {
  const content = String(text || "");
  const mask = Array.from({ length: content.length }, () => false);
  for (const term of evidenceHighlightTerms(terms)) {
    let offset = 0;
    while (offset < content.length) {
      const index = content.indexOf(term, offset);
      if (index < 0) break;
      for (let cursor = index; cursor < index + term.length; cursor += 1) mask[cursor] = true;
      offset = index + Math.max(1, term.length);
    }
  }
  return mask;
}

/**
 * 根据布尔掩码将原文切分为连续的高亮/非高亮纯文本片段序列。
 * @param {string} text 原始引文文本
 * @param {string[]} [terms=[]] 待高亮词列表
 * @returns {Array<{ text: string, highlight: boolean }>} 分段数组
 */
export function evidenceLineSegments(text, terms = []) {
  const content = String(text || "");
  const mask = evidenceHighlightMask(content, terms);
  const segments = [];
  for (let index = 0; index < content.length; index += 1) {
    const highlighted = mask[index];
    const previous = segments.at(-1);
    if (previous?.highlighted === highlighted) previous.text += content[index];
    else segments.push({ text: content[index], highlighted });
  }
  return segments;
}

/**
 * 引文证据模型核验客户端与结果解析工具：请求模型核验意见、提取引文/辞典高亮摘句并区分已核验与草稿改动待重核状态（核验仅为模型意见，不自动改库）。
 */
export const EVIDENCE_VERDICT_META = {
  supported: { marker: "green", symbol: "✓", label: "本条引文支持该事件", excerptLabel: "支持片段：" },
  not_supported: { marker: "amber", symbol: "!", label: "本条引文相关，但证据不足", excerptLabel: "相关片段：" },
  contradicted: { marker: "red", symbol: "×", label: "本条引文与该事件冲突", excerptLabel: "冲突片段：" },
  irrelevant: { marker: "critical", symbol: "×", label: "本条引文与该事件完全无关（高风险）", excerptLabel: "" },
};

/**
 * 结合时间点 ID、引用行 ID 与证据文本 FNV-1a 哈希生成核验状态唯一缓存键。
 * @param {number|string} timepointId 时间点或事件 ID
 * @param {number|string} citationRowId 引用表行 ID
 * @param {string} [evidenceText=''] 当前证据与字段签名文本
 * @returns {string} 核验缓存键
 */
export function evidenceReviewKey(timepointId, citationRowId, evidenceText = "") {
  let hash = 2166136261;
  for (const character of String(evidenceText)) {
    hash ^= character.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return `${Number(timepointId)}:${Number(citationRowId)}:${(hash >>> 0).toString(16)}`;
}

/**
 * 从模型核验结果中提取真实存在于逐字引文内的精简关键句列表。
 * @param {object|null} result 模型核验返回对象
 * @param {string} [quotation=''] 原始逐字引文
 * @returns {string[]} 可高亮的引文子串列表
 */
export function evidenceReviewQuotationHighlights(result, quotation = "") {
  if (!result) return [];
  const source = String(quotation || "");
  const spans = [
    ...(result.verdict === "irrelevant" ? [] : result.concise_quotations || []),
    ...Object.values(result.checks || {}).flatMap((check) => (
      check?.verdict === "irrelevant" ? [] : check?.concise_quotations || []
    )),
  ];
  return [...new Set(spans)]
    .map((span) => String(span || "").trim())
    .filter((span) => span && source.includes(span));
}

/**
 * 从模型核验结果中提取真实存在于辞典原文内的对应句段列表。
 * @param {object|null} result 模型核验返回对象
 * @param {string} [dictionaryOriginal=''] 辞典原文全文
 * @returns {string[]} 可高亮的辞典原文子串列表
 */
export function evidenceReviewDictionaryHighlights(result, dictionaryOriginal = "") {
  if (!result) return [];
  const source = String(dictionaryOriginal || "");
  return [...new Set(result.dictionary_quotations || [])]
    .map((span) => String(span || "").trim())
    .filter((span) => span && source.includes(span));
}

/**
 * 将模型核验结论、逐字段判定与修改建议转换为详情面板可渲染的结构化分节列表。
 * @param {object|null} result 模型核验状态或结论对象
 * @returns {Array<object>} 核验意见展示分节数组
 */
export function evidenceReviewSections(result) {
  if (!result) return [];
  if (result.status === "loading") {
    return [{ label: "核验状态：", value: "正在核验本条引文…", reviewTone: "neutral" }];
  }
  if (result.status === "error") {
    return [
      { label: "核验状态：", value: "核验未完成", reviewTone: "neutral" },
      { label: "提示：", value: "当前无法取得有效核验结果，请重试。" },
    ];
  }
  const meta = EVIDENCE_VERDICT_META[result.verdict];
  if (!meta) return [];
  const sections = [{
    label: "核验结论：",
    value: `${meta.symbol} ${meta.label}`,
    reviewTone: meta.marker,
  }];
  for (const quotation of result.concise_quotations || []) {
    sections.push({ label: meta.excerptLabel, value: quotation, reviewTone: meta.marker });
  }
  sections.push({ label: "事件判断理由：", value: result.reason });
  if (result.suggestion) {
    sections.push({ label: "事件修改建议：", value: result.suggestion, reviewTone: meta.marker });
  }
  const checkLabels = {
    event_type: "事件类型",
    time_type: "时间类型",
    lifecycle_effect: "机构状态",
  };
  for (const [key, check] of Object.entries(result.checks || {})) {
    const checkMeta = EVIDENCE_VERDICT_META[check?.verdict];
    if (!checkMeta) continue;
    sections.push({
      label: `${checkLabels[key] || key}核验：`,
      value: `${checkMeta.symbol} ${checkMeta.label}`,
      reviewTone: checkMeta.marker,
    });
    for (const quotation of check.concise_quotations || []) {
      sections.push({
        label: `${checkLabels[key] || key}相关片段：`,
        value: quotation,
        reviewTone: checkMeta.marker,
      });
    }
    sections.push({
      label: `${checkLabels[key] || key}判断理由：`,
      value: check.reason,
    });
    sections.push({
      label: `${checkLabels[key] || key}修改建议：`,
      value: check.suggestion,
      reviewTone: checkMeta.marker,
    });
  }
  return sections;
}

/**
 * 携带界面当前字段值（含未提交草稿）向后端发起单条引用证据模型核验请求。
 * @param {number|string} timepointId 时间点或时间线事件 ID
 * @param {number|string} citationRowId 引用记录 ID
 * @param {AbortSignal} [signal] 中断信号
 * @param {boolean} [timeline=false] 是否为 `TimelineEvents` 记录
 * @param {object|null} [fields=null] 当前界面字段覆盖值
 * @returns {Promise<object>} 核验结果对象
 */
export async function requestEvidenceReview(timepointId, citationRowId, signal, timeline = false, fields = null) {
  // 带上界面上的当前字段值（含未提交修订），服务端只允许它覆盖被核验字段，
  // 引文与词条原文仍从库里重读。
  const body = {
    [timeline ? "timeline_event_id" : "timepoint_id"]: Number(timepointId),
    citation_row_id: Number(citationRowId),
    ...(timeline && fields && typeof fields === "object" ? { fields } : {}),
  };
  const response = await fetch(timeline ? "/api/timeline-evidence-review" : "/api/evidence-review", {
    method: "POST",
    cache: "no-store",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    // 统一为用户可重试的中性错误，不泄露上游响应。
  }
  if (!response.ok) {
    const error = new Error(payload.error || "引文核验暂时无法完成");
    error.code = payload.code || "service_unavailable";
    error.retryable = payload.retryable !== false;
    throw error;
  }
  return payload;
}

/**
 * 只读查询后端已缓存的模型证据核验结果（绝不触发新模型调用）。
 * @param {number|string} timepointId 时间点或时间线事件 ID
 * @param {number|string} citationRowId 引用记录 ID
 * @param {AbortSignal} [signal] 中断信号
 * @param {boolean} [timeline=false] 是否为 `TimelineEvents` 记录
 * @param {object|null} [fields=null] 当前界面字段值（用于比对缓存是否过期）
 * @returns {Promise<object|null>} 命中的缓存核验结果或 `null`
 */
export async function requestCachedEvidenceReview(timepointId, citationRowId, signal, timeline = false, fields = null) {
  const query = new URLSearchParams({
    [timeline ? "timeline_event_id" : "timepoint_id"]: String(Number(timepointId)),
    citation_row_id: String(Number(citationRowId)),
  });
  // 带上界面当前字段值，否则未提交修订时读回的是正式库字段的旧结论，会被判成“不适用于当前记录”。
  if (timeline && fields && typeof fields === "object") {
    query.set("fields", JSON.stringify(fields));
  }
  const response = await fetch(`${timeline ? "/api/timeline-evidence-review" : "/api/evidence-review"}?${query}`, {
    method: "GET",
    cache: "no-store",
    signal,
  });
  if (response.status === 404) return null;
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    // 读取失败不触发模型，也不覆盖当前界面。
  }
  if (!response.ok) return null;
  return payload;
}

// 沿用原详情页的出处、引文、校勘说明联合去重规则。
/**
 * 按出处、引文与批注内容对引用记录数组去重并合并关联目标键。
 * @param {Array<object>} [citations=[]] 原始引用记录数组
 * @returns {Array<object>} 去重后的引用记录列表
 */
export function uniqueEvidenceCitations(citations = []) {
  const positions = new Map();
  const rows = [];
  for (const item of citations) {
    const identity = [item.citation, item.quotation, item.note].filter(Boolean).join(":") || item.id;
    if (!positions.has(identity)) {
      positions.set(identity, rows.length);
      rows.push(item);
    } else {
      const position = positions.get(identity);
      // 相同引文优先保留真实时间点引用，以保持核验接口的目标与引用配对。
      if (!rows[position].reviewTimepointId && item.reviewTimepointId) rows[position] = item;
    }
  }
  return rows;
}
/**
 * 根据核验加载态、错误态、字段改动部分失效态及结论返回核验按钮文案。
 * @param {object|null} state 当前核验状态对象
 * @returns {string} 按钮显示文案
 */
export function evidenceReviewButtonLabel(state) {
  if (state?.status === "loading") return "核验中…";
  if (state?.status === "error") return "重试";
  // 字段被改过后只沿用未改动字段的结论，改动字段仍需重核，按钮不能显示成“已核验”。
  if (state?.partial) return "核验改动字段";
  if (state?.verdict) return "已核验";
  return "引文核验";
}
