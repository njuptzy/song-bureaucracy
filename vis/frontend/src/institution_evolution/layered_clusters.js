/**
 * 多下级机构三层聚合与分层展开纯算法模块（layered_clusters.js）
 *
 * 严格遵循数据驱动原则，不含任何特定机构或特定年份硬编码：
 * - 第 1 层（宏观）：按外部归属去向序列（externalAffiliationSignature）聚类，单机构直接画单条带，
 *   >=2 机构聚合为堆叠卡片簇，各外部机构保持独立套框；超过 12 条去向轨时仅保留前 10 大实框，
 *   其余零星去向收入无虚构总框的「其他去向 ×N」尾簇。
 * - 第 2 层（原地展开）：点击 ×N 簇后原位一次展开该簇全部成员（零二次折叠），通过演变链邻接成组、
 *   短命非重叠水平打包、未定年独立虚线卡行及活跃期非线性时间拉伸保持可读性；超出视口自然纵向滚动。
 * - 第 3 层（单机构详图）：小规模机构（直属 <=5 且 <=720px，或 6-15 且去向轨 <=3 且 <=760px）直接进入，
 *   或从第 2 层经顶部面包屑钻取进入任意下级机构完整沿革详图。
 */

import { resolveLinkChangeType } from "./evolution_encoding.js";

const EPS = 1e-6;

export const LAYER_THRESHOLDS = Object.freeze({
  DIRECT_DETAIL_MAX: 5,
  ADAPTIVE_DIRECT_MAX: 15,
  ADAPTIVE_TRACK_MAX: 3,
  DETAIL_HEIGHT_MAX: 720,
  ADAPTIVE_HEIGHT_MAX: 760,
  MAX_EXTERNAL_SLEEVES: 12,
  TOP_EXTERNAL_SLEEVES: 10,
  MAX_PACKED_PER_ROW: 5,
  ACTIVE_WARP_SHARE: 0.77,
  ACTIVE_WARP_SPAN_RATIO: 0.85,
});

const STRUCTURAL_ROOT_TYPES = new Set(["rename", "reorganize", "abolish", "restore"]);
const COMPACT_TEXT_LIMIT = 14;

/**
 * 估算单行文本像素宽度（与 model.js 保持一致，避免 DOM 依赖）。
 * @param {string} text 文本
 * @param {number} size 字号
 * @returns {number} 像素宽
 */
export function estimateTextWidth(text, size) {
  let width = 0;
  for (const ch of String(text ?? "")) {
    width += /[\x00-\xff]/.test(ch) ? size * 0.55 : size;
  }
  return width;
}

/**
 * 判断机构是否无自身定年证据（纯显示占位）。
 * @param {object} org 机构对象
 * @returns {boolean} 是否未定年
 */
function isUndated(org) {
  if (!org) return true;
  if (org.undated === true) return true;
  if (!org.intervals?.length) return true;
  return org.intervals.every((span) => span.displayOnly);
}

/**
 * 从事件全文提炼适合写在根顶带内的简短分句，悬停与点击仍保留原文。
 * @param {string} rawText 事件描述
 * @param {string} fallback 缺省标题
 * @returns {string} 简短阶段文字
 */
function concisePhaseLabel(rawText, fallback) {
  const cleaned = String(rawText || "").trim();
  if (!cleaned) return fallback;
  const firstClause = cleaned.split(/[，；。]/).map((s) => s.trim()).filter(Boolean)[0] || cleaned;
  const chars = Array.from(firstClause);
  if (chars.length <= COMPACT_TEXT_LIMIT) return firstClause;
  return `${chars.slice(0, COMPACT_TEXT_LIMIT - 1).join("")}…`;
}

/**
 * 提取根机构自身的真实结构分期（改名、改置、罢废、复置），完全由数据库记录驱动。
 * 每个区段严格落在根机构的实际存续区间内，不凭空填补罢废空档。
 *
 * @param {object} model 沿革模型
 * @param {Array<object>} rootOrgs 根身份机构数组（含严格改名链）
 * @param {[number, number]} range `[start, end]` 显示范围
 * @returns {{ runs: Array<object>, segments: Array<object>, terminalExit: object|null }}
 */
export function extractRootGovernancePhases(model, rootOrgs, range) {
  const [r0, r1] = range;
  const list = (rootOrgs || []).filter(Boolean);
  const runs = [];
  for (const org of list) {
    for (const span of (org.intervals || []).filter((s) => !s.displayOnly && s.end > s.start + EPS)) {
      const a = Math.max(r0, span.start);
      const b = Math.min(r1, span.end);
      if (b <= a + EPS) continue;
      runs.push({ org, start: a, end: b, span });
    }
  }
  runs.sort((a, b) => a.start - b.start || a.end - b.end);
  // 合并同机构首尾紧接的存续段，保留不同机构名（改名）或罢后复置空档
  const mergedRuns = [];
  for (const run of runs) {
    const last = mergedRuns.at(-1);
    if (last && last.org.id === run.org.id && Math.abs(run.start - last.end) < 0.05) {
      last.end = Math.max(last.end, run.end);
      last.endSpan = run.span;
    } else {
      mergedRuns.push({
        org: run.org,
        start: run.start,
        end: run.end,
        startSpan: run.span,
        endSpan: run.span,
      });
    }
  }

  const renameEvidence = model?.meta?.scope?.rootIdentityEvidence || [];
  const renameAt = new Map();
  for (const edge of renameEvidence) {
    if (!Number.isFinite(edge.moment)) continue;
    renameAt.set(edge.moment.toFixed(4), edge);
  }

  const segments = [];
  for (let runIndex = 0; runIndex < mergedRuns.length; runIndex += 1) {
    const run = mergedRuns[runIndex];
    const prevRun = mergedRuns[runIndex - 1];
    const renamedFromPrev = Boolean(
      prevRun && prevRun.org.id !== run.org.id && Math.abs(run.start - prevRun.end) < 0.08,
    );
    const restoredAfterGap = Boolean(prevRun && run.start > prevRun.end + 0.08);
    // 收集落在本存续段内部的根机构自身改置/改名/复置事件作为阶段内切分点
    const internalChanges = (run.org.events || [])
      .filter((event) => STRUCTURAL_ROOT_TYPES.has(event.type)
        && Number.isFinite(event.moment)
        && event.moment > run.start + 0.08
        && event.moment < run.end - 0.08
        && event.type !== "abolish")
      .sort((a, b) => a.moment - b.moment || (a.id ?? 0) - (b.id ?? 0));

    // 去重相距极近（< 0.05 年）的同刻结构事件
    const deduped = [];
    for (const ev of internalChanges) {
      const last = deduped.at(-1);
      if (last && Math.abs(ev.moment - last.moment) < 0.05) {
        if (ev.type === "rename" && last.type !== "rename") deduped[deduped.length - 1] = ev;
        continue;
      }
      deduped.push(ev);
    }

    const startEvent = (run.org.events || []).find(
      (ev) => Number.isFinite(ev.moment) && Math.abs(ev.moment - run.start) < 0.08
        && STRUCTURAL_ROOT_TYPES.has(ev.type),
    );
    const openingKind = renamedFromPrev ? "rename"
      : restoredAfterGap ? "restore"
        : runIndex === 0 ? "start" : "reorganize";

    const cuts = [
      {
        moment: run.start,
        boundaryKind: openingKind,
        label: run.org.title,
        fullEvent: startEvent?.event || run.org.title,
        time: startEvent?.time || run.startSpan?.startLabel || `${Math.floor(run.start)}年`,
        timepointIds: startEvent?.id != null ? [startEvent.id] : [],
        relationIds: renameAt.has(run.start.toFixed(4)) ? [renameAt.get(run.start.toFixed(4)).relationId] : [],
      },
      ...deduped.map((ev) => ({
        moment: ev.moment,
        boundaryKind: ev.type === "rename" ? "rename" : "reorganize",
        label: concisePhaseLabel(ev.event, run.org.title),
        fullEvent: ev.event || run.org.title,
        time: ev.time || `${Math.floor(ev.moment)}年`,
        timepointIds: ev.id != null ? [ev.id] : [],
        relationIds: [],
      })),
    ];

    for (let i = 0; i < cuts.length; i += 1) {
      const cut = cuts[i];
      const nextMoment = i + 1 < cuts.length ? cuts[i + 1].moment : run.end;
      if (nextMoment <= cut.moment + EPS) continue;
      const isLastOfRun = i + 1 === cuts.length;
      const nextRun = mergedRuns[runIndex + 1];
      const renamedNext = Boolean(nextRun && nextRun.org.id !== run.org.id && Math.abs(nextRun.start - run.end) < 0.08);
      const endAbolished = isLastOfRun && !renamedNext && run.end < r1 - 0.15 && (
        run.endSpan?.exit?.kind === "撤"
        || run.endSpan?.exit?.kind === "终止"
        || (run.org.events || []).some((ev) => (ev.type === "abolish" || ev.effect === "deactivate")
          && Number.isFinite(ev.moment) && Math.abs(ev.moment - run.end) < 0.2)
      );
      const endEvent = isLastOfRun
        ? (run.org.events || []).find((ev) => Number.isFinite(ev.moment) && Math.abs(ev.moment - run.end) < 0.2
          && (ev.type === "abolish" || ev.effect === "deactivate" || ev.type === "duty_transfer"))
        : null;
      segments.push({
        orgId: run.org.id,
        orgTitle: run.org.title,
        from: cut.moment,
        to: nextMoment,
        boundaryKind: cut.boundaryKind,
        label: cut.label,
        fullEvent: cut.fullEvent,
        time: cut.time,
        timepointIds: cut.timepointIds,
        relationIds: cut.relationIds,
        endAbolished,
        endEvent: endEvent || null,
        endExit: isLastOfRun ? run.endSpan?.exit || null : null,
      });
    }
  }

  const lastSegment = segments.at(-1) || null;
  const terminalExit = lastSegment?.endExit?.to?.length
    ? {
        moment: lastSegment.to,
        orgId: lastSegment.orgId,
        kind: lastSegment.endExit.kind,
        to: lastSegment.endExit.to,
        event: lastSegment.endEvent,
      }
    : null;

  return { runs: mergedRuns, segments, terminalExit };
}

