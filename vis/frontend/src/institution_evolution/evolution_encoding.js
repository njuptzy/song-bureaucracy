/**
 * 宋代机构沿革统一视觉编码库（evolution_encoding.js）
 *
 * 严格对照《机构演变分类》（t.0）、《复杂case》（t.jgbovsx9n9ob）与
 * 《多下级机构聚合与分层展开方案》（t.okhrr5k0xdt3）定稿规范实现的纯数据驱动视觉语法，
 * 供第 1/2 层（layered_renderer.js）与第 3 层单体详图（renderer.js）共同调用，零机构/年份硬编码：
 *
 * 正交层 A · 画布骨架、方案 B 嵌套留白与宋韵矿物色体系：
 *   - 方案 B 框套框留白边距：内层底边 8–10px、中层 12px、外层 14px，共起点左缩进 8px，非隶属零粘连（>=8px 纸底间隙）
 *   - 6 色低饱和宋韵矿物色轮自动分配独立外部上级外框，保证相邻外框不同色，嵌套外框派生同系分明度内色
 *   - 主机构/根父框：古铜暖金 `#e2d4bc`；内嵌子机构：浅米宣纸 `#faf6ed`；多源合成新机构：淡缥灰青 `#dde5ea`
 *   - 严谨直边直角（rx="0"）；交互胶囊按钮使用实心朱砂/赭红白字微圆角块
 *
 * 正交层 B · 七大类 27 细类变化形式图形原语（优先读取 `change_type`，回退旧字段）：
 *   - 存废：始置/复置左端双竖线 `||`；罢废右端齐高朱砂 `|`；暂罢复置同轨平直或跨轨平滑 S 形双细虚线桥；名存实废淡化空壳样式
 *   - 改名与改置：A 改名连续条带内朱砂实/虚 `>` 尖口；B 改置旧体朱砂 `|` 终止 + 新体 `||` 另起 + 虚边渐变过渡带
 *   - 分拆：A 分出独立（侧析渐变支带）；B 分设下属（母体扩肩包容）；C 整体拆分（光滑分岔母体终结）
 *   - 合并：A 并入既有（光滑漏斗汇入且接收方加厚扩张）；B 部分并入（送出方收窄续存并析出支带）；C 合成新机构（多带无缝合流淡缥灰青）
 *   - 隶属：A 改隶 / B1 转为独立 / B2 划为下属（同心双圆弧 S 弯带）；C 多头统属/兼管（对称交集双框 A ∩ B，12px 留白双色斜纹，支持三层提纲嵌套）
 *   - 职掌：花青蓝同源职事守恒脉线（A1/A2 跨带箭头、B1 扩大实心点 `●`、B2 收窄朱砂短竖 `|`）
 *   - 编制：古金官职条 + 浅古金吏额/兵匠条；A1 增置 `||`、A2 省罢 `|`、B 平底阶梯员额升降、C 兼领纵连线+点、D 官职改称 `>`、E1/E2 职位合分
 *
 * 正交层 C · 独立不确定性编码层（与变化形式严格正交，绝不混用）：
 *   - 起止未载（possible）：100% 实底色不洗白，仅外轮廓 `4.2 2.8` 虚线；时间轴标区间刻度（严禁标裸点 960/1279）
 *   - 延存至宋末/未载罢废：右端无竖封线 + 统一羽化遮罩
 *   - 确年未载过渡：虚边流转弯带 / 虚线 `>` 接缝
 *
 * 正交层 D · 事件微标（按当前定稿口径暂不绘制）与单行动态编码图例。
 */
import { resolveEvolutionRule } from "./evolution_rules.js";
import { EPS } from "./model.js";
import {
  normalizeChangeType,
  normalizeEventType,
  normalizeRelationType,
  splitChangeTypes,
} from "../../../shared/change_taxonomy.js";

/** 本轮定稿口径：暂不绘制事件微标（保留函数签名以向后兼容，需显式 `{ force: true }` 才绘）。 */
export const EVENT_GLYPHS_ENABLED = false;

/** 方案 B 框套框留白边距与对称交集常量（px） */
export const SCHEME_B = {
  bottomPadInner: 9,
  bottomPadMid: 12,
  bottomPadOuter: 14,
  sharedStartIndent: 8,
  nonAffiliationGap: 8,
  dualIntersectPad: 12,
};

/** 宋刻纸墨主站同源标准色表（严格对齐主站 styles.css / tokens.js / chrome.json 设计终稿） */
export const NORM = {
  // 主机构根父框：与主站橄榄灰褐书脊同源，轻透明底透出底面宣纸纹，绝不发黄发腻
  rootFill: "rgba(145, 128, 105, 0.13)",
  rootFillSolid: "#ebe7dd",
  rootShades: ["#e3ded2", "#ece8de", "#f3f0e8"],
  rootStroke: "#756156",
  rootText: "#351704",

  // 内嵌机构条带：素宣纸白 + 橄榄灰细框 + 深墨文字
  subFill: "#fbfaf7",
  subDeepFill: "#fdfcf9",
  subRenamedFill: "#f2eee5",
  subBackFill: "#f1ede4",
  subStroke: "#918069",
  subText: "#351704",

  // 外部上级默认色（源自原稿豆灰绿 `#a5a68d` 轻染透纸）
  extFill: "rgba(165, 166, 141, 0.22)",
  extStroke: "#6d705c",
  extStartStroke: "#4d5240",
  extText: "#351704",

  // 多源合成新机构（源自原稿石青灰 `#5c6f7b` 轻染）
  synthFill: "rgba(92, 111, 123, 0.14)",
  synthStroke: "#5c6f7b",
  synthText: "#2c3942",

  // 职事版：收敛为与原稿 `#5c6f7b` 同源的黛青石青脉线
  dutyMain: "#49606e",
  dutySub: "#607785",
  dutyDot: "#49606e",
  dutyEnd: "#a0432e",

  // 编制版（方案二）：正官用全圆角绛紫胶囊 + 左端品色圆徽头，吏额/兵匠用冷灰蓝虚边细胶囊，与直角素面机构框前注意区分
  staffFill: "#efe0ec",
  staffOfficialFill: "#efe0ec",
  staffOfficialStroke: "#6d4c6b",
  staffOfficialBadge: "#6d4c6b",
  staffOfficialText: "#3a2338",
  staffSubFill: "#e9eef2",
  staffClerkFill: "#e9eef2",
  staffClerkStroke: "#607382",
  staffClerkBadge: "#607382",
  staffClerkText: "#33434f",
  staffStroke: "#6d4c6b",
  staffStartBar: "#4e2f4c",
  staffConcurrentStroke: "#6d4c6b",

  // 名存实废（空存其名）低饱和空壳样式
  nominalFill: "#f4f2ec",
  nominalStroke: "#a49b8f",
  nominalText: "#7d7468",

  // 对齐主站按钮语汇（素纸底 + 橄榄灰细直角框 + 暗褐字，悬停暗褐反白，彻底去除红药丸）
  pillFill: "#fbfaf7",
  pillStroke: "#918069",
  pillHoverFill: "#563905",
  pillHoverText: "#fbfaf7",
  pillText: "#563905",

  // 端帽与克制点缀色（始置暗褐 `||`、罢废/改置旧体与改名折缝保留克制赭红 `#a0432e`、选中高亮用石青靛蓝 `#2f5d7c`）
  startBar: "#563905",
  abolishBar: "#a0432e",
  reorgBar: "#a0432e",
  selectedStroke: "#2f5d7c",
  reorgEdge: "#756156",
  accent: "#a0432e",
  gapDash: "#918069",

  axisRule: "#563905",
  axisText: "#756156",
  guideLine: "#918069",
  paper: "#f5f3ec",

  yearFont: '"Times New Roman", "Songti SC", "STSong", serif',
};

/**
 * 主站设计稿同源 6 槽低饱和宋灰轻染轮（源自原稿豆灰绿 `#a5a68d`、石青灰 `#5c6f7b`、
 * 灰藕褐 `#866d6d`、烟紫灰 `#878089`、枯橄榄 `#b2b39a`、青竹灰 `#8c978d`）。
 * 采用 16%–22% 透纸轻染与同系细边框，透出底面宣纸纹，零机构名硬编码，按实体 ID 稳定分配并避免相邻撞色。
 */
export const MINERAL_SLEEVE_PALETTES = [
  { key: "oliveGreen", bg: "rgba(165, 166, 141, 0.22)", nestedBg: "rgba(251, 250, 247, 0.56)", solidBg: "#e3e2d6", head: "rgba(165, 166, 141, 0.22)", border: "#767863", ink: "#351704", startStroke: "#563905" },
  { key: "slateInk", bg: "rgba(92, 111, 123, 0.16)", nestedBg: "rgba(251, 250, 247, 0.58)", solidBg: "#dde2e2", head: "rgba(92, 111, 123, 0.16)", border: "#5c6f7b", ink: "#2b3840", startStroke: "#455661" },
  { key: "dustyMauve", bg: "rgba(134, 109, 109, 0.16)", nestedBg: "rgba(251, 250, 247, 0.56)", solidBg: "#e4ddd8", head: "rgba(134, 109, 109, 0.16)", border: "#866d6d", ink: "#351704", startStroke: "#5e4a4a" },
  { key: "mistPlum", bg: "rgba(135, 128, 137, 0.16)", nestedBg: "rgba(251, 250, 247, 0.58)", solidBg: "#e4e0e0", head: "rgba(135, 128, 137, 0.16)", border: "#7d7680", ink: "#332d35", startStroke: "#5a545c" },
  { key: "warmOlive", bg: "rgba(178, 179, 154, 0.22)", nestedBg: "rgba(251, 250, 247, 0.55)", solidBg: "#e6e4d8", head: "rgba(178, 179, 154, 0.22)", border: "#82826c", ink: "#351704", startStroke: "#563905" },
  { key: "sageGrey", bg: "rgba(140, 151, 141, 0.18)", nestedBg: "rgba(251, 250, 247, 0.56)", solidBg: "#e0e3dc", head: "rgba(140, 151, 141, 0.18)", border: "#6d786e", ink: "#2b342c", startStroke: "#4c564d" },
];

export const EXT_SLEEVE_PALETTE = MINERAL_SLEEVE_PALETTES[0];

/**
 * 为外部上级机构按实体 ID 稳定分配低饱和宋韵矿物色；当传入相邻外框色键时自动错开避免撞色。
 */
export function pickExternalSleevePalette(entityId, { usedAdjacentKey = null, slotIndex = null } = {}) {
  const count = MINERAL_SLEEVE_PALETTES.length;
  let idx;
  if (Number.isInteger(slotIndex) && slotIndex >= 0) {
    idx = slotIndex % count;
  } else {
    const raw = String(entityId ?? "0");
    let hash = 0;
    for (let i = 0; i < raw.length; i += 1) {
      hash = ((hash * 31) + raw.charCodeAt(i)) >>> 0;
    }
    idx = hash % count;
  }
  let chosen = MINERAL_SLEEVE_PALETTES[idx];
  if (usedAdjacentKey && chosen.key === usedAdjacentKey) {
    chosen = MINERAL_SLEEVE_PALETTES[(idx + 1) % count];
  }
  return chosen;
}

/**
 * 从外层上级矿物色派生嵌套子外框色板（保持同系统明度层次，边界清晰，如 `尚书省户部 ⊃ 太府寺`）。
 */
export function deriveNestedSleevePalette(parentPalette = EXT_SLEEVE_PALETTE) {
  const base = parentPalette || EXT_SLEEVE_PALETTE;
  return {
    ...base,
    key: `${base.key}-nested`,
    bg: base.nestedBg || "#e4ece2",
    head: base.nestedBg || "#e4ece2",
  };
}

/**
 * 方案 B：按嵌套深度（0 = 最内层，1 = 中层，>=2 = 外层）返回底边逻辑留白像素值。
 */
export function schemeBBottomPad(nestDepth = 0) {
  if (nestDepth >= 2) return SCHEME_B.bottomPadOuter;
  if (nestDepth === 1) return SCHEME_B.bottomPadMid;
  return SCHEME_B.bottomPadInner;
}

const EXIST_FADE = { presumed: 0.62, weak: 0.28 };

// ---------------------------------------------------------------------------
// 细类变化语义解析（优先读取 `change_type`，未细分时回退旧字段）
// ---------------------------------------------------------------------------

const SUBTYPE_TO_VISUAL_TAG = {
  始置: "establish",
  罢废: "abolish",
  复置: "restore",
  名存实废: "nominal",
  改名: "rename",
  改置: "reorganize",
  分出独立机构: "split_independent",
  分设下属机构: "split_subordinate",
  整体拆分为新机构: "split_whole",
  并入既有机构: "merge_into",
  部分并入: "merge_partial",
  合成新机构: "merge_synth",
  改隶: "reparent",
  转为独立: "become_independent",
  划为下属: "become_subordinate",
  "多头统属／兼管": "dual_parent",
  职事转入: "duty_in",
  职事转出: "duty_out",
  职掌扩大: "duty_expand",
  职掌收窄: "duty_narrow",
  增置职位: "staff_add",
  省罢职位: "staff_remove",
  员额增减: "staff_quota",
  改为兼领: "staff_concurrent",
  官职改称: "staff_rename",
  职位合并: "staff_merge",
  职位分拆: "staff_split",
};

