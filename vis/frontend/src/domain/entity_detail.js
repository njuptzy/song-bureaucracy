import { separateDutyComposition, sourceMentions, entrySourceLabel, mergedSectionNote } from "./dictionary.js";
import { resolveHierarchyContext } from "./hierarchy_model.js";
import { evidenceLinesForKeys, EVENT_TYPE_LABELS } from "./relation.js";
import { timepointOwner } from "../views/evolution_host/use_evolution_host.js";

/**
 * 搜索结果跨年份自动定位工具：当目标实体在当前所选年份不可见时，从其有效时间点中选择最佳可展示年份。
 */
// 搜索可跨年份定位；普通正文点选不使用此规则。只选快照确认可见的记载年份。
/**
 * 按可见性检测回调从实体时间点年份候选中挑选首个能使该实体在图中显现的公元年份。
 * @param {{ timepoints?: Array<object>, isVisible?: (year: number) => boolean, minYear: number, maxYear: number }} options 时间点列表、可见性探测函数与宋代年份上下界
 * @returns {number|null} 命中的目标定位年份或 `null`
 */
export function searchNavigationYear({ timepoints = [], isVisible, minYear, maxYear }) {
  const years = [...new Set(timepoints.flatMap(point => [point.year_start, point.year_end])
    .filter(value => value != null && value !== '' && Number.isFinite(Number(value)))
    .map(Number).map(Math.round)
    .filter(year => year >= minYear && year <= maxYear))]
    .sort((a, b) => a - b);
  return years.find(isVisible) ?? null;
}

/**
 * 左栏词条详情区顶部实体名称与所选年份标签同行/上下折行自适应排版计算工具。
 */
const DEFAULTS = {
  titleX: 99.85,
  titleY: 505.87,
  yearMinX: 189.74,
  yearY: 502.91,
  stackedYearY: 525,
  panelRight: 475.49,
  inlineGap: 12,
  borderGap: 8,
  borderMinX: 308.55,
};

/**
 * 将测量宽度规整为非负有限数值。
 * @param {any} value 原始宽度值
 * @returns {number} 合法非负宽度
 */
function finiteWidth(value) {
  const width = Number(value);
  return Number.isFinite(width) && width > 0 ? width : 0;
}

/**
 * 根据实体标题宽度、年份标签宽度及栏宽判断同行右对齐还是上下双行堆叠排布。
 * @param {object} options 标题宽度、年份宽度、强制折行开关与坐标覆盖项
 * @returns {object} 标题与年份的精确坐标及总头部高度
 */
export function detailHeaderLayout({ titleWidth, yearWidth, forceStacked = false, ...overrides }) {
  const geometry = { ...DEFAULTS, ...overrides };
  const naturalTitleWidth = finiteWidth(titleWidth);
  const naturalYearWidth = finiteWidth(yearWidth);
  const titleRight = geometry.titleX + naturalTitleWidth;
  const inlineYearX = Math.max(
    geometry.yearMinX,
    titleRight + geometry.inlineGap,
  );
  const inline = !forceStacked && inlineYearX + naturalYearWidth <= geometry.panelRight;
  const yearX = inline ? inlineYearX : geometry.titleX;
  const yearY = inline ? geometry.yearY : geometry.stackedYearY;
  const headerRight = inline
    ? yearX + naturalYearWidth
    : Math.max(titleRight, yearX + naturalYearWidth);
  const borderStartX = Math.min(
    geometry.panelRight,
    Math.max(geometry.borderMinX, headerRight + geometry.borderGap),
  );

  return {
    titleX: geometry.titleX,
    titleY: geometry.titleY,
    yearX,
    yearY,
    borderStartX,
    stacked: !inline,
  };
}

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
    .map((item) => `${item.time || "时间未明"}：${item.event || "未载事件"}`)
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

/**
 * 实体单字身份徽标（“统 / 机 / 官 / 吏”）判定工具：优先采用结构化人员系统字段，其次参考当年编制属性。
 */
