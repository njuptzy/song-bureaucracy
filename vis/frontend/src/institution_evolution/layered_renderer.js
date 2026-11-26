/**
 * 三层聚合与分层展开 SVG 渲染与顶部面包屑导航模块（layered_renderer.js）
 *
 * 视觉与空间避让原则（完全基于真实几何，无特定机构硬编码）：
 * 1. 顶部吸顶面包屑栏（#evolution-breadcrumb）：第 1/2/3 层标识、逐级可点击路径与收起/返回；
 * 2. 顶部年份标尺：按最小字距（>=34px）自动避让，杜绝年份叠字与右缘截断；
 * 3. 根机构多阶段顶带与外框：温润纸墨套框包住根期内直属轨，顶带按数据库改置/改名/罢废分段；
 * 4. 独立外部上级套框：按最终去向邻接分组并在每组前预留专属套框标题高度，各套框横向落在
 *    根外独立去向区（或早退空档），从几何上杜绝套框与轨道、按钮或相邻套框相撞；
 * 5. 第 2 层原地一次展开湾：零二次折叠，演变链邻接成组、短命水平打包、未定年虚线卡独立列示。
 */
import { t } from "../text/dict.js";
import { bindHierarchyHistory } from "../utils/hierarchy_history.js";
import { HISTORY_GEOMETRY } from "../layout/timeline_layout.js";
import {
  EPS, LEVEL_FONT_FAMILY, LINK_INK, ON_BAND,
  bandHtml, d3, escapeHtml, hideTooltip, permanentlyAbolished,
  runtime, showTooltip, textWidth,
} from "./model.js";
import { applyPossibleOutline } from "./renderer.js";
import { layoutExpandedCluster } from "./layered_clusters.js";

const RULER_TOP = 16;
const ROOT_STRIP_TOP_BASE = 30;
const SUCCESSOR_BAND_H = 22;
const ROOT_STRIP_H = 28;
const STACKED_TRACK_H = 30;
const SINGLE_TRACK_H = 24;
const TRACK_GAP = 7;
const EXPANDED_GAP = 8;
const SLEEVE_HEAD_H = 18;
const SLEEVE_GROUP_GAP = 6;
const SLEEVE_PAD_BOTTOM = 5;
// 第 2 层展开单个簇时，其余淡化背景轨收紧为紧凑索引条，把纵向空间优先让给展开湾以实现一屏全览
const CTX_TRACK_H = 16;
const CTX_TRACK_GAP = 3;
const CTX_SLEEVE_HEAD_H = 13;
const CTX_SLEEVE_GROUP_GAP = 3;
const CTX_SLEEVE_PAD_BOTTOM = 2;
const UNDATED_CARD_H = 24;
const EXIST_FADE = { presumed: 0.55, weak: 0.2 };

// 宋代矿物浅色套框轮换表：让相邻独立外部套框一目了然，不抢主内容视觉
const SLEEVE_PALETTES = [
  { bg: "rgba(218, 229, 217, 0.48)", head: "rgba(198, 214, 197, 0.78)", border: "#5c735c", ink: "#2f4430" },
  { bg: "rgba(218, 226, 234, 0.48)", head: "rgba(197, 209, 221, 0.78)", border: "#4e6478", ink: "#2a3e52" },
  { bg: "rgba(229, 220, 231, 0.46)", head: "rgba(211, 198, 214, 0.76)", border: "#6f5b75", ink: "#433148" },
  { bg: "rgba(235, 225, 209, 0.50)", head: "rgba(221, 206, 183, 0.78)", border: "#846845", ink: "#4d381e" },
  { bg: "rgba(226, 222, 214, 0.48)", head: "rgba(209, 203, 193, 0.76)", border: "#6d655b", ink: "#3f382f" },
];

/**
 * 在 `#evolution-breadcrumb` 吸顶容器内渲染当前层级标识与可点击面包屑导航。
 */
export function renderBreadcrumbBar({
  container = typeof document !== "undefined" ? document.getElementById("evolution-breadcrumb") : null,
  layer = "detail",
  rootId = null,
  rootTitle = "",
  directCount = 0,
  expandedCluster = null,
  breadcrumbTrail = [],
  onSelectRootMacro = () => {},
  onCollapseCluster = () => {},
  onReturnCrumb = () => {},
}) {
  if (!container) return;
  const trail = Array.isArray(breadcrumbTrail) ? breadcrumbTrail : [];
  const shouldShow = layer === "macro" || layer === "expanded" || trail.length > 0;
  container.hidden = !shouldShow;
  if (!shouldShow) {
    container.innerHTML = "";
    return;
  }

  const badgeKey = layer === "macro"
    ? "evolution.layered.layer1Badge"
    : layer === "expanded"
      ? "evolution.layered.layer2Badge"
      : "evolution.layered.layer3Badge";

  const rootSuffix = directCount > 0 ? t("evolution.layered.directCount", { count: directCount }) : "";
  const crumbs = [];

  trail.forEach((step, index) => {
    const labelText = step.directCount > 0
      ? `${step.title}${t("evolution.layered.directCount", { count: step.directCount })}`
      : step.title;
    crumbs.push({
      text: index === 0 ? `← ${labelText}` : labelText,
      clickable: true,
      title: t("evolution.layered.returnToMacroTip", { title: step.title }),
      onClick: () => onReturnCrumb(index, null),
    });
    if (step.expandedClusterKey && step.expandedClusterLabel) {
      crumbs.push({
        text: step.expandedClusterLabel,
        clickable: true,
        title: t("evolution.layered.returnToClusterTip", { cluster: step.expandedClusterLabel }),
        onClick: () => onReturnCrumb(index, step.expandedClusterKey),
      });
    }
  });

  if (layer === "macro") {
    crumbs.push({ text: `${rootTitle}${rootSuffix}`, clickable: false, active: true });
  } else if (layer === "expanded" && expandedCluster) {
    crumbs.push({
      text: `${trail.length ? "" : "← "}${rootTitle}${rootSuffix}`,
      clickable: true,
      title: t("evolution.layered.returnToMacroTip", { title: rootTitle }),
      onClick: () => onSelectRootMacro(),
    });
    crumbs.push({
      text: `${expandedCluster.label}（×${expandedCluster.count}）`,
      clickable: false,
      active: true,
    });
  } else {
    crumbs.push({ text: rootTitle || String(rootId ?? ""), clickable: false, active: true });
  }

  const hintText = layer === "macro"
    ? t("evolution.layered.macroHint")
    : layer === "expanded"
      ? t("evolution.layered.expandedHint")
      : t("evolution.layered.detailHint");

  container.replaceChildren();
  const doc = container.ownerDocument;

  const badge = doc.createElement("span");
  badge.className = `evo-layer-badge is-${layer}`;
  badge.textContent = t(badgeKey);
  container.appendChild(badge);

  const navList = doc.createElement("div");
  navList.className = "evo-crumb-list";
  crumbs.forEach((crumb, idx) => {
    if (idx > 0) {
      const sep = doc.createElement("span");
      sep.className = "evo-crumb-sep";
      sep.setAttribute("aria-hidden", "true");
      sep.textContent = "›";
      navList.appendChild(sep);
    }
    if (crumb.clickable) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "evo-crumb-btn";
      btn.textContent = crumb.text;
      if (crumb.title) btn.title = crumb.title;
      btn.addEventListener("click", (event) => {
        event.stopPropagation();
        crumb.onClick();
      });
      navList.appendChild(btn);
    } else {
      const span = doc.createElement("span");
      span.className = "evo-crumb-current";
      span.setAttribute("aria-current", "page");
      span.textContent = crumb.text;
      navList.appendChild(span);
    }
  });
  container.appendChild(navList);

  const right = doc.createElement("div");
  right.className = "evo-crumb-actions";
  const hint = doc.createElement("span");
  hint.className = "evo-crumb-hint";
  hint.textContent = hintText;
  right.appendChild(hint);

  if (layer === "expanded" && expandedCluster) {
    const collapseBtn = doc.createElement("button");
    collapseBtn.type = "button";
    collapseBtn.className = "evo-crumb-action-btn";
    collapseBtn.textContent = t("evolution.layered.collapseCluster", { count: expandedCluster.count });
    collapseBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      onCollapseCluster();
    });
    right.appendChild(collapseBtn);
  } else if (layer === "detail" && trail.length > 0) {
    const last = trail.at(-1);
    const backBtn = doc.createElement("button");
    backBtn.type = "button";
    backBtn.className = "evo-crumb-action-btn";
    backBtn.textContent = t("evolution.layered.backPrev");
    backBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      onReturnCrumb(trail.length - 1, last.expandedClusterKey || null);
    });
    right.appendChild(backBtn);
  }
  container.appendChild(right);
}

/**
 * 截断标签至给定像素宽度内，完整文本留作 tooltip。
 */
function clipLabel(text, size, maxWidth) {
  const str = String(text ?? "");
  if (maxWidth <= 0) return "";
  if (textWidth(str, size) <= maxWidth) return str;
  const chars = Array.from(str);
  for (let n = chars.length - 1; n >= 1; n -= 1) {
    const candidate = `${chars.slice(0, n).join("")}…`;
    if (textWidth(candidate, size) <= maxWidth) return candidate;
  }
  return "";
}

/**
 * 纯几何试算第 1/2 层画布的全部纵向与横向包络（零 DOM 写入）。
 * 每进入一个新的右侧独立外部套框分组时，自动预留套框标题行高，确保外部套框互不重叠、绝不遮压轨道。
 */