// Existing scene primitives use these historical tag names; numeric meanings live in evolution_rules.
function visualTag(record) {
  const rule = resolveEvolutionRule(record);
  if (!rule) return null;
  return ({
    split: "split_independent", split_sub: "split_subordinate", merge: "merge_into",
    attach: "become_subordinate", detach: "become_independent",
    duty_change: rule.variant === "revoke" ? "duty_narrow" : rule.variant === "assign" ? "duty_expand" : "duty_change",
  })[rule.kind] || rule.kind;
}

/**
 * 从时间点事件解析全部标准细类标签（优先消费权威 `changeType` / `change_type`）。
 */
export function resolveEventChangeTypes(event) {
  if (!event) return [];
  const actions = (event.atomicOperations || []).map(visualTag).filter(Boolean);
  if (actions.length) return [...new Set(actions)];
  const explicit = visualTag(event);
  if (explicit) return [explicit];
  const raw = event.changeType ?? event.change_type ?? "";
  const tokens = splitChangeTypes(raw).filter((tk) => tk !== "未细分" && tk !== "未判定");
  const resolved = [];
  for (const tk of tokens) {
    const norm = normalizeChangeType(tk);
    if (norm.group === "非变化" || norm.group === "待核") continue;
    const tag = SUBTYPE_TO_VISUAL_TAG[norm.type];
    if (tag && !resolved.includes(tag)) resolved.push(tag);
  }
  if (resolved.length) return resolved;
  const fallback = normalizeEventType(event.type ?? event.event_type);
  const fbTag = SUBTYPE_TO_VISUAL_TAG[fallback.type];
  if (fbTag) return [fbTag];
  const legacy = String(event.type ?? event.event_type ?? "");
  return legacy ? [legacy] : [];
}

/**
 * 从关系边与关联证据解析精确的细类视觉标签（区分分拆 A/B/C、合并 A/B/C、改名/改置、职事移交）。
 */
export function resolveLinkChangeType(link, evidence = null) {
  const explicit = visualTag(link) || visualTag(evidence);
  if (explicit) return explicit;
  const raw = evidence?.changeType ?? evidence?.change_type ?? link?.changeType ?? link?.change_type ?? "";
  for (const tk of splitChangeTypes(raw)) {
    const norm = normalizeChangeType(tk);
    if (norm.group !== "非变化" && norm.group !== "待核" && SUBTYPE_TO_VISUAL_TAG[norm.type]) {
      return SUBTYPE_TO_VISUAL_TAG[norm.type];
    }
  }
  const relSub = evidence?.relationSubtype ?? link?.relationSubtype ?? link?.relation_subtype ?? "";
  if (relSub) {
    const norm = normalizeRelationType(evidence?.relationType ?? "前后演变", relSub);
    if (SUBTYPE_TO_VISUAL_TAG[norm.type]) return SUBTYPE_TO_VISUAL_TAG[norm.type];
  }
  const kind = link?.semanticKind ?? link?.classification?.kind ?? link?.kind ?? "";
  if (kind === "rename") return "rename";
  if (kind === "reorganize") return "reorganize";
  if (kind === "merge") return "merge_synth";
  if (kind === "incorporate") return "merge_into";
  if (kind === "split") return "split_independent";
  if (kind === "duty_transfer") return "duty_out";
  if (kind === "affiliation_change") return "reparent";
  return kind || "unknown";
}

/**
 * 从机构的事件与 `duty_state` 信息中提取「名存实废（空存其名）」存续区段。
 * 不伪造罢废与复置，仅在明确标有 `名存实废` 或 `duty_state ∈ {'none','residual'}` 时返回区间。
 */
export function extractNominalRanges(org, intervals = null) {
  const spans = (intervals || org?.intervals || []).filter((s) => !s.displayOnly && s.end > s.start + EPS);
  if (!spans.length) return [];
  const events = [...(org?.events || [])]
    .filter((ev) => Number.isFinite(ev?.moment))
    .sort((a, b) => a.moment - b.moment);
  const nominalMarks = [];
  const activeMarks = [];
  for (const ev of events) {
    const tags = resolveEventChangeTypes(ev);
    const ds = String(ev.dutyState ?? ev.duty_state ?? "").trim();
    const text = String(ev.event || "");
    const isNominal = tags.includes("nominal")
      || ds === "none"
      || ds === "residual"
      || /名存实废|空存其名|虚设|寄禄空名/.test(text);
    const isReviveDuty = ds === "full"
      || /振举|举职|恢复实职|始举|复领实职/.test(text)
      || (tags.includes("restore") && !isNominal);
    if (isNominal) nominalMarks.push(ev.moment);
    else if (isReviveDuty) activeMarks.push(ev.moment);
  }
  if (!nominalMarks.length) return [];
  const ranges = [];
  for (const span of spans) {
    for (const startM of nominalMarks) {
      if (startM < span.start - 1 || startM >= span.end - EPS) continue;
      const clampedStart = Math.max(span.start, startM);
      const nextActive = activeMarks.find((m) => m > clampedStart + EPS && m <= span.end + EPS);
      const endM = nextActive != null ? Math.min(span.end, nextActive) : span.end;
      if (endM > clampedStart + EPS) {
        const last = ranges.at(-1);
        if (last && clampedStart <= last[1] + EPS) last[1] = Math.max(last[1], endM);
        else ranges.push([clampedStart, endM]);
      }
    }
  }
  return ranges;
}

/**
 * 规范化时间轴起止刻度文案：严格禁止对起止未载 / bounded 边界标裸点 `960` 或 `1279`，
 * 统一改为清晰区间刻度（如 `960–976`、`1082–1279`）。
 */
export function formatBoundedAxisTick(moment, {
  isStart = false,
  isEnd = false,
  isBounded = false,
  boundStart = null,
  boundEnd = null,
  fallbackEnd = null,
} = {}) {
  const yr = Math.floor(moment);
  if (isBounded) {
    if (isStart) {
      const a = Number.isFinite(boundStart) ? Math.floor(boundStart) : yr;
      const b = Number.isFinite(boundEnd) ? Math.floor(boundEnd) : (Number.isFinite(fallbackEnd) ? Math.floor(fallbackEnd) : null);
      if (b != null && b > a) return `${a}–${b}`;
      return `${a}–`;
    }
    if (isEnd) {
      const b = Number.isFinite(boundEnd) ? Math.floor(boundEnd) : Math.max(960, yr);
      const a = Number.isFinite(boundStart) ? Math.floor(boundStart) : null;
      if (a != null && a < b) return `${a}–${b}`;
      return `–${b}`;
    }
  }
  return `${yr}`;
}

/**
 * 向 SVG `<defs>` 注入统一编码所需的羽化遮罩、S 形流转渐变、箭头与多头统属斜纹图案。
 */
export function installNormDefs(defs, {
  width,
  height,
  plotLeft,
  plotRight,
  idPrefix = "norm",
} = {}) {
  const safeW = Math.max(100, Number(width) || 1200);
  const safeH = Math.max(100, Number(height) || 800);
  const pLeft = Number.isFinite(plotLeft) ? plotLeft : 0;
  const pRight = Number.isFinite(plotRight) ? plotRight : safeW;

  const fadeGrad = defs.append("linearGradient")
    .attr("id", `${idPrefix}-fade-mask-grad`)
    .attr("x1", "0%").attr("y1", "0%").attr("x2", "100%").attr("y2", "0%");
  fadeGrad.append("stop").attr("offset", "0%").attr("stop-color", "#ffffff").attr("stop-opacity", 1);
  fadeGrad.append("stop").attr("offset", "45%").attr("stop-color", "#ffffff").attr("stop-opacity", 0.58);
  fadeGrad.append("stop").attr("offset", "100%").attr("stop-color", "#ffffff").attr("stop-opacity", 0);

  const fadeW = Math.min(54, Math.max(28, (pRight - pLeft) * 0.05));
  const fadeStart = Math.max(pLeft, pRight - fadeW);
  const rightMask = defs.append("mask")
    .attr("id", `${idPrefix}-right-fade-mask`)
    .attr("maskUnits", "userSpaceOnUse")
    .attr("x", 0).attr("y", 0)
    .attr("width", safeW + 40).attr("height", safeH + 40);
  rightMask.append("rect")
    .attr("x", 0).attr("y", 0)
    .attr("width", fadeStart).attr("height", safeH + 40)
    .attr("fill", "#ffffff");
  rightMask.append("rect")
    .attr("x", fadeStart).attr("y", 0)
    .attr("width", fadeW + 4).attr("height", safeH + 40)
    .attr("fill", `url(#${idPrefix}-fade-mask-grad)`);

  const addGrad = (suffix, c0, c1) => {
    const g = defs.append("linearGradient")
      .attr("id", `${idPrefix}-${suffix}`)
      .attr("x1", "0%").attr("y1", "0%").attr("x2", "100%").attr("y2", "0%");
    g.append("stop").attr("offset", "0%").attr("stop-color", c0);
    g.append("stop").attr("offset", "100%").attr("stop-color", c1);
  };
  addGrad("grad-reorg", "#ebe7dd", "#e3e2d6");
  addGrad("grad-merge", "#fbfaf7", "#ebe7dd");
  addGrad("grad-split", "#ebe7dd", "#fbfaf7");
  addGrad("grad-synth", "#fbfaf7", "#dde2e2");
  addGrad("grad-staff", "#efe0ec", "#efe0ec");

  const dualHatch = defs.append("pattern")
    .attr("id", `${idPrefix}-dual-hatch`)
    .attr("width", 8).attr("height", 8)
    .attr("patternUnits", "userSpaceOnUse")
    .attr("patternTransform", "rotate(45)");
  dualHatch.append("rect").attr("x", 0).attr("y", 0).attr("width", 4).attr("height", 8).attr("fill", NORM.rootFillSolid);
  dualHatch.append("rect").attr("x", 4).attr("y", 0).attr("width", 4).attr("height", 8).attr("fill", MINERAL_SLEEVE_PALETTES[0].solidBg);

  // 花青蓝职事脉线箭头标记
  const dutyArrow = defs.append("marker")
    .attr("id", `${idPrefix}-duty-arrow`)
    .attr("viewBox", "0 0 8 8")
    .attr("refX", 6.8).attr("refY", 4)
    .attr("markerWidth", 5.5).attr("markerHeight", 5.5)
    .attr("orient", "auto");
  dutyArrow.append("path")
    .attr("d", "M0.5,1 L7.2,4 L0.5,7 Z")
    .attr("fill", NORM.dutyMain);

  return {
    rightFadeMaskId: `${idPrefix}-right-fade-mask`,
    dualHatchId: `${idPrefix}-dual-hatch`,
    dutyArrowId: `${idPrefix}-duty-arrow`,
    idPrefix,
  };
}

/**
 * 动态注册任意双父矿物色组合的 45° 细斜纹交集图案（供 `A ∩ B` 对称交集双框使用）。
 */
export function ensureDualHatchPattern(defs, colorA, colorB, idPrefix = "norm") {
  if (!defs) return `${idPrefix}-dual-hatch`;
  const clean = (c) => String(c || "").replace(/[^0-9a-zA-Z]/g, "");
  const id = `${idPrefix}-dual-${clean(colorA)}-${clean(colorB)}`;
  const node = typeof defs.node === "function" ? defs.node() : null;
  if (node && node.querySelector?.(`#${id}`)) return id;
  const pat = defs.append("pattern")
    .attr("id", id)
    .attr("width", 8).attr("height", 8)
    .attr("patternUnits", "userSpaceOnUse")
    .attr("patternTransform", "rotate(45)");
  pat.append("rect").attr("x", 0).attr("y", 0).attr("width", 4).attr("height", 8).attr("fill", colorA);
  pat.append("rect").attr("x", 4).attr("y", 0).attr("width", 4).attr("height", 8).attr("fill", colorB);
  return id;
}

/**
 * 切分某存续区间内的 `possible`（起止未载）与确定像素分段。
 */
export function splitPossiblePixelRanges(existence, span, x, x0, x1) {
  const raw = (existence || [])
    .filter((part) => part.state === "possible" && part.end > span.start + EPS && part.start < span.end - EPS)
    .map((part) => [
      part.start <= span.start + EPS ? x0 : Math.max(x0, x(part.start)),
      part.end >= span.end - EPS ? x1 : Math.min(x1, x(part.end)),
    ])
    .filter(([a, b]) => b > a + 0.5)
    .sort((a, b) => a[0] - b[0]);
  const dashed = [];
  for (const seg of raw) {
    const last = dashed.at(-1);
    if (last && seg[0] <= last[1] + 0.5) last[1] = Math.max(last[1], seg[1]);
    else dashed.push([...seg]);
  }
  const solid = [];
  let cursor = x0;
  for (const [a, b] of dashed) {
    if (a > cursor + 0.5) solid.push([cursor, a]);
    cursor = Math.max(cursor, b);
  }
  if (cursor < x1 - 0.5) solid.push([cursor, x1]);
  return { dashed, solid };
}

/**
 * 判定机构某存续段起点是否有明确始置/复置/改置新立记载（数据驱动，绝不误对宋初沿置画双竖线）。
 */
export function hasExplicitStartMark(org, span, segIndex = 0, { incomingLinks = null } = {}) {
  if (segIndex > 0) return true;
  const hitEvent = (org?.events || []).some((ev) => {
    if (!Number.isFinite(ev.moment) || Math.abs(ev.moment - span.start) > 0.65) return false;
    const tags = resolveEventChangeTypes(ev);
    if (tags.includes("establish") || tags.includes("restore")) return true;
    if (tags.includes("reorganize") && ev.effect !== "deactivate") return true;
    return false;
  });
  if (hitEvent) return true;
  if (Array.isArray(incomingLinks)) {
    return incomingLinks.some((link) => {
      if (link.target !== org?.id || !Number.isFinite(link.moment)) return false;
      if (Math.abs(link.moment - span.start) > 0.65) return false;
      const tag = resolveLinkChangeType(link);
      return tag === "reorganize";
    });
  }
  return false;
}