// 详情标题前的类型徽标：统称为“统”，机构为“机”，官职实体再按人员类型分“官”“吏”。
// 库中实体只分机构、官职两类，“都料”“专知官”这类吏额也记为官职；是否为吏看人员类型字段：
// 先看当年截面里以它为官职端的编制（staff_type），再看它当年及以前最近一个时间点的 attr_officer_type，
// 再退到它在各年份的全部编制记载，都没有可判的才作官。字段含“吏、公人、职役、胥”且不含“官”者为吏；“官或公吏”之类仍作官。
const CLERK = /吏|公人|职役|胥/;

/**
 * 从人员系统或编制类型文本中识别“官”或“吏”分类。
 * @param {string} text 属性文本
 * @returns {'官'|'吏'|null} 官吏分类结果
 */
export function personnelKind(text) {
  const value = String(text || "").trim();
  if (!value) return null;
  if (value.includes("官")) return "官";
  return CLERK.test(value) ? "吏" : null;
}

/**
 * 综合多条编制边对同一官职的官吏性质记录（一致时返回对应字，官吏兼见返回 `'兼'`）。
 * @param {Array<object>} edges 编制归属边数组
 * @param {number} entityId 官职实体 ID
 * @returns {'官'|'吏'|'兼'|null} 综合判定单字
 */
function staffVerdict(edges, entityId) {
  const kinds = edges
    .filter((edge) => edge.official === entityId)
    .map((edge) => personnelKind(edge.staff_type))
    .filter(Boolean);
  if (!kinds.length) return null;
  return kinds.every((kind) => kind === "吏") ? "吏" : "官";
}

/**
 * 计算指定实体在界面搜索框与详情标题前展示的单字身份徽标。
 * @param {object|null} entity 实体对象
 * @param {object} [context={}] 当年编制边、全量编制边、时间点与统称集合上下文
 * @returns {string|null} 单字徽标（`'统'|'机'|'官'|'吏'|'兼'`）或 `null`
 */
export function entityRoleLetter(entity, { staffEdges = [], allStaffEdges = [], timepoints = [], year = null, collectiveIds = null } = {}) {
  // 统称（如“三司二十四案”）是一组机构的总称，不是单个机构，徽标作“统”
  if (entity && collectiveIds?.has?.(entity.id)) return "统";
  if (entity?.type === "机构") return "机";
  if (entity?.type !== "官职") return null;
  // 补抽的人员系统是结构化判断，优先于编制人员类型和旧的官吏类别文字
  const systems = timepoints
    .filter((point) => point.attr_system)
    .sort((a, b) => (a.year_start ?? -Infinity) - (b.year_start ?? -Infinity));
  const systemPoint = (Number.isFinite(year) ? systems.filter((point) => (point.year_start ?? -Infinity) <= year) : systems).at(-1) ?? systems[0];
  if (systemPoint) return systemPoint.attr_system === "吏人" ? "吏" : "官";
  const current = staffVerdict(staffEdges, entity.id);
  if (current) return current;
  const dated = timepoints
    .filter((point) => personnelKind(point.attr_officer_type))
    .sort((a, b) => (a.year_start ?? -Infinity) - (b.year_start ?? -Infinity));
  const upToYear = Number.isFinite(year) ? dated.filter((point) => (point.year_start ?? -Infinity) <= year) : dated;
  const point = upToYear.at(-1) ?? dated[0];
  if (point) return personnelKind(point.attr_officer_type);
  return staffVerdict(allStaffEdges, entity.id) || "官";
}

/**
 * 实体制度档案提取工具：从时间点序列中归类整理别称、品秩阶官、职掌记述与任用资格记录及其各自引文。
 */
// 侧栏“制度信息”：把补抽得到的别称、官职类别、品级、职掌与任职形态整理成按实体的展示行。
// 只读结构化字段（attr_nature / attr_system / attr_grade 与 entityProfiles），不从事件文字推断。
/**
 * 生成时间点的稳定纪年排序二元键 `[sort_order ?? year_start, id]`。
 * @param {object} point 时间点记录
 * @returns {[number, number]} 排序键数组
 */