export function measureLayeredView({
  model,
  clusterModel,
  expandedClusterKey = null,
  rootPhases = null,
  rootEnd = null,
  hasRightDestZone = false,
  x,
  plotLeft,
  plotRight,
  width,
  footerGap = 24,
  HISTORY_H = 0,
  TOP_TRIM = 0,
  EMBED_AXIS = null,
  viewportHeight = 0,
  showUndated = false,
}) {
  const hasSuccessorBand = Boolean(rootPhases?.terminalExit?.to?.length && hasRightDestZone);
  const successorBandTop = hasSuccessorBand ? ROOT_STRIP_TOP_BASE : null;
  const successorBandH = hasSuccessorBand ? SUCCESSOR_BAND_H : 0;
  const rootStripTop = hasSuccessorBand ? ROOT_STRIP_TOP_BASE + SUCCESSOR_BAND_H + 5 : ROOT_STRIP_TOP_BASE;
  const rootStripH = ROOT_STRIP_H;
  const effectiveRootEnd = Number.isFinite(rootEnd)
    ? rootEnd
    : (rootPhases?.runs?.length ? Math.max(...rootPhases.runs.map((r) => r.end)) : null);
  const rootRightX = effectiveRootEnd != null
    ? Math.min(hasRightDestZone ? plotRight - 176 : plotRight, Math.max(plotLeft + 180, x(effectiveRootEnd)))
    : plotRight;
  const destX0 = hasRightDestZone ? Math.max(rootRightX + 24, Math.min(plotRight - 144, rootRightX + 34)) : null;

  // 建立轨道键 -> 所属右侧最终外部套框 ID 映射（仅针对真正承接于根期末/后的 destination 套框；
  // 根期内早退的 mid_era 套框留在根内对应历史时段，绝不错误画到 1082—1279 区域）
  const destSleeveByTrack = new Map();
  const midEraSleeveByTrack = new Map();
  const sleeveById = new Map();
  for (const sleeve of clusterModel.externalSleeves || []) {
    sleeveById.set(sleeve.id, sleeve);
    if (sleeve.role === "destination") {
      for (const k of sleeve.trackKeys) destSleeveByTrack.set(k, sleeve.id);
    } else if (sleeve.role === "mid_era") {
      for (const k of sleeve.trackKeys) midEraSleeveByTrack.set(k, sleeve);
    }
  }

  let y = rootStripTop + rootStripH + (expandedClusterKey ? 6 : 10);
  const tracksLayout = [];
  let expandedLayout = null;
  const trackRectByKey = new Map();
  let currentDestSleeveId = null;
  const isAnyExpanded = expandedClusterKey != null;

  // 预计算每个右侧外部套框是否包含当前展开簇（未展开套框在展开态自动收紧标题与边距，避免抢占一屏空间）
  const activeDestSleeveId = isAnyExpanded ? (destSleeveByTrack.get(expandedClusterKey) ?? null) : null;
  const sleeveMetricsFor = (sid) => {
    const compact = isAnyExpanded && sid !== activeDestSleeveId;
    return {
      headH: compact ? CTX_SLEEVE_HEAD_H : SLEEVE_HEAD_H,
      padBottom: compact ? CTX_SLEEVE_PAD_BOTTOM : SLEEVE_PAD_BOTTOM,
      groupGap: compact ? CTX_SLEEVE_GROUP_GAP : SLEEVE_GROUP_GAP,
      compact,
    };
  };

  // 按展开簇成员数量自适应选择舒适/紧凑行高，保证 20–50 个机构展开后依然尽可能一屏看完
  const expandedMetricsFor = (count, hasDest) => {
    if (count <= 8) return { rowH: 21, rowGap: 4, chainGap: 7, headerH: 25, padY: 6, fontSize: 11.5, maxPerRow: hasDest ? 1 : undefined };
    if (count <= 18) return { rowH: 19, rowGap: 3, chainGap: 6, headerH: 24, padY: 5, fontSize: 11, maxPerRow: hasDest ? 1 : undefined };
    if (count <= 30) return { rowH: 17, rowGap: 2.5, chainGap: 5, headerH: 24, padY: 5, fontSize: 10.5, maxPerRow: hasDest ? 1 : undefined };
    return { rowH: 15, rowGap: 2, chainGap: 4, headerH: 22, padY: 4, fontSize: 10, maxPerRow: hasDest ? 1 : undefined };
  };

  // 为每条轨分配不冲突的纵向位置；换到新右侧外部套框时预留套框标题高度
  for (let i = 0; i < clusterModel.tracks.length; i += 1) {
    const track = clusterModel.tracks[i];
    const destId = hasRightDestZone ? (destSleeveByTrack.get(track.key) ?? null) : null;
    if (destId != null && destId !== currentDestSleeveId) {
      if (currentDestSleeveId != null) {
        const prevM = sleeveMetricsFor(currentDestSleeveId);
        y += prevM.padBottom + prevM.groupGap;
      } else if (i > 0) {
        y += isAnyExpanded ? 2 : 4;
      }
      const nextM = sleeveMetricsFor(destId);
      y += nextM.headH + (nextM.compact ? 2 : 4);
      currentDestSleeveId = destId;
    } else if (destId == null && currentDestSleeveId != null) {
      const prevM = sleeveMetricsFor(currentDestSleeveId);
      y += prevM.padBottom + prevM.groupGap;
      currentDestSleeveId = null;
    }

    const isExpanded = isAnyExpanded && track.key === expandedClusterKey && track.kind === "stacked_cluster";
    if (isExpanded) {
      const em = expandedMetricsFor(track.count, destId != null);
      const detail = layoutExpandedCluster(track, model, x, em);
      const rect = {
        track,
        isExpanded: true,
        isCompactContext: false,
        destSleeveId: destId,
        headerH: em.headerH,
        fontSize: em.fontSize,
        y,
        h: detail.totalHeight,
        cy: y + detail.totalHeight / 2,
        detail,
      };
      tracksLayout.push(rect);
      trackRectByKey.set(track.key, rect);
      expandedLayout = rect;
      y += detail.totalHeight + EXPANDED_GAP;
    } else {
      const compactCtx = isAnyExpanded;
      const h = compactCtx ? CTX_TRACK_H : (track.kind === "stacked_cluster" ? STACKED_TRACK_H : SINGLE_TRACK_H);
      const gap = compactCtx ? CTX_TRACK_GAP : TRACK_GAP;
      const rect = {
        track,
        isExpanded: false,
        isCompactContext: compactCtx,
        destSleeveId: destId,
        y,
        h,
        cy: y + h / 2,
        detail: null,
      };
      tracksLayout.push(rect);
      trackRectByKey.set(track.key, rect);
      y += h + gap;
    }
  }
  if (currentDestSleeveId != null) y += sleeveMetricsFor(currentDestSleeveId).padBottom;

  const rootContainerBottom = y;

  // 计算右侧独立外部套框矩形（严格按纵向连续段切分，保证 y0 < y1 且相邻套框零重叠）
  const sleeveLayouts = [];
  if (hasRightDestZone && destX0 != null) {
    let colorIdx = 0;
    const contiguousRuns = [];
    for (const rect of tracksLayout) {
      if (rect.destSleeveId == null) continue;
      const last = contiguousRuns.at(-1);
      if (last && last.sid === rect.destSleeveId && last.lastIdx === tracksLayout.indexOf(rect) - 1) {
        last.rects.push(rect);
        last.lastIdx = tracksLayout.indexOf(rect);
      } else {
        contiguousRuns.push({ sid: rect.destSleeveId, rects: [rect], lastIdx: tracksLayout.indexOf(rect) });
      }
    }
    let prevBottom = rootStripTop + rootStripH + 2;
    for (const { sid, rects } of contiguousRuns) {
      const sleeve = sleeveById.get(sid);
      if (!sleeve || !rects.length) continue;
      const sm = sleeveMetricsFor(sid);
      const rawTop = Math.min(...rects.map((r) => r.y)) - sm.headH - (sm.compact ? 2 : 4);
      const y0 = Math.max(prevBottom + (sm.compact ? 2 : 4), rawTop);
      const y1 = Math.max(y0 + sm.headH + 10, Math.max(...rects.map((r) => r.y + r.h)) + sm.padBottom);
      sleeveLayouts.push({
        sleeve,
        palette: SLEEVE_PALETTES[colorIdx % SLEEVE_PALETTES.length],
        headH: sm.headH,
        compact: sm.compact,
        x0: destX0,
        x1: plotRight,
        y0,
        y1,
        isPreOnly: false,
        rects,
      });
      prevBottom = y1;
      colorIdx += 1;
    }
  }

  // 计算行内独立外部套框：
  // 1) 无右侧去向区时（贯穿 960–1280 的根机构）：pre_entry 落左侧空档，post_exit 落右侧空档；
  // 2) 有右侧去向区但属于根期内早退终结的 mid_era 套框（如 1005 改隶提举库务司）：
  //    留在真实历史时段 [barRight + 20, rootRightX - 8]，绝不推进 1082—1279 右侧列。
  const inlineSleeveLayouts = [];
  let inlineColor = 0;
  for (const rect of tracksLayout) {
    if (rect.isExpanded || !rect.track.trail?.length) continue;
    const { track } = rect;
    const isMidEraTerminal = hasRightDestZone && midEraSleeveByTrack.has(track.key);
    if (!hasRightDestZone && track.isPreEntry) {
      const barLeft = x(track.minStart);
      const ix0 = plotLeft + 8;
      const ix1 = barLeft - 20;
      if (ix1 - ix0 < 88) continue;
      inlineSleeveLayouts.push({
        side: "left",
        track,
        rect,
        palette: SLEEVE_PALETTES[inlineColor % SLEEVE_PALETTES.length],
        x0: ix0,
        x1: ix1,
        y0: rect.y + 1,
        y1: rect.y + rect.h - 1,
        title: (track.finalStageTitles || [track.trail[0].parentTitle]).join("、"),
        moment: track.minStart,
      });
      inlineColor += 1;
    } else if (!hasRightDestZone || isMidEraTerminal) {
      const barLeft = Math.max(plotLeft + 6, x(track.minStart));
      const barRight = track.kind === "stacked_cluster"
        ? Math.max(barLeft + 96, Math.min(rootRightX - 8, x(track.maxEnd)))
        : Math.min(rootRightX - 8, x(track.maxEnd));
      const ix0 = barRight + 20;
      const ix1 = rootRightX - 8;
      if (ix1 - ix0 < 96) continue;
      const titles = track.trail.map((s) => s.parentTitle);
      const dedupTitles = [...new Set(titles)];
      inlineSleeveLayouts.push({
        side: "right",
        isMidEra: isMidEraTerminal,
        track,
        rect,
        palette: SLEEVE_PALETTES[(inlineColor + 3) % SLEEVE_PALETTES.length],
        x0: ix0,
        x1: ix1,
        y0: rect.y + 1,
        y1: rect.y + rect.h - 1,
        title: dedupTitles.join(" → "),
        moment: track.finalStageMoment ?? track.maxEnd,
      });
      inlineColor += 1;
    }
  }

  // 计算早退多跳轨道的中段外部套框（仅占早退条带与右侧去向区之间的真实空白，绝不盖住任何在场条带）
  const midSleeveLayouts = [];
  const inlineTrackKeys = new Set(inlineSleeveLayouts.map((item) => item.track.key));
  for (const ms of clusterModel.midSleeves || []) {
    const rects = ms.trackKeys
      .filter((k) => !inlineTrackKeys.has(k))
      .map((k) => trackRectByKey.get(k))
      .filter(Boolean);
    if (!rects.length) continue;
    const indices = rects.map((r) => tracksLayout.indexOf(r)).sort((a, b) => a - b);
    const contiguous = indices.every((idx, pos) => pos === 0 || idx === indices[pos - 1] + 1);
    if (!contiguous) continue;
    const earliestExitX = Math.max(...rects.map((r) => x(r.track.maxEnd)));
    const mx0 = earliestExitX + 18;
    const mx1 = rootRightX - 8;
    if (mx1 - mx0 < 76) continue;
    const y0 = Math.min(...rects.map((r) => r.y)) - 1;
    const y1 = Math.max(...rects.map((r) => r.y + r.h)) + 1;
    midSleeveLayouts.push({
      sleeve: ms,
      x0: mx0,
      x1: mx1,
      y0,
      y1,
      rects,
    });
  }

  // 根内未定年机构虚线卡区
  const undatedCells = [];
  const undatedPool = showUndated ? clusterModel.rootUndated : [];
  let undatedTop = y;
  if (undatedPool.length) {
    undatedTop = y + 8;
    let cx = plotLeft + 8;
    let cy = undatedTop + 20;
    const maxRight = rootRightX - 8;
    for (const org of undatedPool) {
      const w = Math.max(66, textWidth(org.title, 11.5) + 22);
      if (cx > plotLeft + 8 && cx + w > maxRight) {
        cx = plotLeft + 8;
        cy += UNDATED_CARD_H + 6;
      }
      undatedCells.push({ org, x: cx, y: cy, w, h: UNDATED_CARD_H });
      cx += w + 8;
    }
    y = cy + UNDATED_CARD_H + 12;
  }

  const bottom = Math.max(y + 10, rootStripTop + rootStripH + 80);
  const axisY = Math.max(
    bottom + footerGap,
    EMBED_AXIS && viewportHeight > 0 ? viewportHeight + TOP_TRIM - HISTORY_H : 0,
  );
  const height = axisY + HISTORY_H + (EMBED_AXIS ? 0 : 6);

  return {
    width,
    height,
    axisY,
    bottom,
    rootStripTop,
    rootStripH,
    hasSuccessorBand,
    successorBandTop,
    successorBandH,
    rootRightX,
    destX0,
    rootContainerBottom,
    tracksLayout,
    expandedLayout,
    sleeveLayouts,
    inlineSleeveLayouts,
    midSleeveLayouts,
    undatedTop,
    undatedCells,
  };
}

/**
 * 渲染单条机构的真实存续段（含 `possible` 虚线轮廓、`presumed`/`weak` 淡化遮罩，
 * 以及同机构多段不连续存续之间的浅虚续线；严格约束在 `[clampLeft, clampRight]` 内绝不越界）。
 */