/**
 * 判定机构某存续段右端是否因改置而终结（数据驱动，优先读 `change_type`，未细分时由 `resolveEventChangeTypes` 回退 `event.type`）。
 */
export function endsWithReorganize(org, span) {
  return (org?.events || []).some((ev) => {
    if (!Number.isFinite(ev.moment) || Math.abs(ev.moment - span.end) > 0.65) return false;
    const tags = resolveEventChangeTypes(ev);
    return tags.includes("reorganize");
  });
}

/**
 * 在两段不连续存续空窗间绘制规范「暂罢复置」上下双平行细虚线桥（严禁单根中轴虚线）：
 * - 同轨暂罢（`targetY0 == null` 或同高）：平直双细虚线桥；
 * - 跨轨改隶复置（`targetY0 != null && Math.abs(targetY0 - y0) >= 0.8`）：同心双圆弧平滑 S 形双细虚线桥。
 */
export function drawDisjointBridge(host, x0, x1, y0, y1, {
  targetY0 = null,
  targetY1 = null,
  stroke = NORM.gapDash,
  opacity = 0.72,
} = {}) {
  if (!(x1 - x0 > 3.5)) return null;
  const gx0 = x0 + 2;
  const gx1 = x1 - 2;
  const ty0 = targetY0 != null ? targetY0 : y0;
  const ty1 = targetY1 != null ? targetY1 : y1;
  const g = host.append("g").attr("class", "layered-disjoint-bridge norm-disjoint-bridge");
  if (Math.abs(ty0 - y0) < 0.8 && Math.abs(ty1 - y1) < 0.8) {
    for (const py of [y0, y1]) {
      g.append("line")
        .attr("x1", gx0).attr("x2", gx1)
        .attr("y1", py).attr("y2", py)
        .attr("stroke", stroke)
        .attr("stroke-opacity", opacity)
        .attr("stroke-width", 0.9)
        .attr("stroke-dasharray", "2.4 3.2");
    }
    return g;
  }
  // 跨轨改隶复置：上下两条恒定曲率平滑 S 形双细虚线
  const cy0 = (y0 + y1) / 2;
  const cy1 = (ty0 + ty1) / 2;
  const dy = cy1 - cy0;
  const maxOff = Math.max(Math.abs(y0 - cy0), Math.abs(y1 - cy0));
  const params = computeBiArcParams(gx1 - gx0, dy, maxOff, { uniformSlope: true });
  const topD = buildBiArcEdgeSegment(gx0, gx1, y0, ty0, { groupCenterY0: cy0, groupDy: dy, params });
  const botD = buildBiArcEdgeSegment(gx0, gx1, y1, ty1, { groupCenterY0: cy0, groupDy: dy, params });
  for (const d of [topD, botD]) {
    g.append("path")
      .attr("d", d)
      .attr("fill", "none")
      .attr("stroke", stroke)
      .attr("stroke-opacity", opacity)
      .attr("stroke-width", 0.9)
      .attr("stroke-dasharray", "2.4 3.2");
  }
  return g;
}

/**
 * 绘制始置/复置/改置新立左端规范双竖线（外粗 2.05px + 内细 `+3.4px` 0.85px）。
 */
export function drawStartDoubleBar(host, x0, y0, y1, width, {
  outerStroke = NORM.startBar,
  innerStroke = NORM.subStroke,
} = {}) {
  host.append("line")
    .attr("class", "norm-start-outer")
    .attr("x1", x0).attr("x2", x0)
    .attr("y1", y0 - 0.5).attr("y2", y1 + 0.5)
    .attr("stroke", outerStroke)
    .attr("stroke-width", 2.05);
  if (width >= 7) {
    host.append("line")
      .attr("class", "norm-start-inner")
      .attr("x1", x0 + 3.4).attr("x2", x0 + 3.4)
      .attr("y1", y0 + 0.4).attr("y2", y1 - 0.4)
      .attr("stroke", innerStroke)
      .attr("stroke-width", 0.85);
  }
}

/**
 * 绘制永久废止 / 暂罢 / 改置旧体终结右端规范齐高朱砂竖杠（统一 `#9e3b28` 2.25px）。
 */
export function drawEndCapBar(host, x1, y0, y1, kind = "abolish") {
  const isReorg = kind === "reorganize";
  host.append("line")
    .attr("class", isReorg ? "reorg-end norm-end-bar" : "abolish-end norm-end-bar")
    .attr("x1", x1).attr("x2", x1)
    .attr("y1", y0 - 0.5).attr("y2", y1 + 0.5)
    .attr("stroke", NORM.abolishBar)
    .attr("stroke-width", 2.25);
}

/**
 * 绘制对齐主站语汇的素纸细框直角交互钮（用于第 1/2 层 `×N ▸`、`收起 ×N ▾`、`进入详图 ↗`；悬停由 CSS 反白为暗褐 `#563905`）。
 */
export function drawActionPill(host, {
  x,
  y,
  width,
  height,
  text,
  fontSize = 10.5,
  fontFamily = "FZQingKeBenYueSongS, Songti SC, serif",
  className = "cluster-expand-pill",
  fill = NORM.pillFill,
  stroke = NORM.pillStroke,
  strokeWidth = 0.85,
  textFill = NORM.pillText,
  rx = 0,
} = {}) {
  const g = host.append("g").attr("class", className);
  g.append("rect")
    .attr("class", "action-pill-bg")
    .attr("x", x).attr("y", y)
    .attr("width", width).attr("height", height)
    .attr("rx", rx).attr("ry", rx)
    .attr("fill", fill)
    .attr("stroke", stroke)
    .attr("stroke-width", stroke === "none" ? 0 : strokeWidth);
  g.append("text")
    .attr("class", "action-pill-label")
    .attr("x", x + width / 2)
    .attr("y", y + height / 2 + fontSize * 0.34)
    .attr("text-anchor", "middle")
    .attr("font-size", fontSize)
    .style("font-family", fontFamily)
    .attr("fill", textFill)
    .text(text);
  return g;
}

/**
 * 按统一规范绘制单条机构的真实存续段（strict `rx="0"`，含实底虚边 `possible`、
 * 名存实废淡化段、始置/复置/改置新体双竖线、暂罢双细虚线桥与朱砂罢废/改置竖杠）。
 */
export function drawNormBar(host, defs, org, x, y, h, prefix, {
  selected = false,
  fill = NORM.subFill,
  stroke = NORM.subStroke,
  startStroke = NORM.startBar,
  clampLeft = -Infinity,
  clampRight = Infinity,
  isPermanentlyAbolished = false,
  openRight = false,
  omitLeftBorder = false,
  incomingLinks = null,
} = {}) {
  const realSpans = (org?.intervals || []).filter((span) => !span.displayOnly && span.end > span.start + EPS);
  const nominalRanges = extractNominalRanges(org, realSpans);
  let firstX0 = Infinity;
  let lastX1 = -Infinity;
  const segments = [];
  const strokeColor = selected ? NORM.selectedStroke : stroke;
  const strokeW = selected ? 1.45 : 0.95;

  realSpans.forEach((span, idx) => {
    const rawX0 = x(span.start);
    const rawX1 = x(span.end);
    const x0 = Math.max(clampLeft, rawX0);
    const x1 = Math.min(clampRight, Math.max(x0 + 3, rawX1));
    if (x1 <= x0 + 0.5) return;
    const w = x1 - x0;
    firstX0 = Math.min(firstX0, x0);
    lastX1 = Math.max(lastX1, x1);
    segments.push({ x0, x1, w, span });

    // 1. 实底色条带（strict rx="0"；possible 保持 100% 实底色绝不洗白，仅 presumed/weak 轻淡底色）
    const fillRect = host.append("rect")
      .attr("class", "layered-bar-rect norm-fill-rect")
      .attr("x", x0).attr("y", y)
      .attr("width", w).attr("height", h)
      .attr("fill", fill)
      .attr("stroke", "none");

    const fades = (org.existence || []).filter(
      (part) => EXIST_FADE[part.state] != null && part.end > span.start + EPS && part.start < span.end - EPS,
    );
    if (fades.length && defs) {
      const maskId = `${prefix}-fade-${org.id}-${idx}`;
      const mask = defs.append("mask").attr("id", maskId).attr("maskUnits", "userSpaceOnUse")
        .attr("x", x0 - 2).attr("y", y - 2).attr("width", w + 4).attr("height", h + 4);
      mask.append("rect").attr("x", x0 - 2).attr("y", y - 2).attr("width", w + 4).attr("height", h + 4).attr("fill", "#fff");
      for (const part of fades) {
        const fx0 = Math.max(x0 - 2, x(part.start));
        const fx1 = Math.min(x1 + 2, x(part.end));
        if (fx1 <= fx0) continue;
        const level = Math.round(255 * EXIST_FADE[part.state]);
        mask.append("rect").attr("x", fx0).attr("y", y - 2).attr("width", fx1 - fx0).attr("height", h + 4)
          .attr("fill", `rgb(${level},${level},${level})`);
      }
      fillRect.attr("mask", `url(#${maskId})`);
    }

    // 1b. 名存实废（空存其名）阶段覆盖低饱和空壳底色，举职处以细竖虚线自然过渡
    for (const [na, nb] of nominalRanges) {
      if (nb <= span.start + EPS || na >= span.end - EPS) continue;
      const nx0 = Math.max(x0, x(na));
      const nx1 = Math.min(x1, x(nb));
      if (nx1 - nx0 < 1) continue;
      host.append("rect")
        .attr("class", "norm-nominal-segment")
        .attr("x", nx0).attr("y", y + 0.5)
        .attr("width", nx1 - nx0).attr("height", Math.max(1, h - 1))
        .attr("fill", NORM.nominalFill)
        .attr("fill-opacity", 0.82)
        .attr("stroke", "none");
      if (nx1 < x1 - 1.5) {
        host.append("line")
          .attr("class", "norm-nominal-transition")
          .attr("x1", nx1).attr("x2", nx1)
          .attr("y1", y + 1).attr("y2", y + h - 1)
          .attr("stroke", NORM.nominalStroke)
          .attr("stroke-width", 0.9)
          .attr("stroke-dasharray", "2.5 2");
      }
    }

    // 2. 上下边线（确定段实线 / 起年未载段 4.2 2.8 虚线）
    const { dashed, solid } = splitPossiblePixelRanges(org.existence, span, x, x0, x1);
    const possibleAtLeft = dashed.some(([a]) => a <= x0 + 0.8);
    const possibleAtRight = dashed.some(([, b]) => b >= x1 - 0.8);

    for (const [a, b] of solid) {
      host.append("line").attr("x1", a).attr("x2", b).attr("y1", y).attr("y2", y)
        .attr("stroke", strokeColor).attr("stroke-width", strokeW);
      host.append("line").attr("x1", a).attr("x2", b).attr("y1", y + h).attr("y2", y + h)
        .attr("stroke", strokeColor).attr("stroke-width", strokeW);
    }
    for (const [a, b] of dashed) {
      host.append("line").attr("x1", a).attr("x2", b).attr("y1", y).attr("y2", y)
        .attr("stroke", strokeColor).attr("stroke-width", strokeW).attr("stroke-dasharray", "4.2 2.8");
      host.append("line").attr("x1", a).attr("x2", b).attr("y1", y + h).attr("y2", y + h)
        .attr("stroke", strokeColor).attr("stroke-width", strokeW).attr("stroke-dasharray", "4.2 2.8");
    }

    // 3. 左端标记
    if (!(omitLeftBorder && idx === 0)) {
      if (possibleAtLeft) {
        host.append("line").attr("x1", x0).attr("x2", x0).attr("y1", y).attr("y2", y + h)
          .attr("stroke", strokeColor).attr("stroke-width", strokeW).attr("stroke-dasharray", "4.2 2.8");
      } else if (hasExplicitStartMark(org, span, idx, { incomingLinks })) {
        drawStartDoubleBar(host, x0, y, y + h, w, {
          outerStroke: selected ? NORM.selectedStroke : startStroke,
          innerStroke: strokeColor,
        });
      } else {
        host.append("line").attr("x1", x0).attr("x2", x0).attr("y1", y).attr("y2", y + h)
          .attr("stroke", strokeColor).attr("stroke-width", strokeW);
      }
    }

    // 4. 右端标记（罢废与改置旧体均打朱砂齐高 `|`）
    const isLast = idx === realSpans.length - 1;
    if (!isLast || isPermanentlyAbolished) {
      drawEndCapBar(host, x1, y, y + h, "abolish");
    } else if (endsWithReorganize(org, span) && !openRight) {
      drawEndCapBar(host, x1, y, y + h, "reorganize");
    } else if (!openRight) {
      host.append("line").attr("x1", x1).attr("x2", x1).attr("y1", y).attr("y2", y + h)
        .attr("stroke", strokeColor).attr("stroke-width", strokeW)
        .attr("stroke-dasharray", possibleAtRight ? "4.2 2.8" : null);
    }
  });

  // 5. 暂罢复置双细虚线桥
  for (let i = 1; i < segments.length; i += 1) {
    drawDisjointBridge(host, segments[i - 1].x1, segments[i].x0, y, y + h);
  }

  const bestSeg = segments.length
    ? segments.reduce((best, cur) => (cur.w > best.w ? cur : best), segments[0])
    : null;
  return { firstX0, lastX1, segments, bestSeg, hasNominal: nominalRanges.length > 0 };
}

