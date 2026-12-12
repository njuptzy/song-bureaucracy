import { evidenceHighlightTerms, mentionNames, entityDictionaryOriginal, uniqueEvidenceCitations } from "./dictionary.js";
import {
  REVIEW_STATES,
  inferEventTypeFromChangeTypes,
  inferRelationSubtypeFromChangeTypes,
  normalizeChangeType,
  parseEditableChangeTypes,
  splitChangeTypes,
} from "../../../shared/change_taxonomy.js";

/**
 * @module relation_basis
 * 关系与时间点详情中的词条原文“依据段”筛选与精确引文句子高亮提取模块。
 * 严格基于字面名称（含合规省称与去所在地前缀）和引文分句匹配，不做推断扩写。
 */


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

/**
 * 从 `R<id>` 格式的证据键中提取数字关系 ID。
 * @param {string} key 证据键字符串
 * @returns {number|null} 关系数字 ID 或 `null`
 */
/**
 * 关系证据原文与端点辞典词条合并组装工具：优先呈现关系自身引文出处，必要时并列两端实体词条供对照。
 */
function relationIdFromKey(key) {
  return /^R(\d+|tmp:.+)$/.exec(String(key || ""))?.[1] ?? null;
}

// plain：不加“【来源词条n】”与书名页码标题行，每段正文末尾注一行“——《宋代官制辞典》第n页“某”条”。
/**
 * 汇总指定关系证据键集合关联的原始引用与来源辞典词条正文。
 * @param {object} [data={}] 核心数据集
 * @param {string[]} [evidenceKeys=[]] `R<id>` 证据键数组
 * @param {{ plain?: boolean }} [options={}] 是否输出纯文本格式
 * @returns {object} 关系来源状态、计数与正文内容
 */
export function relationshipSourceOriginal(data = {}, evidenceKeys = [], { plain = false } = {}) {
  const relationIds = [...new Set(
    (evidenceKeys || []).map(relationIdFromKey).filter((id) => id != null),
  )];
  if (!relationIds.length) {
    return {
      status: "unavailable",
      count: 0,
      text: "当前变化没有可追溯的关系记录。",
    };
  }

  const sources = data.relationshipSources || {};
  if (relationIds.some((id) => !Object.prototype.hasOwnProperty.call(sources, String(id)))) {
    return {
      status: "loading",
      count: 0,
      text: "正在读取该关系的来源词条原文…",
    };
  }

  const records = relationIds.flatMap((id) => sources[String(id)] || []);
  const seenEntries = new Set();
  const originals = [];
  const bodies = [];
  records.forEach((record) => {
    (record.entries || []).forEach((entry) => {
      const text = String(entry.originalText || entry.text || "").trim();
      if (!text) return;
      const key = `${entry.id || ""}|${entry.title || ""}|${entry.page || ""}|${text}`;
      if (seenEntries.has(key)) return;
      seenEntries.add(key);
      const page = entry.page == null || entry.page === "" ? "" : `（第${entry.page}页）`;
      originals.push(`《宋代官制辞典》“${entry.title || "未题名词条"}”${page}\n${text}`);
      // 词条另有“别称：”“编制：”等分项时，正文也标“正文：”，免得正文看起来像无标注的附属文字
      const main = String(entry.text || "").trim();
      const labeled = main && text !== main && text.startsWith(main) ? `正文：${text}` : text;
      bodies.push(`${labeled}\n——《宋代官制辞典》${entry.page == null || entry.page === "" ? "" : `第${entry.page}页`}“${entry.title || "未题名词条"}”条`);
    });
  });
  if (originals.length && plain) {
    return { status: "matched", count: bodies.length, text: bodies.join("\n\n") };
  }
  if (originals.length) {
    return {
      status: "matched",
      count: originals.length,
      text: originals.map((text, index) => (
        `【来源词条${index + 1}】\n${text}`
      )).join("\n\n———————— 下一条来源词条 ————————\n\n"),
    };
  }

  const sourceLabels = [...new Set(records.map((record) => {
    const page = record.sourcePage ? `（第${record.sourcePage}页）` : "";
    return `${record.sourceEntry || "未标题来源"}${page}`;
  }))];
  return {
    status: "unmatched",
    count: 0,
    text: sourceLabels.length
      ? `构建记录标注来源为${sourceLabels.join("、")}，但未匹配到可展示的完整辞典词条原文。`
      : "该关系暂无可展示的来源词条原文。",
  };
}

// 端点 id 是实体 id，来源 id 是辞典 id，不能跨表按 id 去重。
/**
 * 按角色去重合并关系直接引用词条与主客体两端实体的辞典词条列表。
 * @param {object} data 核心数据集
 * @param {string[]} evidenceKeys 证据键列表
 * @param {Array<object>} [endpoints=[]] 关系两端实体列表
 * @returns {Array<object>} 合并后的辞典词条数组
 */