/**
 * 提取单个下级机构的外部上级归属轨迹（按时间先后排序，仅保留家族外真实上级机构）。
 * 优先使用构建产物中的 `externalAffiliations`；缺失时兼容回退至区段 `exit.to` 与外部 `parents`。
 *
 * @param {object} org 机构对象
 * @param {object} model 沿革模型
 * @param {Set<number>} familyIds 当前根机构及其全部后裔 ID 集合
 * @returns {Array<{ parentId: number, parentTitle: string, start: number|null, phase: string, time: string, relationIds: number[] }>}
 */
export function externalAffiliationTrailOf(org, model, familyIds) {
  const raw = Array.isArray(org?.externalAffiliations) ? org.externalAffiliations : null;
  if (raw && raw.length) {
    // 剔除同刻被更具体外部下级覆盖的粗粒度祖先（例如太府寺与尚书省户部并列于 1082 时保留太府寺）
    const specific = raw.filter((item) => item.supersededBy == null && !familyIds.has(item.parentId));
    const nonPre = specific.filter((item) => item.phase !== "pre_entry");
    const pool = nonPre.length ? nonPre : specific;
    const dated = pool.filter((item) => Number.isFinite(item.start));
    // 有明确年份外部去向时，不再混入无年份的零散外部条目（例如 1082 隶太府寺不混入无年太府寺第三案）
    const chosen = dated.length ? dated : pool;
    const seen = new Set();
    const result = [];
    for (const item of chosen.slice().sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity) || a.parentId - b.parentId)) {
      if (seen.has(item.parentId)) continue;
      seen.add(item.parentId);
      result.push({
        parentId: item.parentId,
        parentTitle: item.parentTitle || model?.orgById?.get(item.parentId)?.title || String(item.parentId),
        start: Number.isFinite(item.start) ? item.start : null,
        phase: item.phase || "post_exit",
        time: item.time || (Number.isFinite(item.start) ? `${Math.floor(item.start)}年` : "年月未定"),
        relationIds: Array.isArray(item.relationIds) ? item.relationIds : [],
      });
    }
    return result;
  }

  // 兼容旧数据与单测夹具：从 intervals 的外部 parents 和 exit.to 回退提取
  const byParent = new Map();
  for (const span of (org?.intervals || []).filter((s) => !s.displayOnly)) {
    for (const pid of span.parents || []) {
      if (familyIds.has(pid)) continue;
      if (!byParent.has(pid)) {
        const idx = (span.parents || []).indexOf(pid);
        const title = span.parentTitles?.[idx] || model?.orgById?.get(pid)?.title || String(pid);
        byParent.set(pid, {
          parentId: pid,
          parentTitle: title,
          start: span.start,
          phase: "concurrent",
          time: span.startLabel || `${Math.floor(span.start)}年`,
          relationIds: [],
        });
      }
    }
    if (span.exit?.kind === "移出" && Array.isArray(span.exit.to)) {
      for (const target of span.exit.to) {
        if (familyIds.has(target.id)) continue;
        if (!byParent.has(target.id)) {
          byParent.set(target.id, {
            parentId: target.id,
            parentTitle: target.title || model?.orgById?.get(target.id)?.title || String(target.id),
            start: span.end,
            phase: "post_exit",
            time: span.endLabel || `${Math.floor(span.end)}年`,
            relationIds: [],
          });
        }
      }
    }
  }
  return [...byParent.values()].sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity) || a.parentId - b.parentId);
}

/**
 * 依据严格外部归属轨迹生成稳定的分簇签名。
 * @param {object} org 机构对象
 * @param {object} model 沿革模型
 * @param {Set<number>} familyIds 家族全集 ID
 * @param {{ hasSubtree?: boolean, rootTitle?: string }} [options={}] 可选上下文
 * @returns {{ key: string, label: string, trail: Array<object>, isRootOnly: boolean, isSubtreeGroup: boolean }}
 */
export function externalAffiliationSignature(org, model, familyIds, { hasSubtree = false, rootTitle = "" } = {}) {
  const trail = externalAffiliationTrailOf(org, model, familyIds);
  if (!trail.length) {
    if (hasSubtree) {
      return {
        key: "root:subtrees",
        label: rootTitle ? `${rootTitle}下辖分支` : "下辖分支机构",
        trail: [],
        isRootOnly: true,
        isSubtreeGroup: true,
      };
    }
    return {
      key: "root:only",
      label: rootTitle ? `仅隶属${rootTitle}` : "仅隶属本机构",
      trail: [],
      isRootOnly: true,
      isSubtreeGroup: false,
    };
  }
  const key = `ext:${trail.map((step) => step.parentId).join(">")}`;
  // 同一时刻多个外部上级并列时用“、”连接，前后承接的多跳去向用“ → ”连接；
  // 全部属于转入前旧隶属（pre_entry）的轨迹标为“源自……”，与迁出后去向区分。
  const parts = [];
  for (let i = 0; i < trail.length; i += 1) {
    const step = trail[i];
    const prev = trail[i - 1];
    const sameMoment = prev != null && (
      (prev.start == null && step.start == null)
      || (Number.isFinite(prev.start) && Number.isFinite(step.start) && Math.abs(step.start - prev.start) < 0.05)
    );
    if (sameMoment && parts.length) parts[parts.length - 1] = `${parts[parts.length - 1]}、${step.parentTitle}`;
    else parts.push(step.parentTitle);
  }
  const allPreEntry = trail.every((step) => step.phase === "pre_entry");
  const label = allPreEntry
    ? `源自${parts.join(" → ")}`
    : parts.length === 1 && !parts[0].includes("、")
      ? `${parts[0]}系`
      : parts.join(" → ");
  return {
    key,
    label,
    trail,
    isRootOnly: false,
    isSubtreeGroup: false,
    isPreEntry: allPreEntry,
  };
}