const sortKey = point => [point.sort_order ?? point.year_start ?? Number.MAX_SAFE_INTEGER, point.id];

/**
 * 按纪年先后与 ID 升序比较两个时间点。
 * @param {object} a 时间点 A
 * @param {object} b 时间点 B
 * @returns {number} 比较差值
 */
function byTime(a, b) {
  const [x1, x2] = sortKey(a), [y1, y2] = sortKey(b);
  return x1 - y1 || x2 - y2;
}

/**
 * 提取时间点的原始纪年字符串（未载时返回 `'时间未载'`）。
 * @param {object|null} point 时间点记录
 * @returns {string} 纪年展示文本
 */
const timeText = point => point?.raw_time || point?.time || '时间未载';

const DUTY_ACTION_LABELS = {
  assign: '承接',
  revoke: '转出/罢止',
  attest: '见掌',
};

/**
 * 将单条规范职事的跨体归属步骤整理为简洁流转链文案（如 `御药院(转出/罢止) → 尚药局(承接·共掌)`）。
 * @param {object} dutyFlow 规范职事流对象
 * @returns {string} 职事流转链摘要
 */
export function formatDutyFlowTrail(dutyFlow = {}) {
  const steps = Array.isArray(dutyFlow?.flow) ? dutyFlow.flow : [];
  if (!steps.length) return '';
  return steps.map((step) => {
    const act = DUTY_ACTION_LABELS[step.edgeAction] || step.edgeAction || '见掌';
    const meta = [step.time, act, step.isShared ? '共掌' : ''].filter(Boolean).join('·');
    return meta ? `${step.holderTitle || '未载'}（${meta}）` : (step.holderTitle || '未载');
  }).join(' → ');
}

/**
 * 汇总指定实体名下的别称、品秩、职掌、职事脉线、同体异名与冲突提示分栏条目列表。
 * @param {object} data 核心数据集
 * @param {number|string} entityId 目标实体 ID
 * @returns {{ aliases: Array<object>, classes: Array<object>, duties: Array<object>, dutyFlows: Array<object>, dutyHolders: Array<object>, appointments: Array<object>, canonicalSiblings: Array<object>, conflicts: Array<object> }}
 */
export function entityProfileRows(data, entityId) {
  const key = String(entityId);
  const points = [...(data?.preSongTimepoints?.[key] || []), ...(data?.timepoints?.[key] || [])].sort(byTime);
  const pointById = new Map(points.map(point => [String(point.id), point]));
  const profile = data?.entityProfiles?.[key] || { aliases: [], facts: [] };
  const cite = (prefix, id) => data?.citations?.[`${prefix}${id}`] || [];

  // 同一时期的任用性质、人员系统、品级合成一行
  const classes = points
    .filter(point => point.attr_nature || point.attr_system || point.attr_grade)
    .map(point => ({
      id: point.id, time: timeText(point),
      nature: point.attr_nature || '', system: point.attr_system || '', grade: point.attr_grade || '',
      citations: cite('T', point.id),
    }));

  const facts = (profile.facts || []).map(fact => ({
    ...fact,
    // 只显示原文时间；无时间的事实挂在首个时间点上，不能借用那个点的纪年
    time: fact.raw_time || '时间未载',
    dutyState: pointById.get(String(fact.timepoint_id))?.duty_state || '',
    citations: cite('F', fact.id),
  }));
  const order = fact => pointById.has(String(fact.timepoint_id)) ? points.indexOf(pointById.get(String(fact.timepoint_id))) : Number.MAX_SAFE_INTEGER;
  facts.sort((a, b) => order(a) - order(b) || a.id - b.id);

  const emptyDuties = points
    .filter(point => point.duty_state === 'none')
    .map(point => ({
      id: `duty-none-${point.id}`,
      timepoint_id: point.id,
      time: timeText(point),
      dutyState: 'none',
      content: '无职事（名存实废）',
      citations: cite('T', point.id),
    }));

  const dutyFlows = (profile.dutyFlows || []).map((df) => {
    const flowCitations = [];
    for (const step of df.flow || []) {
      if (step.quotation || step.citation) {
        flowCitations.push({ quotation: step.quotation || '', citation: step.citation || '' });
      }
    }
    return {
      ...df,
      trailText: formatDutyFlowTrail(df),
      citations: flowCitations,
    };
  });

  return {
    aliases: (profile.aliases || []).map(alias => ({ ...alias, citations: cite('A', alias.id) })),
    canonicalSiblings: profile.canonicalSiblings || [],
    classes,
    duties: [...emptyDuties, ...facts.filter(fact => fact.fact_type === 'duty')].sort((a, b) => order(a) - order(b)),
    dutyFlows,
    dutyHolders: facts.filter(fact => fact.fact_type === 'duty_holder'),
    appointments: facts.filter(fact => fact.fact_type === 'appointment'),
    conflicts: profile.conflicts || [],
  };
}

