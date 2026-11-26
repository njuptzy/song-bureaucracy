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
  EPS, LEVEL_FONT_FAMILY, ON_BAND,
  bandHtml, d3, escapeHtml, hideTooltip, permanentlyAbolished,
  runtime, showTooltip, textWidth,
} from "./model.js";
import {
  EXT_SLEEVE_PALETTE,
  NORM,
  buildBiArcEdgeSegment,
  computeBiArcParams,
  drawExpandingShoulderBand,
  drawFlowRibbon,
  drawNormBar,
  drawRenameChevron,
  installNormDefs,
} from "./evolution_encoding.js";
import { layoutExpandedCluster } from "./layered_clusters.js";

const RULER_TOP = 16;
const ROOT_STRIP_TOP_BASE = 30;
const SUCCESSOR_BAND_H = 22;
const ROOT_STRIP_H = 28;
const STACKED_TRACK_H = 27;
const SINGLE_TRACK_H = 22;
const TRACK_GAP = 6;
const EXPANDED_GAP = 7;
const SLEEVE_HEAD_H = 18;
const SLEEVE_GROUP_GAP = 7;
const SLEEVE_PAD_BOTTOM = 5;
const SLEEVE_CONT_GAP = 4;
// 第 2 层展开单个簇时，其余淡化背景轨收紧为紧凑索引条，把纵向空间优先让给展开湾以实现一屏全览
const CTX_TRACK_H = 16;
const CTX_TRACK_GAP = 3;
const CTX_SLEEVE_HEAD_H = 13;
const CTX_SLEEVE_GROUP_GAP = 4;
const CTX_SLEEVE_PAD_BOTTOM = 3;
const CTX_SLEEVE_CONT_GAP = 2.5;
const UNDATED_CARD_H = 24;
const YEAR_FONT_FAMILY = NORM.yearFont;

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

  const prefix = doc.createElement("span");
  prefix.className = "evo-crumb-prefix";
  prefix.textContent = "路径：";
  container.appendChild(prefix);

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
 * 左侧根内轨道紧致排布，右侧独立外部上级外袖框按各自标题与内嵌续带独立顺排，
 * 由中间走廊内的单调三次贝塞尔 S 形弯带平滑衔接，既杜绝根内大块空白，又从几何上确保外袖框零重叠。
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
    ? Math.min(hasRightDestZone ? plotRight - 220 : plotRight, Math.max(plotLeft + 180, x(effectiveRootEnd)))
    : plotRight;
  const destX0 = hasRightDestZone ? Math.max(rootRightX + 56, Math.min(plotRight - 144, rootRightX + 74)) : null;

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

  let y = rootStripTop + rootStripH + (expandedClusterKey ? 6 : 8);
  const tracksLayout = [];
  let expandedLayout = null;
  const trackRectByKey = new Map();
  const isAnyExpanded = expandedClusterKey != null;

  // 预计算每个右侧外部套框是否包含当前展开簇（未展开套框在展开态自动收紧标题与边距，避免抢占一屏空间）
  const activeDestSleeveId = isAnyExpanded ? (destSleeveByTrack.get(expandedClusterKey) ?? null) : null;
  const sleeveMetricsFor = (sid) => {
    const compact = isAnyExpanded && sid !== activeDestSleeveId;
    return {
      headH: compact ? CTX_SLEEVE_HEAD_H : SLEEVE_HEAD_H,
      padBottom: compact ? CTX_SLEEVE_PAD_BOTTOM : SLEEVE_PAD_BOTTOM,
      groupGap: compact ? CTX_SLEEVE_GROUP_GAP : SLEEVE_GROUP_GAP,
      contGap: compact ? CTX_SLEEVE_CONT_GAP : SLEEVE_CONT_GAP,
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

  // 左侧根内轨道紧致顺排（不在根框内部预留右侧外袖框标题空隙，彻底消除根框内部大块空洞）
  for (let i = 0; i < clusterModel.tracks.length; i += 1) {
    const track = clusterModel.tracks[i];
    const destId = hasRightDestZone ? (destSleeveByTrack.get(track.key) ?? null) : null;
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
        destCont: null,
        destRowPositions: null,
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
        destCont: null,
        destRowPositions: null,
      };
      tracksLayout.push(rect);
      trackRectByKey.set(track.key, rect);
      y += h + gap;
    }
  }

  const rootContainerBottom = y + 4;

  // 右侧独立外部上级外袖框按各自包络独立顺排（每个外袖框为内部每条续带/展开行分配独立 destCont，
  // 自然形成从紧凑根框向右渐次舒展的平行单调 S 形流转弯带，且任意相邻外袖框零重叠）
  const sleeveLayouts = [];
  if (hasRightDestZone && destX0 != null) {
    const contiguousRuns = [];
    tracksLayout.forEach((rect, idx) => {
      if (rect.destSleeveId == null) return;
      const last = contiguousRuns.at(-1);
      if (last && last.sid === rect.destSleeveId && last.lastIdx === idx - 1) {
        last.rects.push(rect);
        last.lastIdx = idx;
      } else {
        contiguousRuns.push({ sid: rect.destSleeveId, rects: [rect], lastIdx: idx });
      }
    });
    // 记录每条左侧轨道的实际可见条带纵坐标区间 `[visTop, visBot]`，保证同一外袖内相邻条带
    // 左右两端保持 100% 相同的带厚与间距（同一外袖内全部弯带 Δy 严格相等，形成真正同心平行双圆弧）
    const visRangeOf = (r) => {
      if (r.isExpanded && r.detail?.rows?.length) {
        const first = r.detail.rows[0];
        const last = r.detail.rows.at(-1);
        return { top: r.y + first.y + 1, bot: r.y + last.y + Math.max(10, last.h - 2) + 1 };
      }
      if (r.track.kind === "stacked_cluster") {
        const ch = r.isCompactContext ? Math.max(13, r.h - 2) : r.h - 6;
        return { top: r.y, bot: r.y + ch };
      }
      const pad = r.isCompactContext ? 1 : 2;
      const bh = Math.max(12, r.h - pad * 2);
      return { top: r.y + pad, bot: r.y + pad + bh };
    };

    const minSleeveTop = rootStripTop + rootStripH + 6;
    const runSpecs = contiguousRuns.map(({ sid, rects }) => {
      const sleeve = sleeveById.get(sid);
      const sm = sleeveMetricsFor(sid);
      const ranges = rects.map(visRangeOf);
      const srcTop = ranges[0].top;
      const srcBot = ranges.at(-1).bot;
      const bodySpan = Math.max(12, srcBot - srcTop);
      const boxH = Math.max(sm.headH + 10, sm.headH + (sm.compact ? 2 : 3) + bodySpan + sm.padBottom);
      return { sid, sleeve, sm, rects, ranges, srcTop, srcBot, bodySpan, boxH };
    }).filter((sp) => sp.sleeve && sp.rects.length);

    let prevBottom = minSleeveTop - (runSpecs[0]?.sm.groupGap ?? SLEEVE_GROUP_GAP);
    for (const sp of runSpecs) {
      const { sleeve, sm, rects, ranges, srcTop, srcBot } = sp;
      // 每个外袖尽量以首个成员条带平齐起排（若上方已有外袖则顺延向下），确保与顶部展肩同向顺畅向下舒展，杜绝上下反向折锯
      const idealTop = srcTop - sm.headH - (sm.compact ? 2 : 3);
      const y0 = Math.max(prevBottom + sm.groupGap, minSleeveTop, idealTop);
      const firstDestTop = y0 + sm.headH + (sm.compact ? 2 : 3);
      const sleeveShiftY = firstDestTop - srcTop;

      rects.forEach((r, idx) => {
        const rg = ranges[idx];
        if (r.isExpanded && r.detail?.rows?.length) {
          const rowPositions = r.detail.rows.map((row) => {
            const rh = Math.max(10, row.h - 2);
            const ry0 = (r.y + row.y + 1) + sleeveShiftY;
            return { y0: ry0, y1: ry0 + rh, h: rh, cy: ry0 + rh / 2 };
          });
          r.destRowPositions = rowPositions;
          r.destCont = {
            y0: rowPositions[0].y0,
            y1: rowPositions.at(-1).y1,
            h: rowPositions.at(-1).y1 - rowPositions[0].y0,
            cy: (rowPositions[0].y0 + rowPositions.at(-1).y1) / 2,
          };
        } else {
          const ky0 = rg.top + sleeveShiftY;
          const kh = rg.bot - rg.top;
          r.destCont = { y0: ky0, y1: ky0 + kh, h: kh, cy: ky0 + kh / 2 };
        }
      });

      const lastDestBot = rects.at(-1).destCont.y1;
      const y1 = Math.max(y0 + sm.headH + 10, lastDestBot + sm.padBottom);
      const groupSrcCy = (srcTop + srcBot) / 2;
      const groupMaxOffset = (srcBot - srcTop) / 2;
      const groupBiArc = computeBiArcParams(destX0 - rootRightX, sleeveShiftY, groupMaxOffset);
      sleeveLayouts.push({
        sleeve,
        palette: EXT_SLEEVE_PALETTE,
        headH: sm.headH,
        compact: sm.compact,
        x0: destX0,
        x1: plotRight,
        y0,
        y1,
        groupSrcCy,
        groupDy: sleeveShiftY,
        groupBiArc,
        isPreOnly: false,
        rects,
      });
      prevBottom = y1;
    }
  }

  // 计算行内独立外部套框：
  // 1) 无右侧去向区时（贯穿 960–1280 的根机构）：pre_entry 落左侧空档，post_exit 落右侧空档；
  // 2) 有右侧去向区但属于根期内早退终结的 mid_era 套框（如 1005 改隶提举库务司）：
  //    留在真实历史时段 [barRight + 20, rootRightX - 8]，绝不推进 1082—1279 右侧列。
  const inlineSleeveLayouts = [];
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
        palette: EXT_SLEEVE_PALETTE,
        x0: ix0,
        x1: ix1,
        y0: rect.y + 1,
        y1: rect.y + rect.h - 1,
        title: (track.finalStageTitles || [track.trail[0].parentTitle]).join("、"),
        moment: track.minStart,
      });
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
        palette: EXT_SLEEVE_PALETTE,
        x0: ix0,
        x1: ix1,
        y0: rect.y + 1,
        y1: rect.y + rect.h - 1,
        title: dedupTitles.join(" → "),
        moment: track.finalStageMoment ?? track.maxEnd,
      });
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
    const mx1 = rootRightX;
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
  const maxSleeveBottom = sleeveLayouts.length
    ? Math.max(...sleeveLayouts.map((s) => s.y1))
    : rootContainerBottom;
  const contentBottom = Math.max(rootContainerBottom, maxSleeveBottom);
  const undatedCells = [];
  const undatedPool = showUndated ? clusterModel.rootUndated : [];
  let undatedTop = contentBottom;
  let finalY = contentBottom;
  if (undatedPool.length) {
    undatedTop = contentBottom + 8;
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
    finalY = cy + UNDATED_CARD_H + 12;
  }

  const bottom = Math.max(finalY + 10, rootStripTop + rootStripH + 80);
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
 * 绘制第 1 层（宏观聚合）或第 2 层（原地展开）完整 SVG 画布（严格对齐统一编码规范版）。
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
  installNormDefs(defs, {
    width,
    height: geo.height,
    plotLeft,
    plotRight,
    idPrefix: "layered",
  });

  const root = svg.append("g").attr("class", "chart-zoom layered-root");
  const gridLayer = root.append("g").attr("class", "grid-layer");
  const containerLayer = root.append("g").attr("class", "root-container-layer");
  const sleeveLayer = root.append("g").attr("class", "external-sleeves-layer");
  const wireLayer = root.append("g").attr("class", "layered-wires-layer");
  const trackLayer = root.append("g").attr("class", "layered-tracks-layer");
  const linkLayer = root.append("g").attr("class", "layered-links-layer");
  const stripLayer = root.append("g").attr("class", "root-strip layered-root-strip");
  const overlayLayer = root.append("g").attr("class", "overlay-layer").style("pointer-events", "none");

  // ── 1. 顶部防重叠年份标尺 + 背景辅助虚线（严格对齐规范示意图标尺色值与 Times 宋体）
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
  addTick(
    shownRange[1],
    hasRightDestZone ? `${Math.floor(rootEnd ?? 1082)}–${Math.floor(shownRange[1] - 1)}` : `${Math.floor(shownRange[1] - 1)}`,
    3,
  );

  // 同一整数年内有多个结构节点时自动补月份（如 993.5 / 993.10）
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

  const rulerBaselineY = RULER_TOP + 10;
  gridLayer.append("line")
    .attr("x1", plotLeft).attr("x2", plotRight)
    .attr("y1", rulerBaselineY).attr("y2", rulerBaselineY)
    .attr("stroke", NORM.axisRule).attr("stroke-opacity", 0.52).attr("stroke-width", 0.85);

  const placedTicks = [];
  for (const cand of rulerCandidates.sort((a, b) => b.priority - a.priority || a.px - b.px)) {
    const isRightEnd = Math.abs(cand.px - plotRight) < 12;
    const isLeftStart = Math.abs(cand.px - plotLeft) < 12;
    const w = textWidth(cand.label, 10.8);
    const lx0 = isRightEnd ? cand.px - w : isLeftStart ? cand.px : cand.px - w / 2;
    const lx1 = lx0 + w;
    if (placedTicks.some((p) => lx0 < p.lx1 + 10 && lx1 > p.lx0 - 10)) continue;
    placedTicks.push({ ...cand, lx0, lx1, anchor: isRightEnd ? "end" : isLeftStart ? "start" : "middle" });
  }
  for (const tick of placedTicks) {
    gridLayer.append("line")
      .attr("x1", tick.px).attr("x2", tick.px)
      .attr("y1", rulerBaselineY - 4).attr("y2", rulerBaselineY)
      .attr("stroke", NORM.axisRule).attr("stroke-opacity", 0.68).attr("stroke-width", 0.85);
    gridLayer.append("text")
      .attr("class", "layered-guide-year")
      .attr("x", tick.px)
      .attr("y", rulerBaselineY - 6)
      .attr("text-anchor", tick.anchor)
      .attr("font-size", 10.8)
      .style("font-family", YEAR_FONT_FAMILY)
      .attr("fill", NORM.axisText)
      .text(tick.label);
    if (tick.px > plotLeft + 10 && tick.px < plotRight - 10) {
      gridLayer.append("line")
        .attr("class", "layered-guide-line")
        .attr("x1", tick.px).attr("x2", tick.px)
        .attr("y1", rulerBaselineY)
        .attr("y2", Math.max(geo.rootContainerBottom, geo.bottom - 8))
        .attr("stroke", NORM.guideLine)
        .attr("stroke-opacity", 0.3)
        .attr("stroke-width", 0.65)
        .attr("stroke-dasharray", "2 3.5");
    }
  }

  // ── 2. 根机构赭褐父框（strict rx="0"，`#e0d2bc` 实底 + `#7a583b` 1.25px 边；宋初起年未载左侧三边虚线）
  const { rootStripTop, rootStripH, rootRightX, destX0, rootContainerBottom } = geo;
  const rootFrameW = Math.max(60, rootRightX - plotLeft);
  const rootFrameH = Math.max(rootStripH + 20, rootContainerBottom - rootStripTop);
  const rootOrg = (clusterModel.rootIds || []).map((id) => model?.orgById?.get(id)).find(Boolean) || null;
  const rootStartPossible = (rootOrg?.existence || []).find(
    (part) => part.state === "possible" && part.start <= shownRange[0] + 0.5,
  );
  const rootDashEndX = rootStartPossible
    ? Math.min(plotLeft + Math.min(rootFrameW * 0.24, 96), Math.max(plotLeft + 24, x(rootStartPossible.end)))
    : plotLeft;

  const lastRootSeg = rootPhases.segments.at(-1) || null;
  const rootContinuesRight = !hasRightDestZone && Boolean(lastRootSeg && !lastRootSeg.endAbolished && rootRightX >= plotRight - 4);
  const rootContainerHost = rootContinuesRight
    ? containerLayer.append("g").attr("mask", "url(#layered-right-fade-mask)")
    : containerLayer;
  rootContainerHost.append("rect")
    .attr("class", "layered-root-frame")
    .attr("x", plotLeft)
    .attr("y", rootStripTop)
    .attr("width", rootFrameW)
    .attr("height", rootFrameH)
    .attr("fill", NORM.rootFill);

  if (rootDashEndX > plotLeft + 2) {
    rootContainerHost.append("path")
      .attr("d", `M${rootDashEndX},${rootStripTop} L${plotLeft},${rootStripTop} L${plotLeft},${rootStripTop + rootFrameH} L${rootDashEndX},${rootStripTop + rootFrameH}`)
      .attr("fill", "none")
      .attr("stroke", NORM.rootStroke)
      .attr("stroke-width", 1.25)
      .attr("stroke-dasharray", "4.2 2.8");
    rootContainerHost.append("path")
      .attr("d", rootContinuesRight
        ? `M${rootDashEndX},${rootStripTop} H${rootRightX} M${rootRightX},${rootStripTop + rootFrameH} H${rootDashEndX}`
        : `M${rootDashEndX},${rootStripTop} H${rootRightX} V${rootStripTop + rootFrameH} H${rootDashEndX}`)
      .attr("fill", "none")
      .attr("stroke", NORM.rootStroke)
      .attr("stroke-width", 1.25);
  } else {
    rootContainerHost.append("path")
      .attr("d", rootContinuesRight
        ? `M${rootRightX},${rootStripTop} H${plotLeft} V${rootStripTop + rootFrameH} H${rootRightX}`
        : `M${plotLeft},${rootStripTop} H${rootRightX} V${rootStripTop + rootFrameH} H${plotLeft} Z`)
      .attr("fill", "none")
      .attr("stroke", NORM.rootStroke)
      .attr("stroke-width", 1.25);
  }

  // ── 3. 根机构多阶段顶带（严格对齐规范：赭褐递进深浅 `#ddceb6`→`#e7dbc6`→`#f1e8d8`，改名用尖角 `>` 折缝，罢废用齐高朱红竖杠）
  const stripCy = rootStripTop + rootStripH / 2;
  const chevronHalfY = Math.min(4.8, rootStripH * 0.22);
  const chevronDepth = 4.6;
  let renameStepIdx = 0;

  rootPhases.segments.forEach((seg, index) => {
    const sx0 = Math.max(plotLeft, x(seg.from));
    const sx1 = Math.max(sx0 + 4, Math.min(rootRightX, x(seg.to)));
    const sw = sx1 - sx0;
    const nextSeg = rootPhases.segments[index + 1] || null;
    const isSelected = selectedIds.has(seg.orgId);
    const hasLeftChevron = index > 0 && seg.boundaryKind === "rename" && sw > 10;
    const hasRightChevron = Boolean(nextSeg && nextSeg.boundaryKind === "rename" && sw > 10);
    if (index > 0 && seg.boundaryKind === "rename") renameStepIdx += 1;
    const isRenamedAlt = seg.orgTitle !== clusterModel.rootTitle;
    const segFill = isRenamedAlt
      ? NORM.rootShades[2]
      : NORM.rootShades[renameStepIdx % NORM.rootShades.length];

    const sg = stripLayer.append("g")
      .attr("class", `band layered-root-segment${isSelected ? " is-selected" : ""}`)
      .attr("data-entity-id", seg.orgId)
      .attr("mask", rootContinuesRight && index === rootPhases.segments.length - 1 ? "url(#layered-right-fade-mask)" : null)
      .style("cursor", "pointer");

    // 构造与改名 `>` 折角严密咬合的填充多边形
    const y0 = rootStripTop;
    const y1 = rootStripTop + rootStripH;
    const rightEdgePath = hasRightChevron
      ? `L${sx1},${stripCy - chevronHalfY} L${sx1 + chevronDepth},${stripCy} L${sx1},${stripCy + chevronHalfY} L${sx1},${y1}`
      : `L${sx1},${y1}`;
    const leftEdgePath = hasLeftChevron
      ? `L${sx0},${stripCy + chevronHalfY} L${sx0 + chevronDepth},${stripCy} L${sx0},${stripCy - chevronHalfY} Z`
      : `Z`;
    sg.append("path")
      .attr("d", `M${sx0},${y0} L${sx1},${y0} ${rightEdgePath} L${sx0},${y1} ${leftEdgePath}`)
      .attr("fill", segFill);

    // 顶带上下边线（尊重宋初起年未载左虚段）
    const solidFrom = index === 0 && rootDashEndX > sx0 ? Math.min(sx1, rootDashEndX) : sx0;
    if (solidFrom > sx0) {
      sg.append("path")
        .attr("d", `M${solidFrom},${y0} L${sx0},${y0} L${sx0},${y1} L${solidFrom},${y1}`)
        .attr("fill", "none")
        .attr("stroke", isSelected ? NORM.abolishBar : NORM.rootStroke)
        .attr("stroke-width", isSelected ? 1.6 : 1.25)
        .attr("stroke-dasharray", "4.2 2.8");
    }
    if (sx1 > solidFrom) {
      sg.append("line").attr("x1", solidFrom).attr("x2", sx1).attr("y1", y0).attr("y2", y0)
        .attr("stroke", isSelected ? NORM.abolishBar : NORM.rootStroke).attr("stroke-width", isSelected ? 1.6 : 1.25);
      sg.append("line").attr("x1", solidFrom).attr("x2", sx1).attr("y1", y1).attr("y2", y1)
        .attr("stroke", isSelected ? NORM.abolishBar : NORM.rootStroke).attr("stroke-width", isSelected ? 1.6 : 1.25);
    }

    if (hasLeftChevron) {
      sg.append("path")
        .attr("class", "rename-chevron-seam")
        .attr("d", `M${sx0},${y0} L${sx0},${stripCy - chevronHalfY} L${sx0 + chevronDepth},${stripCy} L${sx0},${stripCy + chevronHalfY} L${sx0},${y1}`)
        .attr("fill", "none")
        .attr("stroke", NORM.accent)
        .attr("stroke-width", 1.25);
    } else if (index > 0 && seg.boundaryKind === "reorganize") {
      sg.append("line")
        .attr("x1", sx0).attr("x2", sx0)
        .attr("y1", y0 + 2).attr("y2", y1 - 2)
        .attr("stroke", NORM.rootStroke)
        .attr("stroke-opacity", 0.65)
        .attr("stroke-width", 0.95)
        .attr("stroke-dasharray", "3 2");
    }

    if (seg.endAbolished) {
      sg.append("line")
        .attr("class", "root-abolish-cap")
        .attr("x1", sx1).attr("x2", sx1)
        .attr("y1", y0 - 0.6).attr("y2", y1 + 0.6)
        .attr("stroke", NORM.abolishBar)
        .attr("stroke-width", 2.35);
    }

    const fontSize = sw >= 104 ? 12.6 : sw >= 68 ? 10.6 : 9.6;
    const padX = hasLeftChevron ? 7 : 4;
    const shown = clipLabel(seg.label, fontSize, sw - padX * 2);
    if (shown) {
      sg.append("text")
        .attr("class", "root-strip-name")
        .attr("x", sx0 + sw / 2 + (hasLeftChevron ? 2 : 0))
        .attr("y", stripCy + fontSize * 0.36)
        .attr("text-anchor", "middle")
        .attr("font-size", fontSize)
        .style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", NORM.rootText)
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

  // ── 3b. 根机构终结承接机构一体展肩贯通横带（如三司罢后职事归尚书省户部）：
  // 严格对齐规范：统一青绿 `#cdd9cb` + `#566a52` 1.25px 边，在终结走廊下缘平滑 S 形向下展开肩部
  // 直接包住右侧承接区（零上下割裂硬盒），右端经 layered-right-fade-mask 自然羽化；
  // 根机构终结端以规范「改置」渐进弯带滑入右侧承接区。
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
    const rTop = rootStripTop;
    const rBot = rootStripTop + rootStripH;
    const joinX = Math.max(plotLeft + 80, rootRightX);
    const hasPreSpan = epStart != null && epStart < (rootEnd ?? rootPhases.terminalExit.moment) - 2;
    const tg = stripLayer.append("g")
      .attr("class", "root-terminal-sleeve")
      .attr("data-external-id", primaryDest.id)
      .style("cursor", "pointer");

    const bandStartX = hasPreSpan ? Math.max(plotLeft, x(epStart)) : destX0;
    const isSongStart = hasPreSpan && epStart <= 960.5;
    const succDashEnd = isSongStart
      ? Math.min(bandStartX + Math.min((joinX - bandStartX) * 0.22, 82), joinX)
      : bandStartX;
    const shoulderSplitX = hasPreSpan ? (rootRightX + destX0) / 2 : destX0;

    // 若无前段沿置横带（新建承接机构），则用规范「改置」流转弯带连接根顶带至右侧承接区；
    // 若已有前段沿置横带（如宋初沿置尚书省户部），直接由下方一体展肩带完成平滑承接，避免叠出多余虚线框。
    if (!hasPreSpan) {
      drawFlowRibbon(wireLayer, {
        sx: rootRightX,
        sy0: rTop,
        sy1: rBot,
        tx: destX0,
        ty0: rTop,
        ty1: rBot,
        kind: "reorganize",
        idPrefix: "layered",
        strokeWidth: 1.15,
      });
    }

    // 一体展肩贯通横带（与下方全部 S 形弯带严格对齐同一走廊 `[rootRightX, destX0]` 起止横坐标）
    const shoulderG = drawExpandingShoulderBand(tg, {
      x0: bandStartX,
      x1: plotRight,
      splitX: shoulderSplitX,
      bendX0: hasPreSpan ? rootRightX : destX0,
      bendX1: destX0,
      topY: sbTop,
      preBotY: hasPreSpan ? sbTop + sbH : rBot,
      postBotY: rBot,
      fill: NORM.extFill,
      stroke: NORM.extStroke,
      dashLeftEnd: succDashEnd,
      maskId: "layered-right-fade-mask",
    });

    if (hasPreSpan) {
      const preW = Math.max(40, joinX - bandStartX);
      const startPhrase = isSongStart ? "宋初沿置" : `${Math.floor(epStart)} 沿置`;
      const preTxt = clipLabel(`${destTitle}（${startPhrase}）`, 11.4, preW - 16);
      if (preTxt) {
        shoulderG.append("text")
          .attr("x", bandStartX + preW / 2).attr("y", sbCy + 3.9)
          .attr("text-anchor", "middle")
          .attr("font-size", 11.4)
          .style("font-family", LEVEL_FONT_FAMILY)
          .attr("fill", NORM.extText)
          .text(preTxt);
      }
    }

    const postW = Math.max(80, plotRight - destX0);
    const postTxt = clipLabel(`${destTitle}（${takeYear} 承接${clusterModel.rootTitle}职权）`, 11.4, postW - 18);
    if (postTxt) {
      shoulderG.append("text")
        .attr("class", "terminal-successor-post-label")
        .attr("x", destX0 + postW / 2).attr("y", sbTop + sbH * 0.68)
        .attr("text-anchor", "middle")
        .attr("font-size", 11.4)
        .style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", NORM.extText)
        .text(postTxt);
    }

    const subTxt = clipLabel(
      rootPhases.terminalExit.event?.event
        ? `${takeYear} ${rootPhases.terminalExit.event.event}`
        : `${takeYear} 承接职权`,
      10.4,
      postW - 18,
    );
    if (subTxt) {
      shoulderG.append("text")
        .attr("x", destX0 + postW / 2).attr("y", stripCy + 3.6)
        .attr("text-anchor", "middle")
        .attr("font-size", 10.4)
        .style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", NORM.extStartStroke)
        .text(subTxt);
    }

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

  // ── 4. 独立外部上级外袖框（严格对齐规范：统一青绿 `#cdd9cb` + `#566a52` 1.25px 上左实底实框，
  //    上下包夹内嵌 `#faf6ed` 条带，右端经 layered-right-fade-mask 统一羽化，零五色彩虹盒）
  const sleeveBoxById = new Map();
  geo.sleeveLayouts.forEach((entry) => {
    const { sleeve, x0, x1, y0, y1, headH = SLEEVE_HEAD_H, compact = false } = entry;
    sleeveBoxById.set(sleeve.id, entry);
    const sw = Math.max(60, x1 - x0);
    const sh = Math.max(24, y1 - y0);
    const sg = sleeveLayer.append("g")
      .attr("class", `external-sleeve${compact ? " is-context" : ""}`)
      .attr("data-external-id", sleeve.id)
      .attr("mask", "url(#layered-right-fade-mask)")
      .style("opacity", compact ? 0.62 : null);

    // 统一青绿实底外袖框（strict rx="0"），包住顶标题区与底部 4–5px 包边底唇
    sg.append("rect")
      .attr("x", x0).attr("y", y0)
      .attr("width", sw).attr("height", sh)
      .attr("fill", NORM.extFill);
    // 上实、左实、下实三边外框（右端敞口并随 mask 柔和羽化）
    sg.append("path")
      .attr("d", `M${x0 + sw},${y0} H${x0} V${y0 + sh} H${x0 + sw}`)
      .attr("fill", "none")
      .attr("stroke", NORM.extStroke)
      .attr("stroke-width", compact ? 1.0 : 1.25);

    const epStart = sleeve.spans?.length ? Math.min(...sleeve.spans.map((s) => s.start)) : null;
    const takeYr = Number.isFinite(sleeve.firstMoment) ? Math.floor(sleeve.firstMoment) : null;
    const startNote = epStart != null && takeYr != null && epStart < takeYr - 2
      ? (epStart <= 960.5 ? "宋初沿置，" : `${Math.floor(epStart)} 置，`)
      : "";
    const yr = takeYr != null ? `（${startNote}${takeYr} 承接）` : "";
    const headFont = compact ? 9.5 : 11.2;
    const headText = clipLabel(`${sleeve.title}${yr}`, headFont, sw - 24);
    if (headText) {
      sg.append("text")
        .attr("class", "external-sleeve-title")
        .attr("x", x0 + sw / 2)
        .attr("y", y0 + headH / 2 + headFont * 0.34)
        .attr("text-anchor", "middle")
        .attr("font-size", headFont)
        .style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", NORM.extText)
        .text(headText)
        .append("title")
        .text(`${sleeve.title}${yr}`);
    }
  });

  // 早退中段外部套框（如 1005 改隶提举库务司）：统一青绿直边外袖框，严守早退空档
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
      .attr("fill", NORM.extFill)
      .attr("stroke", NORM.extStroke)
      .attr("stroke-width", 1.2);
    const textY = sh <= 32 ? ms.y0 + sh / 2 + 3.6 : ms.y0 + 13.5;
    const yrTxt = Number.isFinite(ms.sleeve.startMoment) ? `（${Math.floor(ms.sleeve.startMoment)} 改隶）` : "";
    const midLabel = clipLabel(`${ms.sleeve.title}${yrTxt}`, 10.5, sw - 14);
    if (midLabel) {
      mg.append("text")
        .attr("x", ms.x0 + sw / 2).attr("y", textY)
        .attr("text-anchor", "middle")
        .attr("font-size", 10.5)
        .style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", NORM.extText)
        .text(midLabel);
    }
  }

  // 无右侧去向区或根期早退终结的行内独立外部套框（统一青绿直边外袖框 + 平滑宣纸流转弯带，零箭头细线）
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
      .attr("fill", NORM.extFill)
      .attr("stroke", NORM.extStroke)
      .attr("stroke-width", 1.2)
      .attr("stroke-dasharray", ins.side === "left" ? "4.2 2.8" : null);
    const yrStr = Number.isFinite(ins.moment) ? `${Math.floor(ins.moment)} ` : "";
    const rawTxt = ins.side === "left"
      ? `原隶${ins.title}（${yrStr}转入）`
      : `${yrStr}改隶${ins.title}`;
    const reserveRight = ins.side === "right" && ins.track.kind === "single_ribbon" && ins.track.members?.[0]?.drillable
      ? textWidth(t("evolution.layered.enterDetail"), 9.5) + 22
      : 14;
    const shownTxt = clipLabel(rawTxt, 10.5, sw - reserveRight);
    if (shownTxt) {
      ig.append("text")
        .attr("x", ins.x0 + (sw - reserveRight + 10) / 2).attr("y", cy + 3.6)
        .attr("text-anchor", "middle")
        .attr("font-size", 10.5)
        .style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", NORM.extText)
        .text(shownTxt)
        .append("title")
        .text(rawTxt);
    }
    const ribTop = ins.y0 + 1;
    const ribBot = ins.y1 - 1;
    if (ins.side === "left") {
      const targetX = Math.max(ins.x1 + 4, x(ins.track.minStart));
      drawFlowRibbon(wireLayer, {
        sx: ins.x1, sy0: ribTop, sy1: ribBot,
        tx: targetX, ty0: ribTop, ty1: ribBot,
        kind: "affiliation", idPrefix: "layered", strokeWidth: 1.15,
      });
    } else {
      const fromX = Math.max(plotLeft + 6, ins.x0 - 20);
      drawFlowRibbon(wireLayer, {
        sx: fromX, sy0: ribTop, sy1: ribBot,
        tx: ins.x0, ty0: ribTop, ty1: ribBot,
        kind: "affiliation", idPrefix: "layered", strokeWidth: 1.15,
      });
    }
  }

  // ── 5. 规范「改隶」严格等宽同心双圆弧无缝流动带：
  //    所有弯带严格对齐同一走廊 `[corridorX0 = rootRightX, corridorX1 = destX0]` 起弯与收弯：
  //    - 根框内沿本行平直行进至 `rootRightX`（不斜穿邻行）；
  //    - 走廊内使用严格欧氏同心双圆弧（`buildBiArcEdgeSegment`），同一外袖内各条带的全部边线共享
  //      相同的圆心与切角，彻底消除贝塞尔不对称折弯、斜段发瘪与相邻弧度错位；
  //    - 进入青绿外袖框 `destX0` 时已完全水平相切，正交汇入续带并随遮罩自然羽化。
  const drawSeamlessAffiliationFlow = (host, {
    fromX,
    fromTop,
    fromBot,
    contX0,
    contX1,
    contTop,
    contBot,
    midBox = null,
    faint = false,
    isDualParent = false,
    groupSrcCy = null,
    groupDy = null,
    groupBiArc = null,
  }) => {
    const strokeOpacity = faint ? 0.42 : 1;
    const strokeW = faint ? 0.85 : 1.18;
    const fillOpacity = faint ? 0.65 : 1;
    const fadeHost = host.append("g").attr("mask", "url(#layered-right-fade-mask)");
    const bendX0 = rootRightX;
    const bendX1 = contX0;
    const selfCy = (fromTop + fromBot) / 2;
    const selfDy = (contTop + contBot) / 2 - selfCy;
    const useGroupArc = groupBiArc && !groupBiArc.independent && groupSrcCy != null && groupDy != null && Math.abs(selfDy - groupDy) < 0.8;
    const refCy = useGroupArc ? groupSrcCy : selfCy;
    const refDy = useGroupArc ? groupDy : selfDy;
    const arcParams = useGroupArc
      ? groupBiArc
      : computeBiArcParams(bendX1 - bendX0, selfDy, (fromBot - fromTop) / 2);

    const topFwd = buildBiArcEdgeSegment(bendX0, bendX1, fromTop, contTop, { groupCenterY0: refCy, groupDy: refDy, params: arcParams, includeMove: false });
    const botFwd = buildBiArcEdgeSegment(bendX0, bendX1, fromBot, contBot, { groupCenterY0: refCy, groupDy: refDy, params: arcParams, includeMove: false });
    const botRev = buildBiArcEdgeSegment(bendX0, bendX1, fromBot, contBot, { groupCenterY0: refCy, groupDy: refDy, params: arcParams, reverse: true, includeMove: false });

    // 多头统属（同刻并列双外部上级）：在续带上下各垫一条双框交集斜纹带（赭褐 × 青绿）
    if (isDualParent && !faint) {
      fadeHost.append("rect")
        .attr("class", "dual-parent-collar")
        .attr("x", contX0).attr("y", contTop - 2.6)
        .attr("width", Math.max(20, contX1 - contX0)).attr("height", (contBot - contTop) + 5.2)
        .attr("fill", "url(#layered-dual-hatch)")
        .attr("stroke", NORM.extStroke)
        .attr("stroke-width", 0.65);
    }

    if (midBox) {
      drawFlowRibbon(host, {
        sx: fromX, sy0: fromTop, sy1: fromBot,
        tx: midBox.x0, ty0: fromTop, ty1: fromBot,
        kind: "affiliation", idPrefix: "layered", strokeWidth: strokeW, opacity: fillOpacity,
      });
      const leadStart = midBox.x1;
      const flatLeadTop = bendX0 > leadStart + 0.5 ? ` L${bendX0},${fromTop}` : "";
      fadeHost.append("path")
        .attr("class", "cluster-dest-continuation norm-flow-fill")
        .attr("d", `M${leadStart - 0.5},${fromTop} L${bendX0},${fromTop} ${topFwd} L${contX1},${contTop} L${contX1},${contBot} L${bendX1},${contBot} ${botRev} L${leadStart - 0.5},${fromBot} Z`)
        .attr("fill", NORM.subFill)
        .attr("fill-opacity", fillOpacity)
        .attr("stroke", "none");
      fadeHost.append("path")
        .attr("class", "cluster-dest-outline")
        .attr("d", `M${leadStart},${fromTop}${flatLeadTop} ${topFwd} L${contX1},${contTop} M${leadStart},${fromBot}${bendX0 > leadStart + 0.5 ? ` L${bendX0},${fromBot}` : ""} ${botFwd} L${contX1},${contBot}`)
        .attr("fill", "none")
        .attr("stroke", NORM.subStroke)
        .attr("stroke-opacity", strokeOpacity)
        .attr("stroke-width", strokeW);
      return;
    }

    const span = contX0 - fromX;
    if (span <= 170 && span > 2) {
      const flatTop = bendX0 > fromX + 0.5 ? ` L${bendX0},${fromTop}` : "";
      fadeHost.append("path")
        .attr("class", "cluster-dest-continuation norm-flow-fill")
        .attr("d", `M${fromX - 0.5},${fromTop} L${bendX0},${fromTop} ${topFwd} L${contX1},${contTop} L${contX1},${contBot} L${bendX1},${contBot} ${botRev} L${fromX - 0.5},${fromBot} Z`)
        .attr("fill", NORM.subFill)
        .attr("fill-opacity", fillOpacity)
        .attr("stroke", "none");
      fadeHost.append("path")
        .attr("class", "cluster-dest-outline")
        .attr("d", `M${fromX},${fromTop}${flatTop} ${topFwd} L${contX1},${contTop} M${fromX},${fromBot}${bendX0 > fromX + 0.5 ? ` L${bendX0},${fromBot}` : ""} ${botFwd} L${contX1},${contBot}`)
        .attr("fill", "none")
        .attr("stroke", NORM.subStroke)
        .attr("stroke-opacity", strokeOpacity)
        .attr("stroke-width", strokeW);
      return;
    }

    // 超长早退跨距（如 1015 改制后至 1082 再隶外司）：根框内沿本行平直双细虚线至 rootRightX，走廊内同心双圆弧弯入外袖续带
    const flatTop = bendX0 > fromX + 0.5 ? ` L${bendX0},${fromTop}` : "";
    const flatBot = bendX0 > fromX + 0.5 ? ` L${bendX0},${fromBot}` : "";
    wireLayer.append("path")
      .attr("class", "layered-external-wire")
      .attr("d", `M${fromX},${fromTop}${flatTop} ${topFwd} M${fromX},${fromBot}${flatBot} ${botFwd}`)
      .attr("fill", "none")
      .attr("stroke", NORM.gapDash)
      .attr("stroke-opacity", faint ? 0.35 : 0.68)
      .attr("stroke-width", 0.9)
      .attr("stroke-dasharray", "3.2 2.8");
    fadeHost.append("rect")
      .attr("class", "cluster-dest-continuation norm-fill-rect")
      .attr("x", contX0).attr("y", contTop)
      .attr("width", Math.max(20, contX1 - contX0)).attr("height", contBot - contTop)
      .attr("fill", NORM.subFill)
      .attr("stroke", "none");
    fadeHost.append("path")
      .attr("class", "cluster-dest-outline")
      .attr("d", `M${contX1},${contTop} H${contX0} V${contBot} H${contX1}`)
      .attr("fill", "none")
      .attr("stroke", NORM.subStroke)
      .attr("stroke-opacity", strokeOpacity)
      .attr("stroke-width", strokeW);
  };

  // ── 6. 渲染各轨（第 1 层堆叠卡片 / 单机构普通条带 + 第 2 层原地展开湾）
  const renderRowsMap = new Map();

  for (const rect of geo.tracksLayout) {
    const { track, isExpanded, isCompactContext = false, destSleeveId, y, h, cy, detail } = rect;
    const isDimmedContext = expandedClusterKey != null && !isExpanded;
    const destSleeve = destSleeveId != null ? sleeveBoxById.get(destSleeveId) : null;
    const isDualParent = (track.finalStageTitles?.length || 0) >= 2;

    if (!isExpanded && track.kind === "stacked_cluster") {
      // ── 堆叠卡片簇（>=2 机构，strict rx="0" 宣纸折页叠卡）
      const cardLeft = Math.max(plotLeft + 6, x(track.minStart));
      const midBox = midSleeveByTrack.get(track.key);
      const rawCardRight = Math.max(cardLeft + 96, Math.min(rootRightX, x(track.maxEnd)));
      const seamlessRight = Boolean(destSleeve && !midBox && (destSleeve.x0 - rawCardRight) <= 170);
      const cardRight = seamlessRight
        ? Math.max(cardLeft + 96, Math.min(rootRightX, x(track.maxEnd)))
        : Math.max(cardLeft + 96, Math.min(rootRightX - 8, x(track.maxEnd)));
      const cardW = cardRight - cardLeft;
      const cardH = isCompactContext ? Math.max(13, h - 2) : h - 6;
      const g = trackLayer.append("g")
        .attr("class", `layered-cluster-card${isDimmedContext ? " is-context" : ""}`)
        .attr("data-cluster-key", track.key)
        .attr("role", "button")
        .attr("tabindex", 0)
        .attr("aria-label", t("evolution.layered.clusterAria", { label: track.label, count: track.count }))
        .style("cursor", "pointer");

      // 紧致直边宣纸叠卡背层（strict rx="0"；向右无缝入弯带时右缘与 cardRight 齐平，严禁背卡伸出割断 S 弯带起点）
      const backCards = isCompactContext ? [[1.8, 1.6, 0.72]] : [[4.2, 3.6, 0.65], [2.1, 1.8, 0.88]];
      for (const [dx, dy, opacity] of backCards) {
        const bx = cardLeft + dx;
        const bw = seamlessRight ? Math.max(10, cardW - dx) : cardW;
        g.append("rect")
          .attr("class", "cluster-back-card")
          .attr("x", bx).attr("y", y + dy)
          .attr("width", bw).attr("height", cardH)
          .attr("fill", NORM.subBackFill)
          .attr("fill-opacity", opacity)
          .attr("stroke", NORM.subStroke)
          .attr("stroke-opacity", 0.55)
          .attr("stroke-width", 0.8);
      }

      // 若有右侧独立外部套框：先画无缝 S 形宣纸弯带与青绿外袖内嵌续带（严格置于卡面同层，绝无接缝断层）
      const badgeText = `×${track.count} ▸`;
      const badgeFont = isCompactContext ? 9.5 : 10.6;
      const badgeW = Math.max(isCompactContext ? 34 : 42, textWidth(badgeText, badgeFont) + (isCompactContext ? 10 : 12));
      const badgeH = isCompactContext ? Math.min(12.5, cardH - 2) : 17;
      const drawStamp = (host, px, py) => {
        const stamp = host.append("g").attr("class", "cluster-expand-pill");
        stamp.append("rect")
          .attr("x", px).attr("y", py)
          .attr("width", badgeW).attr("height", badgeH)
          .attr("fill", NORM.subFill)
          .attr("stroke", NORM.accent)
          .attr("stroke-width", 0.95);
        stamp.append("text")
          .attr("x", px + badgeW / 2).attr("y", py + badgeH / 2 + badgeFont * 0.34)
          .attr("text-anchor", "middle")
          .attr("font-size", badgeFont)
          .style("font-family", LEVEL_FONT_FAMILY)
          .attr("fill", NORM.accent)
          .text(badgeText);
      };

      // 主卡面（strict rx="0"，`#faf6ed` 宣纸白 + `#8a5832` 1.2px 边；向右无缝接入 S 形弯带时敞开右边线）
      g.append("rect")
        .attr("class", "cluster-front-card-fill")
        .attr("x", cardLeft).attr("y", y)
        .attr("width", cardW).attr("height", cardH)
        .attr("fill", NORM.subFill);
      if (seamlessRight) {
        g.append("path")
          .attr("class", "cluster-front-card")
          .attr("d", `M${cardRight},${y} H${cardLeft} V${y + cardH} H${cardRight}`)
          .attr("fill", "none")
          .attr("stroke", track.isTailOverflow ? NORM.gapDash : NORM.subStroke)
          .attr("stroke-width", isCompactContext ? 0.85 : 1.18)
          .attr("stroke-dasharray", track.isTailOverflow ? "4.2 2.8" : null);
      } else {
        g.append("rect")
          .attr("class", "cluster-front-card")
          .attr("x", cardLeft).attr("y", y)
          .attr("width", cardW).attr("height", cardH)
          .attr("fill", "none")
          .attr("stroke", track.isTailOverflow ? NORM.gapDash : NORM.subStroke)
          .attr("stroke-width", isCompactContext ? 0.85 : 1.18)
          .attr("stroke-dasharray", track.isTailOverflow ? "4.2 2.8" : null);
      }

      // 内部成员存续微刻度
      if (!isCompactContext) {
        for (const m of track.members) {
          const mx0 = Math.max(cardLeft + 3, x(m.start));
          const mx1 = Math.min(cardRight - 3, x(m.end));
          if (mx1 - mx0 > 2) {
            g.append("line")
              .attr("x1", mx0).attr("x2", mx1)
              .attr("y1", y + cardH - 3.2).attr("y2", y + cardH - 3.2)
              .attr("stroke", NORM.gapDash).attr("stroke-opacity", 0.3).attr("stroke-width", 1.0);
          }
        }
      }

      const leftBadgeReserved = destSleeve ? 10 : badgeW + 12;
      if (!destSleeve) drawStamp(g, Math.max(cardLeft + 6, cardRight - badgeW - 5), y + (cardH - badgeH) / 2);

      // 卡面主标题 + 成员预览
      const titleFont = isCompactContext ? 10 : 12.2;
      const previewFont = isCompactContext ? 9 : 10.4;
      const titleRoom = cardW - leftBadgeReserved - 12;
      const titleShown = clipLabel(track.label, titleFont, titleRoom);
      if (titleShown) {
        g.append("text")
          .attr("class", "cluster-title")
          .attr("x", cardLeft + 8)
          .attr("y", y + cardH / 2 + titleFont * 0.34)
          .attr("font-size", titleFont)
          .style("font-family", LEVEL_FONT_FAMILY)
          .attr("fill", NORM.subText)
          .text(titleShown);
        const usedW = textWidth(titleShown, titleFont) + 10;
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
              .attr("fill", NORM.axisText)
              .text(previewShown);
          }
        }
      }

      if (destSleeve) {
        const contX0 = destSleeve.x0;
        const contX1 = destSleeve.x1;
        const contW = Math.max(60, contX1 - contX0);
        const dc = rect.destCont || { y0: y, y1: y + cardH, h: cardH, cy: y + cardH / 2 };
        const m0 = track.finalStageMoment ?? track.transitionMoments.at(-1);
        const yrHint = Number.isFinite(m0) ? `${Math.floor(m0)}` : "";
        drawSeamlessAffiliationFlow(g, {
          fromX: cardRight,
          fromTop: y,
          fromBot: y + cardH,
          contX0,
          contX1,
          contTop: dc.y0,
          contBot: dc.y1,
          midBox,
          faint: isDimmedContext,
          isDualParent,
          groupSrcCy: destSleeve.groupSrcCy,
          groupDy: destSleeve.groupDy,
          groupBiArc: destSleeve.groupBiArc,
        });
        const destTitleList = (track.finalStageTitles?.length ? track.finalStageTitles : [destSleeve.sleeve.title]).join("、");
        const contFont = isCompactContext ? 9.5 : 11;
        const contTxt = clipLabel(
          `${yrHint ? `${yrHint} ` : ""}改隶${destTitleList}（${track.count} 机构）`,
          contFont,
          contW - badgeW - 24,
        );
        if (contTxt) {
          g.append("text")
            .attr("x", contX0 + 9).attr("y", dc.cy + contFont * 0.34)
            .attr("font-size", contFont)
            .style("font-family", LEVEL_FONT_FAMILY)
            .attr("fill", NORM.subText)
            .text(contTxt);
        }
        drawStamp(g, Math.max(contX0 + 4, contX1 - badgeW - 10), dc.y0 + (dc.h - badgeH) / 2);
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
      // ── 单机构普通条带（strict rx="0"，绝不画堆叠卡片或 ×1 胶囊）
      const member = track.members[0];
      const org = member.org;
      const isSelected = selectedIds.has(org.id);
      const midBox = midSleeveByTrack.get(track.key);
      const isPermAbol = permanentlyAbolished(model, org);
      const barY = y + (isCompactContext ? 1 : 2);
      const barH = Math.max(12, h - (isCompactContext ? 2 : 4));
      const g = trackLayer.append("g")
        .attr("class", `band layered-single-ribbon${isSelected ? " is-selected" : ""}${isDimmedContext ? " is-context" : ""}`)
        .attr("data-entity-id", org.id)
        .style("cursor", "pointer");

      const estLastX = Math.min(rootRightX, x(member.end));
      const seamlessRight = Boolean(destSleeve && !midBox && !isPermAbol && (destSleeve.x0 - estLastX) <= 170);

      const { firstX0, lastX1, bestSeg } = drawNormBar(g, defs, org, x, barY, barH, "single", {
        selected: isSelected,
        fill: isSelected ? "#f3e5d7" : NORM.subFill,
        stroke: NORM.subStroke,
        clampLeft: plotLeft + 6,
        clampRight: seamlessRight ? rootRightX : rootRightX - 8,
        isPermanentlyAbolished: isPermAbol,
        openRight: seamlessRight,
      });
      renderRowsMap.set(org.id, { y, y0: y, y1: y + h });

      const singleFont = isCompactContext ? 9.5 : 11.8;
      const labelSeg = bestSeg || { x0: firstX0, x1: lastX1, w: Math.max(0, lastX1 - firstX0) };
      const fullTitleW = textWidth(org.title, singleFont);
      const stopX = midBox?.x0 ?? inlineSleeveByTrack.get(track.key)?.x0 ?? rootRightX;
      if (fullTitleW <= labelSeg.w - 10) {
        g.append("text")
          .attr("class", "band-label")
          .attr("x", labelSeg.x0 + labelSeg.w / 2)
          .attr("y", cy + singleFont * 0.34)
          .attr("text-anchor", "middle")
          .attr("font-size", singleFont)
          .style("font-family", LEVEL_FONT_FAMILY)
          .attr("fill", NORM.subText)
          .text(org.title);
      } else if (Number.isFinite(labelSeg.x1) && stopX - labelSeg.x1 - 10 >= fullTitleW) {
        g.append("text")
          .attr("class", "band-label")
          .attr("x", labelSeg.x1 + 5)
          .attr("y", cy + singleFont * 0.34)
          .attr("font-size", singleFont)
          .style("font-family", LEVEL_FONT_FAMILY)
          .attr("fill", NORM.subText)
          .text(org.title);
      } else if (Number.isFinite(labelSeg.x0) && labelSeg.x0 - (plotLeft + 10) >= fullTitleW) {
        g.append("text")
          .attr("class", "band-label")
          .attr("x", labelSeg.x0 - 5)
          .attr("y", cy + singleFont * 0.34)
          .attr("text-anchor", "end")
          .attr("font-size", singleFont)
          .style("font-family", LEVEL_FONT_FAMILY)
          .attr("fill", NORM.subText)
          .text(org.title);
      } else {
        const labelInside = clipLabel(org.title, singleFont, labelSeg.w - 10);
        if (labelInside) {
          g.append("text")
            .attr("class", "band-label")
            .attr("x", labelSeg.x0 + labelSeg.w / 2)
            .attr("y", cy + singleFont * 0.34)
            .attr("text-anchor", "middle")
            .attr("font-size", singleFont)
            .style("font-family", LEVEL_FONT_FAMILY)
            .attr("fill", NORM.subText)
            .text(labelInside);
        }
      }

      // 直边方正「进入详图 ↗」印章钮（strict rx="0"）
      const drawDrillStamp = (host, px, py) => {
        const drillLabel = t("evolution.layered.enterDetail");
        const dw = textWidth(drillLabel, 9.5) + 10;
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
          .attr("x", px).attr("y", py - 8)
          .attr("width", dw).attr("height", 16)
          .attr("fill", NORM.subFill)
          .attr("stroke", NORM.rootStroke)
          .attr("stroke-width", 0.85);
        btn.append("text")
          .attr("x", px + dw / 2).attr("y", py + 3.2)
          .attr("text-anchor", "middle")
          .attr("font-size", 9.5)
          .style("font-family", LEVEL_FONT_FAMILY)
          .attr("fill", NORM.rootText)
          .text(drillLabel);
        return dw;
      };

      if (destSleeve && Number.isFinite(lastX1)) {
        const contX0 = destSleeve.x0;
        const contX1 = destSleeve.x1;
        const contW = Math.max(60, contX1 - contX0);
        const dc = rect.destCont || { y0: barY, y1: barY + barH, h: barH, cy };
        const m0 = track.finalStageMoment ?? track.transitionMoments.at(-1);
        const yrHint = Number.isFinite(m0) ? `${Math.floor(m0)}` : "";
        drawSeamlessAffiliationFlow(g, {
          fromX: lastX1,
          fromTop: barY,
          fromBot: barY + barH,
          contX0,
          contX1,
          contTop: dc.y0,
          contBot: dc.y1,
          midBox,
          faint: isDimmedContext,
          isDualParent,
          groupSrcCy: destSleeve.groupSrcCy,
          groupDy: destSleeve.groupDy,
          groupBiArc: destSleeve.groupBiArc,
        });
        const showSingleDrill = !isCompactContext && member.drillable;
        const drillW = showSingleDrill ? textWidth(t("evolution.layered.enterDetail"), 9.5) + 18 : 6;
        const destTitleList = (track.finalStageTitles?.length ? track.finalStageTitles : [destSleeve.sleeve.title]).join("、");
        const destFont = isCompactContext ? 9.5 : 10.6;
        const destTxt = clipLabel(
          `${org.title}（${yrHint ? `${yrHint} 改隶` : "改隶"}${destTitleList}）`,
          destFont,
          contW - drillW - 16,
        );
        if (destTxt) {
          g.append("text")
            .attr("x", contX0 + 8).attr("y", dc.cy + destFont * 0.34)
            .attr("font-size", destFont)
            .style("font-family", LEVEL_FONT_FAMILY)
            .attr("fill", NORM.subText)
            .text(destTxt);
        }
        if (showSingleDrill) {
          const dw = textWidth(t("evolution.layered.enterDetail"), 9.5) + 10;
          drawDrillStamp(g, Math.max(contX0 + 4, contX1 - dw - 8), dc.cy);
        }
      } else if (!isCompactContext && member.drillable && Number.isFinite(lastX1)) {
        const dw = textWidth(t("evolution.layered.enterDetail"), 9.5) + 10;
        const inlineRight = inlineSleeveByTrack.get(track.key);
        if (inlineRight?.side === "right" && inlineRight.x1 - inlineRight.x0 >= dw + 16) {
          drawDrillStamp(g, inlineRight.x1 - dw - 4, cy);
        } else {
          const rightStop = midBox?.x0 ?? rootRightX;
          const afterX = lastX1 + 8;
          if (afterX + dw <= rightStop - 8) drawDrillStamp(g, afterX, cy);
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

    // ── 第 2 层：原地一次展开湾（零二次折叠！strict rx="0"，簇内合并/分拆/改名/改置严格按规范弯带与折角绘制，零蓝圆圈！）
    const bayX0 = plotLeft + 3;
    const bayX1 = hasRightDestZone ? rootRightX - 3 : plotRight - 2;
    const bayW = Math.max(160, bayX1 - bayX0);
    const bay = trackLayer.append("g")
      .attr("class", "layered-expanded-bay")
      .attr("data-cluster-key", track.key);

    const bayHeaderH = rect.headerH ?? 24;
    const memberFont = rect.fontSize ?? 11;
    bay.append("rect")
      .attr("class", "expanded-bay-bg")
      .attr("x", bayX0).attr("y", y)
      .attr("width", bayW).attr("height", h)
      .attr("fill", "#f6f3eb")
      .attr("stroke", NORM.rootStroke)
      .attr("stroke-width", 1.25);
    // 展开湾平直赭褐标题栏（strict rx="0"）
    bay.append("rect")
      .attr("x", bayX0 + 0.6).attr("y", y + 0.6)
      .attr("width", Math.max(10, bayW - 1.2)).attr("height", bayHeaderH - 0.6)
      .attr("fill", NORM.rootShades[1]);
    bay.append("line")
      .attr("x1", bayX0).attr("x2", bayX1)
      .attr("y1", y + bayHeaderH).attr("y2", y + bayHeaderH)
      .attr("stroke", NORM.rootStroke).attr("stroke-width", 0.9);
    // 左侧朱褐细强调线
    bay.append("line")
      .attr("x1", bayX0 + 1).attr("x2", bayX0 + 1)
      .attr("y1", y).attr("y2", y + h)
      .attr("stroke", NORM.accent).attr("stroke-width", 2.2);

    const bayTitle = `▾ 已原位全展：${track.label}（共 ${track.count} 个机构）`;
    bay.append("text")
      .attr("class", "expanded-bay-title")
      .attr("x", bayX0 + 11).attr("y", y + bayHeaderH / 2 + 4.1)
      .attr("font-size", 11.8)
      .style("font-family", LEVEL_FONT_FAMILY)
      .attr("fill", NORM.rootText)
      .text(bayTitle);

    if (warp?.activeSpan) {
      const [ws, we] = warp.activeSpan;
      const warpTag = t("evolution.layered.activeWarpTag", { from: Math.floor(ws), to: Math.floor(we) });
      const wx = bayX0 + 16 + textWidth(bayTitle, 11.8);
      if (wx + textWidth(warpTag, 9.5) < bayX1 - 92) {
        bay.append("text")
          .attr("x", wx).attr("y", y + bayHeaderH / 2 + 3.5)
          .attr("font-size", 9.5)
          .style("font-family", YEAR_FONT_FAMILY)
          .attr("fill", NORM.axisText)
          .text(warpTag);
      }
    }

    const collapseTxt = t("evolution.layered.collapseCluster", { count: track.count });
    const cw = textWidth(collapseTxt, 10) + 14;
    const cx = bayX1 - cw - 7;
    const collapseH = Math.min(17, bayHeaderH - 5);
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
    collapseBtn.append("rect")
      .attr("x", cx).attr("y", y + (bayHeaderH - collapseH) / 2)
      .attr("width", cw).attr("height", collapseH)
      .attr("fill", NORM.subFill)
      .attr("stroke", NORM.accent)
      .attr("stroke-width", 0.95);
    collapseBtn.append("text")
      .attr("x", cx + cw / 2).attr("y", y + bayHeaderH / 2 + 3.4)
      .attr("text-anchor", "middle")
      .attr("font-size", 10)
      .style("font-family", LEVEL_FONT_FAMILY)
      .attr("fill", NORM.accent)
      .text(collapseTxt);

    // 仅隶属本根的簇展开时，在右侧去向空档给出克制直边档案说明框
    if (track.isRootOnly && hasRightDestZone && destX0 != null && h >= 120) {
      const noteW = Math.max(100, plotRight - destX0);
      const noteH = 72;
      const noteY = y + Math.min(80, Math.max(12, (h - noteH) / 3));
      const ng = bay.append("g").attr("class", "expanded-right-note");
      ng.append("rect")
        .attr("x", destX0).attr("y", noteY)
        .attr("width", noteW).attr("height", noteH)
        .attr("fill", "#f6f3eb")
        .attr("stroke", NORM.gapDash)
        .attr("stroke-dasharray", "4.2 2.8")
        .attr("stroke-width", 0.9);
      ng.append("text")
        .attr("x", destX0 + noteW / 2).attr("y", noteY + 25)
        .attr("text-anchor", "middle").attr("font-size", 11.4)
        .style("font-family", LEVEL_FONT_FAMILY).attr("fill", NORM.rootText)
        .text(clipLabel(`${Math.floor(rootEnd ?? 1082)} 改制前均属${clusterModel.rootTitle}`, 11.4, noteW - 18));
      ng.append("text")
        .attr("x", destX0 + noteW / 2).attr("y", noteY + 44)
        .attr("text-anchor", "middle").attr("font-size", 10)
        .attr("fill", NORM.axisText)
        .text(clipLabel(`左侧 ${track.count} 个机构无后续独立外部去向`, 10, noteW - 18));
      ng.append("text")
        .attr("x", destX0 + noteW / 2).attr("y", noteY + 60)
        .attr("text-anchor", "middle").attr("font-size", 9.5)
        .attr("fill", NORM.guideLine)
        .text(clipLabel("单击看侧栏详情 · 双击任意条带进第 3 层详图", 9.5, noteW - 18));
    }

    // 演变链组柔和直边底带与左侧细墨括弧
    for (const group of detail.chainGroups) {
      const gy0 = y + group.top - 2;
      const gy1 = y + group.bottom + 2;
      bay.append("rect")
        .attr("class", "expanded-chain-band")
        .attr("x", bayX0 + 8).attr("y", gy0)
        .attr("width", bayW - 16).attr("height", gy1 - gy0)
        .attr("fill", "#ebe2d2")
        .attr("fill-opacity", 0.36)
        .attr("stroke", NORM.rootStroke)
        .attr("stroke-opacity", 0.25)
        .attr("stroke-width", 0.75);
      bay.append("path")
        .attr("d", `M${bayX0 + 11},${gy0 + 1} H${bayX0 + 8} V${gy1 - 1} H${bayX0 + 11}`)
        .attr("fill", "none")
        .attr("stroke", NORM.rootStroke)
        .attr("stroke-width", 1.2);
    }

    // 预索引簇内改名后继（递进浅赭底色）与多源合成新机构（规范淡缥灰青 `#dde5ea`，如三司勾院/三司都理欠凭由司）
    const incomingMergeCount = new Map();
    const renameTargetIds = new Set();
    const sameRowRenameTargets = new Set();
    const outgoingOpenIds = new Set();
    for (const l of detail.internalLinks) {
      if (l.kind === "merge" || l.kind === "incorporate") {
        incomingMergeCount.set(l.target, (incomingMergeCount.get(l.target) || 0) + 1);
      }
      if (l.kind === "rename") renameTargetIds.add(l.target);
    }
    const synthesizedIds = new Set(
      [...incomingMergeCount.entries()].filter(([, cnt]) => cnt >= 2).map(([id]) => id),
    );
    // 识别同行无缝改名对（左条右敞、右条左敞，交界画规范 `>` 折角）
    for (const row of detail.rows) {
      for (let i = 1; i < row.items.length; i += 1) {
        const prev = row.items[i - 1];
        const curr = row.items[i];
        const link = detail.internalLinks.find((l) => l.source === prev.id && l.target === curr.id && l.kind === "rename");
        if (link && Math.abs(curr.x0 - prev.x1) <= 8) {
          sameRowRenameTargets.add(curr.id);
          outgoingOpenIds.add(prev.id);
        }
      }
    }

    // 分层绘制：先画跨行 S 形流转弯带（底层）→ 再画机构条带与文字（中层）→ 最后画同行 `>` 改名折角（顶层），杜绝遮字
    const bayRibbonLayer = bay.append("g").attr("class", "layered-internal-ribbons");
    const bayBarLayer = bay.append("g").attr("class", "layered-internal-bars");
    const baySeamLayer = bay.append("g").attr("class", "layered-internal-seams");

    const drawnItemBounds = new Map();
    const innerLeft = bayX0 + 12;
    const innerRight = bayX1 - 8;

    for (let rowIdx = 0; rowIdx < detail.rows.length; rowIdx += 1) {
      const row = detail.rows[rowIdx];
      const ry = y + row.y;
      const barY = ry + 1;
      const barH = Math.max(10, row.h - 2);
      for (let itemIdx = 0; itemIdx < row.items.length; itemIdx += 1) {
        const item = row.items[itemIdx];
        const prevItem = row.items[itemIdx - 1] || null;
        const nextItem = row.items[itemIdx + 1] || null;
        const org = item.org;
        const isSelected = selectedIds.has(org.id);
        const isSynth = synthesizedIds.has(org.id);
        const isRenamedTarget = renameTargetIds.has(org.id) && !isSynth;
        const isPermAbol = permanentlyAbolished(model, org);
        const mg = bayBarLayer.append("g")
          .attr("class", `band layered-member-bar${isSelected ? " is-selected" : ""}`)
          .attr("data-entity-id", org.id)
          .style("cursor", "pointer");

        const barFill = isSelected
          ? "#f3e5d7"
          : isSynth
            ? NORM.synthFill
            : isRenamedTarget
              ? NORM.subRenamedFill
              : NORM.subFill;
        const barStroke = isSynth ? NORM.synthStroke : NORM.subStroke;
        const barTextFill = isSynth ? NORM.synthText : NORM.subText;
        const barStartStroke = isSynth ? NORM.synthStroke : NORM.startBar;
        const seamlessMemberRight = Boolean(
          (destSleeve && row.items.length === 1 && !isPermAbol)
          || outgoingOpenIds.has(org.id),
        );

        const { firstX0, lastX1, bestSeg } = drawNormBar(mg, defs, org, x, barY, barH, `exp-${track.key}`, {
          selected: isSelected,
          fill: barFill,
          stroke: barStroke,
          startStroke: barStartStroke,
          clampLeft: innerLeft,
          clampRight: innerRight,
          isPermanentlyAbolished: isPermAbol,
          openRight: seamlessMemberRight,
          omitLeftBorder: sameRowRenameTargets.has(org.id),
        });
        renderRowsMap.set(org.id, { y: ry, y0: ry, y1: ry + row.h });
        drawnItemBounds.set(org.id, {
          x0: firstX0,
          x1: lastX1,
          y0: barY,
          y1: barY + barH,
          cy: ry + row.h / 2,
          h: barH,
          title: org.title,
          isSynth,
        });

        const memberCy = ry + row.h / 2;
        const labelSeg = bestSeg || { x0: firstX0, x1: lastX1, w: Math.max(0, lastX1 - firstX0) };
        const leftBound = prevItem ? Math.min(innerRight, Math.max(innerLeft, x(prevItem.end)) + 6) : innerLeft;
        const rightBound = nextItem ? Math.max(innerLeft, Math.min(innerRight, x(nextItem.start)) - 6) : innerRight;
        const fullMemberW = textWidth(org.title, memberFont);
        let labelRightX = lastX1;
        let insideTitle = "";
        if (fullMemberW <= labelSeg.w - 8) {
          insideTitle = org.title;
          mg.append("text")
            .attr("class", "band-label")
            .attr("x", labelSeg.x0 + labelSeg.w / 2).attr("y", memberCy + memberFont * 0.34)
            .attr("text-anchor", "middle")
            .attr("font-size", memberFont)
            .style("font-family", LEVEL_FONT_FAMILY)
            .attr("fill", barTextFill)
            .text(insideTitle);
          labelRightX = Math.max(lastX1, labelSeg.x0 + labelSeg.w / 2 + fullMemberW / 2);
        } else if (Number.isFinite(labelSeg.x1) && rightBound - labelSeg.x1 - 6 >= fullMemberW) {
          mg.append("text")
            .attr("class", "band-label")
            .attr("x", labelSeg.x1 + 5).attr("y", memberCy + memberFont * 0.34)
            .attr("font-size", memberFont)
            .style("font-family", LEVEL_FONT_FAMILY)
            .attr("fill", barTextFill)
            .text(org.title);
          labelRightX = Math.max(lastX1, labelSeg.x1 + 5 + fullMemberW);
        } else if (Number.isFinite(labelSeg.x0) && labelSeg.x0 - leftBound - 6 >= fullMemberW) {
          mg.append("text")
            .attr("class", "band-label")
            .attr("x", labelSeg.x0 - 5).attr("y", memberCy + memberFont * 0.34)
            .attr("text-anchor", "end")
            .attr("font-size", memberFont)
            .style("font-family", LEVEL_FONT_FAMILY)
            .attr("fill", barTextFill)
            .text(org.title);
        } else {
          insideTitle = clipLabel(org.title, memberFont, labelSeg.w - 8);
          if (insideTitle) {
            mg.append("text")
              .attr("class", "band-label")
              .attr("x", labelSeg.x0 + labelSeg.w / 2).attr("y", memberCy + memberFont * 0.34)
              .attr("text-anchor", "middle")
              .attr("font-size", memberFont)
              .style("font-family", LEVEL_FONT_FAMILY)
              .attr("fill", barTextFill)
              .text(insideTitle);
            labelRightX = Math.max(lastX1, labelSeg.x0 + labelSeg.w / 2 + textWidth(insideTitle, memberFont) / 2);
          } else if (Number.isFinite(labelSeg.x1)) {
            const outFont = Math.max(9.5, memberFont - 0.5);
            const outTitle = clipLabel(org.title, outFont, rightBound - labelSeg.x1 - 6);
            if (outTitle) {
              mg.append("text")
                .attr("class", "band-label")
                .attr("x", labelSeg.x1 + 4).attr("y", memberCy + outFont * 0.34)
                .attr("font-size", outFont)
                .style("font-family", LEVEL_FONT_FAMILY)
                .attr("fill", barTextFill)
                .text(outTitle);
              labelRightX = Math.max(lastX1, labelSeg.x1 + 4 + textWidth(outTitle, outFont));
            }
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

        // 「进入详图 ↗」方正印章（strict rx="0"），仅对复杂机构或当前选中项常驻显示，绝不压字
        const showDrillBtn = Boolean(item.highlightDrill || isSelected);
        const drillTxt = t("evolution.layered.enterDetail");
        const dw = textWidth(drillTxt, 9.2) + 10;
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
          const stampH = Math.min(14, Math.max(11, row.h - 3));
          btn.append("rect")
            .attr("x", px).attr("y", py - stampH / 2)
            .attr("width", dw).attr("height", stampH)
            .attr("fill", isSelected ? NORM.accent : NORM.subFill)
            .attr("stroke", isSelected ? NORM.accent : NORM.rootStroke)
            .attr("stroke-width", 0.8);
          btn.append("text")
            .attr("x", px + dw / 2).attr("y", py + 3)
            .attr("text-anchor", "middle")
            .attr("font-size", 9)
            .style("font-family", LEVEL_FONT_FAMILY)
            .attr("fill", isSelected ? NORM.subFill : NORM.rootText)
            .text(drillTxt);
        };

        if (destSleeve && row.items.length === 1 && Number.isFinite(lastX1)) {
          const contX0 = destSleeve.x0;
          const contX1 = destSleeve.x1;
          const contW = Math.max(60, contX1 - contX0);
          const dr = rect.destRowPositions?.[rowIdx] || { y0: barY, y1: barY + barH, h: barH, cy: memberCy };
          const mStep = item.trail?.at(-1);
          const memberDual = (item.trail || []).filter((s) => Number.isFinite(s.start) && Number.isFinite(mStep?.start) && Math.abs(s.start - mStep.start) < 0.05).length >= 2;
          drawSeamlessAffiliationFlow(mg, {
            fromX: lastX1,
            fromTop: barY,
            fromBot: barY + barH,
            contX0,
            contX1,
            contTop: dr.y0,
            contBot: dr.y1,
            faint: false,
            isDualParent: isDualParent || memberDual,
            groupSrcCy: destSleeve.groupSrcCy,
            groupDy: destSleeve.groupDy,
            groupBiArc: destSleeve.groupBiArc,
          });
          const contLabel = clipLabel(
            `${org.title}（${Number.isFinite(mStep?.start) ? `${Math.floor(mStep.start)} ` : ""}改隶${destSleeve.sleeve.title}）`,
            10.4,
            contW - (showDrillBtn ? dw + 18 : 16),
          );
          if (contLabel) {
            mg.append("text")
              .attr("x", contX0 + 8).attr("y", dr.cy + 3.4)
              .attr("font-size", 10.4).style("font-family", LEVEL_FONT_FAMILY)
              .attr("fill", NORM.subText).text(contLabel);
          }
          if (showDrillBtn) appendMemberDrill(mg, Math.max(contX0 + 4, contX1 - dw - 8), dr.cy);
        } else if (showDrillBtn && Number.isFinite(lastX1)) {
          const afterLabelX = labelRightX + 8;
          const insideRightX = labelSeg.x1 - dw - 4;
          const centeredTitleEnd = labelSeg.x0 + labelSeg.w / 2 + textWidth(insideTitle || "", memberFont) / 2 + 8;
          if (insideTitle && insideRightX >= centeredTitleEnd) {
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

    // 簇内演变流转（严格对齐规范示意图：同行改名用尖角 `>` 折缝；跨行合并/并入/分拆/改置用实心 S 形渐进弯带，彻底清除蓝圆圈与箭头！）
    const KIND_LABEL = { merge: "合并", incorporate: "并入", split: "分拆", rename: "改名", reorganize: "改置" };
    for (const link of detail.internalLinks) {
      const a = drawnItemBounds.get(link.source);
      const b = drawnItemBounds.get(link.target);
      if (!a || !b || !Number.isFinite(a.x0) || !Number.isFinite(b.x0)) continue;
      const kindCn = KIND_LABEL[link.kind] || "演变";
      const yrText = Number.isFinite(link.moment) ? `${Math.floor(link.moment)} 年` : "年代未详";
      const linkTip = `<h3>${escapeHtml(a.title)} → ${escapeHtml(b.title)}</h3>`
        + `<div class="muted">${escapeHtml(yrText)} · ${escapeHtml(kindCn)}${link.inferredTime ? "（时间据上下文推算）" : ""}</div>`;

      if (Math.abs(a.cy - b.cy) < 1) {
        // 同行首尾衔接：改名画规范 `>` 尖角折缝；其余画平滑桥接带
        const seamX = Math.abs(b.x0 - a.x1) <= 8 ? b.x0 : (a.x1 + b.x0) / 2;
        const y0 = Math.min(a.y0, b.y0);
        const y1 = Math.max(a.y1, b.y1);
        const cy = (y0 + y1) / 2;
        if (b.x0 - a.x1 > 1) {
          const gapG = bayRibbonLayer.append("g").attr("class", "layered-internal-ribbon");
          gapG.append("rect")
            .attr("x", a.x1 - 0.5).attr("y", y0)
            .attr("width", b.x0 - a.x1 + 1).attr("height", y1 - y0)
            .attr("fill", link.kind === "reorganize" ? "url(#layered-grad-reorg)" : "#f5efe3");
          gapG.append("line").attr("x1", a.x1).attr("x2", b.x0).attr("y1", y0).attr("y2", y0)
            .attr("stroke", NORM.subStroke).attr("stroke-width", 1.15)
            .attr("stroke-dasharray", link.inferredTime ? "3 2" : null);
          gapG.append("line").attr("x1", a.x1).attr("x2", b.x0).attr("y1", y1).attr("y2", y1)
            .attr("stroke", NORM.subStroke).attr("stroke-width", 1.15)
            .attr("stroke-dasharray", link.inferredTime ? "3 2" : null);
          gapG.on("mouseenter", (event) => showTooltip(event, linkTip))
            .on("mousemove", (event) => showTooltip(event, linkTip))
            .on("mouseleave", hideTooltip);
        }
        if (link.kind === "rename" || Math.abs(b.x0 - a.x1) <= 8) {
          const seamG = drawRenameChevron(baySeamLayer, seamX, y0, y1, {
            leftFill: a.isSynth ? NORM.synthFill : NORM.subFill,
            inferred: link.inferredTime,
          });
          if (seamG) {
            seamG.append("rect")
              .attr("x", seamX - 4).attr("y", y0).attr("width", 10).attr("height", y1 - y0)
              .attr("fill", "transparent");
            seamG.on("mouseenter", (event) => showTooltip(event, linkTip))
              .on("mousemove", (event) => showTooltip(event, linkTip))
              .on("mouseleave", hideTooltip);
          }
        }
        continue;
      }

      // 跨行流转：调用统一编码库绘制实心 S 形渐进弯带 + 平行上下贝塞尔边线（合并/并入/分拆/改置）
      const lx = Number.isFinite(link.moment) ? x(link.moment) : (a.x1 + b.x0) / 2;
      let sx = Math.abs(a.x1 - lx) <= 18 ? a.x1 : Math.max(a.x0, Math.min(a.x1, lx - 6));
      let tx = Math.abs(b.x0 - lx) <= 18 ? b.x0 : Math.max(b.x0, Math.min(b.x1, lx + 6));
      if (tx - sx < 14) {
        const mid = (sx + tx) / 2;
        sx = Math.max(innerLeft, Math.min(a.x1, mid - 7));
        tx = Math.min(innerRight, Math.max(b.x0, sx + 14));
      }
      if (tx <= sx + 4) {
        sx = Math.max(innerLeft, Math.min(a.x1, tx - 12));
      }
      const goingDown = b.cy > a.cy;
      // 若为分拆且来源条带继续向右存续，从面对目标的半幅滑出（对齐左藏库→右藏库分拆规范）
      const srcContinues = link.kind === "split" && a.x1 > sx + 10;
      const sy0 = srcContinues && goingDown ? a.cy : a.y0;
      const sy1 = srcContinues && !goingDown ? a.cy : a.y1;

      const rg = drawFlowRibbon(bayRibbonLayer, {
        sx,
        sy0,
        sy1,
        tx,
        ty0: b.y0,
        ty1: b.y1,
        kind: link.kind,
        synthTarget: b.isSynth,
        inferred: link.inferredTime,
        idPrefix: "layered",
        strokeWidth: 1.15,
      });
      rg.on("mouseenter", (event) => showTooltip(event, linkTip))
        .on("mousemove", (event) => showTooltip(event, linkTip))
        .on("mouseleave", hideTooltip);
    }

    // 簇内未定年机构虚线卡区（strict rx="0"）
    if (detail.undatedMembers.length) {
      const uy = y + h - 32;
      bay.append("line")
        .attr("x1", bayX0 + 10).attr("x2", bayX1 - 10)
        .attr("y1", uy - 4).attr("y2", uy - 4)
        .attr("stroke", NORM.guideLine).attr("stroke-opacity", 0.36).attr("stroke-dasharray", "3.5 3.5");
      let ux = bayX0 + 12;
      const head = t("evolution.layered.undatedPrefix");
      bay.append("text").attr("x", ux).attr("y", uy + 15).attr("font-size", 10.5).attr("fill", NORM.axisText).text(head);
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
          .attr("x", ux).attr("y", uy + 1).attr("width", uw).attr("height", 20)
          .attr("fill", NORM.subFill).attr("stroke", NORM.rootStroke).attr("stroke-width", 1).attr("stroke-dasharray", "4.2 2.8");
        ug.append("text")
          .attr("x", ux + uw / 2).attr("y", uy + 14.5).attr("text-anchor", "middle")
          .attr("font-size", 11).style("font-family", LEVEL_FONT_FAMILY).attr("fill", NORM.subText).text(uOrg.title);
        ux += uw + 6;
      }
    }
  }

  // ── 7. 根内未定年机构（展开时以直边虚线卡片列出）
  if (geo.undatedCells.length) {
    const ug = trackLayer.append("g").attr("class", "undated-institution-list layered-undated-section");
    ug.append("text")
      .attr("x", plotLeft + 8).attr("y", geo.undatedTop + 12)
      .attr("font-size", 11).attr("fill", NORM.axisText)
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
        .attr("fill", NORM.subFill)
        .attr("stroke", isSelected ? NORM.abolishBar : NORM.rootStroke)
        .attr("stroke-width", isSelected ? 1.5 : 1.0)
        .attr("stroke-dasharray", "4.2 2.8");
      card.append("text")
        .attr("x", cell.x + cell.w / 2).attr("y", cell.y + cell.h / 2 + 4)
        .attr("text-anchor", "middle")
        .attr("font-size", 11.5)
        .style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", NORM.subText)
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