/**
 * 判定入口默认展示层级：'detail'（直接第 3 层详图）或 'macro'（第 1 层宏观聚合）。
 *
 * 规则：
 * - 有纪年直属 <= 5 且预估完整高度 <= 720px -> 第 3 层详图
 * - 有纪年直属 6..15 且外部去向轨数 <= 3 且预估高度 <= 760px -> 第 3 层详图
 * - 其余（直属 >= 16 或预估高度 > 760px 或中等规模多去向）-> 第 1 层宏观
 *
 * @param {{ directCount?: number, datedDirectCount: number, trackCount: number, estimatedFullHeight: number }} metrics 规模指标
 * @returns {'detail'|'macro'} 默认层级
 */
export function decideInitialLayer({ datedDirectCount, trackCount, estimatedFullHeight }) {
  if (datedDirectCount <= LAYER_THRESHOLDS.DIRECT_DETAIL_MAX) {
    return estimatedFullHeight <= LAYER_THRESHOLDS.DETAIL_HEIGHT_MAX ? "detail" : "macro";
  }
  if (datedDirectCount <= LAYER_THRESHOLDS.ADAPTIVE_DIRECT_MAX
    && trackCount <= LAYER_THRESHOLDS.ADAPTIVE_TRACK_MAX
    && estimatedFullHeight <= LAYER_THRESHOLDS.ADAPTIVE_HEIGHT_MAX) {
    return "detail";
  }
  return "macro";
}

/**
 * 预估完整展开（第 3 层详图）的大致画布高度，用于自适应入口门槛判断。
 * @param {number} datedDirectCount 有纪年直属机构数
 * @param {number} linkCount 演变连接数
 * @param {number} undatedCount 未定年直属机构数
 * @returns {number} 估算像素高度
 */
export function estimateFullDetailHeight(datedDirectCount, linkCount = 0, undatedCount = 0) {
  const HEADER_AND_AXIS = 160;
  const ROW_STEP = 28;
  const LINK_EXTRA = Math.min(80, linkCount * 3);
  const UNDATED_EXTRA = undatedCount > 0 ? 34 : 0;
  return HEADER_AND_AXIS + datedDirectCount * ROW_STEP + LINK_EXTRA + UNDATED_EXTRA;
}

/**
 * 构建三层聚合模型：识别直属机构、按外部归属序列严格分簇、应用 >12 去向轨兜底、
 * 整理独立外部套框及每个成员的可钻取属性。
 *
 * @param {object} model 预处理后的沿革基础模型
 * @param {{ rootIds: Iterable<number>, parentOf: (org: object) => object|null, range: [number, number], rootTitle?: string }} options 配置项
 * @returns {object} 完整三层簇模型
 */
