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
  const groups = new Map();
  const resolvedRootTitle = rootTitle
    || allOrgs.find((org) => rootIdSet.has(org.id))?.title
    || "";

  for (const org of drawableDirect) {
    const descendants = descendantCountOf(org.id);
    const links = linkCountByOrg.get(org.id) || 0;
    const staffCount = (model?.staffByOrg?.get(org.id) || []).length;
    // 仅将统辖 >=3 个后裔机构的大型直属部门单列为「下辖分支」，避免把只有 1-2 个附设机构的普通专署拆离「仅隶属」主簇
    const sig = externalAffiliationSignature(org, model, familyIds, {
      hasSubtree: descendants >= 3,
      rootTitle: resolvedRootTitle,
    });
    const realSpans = org.intervals.filter((span) => !span.displayOnly);
    const start = Math.max(r0, Math.min(...realSpans.map((span) => span.start)));
    const end = Math.min(r1, Math.max(...realSpans.map((span) => span.end)));
    const drillable = org.entityType !== "官职";
    // 仅对含下属层级或拥有多条演变连线的复杂机构常驻显示「进入详图 ↗」徽标；
    // 其余机构保持画布清爽，选中时自动显出徽标，双击任意条带均可进入第 3 层详图。
    const highlightDrill = drillable && (descendants > 0 || links >= 2);
    const meta = {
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
    };
    memberMetaById.set(org.id, meta);
    if (!groups.has(sig.key)) {
      groups.set(sig.key, {
        key: sig.key,
        label: sig.label,
        trail: sig.trail,
        isRootOnly: sig.isRootOnly,
        isSubtreeGroup: sig.isSubtreeGroup,
        isPreEntry: Boolean(sig.isPreEntry),
        isTailOverflow: false,
        members: [],
        undatedMembers: [],
      });
    }
    groups.get(sig.key).members.push(meta);
  }

  // 把带明确外部归属的未定年直属机构挂到对应簇，其余归入根内未定年池
  const rootUndated = [];
  for (const org of undatedDirect) {
    const sig = externalAffiliationSignature(org, model, familyIds, {
      hasSubtree: descendantCountOf(org.id) > 0,
      rootTitle: resolvedRootTitle,
    });
    if (groups.has(sig.key)) {
      groups.get(sig.key).undatedMembers.push(org);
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
    const transitionMoments = group.trail.map((step, idx) => {
      const vals = group.members
        .map((m) => m.trail[idx]?.start)
        .filter((v) => Number.isFinite(v));
      return vals.length ? Math.min(...vals) : step.start;
    });
    const firstTransition = transitionMoments.find((v) => Number.isFinite(v)) ?? Math.max(...ends);
    return {
      ...group,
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
      isRootOnly: false,
      isSubtreeGroup: false,
      isTailOverflow: true,
      members: overflowMembers,
      undatedMembers: overflowUndated,
      sourceTrackCount: overflowTracks.length,
    });
    // 尾簇无论含多少零星机构，只要由多条零星去向折入就按簇卡展现
    if (tailOverflowCluster.count >= 2) tailOverflowCluster.kind = "stacked_cluster";
  }

  // 按时间戳把轨迹切分为真实先后阶段（同一时刻并列外部上级归入同一阶段，绝不伪造先后跳点）
  const stagesOfTrack = (track) => {
    const stages = [];
    for (let i = 0; i < (track.trail || []).length; i += 1) {
      const step = track.trail[i];
      const moment = track.transitionMoments?.[i] ?? step.start;
      const lastStage = stages.at(-1);
      const sameMoment = lastStage != null && (
        (lastStage.moment == null && moment == null)
        || (Number.isFinite(lastStage.moment) && Number.isFinite(moment) && Math.abs(lastStage.moment - moment) < 0.05)
      );
      if (sameMoment) {
        lastStage.steps.push({ ...step, moment });
      } else {
        stages.push({ moment: Number.isFinite(moment) ? moment : null, steps: [{ ...step, moment }] });
      }
    }
    return stages;
  };

  // 统计各外部上级在最终阶段被多少机构共同指向，使同刻并列上级优先锚定到共享度更高的独立套框
  const finalParentWeight = new Map();
  const trackStagesByKey = new Map();
  for (const track of keptExternal) {
    const stages = stagesOfTrack(track);
    trackStagesByKey.set(track.key, stages);
    const lastStage = stages.at(-1);
    if (!lastStage) continue;
    for (const step of lastStage.steps) {
      finalParentWeight.set(step.parentId, (finalParentWeight.get(step.parentId) || 0) + track.count);
    }
  }

  const primaryFinalStepOf = (track) => {
    const stages = trackStagesByKey.get(track.key) || [];
    const lastStage = stages.at(-1);
    if (!lastStage?.steps?.length) return null;
    return lastStage.steps.slice().sort(
      (a, b) => (finalParentWeight.get(b.parentId) || 0) - (finalParentWeight.get(a.parentId) || 0)
        || a.parentId - b.parentId,
    )[0];
  };
  const hasRealMidHop = (track) => !track.isPreEntry && (trackStagesByKey.get(track.key)?.length || 0) >= 2;

  // 统计每个主外部套框的总机构数与最早转入时刻，确保同一外部套框下的所有轨道严格连续相邻、绝不横跨无关轨道
  const sleeveGroupStats = new Map();
  for (const track of keptExternal) {
    const primary = primaryFinalStepOf(track);
    const pid = primary?.parentId ?? 0;
    const prev = sleeveGroupStats.get(pid) || { count: 0, firstMoment: Infinity };
    prev.count += track.count;
    if (Number.isFinite(primary?.moment) && primary.moment < prev.firstMoment) prev.firstMoment = primary.moment;
    sleeveGroupStats.set(pid, prev);
  }

  const orderedExternal = keptExternal.slice().sort((a, b) => {
    const aPre = a.isPreEntry ? 0 : 1;
    const bPre = b.isPreEntry ? 0 : 1;
    if (aPre !== bPre) return aPre - bPre;
    const fa = primaryFinalStepOf(a)?.parentId ?? 0;
    const fb = primaryFinalStepOf(b)?.parentId ?? 0;
    if (fa !== fb) {
      const sa = sleeveGroupStats.get(fa) || { count: 0, firstMoment: Infinity };
      const sb = sleeveGroupStats.get(fb) || { count: 0, firstMoment: Infinity };
      return sb.count - sa.count || sa.firstMoment - sb.firstMoment || fa - fb;
    }
    const am = hasRealMidHop(a) ? 1 : 0;
    const bm = hasRealMidHop(b) ? 1 : 0;
    if (am !== bm) return am - bm;
    return b.count - a.count || a.firstTransition - b.firstTransition || a.key.localeCompare(b.key);
  });

  const tracks = [];
  if (subtreeGroup) tracks.push(finalizeGroup(subtreeGroup));
  if (rootOnlyGroup) tracks.push(finalizeGroup(rootOnlyGroup));
  tracks.push(...orderedExternal);
  if (tailOverflowCluster) tracks.push(tailOverflowCluster);

  // 为每个保留的外部机构构建独立外部套框元信息（按主最终去向严格邻接分组，绝不把不同外部机构拼进假框）
  const externalParentLookup = new Map((model?.externalParents || []).map((ep) => [ep.id, ep]));
  const externalSleeveMap = new Map();
  for (const track of orderedExternal) {
    const primary = primaryFinalStepOf(track);
    if (!primary) continue;
    const stages = trackStagesByKey.get(track.key) || [];
    const lastStage = stages.at(-1);
    track.primaryExternalId = primary.parentId;
    track.finalStageTitles = lastStage ? lastStage.steps.map((s) => s.parentTitle) : [primary.parentTitle];
    track.finalStageMoment = lastStage?.moment ?? primary.moment ?? null;
    if (!externalSleeveMap.has(primary.parentId)) {
      const meta = externalParentLookup.get(primary.parentId);
      externalSleeveMap.set(primary.parentId, {
        id: primary.parentId,
        title: primary.parentTitle,
        spans: meta?.spans?.length ? meta.spans : [],
        trackKeys: [],
        firstMoment: Infinity,
        maxFinalMoment: -Infinity,
        maxTrackEnd: -Infinity,
        role: track.isPreEntry ? "pre_entry" : "destination",
      });
    }
    const sleeve = externalSleeveMap.get(primary.parentId);
    if (!sleeve.trackKeys.includes(track.key)) sleeve.trackKeys.push(track.key);
    if (Number.isFinite(primary.moment)) {
      if (primary.moment < sleeve.firstMoment) sleeve.firstMoment = primary.moment;
      if (primary.moment > sleeve.maxFinalMoment) sleeve.maxFinalMoment = primary.moment;
    }
    if (Number.isFinite(track.maxEnd) && track.maxEnd > sleeve.maxTrackEnd) sleeve.maxTrackEnd = track.maxEnd;
  }
  // 判定某外部套框是否完全属于根机构活跃期内的早退中段归属（例如 1005 迁出且无任何 1070+ 迁出成员）：
  // 这类套框应留在真实历史时段 [maxEnd, rootEnd]，而不应推入根机构终结后的右侧去向区（如 1082—1279）。
  for (const sleeve of externalSleeveMap.values()) {
    if (sleeve.role === "destination"
      && Number.isFinite(sleeve.maxFinalMoment) && sleeve.maxFinalMoment < r1 - 15
      && Number.isFinite(sleeve.maxTrackEnd) && sleeve.maxTrackEnd < r1 - 15) {
      sleeve.role = "mid_era";
    }
  }
  const externalSleeves = [...externalSleeveMap.values()];

  // 统计真实中段转隶上级（严格要求存在先后两个不同时刻的外部阶段，且轨道在根期结束前早退留出真实横向空位）
  const midSleeveMap = new Map();
  for (const track of orderedExternal) {
    if (!hasRealMidHop(track)) continue;
    if (track.maxEnd >= r1 - 5) continue;
    const stages = trackStagesByKey.get(track.key) || [];
    const firstStage = stages[0];
    const hop0 = firstStage?.steps?.[0];
    if (!hop0) continue;
    const hop0Moment = firstStage.moment ?? hop0.start;
    if (!midSleeveMap.has(hop0.parentId)) {
      midSleeveMap.set(hop0.parentId, {
        id: hop0.parentId,
        title: hop0.parentTitle,
        trackKeys: [],
        startMoment: Infinity,
      });
    }
    const ms = midSleeveMap.get(hop0.parentId);
    if (!ms.trackKeys.includes(track.key)) ms.trackKeys.push(track.key);
    if (Number.isFinite(hop0Moment) && hop0Moment < ms.startMoment) ms.startMoment = hop0Moment;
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
    return { displayRange, rootEnd, hasRightDestZone, warp: null };
  }

  const totalSpan = displayEnd - r0;
  const d0 = available / Math.max(1, totalSpan);
  const needs = [];

  // 1. 存在右侧外部去向区时，为根活跃期 [r0, rootEnd] 分配约 64% 宽度（展开本根簇时略增至 70%）
  if (hasRightDestZone && rootEnd > r0 + 1) {
    const rootShare = expandedCluster?.isRootOnly ? 0.70 : 0.64;
    const rootDensity = (available * rootShare) / (rootEnd - r0);
    if (rootDensity > d0 * 1.05) {
      needs.push({ a: r0, b: rootEnd, density: rootDensity });
    }
  }

  // 2. 根机构短阶段（如一年左右的改名/改置期）至少留出 64px，确保顶带文字和年份标签清晰不叠字
  const PHASE_MIN_PX = 64;
  for (const seg of rootPhases?.segments || []) {
    const a = Math.max(r0, seg.from);
    const b = Math.min(displayEnd, seg.to);
    if (b - a > 0.05 && (b - a) * d0 < PHASE_MIN_PX) {
      needs.push({ a, b, density: Math.min(d0 * 48, PHASE_MIN_PX / (b - a)) });
    }
  }

  // 3. 第 2 层展开簇：若活跃窗明显短于展示跨度，拉宽活跃窗，并为簇内短存续期演变链成员保留可读字宽
  let activeSpan = null;
  if (expandedCluster?.members?.length) {
    const actA = Math.max(r0, expandedCluster.minStart);
    const actB = Math.min(displayEnd, expandedCluster.maxEnd);
    activeSpan = [actA, actB];
    if (actB - actA > 1 && (actB - actA) < totalSpan * LAYER_THRESHOLDS.ACTIVE_WARP_SPAN_RATIO) {
      const targetShare = hasRightDestZone ? (expandedCluster.isRootOnly ? 0.72 : 0.65) : LAYER_THRESHOLDS.ACTIVE_WARP_SHARE;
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

  // 4. 存在右侧外部去向区时，为 [rootEnd, displayEnd] 明确保留最小宽度，防止短阶段与展开簇把右侧套框挤瘪或反超
  if (hasRightDestZone && displayEnd > rootEnd + 1) {
    const rightMinShare = expandedCluster?.isRootOnly ? 0.22 : 0.28;
    const rightDensity = (available * rightMinShare) / (displayEnd - rootEnd);
    needs.push({ a: rootEnd, b: displayEnd, density: rightDensity });
  }

  if (!needs.length) return { displayRange, rootEnd, hasRightDestZone, warp: null };
  const result = distributeFn(needs, displayRange, available, d0);
  if (!result?.warp) return { displayRange, rootEnd, hasRightDestZone, warp: null };
  return {
    displayRange,
    rootEnd,
    hasRightDestZone,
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
    const key = `${link.source}>${link.target}:${Number.isFinite(link.moment) ? link.moment.toFixed(3) : "u"}`;
    if (linkSeen.has(key)) continue;
    linkSeen.add(key);
    internalLinks.push(link);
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

  // 1. 排布演变链组（邻接行；链内 1 对 1 首尾紧接或先后衔接的成员直接共用同一水平行）
  for (let cIndex = 0; cIndex < chainComponents.length; cIndex += 1) {
    const comp = chainComponents[cIndex];
    const startRowIndex = rows.length;
    const compRows = [];
    for (const member of comp) {
      const bounds = visualBounds(member);
      let chosenRow = null;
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
