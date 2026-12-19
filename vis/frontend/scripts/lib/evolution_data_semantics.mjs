/**
 * 机构沿革关系语义分类器与时间确定性标注规则库：严格区分改名、并入、合并、分设、复置与职事移交（职责移交不自动推导机构废止）。
 */
import { timepointMoment } from "../../src/domain/snapshot.js";
// 展示标签只读已经带证据的语义；不再把后继时间点类型当作关系类型。
const KINDS = new Set(["rename", "reorganize", "merge", "incorporate", "split", "duty_transfer", "affiliation_change", "unclassified"]);
const LABELS = {
  rename: "改名", reorganize: "改置／改称", merge: "合并", incorporate: "并入",
  split: "分拆", duty_transfer: "职掌移交", affiliation_change: "改隶", unclassified: "前后演变（未分类）",
};
/**
 * 读取连接边的标准语义分类枚举（未知类别统一归为 `'unclassified'`）。
 * @param {object|null} link 沿革连接边对象
 * @returns {string} 语义分类标识
 */
export function relationKind(link) {
  const kind = link?.semanticKind ?? link?.classification?.kind;
  return KINDS.has(kind) ? kind : "unclassified";
}
/**
 * 获取沿革连接边语义分类对应的中文短标签。
 * @param {object|null} link 沿革连接边对象
 * @returns {string} 中文关系标签
 */
export const relationLabel = (link) => LABELS[relationKind(link)];
/**
 * 判断连接边是否属于合并或并入（`merge` / `incorporate`）语义。
 * @param {object|null} link 沿革连接边对象
 * @returns {boolean} 是否为并入/合并类关系
 */
export const isMerge = (link) => ["merge", "incorporate"].includes(relationKind(link));
/**
 * 判断连接边是否属于分设/拆分（`split`）语义。
 * @param {object|null} link 沿革连接边对象
 * @returns {boolean} 是否为拆分类关系
 */
export const isSplit = (link) => relationKind(link) === "split";
/**
 * 判断连接边是否属于同一机构前后改名（`rename`）延续语义。
 * @param {object|null} link 沿革连接边对象
 * @returns {boolean} 是否为改名同一关系
 */
export const isIdentity = (link) => relationKind(link) === "rename";

/**
 * 格式化存续区间末端的去向说明标签（如并入某机构、改称某名、职能移交等）。
 * @param {object|null} intervalOrExit 存续区间或 `exit` 描述对象
 * @returns {string} 区间末端去向中文文案
 */
export function intervalExitLabel(intervalOrExit) {
  const exit = intervalOrExit?.exit ?? intervalOrExit;
  if (!exit?.kind && !exit?.semanticKind) return "";
  const destination = (exit.to || []).map((item) => item.title).filter(Boolean).join("、");
  switch (exit.semanticKind) {
    case "abolish": return exit.timeBasis?.status === "inferred" ? "撤销（库中推定记录）" : "撤销";
    case "rename": return destination ? `改名为${destination}` : "改名";
    case "merge": return "合并后终止";
    case "incorporate": return destination ? `并入${destination}后终止` : "并入后终止";
    case "split": return "分拆后终止";
    case "duty_transfer": return "职事移交并终止";
    case "lifecycle_end": return exit.timeBasis?.status === "inferred" ? "本机构记录终止（推定；承接类别未定）" : "本机构记录终止（承接类别未定）";
    case "affiliation_change": return destination ? `改隶${destination}` : "改隶";
    case "scope_exit": return "退出本图显示范围（非废止结论）";
    case "unknown": return "去向或终止时间未定";
    default: return "退出原因待核";
  }
}

/**
 * 格式化存续区间的起止原始纪年标签（明确标出推定纪年与无纪年仅示意范围的虚线段）。
 * @param {object|null} span 存续区间对象
 * @returns {string} 起止时间说明文本
 */
export function intervalTimeLabel(span) {
  if (span?.displayOnly || span?.timeBasis?.status === "display_only") return "年月未定（虚线仅示关系范围）";
  const first = `${span?.startLabel || "起点未载"}${span?.startTemporalStatus === "inferred" ? "（推定）" : ""}`;
  const last = `${span?.endLabel || "终点未载"}${span?.endTemporalStatus === "inferred" ? "（推定）" : ""}`;
  const suffix = span?.timeBasis?.status === "snapshot" ? "（截面显示段）" : "";
  return `${first}—${last}${suffix}`;
}

// 与现有截面计算共用时间坐标，包括“宋前期”等 bounded 纪年的计算锚点。
export const temporalMoment = timepointMoment;

/**
 * 分析关系主体端与客体端时间点的时间一致性、推定性质及展示依据状态。
 * @param {object|null} source 主体端时间点
 * @param {object|null} target 客体端时间点
 * @returns {object} 时间依据状态与诊断说明
 */