export function buildLayeredClusters(model, { rootIds, parentOf, range, rootTitle = "" }) {
  const rootIdSet = new Set([...rootIds].map(Number));
  const [r0, r1] = range;
  const allOrgs = (model?.orgs || []).filter((org) => org && org.displayOf == null);
  const familyIds = new Set(
    allOrgs
      .filter((org) => rootIdSet.has(org.id) || org.scopeRole === "root" || org.scopeRole === "descendant" || org.hierarchyDepth != null)
      .map((org) => org.id),
  );
  for (const id of rootIdSet) familyIds.add(id);

  // 统计每个非根家族成员的下属后裔数
  const directChildrenByParent = new Map();
  const nonRootOrgs = allOrgs.filter((org) => !rootIdSet.has(org.id));
  for (const org of nonRootOrgs) {
    const parent = parentOf?.(org);
    if (parent && !rootIdSet.has(parent.id)) {
      if (!directChildrenByParent.has(parent.id)) directChildrenByParent.set(parent.id, []);
      directChildrenByParent.get(parent.id).push(org);
    }
  }
  const descendantCountOf = (id, seen = new Set()) => {
    if (seen.has(id)) return 0;
    seen.add(id);
    const children = directChildrenByParent.get(id) || [];
    let total = children.length;
    for (const child of children) total += descendantCountOf(child.id, seen);
    return total;
  };

  // 直属机构：显示父级为根机构，或明确标记 hierarchyDepth === 1 的家族后裔（排除仅作关系上下文的 related 机构）
  const drawableDirect = [];
  const undatedDirect = [];
  for (const org of nonRootOrgs) {
    const parent = parentOf?.(org);
    const isDirectByParent = parent ? rootIdSet.has(parent.id) : false;
    const isDirectByDepth = org.scopeRole === "descendant" && org.hierarchyDepth === 1 && (!parent || rootIdSet.has(parent.id));
    if (!isDirectByParent && !isDirectByDepth) continue;
    if (!org.intervals?.length) continue; // 无有效截面（outside_range / no_visible_snapshot）不画空条
    if (isUndated(org)) undatedDirect.push(org);
    else drawableDirect.push(org);
  }

  // 统计每个直属机构的演变边数与编制数，决定「进入详图 ↗」标记权重
  const linkCountByOrg = new Map();
  for (const link of model?.links || []) {
    if (link.source === link.target) continue;
    linkCountByOrg.set(link.source, (linkCountByOrg.get(link.source) || 0) + 1);
    linkCountByOrg.set(link.target, (linkCountByOrg.get(link.target) || 0) + 1);
  }

  const memberMetaById = new Map();
  const resolvedRootTitle = rootTitle
    || allOrgs.find((org) => rootIdSet.has(org.id))?.title
    || "";

  // 提取根机构终结承接机构 ID（纯数据驱动，用于识别顶栏承接关联外流 Band 2，零机构硬编码）
  const terminalSuccessorIds = new Set();
  for (const org of allOrgs) {
    if (!rootIdSet.has(org.id)) continue;
    const realSpans = (org.intervals || []).filter((s) => !s.displayOnly);
    const lastSpan = realSpans.at(-1);
    for (const target of lastSpan?.exit?.to || []) {
      if (target?.id != null && !familyIds.has(target.id)) terminalSuccessorIds.add(target.id);
    }
  }

  // 把外部归属轨迹按时间戳切分为真实先后阶段（同刻并列外部上级归入同一阶段）
  const splitTrailStages = (trail) => {
    const stages = [];
    for (const step of trail || []) {
      const m = Number.isFinite(step.start) ? step.start : null;
      const last = stages.at(-1);
      const sameMoment = last != null && (
        (last.moment == null && m == null)
        || (Number.isFinite(last.moment) && Number.isFinite(m) && Math.abs(last.moment - m) < 0.05)
      );
      if (sameMoment) last.steps.push({ ...step, moment: m });
      else stages.push({ moment: m, steps: [{ ...step, moment: m }] });
    }
    return stages;
  };

  // 第一遍：收集全部直属机构的完整外部轨迹，统计各最终外部上级的全局权重
  const rawMembers = [];
  const globalFinalFreq = new Map();
  for (const org of drawableDirect) {
    const descendants = descendantCountOf(org.id);
    const links = linkCountByOrg.get(org.id) || 0;
    const staffCount = (model?.staffByOrg?.get(org.id) || []).length;
    const sig = externalAffiliationSignature(org, model, familyIds, {
      hasSubtree: descendants >= 3,
      rootTitle: resolvedRootTitle,
    });
    const realSpans = org.intervals.filter((span) => !span.displayOnly);
    const start = Math.max(r0, Math.min(...realSpans.map((span) => span.start)));
    const end = Math.min(r1, Math.max(...realSpans.map((span) => span.end)));
    const drillable = org.entityType !== "官职";
    const highlightDrill = drillable && (descendants > 0 || links >= 2);
    const stages = splitTrailStages(sig.trail);
    if (!sig.isRootOnly && !sig.isPreEntry && stages.length) {
      for (const step of stages.at(-1).steps) {
        globalFinalFreq.set(step.parentId, (globalFinalFreq.get(step.parentId) || 0) + 1);
      }
    }
    rawMembers.push({
      org,
      id: org.id,
      title: org.title,
      start,
      end,
      descendants,
      links,
      staffCount,
      drillable,
      highlightDrill,
      signature: sig,
      trail: sig.trail,
      stages,
    });
  }

  // 选择成员在最终阶段的主外部上级：共享度优先；同刻并列含顶栏承接机构与具体部门时优先归入具体部门外袖
  const pickPrimaryFinalStep = (stages) => {
    const lastStage = stages?.at(-1);
    if (!lastStage?.steps?.length) return null;
    return lastStage.steps.slice().sort((a, b) => {
      const fa = globalFinalFreq.get(a.parentId) || 0;
      const fb = globalFinalFreq.get(b.parentId) || 0;
      if (fb !== fa) return fb - fa;
      const aTerm = terminalSuccessorIds.has(a.parentId) ? 1 : 0;
      const bTerm = terminalSuccessorIds.has(b.parentId) ? 1 : 0;
      if (aTerm !== bTerm) return aTerm - bTerm;
      return a.parentId - b.parentId;
    })[0];
  };

  // 第二遍：第 1 层按「最终主要外部去向」凝练合簇（保留每个成员的完整 trail 供第 2 层原地展开）
  const groups = new Map();
  const resolveMacroClusterKey = (sig, stages) => {
    if (sig.isRootOnly) return { key: sig.key, label: sig.label, primaryFinal: null, isPreEntry: false };
    if (sig.isPreEntry) {
      const first = stages[0]?.steps?.[0];
      if (!first) return { key: sig.key, label: sig.label, primaryFinal: null, isPreEntry: true };
      return { key: `ext:pre:${first.parentId}`, label: `源自${first.parentTitle}`, primaryFinal: first, isPreEntry: true };
    }
    const primaryFinal = pickPrimaryFinalStep(stages);
    if (!primaryFinal) return { key: sig.key, label: sig.label, primaryFinal: null, isPreEntry: false };
    return {
      key: `ext:${primaryFinal.parentId}`,
      label: `${primaryFinal.parentTitle}系`,
      primaryFinal,
      isPreEntry: false,
    };
  };

  for (const meta of rawMembers) {
    memberMetaById.set(meta.id, meta);
    const { key, label, primaryFinal, isPreEntry } = resolveMacroClusterKey(meta.signature, meta.stages);
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        label,
        trail: primaryFinal ? [primaryFinal] : [],
        primaryFinalId: primaryFinal?.parentId ?? null,
        primaryFinalTitle: primaryFinal?.parentTitle ?? null,
        isRootOnly: meta.signature.isRootOnly,
        isSubtreeGroup: meta.signature.isSubtreeGroup,
        isPreEntry,
        isTailOverflow: false,
        members: [],
        undatedMembers: [],
      });
    }
    groups.get(key).members.push(meta);
  }

  // 把带明确外部归属的未定年直属机构挂到对应簇，其余归入根内未定年池
  const rootUndated = [];
  for (const org of undatedDirect) {
    const sig = externalAffiliationSignature(org, model, familyIds, {
      hasSubtree: descendantCountOf(org.id) > 0,
      rootTitle: resolvedRootTitle,
    });
    const stages = splitTrailStages(sig.trail);
    const { key } = resolveMacroClusterKey(sig, stages);
    if (groups.has(key)) {
      groups.get(key).undatedMembers.push(org);
    } else {
      rootUndated.push(org);
    }
  }

  // 区分外部去向轨与根内轨
  const rawExternal = [];
  let subtreeGroup = null;
  let rootOnlyGroup = null;
  for (const group of groups.values()) {
    group.members.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start) || a.id - b.id);
    if (group.isSubtreeGroup) subtreeGroup = group;
    else if (group.isRootOnly) rootOnlyGroup = group;
    else rawExternal.push(group);
  }

  const finalizeGroup = (group) => {
    const starts = group.members.map((m) => m.start);
    const ends = group.members.map((m) => m.end);
    // 统计簇内成员共享的中段转隶上级与最终阶段并列上级（纯数据推导）
    let finalStageMoment = null;
    let maxFinalStageMoment = null;
    const finalStageMap = new Map();
    const midHopCounts = new Map();
    let coLinksTerminalSuccessor = false;
    for (const m of group.members) {
      const stages = m.stages || [];
      const lastStage = stages.at(-1);
      if (lastStage) {
        if (Number.isFinite(lastStage.moment)) {
          if (finalStageMoment == null || lastStage.moment < finalStageMoment) finalStageMoment = lastStage.moment;
          if (maxFinalStageMoment == null || lastStage.moment > maxFinalStageMoment) maxFinalStageMoment = lastStage.moment;
        }
        for (const step of lastStage.steps) {
          if (!finalStageMap.has(step.parentId)) finalStageMap.set(step.parentId, { id: step.parentId, title: step.parentTitle, count: 0 });
          finalStageMap.get(step.parentId).count += 1;
          if (terminalSuccessorIds.has(step.parentId)) coLinksTerminalSuccessor = true;
        }
      }
      if (!group.isPreEntry && stages.length >= 2) {
        const hop0 = stages[0].steps[0];
        if (hop0 && hop0.parentId !== group.primaryFinalId) {
          const prev = midHopCounts.get(hop0.parentId) || { id: hop0.parentId, title: hop0.parentTitle, count: 0, earliest: Infinity };
          prev.count += 1;
          const hm = stages[0].moment ?? hop0.start;
          if (Number.isFinite(hm) && hm < prev.earliest) prev.earliest = hm;
          midHopCounts.set(hop0.parentId, prev);
        }
      }
    }

    // 若簇内严格过半数成员（2 机构时须全部共享，>=3 机构时须过半）共享同一中段转隶上级，保留清晰多跳轨迹与标题
    const sharedMid = [...midHopCounts.values()]
      .filter((entry) => (group.members.length === 1 ? entry.count === 1 : entry.count > group.members.length / 2))
      .sort((a, b) => b.count - a.count || a.earliest - b.earliest)[0] || null;
    const trail = [];
    if (sharedMid && group.primaryFinalId != null) {
      trail.push({
        parentId: sharedMid.id,
        parentTitle: sharedMid.title,
        start: Number.isFinite(sharedMid.earliest) ? sharedMid.earliest : null,
        phase: "post_exit",
      });
    }
    if (group.primaryFinalId != null) {
      trail.push({
        parentId: group.primaryFinalId,
        parentTitle: group.primaryFinalTitle,
        start: finalStageMoment,
        phase: group.isPreEntry ? "pre_entry" : "post_exit",
      });
    }

    // 若簇内全部成员在最终阶段共同隶属同一组并列上级（如单机构左藏库或全体四园苑），完整保留并列标题
    const unanimousFinal = [...finalStageMap.values()]
      .filter((entry) => entry.count === group.members.length)
      .sort((a, b) => (a.id === group.primaryFinalId ? -1 : b.id === group.primaryFinalId ? 1 : a.id - b.id));
    const finalStageTitles = unanimousFinal.length
      ? unanimousFinal.map((e) => e.title)
      : (group.primaryFinalTitle ? [group.primaryFinalTitle] : []);
    const finalStageIds = unanimousFinal.length
      ? unanimousFinal.map((e) => e.id)
      : (group.primaryFinalId != null ? [group.primaryFinalId] : []);

    let label = group.label;
    if (!group.isRootOnly && !group.isPreEntry && !group.isTailOverflow && group.primaryFinalTitle) {
      if (sharedMid) {
        label = `${sharedMid.title} → ${finalStageTitles.join("、")}`;
      } else if (finalStageTitles.length >= 2) {
        label = finalStageTitles.join("、");
      } else {
        label = `${group.primaryFinalTitle}系`;
      }
    }

    const transitionMoments = trail.map((step) => step.start);
    const firstTransition = transitionMoments.find((v) => Number.isFinite(v)) ?? Math.max(...ends);
    return {
      ...group,
      label,
      trail,
      sharedMidHop: sharedMid,
      coLinksTerminalSuccessor,
      primaryExternalId: group.primaryFinalId ?? null,
      finalStageTitles,
      finalStageIds,
      finalStageMoment,
      maxFinalStageMoment,
      count: group.members.length,
      kind: group.members.length === 1 ? "single_ribbon" : "stacked_cluster",
      minStart: starts.length ? Math.min(...starts) : r0,
      maxEnd: ends.length ? Math.max(...ends) : r1,
      transitionMoments,
      firstTransition,
      previewNames: group.members.slice(0, 3).map((m) => m.title),
    };
  };

  const externalTracksSorted = rawExternal
    .map(finalizeGroup)
    .sort((a, b) => b.count - a.count || a.firstTransition - b.firstTransition || a.key.localeCompare(b.key));

  // >12 去向轨兜底：仅保留前 10 大真实外部套框，其余零星去向合并为无虚构父框的「其他去向 ×N」
  let keptExternal = externalTracksSorted;
  let tailOverflowCluster = null;
  if (externalTracksSorted.length > LAYER_THRESHOLDS.MAX_EXTERNAL_SLEEVES) {
    keptExternal = externalTracksSorted.slice(0, LAYER_THRESHOLDS.TOP_EXTERNAL_SLEEVES);
    const overflowTracks = externalTracksSorted.slice(LAYER_THRESHOLDS.TOP_EXTERNAL_SLEEVES);
    const overflowMembers = overflowTracks.flatMap((t) => t.members)
      .sort((a, b) => a.start - b.start || a.id - b.id);
    const overflowUndated = overflowTracks.flatMap((t) => t.undatedMembers);
    tailOverflowCluster = finalizeGroup({
      key: "ext:other",
      label: "其他去向",
      trail: [],
      primaryFinalId: null,
      primaryFinalTitle: null,
      isRootOnly: false,
      isSubtreeGroup: false,
      isPreEntry: false,
      isTailOverflow: true,
      members: overflowMembers,
      undatedMembers: overflowUndated,
      sourceTrackCount: overflowTracks.length,
    });
    if (tailOverflowCluster.count >= 2) tailOverflowCluster.kind = "stacked_cluster";
  }

  // 构建外部上级真实父子嵌套索引：同时读取后端 externalParents.parentId 与 externalAffiliations.supersededBy
  const externalParentLookup = new Map((model?.externalParents || []).map((ep) => [ep.id, ep]));
  const externalAncestorMap = new Map();
  for (const ep of model?.externalParents || []) {
    if (ep?.parentId != null && ep.parentId !== ep.id && !familyIds.has(ep.parentId)) {
      externalAncestorMap.set(ep.id, {
        id: ep.parentId,
        title: ep.parentTitle || externalParentLookup.get(ep.parentId)?.title || String(ep.parentId),
      });
    }
  }
  for (const org of allOrgs) {
    for (const item of org?.externalAffiliations || []) {
      if (item?.supersededBy != null && item.parentId != null && !familyIds.has(item.parentId)) {
        if (!externalAncestorMap.has(item.supersededBy)) {
          externalAncestorMap.set(item.supersededBy, {
            id: item.parentId,
            title: item.parentTitle || externalParentLookup.get(item.parentId)?.title || String(item.parentId),
          });
        }
      }
    }
  }

  // 构建独立外部套框元信息并识别根期内早退中段外袖（role = "mid_era"）与底部早退承接外袖（role = "bottom_destination"）
  const externalSleeveMap = new Map();
  for (const track of keptExternal) {
    const pid = track.primaryExternalId;
    if (pid == null) continue;
    if (!externalSleeveMap.has(pid)) {
      const meta = externalParentLookup.get(pid);
      const ancestor = externalAncestorMap.get(pid) || null;
      externalSleeveMap.set(pid, {
        id: pid,
        title: track.primaryFinalTitle || meta?.title || String(pid),
        parentSleeveId: ancestor?.id ?? null,
        parentSleeveTitle: ancestor?.title ?? null,
        spans: meta?.spans?.length ? meta.spans : [],
        trackKeys: [],
        firstMoment: Infinity,
        maxFinalMoment: -Infinity,
        maxTrackEnd: -Infinity,
        role: track.isPreEntry ? "pre_entry" : "destination",
        viaMidSleeveId: null,
        viaMidStartMoment: null,
      });
    }
    const sleeve = externalSleeveMap.get(pid);
    if (!sleeve.trackKeys.includes(track.key)) sleeve.trackKeys.push(track.key);
    const fm = track.finalStageMoment;
    const fmMax = track.maxFinalStageMoment ?? fm;
    if (Number.isFinite(fm) && fm < sleeve.firstMoment) sleeve.firstMoment = fm;
    if (Number.isFinite(fmMax) && fmMax > sleeve.maxFinalMoment) sleeve.maxFinalMoment = fmMax;
    if (Number.isFinite(track.maxEnd) && track.maxEnd > sleeve.maxTrackEnd) sleeve.maxTrackEnd = track.maxEnd;
  }

  // 判定纯根期内早退中段外袖（如 1005 迁出至提举库务司，远早于根终结）
  const midEraSleeveIds = new Set();
  for (const sleeve of externalSleeveMap.values()) {
    if (sleeve.role === "destination"
      && Number.isFinite(sleeve.maxFinalMoment) && sleeve.maxFinalMoment < r1 - 15
      && Number.isFinite(sleeve.maxTrackEnd) && sleeve.maxTrackEnd < r1 - 15) {
      sleeve.role = "mid_era";
      midEraSleeveIds.add(sleeve.id);
    }
  }

  // 识别与早退中段外袖共享同一早退起点（如均于 1005 转入提举库务司，后于 1071/1082 转隶将作监）的下游外袖，
  // 将两者归入底部早退收口区（Band 5），由根外框底缘顺势收口后向下弯出进入独立中段外框与底部承接外框
  const earlyExitBundles = [];
  const earlyExitTrackMap = new Map();
  for (const midId of midEraSleeveIds) {
    const midSleeve = externalSleeveMap.get(midId);
    const midTracks = keptExternal.filter((t) => t.primaryExternalId === midId);
    const downstreamTracks = keptExternal.filter((t) => t.primaryExternalId !== midId
      && t.sharedMidHop?.id === midId
      && Number.isFinite(t.sharedMidHop.earliest)
      && t.sharedMidHop.earliest < r1 - 15);
    const bundleTracks = [...midTracks, ...downstreamTracks];
    if (!bundleTracks.length) continue;
    const midMeta = externalParentLookup.get(midId);
    const exitMoment = Math.min(
      ...midTracks.map((t) => (Number.isFinite(t.finalStageMoment) ? t.finalStageMoment : t.maxEnd)),
      ...downstreamTracks.map((t) => t.sharedMidHop.earliest),
    );
    const downstreamSleeves = [];
    for (const dt of downstreamTracks) {
      const ds = externalSleeveMap.get(dt.primaryExternalId);
      if (ds && ds.role === "destination") {
        ds.role = "bottom_destination";
        ds.viaMidSleeveId = midId;
        ds.viaMidStartMoment = exitMoment;
        downstreamSleeves.push(ds);
      }
      dt.earlyExitGroupId = midId;
      dt.earlyExitMoment = dt.sharedMidHop.earliest;
      earlyExitTrackMap.set(dt.key, midId);
    }
    for (const mt of midTracks) {
      mt.earlyExitGroupId = midId;
      mt.earlyExitMoment = Number.isFinite(mt.finalStageMoment) ? mt.finalStageMoment : mt.maxEnd;
      earlyExitTrackMap.set(mt.key, midId);
    }
    earlyExitBundles.push({
      midSleeveId: midId,
      midTitle: midSleeve?.title || midMeta?.title || String(midId),
      midSpans: midSleeve?.spans || midMeta?.spans || [],
      exitMoment,
      midTrackKeys: midTracks.map((t) => t.key),
      downstreamTrackKeys: downstreamTracks.map((t) => t.key),
      downstreamSleeveIds: downstreamSleeves.map((s) => s.id),
    });
  }

  // 通用四段式轨道排序（完全数据驱动，零机构硬编码）：
  // 1) Band 1：根机构核心下辖分支（root:subtrees，置顶紧贴多阶段顶带并导出核心花青职事脉线）；
  // 2) Band 2：与顶栏承接机构嵌套或共隶的外部去向（向上轻折入顶栏下首位外框）；
  // 3) Band 3：仅隶属根机构专署（root:only，自然隔开上折带与下折带）；
  // 4) Band 4：常规期末外流（按规模降序，同角向下平行折出）；
  // 5) Band 5：根期内早退底缘收口区（早退中段外框 + 其下游承接外框，位于根框最底端供外框底缘顺势向上收口）。
  const isSuccessorLinkedTrack = (track) => {
    if (track.isPreEntry || earlyExitTrackMap.has(track.key)) return false;
    const sl = externalSleeveMap.get(track.primaryExternalId);
    if (sl?.parentSleeveId != null && terminalSuccessorIds.has(sl.parentSleeveId)) return true;
    if (track.coLinksTerminalSuccessor) return true;
    return false;
  };
  const preEntryTracks = keptExternal.filter((t) => t.isPreEntry)
    .sort((a, b) => b.count - a.count || a.firstTransition - b.firstTransition);
  const topLinkedTracks = keptExternal.filter(isSuccessorLinkedTrack)
    .sort((a, b) => b.count - a.count || a.firstTransition - b.firstTransition);
  const regularDestTracks = keptExternal.filter((t) => !t.isPreEntry && !earlyExitTrackMap.has(t.key) && !isSuccessorLinkedTrack(t))
    .sort((a, b) => b.count - a.count || a.firstTransition - b.firstTransition || a.key.localeCompare(b.key));
  const earlyExitTracks = earlyExitBundles.flatMap((bundle) => [
    ...bundle.midTrackKeys.map((k) => keptExternal.find((t) => t.key === k)).filter(Boolean),
    ...bundle.downstreamTrackKeys.map((k) => keptExternal.find((t) => t.key === k)).filter(Boolean),
  ]);

  const tracks = [];
  if (subtreeGroup) tracks.push(finalizeGroup(subtreeGroup));
  tracks.push(...preEntryTracks);
  tracks.push(...topLinkedTracks);
  if (rootOnlyGroup) tracks.push(finalizeGroup(rootOnlyGroup));
  tracks.push(...regularDestTracks);
  tracks.push(...earlyExitTracks);
  if (tailOverflowCluster) tracks.push(tailOverflowCluster);

  const externalSleeves = [...externalSleeveMap.values()];

  // 统计未进入早退底缘收口区的其余中段转隶上级（兼容无独立 mid_era 轨的单条多跳情况）
  const midSleeveMap = new Map();
  for (const track of regularDestTracks) {
    if (!track.sharedMidHop) continue;
    if (track.maxEnd >= r1 - 5) continue;
    const hop0 = track.sharedMidHop;
    if (!midSleeveMap.has(hop0.id)) {
      midSleeveMap.set(hop0.id, {
        id: hop0.id,
        title: hop0.title,
        trackKeys: [],
        startMoment: Infinity,
      });
    }
    const ms = midSleeveMap.get(hop0.id);
    if (!ms.trackKeys.includes(track.key)) ms.trackKeys.push(track.key);
    if (Number.isFinite(hop0.earliest) && hop0.earliest < ms.startMoment) ms.startMoment = hop0.earliest;
  }
  const midSleeves = [...midSleeveMap.values()];

  const estimatedFullHeight = estimateFullDetailHeight(
    drawableDirect.length,
    (model?.links || []).length,
    undatedDirect.length,
  );
  const defaultLayer = decideInitialLayer({
    directCount: drawableDirect.length + undatedDirect.length,
    datedDirectCount: drawableDirect.length,
    trackCount: externalTracksSorted.length,
    estimatedFullHeight,
  });

  const trackByKey = new Map(tracks.map((track) => [track.key, track]));
  const clusterKeyOfOrg = new Map();
  for (const track of tracks) {
    for (const m of track.members) clusterKeyOfOrg.set(m.id, track.key);
    for (const u of track.undatedMembers) clusterKeyOfOrg.set(u.id, track.key);
  }

  return {
    rootTitle: resolvedRootTitle,
    rootIds: [...rootIdSet],
    directCount: drawableDirect.length + undatedDirect.length,
    datedDirectCount: drawableDirect.length,
    undatedDirect,
    rootUndated,
    externalTrackCount: externalTracksSorted.length,
    estimatedFullHeight,
    defaultLayer,
    tracks,
    trackByKey,
    externalSleeves,
    midSleeves,
    earlyExitBundles,
    memberMetaById,
    clusterKeyOfOrg,
  };
}