/**
 * 判断实体制度信息分栏中是否至少含有一条可展示内容。
 * @param {object|null} rows `entityProfileRows` 返回结果
 * @returns {boolean} 是否有非空制度信息
 */
export function hasProfileContent(rows) {
  return Boolean(rows && (
    rows.aliases.length
    || rows.canonicalSiblings?.length
    || rows.classes.length
    || rows.duties.length
    || rows.dutyFlows?.length
    || rows.dutyHolders?.length
    || rows.appointments.length
    || rows.conflicts?.length
  ));
}

/**
 * 右栏实体关系明细索引构建工具：整理实体参与的全部上下级、编制与演变关系及其自身引文和端点时间标签。
 */
// Read the stored directed relationships, without choosing one display parent
// or filtering by the currently selected year. Endpoints are timepoint IDs.
// Build once per data snapshot; all focused entities share these rows/indexes.
/**
 * 格式化关系端点时间点的原始纪年与已确证公元年份括号标注（不为未知纪年伪造年份）。
 * @param {object|null} point 关系端点时间点
 * @returns {string} 格式化后的纪年标签
 */
export function relationTimeLabel(point) {
  const raw = point?.raw_time || point?.time || '时间未载';
  const start = point?.year_start, end = point?.year_end;
  // 只使用已有纪年解析，不把未知日期的占位年份显示成事实。
  if (!['exact', 'range', 'bounded'].includes(point?.time_type) || !Number.isFinite(start)) return raw;
  const year = value => value < 0 ? `公元前${Math.abs(value)}` : String(value);
  const range = Number.isFinite(end) && end > start ? `${year(start)}—${year(end)}年` : `${year(start)}年`;
  const label = point.time_type === 'bounded'
    ? (Number.isFinite(end) && end > start ? `约${range}` : `推定锚点${range}`)
    : range;
  return `${raw}（${label}）`;
}

/**
 * 为整个核心数据集构建按实体分组的关系明细视图索引与原始关系查找表。
 * @param {object} data 核心数据集
 * @returns {{ rowsByEntity: Map<string, Array<object>>, rawRelations: Map<string, object>, pointLabels: Map<string, string> }} 实体关系索引对象
 */