/**
 * 构造带按角独立弧度（`rTL / rTR / rBR / rBL`）的柔和机构外框 SVG 路径。
 * - 自动将各角半径限幅至 `min(r, w/2, h/2)`，防止窄条带拐角自交；
 * - 支持 `openRight`（右端延续羽化敞口）与 `openLeft`（左端无缝衔接敞口），
 *   保留机构容器与全圆角官职胶囊（`rx = h/2`）之间的清晰形态层级。
 */
export function buildSoftRectPath(x0, y0, x1, y1, {
  rTL = 0,
  rTR = 0,
  rBR = 0,
  rBL = 0,
  openRight = false,
  openLeft = false,
} = {}) {
  const w = Math.max(0, x1 - x0);
  const h = Math.max(0, y1 - y0);
  const maxR = Math.min(w / 2, h / 2);
  const tl = Math.max(0, Math.min(rTL, maxR));
  const tr = openRight ? 0 : Math.max(0, Math.min(rTR, maxR));
  const br = openRight ? 0 : Math.max(0, Math.min(rBR, maxR));
  const bl = Math.max(0, Math.min(rBL, maxR));

  if (openLeft && openRight) {
    return `M${x0},${y0} H${x1} M${x0},${y1} H${x1}`;
  }
  if (openRight) {
    const parts = [`M${x1},${y0}`, `H${x0 + tl}`];
    if (tl > 0) parts.push(`Q${x0},${y0} ${x0},${y0 + tl}`);
    parts.push(`V${y1 - bl}`);
    if (bl > 0) parts.push(`Q${x0},${y1} ${x0 + bl},${y1}`);
    parts.push(`H${x1}`);
    return parts.join(" ");
  }
  if (openLeft) {
    const parts = [`M${x0},${y0}`, `H${x1 - tr}`];
    if (tr > 0) parts.push(`Q${x1},${y0} ${x1},${y0 + tr}`);
    parts.push(`V${y1 - br}`);
    if (br > 0) parts.push(`Q${x1},${y1} ${x1 - br},${y1}`);
    parts.push(`H${x0}`);
    return parts.join(" ");
  }
  const parts = [`M${x0 + tl},${y0}`, `H${x1 - tr}`];
  if (tr > 0) parts.push(`Q${x1},${y0} ${x1},${y0 + tr}`);
  parts.push(`V${y1 - br}`);
  if (br > 0) parts.push(`Q${x1},${y1} ${x1 - br},${y1}`);
  parts.push(`H${x0 + bl}`);
  if (bl > 0) parts.push(`Q${x0},${y1} ${x0},${y1 - bl}`);
  parts.push(`V${y0 + tl}`);
  if (tl > 0) parts.push(`Q${x0},${y0} ${x0 + tl},${y0}`);
  parts.push("Z");
  return parts.join(" ");
}

/**
 * 绘制直观语义化的「改名」标记（顶边骑缝「改名」微徽 + 轻柔暖灰细虚线界缝）：
 * - 不挖洞、不遮底色，彻底杜绝在彩色上级框或 S 弯拐角露白破角；
 * - 轻柔暖灰细虚线界缝不与朱砂罢废红撞色，亦不压断内部花青职事脉；
 * - 机构条带（`h >= 20`）在顶边居中骑缝展示精致「改名」圆角微徽，无需查图例即可一眼读懂；
 *   紧凑官职胶囊（`h < 20`）自动切换为「→」小圆徽，保持清爽不拥挤。
 */
export function drawRenameChevron(host, seamX, y0, y1, {
  inferred = false,
  outerBg = NORM.paper,
  stroke = NORM.subStroke,
  strokeWidth = 0.95,
  topOnly = false,
} = {}) {
  const h = y1 - y0;
  if (!(h > 3)) return null;
  // 严格对照 fig05 (j) / fig06 编号 29、30：书口双侧微凹契口（主体连续不断，上下边对称向内微凹 V 口）
  const g = host.append("g").attr("class", "rename-chevron-seam norm-chevron");
  const nw = Math.min(4.6, Math.max(2.6, h * 0.16));
  const nd = Math.min(5.2, Math.max(2.8, h * 0.18));
  const notchStroke = stroke || NORM.subStroke;
  const dash = inferred ? "2.4 1.8" : null;

  // 顶边微凹契口（先用外底色遮除平直顶边，再描 V 形折口）
  g.append("path")
    .attr("class", "rename-notch-mask-top")
    .attr("d", `M${seamX - nw - 0.5},${y0 - 0.8} H${seamX + nw + 0.5} L${seamX},${y0 + nd} Z`)
    .attr("fill", outerBg)
    .attr("stroke", "none");
  g.append("path")
    .attr("class", "rename-notch-top")
    .attr("d", `M${seamX - nw},${y0} L${seamX},${y0 + nd} L${seamX + nw},${y0}`)
    .attr("fill", "none")
    .attr("stroke", notchStroke)
    .attr("stroke-width", strokeWidth)
    .attr("stroke-linejoin", "miter")
    .attr("stroke-dasharray", dash);

  // 底边对称微凹契口（除非处于扩肩斜坡交界处 topOnly=true）
  if (!topOnly) {
    g.append("path")
      .attr("class", "rename-notch-mask-bottom")
      .attr("d", `M${seamX - nw - 0.5},${y1 + 0.8} H${seamX + nw + 0.5} L${seamX},${y1 - nd} Z`)
      .attr("fill", outerBg)
      .attr("stroke", "none");
    g.append("path")
      .attr("class", "rename-notch-bottom")
      .attr("d", `M${seamX - nw},${y1} L${seamX},${y1 - nd} L${seamX + nw},${y1}`)
      .attr("fill", "none")
      .attr("stroke", notchStroke)
      .attr("stroke-width", strokeWidth)
      .attr("stroke-linejoin", "miter")
      .attr("stroke-dasharray", dash);
  }

  return g;
}

/**
 * 绘制多头统属／兼管（隶属 C）规范「对称交集双框（A ∩ B）」：
 * - 上父框（`topParent`）向下包过子机构底边并收己色底边框；
 * - 下父框（`bottomParent`）向上包过子机构顶边并收己色顶边框；
 * - 重叠交集区以双父矿物色 45° 细斜纹衬底并留出 12px 留白边距，居中包裹子机构（或三层提纲中的居中统辖外袖框）。
 */
export function drawSymmetricDualParentFrame(host, defs, {
  x0,
  x1,
  childTop,
  childBot,
  topParent,
  bottomParent,
  intersectPad = SCHEME_B.dualIntersectPad,
  openRight = false,
  maskId = null,
  idPrefix = "norm",
  fontFamily = "FZQingKeBenYueSongS, Songti SC, serif",
} = {}) {
  const w = Math.max(12, x1 - x0);
  const palA = topParent?.palette || MINERAL_SLEEVE_PALETTES[0];
  const palB = bottomParent?.palette || MINERAL_SLEEVE_PALETTES[1];
  const interTop = childTop - intersectPad;
  const interBot = childBot + intersectPad;
  const topY0 = topParent?.y0 ?? (interTop - 22);
  const botY1 = bottomParent?.y1 ?? (interBot + 22);
  const hatchId = ensureDualHatchPattern(defs, palA.bg, palB.bg, idPrefix);

  const g = host.append("g").attr("class", "norm-dual-parent-frame");
  if (maskId) g.attr("mask", `url(#${maskId})`);

  const rDual = 6;
  const rR = openRight ? 0 : rDual;

  // 1. 上父框专属上肩区
  if (interTop > topY0) {
    g.append("path")
      .attr("d", buildSoftRectPath(x0, topY0, x1, interTop, { rTL: rDual, rTR: rR }))
      .attr("fill", palA.bg);
  }
  // 2. 下父框专属下肩区
  if (botY1 > interBot) {
    g.append("path")
      .attr("d", buildSoftRectPath(x0, interBot, x1, botY1, { rBL: rDual, rBR: rR }))
      .attr("fill", palB.bg);
  }
  // 3. 重叠交集区 A ∩ B（双父矿物色 45° 细斜纹）
  g.append("rect")
    .attr("class", "dual-parent-intersection")
    .attr("x", x0).attr("y", interTop)
    .attr("width", w).attr("height", Math.max(4, interBot - interTop))
    .attr("fill", `url(#${hatchId})`);

  // 4. 上父框外边框（一直下包至 interBot，并收己色底边框；顶角微弧）
  const borderPathA = buildSoftRectPath(x0, topY0, x1, interBot, {
    rTL: rDual, rTR: rR, rBR: Math.min(4, rR), rBL: 4, openRight,
  });
  g.append("path")
    .attr("class", "dual-parent-border-top")
    .attr("d", borderPathA)
    .attr("fill", "none")
    .attr("stroke", palA.border)
    .attr("stroke-width", 1.25);

  // 5. 下父框外边框（一直上包至 interTop，并收己色顶边框；底角微弧）
  const borderPathB = buildSoftRectPath(x0, interTop, x1, botY1, {
    rTL: 4, rTR: Math.min(4, rR), rBR: rR, rBL: rDual, openRight,
  });
  g.append("path")
    .attr("class", "dual-parent-border-bottom")
    .attr("d", borderPathB)
    .attr("fill", "none")
    .attr("stroke", palB.border)
    .attr("stroke-width", 1.25);

  // 6. 上/下父框标题
  if (topParent?.title && interTop - topY0 >= 12) {
    g.append("text")
      .attr("class", "dual-parent-label")
      .attr("x", x0 + w / 2)
      .attr("y", topY0 + (interTop - topY0) / 2 + 3.6)
      .attr("text-anchor", "middle")
      .attr("font-size", 10.6)
      .style("font-family", fontFamily)
      .attr("fill", palA.ink)
      .text(topParent.title);
  }
  if (bottomParent?.title && botY1 - interBot >= 12) {
    g.append("text")
      .attr("class", "dual-parent-label")
      .attr("x", x0 + w / 2)
      .attr("y", interBot + (botY1 - interBot) / 2 + 3.6)
      .attr("text-anchor", "middle")
      .attr("font-size", 10.6)
      .style("font-family", fontFamily)
      .attr("fill", palB.ink)
      .text(bottomParent.title);
  }
  return g;
}

/**
 * 统一规范 S 形流转弯带的默认恒定转角与恒定中心线曲率半径：
 * 所有改隶/分合弯带共享同一视觉转角（48°）与圆角半径（20px），仅随垂直落差 `|dy|` 增减中段斜直线长 `L`，
 * 彻底消除「浅落差拉平、深落差骤折」的弯曲度参差不齐问题。
 */
export const UNIFORM_BEND_ALPHA = (48 * Math.PI) / 180;
export const UNIFORM_BEND_RADIUS = 20;

function computeUniformBendFit(D, R, alpha) {
  const sinA = Math.sin(alpha);
  const cosA = Math.cos(alpha);
  const dArcs = 2 * R * (1 - cosA);
  if (D >= dArcs) {
    const L = (D - dArcs) / Math.max(1e-4, sinA);
    const bendW = 2 * R * sinA + L * cosA;
    return { R, alpha, sinA, cosA, L, bendW };
  }
  const cosSmall = Math.max(-1, Math.min(1, 1 - D / Math.max(1e-4, 2 * R)));
  const sinSmall = Math.sqrt(Math.max(0, 1 - cosSmall * cosSmall));
  const aSmall = Math.atan2(sinSmall, cosSmall);
  return { R, alpha: aSmall, sinA: sinSmall, cosA: cosSmall, L: 0, bendW: 2 * R * sinSmall };
}

/**
 * 为走廊内全部外部上级外袖求解唯一共享的 `(alpha, radius)`，使整张图所有改隶弯带拥有完全一致的弯曲角度与圆弧曲率。
 */
export function solveUniformCorridorCurve(entries, corridorWidth, {
  defaultAlpha = UNIFORM_BEND_ALPHA,
  defaultRadius = UNIFORM_BEND_RADIUS,
  maxHalfHeight = 11,
  maxAlpha = (68 * Math.PI) / 180,
} = {}) {
  const safeW = Math.max(24, corridorWidth);
  const minR = Math.max(8, maxHalfHeight + 3.5);
  let radius = Math.max(minR, defaultRadius);
  const maxStaggerBudget = safeW * 0.36;

  const maxNeededWidth = (r, a) => {
    let worst = 0;
    const tanHalf = Math.tan(a / 2);
    for (const item of entries || []) {
      const D = Math.abs(item?.dy || 0);
      if (D < 0.8) continue;
      const fit = computeUniformBendFit(D, r, a);
      const spanY = Math.max(0, item?.spanY || 0);
      const stagger = Math.min(maxStaggerBudget, spanY * tanHalf);
      worst = Math.max(worst, fit.bendW + stagger);
    }
    return worst;
  };

  if (maxNeededWidth(radius, defaultAlpha) <= safeW) {
    return { alpha: defaultAlpha, radius };
  }

  let lo = defaultAlpha;
  let hi = maxAlpha;
  if (maxNeededWidth(radius, hi) <= safeW) {
    for (let i = 0; i < 18; i += 1) {
      const mid = (lo + hi) / 2;
      if (maxNeededWidth(radius, mid) <= safeW) hi = mid;
      else lo = mid;
    }
    return { alpha: hi, radius };
  }

  // 极窄视口或超大落差时，先保持统一最陡角再同步微缩共享圆弧半径
  let rLo = minR;
  let rHi = radius;
  for (let i = 0; i < 14; i += 1) {
    const mid = (rLo + rHi) / 2;
    if (maxNeededWidth(mid, maxAlpha) <= safeW) rLo = mid;
    else rHi = mid;
  }
  return { alpha: maxAlpha, radius: rLo };
}