export function mergedRelationshipEntries(data, evidenceKeys, endpoints = []) {
  const entries = [];
  function add(entry, role) {
    const title = String(entry.title || '').trim();
    const page = entry.page == null ? '' : String(entry.page).trim();
    const text = String(entry.originalText || entry.text || '').trim();
    const existing = entries.find(row => title && row.title === title
      && (!page || !row.page || row.page === page));
    if (existing) {
      if (!existing.roles.includes(role)) existing.roles.push(role);
      if (!existing.text) existing.text = text;
      if (!existing.page) existing.page = page;
      existing.imagePages = [...new Set([...existing.imagePages,...(entry.imagePages || [])])];
    } else entries.push({title,page,text,imagePages:entry.imagePages || [],roles:[role]});
  }
  for (const key of evidenceKeys || []) {
    const id = relationIdFromKey(key);
    if (id == null) continue;
    for (const source of data.relationshipSources?.[id] || []) {
      for (const entry of source.entries || []) add(entry,'关系来源');
    }
  }
  for (const entry of endpoints) add(entry,'端点');
  return entries;
}

/**
 * 关系证据与判定依据组装模块：聚合关系自身的逐字引文、出处、端点时间点纪年与辞典页码（不以主体整条原文替代关系证据）。
 */

/**
 * 按引用键列表去重提取逐字引文、文献出处与批注说明行。
 * @param {object} data 核心数据集
 * @param {string[]} keys 引用表查询键数组（如 `R12`、`T34`）
 * @param {string} [fallbackQuotation=''] 无独立引文时的兜底引文
 * @returns {object} 去重后的引文、出处与批注结构
 */
export function evidenceLinesForKeys(data, keys, fallbackQuotation = "") {
  const citations = uniqueEvidenceCitations((keys || []).flatMap(key => data.citations?.[key] || []));
  const uniqueValues = (field) => [...new Set(
    citations.map((item) => item[field]).filter(Boolean),
  )];
  const quotation = uniqueValues("quotation").join("；") || fallbackQuotation;
  const source = uniqueValues("citation").join("；");
  const note = uniqueValues("note").join("；");
  return {
    quotation: quotation || "当前记录没有可展示的逐字引文。",
    quotations: evidenceHighlightTerms([
      ...uniqueValues("quotation"),
      ...(fallbackQuotation ? [fallbackQuotation] : []),
    ]),
    source: source || "当前记录没有单列出处。",
    note: note || "无补充校勘说明。",
  };
}

/**
 * 组装画布选中层级/编制连线的完整关系证据核查载荷。
 * @param {object} target 连线两端实体、中转节点、关系 ID 列表与关系标签
 * @param {object} context 核心数据集、实体/时间点映射与当前年份上下文
 * @returns {object|null} 供详情与侧栏展示的关系依据载荷
 */