export function createEntityRelationIndex(data) {
  const entities = new Map((data?.entities || []).map(entity => [String(entity.id), entity]));
  const points = new Map(), owners = new Map();
  for (const [ownerId, list] of [...Object.entries(data?.preSongTimepoints || {}), ...Object.entries(data?.timepoints || {})]) {
    for (const point of list || []) {
      const id = String(point.id);
      points.set(id, point);
      owners.set(id, Number(ownerId));
    }
  }
  const changes = new Map((data?.changeRelations || []).map(relation => [String(relation.id), relation]));
  const rowsByEntity = new Map(), rowsById = new Map(), rawRelations = new Map(), seenByEntity = new Map();
  const rawTime = point => point?.raw_time || point?.time || '时间未载';
  for (const relation of data?.timelineRelations || []) {
    const key = String(relation.id);
    if (!rawRelations.has(key)) rawRelations.set(key, relation);
    const sourceKey = String(relation.subject_id), targetKey = String(relation.object_id);
    const source = points.get(sourceKey), target = points.get(targetKey);
    const sourceId = owners.get(sourceKey), targetId = owners.get(targetKey);
    // Self-relations occur only once. Deduplicate per entity, as the previous
    // query did, even if malformed repeated relation IDs have other endpoints.
    const entityKeys = [...new Set([String(sourceId), String(targetId)])]
      .filter(id => !seenByEntity.get(id)?.has(key));
    if (!entityKeys.length) continue;
    const citations = data?.citations?.[`R${key}`] || [];
    const quotation = [...new Set(citations.map(citation => citation.quotation).filter(Boolean))].join('\n');
    const change = changes.get(key);
    const row = {
      id: relation.id,
      type: change?.display_relation_type || relation.relation_type || '关系类型未载',
      changeGroup: String(relation.change_group ?? change?.change_group ?? '').trim(),
      changeType: String(relation.change_type ?? change?.change_type ?? '').trim(),
      changeReviewStatus: String(relation.change_review_status ?? change?.change_review_status ?? '').trim(),
      sourceId: sourceId ?? null,
      targetId: targetId ?? null,
      sourceTitle: entities.get(String(sourceId))?.title || '来源实体未载',
      targetTitle: entities.get(String(targetId))?.title || '目标实体未载',
      sourceTime: rawTime(source), targetTime: rawTime(target),
      sourceTimeLabel: relationTimeLabel(source), targetTimeLabel: relationTimeLabel(target),
      quotation, citations,
      staffQuota: relation.staff_quota ?? null,
      staffType: relation.staff_type || '',
      staffRole: relation.staff_role || '',
      quotaText: relation.quota_text || '',
      edgeAction: relation.edge_action || '',
      controlMode: relation.control_mode || '',
      quotaScope: relation.quota_scope || '',
      axis: relation.axis || '',
      op: relation.op || '',
      edgeKind: relation.edge_kind || '',
      subtypeCode: relation.subtype_code ?? null,
    };
    if (!rowsById.has(key)) rowsById.set(key, row);
    for (const id of entityKeys) {
      if (!rowsByEntity.has(id)) { rowsByEntity.set(id, []); seenByEntity.set(id, new Set()); }
      rowsByEntity.get(id).push(row);
      seenByEntity.get(id).add(key);
    }
  }
  return { entities, rowsByEntity, rowsById, rawRelations };
}

/**
 * 查询单个实体关联的全部格式化关系明细行。
 * @param {object} data 核心数据集
 * @param {number|string} entityId 目标实体 ID
 * @returns {Array<object>} 关系明细行列表
 */
export function entityRelationDetails(data, entityId) {
  return createEntityRelationIndex(data).rowsByEntity.get(String(entityId)) || [];
}

/**
 * 沿革视图与层级/编制画布之间的往返上下文解析工具：计算距入口年份偏移、时间点关联编制边及返回层级时的目标机构定位。
 */

/**
 * 将输入值解析并四舍五入为有限整数公元年份。
 * @param {any} value 原始年份值
 * @returns {number|null} 整数年份或 `null`
 */
function finiteYear(value) {
  if (value === null || value === undefined || value === "") return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.round(numeric) : null;
}

/**
 * 将数字字符串或数值规整为统一实体/时间点 ID。
 * @param {any} value 原始 ID
 * @returns {number|string|null} 规整后的 ID
 */
function normalizeId(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : value ?? null;
}

/**
 * 按优先级从事件或时间点对象的多个候选年份字段中提取发生年份。
 * @param {object|null} event 事件或时间点对象
 * @returns {number|null} 公元年份或 `null`
 */
function eventYear(event) {
  return finiteYear(
    event?.effectiveYear
      ?? event?.effective_year
      ?? event?.eventYear
      ?? event?.year
      ?? event?.yearStart
      ?? event?.year_start,
  );
}

/**
 * 格式化事件年份相对于进入沿革前基准年份的前后年数差文案。
 * @param {number|null} entryYear 入口基准年份
 * @param {number|null} eventYearValue 事件发生年份
 * @returns {string} 如 `'同年'`、`'+5年'` 或 `'-12年'` 的偏移描述
 */