/**
 * 为第 1 层宏观图与第 2 层簇展开图计算统一时间跨度与非线性时间拉伸：
 * - 若根机构在宋末前终结（如 1082）且存在迁出外部套框，将视觉终点延展至宋末（1280），
 *   把根机构活跃期映射至左约 64% 宽度、迁出外部去向区映射至右约 36% 宽度；
 * - 为根机构短暂改置/改名阶段（如 1 年期阶段）保留最小可读像素宽度，避免顶部年份与阶段名挤压重叠。
 *
 * @param {{ clusterModel: object, rootPhases: object, expandedCluster?: object|null, baseRange: [number, number], available: number, distributeFn: Function }} options
 * @returns {{ displayRange: [number, number], rootEnd: number, hasRightDestZone: boolean, warp: { years: number[], fr: number[], activeSpan?: [number, number] }|null }}
 */
export function buildLayeredTimeMapping({
  clusterModel,
  rootPhases,
  expandedCluster = null,
  baseRange,
  available,
  distributeFn,
}) {
  const [r0, r1] = baseRange;
  const rootEnd = rootPhases?.runs?.length
    ? Math.max(...rootPhases.runs.map((run) => run.end))
    : r1;
  const hasPostExitSleeves = (clusterModel?.externalSleeves || []).some((s) => s.role === "destination");
  const rootEndsNearRightEdge = rootEnd >= r1 - 4 && r1 < 1265;
  const hasRightDestZone = hasPostExitSleeves && rootEndsNearRightEdge;
  const displayEnd = hasRightDestZone ? 1280 : r1;
  const displayRange = [r0, displayEnd];

  if (!(available > 120) || typeof distributeFn !== "function") {
    return { displayRange, rootEnd, hasRightDestZone, transitionEnd: null, earlyTransitionWindows: [], warp: null };
  }

  const totalSpan = displayEnd - r0;
  const d0 = available / Math.max(1, totalSpan);
  const needs = [];
  let transitionEnd = null;
  const earlyTransitionWindows = [];

  // 1 & 2. 存在右侧外部去向区时：
  // - 将根活跃期 [r0, rootEnd] 严控在约 61%（本根簇展开时约 67%）；
  // - 在 rootEnd 紧后辟出极短改制转折窗 [rootEnd, rootEnd + 0.65]（约 7%，供 48° S 弯走廊使用），
  //   使右侧外袖左缘精准落回真实转隶年（如 1082–1083 神宗元丰），不再向右漂移三四十年到徽宗朝；
  // - 对根内早退收口点（如 1005 提举库务司、1071 将作监）同样从根预算内辟出 0.55 年微转折窗，
  //   保证早退与底部承接外框严格对齐真实年份（1005–1006 / 1071–1072），底部承接点清晰落在 1082 左侧。
  const PHASE_MIN_PX = 50;
  if (hasRightDestZone && rootEnd > r0 + 1) {
    const targetRootShare = expandedCluster?.isRootOnly ? 0.67 : 0.61;
    const targetCorridorShare = expandedCluster?.isRootOnly ? 0.062 : 0.072;
    const targetRightShare = Math.max(0.24, 1 - targetRootShare - targetCorridorShare);
    const targetRootPx = available * targetRootShare;
    const corridorPx = Math.max(72, Math.min(108, available * targetCorridorShare));
    transitionEnd = Math.min(displayEnd - 1, rootEnd + 0.65);

    const baseRootDensity = targetRootPx / (rootEnd - r0);
    const fixedRootWindows = [];
    let fixedPxSum = 0;
    let fixedSpanSum = 0;

    const pushRootWindow = (a, b, px) => {
      const ca = Math.max(r0, a);
      const cb = Math.min(rootEnd, b);
      if (cb - ca <= 0.05) return;
      if (fixedRootWindows.some((w) => ca < w.b + 0.05 && cb > w.a - 0.05)) return;
      fixedRootWindows.push({ a: ca, b: cb, px });
      fixedPxSum += px;
      fixedSpanSum += (cb - ca);
    };

    for (const seg of rootPhases?.segments || []) {
      const a = Math.max(r0, seg.from);
      const b = Math.min(rootEnd, seg.to);
      if (b - a > 0.05 && (b - a) * baseRootDensity < PHASE_MIN_PX) {
        pushRootWindow(a, b, PHASE_MIN_PX);
      }
    }

    // 为第 1 层早退收口与底部承接交接年分配紧凑真实微转折窗（0.55 年），杜绝外框右移错年
    if (!expandedCluster && Array.isArray(clusterModel?.earlyExitBundles)) {
      const sleeveMap = new Map((clusterModel.externalSleeves || []).map((s) => [s.id, s]));
      for (const bundle of clusterModel.earlyExitBundles) {
        if (Number.isFinite(bundle.exitMoment) && bundle.exitMoment > r0 + 2 && bundle.exitMoment < rootEnd - 4) {
          const endM = Math.min(rootEnd - 0.5, bundle.exitMoment + 0.55);
          pushRootWindow(bundle.exitMoment, endM, 62);
          earlyTransitionWindows.push({ kind: "exit", midSleeveId: bundle.midSleeveId, start: bundle.exitMoment, end: endM });
        }
        for (const dsId of bundle.downstreamSleeveIds || []) {
          const ds = sleeveMap.get(dsId);
          const hm = ds?.firstMoment;
          if (Number.isFinite(hm) && hm > (bundle.exitMoment ?? r0) + 2 && hm < rootEnd - 2) {
            const endM = Math.min(rootEnd - 0.5, hm + 0.55);
            pushRootWindow(hm, endM, 68);
            earlyTransitionWindows.push({ kind: "handoff", sleeveId: dsId, start: hm, end: endM });
          }
        }
      }
    }

    const maxFixedBudget = targetRootPx * 0.56;
    const fixedScale = fixedPxSum > maxFixedBudget && fixedPxSum > 0 ? (maxFixedBudget / fixedPxSum) : 1;
    const remSpan = Math.max(1, (rootEnd - r0) - fixedSpanSum);
    const remPx = Math.max(available * 0.22, targetRootPx - fixedPxSum * fixedScale);
    needs.push({ a: r0, b: rootEnd, density: remPx / remSpan });
    for (const fw of fixedRootWindows) {
      needs.push({ a: fw.a, b: fw.b, density: Math.min(d0 * 60, (fw.px * fixedScale) / (fw.b - fw.a)) });
    }
    if (transitionEnd > rootEnd + 0.05) {
      needs.push({ a: rootEnd, b: transitionEnd, density: Math.min(d0 * 60, corridorPx / (transitionEnd - rootEnd)) });
    }
    if (displayEnd > transitionEnd + 1) {
      needs.push({ a: transitionEnd, b: displayEnd, density: (available * targetRightShare) / (displayEnd - transitionEnd) });
    }
  } else {
    for (const seg of rootPhases?.segments || []) {
      const a = Math.max(r0, seg.from);
      const b = Math.min(displayEnd, seg.to);
      if (b - a > 0.05 && (b - a) * d0 < PHASE_MIN_PX) {
        needs.push({ a, b, density: Math.min(d0 * 48, PHASE_MIN_PX / (b - a)) });
      }
    }
  }

  // 3. 第 2 层展开簇：若活跃窗明显短于展示跨度，拉宽活跃窗，并为簇内短存续期演变链成员保留可读字宽
  let activeSpan = null;
  if (expandedCluster?.members?.length) {
    const actA = Math.max(r0, expandedCluster.minStart);
    const actB = Math.min(displayEnd, expandedCluster.maxEnd);
    activeSpan = [actA, actB];
    if (actB - actA > 1 && (actB - actA) < totalSpan * LAYER_THRESHOLDS.ACTIVE_WARP_SPAN_RATIO) {
      const targetShare = hasRightDestZone ? (expandedCluster.isRootOnly ? 0.67 : 0.61) : LAYER_THRESHOLDS.ACTIVE_WARP_SHARE;
      const density = (available * targetShare) / (actB - actA);
      if (density > d0 * 1.05) needs.push({ a: actA, b: actB, density });
    }
    for (const member of expandedCluster.members) {
      const spanLen = member.end - member.start;
      if (spanLen <= 0.05 || spanLen > 12 || member.links <= 0) continue;
      const a = Math.max(r0, member.start);
      const b = Math.min(displayEnd, member.end);
      if (b - a <= 0.05) continue;
      const minPx = Math.min(86, estimateTextWidth(member.title, 11) + 18);
      if ((b - a) * d0 < minPx) {
        needs.push({ a, b, density: Math.min(d0 * 24, minPx / (b - a)) });
      }
    }
  }

  if (!needs.length) return { displayRange, rootEnd, hasRightDestZone, transitionEnd, earlyTransitionWindows, warp: null };
  const result = distributeFn(needs, displayRange, available, d0);
  if (!result?.warp) return { displayRange, rootEnd, hasRightDestZone, transitionEnd, earlyTransitionWindows, warp: null };
  return {
    displayRange,
    rootEnd,
    hasRightDestZone,
    transitionEnd,
    earlyTransitionWindows,
    warp: activeSpan ? { ...result.warp, activeSpan } : result.warp,
  };
}