function drawExistenceIntervals(host, defs, org, x, y, h, prefix, {
  selected = false,
  fill = "rgba(255, 253, 248, 0.92)",
  stroke = "#8a7660",
  clampLeft = -Infinity,
  clampRight = Infinity,
} = {}) {
  const realSpans = (org.intervals || []).filter((span) => !span.displayOnly && span.end > span.start + EPS);
  let firstX0 = Infinity;
  let lastX1 = -Infinity;
  const segments = [];
  realSpans.forEach((span, idx) => {
    const rawX0 = x(span.start);
    const rawX1 = x(span.end);
    const x0 = Math.max(clampLeft, rawX0);
    const x1 = Math.min(clampRight, Math.max(x0 + 3, rawX1));
    if (x1 <= x0 + 0.5) return;
    firstX0 = Math.min(firstX0, x0);
    lastX1 = Math.max(lastX1, x1);
    segments.push({ x0, x1, w: x1 - x0, span });
    const rect = host.append("rect")
      .attr("class", "layered-bar-rect")
      .attr("x", x0)
      .attr("y", y)
      .attr("width", x1 - x0)
      .attr("height", h)
      .attr("rx", 2)
      .attr("fill", fill)
      .attr("stroke", selected ? "#a0432e" : stroke)
      .attr("stroke-width", selected ? 1.6 : 0.9);
    const fades = (org.existence || []).filter((part) => EXIST_FADE[part.state] != null && part.end > span.start + EPS && part.start < span.end - EPS);
    if (fades.length) {
      const maskId = `${prefix}-fade-${org.id}-${idx}`;
      const mask = defs.append("mask").attr("id", maskId).attr("maskUnits", "userSpaceOnUse")
        .attr("x", x0 - 2).attr("y", y - 2).attr("width", x1 - x0 + 4).attr("height", h + 4);
      mask.append("rect").attr("x", x0 - 2).attr("y", y - 2).attr("width", x1 - x0 + 4).attr("height", h + 4).attr("fill", "#fff");
      for (const part of fades) {
        const fx0 = Math.max(x0 - 2, x(part.start));
        const fx1 = Math.min(x1 + 2, x(part.end));
        if (fx1 <= fx0) continue;
        const level = Math.round(255 * EXIST_FADE[part.state]);
        mask.append("rect").attr("x", fx0).attr("y", y - 2).attr("width", fx1 - fx0).attr("height", h + 4)
          .attr("fill", `rgb(${level},${level},${level})`);
      }
      rect.attr("mask", `url(#${maskId})`);
    }
    if ((org.existence || []).some((part) => part.state === "possible")) {
      applyPossibleOutline(rect.node(), org.existence, span, x, defs.node(), `${prefix}-pos-${org.id}-${idx}`);
    }
  });
  // 同机构多段不连续存续（如罢而复置）之间画极轻的虚线桥，明确标示属于同一机构
  for (let i = 1; i < segments.length; i += 1) {
    const prev = segments[i - 1];
    const curr = segments[i];
    if (curr.x0 - prev.x1 > 4) {
      host.append("line")
        .attr("class", "layered-disjoint-bridge")
        .attr("x1", prev.x1).attr("x2", curr.x0)
        .attr("y1", y + h / 2).attr("y2", y + h / 2)
        .attr("stroke", "#918069")
        .attr("stroke-opacity", 0.55)
        .attr("stroke-width", 0.9)
        .attr("stroke-dasharray", "3 3");
    }
  }
  const bestSeg = segments.length
    ? segments.reduce((best, cur) => (cur.w > best.w ? cur : best), segments[0])
    : null;
  return { firstX0, lastX1, segments, bestSeg };
}

/**
 * 绘制第 1 层（宏观聚合）或第 2 层（原地展开）完整 SVG 画布。
 */