export function formatYearOffset(entryYear, eventYearValue) {
  const entry = finiteYear(entryYear);
  const event = finiteYear(eventYearValue);
  if (entry == null || event == null) return "距入口年份未定";
  const offset = event - entry;
  if (offset === 0) return "同年";
  return `${offset > 0 ? "+" : ""}${offset}年`;
}

/**
 * 计算事件年份与入口基准年份的整数差值。
 * @param {number|null} entryYear 入口基准年份
 * @param {number|null} eventYearValue 事件发生年份
 * @returns {number|null} 年份差值或 `null`
 */
export function yearOffset(entryYear, eventYearValue) {
  const entry = finiteYear(entryYear);
  const event = finiteYear(eventYearValue);
  return entry == null || event == null ? null : event - entry;
}

/**
 * 构造沿革视图当前选中事件或区间相对于入口年份的比较摘要。
 * @param {object|null} selectedItem 选中的沿革项
 * @param {number|null} entryYear 入口基准年份
 * @returns {object|null} 年份比较信息对象
 */
export function evolutionSelectionComparison(selectedItem, entryYear) {
  if (!selectedItem?.item) return null;
  if (selectedItem.kind === "timepoint" || selectedItem.kind === "composite-event") {
    const year = eventYear(selectedItem.item);
    return {
      kind: "timepoint",
      year,
      offset: yearOffset(entryYear, year),
      label: formatYearOffset(entryYear, year),
    };
  }
  if (selectedItem.kind !== "relation") return null;
  const endpoints = [
    ...(selectedItem.item.sourcePoints || []).map((point) => ({ ...point, role: "source" })),
    ...(selectedItem.item.targetPoints || []).map((point) => ({ ...point, role: "target" })),
  ].map((point) => {
    const year = eventYear(point);
    return {
      role: point.role,
      entityId: normalizeId(point.entityId),
      timepointId: normalizeId(point.timepointId),
      year,
      offset: yearOffset(entryYear, year),
      label: formatYearOffset(entryYear, year),
    };
  });
  return { kind: "relation", endpoints };
}

/**
 * 筛选与指定官职及演变时间点关联的编制归属边列表。
 * @param {{ officialId: number|string, timepointId?: number|string, staffEdges?: Array<object>, snapshotStaffEdges?: Array<object> }} options 查询条件与边集
 * @returns {Array<object>} 匹配的编制边数组
 */
export function staffEdgesForEvolutionTimepoint({
  officialId,
  timepointId,
  staffEdges = [],
  snapshotStaffEdges = [],
}) {
  const normalizedOfficialId = normalizeId(officialId);
  const normalizedTimepointId = normalizeId(timepointId);
  const activeEdges = snapshotStaffEdges.filter((edge) => (
    normalizeId(edge.official ?? edge.official_id) === normalizedOfficialId
  ));
  const directInstitutionIds = new Set(
    staffEdges
      .filter((edge) => (
        normalizeId(edge.official ?? edge.official_id) === normalizedOfficialId
        && (edge.states || []).some((state) => (
          normalizeId(state.object_timepoint_id ?? state.objectTimepointId)
            === normalizedTimepointId
        ))
      ))
      .map((edge) => normalizeId(edge.org ?? edge.institution))
      .filter((id) => id != null),
  );
  if (!directInstitutionIds.size) return activeEdges;
  return activeEdges.filter((edge) => (
    directInstitutionIds.has(normalizeId(edge.org ?? edge.institution))
  ));
}

/**
 * 解析从官职或机构沿革上下文返回层级视图时的全部候选承载机构上下文。
 * @param {object} options 目标实体 ID、实体表、层级边、编制边与当前存续集合
 * @returns {Array<object>} 候选返回机构上下文列表
 */