export function relationBasisPayload({ source: parent, target: child, via = null, relationIds, relationLabel, timeEvidence = null }, { data, entityMap, timepointRowById, timepointOwner, entityDictionary, year }) {
  if (!parent && !child) return null;
  const keys = relationIds.map((id) => `R${id}`);
  const parties = [parent, child, via].filter(Boolean);
  const pointIds = new Set();
  for (const row of data.timelineRelations || []) {
    if (!relationIds.some(id => String(id) === String(row.id))) continue;
    for (const pointId of [row.subject_tp_id ?? row.subject_id, row.object_tp_id ?? row.object_id]) {
      if (pointId != null) pointIds.add(pointId);
    }
  }
  const quotationsFor = key => (data.citations?.[key] || []).map(citation => citation.quotation).filter(Boolean);
  const relationQuotations = keys.flatMap(quotationsFor);
  const highlightsFor = (text, sourceTitle = "") => [
    ...relationBasisHighlightTerms(text, parties.flatMap(entity => relationMentionNames(entity.title, sourceTitle)), relationQuotations),
    ...[...pointIds].flatMap(id => {
      const ownerId = timepointOwner(id);
      const entityTitle = (entityMap.get(ownerId) || entityMap.get(Number(ownerId)))?.title || "";
      return timepointBasisHighlightTerms(text, timepointRowById.get(id), quotationsFor(`T${id}`), { entityTitle, sourceTitle });
    }),
  ];
  const sourceEntries = [];
  const seen = new Set();
  for (const id of relationIds) {
    for (const record of data.relationshipSources?.[String(id)] || []) {
      for (const entry of record.entries || []) {
        const key = `${entry.id || ""}|${entry.title || ""}|${entry.page || ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        sourceEntries.push(entry);
      }
    }
  }
  const loaded = relationIds.every((id) => Object.prototype.hasOwnProperty.call(data.relationshipSources || {}, String(id)));
  // 出自 ownTitle 词条（或属于 ownEntity）的原文，依据段是点到其余各方名称的整段
  const paragraphsFor = (text, ownTitle, ownEntity = null) => basisParagraphs(text, parties
    .filter((entity) => entity !== ownEntity && entity.title !== ownTitle)
    .flatMap((entity) => relationMentionNames(entity.title, ownTitle)));
  const excerptHighlights = [];
  const excerpts = sourceEntries.map((entry) => {
    const text = String(entry.originalText || entry.text || "").trim();
    const own = parties.find((entity) => entity.title === entry.title) || null;
    const paragraphs = paragraphsFor(text, entry.title, own);
    excerptHighlights.push(...highlightsFor(text, entry.title));
    const page = entry.page == null || entry.page === "" ? "" : `第${entry.page}页`;
    return `${paragraphs.length ? paragraphs.join("\n") : text}\n——《宋代官制辞典》${page}“${entry.title || "未题名词条"}”条`;
  }).filter(Boolean);
  const excerptText = excerpts.length
    ? excerpts.join("\n\n")
    : loaded
      ? relationshipSourceOriginal(data, keys, { plain: true }).text
      : "正在读取该关系的来源词条原文…";
  const originalSection = (entity) => {
    if (!entity) return [];
    const resolved = entityDictionary(entity);
    const text = entityDictionaryOriginal(resolved);
    const highlights = text ? highlightsFor(text, resolved.via?.title || entity.title) : [];
    return [{
      label: `${entity.title}原文：`,
      value: text || "未匹配到辞典词条。",
      ...(highlights.length ? { highlightTerms: highlights, highlightStyle: "name" } : {}),
    }];
  };
  return {
    title: `${parent?.title || "未知"} → ${child?.title || "未知"}`,
    endpoints: parent && child ? [parent, child] : null,
    year: `${year}年截面`,
    yearBelowTitle: true,
    sections: [
      { label: "关系：", value: relationLabel },
      ...(timeEvidence ? [{ label: "纪年依据：", value: timeEvidence }] : []),
      { label: "依据原文：", value: excerptText, highlightTerms: excerptHighlights, highlightStyle: "name" },
      ...(excerpts.length || !loaded ? [] : [{ label: "出处：", value: evidenceLinesForKeys(data, keys).source }]),
      ...originalSection(parent),
      ...originalSection(child),
      ...originalSection(via),
    ],
  };
}

/**
 * 关系增删改校订草稿载荷构建器：封装关系子类型默认端点存废效果、候选实体预填与证据校验规则。
 */
// The editor sends ordinary revision operations, never writes the live database.
// 前后演变的变化类型（存于 Relationships.relation_subtype，与 revision_store.RELATION_SUBTYPES 一致），
// 以及新建端点时间点时按类型带出的默认事件类型与机构状态（来源、目标各一）
export const RELATION_SUBTYPES = [
  { value: '演变·改称', label: '改称', eventType: 'rename', source: 'deactivate', target: 'activate' },
  { value: '演变·改置', label: '改置', eventType: 'reorganize', source: 'deactivate', target: 'activate' },
  { value: '演变·分拆', label: '分拆', eventType: 'split', source: 'preserve', target: 'activate' },
  { value: '演变·合并', label: '合并', eventType: 'merge', source: 'deactivate', target: 'activate' },
  { value: '演变·并入', label: '并入', eventType: 'incorporate', source: 'deactivate', target: 'preserve' },
  { value: '职掌·移交', label: '职掌移交', eventType: 'duty_transfer', source: 'preserve', target: 'preserve' },
];
export const EVENT_TYPE_OPTIONS = [
  { value: 'establish', label: '建置' }, { value: 'restore', label: '复置' }, { value: 'abolish', label: '罢废' },
  { value: 'rename', label: '改称' }, { value: 'reorganize', label: '改置' }, { value: 'merge', label: '合并' },
  { value: 'split', label: '分拆' }, { value: 'incorporate', label: '并入' }, { value: 'duty_transfer', label: '职掌移交' },
  { value: 'affiliation_change', label: '隶属变化' }, { value: 'staffing_change', label: '编制变化' }, { value: 'record', label: '一般记载' },
];
// 记载（Timepoints.event_type）事件类型的中文名称：左栏时间线、变化类型筛选、详情“类型”与编辑表单统一用这一套
export const EVENT_TYPE_LABELS = Object.fromEntries(EVENT_TYPE_OPTIONS.map(({ value, label }) => [value, label]));
// 机构状态独立于事件类型：只有启用/罢废决定存续线的起止。
export const LIFECYCLE_EFFECT_OPTIONS = [
  { value: 'activate', label: '启用（存续开始）' }, { value: 'preserve', label: '普通记载（延续）' },
  { value: 'deactivate', label: '罢废（存续结束）' }, { value: 'ignore', label: '拟议未行（不计入）' },
  { value: 'attest', label: '见存（此时存在，不表示起止）' },
];
// 机构职事状态（Timepoints.duty_state）：与存续独立，组合推导名存实废与举职。
export const DUTY_STATE_OPTIONS = [
  { value: '', label: '未载（空）' },
  { value: 'full', label: '全部职事' },
  { value: 'residual', label: '残余职事（名存实废）' },
  { value: 'none', label: '无职事（名存实废）' },
  { value: 'added', label: '新增职事' },
];
// 变化分类核查状态（Timepoints / Relationships.change_review_status）
export const CHANGE_REVIEW_STATUS_OPTIONS = [
  { value: '', label: '未标注（空）' },
  ...REVIEW_STATES.map(value => ({ value, label: value })),
];
// 时间线记载（Timepoints）行内编辑可改的字段；机构改用新变化细类/核查状态与职事状态，官职另有官员类型与品级
export const TIMEPOINT_EDIT_FIELDS = ['time', 'event', 'event_type', 'lifecycle_effect', 'attr_category'];
export const INSTITUTION_TIMEPOINT_FIELDS = ['change_type', 'change_group', 'change_review_status', 'duty_state'];
export const OFFICER_TIMEPOINT_FIELDS = ['attr_officer_type', 'attr_grade'];
const V2_SUBVARIANT_TYPE_COMPAT = {
  机构兼管: '多头统属／兼管',
  设置: '始置',
  机构职事移交: '机构职事移交与共掌',
  官职职事移交: '官职职事移交与共掌',
  机构同期共掌: '机构职事移交与共掌',
  官职同期共掌: '官职职事移交与共掌',
};
function normalizeEditableChangeInput(raw) {
  return splitChangeTypes(raw).map(tok => V2_SUBVARIANT_TYPE_COMPAT[tok] || tok).join('、');
}
const NULLABLE_TIMEPOINT_FIELDS = new Set(['duty_state', 'change_type', 'change_group', 'change_review_status']);
/**
 * 构建修改单条时间线记载（时间点）的草稿操作载荷，只提交与原值不同的字段。
 * @param {{ point: object, form: object, reason?: string, entityType?: string, entityTitle?: string }} params 原时间点、表单值、校订理由与所属实体
 * @returns {{ label: string, reason: string, operations: Array<object> }} 修订接口可直接消费的操作组载荷
 */
export function buildTimepointEdit({ point, form = {}, reason, entityType = '', entityTitle = '' }) {
  if (!point || point.id == null) throw new Error('记载不存在');
  const fields = [
    ...TIMEPOINT_EDIT_FIELDS,
    ...(entityType === '机构' ? INSTITUTION_TIMEPOINT_FIELDS : []),
    ...(entityType === '官职' ? OFFICER_TIMEPOINT_FIELDS : []),
  ];
  const values = Object.fromEntries(fields.filter(key => key in form).map(key => [key, String(form[key] ?? '').trim()]));
  if ('time' in values && !values.time) throw new Error('纪年不能为空');
  if ('event_type' in values && !EVENT_TYPE_OPTIONS.some(item => item.value === values.event_type)) throw new Error('请选择有效的事件类型');
  if ('lifecycle_effect' in values && !LIFECYCLE_EFFECT_OPTIONS.some(item => item.value === values.lifecycle_effect)) throw new Error('请选择有效的存废影响');
  if ('duty_state' in values && !DUTY_STATE_OPTIONS.some(item => item.value === values.duty_state)) throw new Error('请选择有效的职事状态');
  if ('change_review_status' in values && values.change_review_status && !REVIEW_STATES.includes(values.change_review_status)) {
    throw new Error('请选择有效的核查状态');
  }
  // 原文纪年兼容 V2 raw_time / summary / grade / office_role 与前端字段别名
  const original = key => {
    if (key === 'time') return String((point.time ?? point.raw_time) ?? '').trim();
    if (key === 'event') return String((point.event ?? point.summary) ?? '').trim();
    if (key === 'attr_grade') return String((point.attr_grade ?? point.grade) ?? '').trim();
    if (key === 'attr_officer_type') return String((point.attr_officer_type ?? point.office_role ?? point.personnel_track) ?? '').trim();
    return String(point[key] ?? '').trim();
  };
  if ('change_type' in values) {
    const parsed = parseEditableChangeTypes(normalizeEditableChangeInput(values.change_type), {
      fallbackGroup: values.change_group || original('change_group'),
    });
    values.change_type = parsed.type;
    values.change_group = parsed.group;
    const typeChanged = values.change_type !== original('change_type');
    if (typeChanged && !('change_review_status' in values)) {
      values.change_review_status = parsed.suggestedStatus;
    }
    // 机构表单不暴露旧 event_type；改了新细类时在底层静默保持旧字段兼容
    if (typeChanged && !('event_type' in values)) {
      const inferred = inferEventTypeFromChangeTypes(parsed.type);
      if (inferred) values.event_type = inferred;
    }
  }
  const after = Object.fromEntries(
    Object.entries(values)
      .filter(([key, value]) => value !== original(key))
      .map(([key, value]) => [key, NULLABLE_TIMEPOINT_FIELDS.has(key) && !value ? null : value]),
  );
  if (!Object.keys(after).length) throw new Error('记载字段尚未修改');
  const label = `修改记载 T${point.id}${entityTitle ? `（${entityTitle}）` : ''}`;
  return { label, reason: String(reason ?? '').trim() || label,
    operations: [{ action: 'update', target_table: 'Timepoints', target_id: point.id, after, evidence: [] }] };
}
/**
 * 构建删除单条时间线记载的草稿操作载荷；挂在该记载上的关系、引用与前后链接由修订服务联动处理。
 * @param {{ point: object, reason?: string, entityTitle?: string }} params 原时间点、删除理由与所属实体名
 * @returns {{ label: string, reason: string, operations: Array<object> }} 修订接口可直接消费的操作组载荷
 */
export function buildTimepointDelete({ point, reason, entityTitle = '' }) {
  if (!point || point.id == null) throw new Error('记载不存在');
  const label = `删除记载 T${point.id}${entityTitle ? `（${entityTitle}）` : ''}`;
  return { label, reason: String(reason ?? '').trim() || label,
    operations: [{ action: 'delete', target_table: 'Timepoints', target_id: point.id, evidence: [] }] };
}
// 新建端点时间点的默认事件类型与机构状态；side 为 subject_id（来源）或 object_id（目标）
/**
 * 根据关系子类型与主体/客体端位置返回新建时间点的默认 `event_type` 与 `lifecycle_effect`。
 * @param {string} subtype 关系子类型值
 * @param {'subject_id'|'object_id'} side 端点键名
 * @returns {{ event_type: string, lifecycle_effect: string|null }} 默认时间点属性
 */
export function endpointDefaults(subtype, side) {
  const item = RELATION_SUBTYPES.find(entry => entry.value === subtype);
  return item ? { event_type: item.eventType, lifecycle_effect: side === 'subject_id' ? item.source : item.target } : { event_type: 'record', lifecycle_effect: 'preserve' };
}
/**
 * 根据新标准变化细类与主体/客体端位置返回新建端点时间点的默认 `event_type` 与 `lifecycle_effect`。
 * @param {string} changeType 标准变化细类（支持顿号多选）
 * @param {'subject_id'|'object_id'} side 端点键名
 * @returns {{ event_type: string, lifecycle_effect: string }}
 */
export function endpointDefaultsForChangeType(changeType, side) {
  const first = splitChangeTypes(changeType).map(tok => normalizeChangeType(tok).type)[0] || '';
  if (!first) return { event_type: 'record', lifecycle_effect: 'preserve' };
  const eventType = inferEventTypeFromChangeTypes(first) || 'record';
  if (['改名', '改置', '合成新机构', '整体拆分为新机构'].includes(first)) {
    return { event_type: eventType, lifecycle_effect: side === 'subject_id' ? 'deactivate' : 'activate' };
  }
  if (first === '并入既有机构') {
    return { event_type: eventType, lifecycle_effect: side === 'subject_id' ? 'deactivate' : 'preserve' };
  }
  if (first === '分出独立机构') {
    return { event_type: eventType, lifecycle_effect: side === 'subject_id' ? 'preserve' : 'activate' };
  }
  return { event_type: eventType, lifecycle_effect: 'preserve' };
}
// 变化类型选填：留空记为未分类
/**
 * 校验并规整关系子类型枚举字符串，非法值抛出错误。
 * @param {any} value 原始子类型输入
 * @returns {string|null} 合法子类型或 `null`
 */
function checkedSubtype(value) {
  const subtype = String(value ?? '').trim();
  if (!subtype) return null;
  if (!RELATION_SUBTYPES.some(item => item.value === subtype)) throw new Error('变化类型无效');
  return subtype;
}
/**
 * 取出一次画布选中所指向的数据库关系 ID（选中本身的 ID 与证据键中的 `R<ID>`），非关系选中返回空数组。
 * @param {object|null} selection 画布选中事实描述对象
 * @returns {string[]} 去重关系 ID 字符串数组
 */
export function selectionRelationIds(selection) {
  if (selection?.kind !== 'relation') return [];
  return [...new Set([
    selection.id,
    ...(selection.item?.evidenceKeys || []).map(relationIdFromKey),
  ].filter(id => id != null && id !== '').map(String))];
}
/**
 * 判断给定关系大类是否支持前端内联编辑（上下级机构、编制隶属、前后演变、兼管）。
 * @param {string} type 关系类型名称
 * @returns {boolean} 是否支持编辑
 */
export function relationEditable(type) {
  return ['上下级机构', '编制隶属', '前后演变', '兼管'].includes(type);
}
/**
 * 提取数据集中全部有效实体时间点选项列表供关系端点下拉选择。
 * @param {object} data 核心数据集
 * @returns {Array<object>} 端点时间点候选数组
 */
export function relationEndpointOptions(data) {
  const entities = new Map((data?.entities || []).map(item => [String(item.id), item]));
  const seen = new Set();
  return ['timepoints', 'preSongTimepoints'].flatMap(bucket => Object.entries(data?.[bucket] || {}).flatMap(([entityId, points]) => (points || []).flatMap(point => {
    if (point.id == null || seen.has(String(point.id)) || ['deleted', 'before'].includes(point._revision_status)) return [];
    seen.add(String(point.id));
    return [{
      ...point, entityId: /^\d+$/.test(entityId) ? Number(entityId) : entityId, entityType: entities.get(entityId)?.type,
      entityTitle: entities.get(entityId)?.title || `实体 ${entityId}`,
      label: `${entities.get(entityId)?.title || entityId} · ${point.raw_time || point.time || '时间未载'} · ${point.summary || point.event || '记载'} [${point.id}]`,
    }];
  })));
}
/**
 * 校验并构建修改或删除既有关系（含可选联动新建端点时间点与独立引用证据）的草稿操作载荷。
 * @param {object} params 原关系对象、数据集、动作类型、表单值、校订理由与证据
 * @returns {object} 修订接口可直接消费的操作组载荷
 */
export function buildRelationEdit({ relation, data, action = 'update', form = {}, reason, evidence }) {
  if (!relation || !relationEditable(relation.relation_type)) throw new Error('此关系类型暂不支持编辑');
  if (!['update', 'delete'].includes(action)) throw new Error('不支持的修改操作');
  // 理由、依据都选填：不写理由时按操作自动生成，不选依据就不附证据
  const why = String(reason || '').trim() || `${action === 'delete' ? '删除' : '修改'}${relation.relation_type}关系`;
  let proof = null;
  if (evidence?.mode === 'existing' && evidence.citation_id != null && evidence.citation_id !== '') {
    const match = (data?.citations?.[`R${relation.id}`] || []).find(item => String(item.id) === String(evidence.citation_id));
    if (!match) throw new Error('请选择本条关系的原文依据');
    proof = { mode: 'existing', citation_id: match.id };
  } else if (evidence?.mode === 'new' && (String(evidence.citation || '').trim() || String(evidence.quotation || '').trim())) {
    proof = { mode: 'new', citation: String(evidence.citation || '').trim(), quotation: String(evidence.quotation || '').trim(), note: String(evidence.note || '').trim() };
  }
  const operation = { action, target_table: 'Relationships', target_id: relation.id, evidence: proof ? [proof] : [] };
  if (action === 'update') {
    const points = relationEndpointOptions(data);
    const values = {};
    for (const key of ['subject_id', 'object_id']) {
      const id = Number(form[key]);
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error('请选择有效的来源和目标时间点');
      values[key] = id;
    }
    const source = points.find(p => String(p.id) === String(values.subject_id));
    const target = points.find(p => String(p.id) === String(values.object_id));
    if (!source || !target) throw new Error('关系端点尚未加载或不存在');
    const type = relation.relation_type;
    if (type === '上下级机构' && (source.entityType !== '机构' || target.entityType !== '机构')) throw new Error('上下级关系两端必须都是机构');
    if (type === '上下级机构' && source.entityId === target.entityId) throw new Error('机构不能作为自己的上级');
    if (type === '兼管' && (!['机构', '官职'].includes(source.entityType) || target.entityType !== '机构')) throw new Error('兼管关系须由机构或官职指向机构');
    if (type === '兼管' && source.entityId === target.entityId) throw new Error('机构不能兼管自身');
    if (type === '编制隶属' && (source.entityType !== '机构' || target.entityType !== '官职')) throw new Error('编制隶属必须由机构指向官职');
    if (type === '前后演变' && source.entityType !== target.entityType) throw new Error('前后演变两端须为相同实体类型');
    if (type === '前后演变' || type === '兼管') {
      if ('change_type' in form) {
        const parsed = parseEditableChangeTypes(normalizeEditableChangeInput(form.change_type), {
          fallbackGroup: form.change_group || relation.change_group || '',
        });
        values.change_type = parsed.type || null;
        values.change_group = parsed.group || null;
        if ('change_review_status' in form) {
          const status = String(form.change_review_status ?? '').trim();
          if (status && !REVIEW_STATES.includes(status)) throw new Error('请选择有效的核查状态');
          values.change_review_status = status || null;
        } else if (String(values.change_type ?? '') !== String(relation.change_type ?? '')) {
          values.change_review_status = parsed.suggestedStatus || null;
        }
        if (type === '前后演变' && !('relation_subtype' in form)) {
          if (String(values.change_type ?? '') !== String(relation.change_type ?? '')) {
            values.relation_subtype = inferRelationSubtypeFromChangeTypes(parsed.type);
          }
        }
      } else if ('change_review_status' in form) {
        const status = String(form.change_review_status ?? '').trim();
        if (status && !REVIEW_STATES.includes(status)) throw new Error('请选择有效的核查状态');
        values.change_review_status = status || null;
      }
      if (type === '前后演变' && 'relation_subtype' in form) {
        values.relation_subtype = checkedSubtype(form.relation_subtype);
      }
    }
    if (type === '编制隶属') {
      // Historical quotas can be prose or ranges; never coerce them into NaN.
      values.staff_quota = String(form.staff_quota ?? '').trim() || null;
      values.staff_type = String(form.staff_type ?? '').trim() || null;
    }
    const originalRelField = key => {
      if (key === 'subject_id') return relation.subject_tp_id ?? relation.subject_id;
      if (key === 'object_id') return relation.object_tp_id ?? relation.object_id;
      if (key === 'staff_quota') return relation.quota_text ?? relation.staff_quota;
      if (key === 'staff_type') return relation.staff_role ?? relation.staff_type;
      return relation[key];
    };
    operation.after = Object.fromEntries(Object.entries(values).filter(([key, value]) => String(value ?? '') !== String(originalRelField(key) ?? '')));
    if (!Object.keys(operation.after).length && proof?.mode !== 'new') throw new Error('关系字段尚未修改');
  }
  return { label: `${action === 'delete' ? '删除' : '修改'}${relation.relation_type}关系 #${relation.id}`, reason: why, operations: [operation] };
}

/**
 * 校验并构建新增关系（强制使用自身新建或录入的独立证据，不混借旧关系引用）的草稿操作载荷。
 * @param {object} params 数据集、关系表单、校订理由、证据与两端新建时间点
 * @returns {object} 新增关系草稿操作组载荷
 */
export function buildRelationCreate({ data, form = {}, reason, evidence, newTimepoints = {} }) {
  const type = form.relation_type;
  if (!relationEditable(type)) throw new Error('请选择支持的关系类型');
  if (evidence?.mode != null && evidence.mode !== 'new') throw new Error('新增关系不支持引用已有关系证据');
  const proof = { mode: 'new', citation: String(evidence?.citation ?? '').trim(), quotation: String(evidence?.quotation ?? '').trim(), note: String(evidence?.note ?? '').trim() };
  const proofs = proof.citation || proof.quotation || proof.note ? [proof] : [];
  const points = relationEndpointOptions(data);
  const endpointIds = { subject_id: form.subject_id, object_id: form.object_id };
  const operations = [], created = new Map();
  const entities = new Map((data?.entities || []).filter(entity => !['deleted', 'before'].includes(entity._revision_status)).map(entity => [String(entity.id), entity]));
  for (const key of ['subject_id', 'object_id']) {
    const input = newTimepoints?.[key];
    if (!input) continue;
    const entity = entities.get(String(input.entity_id));
    if (!entity || !['机构', '官职'].includes(entity.type)) throw new Error('新增时间点的实体不存在');
    const time = String(input.time || '').trim(), event = String(input.event || '').trim();
    if (!time || !event) throw new Error('请填写新增时间点的原始纪年和事件');
    const identity = JSON.stringify([String(entity.id), time]);
    let point = created.get(identity);
    if (!point) {
      const id = `tmp:${globalThis.crypto.randomUUID()}`;
      const eventType = input.event_type || 'record', effect = input.lifecycle_effect || 'preserve';
      if (!EVENT_TYPE_OPTIONS.some(item => item.value === eventType) || !LIFECYCLE_EFFECT_OPTIONS.some(item => item.value === effect)) throw new Error('新增时间点的事件类型或机构状态无效');
      const after = {entity_id: entity.id, time, event, event_type: eventType, lifecycle_effect: effect};
      operations.push({action: 'insert', target_table: 'Timepoints', target_id: id, after, evidence: proofs});
      point = {id, ...after, entityId: entity.id, entityType: entity.type};
      created.set(identity, point);
      points.push(point);
    }
    endpointIds[key] = point.id;
  }
  const find = key => points.find(point => String(point.id) === String(endpointIds[key]) && (/^tmp:[\w-]+$/.test(String(point.id)) || (Number.isSafeInteger(Number(point.id)) && Number(point.id) > 0)));
  const source = find('subject_id'), target = find('object_id');
  if (!source || !target) throw new Error('请选择有效的来源和目标时间点');
  if (String(source.id) === String(target.id)) throw new Error('来源和目标不能是同一时间点');
  if (type === '上下级机构' && (source.entityType !== '机构' || target.entityType !== '机构')) throw new Error('上下级关系两端必须都是机构');
  if (type === '上下级机构' && source.entityId === target.entityId) throw new Error('机构不能作为自己的上级');
  if (type === '兼管' && (!['机构', '官职'].includes(source.entityType) || target.entityType !== '机构')) throw new Error('兼管关系须由机构或官职指向机构');
  if (type === '兼管' && source.entityId === target.entityId) throw new Error('机构不能兼管自身');
  if (type === '编制隶属' && (source.entityType !== '机构' || target.entityType !== '官职')) throw new Error('编制隶属必须由机构指向官职');
  if (type === '前后演变' && source.entityType !== target.entityType) throw new Error('前后演变两端须为相同实体类型');
  const after = { relation_type: type, subject_id: source.id, object_id: target.id };
  if (type === '前后演变' || type === '兼管') {
    if ('change_type' in form && String(form.change_type ?? '').trim()) {
      const parsed = parseEditableChangeTypes(normalizeEditableChangeInput(form.change_type), { fallbackGroup: form.change_group || '' });
      after.change_type = parsed.type;
      after.change_group = parsed.group;
      const status = String(form.change_review_status ?? '').trim();
      if (status && !REVIEW_STATES.includes(status)) throw new Error('请选择有效的核查状态');
      after.change_review_status = status || parsed.suggestedStatus;
      if (type === '前后演变' && !('relation_subtype' in form)) {
        const inferred = inferRelationSubtypeFromChangeTypes(parsed.type);
        if (inferred) after.relation_subtype = inferred;
      }
    } else if ('change_review_status' in form && String(form.change_review_status ?? '').trim()) {
      const status = String(form.change_review_status).trim();
      if (!REVIEW_STATES.includes(status)) throw new Error('请选择有效的核查状态');
      after.change_review_status = status;
    }
    if (type === '前后演变' && 'relation_subtype' in form && checkedSubtype(form.relation_subtype)) {
      after.relation_subtype = checkedSubtype(form.relation_subtype);
    }
  }
  if (type === '编制隶属') {
    after.staff_quota = String(form.staff_quota ?? '').trim() || null;
    after.staff_type = String(form.staff_type ?? '').trim() || null;
  }
  const existing = [...(data?.timelineRelations || []), ...(data?.changeRelations || [])];
  if (existing.some(row => row._revision_status !== 'deleted' && row.relation_type === type && String(row.subject_tp_id ?? row.subject_id ?? row.source_timepoint_id) === String(after.subject_id) && String(row.object_tp_id ?? row.object_id ?? row.target_timepoint_id) === String(after.object_id) && String((row.quota_text ?? row.staff_quota) ?? '').trim() === String(after.staff_quota ?? '') && String((row.staff_role ?? row.staff_type) ?? '').trim() === String(after.staff_type ?? ''))) throw new Error('相同关系记录已存在，请编辑原关系');
  return { label: `新增${type}关系`, reason: String(reason ?? '').trim(), operations: [...operations, { action: 'insert', target_table: 'Relationships', after, evidence: proofs }] };
}

// Only preselect entities; historical timepoints remain an explicit user choice.
/**
 * 根据当前画布选中实体集合智能预填新增关系的默认类别及主客体实体 ID。
 * @param {object} data 核心数据集
 * @param {Array<number|string>} [ids=[]] 当前关联实体 ID 列表
 * @param {string|null} [type=null] 指定关系大类
 * @returns {{ relation_type: string, subject_id: string, object_id: string }} 预填选择结果
 */
export function relationCreateSelection(data, ids = [], type = null) {
  const entities = new Map((data?.entities || []).filter(entity => ['机构', '官职'].includes(entity.type)
    && !['deleted', 'before'].includes(entity._revision_status)).map(entity => [String(entity.id), entity]));
  const selected = [...new Set((Array.isArray(ids) ? ids : []).map(String))]
    .map(id => entities.get(id)).filter(Boolean);
  const automaticType = selected.length === 1 && selected[0].type === '官职' ? '编制隶属'
    : selected.length === 2 && selected[0].type !== selected[1].type ? '编制隶属'
    : selected.length === 2 && selected.every(entity => entity.type === '官职') ? '前后演变'
    : '上下级机构';
  const result = { relation_type: type ?? automaticType, subjectEntityId: '', objectEntityId: '' };
  if (!relationEditable(result.relation_type) || !selected.length || selected.length > 2) return result;
  if (selected.length === 1) {
    const entity = selected[0];
    if (result.relation_type === '编制隶属') result[entity.type === '机构' ? 'subjectEntityId' : 'objectEntityId'] = entity.id;
    else if (result.relation_type === '前后演变' || result.relation_type === '兼管' || entity.type === '机构') result.subjectEntityId = entity.id;
    return result;
  }
  let [source, target] = selected;
  if (result.relation_type === '编制隶属') {
    if (source.type === target.type) return result;
    if (source.type === '官职') [source, target] = [target, source];
  } else if (result.relation_type === '上下级机构') {
    if (source.type !== '机构' || target.type !== '机构') return result;
  } else if (result.relation_type === '兼管') {
    if (source.type === '官职' && target.type === '官职') return result;
    if (target.type === '官职') [source, target] = [target, source];
  } else if (source.type !== target.type) return result;
  return { ...result, subjectEntityId: source.id, objectEntityId: target.id };
}