/**
 * 计算严格等宽同心的「双圆弧 / 圆弧-切线-圆弧」S 形流转几何（纯欧氏几何闭合解，零贝塞尔不对称畸变）。
 * - 传入 `{ uniformSlope: true, targetAlpha, targetRadius }` 时，固定使用统一圆弧半径与统一转角，
 *   仅按垂直落差调节中段斜直线长度，使同图各条弯带弯曲度严格一致。
 */
export function computeBiArcParams(dx, dy, maxAbsOffset = 0, {
  uniformSlope = false,
  targetAlpha = UNIFORM_BEND_ALPHA,
  targetRadius = UNIFORM_BEND_RADIUS,
} = {}) {
  const safeDx = Math.max(1, dx);
  const D = Math.abs(dy);
  const s = dy >= 0 ? 1 : -1;
  if (D < 0.8) {
    return { straight: true, uniform: uniformSlope, s, dx: safeDx, D: 0, R: Infinity, alpha: 0, sinA: 0, cosA: 1, L: safeDx, bendW: safeDx };
  }
  if (uniformSlope) {
    const minR = Math.max(4, maxAbsOffset + 3.5);
    const maxAlpha = (74 * Math.PI) / 180;
    const baseAlpha = Math.max(0.25, Math.min(maxAlpha, targetAlpha));
    let R = Math.max(minR, targetRadius);
    let fit = computeUniformBendFit(D, R, baseAlpha);
    if (fit.bendW > safeDx) {
      if (computeUniformBendFit(D, R, maxAlpha).bendW <= safeDx) {
        let lo = baseAlpha;
        let hi = maxAlpha;
        for (let i = 0; i < 18; i += 1) {
          const mid = (lo + hi) / 2;
          if (computeUniformBendFit(D, R, mid).bendW <= safeDx) hi = mid;
          else lo = mid;
        }
        fit = computeUniformBendFit(D, R, hi);
      } else {
        let rLo = minR;
        let rHi = R;
        for (let i = 0; i < 14; i += 1) {
          const mid = (rLo + rHi) / 2;
          if (computeUniformBendFit(D, mid, maxAlpha).bendW <= safeDx) rLo = mid;
          else rHi = mid;
        }
        fit = computeUniformBendFit(D, rLo, maxAlpha);
      }
    }
    const fits = fit.bendW <= safeDx + 0.5;
    return {
      straight: false,
      uniform: true,
      fits,
      s,
      dx: safeDx,
      D,
      R: fit.R,
      alpha: fit.alpha,
      sinA: fit.sinA,
      cosA: fit.cosA,
      L: fit.L,
      bendW: Math.min(safeDx, fit.bendW),
    };
  }
  const a = safeDx / 2;
  const b = D / 2;
  const pureR = (a * a + b * b) / (2 * b);
  if (b <= a * 0.9 && pureR > maxAbsOffset + 4) {
    const sinA = Math.min(1, a / pureR);
    const cosA = Math.max(-1, 1 - b / pureR);
    return { straight: false, s, dx: safeDx, D, R: pureR, alpha: Math.atan2(sinA, cosA), sinA, cosA, L: 0 };
  }
  const beta = Math.atan2(D, safeDx);
  const alpha = Math.min(Math.PI * 0.44, Math.max(beta + 0.14, Math.PI * 0.25));
  const sinA = Math.sin(alpha);
  const cosA = Math.cos(alpha);
  const denom = Math.max(1e-4, 2 * (1 - cosA));
  let R = (safeDx * sinA - D * cosA) / denom;
  let L = (D * sinA - safeDx * (1 - cosA)) / (1 - cosA);
  if (!(R > maxAbsOffset + 3) || L < 0) {
    const fallbackR = Math.max(pureR, maxAbsOffset + 4);
    const fSin = Math.min(0.98, a / fallbackR);
    const fCos = Math.sqrt(Math.max(0, 1 - fSin * fSin));
    return { straight: false, s, dx: safeDx, D, R: fallbackR, alpha: Math.asin(fSin), sinA: fSin, cosA: fCos, L: 0, independent: true };
  }
  return { straight: false, s, dx: safeDx, D, R, alpha, sinA, cosA, L };
}

/**
 * 依据 `computeBiArcParams` 生成单条边线从 `(x0, y0)` 到 `(x1, y1)` 的同心圆弧 SVG 路径片段。
 * 在 `uniform` 模式下自动在 `[x0, x1]` 内通过 `startOffsetX` 居中或平行错位定位弯段，两端以平直切线无缝衔接。
 */
export function buildBiArcEdgeSegment(x0, x1, y0, y1, {
  groupCenterY0 = null,
  groupDy = null,
  params = null,
  startOffsetX = null,
  reverse = false,
  includeMove = true,
} = {}) {
  const dx = x1 - x0;
  const dy = groupDy != null ? groupDy : (y1 - y0);
  const offset = groupCenterY0 != null ? (y0 - groupCenterY0) : 0;
  const p = params || computeBiArcParams(dx, dy, Math.abs(offset));

  if (p.straight || Math.abs(y1 - y0) < 0.8) {
    if (reverse) return includeMove ? `M${x1},${y1} L${x0},${y0}` : `L${x0},${y0}`;
    return includeMove ? `M${x0},${y0} L${x1},${y1}` : `L${x1},${y1}`;
  }

  if (p.uniform && Math.abs((y1 - y0) - dy) <= 0.5) {
    const { s, R, sinA, cosA, L } = p;
    const bendW = Math.min(dx, p.bendW ?? dx);
    const slack = Math.max(0, dx - bendW);
    const leadIn = startOffsetX != null ? Math.max(0, Math.min(slack, startOffsetX)) : slack / 2;
    const bx0 = x0 + leadIn;
    const bx1 = bx0 + bendW;
    const r1 = Math.max(2, R - s * offset);
    const r2 = Math.max(2, R + s * offset);
    const p1x = bx0 + r1 * sinA;
    const p1y = y0 + s * r1 * (1 - cosA);
    const p2x = bx1 - r2 * sinA;
    const p2y = y1 - s * r2 * (1 - cosA);
    const sw1 = s > 0 ? 1 : 0;
    const sw2 = s > 0 ? 0 : 1;
    if (!reverse) {
      const parts = [];
      if (bx0 > x0 + 0.25) parts.push(`L${bx0},${y0}`);
      parts.push(`A${r1},${r1} 0 0 ${sw1} ${p1x},${p1y}`);
      if (L > 0.2) parts.push(`L${p2x},${p2y}`);
      parts.push(`A${r2},${r2} 0 0 ${sw2} ${bx1},${y1}`);
      if (x1 > bx1 + 0.25) parts.push(`L${x1},${y1}`);
      const seg = parts.join(" ");
      return includeMove ? `M${x0},${y0} ${seg}` : seg;
    }
    const parts = [];
    if (x1 > bx1 + 0.25) parts.push(`L${bx1},${y1}`);
    parts.push(`A${r2},${r2} 0 0 ${1 - sw2} ${p2x},${p2y}`);
    if (L > 0.2) parts.push(`L${p1x},${p1y}`);
    parts.push(`A${r1},${r1} 0 0 ${1 - sw1} ${bx0},${y0}`);
    if (bx0 > x0 + 0.25) parts.push(`L${x0},${y0}`);
    const seg = parts.join(" ");
    return includeMove ? `M${x1},${y1} ${seg}` : seg;
  }

  if (p.independent || Math.abs((y1 - y0) - dy) > 0.5) {
    const selfP = computeBiArcParams(dx, y1 - y0, 0);
    if (selfP.straight) {
      if (reverse) return includeMove ? `M${x1},${y1} L${x0},${y0}` : `L${x0},${y0}`;
      return includeMove ? `M${x0},${y0} L${x1},${y1}` : `L${x1},${y1}`;
    }
    const { s, R, sinA, cosA, L } = selfP;
    const p1x = x0 + R * sinA;
    const p1y = y0 + s * R * (1 - cosA);
    const p2x = x1 - R * sinA;
    const p2y = y1 - s * R * (1 - cosA);
    const sw1 = s > 0 ? 1 : 0;
    const sw2 = s > 0 ? 0 : 1;
    if (!reverse) {
      const seg = `A${R},${R} 0 0 ${sw1} ${p1x},${p1y}${L > 0.2 ? ` L${p2x},${p2y}` : ""} A${R},${R} 0 0 ${sw2} ${x1},${y1}`;
      return includeMove ? `M${x0},${y0} ${seg}` : seg;
    }
    const seg = `A${R},${R} 0 0 ${1 - sw2} ${p2x},${p2y}${L > 0.2 ? ` L${p1x},${p1y}` : ""} A${R},${R} 0 0 ${1 - sw1} ${x0},${y0}`;
    return includeMove ? `M${x1},${y1} ${seg}` : seg;
  }

  const { s, R, sinA, cosA, L } = p;
  const r1 = Math.max(2, R - s * offset);
  const r2 = Math.max(2, R + s * offset);
  const p1x = x0 + r1 * sinA;
  const p1y = y0 + s * r1 * (1 - cosA);
  const p2x = x1 - r2 * sinA;
  const p2y = y1 - s * r2 * (1 - cosA);
  const sw1 = s > 0 ? 1 : 0;
  const sw2 = s > 0 ? 0 : 1;
  if (!reverse) {
    const seg = `A${r1},${r1} 0 0 ${sw1} ${p1x},${p1y}${L > 0.2 ? ` L${p2x},${p2y}` : ""} A${r2},${r2} 0 0 ${sw2} ${x1},${y1}`;
    return includeMove ? `M${x0},${y0} ${seg}` : seg;
  }
  const seg = `A${r2},${r2} 0 0 ${1 - sw2} ${p2x},${p2y}${L > 0.2 ? ` L${p1x},${p1y}` : ""} A${r1},${r1} 0 0 ${1 - sw1} ${x0},${y0}`;
  return includeMove ? `M${x1},${y1} ${seg}` : seg;
}

/**
 * 保留供单测与渐进过渡使用的同心控制点偏移公式（向后兼容导出）。
 */
export function concentricBendControlX(sx, tx, dy, offsetFromCenter) {
  const dx = Math.max(1, tx - sx);
  const midX = (sx + tx) / 2;
  if (Math.abs(dy) < 0.5 || Math.abs(offsetFromCenter) < 0.1) return midX;
  const theta = Math.atan2(1.5 * dy, dx);
  const rawShift = -(offsetFromCenter / 1.5) * Math.tan(theta / 2);
  const maxShift = dx * 0.34;
  return midX + Math.max(-maxShift, Math.min(maxShift, rawShift));
}

/**
 * 绘制规范实心等宽同心 S 形流转弯带（涵盖合并 A/B/C、分拆 A/C、改置 B、改隶、职位合分）：
 * - `kind` 支持：`merge` / `merge_into` / `merge_partial` / `merge_synth` /
 *   `split` / `split_independent` / `split_whole` / `reorganize` / `affiliation` / `staff_merge` / `staff_split`。
 */