export function resolveHierarchyReturnContexts({
  entityId,
  entities = [],
  hierarchyEdges = [],
  staffEdges = [],
  activeEntityIds = null,
}) {
  const entityMap = entities instanceof Map
    ? entities
    : new Map(entities.map((entity) => [normalizeId(entity.id), entity]));
  const requestedId = normalizeId(entityId);
  const requested = entityMap.get(requestedId) || null;
  if (!requested) return [];

  const institutions = requested.type === "机构"
    ? [requested]
    : staffEdges
      .filter((edge) => (
      normalizeId(edge.official) === requestedId
      || normalizeId(edge.official_id) === requestedId
      ))
      .map((edge) => entityMap.get(normalizeId(edge.org ?? edge.institution)) || null)
      .filter(Boolean);
  const uniqueInstitutions = [...new Map(
    institutions.map((institution) => [normalizeId(institution.id), institution]),
  ).values()];

  return uniqueInstitutions.map((institution) => {
    const context = resolveHierarchyContext(institution.id, hierarchyEdges, entityMap);
    const active = activeEntityIds == null
      ? true
      : activeEntityIds instanceof Set
        ? activeEntityIds.has(institution.id)
        : activeEntityIds.includes(institution.id);
    return {
      requestedEntityId: requested.id,
      institutionId: institution.id,
      institutionTitle: institution.title || "",
      rootId: context.root?.id ?? institution.id,
      path: context.path,
      active,
    };
  });
}

/**
 * 当唯一确定单个承载机构时返回该层级返回上下文，否则返回 `null`。
 * @param {object} options 同 `resolveHierarchyReturnContexts` 参数
 * @returns {object|null} 唯一返回上下文或 `null`
 */
export function resolveHierarchyReturnContext(options) {
  const contexts = resolveHierarchyReturnContexts(options);
  return contexts.length === 1 ? contexts[0] : null;
}

/**
 * 机构沿革图（`institution-evolution`）事件焦点详情提取模块：按原始纪年匹配相关引文分句并合并职官端与本机构端时间点记载。
 */

/**
 * 从词条长原文中优先截取包含目标年号纪年的分句，未命中时回退至全文。
 * @param {string} text 原始记载文本
 * @param {string} rawTime 原始帝号年号纪年字符串
 * @returns {string} 匹配的相关引文片段
 */
function relevantQuotation(text, rawTime) {
  const key = /([\u4e00-\u9fff]{2}(?:元|[〇一二三四五六七八九十]+)年)/.exec(String(rawTime || "").replace(/^[北南]宋/, ""))?.[1];
  const clauses = (String(text || "").match(/[^。；]+[。；]?/g) || []).map((item) => item.replace(/^[①-⑳\s]+/, "").trim()).filter(Boolean);
  const picked = key ? clauses.filter((item) => item.includes(key)) : [];
  const kept = picked.length ? picked : clauses;
  const bare = (item) => item.replace(/（[^）]*）|\([^)]*\)/g, "").replace(/[，。；、：“”\s]/g, "");
  // 另一句包含本句且更完整（正文更长，或正文相同而带出处），或与前面某句完全相同，本句即删
  const covers = (other, item) => bare(other).includes(bare(item))
    && (bare(other).length > bare(item).length || other.length > item.length);
  return kept.filter((item, index) => !kept.some((other, j) => j !== index && (covers(other, item) || (other === item && j < index))))
    .join("").replace(/；$/, "。");
}

/**
 * 构建沿革图选中事件图标在宿主左栏详情区展示的时间点与引文列表载荷。
 * @param {{ data: object, focus: object, selectedId: number, entityMap: Map<number, object> }} params 数据集与事件焦点上下文
 * @returns {object|null} 事件详情展示载荷
 */