export function relationTemporalBasis(source, target) {
  const sourceMoment = temporalMoment(source);
  const targetMoment = temporalMoment(target);
  const sameTime = sourceMoment != null && targetMoment != null && Math.abs(sourceMoment - targetMoment) < 1e-8;
  const inferred = [source, target].some((point) => /据\s*CBDB|据.*(?:推定|定在)|推测|推定|年前后/.test(point?.event || ""));
  let status;
  if (inferred) status = "inferred";
  else if (sourceMoment == null && targetMoment == null) status = "undated";
  else if (sourceMoment == null || targetMoment == null || source?.time_type !== "exact" || target?.time_type !== "exact") status = "anchored";
  else status = sameTime ? "exact" : "asynchronous";
  return { status, sourceMoment, targetMoment, sameTime, sourceTime: source?.raw_time || source?.time || "", targetTime: target?.raw_time || target?.time || "" };
}

/**
 * 汇总一组边界时间点的最严格时间确定性状态（区分史料实载、现代推定与未载）。
 * @param {Array<object>} points 边界时间点数组
 * @returns {'attested'|'inferred'|'bounded'|'unattested'} 边界时间确定性等级
 */
export function boundaryTemporalStatus(points) {
  if (!points?.length) return "unattested";
  const statuses = points.map((point) => relationTemporalBasis(point, point).status);
  // A normalized exact year may come from a modern inference, e.g. CBDB postings.
  // That explicit inference must survive even if another same-year record is exact.
  if (statuses.includes("inferred")) return "inferred";
  if (statuses.every((status) => status === "exact")) return "exact";
  if (statuses.includes("anchored")) return "anchored";
  return "undated";
}

// 仅用于匹配，所有原文仍逐字保存在输出 quotation/citations 中。
/**
 * 将常见异体繁体官制字归一为简体以便匹配引文操作动词（仅用于内部分类，不修改保存的原始引文）。
 * @param {string} text 输入古籍文本
 * @returns {string} 异体字归一后的辅助匹配文本
 */
function plain(text) {
  const chars = { 並: "并", 併: "并", 為: "为", 復: "复", 歸: "归", 稱: "称", 計: "计", 總: "总", 罷: "罢", 廢: "废", 軍: "军", 糧: "粮", 庫: "库", 鐵: "铁", 鹽: "盐", 戶: "户", 隸: "隶", 職: "职" };
  return String(text || "").replace(/[並併為復歸稱計總罷廢軍糧庫鐵鹽戶隸職]/g, (c) => chars[c]).replace(/[（(]\d+[）)]/g, "").replace(/\s+/g, "");
}
/**
 * 识别引文文本中出现的制度操作动词类别集合（如并入、合并、分置、改称、职事移交等）。
 * @param {string} text 引文文本
 * @returns {Set<string>} 识别出的操作类别集合
 */
function operations(text) {
  const value = plain(text);
  const found = new Set();
  if (/(?:职事|职掌|之职).{0,12}(?:归|移交|转归)/.test(value)) found.add("duty_transfer");
  if (/并入|并归|兼并|接收/.test(value)) found.add("incorporate");
  if (/合并|合而为一|合为|复并|合[^。；]{1,35}(?:为|而置)|并(?!入|归)[^。；]{1,30}为/.test(value)) found.add("merge");
  if (/分出|复分|一分为|分为|分置|析出|分[^。；]{1,25}为/.test(value)) found.add("split");
  if (/改名|改称|复称|复为|后称/.test(value)) found.add("rename");
  if (/改为|改置|改[^。；]{1,22}为|罢[^。；]{1,25}为|以[^。；]{1,20}为(?:上界|下界)/.test(value)) found.add("reorganize");
  return found;
}
// Elliptical dictionary wording: only accept these additional forms when the
// named destination of this relationship occurs in the same passage. They do
// not create operation candidates: the current endpoint event must supply one.
/**
 * 核查具体引文句段是否明确支持针对目标机构名称的指定演变操作。
 * @param {string} passage 引文段落
 * @param {string} kind 待核查语义类别
 * @param {object} relation 关系上下文（含 `targetTitle` 等）
 * @returns {boolean} 引文是否构成直接支撑
 */
function supportsNamedOperation(passage, kind, relation) {
  const text = plain(passage);
  const target = plain(relation.targetTitle);
  if (!target || !text.includes(target)) return false;
  if (kind === "incorporate") {
    return /并于[^。；，,]{1,30}|并[^。；，,]{1,30}入[^。；，,]{1,30}/.test(text);
  }
  if (kind === "split") {
    // "分西绫锦院、东绫锦院" omits 为; "分隶甲、乙" is affiliation, not splitting.
    return /分(?!隶|掌|管|领|工|担|属)[^。；，,]{1,25}[、与及和][^。；，,]{1,25}/.test(text);
  }
  return false;
}
/**
 * 从原始纪年字符串中提取去掉朝代与庙号前缀后的核心年号年份短语。
 * @param {object|null} point 时间点记录
 * @returns {string} 年号年份核心锚点词
 */