export function drawFlowRibbon(host, {
  sx,
  sy0,
  sy1,
  tx,
  ty0,
  ty1,
  kind = "merge",
  synthTarget = false,
  inferred = false,
  idPrefix = "norm",
  fill = null,
  stroke = null,
  strokeWidth = 1.18,
  opacity = 1,
  groupCenterY0 = null,
  groupDy = null,
} = {}) {
  const isPartial = kind === "merge_partial";
  const isSplitSide = kind === "split_independent";
  // 合并 B（部分并入）与分拆 A（侧边析出）：从源带边缘析出一支较细的光滑支带，源带主体不断裂
  let effSy0 = sy0;
  let effSy1 = sy1;
  if (isPartial || isSplitSide) {
    const sh = Math.max(2, sy1 - sy0);
    const branchH = Math.min(sh * 0.48, Math.max(4, (ty1 - ty0) * 0.65));
    const goingDown = ((ty0 + ty1) / 2) >= ((sy0 + sy1) / 2);
    if (goingDown) effSy0 = sy1 - branchH;
    else effSy1 = sy0 + branchH;
  }

  const sameHeight = Math.abs((effSy1 - effSy0) - (ty1 - ty0)) < 0.8;
  const cy0 = (effSy0 + effSy1) / 2;
  const cy1 = (ty0 + ty1) / 2;
  const refCenter = groupCenterY0 != null ? groupCenterY0 : cy0;
  const refDy = groupDy != null ? groupDy : (cy1 - cy0);

  let fillD;
  let edgeD;
  const biParams = sameHeight && tx > sx + 2
    ? computeBiArcParams(tx - sx, refDy, Math.max(Math.abs(effSy0 - refCenter), Math.abs(effSy1 - refCenter)), { uniformSlope: true })
    : null;
  if (biParams && biParams.fits !== false && !biParams.independent) {
    const topSeg = buildBiArcEdgeSegment(sx, tx, effSy0, ty0, { groupCenterY0: refCenter, groupDy: refDy, params: biParams, includeMove: false });
    const botSeg = buildBiArcEdgeSegment(sx, tx, effSy1, ty1, { groupCenterY0: refCenter, groupDy: refDy, params: biParams, includeMove: false });
    const botRev = buildBiArcEdgeSegment(sx, tx, effSy1, ty1, { groupCenterY0: refCenter, groupDy: refDy, params: biParams, reverse: true, includeMove: false });
    fillD = `M${sx - 0.6},${effSy0} L${sx},${effSy0} ${topSeg} L${tx + 0.6},${ty0} L${tx + 0.6},${ty1} L${tx},${ty1} ${botRev} L${sx - 0.6},${effSy1} Z`;
    edgeD = `M${sx},${effSy0} ${topSeg} M${sx},${effSy1} ${botSeg}`;
  } else {
    const midX = (sx + tx) / 2;
    fillD = `M${sx - 0.6},${effSy0} C${midX},${effSy0} ${midX},${ty0} ${tx + 0.6},${ty0} L${tx + 0.6},${ty1} C${midX},${ty1} ${midX},${effSy1} ${sx - 0.6},${effSy1} Z`;
    edgeD = `M${sx},${effSy0} C${midX},${effSy0} ${midX},${ty0} ${tx},${ty0} M${sx},${effSy1} C${midX},${effSy1} ${midX},${ty1} ${tx},${ty1}`;
  }

  const isReorg = kind === "reorganize";
  const isSplit = kind === "split" || kind === "split_independent" || kind === "split_whole";
  const isAffil = kind === "affiliation";
  const isStaff = kind === "staff_merge" || kind === "staff_split";
  const isSynth = synthTarget || kind === "merge_synth";
  const resolvedFill = fill || (
    isStaff
      ? NORM.staffOfficialFill
      : isAffil
        ? NORM.subFill
        : isReorg
          ? `url(#${idPrefix}-grad-reorg)`
          : isSplit
            ? `url(#${idPrefix}-grad-split)`
            : isSynth
              ? `url(#${idPrefix}-grad-synth)`
              : `url(#${idPrefix}-grad-merge)`
  );
  const resolvedStroke = stroke || (
    isStaff
      ? NORM.staffOfficialStroke
      : isReorg
        ? NORM.reorgEdge
        : isSynth
          ? NORM.synthStroke
          : NORM.subStroke
  );
  const dash = isReorg ? "3.4 2.3" : inferred ? "3.2 2.2" : null;

  const g = host.append("g").attr("class", `layered-internal-ribbon norm-flow-ribbon norm-flow-${kind}`);
  g.append("path")
    .attr("class", "norm-flow-fill")
    .attr("d", fillD)
    .attr("fill", resolvedFill)
    .attr("fill-opacity", isReorg ? opacity * 0.68 : opacity)
    .attr("stroke", "none");
  g.append("path")
    .attr("class", "norm-flow-edge")
    .attr("d", edgeD)
    .attr("fill", "none")
    .attr("stroke", resolvedStroke)
    .attr("stroke-width", strokeWidth)
    .attr("stroke-opacity", isReorg ? opacity * 0.78 : opacity * 0.94)
    .attr("stroke-dasharray", dash);
  return g;
}

/**
 * 绘制分拆 C（整体拆分为新机构）光滑分岔口：母体终结并无缝分岔为 >=2 条平级独立条带。
 */
export function drawBifurcationFork(host, {
  sx,
  sy0,
  sy1,
  targets = [],
  inferred = false,
  fill = NORM.subFill,
  stroke = NORM.subStroke,
  strokeWidth = 1.18,
} = {}) {
  if (!targets.length) return null;
  const ordered = [...targets].sort((a, b) => a.ty0 - b.ty0);
  const g = host.append("g").attr("class", "norm-bifurcation-fork");
  const n = ordered.length;
  const bandH = (sy1 - sy0) / n;
  ordered.forEach((tgt, i) => {
    const sliceY0 = sy0 + i * bandH;
    const sliceY1 = sliceY0 + bandH;
    drawFlowRibbon(g, {
      sx,
      sy0: sliceY0,
      sy1: sliceY1,
      tx: tgt.tx,
      ty0: tgt.ty0,
      ty1: tgt.ty1,
      kind: "split_whole",
      inferred,
      fill: tgt.fill || fill,
      stroke: tgt.stroke || stroke,
      strokeWidth,
    });
  });
  return g;
}

/**
 * 绘制上沿平直、下沿在 `[bendX0, bendX1]` 走廊内以同族双圆弧平滑展开或收口肩部的上级/承接机构长带。
 */
export function drawExpandingShoulderBand(host, {
  x0,
  x1,
  splitX,
  bendX0 = null,
  bendX1 = null,
  topY,
  preBotY,
  postBotY,
  fill = NORM.extFill,
  stroke = NORM.extStroke,
  dashLeftEnd = x0,
  maskId = null,
  shoulderHalfW = 14,
} = {}) {
  const g = host.append("g").attr("class", "norm-shoulder-band");
  if (maskId) g.attr("mask", `url(#${maskId})`);

  const s0 = bendX0 != null ? Math.max(x0 + 4, bendX0) : Math.max(x0 + 4, splitX - shoulderHalfW);
  const s1 = bendX1 != null ? Math.min(x1 - 4, bendX1) : Math.min(x1 - 4, splitX + shoulderHalfW);

  const flatShoulder = Math.abs(postBotY - preBotY) < 1 || s1 <= s0 + 2;
  const shoulderFwd = flatShoulder ? "" : buildBiArcEdgeSegment(s0, s1, preBotY, postBotY, { includeMove: false });
  const shoulderRev = flatShoulder ? "" : buildBiArcEdgeSegment(s0, s1, preBotY, postBotY, { reverse: true, includeMove: false });
  const fillPath = flatShoulder
    ? `M${x0},${topY} H${x1} V${postBotY} H${x0} Z`
    : `M${x0},${topY} H${x1} V${postBotY} H${s1} ${shoulderRev} H${x0} Z`;
  g.append("path").attr("d", fillPath).attr("fill", fill).attr("stroke", "none");

  const solidStart = Math.min(s0, Math.max(x0, dashLeftEnd));
  if (solidStart > x0 + 2) {
    g.append("path")
      .attr("d", `M${solidStart},${topY} H${x0} V${preBotY} H${solidStart}`)
      .attr("fill", "none")
      .attr("stroke", stroke)
      .attr("stroke-width", 0.95)
      .attr("stroke-dasharray", "4.2 2.8");
  } else {
    g.append("line")
      .attr("x1", x0).attr("x2", x0).attr("y1", topY).attr("y2", preBotY)
      .attr("stroke", stroke).attr("stroke-width", 0.95);
  }
  g.append("line")
    .attr("x1", solidStart).attr("x2", x1).attr("y1", topY).attr("y2", topY)
    .attr("stroke", stroke).attr("stroke-width", 0.95);

  const botEdge = flatShoulder
    ? `M${solidStart},${postBotY} H${x1}`
    : `M${solidStart},${preBotY} H${s0} ${shoulderFwd} H${x1}`;
  g.append("path")
    .attr("d", botEdge)
    .attr("fill", "none")
    .attr("stroke", stroke)
    .attr("stroke-width", 0.95);

  return g;
}

/**
 * 绘制阶梯收口根机构外框（如 1005.10 / 1071.11 早期划出营造场务时外框下缘顺势平滑收口，
 * 且终结端朱砂 `|` 只封住真正终止的墙体段，绝不切断继续外流的改隶通道）。
 */
export function drawContractingRootFrame(host, {
  x0,
  x1,
  topY,
  steps = [],
  dashLeftEnd = x0,
  fill = NORM.rootFill,
  stroke = NORM.rootStroke,
  continuesRight = false,
  abolishedAtRight = false,
  outflowOpenings = [],
  maskId = null,
} = {}) {
  if (!steps.length) return null;
  const sortedSteps = [...steps].sort((a, b) => a.x - b.x);
  const g = host.append("g").attr("class", "layered-root-frame-group");
  if (maskId) g.attr("mask", `url(#${maskId})`);

  // 构造带平滑肩部收口的闭合填充路径（从左下逆向回到 x0）
  const firstBot = sortedSteps[0].bottomY;
  const lastBot = sortedSteps.at(-1).bottomY;
  let bottomFwd = "";
  let bottomRev = "";
  const transitions = [];
  for (let i = 1; i < sortedSteps.length; i += 1) {
    const prev = sortedSteps[i - 1];
    const cur = sortedSteps[i];
    if (Math.abs(cur.bottomY - prev.bottomY) < 1) continue;
    const bx0 = Math.max(x0 + 8, cur.x - 10);
    const bx1 = Math.min(x1 - 4, cur.x + 12);
    transitions.push({ bx0, bx1, y0: prev.bottomY, y1: cur.bottomY });
  }

  let cursorX = Math.max(x0, dashLeftEnd);
  let cursorY = firstBot;
  bottomFwd = `M${cursorX},${cursorY}`;
  for (const tr of transitions) {
    if (tr.bx0 > cursorX) bottomFwd += ` H${tr.bx0}`;
    if (tr.bx1 > tr.bx0 + 2) {
      bottomFwd += ` ${buildBiArcEdgeSegment(tr.bx0, tr.bx1, tr.y0, tr.y1, { includeMove: false })}`;
      cursorX = tr.bx1;
    } else {
      bottomFwd += ` V${tr.y1}`;
      cursorX = tr.bx0;
    }
    cursorY = tr.y1;
  }
  if (x1 > cursorX) bottomFwd += ` H${x1}`;

  let revCursorX = x1;
  for (let i = transitions.length - 1; i >= 0; i -= 1) {
    const tr = transitions[i];
    if (revCursorX > tr.bx1) bottomRev += ` H${tr.bx1}`;
    if (tr.bx1 > tr.bx0 + 2) {
      bottomRev += ` ${buildBiArcEdgeSegment(tr.bx0, tr.bx1, tr.y0, tr.y1, { reverse: true, includeMove: false })}`;
      revCursorX = tr.bx0;
    } else {
      bottomRev += ` V${tr.y0}`;
      revCursorX = tr.bx0;
    }
  }
  bottomRev += ` H${x0} Z`;

  const fillD = `M${x0},${topY} H${x1} V${lastBot}${bottomRev}`;
  g.append("path")
    .attr("class", "layered-root-frame")
    .attr("d", fillD)
    .attr("fill", fill)
    .attr("stroke", "none");

  const solidStart = Math.min(x1, Math.max(x0, dashLeftEnd));
  if (solidStart > x0 + 2) {
    g.append("path")
      .attr("d", `M${solidStart},${topY} H${x0} V${firstBot} H${solidStart}`)
      .attr("fill", "none")
      .attr("stroke", stroke)
      .attr("stroke-width", 1.0)
      .attr("stroke-dasharray", "4.2 2.8");
  } else {
    g.append("line")
      .attr("x1", x0).attr("x2", x0)
      .attr("y1", topY).attr("y2", firstBot)
      .attr("stroke", stroke).attr("stroke-width", 1.0);
  }
  g.append("line")
    .attr("x1", solidStart).attr("x2", x1)
    .attr("y1", topY).attr("y2", topY)
    .attr("stroke", stroke).attr("stroke-width", 1.0);
  g.append("path")
    .attr("d", bottomFwd)
    .attr("fill", "none")
    .attr("stroke", stroke)
    .attr("stroke-width", 1.0);

  // 右侧终止墙体：自动避让所有穿出根框的改隶通道（绝不让竖线或朱砂 `|` 切断外流带）
  if (!continuesRight) {
    const holes = (outflowOpenings || [])
      .map(([a, b]) => [Math.max(topY, a), Math.min(lastBot, b)])
      .filter(([a, b]) => b > a + 0.5)
      .sort((a, b) => a[0] - b[0]);
    const mergedHoles = [];
    for (const h of holes) {
      const prev = mergedHoles.at(-1);
      if (prev && h[0] <= prev[1] + 0.5) prev[1] = Math.max(prev[1], h[1]);
      else mergedHoles.push([...h]);
    }
    const wallSegments = [];
    let wy = topY;
    for (const [ha, hb] of mergedHoles) {
      if (ha > wy + 1) wallSegments.push([wy, ha]);
      wy = Math.max(wy, hb);
    }
    if (lastBot > wy + 1) wallSegments.push([wy, lastBot]);

    for (const [wa, wb] of wallSegments) {
      if (abolishedAtRight) {
        g.append("line")
          .attr("class", "root-abolish-wall")
          .attr("x1", x1).attr("x2", x1)
          .attr("y1", wa).attr("y2", wb)
          .attr("stroke", NORM.abolishBar)
          .attr("stroke-width", 2.25);
      } else {
        g.append("line")
          .attr("x1", x1).attr("x2", x1)
          .attr("y1", wa).attr("y2", wb)
          .attr("stroke", stroke)
          .attr("stroke-width", 1.25);
      }
    }
  }
  return g;
}

// ---------------------------------------------------------------------------
// 职事脉线（花青蓝 · 同源职事守恒）与编制变化（平底阶梯 / 兼领纵连线）原语
// ---------------------------------------------------------------------------

/**
 * 绘制花青蓝同源职事脉线（支持左端未载虚线、跨机构平滑 S 弯转入/转出箭头 `→`、
 * 职掌扩大实心圆点 `●` 与职掌收窄朱砂短竖 `|`）。
 */