export function evolutionEventDetailPayload({ data, focus, selectedId, entityMap }) {
  if (!focus || selectedId !== focus.entityId) return null;
  const entity = entityMap.get(focus.entityId);
  // 职官一方的记载是图标本身所记的事，排在前面；本机构同日的记载随后
  const points = [
    ...(focus.others || []).map((item) => ({ ...(data.timepoints?.[String(item.owner)] || []).find((point) => String(point.id) === String(item.id)), owner: item.owner }))
      .filter((point) => point.id != null),
    ...(data.timepoints?.[String(focus.entityId)] || []).filter((point) => focus.ids.includes(Number(point.id))),
  ].filter((point) => !focus.primary?.length || focus.primary.includes(String(point.id)));
  if (!entity || !points.length) return null;
  const effects = { activate: "启用（存续开始）", deactivate: "罢废（存续结束）", preserve: "普通记载（延续）", ignore: "拟议未行", attest: "见存（此时存在，不表示起止）" };
  // 几条记载常引同一段原文：已列过的不再重复
  const shown = new Set();
  const fresh = (text) => (shown.has(text) ? false : (shown.add(text), true));
  const sections = points.flatMap((point) => {
    const evidence = evidenceLinesForKeys(data, [`T${point.id}`], "");
    const quotation = evidence.quotation.startsWith("当前记录没有") ? evidence.quotation
      : relevantQuotation(evidence.quotation, point.raw_time || point.time);
    const evidenceFresh = fresh(quotation);
    // 草稿里新建的关系与时间点编号是“tmp:…”字符串，按字符串比对；
    // 若焦点已指明关系集合则只列对应关系，若焦点显式不含关系（机构自身事件图标）则排除借用本时间点作锚点的无关编制隶属
    const focusedRelIds = Array.isArray(focus.relationIds) ? new Set(focus.relationIds.map(String)) : null;
    const relations = (data.timelineRelations || []).filter((row) => {
      const touches = String(row.subject_id ?? row.source_timepoint_id) === String(point.id)
        || String(row.object_id ?? row.target_timepoint_id) === String(point.id);
      if (!touches) return false;
      if (focusedRelIds && focusedRelIds.size > 0) return focusedRelIds.has(String(row.id));
      if (focusedRelIds && focusedRelIds.size === 0 && !point.owner && row.relation_type === "编制隶属") return false;
      return true;
    });
    const relationText = relations.map((row) => {
      // 两端机构：演变关系自带两端；其余按端点时间点所属的机构查
      const change = (data.changeRelations || []).find((item) => String(item.id) === String(row.id));
      const ends = (change ? [change.source, change.target] : [timepointOwner(data, row.subject_id), timepointOwner(data, row.object_id)])
        .map((id) => entityMap.get(Number(id))?.title || "未载");
      const quota = row.staff_quota != null && row.staff_quota !== "" ? `（${row.staff_quota}员）` : "";
      const fineRelType = String(row.change_type ?? change?.change_type ?? "").trim();
      const kind = (fineRelType && fineRelType !== "待核" && fineRelType !== "非变化" ? fineRelType : "")
        || row.relation_subtype || change?.relation_subtype || String(change?.display_relation_type || row.relation_type).replace(/（[^）]*）/g, "");
      return `${kind}：${ends.join(" → ")}${quota}`;
    }).join("；");
    const finePointType = String(point.change_type || "").trim();
    const pointStatus = String(point.change_review_status || "").trim();
    const pointTypeLabel = (finePointType && finePointType !== "待核" && finePointType !== "非变化")
      ? finePointType
      : (EVENT_TYPE_LABELS[point.event_type] || "一般记载");
    const statusSuffix = pointStatus === "待核" || pointStatus === "非变化" ? `（${pointStatus}）` : "";
    return [
      { label: point.owner ? `${entityMap.get(point.owner)?.title || ""}记载：` : "记载：", value: `${point.raw_time || point.time || "年月未载"}　${String(point.event || "未载事件").trim()}` },
      { label: "类型：", value: `${pointTypeLabel}${statusSuffix}；${effects[point.lifecycle_effect] || "普通记载（延续）"}` },
      ...(relationText ? [{ label: "牵涉关系：", value: relationText }] : []),
      ...(evidenceFresh ? [{ label: "原文：", value: quotation }, { label: "出处：", value: evidence.source }]
        : [{ label: "原文：", value: "同上（见前条原文）" }]),
    ];
  });
  return { title: `${entity.title}的记载`, year: points.map((point) => point.raw_time || point.time).filter(Boolean).join("、") || "年月未载",
    yearBelowTitle: true, sections };
}