function timeAnchor(point) {
  const raw = plain(point?.raw_time || point?.time).replace(/^(?:北宋|南宋|宋代)/, "").replace(/^(?:太祖|太宗|真宗|仁宗|英宗|神宗|哲宗|徽宗|钦宗|高宗|孝宗|光宗|宁宗|理宗|度宗)/, "");
  const dated = raw.match(/^(.{2,4}?[元一二三四五六七八九十百\d]+年)/);
  if (dated) return dated[1];
  return /(?:后|间|初|末)/.test(raw) ? raw.replace(/[（(].*$/, "").replace(/(?:以后|之后|后|间|初|末).*$/, "") : "";
}

/** Require a relationship quotation and an operation in its actual endpoint event.
 * Date-matching passages take precedence over all other clauses in a long entry.
 * A typed target alone, a distant historical clause, or person postings cannot classify a relation.
 */
// 库中写明的变化类型（Relationships.relation_subtype，录入时选定）
const SUBTYPE_KINDS = { "演变·改称": "rename", "演变·改置": "reorganize", "演变·分拆": "split", "演变·合并": "merge", "演变·并入": "incorporate", "职掌·移交": "duty_transfer" };
/**
 * 根据显式 `relation_subtype` 或关系自身引文证据判定沿革关系的具体演变语义及支撑等级。
 * @param {object} relation 含端点与引文的关系记录
 * @returns {{ kind: string, status: string, reason: string }} 语义分类与证据状态结论
 */
export function classifyRelationEvidence(relation) {
  const stored = relation.relationSubtype || relation.relation_subtype;
  const explicit = SUBTYPE_KINDS[stored] || stored;
  if (KINDS.has(explicit) && explicit !== "unclassified") return { kind: explicit, status: "structured", reason: "关系自身已保存结构化类别", evidenceIds: [String(relation.id).startsWith("DT:") ? String(relation.id) : `R${relation.id}`], passages: [] };
  const source = relation.sourcePoint || {};
  const target = relation.targetPoint || {};
  const texts = [relation.quotation, ...(relation.citations || []).map((c) => c.quotation)].filter(Boolean);
  const passages = [...new Set(texts.flatMap((text) => String(text).split(/[。；;①②③④⑤⑥⑦⑧⑨⑩⑪⑫]/).map((s) => s.trim()).filter(Boolean)))];
  const sourceMoment = temporalMoment(source);
  const targetMoment = temporalMoment(target);
  const latest = Math.max(sourceMoment ?? -Infinity, targetMoment ?? -Infinity);
  const endpoints = [source, target].filter((point) => temporalMoment(point) === latest || latest === -Infinity);
  const anchors = endpoints.map(timeAnchor).filter(Boolean);
  const datedPassages = passages.filter((passage) => anchors.some((anchor) => plain(passage).includes(anchor)));
  const candidates = new Set(endpoints.flatMap((point) => [...operations(point.event)]));
  const eventSource = operations(source.event);
  const eventTarget = operations(target.event);
  const mutual = [...candidates].filter((kind) => eventSource.has(kind) && eventTarget.has(kind));
  // Mutually stated action wins over another institution's action in the same event.
  const preference = [...mutual, "duty_transfer", "split", "merge", "incorporate", "rename", "reorganize"];
  for (const kind of [...new Set(preference)]) {
    if (!candidates.has(kind)) continue;
    const supports = (passage) => operations(passage).has(kind)
      || supportsNamedOperation(passage, kind, relation)
      || (kind === "rename" && /改为|改.{1,22}为/.test(plain(passage)))
      || (kind === "duty_transfer" && /罢.{1,20}归/.test(plain(passage)));
    let matching = (datedPassages.length ? datedPassages : passages).filter(supports);
    if (!matching.length && datedPassages.length) {
      // A directly named pair can confirm the operation even when the sentence has no date.
      // Its date is still kept separately as endpoint evidence, never inferred from this clause.
      matching = passages.filter((passage) => supports(passage) && !/[元一二三四五六七八九十\d]年/.test(passage)
        && plain(passage).includes(plain(relation.sourceTitle)) && plain(passage).includes(plain(relation.targetTitle)));
    }
    // Without a matching date, require a single unambiguous relationship passage.
    if (!matching.length || (!datedPassages.length && matching.length !== 1)) continue;
    if (!datedPassages.length && anchors.length && matching.some((passage) => {
      const years = plain(passage).match(/[元一二三四五六七八九十百\d]+年/g) || [];
      const expected = anchors.map((anchor) => anchor.match(/[元一二三四五六七八九十百\d]+年/)?.[0]).filter(Boolean);
      return years.length && expected.length && !years.some((year) => expected.includes(year));
    })) continue;
    return {
      kind, status: "evidence_supported", reason: datedPassages.length ? "当次端点事件与同纪年关系引文一致" : "当次端点事件与关系引文唯一对应语句一致",
      evidenceIds: [`R${relation.id}`, ...endpoints.filter((point) => operations(point.event).has(kind)).map((point) => `T${point.id}`)],
      passages: matching, temporalMatch: datedPassages.length ? "dated_passage" : "unique_passage",
    };
  }
  return { kind: "unclassified", status: "unclassified", reason: "关系自身引文未能与当次端点事件共同确定类别", evidenceIds: [`R${relation.id}`], passages: [] };
}