export function drawDutyVein(host, {
  x0,
  y0,
  x1,
  y1 = y0,
  bendX0 = null,
  bendX1 = null,
  label = "",
  startDashedUntil = null,
  arrowEnd = false,
  expandPoints = [],
  narrowAtX = null,
  stroke = NORM.dutyMain,
  strokeWidth = 1.65,
  idPrefix = "norm",
  fontFamily = "FZQingKeBenYueSongS, Songti SC, serif",
} = {}) {
  const g = host.append("g").attr("class", "norm-duty-vein");
  const isBent = Math.abs(y1 - y0) >= 0.8;
  const bx0 = bendX0 != null ? Math.max(x0, bendX0) : x0 + (x1 - x0) * 0.35;
  const bx1 = bendX1 != null ? Math.min(x1, bendX1) : x0 + (x1 - x0) * 0.65;

  const dashEnd = startDashedUntil != null ? Math.min(x1, Math.max(x0, startDashedUntil)) : x0;
  if (dashEnd > x0 + 2) {
    g.append("line")
      .attr("x1", x0).attr("x2", dashEnd)
      .attr("y1", y0).attr("y2", y0)
      .attr("stroke", stroke)
      .attr("stroke-width", strokeWidth)
      .attr("stroke-dasharray", "3.6 2.6");
  }

  let solidD;
  if (!isBent) {
    solidD = `M${dashEnd},${y0} H${x1}`;
  } else {
    const segStart = Math.max(dashEnd, bx0);
    const segEnd = Math.max(segStart + 2, bx1);
    const curve = buildBiArcEdgeSegment(segStart, segEnd, y0, y1, { includeMove: false });
    solidD = `M${dashEnd},${y0}${segStart > dashEnd ? ` H${segStart}` : ""} ${curve}${x1 > segEnd ? ` H${x1}` : ""}`;
  }

  const line = g.append("path")
    .attr("class", "duty-vein-path")
    .attr("d", solidD)
    .attr("fill", "none")
    .attr("stroke", stroke)
    .attr("stroke-width", strokeWidth)
    .attr("stroke-linecap", "round");
  if (arrowEnd) {
    line.attr("marker-end", `url(#${idPrefix}-duty-arrow)`);
  }

  // B1 职掌扩大：脉线实心花青圆点 ●（专用于职事脉线，不混作事件微标）
  for (const pt of expandPoints) {
    g.append("circle")
      .attr("class", "duty-expand-dot")
      .attr("cx", pt.x).attr("cy", pt.y ?? y0)
      .attr("r", 3.1)
      .attr("fill", NORM.dutyDot);
    if (pt.label) {
      g.append("text")
        .attr("x", pt.x + 5).attr("y", (pt.y ?? y0) - 4)
        .attr("font-size", 9.4)
        .style("font-family", fontFamily)
        .attr("fill", stroke)
        .text(pt.label);
    }
  }

  // B2 职掌收窄：脉线右端短朱砂竖线 |
  if (Number.isFinite(narrowAtX)) {
    g.append("line")
      .attr("class", "duty-narrow-cap")
      .attr("x1", narrowAtX).attr("x2", narrowAtX)
      .attr("y1", y1 - 5).attr("y2", y1 + 5)
      .attr("stroke", NORM.dutyEnd)
      .attr("stroke-width", 2.0);
  }

  if (label) {
    const midX = isBent ? Math.max(dashEnd + 6, (dashEnd + Math.max(dashEnd, bx0)) / 2) : (dashEnd + x1) / 2;
    const textY = y0 - 4.2;
    g.append("text")
      .attr("class", "duty-vein-label")
      .attr("x", midX)
      .attr("y", textY)
      .attr("text-anchor", "middle")
      .attr("font-size", 9.6)
      .style("font-family", fontFamily)
      .attr("fill", stroke)
      .text(label);
  }
  return g;
}

/**
 * 编制变化 B（员额增减）与方案二「全圆角官职胶囊＋品色圆徽头」绘制器：
 * - 正官（`isClerk = false`）：全圆角绛紫胶囊（`#efe0ec` / `#6d4c6b`）＋左端圆形徽头「官」；
 * - 吏额/兵匠（`isClerk = true`）：冷灰蓝虚边细胶囊（`#e9eef2` / `#607382`）＋左端圆形徽头「吏」；
 * - 员额变动段采用圆端平底平滑三次贝塞尔鼓起轮廓，支持段首齐高 `||` 增置、段尾齐高朱砂 `|` 省罢与段内 `>` 改称折缝。
 */
export function drawSteppedStaffBar(host, segments, {
  baseY,
  minH = 11,
  maxH = 18,
  isClerk = false,
  hasExplicitStart = false,
  hasExplicitEnd = false,
  openLeft = false,
  openRight = false,
  possibleRanges = [],
  fontFamily = "FZQingKeBenYueSongS, Songti SC, serif",
} = {}) {
  const valid = (segments || []).filter((s) => Number.isFinite(s.x0) && Number.isFinite(s.x1) && s.x1 > s.x0 + 1);
  if (!valid.length) return null;

  const numericQuotas = valid.map((s) => s.numericQuota).filter((q) => Number.isFinite(q) && q > 0);
  const minQ = numericQuotas.length ? Math.min(...numericQuotas) : 1;
  const maxQ = numericQuotas.length ? Math.max(...numericQuotas) : 1;
  const heightOf = (seg) => {
    if (!Number.isFinite(seg.numericQuota) || seg.numericQuota <= 0 || maxQ <= minQ) {
      return Math.round((minH + maxH) * 0.52);
    }
    const ratio = (Math.sqrt(seg.numericQuota) - Math.sqrt(minQ)) / Math.max(1e-6, Math.sqrt(maxQ) - Math.sqrt(minQ));
    return minH + ratio * (maxH - minH);
  };

  const fill = isClerk ? NORM.staffClerkFill : NORM.staffOfficialFill;
  const stroke = isClerk ? NORM.staffClerkStroke : NORM.staffOfficialStroke;
  const badgeFill = isClerk ? NORM.staffClerkBadge : NORM.staffOfficialBadge;
  const textFill = isClerk ? NORM.staffClerkText : NORM.staffOfficialText;
  const badgeChar = isClerk ? "吏" : "官";
  const g = host.append("g").attr("class", `norm-stepped-staff ${isClerk ? "is-clerk" : "is-official"}`);

  // 合并相邻连续段以绘制光滑圆端平底胶囊
  const runs = [];
  for (const seg of valid) {
    const h = heightOf(seg);
    const enriched = { ...seg, h, topY: baseY - h };
    const prevRun = runs.at(-1);
    const prevSeg = prevRun?.at(-1);
    if (prevSeg && Math.abs(seg.x0 - prevSeg.x1) <= 1.5) prevRun.push(enriched);
    else runs.push([enriched]);
  }

  for (let rIdx = 0; rIdx < runs.length; rIdx += 1) {
    const run = runs[rIdx];
    const rx0 = run[0].x0;
    const rx1 = run.at(-1).x1;
    const runW = rx1 - rx0;
    const firstH = run[0].h;
    const lastH = run.at(-1).h;
    const isRunOpenLeft = openLeft && rIdx === 0;
    const isRunOpenRight = openRight && rIdx === runs.length - 1;
    const hasHeightStep = run.some((s) => Math.abs(s.h - firstH) >= 0.8);
    const strokeW = isClerk ? 0.95 : 1.05;
    const dashAttr = isClerk ? "3 1.8" : null;

    if (!hasHeightStep && !isRunOpenLeft && !isRunOpenRight) {
      const r = Math.min(firstH / 2, runW / 2);
      g.append("rect")
        .attr("class", "staff-stepped-fill staff-capsule")
        .attr("x", rx0)
        .attr("y", run[0].topY)
        .attr("width", runW)
        .attr("height", firstH)
        .attr("rx", r)
        .attr("ry", r)
        .attr("fill", fill)
        .attr("stroke", stroke)
        .attr("stroke-width", strokeW)
        .attr("stroke-dasharray", dashAttr);
    } else {
      const rL = isRunOpenLeft ? 0 : Math.min(firstH / 2, Math.max(2, runW * 0.25));
      const rR = isRunOpenRight ? 0 : Math.min(lastH / 2, Math.max(2, runW * 0.25));

      // 构造顶边路径（含员额平滑三次贝塞尔过渡）
      const buildTopChain = () => {
        let chain = "";
        for (let i = 0; i < run.length; i += 1) {
          const seg = run[i];
          const next = run[i + 1];
          if (next && Math.abs(next.topY - seg.topY) >= 0.8) {
            const ramp = Math.min(10, (seg.x1 - seg.x0) * 0.35, (next.x1 - next.x0) * 0.35);
            const xA = Math.max(rx0 + rL, seg.x1 - ramp);
            const xB = Math.min(rx1 - rR, next.x0 + ramp);
            const midX = (xA + xB) / 2;
            chain += ` H${xA} C${midX},${seg.topY} ${midX},${next.topY} ${xB},${next.topY}`;
          } else {
            const xEnd = next ? seg.x1 : (rx1 - rR);
            chain += ` H${Math.max(rx0 + rL, xEnd)}`;
          }
        }
        return chain;
      };
      const topChain = buildTopChain();

      // 闭合填充轮廓
      let fillD = isRunOpenLeft
        ? `M${rx0},${baseY} V${run[0].topY}`
        : `M${rx0 + rL},${baseY} A${rL},${rL} 0 0 1 ${rx0 + rL},${run[0].topY}`;
      fillD += topChain;
      fillD += isRunOpenRight
        ? ` V${baseY} Z`
        : ` A${rR},${rR} 0 0 1 ${rx1 - rR},${baseY} Z`;

      if (!isRunOpenLeft && !isRunOpenRight) {
        g.append("path")
          .attr("class", "staff-stepped-fill staff-capsule")
          .attr("d", fillD)
          .attr("fill", fill)
          .attr("stroke", stroke)
          .attr("stroke-width", strokeW)
          .attr("stroke-dasharray", dashAttr);
      } else {
        // 敞口接跨槽 S 弯：填充与描边分离，省略敞口竖边，与 S 弯上下边线像素级零缝衔接
        g.append("path")
          .attr("class", "staff-stepped-fill staff-capsule")
          .attr("d", fillD)
          .attr("fill", fill)
          .attr("stroke", "none");
        let borderD;
        if (isRunOpenLeft && isRunOpenRight) {
          borderD = `M${rx0},${run[0].topY}${topChain} M${rx0},${baseY} H${rx1}`;
        } else if (isRunOpenRight) {
          borderD = `M${rx1},${baseY} H${rx0 + rL} A${rL},${rL} 0 0 1 ${rx0 + rL},${run[0].topY}${topChain}`;
        } else {
          borderD = `M${rx0},${run[0].topY}${topChain} A${rR},${rR} 0 0 1 ${rx1 - rR},${baseY} H${rx0}`;
        }
        g.append("path")
          .attr("class", "staff-capsule-border")
          .attr("d", borderD)
          .attr("fill", "none")
          .attr("stroke", stroke)
          .attr("stroke-width", strokeW)
          .attr("stroke-dasharray", dashAttr);
      }
    }

    // 可能的起止未载虚线轮廓叠加
    for (const [pa, pb] of possibleRanges) {
      const dx0 = Math.max(rx0, pa);
      const dx1 = Math.min(rx1, pb);
      if (dx1 - dx0 > 1.5) {
        g.append("line")
          .attr("x1", dx0).attr("x2", dx1)
          .attr("y1", baseY).attr("y2", baseY)
          .attr("stroke", stroke).attr("stroke-width", 1.05).attr("stroke-dasharray", "3.5 2.5");
      }
    }

    // 左端品色/官阶圆徽头（官 / 吏）
    let badgePad = 5;
    if (runW >= 26 && firstH >= 10) {
      const badgeR = Math.min(5.2, firstH * 0.37);
      const badgeCx = rx0 + Math.max(firstH * 0.5, badgeR + 2.2);
      const badgeCy = baseY - firstH / 2;
      g.append("circle")
        .attr("class", "staff-emblem-badge")
        .attr("cx", badgeCx)
        .attr("cy", badgeCy)
        .attr("r", badgeR)
        .attr("fill", badgeFill);
      if (badgeR >= 4.0) {
        g.append("text")
          .attr("class", "staff-emblem-char")
          .attr("x", badgeCx)
          .attr("y", badgeCy + badgeR * 0.42)
          .attr("text-anchor", "middle")
          .attr("font-size", Math.max(5.6, badgeR * 1.12))
          .attr("font-weight", 700)
          .style("font-family", fontFamily)
          .attr("fill", "#ffffff")
          .style("pointer-events", "none")
          .text(badgeChar);
      }
      badgePad = (badgeCx - rx0) + badgeR + 3.5;
    }

    // 官职改称上下书口双侧微凹契口（方案 A）
    for (let i = 1; i < run.length; i += 1) {
      if (run[i].isRename) {
        const seamHTop = Math.min(run[i - 1].topY, run[i].topY);
        drawRenameChevron(g, run[i].x0, seamHTop, baseY, {
          leftFill: fill,
          outerBg: NORM.subFill,
          inferred: Boolean(run[i].inferred),
          stroke,
          strokeWidth: 1.05,
        });
      }
    }

    // A1 增置齐高 `||` 与 A2 省罢齐高朱砂 `|`（紧贴胶囊外侧，不裁切圆角端头）
    if (hasExplicitStart && rIdx === 0) {
      drawStartDoubleBar(g, Math.max(0, rx0 - 3.2), run[0].topY, baseY, runW, {
        outerStroke: isClerk ? stroke : NORM.staffStartBar,
        innerStroke: stroke,
      });
    } else if (rIdx > 0) {
      drawStartDoubleBar(g, Math.max(0, rx0 - 3.2), run[0].topY, baseY, runW, {
        outerStroke: isClerk ? stroke : NORM.staffStartBar,
        innerStroke: stroke,
      });
    }
    if (rIdx < runs.length - 1 || hasExplicitEnd) {
      drawEndCapBar(g, rx1 + 2.0, run.at(-1).topY, baseY, "abolish");
    }

    // 段内标注（官名 + 员额，避让左端圆徽并按段宽裁切）
    for (let sIdx = 0; sIdx < run.length; sIdx += 1) {
      const seg = run[sIdx];
      const leftPad = sIdx === 0 ? badgePad : 5;
      const segW = seg.x1 - seg.x0 - leftPad - 4;
      if (segW < 18 || seg.h < 9.5 || !seg.label) continue;
      const fontSize = seg.h >= 14 ? 9.8 : 9.0;
      const maxChars = Math.max(1, Math.floor(segW / (fontSize * 0.92)));
      const rawLabel = String(seg.label);
      const shown = rawLabel.length <= maxChars
        ? rawLabel
        : (maxChars >= 3 ? `${rawLabel.slice(0, maxChars - 1)}…` : "");
      if (!shown) continue;
      const textEl = g.append("text")
        .attr("class", "staff-stepped-label")
        .attr("x", seg.x0 + leftPad)
        .attr("y", baseY - seg.h / 2 + fontSize * 0.34)
        .attr("font-size", fontSize)
        .style("font-family", fontFamily)
        .attr("fill", textFill)
        .text(shown);
      if (shown !== rawLabel) textEl.append("title").text(rawLabel);
    }
  }
  g._staffFirstH = runs[0][0].h;
  g._staffLastH = runs.at(-1).at(-1).h;
  return g;
}