export function renderLayeredView({
  svg,
  model,
  clusterModel,
  expandedClusterKey = null,
  rootPhases,
  rootEnd = null,
  hasRightDestZone = false,
  x,
  invert,
  shownRange,
  plotLeft,
  plotRight,
  width,
  footerGap = 24,
  HISTORY_H = 0,
  TOP_TRIM = 0,
  EMBED_AXIS = null,
  viewportHeight = 0,
  showUndated = false,
  warp = null,
  selectedIds = new Set(),
  activeSelectedId = null,
  actions = {},
}) {
  const geo = measureLayeredView({
    model,
    clusterModel,
    expandedClusterKey,
    rootPhases,
    rootEnd,
    hasRightDestZone,
    x,
    plotLeft,
    plotRight,
    width,
    footerGap,
    HISTORY_H,
    TOP_TRIM,
    EMBED_AXIS,
    viewportHeight,
    showUndated,
  });

  hideTooltip();
  clearTimeout(runtime.reorderTimer);
  runtime.disposeHoverIntent();
  svg.classed("is-reordered", false)
    .classed("is-selected-view", false)
    .classed("is-layered-view", true)
    .attr("width", width)
    .attr("height", geo.height - TOP_TRIM)
    .attr("viewBox", `0 ${TOP_TRIM} ${width} ${geo.height - TOP_TRIM}`);
  svg.selectAll("*").remove();

  const defs = svg.append("defs");
  defs.append("marker")
    .attr("id", "layered-arrow-ext")
    .attr("viewBox", "0 0 8 8")
    .attr("refX", 6.5)
    .attr("refY", 4)
    .attr("markerWidth", 5.5)
    .attr("markerHeight", 5.5)
    .attr("orient", "auto")
    .append("path")
    .attr("d", "M1,1 L7,4 L1,7 Z")
    .attr("fill", "#6e5539");
  defs.append("marker")
    .attr("id", "layered-arrow-link")
    .attr("viewBox", "0 0 8 8")
    .attr("refX", 6.5)
    .attr("refY", 4)
    .attr("markerWidth", 5.5)
    .attr("markerHeight", 5.5)
    .attr("orient", "auto")
    .append("path")
    .attr("d", "M1,1 L7,4 L1,7 Z")
    .attr("fill", LINK_INK);

  const root = svg.append("g").attr("class", "chart-zoom layered-root");
  const gridLayer = root.append("g").attr("class", "grid-layer");
  const containerLayer = root.append("g").attr("class", "root-container-layer");
  const sleeveLayer = root.append("g").attr("class", "external-sleeves-layer");
  const wireLayer = root.append("g").attr("class", "layered-wires-layer");
  const trackLayer = root.append("g").attr("class", "layered-tracks-layer");
  const linkLayer = root.append("g").attr("class", "layered-links-layer");
  const stripLayer = root.append("g").attr("class", "root-strip layered-root-strip");
  const overlayLayer = root.append("g").attr("class", "overlay-layer").style("pointer-events", "none");

  // ── 1. 顶部防重叠年份标尺 + 背景辅助虚线（同一年内出现多个结构节点时自动补月份，杜绝重复 993）
  const rulerCandidates = [];
  const addTick = (moment, label, priority = 1, rawMoment = moment) => {
    if (!Number.isFinite(moment)) return;
    if (moment < shownRange[0] - 0.1 || moment > shownRange[1] + 0.1) return;
    rulerCandidates.push({ moment, rawMoment, px: x(moment), label, priority, customLabel: label != null });
  };
  addTick(shownRange[0], `${Math.floor(shownRange[0])}`, 3);
  for (const seg of rootPhases.segments) {
    if (seg.from > shownRange[0] + 0.5) addTick(seg.from, null, seg.boundaryKind === "rename" ? 2 : 1);
    if (seg.endAbolished) addTick(seg.to, `${Math.floor(seg.to)}`, 3);
  }
  for (const ms of geo.midSleeveLayouts) {
    if (Number.isFinite(ms.sleeve.startMoment)) addTick(ms.sleeve.startMoment, `${Math.floor(ms.sleeve.startMoment)}`, 2);
  }
  if (hasRightDestZone && Number.isFinite(rootEnd)) {
    addTick(rootEnd, `${Math.floor(rootEnd)}`, 3);
  }
  addTick(shownRange[1], hasRightDestZone ? `${Math.floor(rootEnd ?? 1082)}—${Math.floor(shownRange[1] - 1)}` : `${Math.floor(shownRange[1] - 1)}`, 3);

  // 检测同一整数年内是否有多个结构边界，若有则补精确月份（如 993.5 / 993.10）
  const yearCounts = new Map();
  for (const c of rulerCandidates) {
    if (c.customLabel) continue;
    const yr = Math.floor(c.rawMoment);
    yearCounts.set(yr, (yearCounts.get(yr) || 0) + 1);
  }
  for (const c of rulerCandidates) {
    if (c.customLabel) continue;
    const yr = Math.floor(c.rawMoment);
    if ((yearCounts.get(yr) || 0) > 1) {
      const month = Math.max(1, Math.min(12, Math.floor((c.rawMoment - yr) * 12) + 1));
      c.label = `${yr}.${month}`;
    } else {
      c.label = `${yr}`;
    }
  }

  gridLayer.append("line")
    .attr("x1", plotLeft).attr("x2", plotRight)
    .attr("y1", RULER_TOP + 10).attr("y2", RULER_TOP + 10)
    .attr("stroke", "#918069").attr("stroke-opacity", 0.35).attr("stroke-width", 0.8);

  // 按优先级先占重要年份（起点、改名、罢废、终点），再填其余年份，确保字距 >= 38px 绝不叠字
  const placedTicks = [];
  for (const cand of rulerCandidates.sort((a, b) => b.priority - a.priority || a.px - b.px)) {
    const isRightEnd = Math.abs(cand.px - plotRight) < 12;
    const isLeftStart = Math.abs(cand.px - plotLeft) < 12;
    const w = textWidth(cand.label, 9.5);
    const lx0 = isRightEnd ? cand.px - w : isLeftStart ? cand.px : cand.px - w / 2;
    const lx1 = lx0 + w;
    if (placedTicks.some((p) => lx0 < p.lx1 + 10 && lx1 > p.lx0 - 10)) continue;
    placedTicks.push({ ...cand, lx0, lx1, anchor: isRightEnd ? "end" : isLeftStart ? "start" : "middle" });
  }
  for (const tick of placedTicks) {
    gridLayer.append("line")
      .attr("x1", tick.px).attr("x2", tick.px)
      .attr("y1", RULER_TOP + 7).attr("y2", RULER_TOP + 11)
      .attr("stroke", "#756156").attr("stroke-width", 0.9);
    gridLayer.append("text")
      .attr("class", "layered-guide-year")
      .attr("x", tick.px)
      .attr("y", RULER_TOP + 4)
      .attr("text-anchor", tick.anchor)
      .attr("font-size", 9.5)
      .attr("fill", "#756156")
      .text(tick.label);
    if (tick.px > plotLeft + 10 && tick.px < plotRight - 10) {
      gridLayer.append("line")
        .attr("class", "layered-guide-line")
        .attr("x1", tick.px).attr("x2", tick.px)
        .attr("y1", geo.rootStripTop + geo.rootStripH)
        .attr("y2", geo.rootContainerBottom)
        .attr("stroke", "#918069")
        .attr("stroke-opacity", 0.16)
        .attr("stroke-width", 0.8)
        .attr("stroke-dasharray", "3 4");
    }
  }

  // ── 2. 根机构纸墨外框（把根期内全部直属轨温柔收进同一体系框内）
  const { rootStripTop, rootStripH, rootRightX, destX0, rootContainerBottom } = geo;
  containerLayer.append("rect")
    .attr("class", "layered-root-frame")
    .attr("x", plotLeft)
    .attr("y", rootStripTop)
    .attr("width", Math.max(60, rootRightX - plotLeft))
    .attr("height", Math.max(rootStripH + 20, rootContainerBottom - rootStripTop))
    .attr("rx", 3)
    .attr("fill", "rgba(227, 217, 198, 0.28)")
    .attr("stroke", "#6e4e2e")
    .attr("stroke-width", 1.3);

  // ── 3. 根机构多阶段顶带（温润浅褐底 + 深墨字，改名用朱红折角与浅朱底，罢废用朱红竖杠）
  const stripCy = rootStripTop + rootStripH / 2;
  rootPhases.segments.forEach((seg, index) => {
    const sx0 = Math.max(plotLeft, x(seg.from));
    const sx1 = Math.max(sx0 + 4, Math.min(rootRightX, x(seg.to)));
    const sw = sx1 - sx0;
    const isSelected = selectedIds.has(seg.orgId);
    const isRenamedAlt = seg.orgTitle !== clusterModel.rootTitle;
    const sg = stripLayer.append("g")
      .attr("class", `band layered-root-segment${isSelected ? " is-selected" : ""}`)
      .attr("data-entity-id", seg.orgId)
      .style("cursor", "pointer");

    sg.append("rect")
      .attr("x", sx0)
      .attr("y", rootStripTop)
      .attr("width", sw)
      .attr("height", rootStripH)
      .attr("fill", isRenamedAlt ? "#e7d2c6" : index % 2 === 0 ? "#dfd4be" : "#e6dcc8")
      .attr("stroke", isSelected ? "#a0432e" : "#6e4e2e")
      .attr("stroke-width", isSelected ? 1.8 : 0.8);

    if (index > 0 && seg.boundaryKind === "rename") {
      sg.append("path")
        .attr("d", `M${sx0},${rootStripTop + 2} L${sx0 + 6},${stripCy} L${sx0},${rootStripTop + rootStripH - 2}`)
        .attr("fill", "none")
        .attr("stroke", "#a0432e")
        .attr("stroke-width", 1.8);
    } else if (index > 0 && seg.boundaryKind === "reorganize") {
      sg.append("line")
        .attr("x1", sx0).attr("x2", sx0)
        .attr("y1", rootStripTop + 3).attr("y2", rootStripTop + rootStripH - 3)
        .attr("stroke", "#6e4e2e")
        .attr("stroke-opacity", 0.65)
        .attr("stroke-width", 1)
        .attr("stroke-dasharray", "3 2");
    }

    if (seg.endAbolished) {
      sg.append("rect")
        .attr("class", "root-abolish-cap")
        .attr("x", sx1 - 1.5)
        .attr("y", rootStripTop - 1.5)
        .attr("width", 3.5)
        .attr("height", rootStripH + 3)
        .attr("fill", "#a0432e");
    }

    const fontSize = sw >= 104 ? 13 : sw >= 72 ? 11 : 10;
    const padL = seg.boundaryKind === "rename" ? 8 : 6;
    const shown = clipLabel(seg.label, fontSize, sw - padL - 5);
    if (shown) {
      sg.append("text")
        .attr("class", "root-strip-name")
        .attr("x", sx0 + padL)
        .attr("y", stripCy + fontSize * 0.36)
        .attr("font-size", fontSize)
        .style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", isRenamedAlt ? "#7b2d1b" : "#351704")
        .style("pointer-events", "none")
        .text(shown);
    }

    const tipHtml = `<h3>${escapeHtml(seg.orgTitle)}</h3>`
      + `<div class="muted">${Math.floor(seg.from)}—${Math.floor(seg.to)}（${escapeHtml(seg.time)}）</div>`
      + `<div>${escapeHtml(seg.fullEvent)}</div>`
      + (seg.endEvent ? `<div class="tip-note">${escapeHtml(seg.endEvent.time)}：${escapeHtml(seg.endEvent.event)}</div>` : "");
    sg.on("mouseenter", (event) => showTooltip(event, tipHtml))
      .on("mousemove", (event) => showTooltip(event, tipHtml))
      .on("mouseleave", hideTooltip)
      .on("click", (event) => {
        event.stopPropagation();
        actions.selectOrg?.(seg.orgId);
      });
  });

  // ── 3b. 根机构终结承接机构贯通横带（如三司罢后职事归尚书省户部）：
  // 左侧按数据库 externalParents 真实存续起点画「沿置」预存段，右侧于终结年份无缝转为实色「承接职权」段，
  // 并以平滑弧线承接根机构罢废端及下辖分支，完全由数据驱动、零特定机构硬编码。
  if (geo.hasSuccessorBand && rootPhases.terminalExit?.to?.length && destX0 != null) {
    const destList = rootPhases.terminalExit.to;
    const primaryDest = destList[0];
    const destTitle = destList.map((d) => d.title).join("、");
    const epMeta = (model?.externalParents || []).find((ep) => ep.id === primaryDest.id);
    const epStart = epMeta?.spans?.length ? Math.min(...epMeta.spans.map((s) => s.start)) : null;
    const takeYear = Math.floor(rootPhases.terminalExit.moment);
    const sbTop = geo.successorBandTop;
    const sbH = geo.successorBandH;
    const sbCy = sbTop + sbH / 2;
    const joinX = Math.max(plotLeft + 80, rootRightX);
    const tg = stripLayer.append("g")
      .attr("class", "root-terminal-sleeve")
      .attr("data-external-id", primaryDest.id)
      .style("cursor", "pointer");

    // 左侧沿置段（若承接机构在根机构终结前已存续）
    if (epStart != null && epStart < (rootEnd ?? rootPhases.terminalExit.moment) - 2) {
      const preX0 = Math.max(plotLeft, x(epStart));
      const preW = Math.max(40, joinX - preX0);
      tg.append("rect")
        .attr("class", "terminal-successor-pre")
        .attr("x", preX0).attr("y", sbTop)
        .attr("width", preW).attr("height", sbH)
        .attr("rx", 2)
        .attr("fill", "rgba(195, 214, 198, 0.56)")
        .attr("stroke", "#5c735c")
        .attr("stroke-width", 0.9)
        .attr("stroke-dasharray", "4 2.5");
      const preTxt = clipLabel(`${destTitle}（${Math.floor(epStart)} 沿置）`, 11.5, preW - 16);
      if (preTxt) {
        tg.append("text")
          .attr("x", preX0 + preW / 2).attr("y", sbCy + 4)
          .attr("text-anchor", "middle")
          .attr("font-size", 11.5)
          .style("font-family", LEVEL_FONT_FAMILY)
          .attr("fill", "#2f4430")
          .text(preTxt);
      }
    }

    // 右侧承接实色段（与左侧沿置段在终结时刻无缝相接，向下轻托承接副条）
    const postX0 = epStart != null && epStart < (rootEnd ?? rootPhases.terminalExit.moment) - 2 ? joinX : destX0;
    const postW = Math.max(80, plotRight - postX0);
    tg.append("rect")
      .attr("class", "terminal-successor-post")
      .attr("x", postX0).attr("y", sbTop)
      .attr("width", postW).attr("height", sbH)
      .attr("rx", 2)
      .attr("fill", "rgba(176, 203, 181, 0.86)")
      .attr("stroke", "#4c6b50")
      .attr("stroke-width", 1);
    const postTxt = clipLabel(`${destTitle}（${takeYear} 承接${clusterModel.rootTitle}职权）`, 11.5, postW - 16);
    if (postTxt) {
      tg.append("text")
        .attr("x", postX0 + postW / 2).attr("y", sbCy + 4)
        .attr("text-anchor", "middle")
        .attr("font-size", 11.5)
        .style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", "#243b27")
        .text(postTxt);
    }

    // 右侧承接接应区（与根顶带同行，视觉上把根机构罢废流向稳稳接进承接机构体系下）
    const subW = Math.max(80, plotRight - destX0);
    tg.append("rect")
      .attr("x", destX0).attr("y", rootStripTop)
      .attr("width", subW).attr("height", rootStripH)
      .attr("rx", 2)
      .attr("fill", "rgba(218, 229, 217, 0.62)")
      .attr("stroke", "#5c735c")
      .attr("stroke-width", 0.9);
    const subTxt = clipLabel(
      rootPhases.terminalExit.event?.event
        ? `${takeYear} ${rootPhases.terminalExit.event.event}`
        : `${destTitle}（${takeYear} 承接职权）`,
      11,
      subW - 16,
    );
    if (subTxt) {
      tg.append("text")
        .attr("x", destX0 + 8).attr("y", stripCy + 3.8)
        .attr("font-size", 11)
        .style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", "#2f4430")
        .text(subTxt);
    }

    // 从根机构罢废端连入承接机构，并把上方承接总带与下方承接副条用细竖边连成一体
    wireLayer.append("path")
      .attr("d", `M${rootRightX + 2},${stripCy} C${(rootRightX + destX0) / 2},${stripCy} ${(rootRightX + destX0) / 2},${stripCy} ${destX0 - 2},${stripCy}`)
      .attr("fill", "none")
      .attr("stroke", "#a0432e")
      .attr("stroke-width", 1.4)
      .attr("marker-end", "url(#layered-arrow-ext)");
    wireLayer.append("path")
      .attr("d", `M${destX0},${rootStripTop} L${destX0},${sbTop + sbH}`)
      .attr("fill", "none")
      .attr("stroke", "#5c735c")
      .attr("stroke-width", 0.9)
      .attr("stroke-dasharray", "2 2");

    const succTip = `<h3>${escapeHtml(destTitle)}</h3>`
      + (epStart != null ? `<div class="muted">${Math.floor(epStart)} 年前已设，${takeYear} 年承接${escapeHtml(clusterModel.rootTitle)}职权</div>` : `<div class="muted">${takeYear} 年承接${escapeHtml(clusterModel.rootTitle)}职权</div>`)
      + (rootPhases.terminalExit.event?.event ? `<div>${escapeHtml(rootPhases.terminalExit.event.time || "")}：${escapeHtml(rootPhases.terminalExit.event.event)}</div>` : "")
      + `<div class="hint">双击查看${escapeHtml(primaryDest.title)}沿革详图</div>`;
    tg.on("mouseenter", (event) => showTooltip(event, succTip))
      .on("mousemove", (event) => showTooltip(event, succTip))
      .on("mouseleave", hideTooltip)
      .on("dblclick", (event) => {
        event.stopPropagation();
        hideTooltip();
        actions.drillToDetail?.(primaryDest.id, null, null);
      });
  }

  // ── 4. 独立外部上级套框（右侧专列，每个外部机构独立配色、独立标题带、零重叠）
  const sleeveBoxById = new Map();
  for (const entry of geo.sleeveLayouts) {
    const { sleeve, palette, x0, x1, y0, y1, headH = SLEEVE_HEAD_H, compact = false } = entry;
    sleeveBoxById.set(sleeve.id, entry);
    const sw = Math.max(60, x1 - x0);
    const sh = Math.max(24, y1 - y0);
    const sg = sleeveLayer.append("g")
      .attr("class", `external-sleeve${compact ? " is-context" : ""}`)
      .attr("data-external-id", sleeve.id)
      .style("opacity", compact ? 0.62 : null);
    sg.append("rect")
      .attr("x", x0).attr("y", y0)
      .attr("width", sw).attr("height", sh)
      .attr("rx", 3)
      .attr("fill", palette.bg);
    // 顶部标题条
    sg.append("rect")
      .attr("x", x0).attr("y", y0)
      .attr("width", sw).attr("height", headH)
      .attr("rx", 2)
      .attr("fill", palette.head);
    // 右侧敞口边框
    sg.append("path")
      .attr("d", `M${x0 + sw},${y0} H${x0} V${y0 + sh} H${x0 + sw}`)
      .attr("fill", "none")
      .attr("stroke", palette.border)
      .attr("stroke-width", compact ? 0.9 : 1.15);
    const yr = Number.isFinite(sleeve.firstMoment) ? `（${Math.floor(sleeve.firstMoment)} 承接）` : "";
    const headFont = compact ? 9.5 : 11.5;
    const headText = clipLabel(`${sleeve.title}${yr}`, headFont, sw - 14);
    if (headText) {
      sg.append("text")
        .attr("class", "external-sleeve-title")
        .attr("x", x0 + 8)
        .attr("y", y0 + headH - (compact ? 3 : 5))
        .attr("font-size", headFont)
        .style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", palette.ink)
        .text(headText)
        .append("title")
        .text(`${sleeve.title}${yr}`);
    }
  }

  // 早退中段套框（如 1005 改隶提举库务司，只画在早退条带右侧的真实空档内，绝不盖住任何活动条带）
  const midSleeveByTrack = new Map();
  for (const ms of geo.midSleeveLayouts) {
    const sw = ms.x1 - ms.x0;
    const sh = ms.y1 - ms.y0;
    for (const r of ms.rects) midSleeveByTrack.set(r.track.key, ms);
    const mg = sleeveLayer.append("g")
      .attr("class", "external-sleeve mid-sleeve")
      .attr("data-external-id", ms.sleeve.id);
    mg.append("rect")
      .attr("x", ms.x0).attr("y", ms.y0)
      .attr("width", sw).attr("height", sh)
      .attr("rx", 3)
      .attr("fill", "rgba(235, 225, 209, 0.68)")
      .attr("stroke", "#846845")
      .attr("stroke-width", 0.95);
    const textY = sh <= 32 ? ms.y0 + sh / 2 + 3.6 : ms.y0 + 14;
    const yrTxt = Number.isFinite(ms.sleeve.startMoment) ? `（${Math.floor(ms.sleeve.startMoment)} 改隶）` : "";
    mg.append("text")
      .attr("x", ms.x0 + 8).attr("y", textY)
      .attr("font-size", 10.5)
      .style("font-family", LEVEL_FONT_FAMILY)
      .attr("fill", "#4d381e")
      .text(clipLabel(`${ms.sleeve.title}${yrTxt}`, 10.5, sw - 14));
  }

  // 无右侧去向区时的行内独立外部套框（左侧旧隶属 / 右侧中途迁出，严守空档零重叠）
  const inlineSleeveByTrack = new Map();
  for (const ins of geo.inlineSleeveLayouts || []) {
    inlineSleeveByTrack.set(ins.track.key, ins);
    const sw = ins.x1 - ins.x0;
    const sh = ins.y1 - ins.y0;
    const cy = ins.y0 + sh / 2;
    const ig = sleeveLayer.append("g")
      .attr("class", `external-sleeve inline-sleeve is-${ins.side}`);
    ig.append("rect")
      .attr("x", ins.x0).attr("y", ins.y0)
      .attr("width", sw).attr("height", sh)
      .attr("rx", 3)
      .attr("fill", ins.palette.bg)
      .attr("stroke", ins.palette.border)
      .attr("stroke-width", 0.9)
      .attr("stroke-dasharray", ins.side === "left" ? "4 2.5" : null);
    const yrStr = Number.isFinite(ins.moment) ? `${Math.floor(ins.moment)} ` : "";
    const rawTxt = ins.side === "left"
      ? `原隶${ins.title}（${yrStr}转入）`
      : `${yrStr}改隶${ins.title}`;
    const reserveRight = ins.side === "right" && ins.track.kind === "single_ribbon" && ins.track.members?.[0]?.drillable
      ? textWidth(t("evolution.layered.enterDetail"), 10) + 22
      : 14;
    const shownTxt = clipLabel(rawTxt, 10.5, sw - reserveRight);
    if (shownTxt) {
      ig.append("text")
        .attr("x", ins.x0 + 8).attr("y", cy + 3.6)
        .attr("font-size", 10.5)
        .style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", ins.palette.ink)
        .text(shownTxt)
        .append("title")
        .text(rawTxt);
    }
    if (ins.side === "left") {
      const targetX = Math.max(ins.x1 + 4, x(ins.track.minStart) - 2);
      wireLayer.append("path")
        .attr("class", "layered-external-wire")
        .attr("d", `M${ins.x1},${cy} L${targetX},${cy}`)
        .attr("fill", "none")
        .attr("stroke", ins.palette.border)
        .attr("stroke-width", 1.2)
        .attr("marker-end", "url(#layered-arrow-ext)");
    } else {
      const fromX = Math.max(plotLeft + 6, ins.x0 - 20);
      wireLayer.append("path")
        .attr("class", "layered-external-wire")
        .attr("d", `M${fromX},${cy} L${ins.x0 - 2},${cy}`)
        .attr("fill", "none")
        .attr("stroke", ins.palette.border)
        .attr("stroke-width", 1.2)
        .attr("marker-end", "url(#layered-arrow-ext)");
    }
  }

  // ── 5. 辅助函数：绘制跨根右壁进入独立外部套框的平滑连线（年份标注严格落于根内空白处，绝不撞框线）
  const drawExternalWire = (fromX, fromY, toX, toY, faint = false, yearLabel = "") => {
    const midX = (fromX + toX) / 2;
    wireLayer.append("path")
      .attr("class", "layered-external-wire")
      .attr("d", `M${fromX},${fromY} C${midX},${fromY} ${midX},${toY} ${toX},${toY}`)
      .attr("fill", "none")
      .attr("stroke", "#6e5539")
      .attr("stroke-opacity", faint ? 0.3 : 0.78)
      .attr("stroke-width", faint ? 1 : 1.35)
      .attr("marker-end", "url(#layered-arrow-ext)");
    const openInside = Math.min(toX, rootRightX - 16) - fromX;
    if (yearLabel && !faint && openInside >= 96) {
      const labelX = fromX + openInside / 2;
      wireLayer.append("text")
        .attr("x", labelX).attr("y", Math.min(fromY, toY) - 4)
        .attr("text-anchor", "middle")
        .attr("font-size", 9.5)
        .attr("fill", "#756156")
        .text(yearLabel);
    }
  };

  // ── 6. 渲染各轨（第 1 层堆叠卡片 / 单机构普通条带 + 第 2 层原地展开湾）
  const renderRowsMap = new Map();

  for (const rect of geo.tracksLayout) {
    const { track, isExpanded, isCompactContext = false, destSleeveId, y, h, cy, detail } = rect;
    const isDimmedContext = expandedClusterKey != null && !isExpanded;
    const destSleeve = destSleeveId != null ? sleeveBoxById.get(destSleeveId) : null;

    if (!isExpanded && track.kind === "stacked_cluster") {
      // ── 堆叠卡片簇（>=2 机构；在展开态自动收紧为紧凑索引条以节省纵向空间）
      const cardLeft = Math.max(plotLeft + 6, x(track.minStart));
      const cardRight = Math.max(cardLeft + 96, Math.min(rootRightX - 8, x(track.maxEnd)));
      const cardW = cardRight - cardLeft;
      const cardH = isCompactContext ? Math.max(13, h - 2) : h - 6;
      const g = trackLayer.append("g")
        .attr("class", `layered-cluster-card${isDimmedContext ? " is-context" : ""}`)
        .attr("data-cluster-key", track.key)
        .attr("role", "button")
        .attr("tabindex", 0)
        .attr("aria-label", t("evolution.layered.clusterAria", { label: track.label, count: track.count }))
        .style("cursor", "pointer");

      // 背卡（展开态紧凑上下文仅留一层 1.5px 轻偏置，绝不挤碰下行）
      const backCards = isCompactContext ? [[1.8, 1.5, 0.7]] : [[5, 4.5, 0.52], [2.5, 2.2, 0.78]];
      for (const [dx, dy, opacity] of backCards) {
        g.append("rect")
          .attr("class", "cluster-back-card")
          .attr("x", cardLeft + dx).attr("y", y + dy)
          .attr("width", cardW).attr("height", cardH)
          .attr("rx", 2.5)
          .attr("fill", "#ece6d8")
          .attr("fill-opacity", opacity)
          .attr("stroke", "#b3a58f")
          .attr("stroke-width", 0.7);
      }

      // 主卡面
      g.append("rect")
        .attr("class", "cluster-front-card")
        .attr("x", cardLeft).attr("y", y)
        .attr("width", cardW).attr("height", cardH)
        .attr("rx", 2.5)
        .attr("fill", track.isSubtreeGroup ? "rgba(247, 243, 234, 0.94)" : "rgba(252, 249, 242, 0.92)")
        .attr("stroke", track.isTailOverflow ? "#918069" : "#756156")
        .attr("stroke-width", isCompactContext ? 0.8 : 1)
        .attr("stroke-dasharray", track.isTailOverflow ? "4 3" : null);

      // 内部成员存续分布微刻度（紧凑上下文省去微刻度保持干净）
      if (!isCompactContext) {
        for (const m of track.members) {
          const mx0 = Math.max(cardLeft + 3, x(m.start));
          const mx1 = Math.min(cardRight - 3, x(m.end));
          if (mx1 - mx0 > 2) {
            g.append("line")
              .attr("x1", mx0).attr("x2", mx1)
              .attr("y1", y + cardH - 3.5).attr("y2", y + cardH - 3.5)
              .attr("stroke", "#918069").attr("stroke-opacity", 0.32).attr("stroke-width", 1.2);
          }
        }
      }

      // 展开胶囊：无右侧外部套框时放卡内右侧；有右侧外部套框时在右侧套框续带末端放主按钮（左侧卡同样整卡可点）
      const badgeText = `×${track.count} ▸`;
      const badgeFont = isCompactContext ? 9.5 : 11;
      const badgeW = Math.max(isCompactContext ? 36 : 44, textWidth(badgeText, badgeFont) + (isCompactContext ? 10 : 14));
      const badgeH = isCompactContext ? Math.min(13, cardH - 1) : 19;
      const drawPill = (host, px, py) => {
        const pill = host.append("g").attr("class", "cluster-expand-pill");
        pill.append("rect")
          .attr("x", px).attr("y", py)
          .attr("width", badgeW).attr("height", badgeH)
          .attr("rx", badgeH / 2)
          .attr("fill", "#8c3d28");
        pill.append("text")
          .attr("x", px + badgeW / 2).attr("y", py + badgeH / 2 + badgeFont * 0.34)
          .attr("text-anchor", "middle")
          .attr("font-size", badgeFont)
          .style("font-family", LEVEL_FONT_FAMILY)
          .attr("fill", "#fbf8f1")
          .text(badgeText);
      };

      const leftBadgeReserved = destSleeve ? 10 : badgeW + 12;
      if (!destSleeve) drawPill(g, Math.max(cardLeft + 6, cardRight - badgeW - 5), y + (cardH - badgeH) / 2);

      // 卡面主标题 + 成员预览
      const titleFont = isCompactContext ? 10 : 12.5;
      const previewFont = isCompactContext ? 9 : 10.5;
      const titleRoom = cardW - leftBadgeReserved - 12;
      const titleShown = clipLabel(track.label, titleFont, titleRoom);
      if (titleShown) {
        g.append("text")
          .attr("class", "cluster-title")
          .attr("x", cardLeft + 8)
          .attr("y", y + cardH / 2 + titleFont * 0.34)
          .attr("font-size", titleFont)
          .style("font-family", LEVEL_FONT_FAMILY)
          .attr("fill", "#351704")
          .text(titleShown);
        const usedW = textWidth(titleShown, titleFont) + 12;
        const previewRoom = titleRoom - usedW;
        if (previewRoom > 48 && track.previewNames.length) {
          const previewFull = `· ${track.previewNames.join("、")}${track.count > track.previewNames.length ? " 等" : ""}`;
          const previewShown = clipLabel(previewFull, previewFont, previewRoom);
          if (previewShown) {
            g.append("text")
              .attr("class", "cluster-preview")
              .attr("x", cardLeft + 8 + usedW)
              .attr("y", y + cardH / 2 + previewFont * 0.34)
              .attr("font-size", previewFont)
              .attr("fill", "#756156")
              .text(previewShown);
          }
        }
      }

      // 若有右侧独立外部套框：画平滑出根连线 + 套框内续带（含 ×N ▸ 展开胶囊）
      if (destSleeve) {
        const contX0 = destSleeve.x0 + 8;
        const contX1 = destSleeve.x1 - 8;
        const contW = Math.max(60, contX1 - contX0);
        const contH = isCompactContext ? Math.max(12, cardH - 1) : cardH - 3;
        const contY = y + (cardH - contH) / 2;
        const wireY = y + cardH / 2;
        const midBox = midSleeveByTrack.get(track.key);
        const m0 = track.finalStageMoment ?? track.transitionMoments.at(-1);
        const yrHint = Number.isFinite(m0) ? `${Math.floor(m0)}` : "";
        if (midBox) {
          drawExternalWire(cardRight, wireY, midBox.x0 - 2, wireY, isDimmedContext);
          drawExternalWire(midBox.x1, wireY, contX0 - 2, contY + contH / 2, isDimmedContext);
        } else {
          drawExternalWire(cardRight, wireY, contX0 - 2, contY + contH / 2, isDimmedContext, yrHint);
        }
        g.append("rect")
          .attr("class", "cluster-dest-continuation")
          .attr("x", contX0).attr("y", contY)
          .attr("width", contW).attr("height", contH)
          .attr("rx", 2.5)
          .attr("fill", "rgba(255, 253, 248, 0.9)")
          .attr("stroke", destSleeve.palette.border)
          .attr("stroke-width", isCompactContext ? 0.75 : 0.9);
        const destTitleList = (track.finalStageTitles?.length ? track.finalStageTitles : [destSleeve.sleeve.title]).join("、");
        const contFont = isCompactContext ? 9.5 : 11;
        const contTxt = clipLabel(
          `${yrHint ? `${yrHint} ` : ""}改隶${destTitleList}（${track.count} 机构）`,
          contFont,
          contW - badgeW - 16,
        );
        if (contTxt) {
          g.append("text")
            .attr("x", contX0 + 7).attr("y", contY + contH / 2 + contFont * 0.34)
            .attr("font-size", contFont)
            .style("font-family", LEVEL_FONT_FAMILY)
            .attr("fill", destSleeve.palette.ink)
            .text(contTxt);
        }
        drawPill(g, Math.max(contX0 + 4, contX1 - badgeW - 4), contY + (contH - badgeH) / 2);
      }

      const tipHtml = `<h3>${escapeHtml(track.label)}（${track.count} 个机构）</h3>`
        + `<div class="muted">${Math.floor(track.minStart)}—${Math.floor(track.maxEnd)}${track.undatedMembers.length ? ` · 另含未定年 ${track.undatedMembers.length} 个` : ""}</div>`
        + `<div>${escapeHtml(track.members.slice(0, 10).map((m) => m.title).join("、"))}${track.count > 10 ? "……" : ""}</div>`
        + `<div class="hint">${escapeHtml(t("evolution.layered.clickToExpand"))}</div>`;
      const activate = (event) => {
        event.stopPropagation();
        event.preventDefault();
        hideTooltip();
        actions.expandCluster?.(track.key);
      };
      g.on("mouseenter", (event) => showTooltip(event, tipHtml))
        .on("mousemove", (event) => showTooltip(event, tipHtml))
        .on("mouseleave", hideTooltip)
        .on("click", activate)
        .on("keydown", (event) => { if (event.key === "Enter" || event.key === " ") activate(event); });
      continue;
    }

    if (!isExpanded && track.kind === "single_ribbon") {
      // ── 单机构普通条带（绝不画堆叠卡片或 ×1 胶囊）
      const member = track.members[0];
      const org = member.org;
      const isSelected = selectedIds.has(org.id);
      const g = trackLayer.append("g")
        .attr("class", `band layered-single-ribbon${isSelected ? " is-selected" : ""}${isDimmedContext ? " is-context" : ""}`)
        .attr("data-entity-id", org.id)
        .style("cursor", "pointer");

      const { firstX0, lastX1, bestSeg } = drawExistenceIntervals(g, defs, org, x, y + (isCompactContext ? 1 : 2), Math.max(12, h - (isCompactContext ? 2 : 4)), "single", {
        selected: isSelected,
        clampLeft: plotLeft + 6,
        clampRight: rootRightX - 8,
      });
      renderRowsMap.set(org.id, { y, y0: y, y1: y + h });

      if (permanentlyAbolished(model, org) && Number.isFinite(lastX1)) {
        g.append("rect")
          .attr("class", "abolish-end")
          .attr("x", lastX1 - 1.5).attr("y", y)
          .attr("width", 3.5).attr("height", h)
          .attr("fill", "#a0432e");
      }

      const singleFont = isCompactContext ? 9.5 : 12;
      const labelSeg = bestSeg || { x0: firstX0, x1: lastX1, w: Math.max(0, lastX1 - firstX0) };
      const labelInside = clipLabel(org.title, singleFont, labelSeg.w - 12);
      if (labelInside) {
        g.append("text")
          .attr("class", "band-label")
          .attr("x", labelSeg.x0 + 6)
          .attr("y", cy + singleFont * 0.34)
          .attr("font-size", singleFont)
          .style("font-family", LEVEL_FONT_FAMILY)
          .attr("fill", "#351704")
          .text(labelInside);
      } else if (Number.isFinite(labelSeg.x1)) {
        const stopX = midSleeveByTrack.get(track.key)?.x0 ?? inlineSleeveByTrack.get(track.key)?.x0 ?? rootRightX;
        const outsideText = clipLabel(org.title, singleFont, stopX - labelSeg.x1 - 8);
        if (outsideText) {
          g.append("text")
            .attr("class", "band-label")
            .attr("x", labelSeg.x1 + 5)
            .attr("y", cy + singleFont * 0.34)
            .attr("font-size", singleFont)
            .style("font-family", LEVEL_FONT_FAMILY)
            .attr("fill", "#351704")
            .text(outsideText);
        }
      }

      // 绘制「进入详图 ↗」辅助按钮（展开态紧凑上下文隐藏冗余按钮，仍支持点击与双击进详图）
      const drawDrillPill = (host, px, py) => {
        const drillLabel = t("evolution.layered.enterDetail");
        const dw = textWidth(drillLabel, 10) + 12;
        const btn = host.append("g")
          .attr("class", "layered-drill-btn")
          .attr("role", "button")
          .attr("tabindex", 0)
          .style("cursor", "pointer")
          .on("click", (event) => {
            event.stopPropagation();
            hideTooltip();
            actions.drillToDetail?.(org.id, null, null);
          })
          .on("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              event.stopPropagation();
              actions.drillToDetail?.(org.id, null, null);
            }
          });
        btn.append("rect")
          .attr("x", px).attr("y", py - 8.5)
          .attr("width", dw).attr("height", 17)
          .attr("rx", 8.5)
          .attr("fill", "#fbf8f1")
          .attr("stroke", "#918069")
          .attr("stroke-width", 0.85);
        btn.append("text")
          .attr("x", px + dw / 2).attr("y", py + 3.4)
          .attr("text-anchor", "middle")
          .attr("font-size", 10)
          .attr("fill", "#563905")
          .text(drillLabel);
        return dw;
      };

      if (destSleeve && Number.isFinite(lastX1)) {
        const contX0 = destSleeve.x0 + 8;
        const contX1 = destSleeve.x1 - 8;
        const contW = Math.max(60, contX1 - contX0);
        const contH = Math.max(12, h - (isCompactContext ? 2 : 4));
        const contY = y + (h - contH) / 2;
        const midBox = midSleeveByTrack.get(track.key);
        const m0 = track.finalStageMoment ?? track.transitionMoments.at(-1);
        const yrHint = Number.isFinite(m0) ? `${Math.floor(m0)}` : "";
        if (midBox) {
          drawExternalWire(lastX1, cy, midBox.x0 - 2, cy, isDimmedContext);
          drawExternalWire(midBox.x1, cy, contX0 - 2, cy, isDimmedContext);
        } else {
          drawExternalWire(lastX1, cy, contX0 - 2, cy, isDimmedContext, yrHint);
        }
        g.append("rect")
          .attr("x", contX0).attr("y", contY)
          .attr("width", contW).attr("height", contH)
          .attr("rx", 2)
          .attr("fill", "rgba(255, 253, 248, 0.9)")
          .attr("stroke", destSleeve.palette.border)
          .attr("stroke-width", isCompactContext ? 0.7 : 0.85);
        const showSingleDrill = !isCompactContext && member.drillable;
        const drillW = showSingleDrill ? textWidth(t("evolution.layered.enterDetail"), 10) + 18 : 6;
        const destTitleList = (track.finalStageTitles?.length ? track.finalStageTitles : [destSleeve.sleeve.title]).join("、");
        const destFont = isCompactContext ? 9.5 : 10.5;
        const destTxt = clipLabel(
          `${org.title}（${yrHint ? `${yrHint} 改隶` : "改隶"}${destTitleList}）`,
          destFont,
          contW - drillW - 10,
        );
        if (destTxt) {
          g.append("text")
            .attr("x", contX0 + 7).attr("y", cy + destFont * 0.34)
            .attr("font-size", destFont)
            .style("font-family", LEVEL_FONT_FAMILY)
            .attr("fill", destSleeve.palette.ink)
            .text(destTxt);
        }
        if (showSingleDrill) {
          const dw = textWidth(t("evolution.layered.enterDetail"), 10) + 12;
          drawDrillPill(g, Math.max(contX0 + 4, contX1 - dw - 4), cy);
        }
      } else if (!isCompactContext && member.drillable && Number.isFinite(lastX1)) {
        const dw = textWidth(t("evolution.layered.enterDetail"), 10) + 12;
        const inlineRight = inlineSleeveByTrack.get(track.key);
        if (inlineRight?.side === "right" && inlineRight.x1 - inlineRight.x0 >= dw + 16) {
          drawDrillPill(g, inlineRight.x1 - dw - 4, cy);
        } else {
          const rightStop = midSleeveByTrack.get(track.key)?.x0 ?? rootRightX;
          const insideX = lastX1 - dw - 5;
          const afterX = lastX1 + 8;
          if (afterX + dw <= rightStop - 8) drawDrillPill(g, afterX, cy);
          else if (insideX > firstX0 + textWidth(org.title, 12) + 14) drawDrillPill(g, insideX, cy);
        }
      }

      g.on("mouseenter", (event) => {
        const span = org.intervals[0];
        if (span) showTooltip(event, bandHtml(model, { org, interval: span }, span.start));
      }).on("mousemove", (event) => {
        const m = invert(d3.pointer(event, root.node())[0]);
        const span = org.intervals.find((s) => s.start <= m + EPS && m < s.end - EPS) || org.intervals[0];
        if (span) showTooltip(event, bandHtml(model, { org, interval: span }, m));
      }).on("mouseleave", hideTooltip)
        .on("click", (event) => {
          event.stopPropagation();
          actions.selectOrg?.(org.id, { toggle: event.shiftKey });
        })
        .on("dblclick", (event) => {
          event.stopPropagation();
          hideTooltip();
          actions.drillToDetail?.(org.id, null, null);
        });
      continue;
    }

    // ── 第 2 层：原地一次展开湾（零二次折叠！严格收在根外框内，不越界不裁按钮）
    const bayX0 = plotLeft + 3;
    const bayX1 = hasRightDestZone ? rootRightX - 3 : plotRight - 2;
    const bayW = Math.max(160, bayX1 - bayX0);
    const bay = trackLayer.append("g")
      .attr("class", "layered-expanded-bay")
      .attr("data-cluster-key", track.key);

    bay.append("rect")
      .attr("class", "expanded-bay-bg")
      .attr("x", bayX0).attr("y", y)
      .attr("width", bayW).attr("height", h)
      .attr("rx", 4)
      .attr("fill", "rgba(253, 250, 244, 0.96)")
      .attr("stroke", "#8c3d28")
      .attr("stroke-opacity", 0.55)
      .attr("stroke-width", 1.15);
    bay.append("rect")
      .attr("x", bayX0).attr("y", y)
      .attr("width", 3.5).attr("height", h)
      .attr("rx", 2)
      .attr("fill", "#a0432e");

    const bayHeaderH = rect.headerH ?? 24;
    const memberFont = rect.fontSize ?? 11;
    bay.append("line")
      .attr("x1", bayX0 + 4).attr("x2", bayX1)
      .attr("y1", y + bayHeaderH).attr("y2", y + bayHeaderH)
      .attr("stroke", "#918069").attr("stroke-opacity", 0.35).attr("stroke-width", 0.8);

    const bayTitle = `${track.label}（共 ${track.count} 个机构）`;
    bay.append("text")
      .attr("class", "expanded-bay-title")
      .attr("x", bayX0 + 12).attr("y", y + bayHeaderH / 2 + 4.2)
      .attr("font-size", 12)
      .style("font-family", LEVEL_FONT_FAMILY)
      .attr("fill", "#351704")
      .text(bayTitle);

    if (warp?.activeSpan) {
      const [ws, we] = warp.activeSpan;
      const warpTag = t("evolution.layered.activeWarpTag", { from: Math.floor(ws), to: Math.floor(we) });
      const wx = bayX0 + 18 + textWidth(bayTitle, 12);
      if (wx + textWidth(warpTag, 9.5) < bayX1 - 96) {
        bay.append("text").attr("x", wx).attr("y", y + bayHeaderH / 2 + 3.6).attr("font-size", 9.5).attr("fill", "#756156").text(warpTag);
      }
    }

    const collapseTxt = t("evolution.layered.collapseCluster", { count: track.count });
    const cw = textWidth(collapseTxt, 10) + 14;
    const cx = bayX1 - cw - 7;
    const collapseH = Math.min(18, bayHeaderH - 4);
    const collapseBtn = bay.append("g")
      .attr("class", "expanded-bay-collapse")
      .attr("role", "button")
      .attr("tabindex", 0)
      .style("cursor", "pointer")
      .on("click", (event) => {
        event.stopPropagation();
        hideTooltip();
        actions.collapseCluster?.();
      })
      .on("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
          actions.collapseCluster?.();
        }
      });
    collapseBtn.append("rect").attr("x", cx).attr("y", y + (bayHeaderH - collapseH) / 2).attr("width", cw).attr("height", collapseH).attr("rx", collapseH / 2).attr("fill", "#8c3d28");
    collapseBtn.append("text").attr("x", cx + cw / 2).attr("y", y + bayHeaderH / 2 + 3.4).attr("text-anchor", "middle").attr("font-size", 10).style("font-family", LEVEL_FONT_FAMILY).attr("fill", "#fbf8f1").text(collapseTxt);

    // 仅隶属本根的簇展开时，在右侧去向空档给出轻量说明卡（与外部去向区视觉平衡）
    if (track.isRootOnly && hasRightDestZone && destX0 != null && h >= 120) {
      const noteW = Math.max(100, plotRight - destX0);
      const noteH = 74;
      const noteY = y + Math.min(80, Math.max(12, (h - noteH) / 3));
      const ng = bay.append("g").attr("class", "expanded-right-note");
      ng.append("rect")
        .attr("x", destX0).attr("y", noteY)
        .attr("width", noteW).attr("height", noteH)
        .attr("rx", 4)
        .attr("fill", "rgba(245, 240, 230, 0.72)")
        .attr("stroke", "#c4b69f")
        .attr("stroke-dasharray", "4 3")
        .attr("stroke-width", 0.9);
      ng.append("text")
        .attr("x", destX0 + noteW / 2).attr("y", noteY + 26)
        .attr("text-anchor", "middle").attr("font-size", 11.5)
        .style("font-family", LEVEL_FONT_FAMILY).attr("fill", "#6e4e2e")
        .text(clipLabel(`${Math.floor(rootEnd ?? 1082)} 改制前均属${clusterModel.rootTitle}`, 11.5, noteW - 18));
      ng.append("text")
        .attr("x", destX0 + noteW / 2).attr("y", noteY + 46)
        .attr("text-anchor", "middle").attr("font-size", 10)
        .attr("fill", "#756156")
        .text(clipLabel(`左侧 ${track.count} 个机构无后续独立外部去向`, 10, noteW - 18));
      ng.append("text")
        .attr("x", destX0 + noteW / 2).attr("y", noteY + 62)
        .attr("text-anchor", "middle").attr("font-size", 9.5)
        .attr("fill", "#918069")
        .text(clipLabel("单击看侧栏详情 · 双击任意条带进第 3 层详图", 9.5, noteW - 18));
    }

    // 演变链组底带与蓝灰括弧
    for (const group of detail.chainGroups) {
      const gy0 = y + group.top - 2;
      const gy1 = y + group.bottom + 2;
      bay.append("rect")
        .attr("class", "expanded-chain-band")
        .attr("x", bayX0 + 8).attr("y", gy0)
        .attr("width", bayW - 16).attr("height", gy1 - gy0)
        .attr("rx", 2)
        .attr("fill", "rgba(59, 91, 120, 0.045)")
        .attr("stroke", "rgba(59, 91, 120, 0.2)")
        .attr("stroke-width", 0.7);
      bay.append("path")
        .attr("d", `M${bayX0 + 11},${gy0 + 2} H${bayX0 + 8} V${gy1 - 2} H${bayX0 + 11}`)
        .attr("fill", "none")
        .attr("stroke", LINK_INK)
        .attr("stroke-width", 1.2);
    }

    // 记录每个成员实际绘制边界，供演变连线精准落点
    const drawnItemBounds = new Map();
    const innerLeft = bayX0 + 12;
    const innerRight = bayX1 - 8;

    // 全部展开成员（零二次折叠！）
    for (const row of detail.rows) {
      const ry = y + row.y;
      for (let itemIdx = 0; itemIdx < row.items.length; itemIdx += 1) {
        const item = row.items[itemIdx];
        const nextItem = row.items[itemIdx + 1] || null;
        const org = item.org;
        const isSelected = selectedIds.has(org.id);
        const mg = bay.append("g")
          .attr("class", `band layered-member-bar${isSelected ? " is-selected" : ""}`)
          .attr("data-entity-id", org.id)
          .style("cursor", "pointer");

        const { firstX0, lastX1, bestSeg } = drawExistenceIntervals(mg, defs, org, x, ry + 1, row.h - 2, `exp-${track.key}`, {
          selected: isSelected,
          fill: isSelected ? "rgba(160, 67, 46, 0.16)" : "rgba(145, 128, 105, 0.18)",
          stroke: isSelected ? "#a0432e" : "rgba(117, 97, 86, 0.72)",
          clampLeft: innerLeft,
          clampRight: innerRight,
        });
        renderRowsMap.set(org.id, { y: ry, y0: ry, y1: ry + row.h });
        drawnItemBounds.set(org.id, { x0: firstX0, x1: lastX1, cy: ry + row.h / 2 });

        if (permanentlyAbolished(model, org) && Number.isFinite(lastX1)) {
          mg.append("rect")
            .attr("class", "abolish-end")
            .attr("x", lastX1 - 1.5).attr("y", ry - 0.5)
            .attr("width", 3.5).attr("height", row.h + 1)
            .attr("fill", "#a0432e");
        }

        const memberCy = ry + row.h / 2;
        const labelSeg = bestSeg || { x0: firstX0, x1: lastX1, w: Math.max(0, lastX1 - firstX0) };
        const rightBound = nextItem ? Math.max(innerLeft, Math.min(innerRight, x(nextItem.start)) - 6) : innerRight;
        const insideTitle = clipLabel(org.title, memberFont, labelSeg.w - 8);
        let labelRightX = lastX1;
        if (insideTitle) {
          mg.append("text")
            .attr("class", "band-label")
            .attr("x", labelSeg.x0 + 5).attr("y", memberCy + memberFont * 0.34)
            .attr("font-size", memberFont)
            .style("font-family", LEVEL_FONT_FAMILY)
            .attr("fill", "#351704")
            .text(insideTitle);
          labelRightX = Math.max(lastX1, labelSeg.x0 + 5 + textWidth(insideTitle, memberFont));
        } else if (Number.isFinite(labelSeg.x1)) {
          const outFont = Math.max(9.5, memberFont - 0.5);
          const outRoom = rightBound - labelSeg.x1 - 6;
          const outTitle = clipLabel(org.title, outFont, outRoom);
          if (outTitle) {
            mg.append("text")
              .attr("class", "band-label")
              .attr("x", labelSeg.x1 + 4).attr("y", memberCy + outFont * 0.34)
              .attr("font-size", outFont)
              .style("font-family", LEVEL_FONT_FAMILY)
              .attr("fill", "#351704")
              .text(outTitle);
            labelRightX = Math.max(lastX1, labelSeg.x1 + 4 + textWidth(outTitle, outFont));
          }
        }

        if (track.isTailOverflow && item.trail?.length && Number.isFinite(lastX1)) {
          const destStr = `→ ${item.trail.map((s) => s.parentTitle).join(" → ")}`;
          const roomAfter = rightBound - labelRightX - 72;
          const shownDest = clipLabel(destStr, 10, roomAfter);
          if (shownDest) {
            mg.append("text")
              .attr("class", "tail-member-dest")
              .attr("x", labelRightX + 6).attr("y", memberCy + 3.5)
              .attr("font-size", 10).attr("fill", ON_BAND.dest).text(shownDest);
          }
        }

        // 「进入详图 ↗」徽标：仅对复杂机构（highlightDrill）或当前选中机构常驻显示，且绝不盖住文字
        const showDrillBtn = Boolean(item.highlightDrill || isSelected);
        const drillTxt = t("evolution.layered.enterDetail");
        const dw = textWidth(drillTxt, 9.5) + 10;
        const appendMemberDrill = (host, px, py) => {
          const btn = host.append("g")
            .attr("class", "layered-drill-btn")
            .attr("data-drill-id", org.id)
            .attr("role", "button")
            .attr("tabindex", 0)
            .style("cursor", "pointer")
            .on("click", (event) => {
              event.stopPropagation();
              hideTooltip();
              actions.drillToDetail?.(org.id, track.key, `${track.label}（×${track.count}）`);
            })
            .on("keydown", (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                event.stopPropagation();
                actions.drillToDetail?.(org.id, track.key, `${track.label}（×${track.count}）`);
              }
            });
          const pillH = Math.min(14, Math.max(11, row.h - 2));
          btn.append("rect")
            .attr("x", px).attr("y", py - pillH / 2)
            .attr("width", dw).attr("height", pillH)
            .attr("rx", pillH / 2)
            .attr("fill", isSelected ? "#a0432e" : "#fbf8f1")
            .attr("stroke", isSelected ? "#a0432e" : "#918069")
            .attr("stroke-width", 0.8);
          btn.append("text")
            .attr("x", px + dw / 2).attr("y", py + 3)
            .attr("text-anchor", "middle")
            .attr("font-size", 9)
            .attr("fill", isSelected ? "#fbf8f1" : "#563905")
            .text(drillTxt);
        };

        if (destSleeve && row.items.length === 1 && Number.isFinite(lastX1)) {
          const contX0 = destSleeve.x0 + 8;
          const contX1 = destSleeve.x1 - 8;
          const contW = Math.max(60, contX1 - contX0);
          drawExternalWire(lastX1, memberCy, contX0 - 2, memberCy, false);
          mg.append("rect")
            .attr("x", contX0).attr("y", ry + 2)
            .attr("width", contW).attr("height", row.h - 4)
            .attr("rx", 2)
            .attr("fill", "rgba(255, 253, 248, 0.9)")
            .attr("stroke", destSleeve.palette.border)
            .attr("stroke-width", 0.8);
          const mStep = item.trail?.at(-1);
          const contLabel = clipLabel(
            `${org.title}（${Number.isFinite(mStep?.start) ? `${Math.floor(mStep.start)} ` : ""}改隶${destSleeve.sleeve.title}）`,
            10.5,
            contW - (showDrillBtn ? dw + 16 : 12),
          );
          if (contLabel) {
            mg.append("text")
              .attr("x", contX0 + 7).attr("y", memberCy + 3.5)
              .attr("font-size", 10.5).style("font-family", LEVEL_FONT_FAMILY)
              .attr("fill", destSleeve.palette.ink).text(contLabel);
          }
          if (showDrillBtn) appendMemberDrill(mg, Math.max(contX0 + 4, contX1 - dw - 4), memberCy);
        } else if (showDrillBtn && Number.isFinite(lastX1)) {
          const afterLabelX = labelRightX + 8;
          const insideRightX = labelSeg.x1 - dw - 4;
          const insideTitleEnd = labelSeg.x0 + 6 + textWidth(insideTitle || "", 11.5) + 8;
          if (insideTitle && insideRightX >= insideTitleEnd) {
            appendMemberDrill(mg, insideRightX, memberCy);
          } else if (afterLabelX + dw <= rightBound) {
            appendMemberDrill(mg, afterLabelX, memberCy);
          }
        }

        mg.on("mouseenter", (event) => {
          const span = org.intervals[0];
          if (span) showTooltip(event, bandHtml(model, { org, interval: span }, span.start));
        }).on("mousemove", (event) => {
          const m = invert(d3.pointer(event, root.node())[0]);
          const span = org.intervals.find((s) => s.start <= m + EPS && m < s.end - EPS) || org.intervals[0];
          if (span) showTooltip(event, bandHtml(model, { org, interval: span }, m));
        }).on("mouseleave", hideTooltip)
          .on("click", (event) => {
            event.stopPropagation();
            actions.selectOrg?.(org.id, { toggle: event.shiftKey });
          })
          .on("dblclick", (event) => {
            event.stopPropagation();
            hideTooltip();
            actions.drillToDetail?.(org.id, track.key, `${track.label}（×${track.count}）`);
          });
      }
    }

    // 簇内演变连线（合/分/改）：同行首尾相接直接画在交界处，跨行合/分去重避让徽标不重叠
    const KIND_BADGE = { merge: "合", incorporate: "合", split: "分", rename: "改", reorganize: "改" };
    const placedBadges = [];
    for (const link of detail.internalLinks) {
      const a = drawnItemBounds.get(link.source) || detail.itemPosById.get(link.source);
      const b = drawnItemBounds.get(link.target) || detail.itemPosById.get(link.target);
      if (!a || !b) continue;
      const ay = drawnItemBounds.has(link.source) ? a.cy : y + a.cy;
      const by = drawnItemBounds.has(link.target) ? b.cy : y + b.cy;
      const lx = Math.max(innerLeft, Math.min(innerRight, Number.isFinite(link.moment) ? x(link.moment) : Math.min(a.x1, b.x0)));
      const lg = linkLayer.append("g").attr("class", "layered-internal-link");
      let badgeX = lx;
      let badgeY = (ay + by) / 2;
      if (Math.abs(ay - by) < 1) {
        const seamX = Math.abs(b.x0 - a.x1) < 6 ? b.x0 : (a.x1 + b.x0) / 2;
        badgeX = seamX;
        badgeY = ay;
        if (b.x0 - a.x1 > 4) {
          lg.append("line")
            .attr("x1", a.x1).attr("x2", b.x0 - 2)
            .attr("y1", ay).attr("y2", by)
            .attr("stroke", LINK_INK).attr("stroke-width", 1.3)
            .attr("marker-end", "url(#layered-arrow-link)");
        }
      } else {
        const bend = Math.min(16, Math.max(8, Math.abs(by - ay) * 0.25));
        lg.append("path")
          .attr("d", `M${lx},${ay} C${lx + bend},${ay} ${lx - bend},${by} ${lx},${by}`)
          .attr("fill", "none")
          .attr("stroke", LINK_INK)
          .attr("stroke-width", 1.25)
          .attr("stroke-dasharray", link.inferredTime ? "3 2" : null)
          .attr("marker-end", "url(#layered-arrow-link)");
      }
      const badge = KIND_BADGE[link.kind];
      if (badge) {
        const clash = placedBadges.some((p) => Math.hypot(p.x - badgeX, p.y - badgeY) < 13);
        if (!clash) {
          placedBadges.push({ x: badgeX, y: badgeY });
          lg.append("circle").attr("cx", badgeX).attr("cy", badgeY).attr("r", 6.2).attr("fill", LINK_INK);
          lg.append("text").attr("x", badgeX).attr("y", badgeY + 3.1).attr("text-anchor", "middle")
            .attr("font-size", 8.8).attr("fill", "#f5f3ec").text(badge);
        }
      }
    }

    // 簇内未定年机构虚线卡区
    if (detail.undatedMembers.length) {
      const uy = y + h - 32;
      bay.append("line")
        .attr("x1", bayX0 + 10).attr("x2", bayX1 - 10)
        .attr("y1", uy - 4).attr("y2", uy - 4)
        .attr("stroke", "#918069").attr("stroke-opacity", 0.35).attr("stroke-dasharray", "3 3");
      let ux = bayX0 + 12;
      const head = t("evolution.layered.undatedPrefix");
      bay.append("text").attr("x", ux).attr("y", uy + 15).attr("font-size", 10.5).attr("fill", "#756156").text(head);
      ux += textWidth(head, 10.5) + 8;
      for (const uOrg of detail.undatedMembers) {
        const uw = textWidth(uOrg.title, 11) + 16;
        if (ux + uw > bayX1 - 10) break;
        const ug = bay.append("g")
          .attr("class", `band undated-card${selectedIds.has(uOrg.id) ? " is-selected" : ""}`)
          .attr("data-entity-id", uOrg.id)
          .style("cursor", "pointer")
          .on("click", (event) => { event.stopPropagation(); actions.selectOrg?.(uOrg.id); });
        ug.append("rect")
          .attr("x", ux).attr("y", uy + 1).attr("width", uw).attr("height", 20).attr("rx", 2)
          .attr("fill", "rgba(145, 128, 105, 0.06)").attr("stroke", "#918069").attr("stroke-width", 0.8).attr("stroke-dasharray", "3 2");
        ug.append("text")
          .attr("x", ux + uw / 2).attr("y", uy + 14.5).attr("text-anchor", "middle")
          .attr("font-size", 11).style("font-family", LEVEL_FONT_FAMILY).attr("fill", "#563905").text(uOrg.title);
        ux += uw + 6;
      }
    }
  }

  // ── 7. 根内未定年机构（展开时以虚线卡片列出）
  if (geo.undatedCells.length) {
    const ug = trackLayer.append("g").attr("class", "undated-institution-list layered-undated-section");
    ug.append("text")
      .attr("x", plotLeft + 8).attr("y", geo.undatedTop + 12)
      .attr("font-size", 11).attr("fill", "#756156")
      .text(t("evolution.layered.undatedSectionTitle", { count: geo.undatedCells.length }));
    for (const cell of geo.undatedCells) {
      const isSelected = selectedIds.has(cell.org.id);
      const card = ug.append("g")
        .attr("class", `band undated-card${isSelected ? " is-selected" : ""}`)
        .attr("data-entity-id", cell.org.id)
        .attr("role", "button")
        .attr("tabindex", 0)
        .style("cursor", "pointer")
        .on("click", (event) => { event.stopPropagation(); actions.selectOrg?.(cell.org.id, { toggle: event.shiftKey }); })
        .on("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); actions.selectOrg?.(cell.org.id); } });
      card.append("rect")
        .attr("x", cell.x).attr("y", cell.y)
        .attr("width", cell.w).attr("height", cell.h)
        .attr("rx", 2)
        .attr("fill", "rgba(145, 128, 105, 0.06)")
        .attr("stroke", isSelected ? "#a0432e" : "#918069")
        .attr("stroke-width", isSelected ? 1.4 : 0.85)
        .attr("stroke-dasharray", "3 2.5");
      card.append("text")
        .attr("x", cell.x + cell.w / 2).attr("y", cell.y + cell.h / 2 + 4)
        .attr("text-anchor", "middle")
        .attr("font-size", 11.5)
        .style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", "#351704")
        .text(cell.org.title);
    }
  }

  // ── 8. 独立页底部历史时间轴
  const historyHost = svg.append("g").attr("class", "history-host");
  const paintHistory = (yearScale, h0, h1) => {
    if (!runtime.HISTORY.svg || EMBED_AXIS) return;
    historyHost.selectAll("*").remove();
    const H = HISTORY_GEOMETRY;
    const hist = document.importNode(new DOMParser().parseFromString(runtime.HISTORY.svg, "image/svg+xml").documentElement, true);
    const x0 = yearScale(h0);
    const x1 = yearScale(h1);
    const sx = (xo) => (xo <= H.startX ? x0 - (H.startX - xo) : xo >= H.endX ? x1 + Math.min(8.45, xo - H.endX) : x0 + (xo - H.startX) / (H.endX - H.startX) * (x1 - x0));
    for (const e of hist.querySelectorAll("line,rect,text")) {
      const tr = e.getAttribute("transform")?.match(/translate\(([-.\d]+)/);
      const ox = e.tagName === "line" ? Math.max(+e.getAttribute("x1"), +e.getAttribute("x2")) : tr ? +tr[1] : +(e.getAttribute("x") ?? 999);
      if (ox < 190) { e.style.display = "none"; continue; }
      for (const attr of ["x1", "x2"]) if (e.hasAttribute(attr)) e.setAttribute(attr, sx(+e.getAttribute(attr)));
      if (e.tagName === "rect" && e.hasAttribute("x")) {
        const rx = +e.getAttribute("x");
        const rw = +e.getAttribute("width");
        e.setAttribute("x", sx(rx));
        e.setAttribute("width", Math.max(0, sx(rx + rw) - sx(rx)));
      }
      if (e.tagName === "text") {
        const transform = e.getAttribute("transform");
        if (transform) e.setAttribute("transform", transform.replace(/translate\(([-.\d]+)[ ,]([-.\d]+)\)/, (_, tx, ty) => `translate(${sx(+tx)} ${ty})`));
      }
    }
    hist.setAttribute("x", 0);
    hist.setAttribute("y", geo.axisY);
    hist.setAttribute("width", width);
    hist.setAttribute("height", HISTORY_H);
    hist.setAttribute("viewBox", `0 ${H.top} ${width} ${HISTORY_H}`);
    hist.style.overflow = "visible";
    bindHierarchyHistory(hist, {
      meta: runtime.HISTORY.meta,
      yearScale,
      YEAR_MIN: Math.ceil(h0),
      YEAR_MAX: Math.max(Math.ceil(h0), Math.ceil(h1) - 1),
      TIMELINE_SCALE_END: h1,
    });
    historyHost.node().appendChild(hist);
  };
  if (!EMBED_AXIS) paintHistory(x, shownRange[0], shownRange[1]);

  // ── 9. 游标竖线
  const cursor = overlayLayer.append("g").style("display", "none");
  cursor.append("line").attr("class", "cursor-line").attr("y1", geo.rootStripTop + geo.rootStripH).attr("y2", geo.axisY);
  const cursorLabel = cursor.append("text").attr("class", "cursor-label").attr("font-size", 11).attr("y", geo.rootStripTop + geo.rootStripH + 14);
  svg.on("mousemove.cursor", (event) => {
    const [px, py] = d3.pointer(event, root.node());
    if (px < plotLeft || px > plotRight || py < geo.rootStripTop || py > geo.axisY) {
      cursor.style("display", "none");
      return;
    }
    cursor.style("display", null).attr("transform", `translate(${px},0)`);
    cursorLabel.attr("x", px > plotRight - 64 ? -6 : 6)
      .attr("text-anchor", px > plotRight - 64 ? "end" : "start")
      .text(t("evolution.chart.year", { year: Math.floor(invert(px)) }));
  }).on("mouseleave.cursor", () => cursor.style("display", "none"));

  runtime.zoomCtx = {
    width,
    axisY: geo.axisY,
    plotLeft,
    plotRight,
    x,
    invert,
    root,
    paintHistory,
    hint: svg.append("text").style("display", "none"),
  };
  runtime.renderInfo = {
    root: root.node(),
    width,
    plotLeft,
    available: plotRight - plotLeft,
    axisY: geo.axisY,
    rows: renderRowsMap,
    rowOf: (py) => [...renderRowsMap].find(([, r]) => py >= r.y0 && py < r.y1)?.[0] ?? null,
    fans: new Map(),
    rootBody: null,
  };
  void activeSelectedId;
  return geo;
}