/**
 * 原地一次展开单个簇（第 2 层）的纯几何排布算法：零二次折叠。
 * 1. 先按簇内演变连线（合/分/改名/改置）聚成连通演变链，逐链占邻接行；
 *    链内一对一首尾相接（如改名延续）共用同行，分合支路占紧邻行。
 * 2. 其余独立机构按时间贪心打包到互不重叠的水平行（每行至多 MAX_PACKED_PER_ROW 条，
 *    留足清晰间距与文字显示空间）。
 * 3. 簇内未定年机构单独列在底部虚线卡区，不虚构年代。
 *
 * @param {object} cluster 要展开的簇对象
 * @param {object} model 沿革模型
 * @param {(moment: number) => number} x 时间比例尺
 * @param {{ rowH?: number, rowGap?: number, chainGap?: number, headerH?: number, padY?: number, fontSize?: number }} [options={}]
 * @returns {{ rows: Array<object>, chainGroups: Array<object>, internalLinks: Array<object>, itemPosById: Map<number, object>, undatedMembers: Array<object>, totalHeight: number }}
 */
export function layoutExpandedCluster(cluster, model, x, options = {}) {
  const rowH = options.rowH ?? 24;
  const rowGap = options.rowGap ?? 6;
  const chainGap = options.chainGap ?? 10;
  const headerH = options.headerH ?? 30;
  const padY = options.padY ?? 10;
  const fontSize = options.fontSize ?? 12;
  const maxPerRow = options.maxPerRow ?? LAYER_THRESHOLDS.MAX_PACKED_PER_ROW;
  const members = cluster?.members || [];
  const memberById = new Map(members.map((m) => [m.id, m]));
  const memberIdSet = new Set(memberById.keys());

  // 收集簇内演变边
  const internalLinks = [];
  const linkSeen = new Set();
  const adj = new Map();
  for (const id of memberIdSet) adj.set(id, new Set());
  for (const link of model?.links || []) {
    if (!memberIdSet.has(link.source) || !memberIdSet.has(link.target) || link.source === link.target) continue;
    // 同一对机构可在同日交接多项职事，也可同时改隶。仅折叠同一证据边。
    const key = link.id ?? link.evidenceKey;
    if (key != null && linkSeen.has(key)) continue;
    if (key != null) linkSeen.add(key);
    const evidence = model?.relationEvidence?.[link.evidenceKey] || null;
    const visualKind = resolveLinkChangeType(link, evidence);
    internalLinks.push({ ...link, visualKind });
    adj.get(link.source).add(link.target);
    adj.get(link.target).add(link.source);
  }

  // 找出连通分量：大小 >=2 为演变链组，大小 ===1 为独立机构
  const visited = new Set();
  const chainComponents = [];
  const standalone = [];
  for (const m of members) {
    if (visited.has(m.id)) continue;
    const comp = [];
    const queue = [m.id];
    visited.add(m.id);
    for (let i = 0; i < queue.length; i += 1) {
      const cur = queue[i];
      comp.push(memberById.get(cur));
      for (const next of adj.get(cur) || []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    comp.sort((a, b) => a.start - b.start || a.end - b.end || a.id - b.id);
    if (comp.length >= 2) chainComponents.push(comp);
    else standalone.push(comp[0]);
  }
  chainComponents.sort((a, b) => b.length - a.length || a[0].start - b[0].start || a[0].id - b[0].id);

  // 为每条成员计算视觉占用范围（仅对常驻徽标成员预留按钮宽度，避免把短条无故拆散到过多行）
  const visualBounds = (member) => {
    const x0 = x(member.start);
    const x1 = Math.max(x0 + 10, x(member.end));
    const labelNeed = estimateTextWidth(member.title, fontSize) + 12;
    const drillNeed = member.highlightDrill ? 58 : 0;
    return { x0, x1, visualEnd: Math.max(x1, x0 + labelNeed) + drillNeed };
  };

  const rows = [];
  const chainGroups = [];
  const itemPosById = new Map();
  let yCursor = headerH + padY;

  // 1. 排布演变链组（邻接行；同源改名链强制共轨首尾衔接，其余 1 对 1 首尾紧接成员共用同行）
  for (let cIndex = 0; cIndex < chainComponents.length; cIndex += 1) {
    const comp = chainComponents[cIndex];
    const startRowIndex = rows.length;
    const compRows = [];
    for (const member of comp) {
      const bounds = visualBounds(member);
      let chosenRow = null;
      // 优先检查是否存在同源改名直连（强制保证改名链落在同一连续水平轨）
      for (const row of compRows) {
        const last = row.items.at(-1);
        const renameLink = internalLinks.find(
          (l) => (l.source === last.id && l.target === member.id)
            && (l.visualKind === "rename" || l.kind === "rename"),
        );
        if (renameLink && last.end <= member.start + 1.0 && bounds.x0 >= last.x1 - 4) {
          chosenRow = row;
          break;
        }
      }
      if (!chosenRow) {
        for (const row of compRows) {
          const last = row.items.at(-1);
          const directlyLinked = internalLinks.some(
            (l) => (l.source === last.id && l.target === member.id) || (l.source === member.id && l.target === last.id),
          );
          // 首尾相接（如改名/合署同年无缝交接）时 bounds.x0 === last.x1，允许紧贴同行排列
          const clear = last.end <= member.start + 0.15 && bounds.x0 >= last.x1 - 2;
          if (directlyLinked && clear) {
            chosenRow = row;
            break;
          }
        }
      }
      if (!chosenRow) {
        chosenRow = { kind: "chain", chainIndex: cIndex, items: [], y: 0, h: rowH };
        compRows.push(chosenRow);
      }
      chosenRow.items.push({ ...member, ...bounds });
    }
    const groupTop = yCursor;
    for (const row of compRows) {
      row.y = yCursor;
      rows.push(row);
      for (const item of row.items) {
        itemPosById.set(item.id, { ...item, y: row.y, h: row.h, cy: row.y + row.h / 2 });
      }
      yCursor += row.h + rowGap;
    }
    const groupBottom = yCursor - rowGap;
    chainGroups.push({
      chainIndex: cIndex,
      startRowIndex,
      rowCount: compRows.length,
      memberIds: comp.map((m) => m.id),
      top: groupTop,
      bottom: groupBottom,
    });
    yCursor += chainGap - rowGap;
  }

  // 2. 排布独立机构（非重叠短命条带水平贪心打包，每行上限 maxPerRow）
  const standaloneRows = [];
  const sortedStandalone = standalone.slice().sort(
    (a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start) || a.id - b.id,
  );
  for (const member of sortedStandalone) {
    const bounds = visualBounds(member);
    let targetRow = null;
    for (const row of standaloneRows) {
      if (row.items.length >= maxPerRow) continue;
      const clash = row.items.some((existing) => {
        const gap = 10;
        return !(bounds.x0 >= existing.visualEnd + gap || existing.x0 >= bounds.visualEnd + gap);
      });
      if (!clash) {
        targetRow = row;
        break;
      }
    }
    if (!targetRow) {
      targetRow = { kind: "standalone", items: [], y: 0, h: rowH };
      standaloneRows.push(targetRow);
    }
    targetRow.items.push({ ...member, ...bounds });
  }
  for (const row of standaloneRows) {
    row.items.sort((a, b) => a.start - b.start || a.id - b.id);
    row.y = yCursor;
    rows.push(row);
    for (const item of row.items) {
      itemPosById.set(item.id, { ...item, y: row.y, h: row.h, cy: row.y + row.h / 2 });
    }
    yCursor += row.h + rowGap;
  }

  const undatedMembers = cluster?.undatedMembers || [];
  const undatedHeight = undatedMembers.length ? 34 : 0;
  const totalHeight = Math.max(headerH + padY * 2 + rowH, yCursor - rowGap + padY + undatedHeight);

  return {
    rows,
    chainGroups,
    internalLinks,
    itemPosById,
    undatedMembers,
    totalHeight,
  };
}

/**
 * 为第 2 层展开簇构建活跃期非线性时间拉伸映射（将簇活跃窗拉伸至约 77% 宽度，平滑压缩其余时段）。
 * 返回与 `time_warp.js` 及宿主 `evolution:warp` 协议完全兼容的 `{ years, fr }` 对象。
 *
 * @param {object} cluster 展开的簇
 * @param {object} model 沿革模型
 * @param {[number, number]} range `[r0, r1]` 当前时间轴全跨度
 * @param {number} available 可用横轴像素宽度
 * @param {Function} distributeFn `time_warp.js` 的 `distribute(needs, range, available, d0)`
 * @returns {{ years: number[], fr: number[], activeSpan?: [number, number] }|null}
 */
export function buildClusterActiveWarp(cluster, model, range, available, distributeFn) {
  if (!cluster?.members?.length || !(available > 40) || typeof distributeFn !== "function") return null;
  const [r0, r1] = range;
  const totalSpan = r1 - r0;
  if (!(totalSpan > EPS)) return null;
  const d0 = available / totalSpan;

  const activeStart = Math.max(r0, cluster.minStart);
  const activeEnd = Math.min(r1, cluster.maxEnd);
  const activeSpan = activeEnd - activeStart;
  const needs = [];

  // 若活跃期明显短于总跨度（如总跨 320 年而活跃仅 122 年），把活跃窗拉宽至约 77%
  if (activeSpan > 1 && activeSpan < totalSpan * LAYER_THRESHOLDS.ACTIVE_WARP_SPAN_RATIO) {
    const pad = Math.min(3, (totalSpan - activeSpan) * 0.08);
    const a = Math.max(r0, activeStart - pad);
    const b = Math.min(r1, activeEnd + pad);
    const targetDensity = (available * LAYER_THRESHOLDS.ACTIVE_WARP_SHARE) / Math.max(1, b - a);
    if (targetDensity > d0 * 1.05) {
      needs.push({ a, b, density: targetDensity });
    }
  }

  // 簇内短存续期演变成员也给予最小可读宽度（不压扁成一条竖线）
  const memberIds = new Set(cluster.members.map((m) => m.id));
  const linkedIds = new Set();
  for (const link of model?.links || []) {
    if (memberIds.has(link.source) && memberIds.has(link.target) && link.source !== link.target) {
      linkedIds.add(link.source);
      linkedIds.add(link.target);
    }
  }
  for (const member of cluster.members) {
    if (!linkedIds.has(member.id)) continue;
    const spanLen = member.end - member.start;
    if (spanLen <= 0.05 || spanLen > 20) continue;
    const minPx = Math.min(120, estimateTextWidth(member.title, 11) + 28);
    const neededDensity = minPx / spanLen;
    if (neededDensity > d0 * 1.1) {
      needs.push({
        a: Math.max(r0, member.start),
        b: Math.min(r1, member.end),
        density: Math.min(d0 * 18, neededDensity),
      });
    }
  }

  if (!needs.length) return null;
  const result = distributeFn(needs, range, available, d0);
  if (!result?.warp) return null;
  return { ...result.warp, activeSpan: [activeStart, activeEnd] };
}