/**
 * 编制变化 C（改为兼领）：绘垂直连线（两端实心圆点 `●—●`）自兼领官胶囊连入被领机构，并接虚横线标注兼领期。
 */
export function drawConcurrentConnector(host, {
  x,
  fromY,
  toY,
  endX,
  label = "兼领",
  stroke = NORM.staffConcurrentStroke,
  fontFamily = "FZQingKeBenYueSongS, Songti SC, serif",
} = {}) {
  const g = host.append("g").attr("class", "norm-staff-concurrent");
  g.append("line")
    .attr("x1", x).attr("x2", x)
    .attr("y1", fromY).attr("y2", toY)
    .attr("stroke", stroke)
    .attr("stroke-width", 1.2);
  g.append("circle").attr("cx", x).attr("cy", fromY).attr("r", 2.3).attr("fill", stroke);
  g.append("circle").attr("cx", x).attr("cy", toY).attr("r", 2.3).attr("fill", stroke);
  if (Number.isFinite(endX) && endX > x + 4) {
    g.append("line")
      .attr("x1", x + 2.3).attr("x2", endX)
      .attr("y1", toY).attr("y2", toY)
      .attr("stroke", stroke)
      .attr("stroke-width", 1.15)
      .attr("stroke-dasharray", "3 2");
    if (label) {
      g.append("text")
        .attr("x", x + 8).attr("y", toY - 3)
        .attr("font-size", 9.2)
        .style("font-family", fontFamily)
        .attr("fill", stroke)
        .text(label);
    }
  }
  return g;
}

/**
 * 事件微标绘制器：按 2026-11-26 定稿口径默认暂不绘制（`EVENT_GLYPHS_ENABLED = false`）。
 * 仅在显式传入 `{ force: true }` 时绘制 8 类官方矢量微标（停用 `▲` 与 `□`，区分花青 `◇` 职事与赭棕 `◆` 编制）。
 */
export function drawNormEventGlyph(host, kind, cx, cy, { color = NORM.accent, force = false } = {}) {
  if (!EVENT_GLYPHS_ENABLED && !force) return null;
  const g = host.append("g").attr("class", "norm-event-glyph").attr("data-glyph", kind || "event");
  switch (kind) {
    case "establish":
    case "firstSeen":
      g.append("circle").attr("cx", cx).attr("cy", cy).attr("r", 2.6)
        .attr("fill", "none").attr("stroke", color).attr("stroke-width", 1.05);
      break;
    case "restore":
      g.append("circle").attr("cx", cx).attr("cy", cy).attr("r", 2.85)
        .attr("fill", "none").attr("stroke", color).attr("stroke-width", 1.05);
      g.append("circle").attr("cx", cx).attr("cy", cy).attr("r", 1.15)
        .attr("fill", color).attr("stroke", "none");
      break;
    case "abolish":
      g.append("rect").attr("x", cx - 2.25).attr("y", cy - 2.25).attr("width", 4.5).attr("height", 4.5)
        .attr("fill", color).attr("stroke", "none");
      break;
    case "rename":
    case "reorganize":
      g.append("circle").attr("cx", cx).attr("cy", cy).attr("r", 2.7)
        .attr("fill", "none").attr("stroke", color).attr("stroke-width", 1.05);
      g.append("path").attr("d", `M${cx},${cy - 2.7} A2.7,2.7 0 0 0 ${cx},${cy + 2.7} Z`)
        .attr("fill", color).attr("stroke", "none");
      break;
    case "merge":
    case "incorporate":
      g.append("path").attr("d", `M${cx - 2.7},${cy - 2.1} L${cx + 2.7},${cy - 2.1} L${cx},${cy + 2.6} Z`)
        .attr("fill", color).attr("stroke", "none");
      break;
    case "reparent":
    case "affiliation_change":
      g.append("path").attr("d", `M${cx - 2.2},${cy - 2.5} L${cx - 2.2},${cy + 2.5} L${cx + 2.6},${cy} Z`)
        .attr("fill", color).attr("stroke", "none");
      break;
    case "duty_transfer":
    case "duty":
      g.append("path").attr("d", `M${cx},${cy - 2.8} L${cx + 2.8},${cy} L${cx},${cy + 2.8} L${cx - 2.8},${cy} Z`)
        .attr("fill", "none").attr("stroke", NORM.dutyMain).attr("stroke-width", 1.05);
      break;
    case "staff":
    case "staffEnd":
      g.append("path").attr("d", `M${cx},${cy - 2.8} L${cx + 2.8},${cy} L${cx},${cy + 2.8} L${cx - 2.8},${cy} Z`)
        .attr("fill", NORM.rootStroke).attr("stroke", "none");
      break;
    default:
      return null;
  }
  return g;
}

/**
 * 动态单行底部编码图例项定义（零草稿代号、不包含已关闭的事件微标行，仅按本图实际出现的原语筛选）。
 */
export const ENCODING_LEGEND_ITEMS = {
  start: {
    label: "始置 / 复置",
    svg: `<rect x="4" y="2" width="22" height="10" fill="${NORM.subFill}" stroke="${NORM.subStroke}" stroke-width="1"/><line x1="4" y1="2" x2="4" y2="12" stroke="${NORM.startBar}" stroke-width="2"/><line x1="7.1" y1="2.4" x2="7.1" y2="11.6" stroke="${NORM.subStroke}" stroke-width="0.85"/>`,
  },
  abolish: {
    label: "罢废 / 终结",
    svg: `<rect x="3" y="2" width="22" height="10" fill="${NORM.subFill}" stroke="${NORM.subStroke}" stroke-width="1"/><line x1="25" y1="2" x2="25" y2="12" stroke="${NORM.abolishBar}" stroke-width="2.15"/>`,
  },
  rename: {
    label: "改名",
    svg: `<rect x="2" y="3" width="26" height="9" rx="2.5" fill="${NORM.subFill}" stroke="${NORM.subStroke}" stroke-width="0.95"/><line x1="15" y1="3.5" x2="15" y2="11.5" stroke="${NORM.subStroke}" stroke-width="0.9" stroke-opacity="0.55" stroke-dasharray="2 1.8"/><rect x="8.5" y="0.6" width="13" height="6.2" rx="3.1" fill="#fcfaf5" stroke="${NORM.subStroke}" stroke-width="0.8"/><text x="15" y="5.1" text-anchor="middle" font-size="4.6" fill="${NORM.rootText}">改名</text>`,
  },
  disjoint: {
    label: "暂罢复置",
    svg: `<line x1="4" y1="2" x2="4" y2="12" stroke="${NORM.abolishBar}" stroke-width="2"/><line x1="6" y1="3" x2="22" y2="3" stroke="${NORM.gapDash}" stroke-width="0.9" stroke-dasharray="2.4 2.8"/><line x1="6" y1="11" x2="22" y2="11" stroke="${NORM.gapDash}" stroke-width="0.9" stroke-dasharray="2.4 2.8"/><line x1="24" y1="2" x2="24" y2="12" stroke="${NORM.startBar}" stroke-width="2"/><line x1="27" y1="2.5" x2="27" y2="11.5" stroke="${NORM.subStroke}" stroke-width="0.8"/>`,
  },
  possible: {
    label: "起止未载",
    svg: `<rect x="2" y="2" width="26" height="10" fill="${NORM.subFill}" stroke="${NORM.subStroke}" stroke-width="1.1" stroke-dasharray="4 2.6"/>`,
  },
  nominal: {
    label: "名存实废",
    svg: `<rect x="2" y="2" width="26" height="10" fill="${NORM.nominalFill}" stroke="${NORM.nominalStroke}" stroke-width="1"/>`,
  },
  dualParent: {
    label: "多头统属",
    svg: `<rect x="2" y="1.5" width="26" height="8" fill="${MINERAL_SLEEVE_PALETTES[0].bg}" fill-opacity="0.7" stroke="${MINERAL_SLEEVE_PALETTES[0].border}" stroke-width="1"/><rect x="2" y="4.5" width="26" height="8" fill="${MINERAL_SLEEVE_PALETTES[1].bg}" fill-opacity="0.55" stroke="${MINERAL_SLEEVE_PALETTES[1].border}" stroke-width="1"/>`,
  },
  nestedSuperior: {
    label: "多层上级套框",
    svg: `<rect x="2" y="1" width="26" height="12" fill="${MINERAL_SLEEVE_PALETTES[1].bg}" stroke="${MINERAL_SLEEVE_PALETTES[1].border}" stroke-width="0.9"/><rect x="6" y="4" width="20" height="7" fill="${MINERAL_SLEEVE_PALETTES[0].bg}" stroke="${MINERAL_SLEEVE_PALETTES[0].border}" stroke-width="0.9"/>`,
  },
  mergeGlide: {
    label: "并入 / 分出滑转",
    svg: `<path d="M2,11 H9 C14,11 16,3 21,3 H28 V7 H21 C16,7 14,13 9,13 H2 Z" fill="${NORM.subFill}" stroke="${NORM.subStroke}" stroke-width="0.95"/>`,
  },
  dutyVein: {
    label: "职事脉线",
    svg: `<line x1="2" y1="7" x2="24" y2="7" stroke="${NORM.dutyMain}" stroke-width="1.65"/><path d="M22,4 L28,7 L22,10 Z" fill="${NORM.dutyMain}"/>`,
  },
  dutyExpand: {
    label: "职掌扩大",
    svg: `<line x1="2" y1="7" x2="28" y2="7" stroke="${NORM.dutyMain}" stroke-width="1.65"/><circle cx="15" cy="7" r="3" fill="${NORM.dutyDot}"/>`,
  },
  staffOfficial: {
    label: "官职胶囊",
    svg: `<rect x="2" y="2" width="26" height="10" rx="5" fill="${NORM.staffOfficialFill}" stroke="${NORM.staffOfficialStroke}" stroke-width="1.05"/><circle cx="7.2" cy="7" r="3.2" fill="${NORM.staffOfficialBadge}"/>`,
  },
  staffClerk: {
    label: "吏额 / 兵匠",
    svg: `<rect x="2" y="2.5" width="26" height="9" rx="4.5" fill="${NORM.staffClerkFill}" stroke="${NORM.staffClerkStroke}" stroke-width="0.95" stroke-dasharray="3 1.8"/><circle cx="6.8" cy="7" r="2.6" fill="${NORM.staffClerkBadge}"/>`,
  },
  staffQuota: {
    label: "员额增减",
    svg: `<path d="M5.5,12 A3.5,3.5 0 0 1 5.5,5 H10 C12.5,5 12.5,2 15,2 H24 A3.5,3.5 0 0 1 24,12 Z" fill="${NORM.staffOfficialFill}" stroke="${NORM.staffOfficialStroke}" stroke-width="1"/>`,
  },
  staffConcurrent: {
    label: "改为兼领",
    svg: `<line x1="7" y1="2.5" x2="7" y2="10.5" stroke="${NORM.staffConcurrentStroke}" stroke-width="1.2"/><circle cx="7" cy="2.5" r="2" fill="${NORM.staffConcurrentStroke}"/><circle cx="7" cy="10.5" r="2" fill="${NORM.staffConcurrentStroke}"/><line x1="9" y1="10.5" x2="27" y2="10.5" stroke="${NORM.staffConcurrentStroke}" stroke-width="1.15" stroke-dasharray="3 2"/>`,
  },
  clusterCard: {
    label: "去向叠卡（点开）",
    svg: `<rect x="4" y="4" width="22" height="8" fill="${NORM.subBackFill}" stroke="${NORM.subStroke}" stroke-width="0.8"/><rect x="2" y="2" width="22" height="8" fill="${NORM.subFill}" stroke="${NORM.subStroke}" stroke-width="1"/>`,
  },
};

/**
 * 构建单行动态图例数组（供 SVG 页脚或帮助面板共用）。
 */
export function buildDynamicEncodingLegendItems(usedKeys = [], { mode = "duty" } = {}) {
  const seen = new Set();
  const items = [];
  for (const key of usedKeys) {
    if (seen.has(key) || !ENCODING_LEGEND_ITEMS[key]) continue;
    seen.add(key);
    items.push({ key, ...ENCODING_LEGEND_ITEMS[key] });
  }
  return {
    title: mode === "staff" ? "编制编码" : mode === "both" ? "职事＋编制编码" : "编码图例",
    items,
  };
}
