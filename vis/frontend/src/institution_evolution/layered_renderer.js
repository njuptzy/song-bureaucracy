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
  SCHEME_B,
  UNIFORM_BEND_ALPHA,
  UNIFORM_BEND_RADIUS,
  buildBiArcEdgeSegment,
  buildDynamicEncodingLegendItems,
  computeBiArcParams,
  deriveNestedSleevePalette,
  drawActionPill,
  drawBifurcationFork,
  drawContractingRootFrame,
  drawDutyVein,
  drawExpandingShoulderBand,
  drawFlowRibbon,
  drawNormBar,
  drawRenameChevron,
  ensureDualHatchPattern,
  formatBoundedAxisTick,
  installNormDefs,
  pickExternalSleevePalette,
  resolveLinkChangeType,
  solveUniformCorridorCurve,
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
  inCanvasFocus = null,
  detailChannel = "duty",
  hasStaffChannel = false,
  modelXray = false,
  focusContextInfo = null,
  onSelectRootMacro = () => {},
  onCollapseCluster = () => {},
  onReturnCrumb = () => {},
  onSwitchDetailChannel = () => {},
  onToggleModelXray = null,
  onToggleSubordinates = null,
  onClearSubFocus = null,
}) {
  if (!container) return;
  const trail = Array.isArray(breadcrumbTrail) ? breadcrumbTrail : [];
  const showChannelSwitch = layer === "detail" && Boolean(hasStaffChannel);
  const showXraySwitch = layer === "detail" && typeof onToggleModelXray === "function";
  const showFocusCtx = layer === "detail" && Boolean(focusContextInfo?.active || focusContextInfo?.hasSubordinates || inCanvasFocus);
  const shouldShow = layer === "macro" || layer === "expanded" || trail.length > 0 || showChannelSwitch || showXraySwitch || showFocusCtx;
  container.hidden = !shouldShow;
  if (!shouldShow) {
    container.innerHTML = "";
    return;
  }

  const isStandaloneDetail = layer === "detail" && trail.length === 0;
  const badgeKey = layer === "macro"
    ? "evolution.layered.layer1Badge"
    : layer === "expanded"
      ? "evolution.layered.layer2Badge"
      : isStandaloneDetail
        ? "evolution.layered.singleBadge"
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
    if (inCanvasFocus?.trail?.length) {
      inCanvasFocus.trail.forEach((step, idx) => {
        crumbs.push({
          text: idx === 0 && !trail.length ? `← ${step.text}` : step.text,
          clickable: true,
          title: step.title || step.text,
          onClick: step.onClick,
        });
      });
    }
    crumbs.push({ text: rootTitle || String(rootId ?? ""), clickable: false, active: true });
  }

  const hintText = layer === "macro"
    ? t("evolution.layered.macroHint")
    : layer === "expanded"
      ? t("evolution.layered.expandedHint")
      : inCanvasFocus
        ? `原位聚焦「${inCanvasFocus.targetTitle}」（宋韵石青上级框 + 赭金主带） · 点空白 / Esc 返回「${inCanvasFocus.parentLabel}」`
        : showFocusCtx
        ? (focusContextInfo.subordinatesHidden
          ? `本体沿革：仅展示「${rootTitle}」自身演变 · 含 ${focusContextInfo.directSubCount > 0 ? `直属 ${focusContextInfo.directSubCount} 司` : `${focusContextInfo.undatedSubCount} 个未载年下属`}，按需点「展开辖属」查看`
          : focusContextInfo.focusMode === "direct_full"
            ? `直属 ${focusContextInfo.directSubCount} 司已展开 · 点 [展开N司 ▾] 或双击原位打开内部抽屉`
            : focusContextInfo.hasOpenDrawer
              ? `原位抽屉已展开 · 抽屉内单击聚焦子项 · 点 [收起 ▴] 合拢抽屉或「收起辖属」回本体`
              : focusContextInfo.hasSubFocus
                ? `同层原位聚焦 · 簇内单击切详情 · 点空白 / Esc 退回辖属全览`
                : focusContextInfo.hasClusterOverview
                  ? (focusContextInfo.expandedClusterKey
                    ? `原位单簇已展平 · 单击具体机构平滑聚焦 · 点 [收起 ▴] 回到叠卡总览`
                    : `辖属分流总览（${focusContextInfo.directSubCount} 司收束为 ${focusContextInfo.overviewTrackCount} 轨） · 点 [×N ▸] 原位展开该簇 · 单击单司或外部青绿框看详图`)
                  : `辖属全览（直属 ${focusContextInfo.directSubCount} 司） · 单击某司聚焦其分合链 · 点 [展开N司 ▾] 原位开抽屉`)
        : isStandaloneDetail
          ? t("evolution.layered.singleHint")
          : t("evolution.layered.detailHint");

  container.replaceChildren();
  const doc = container.ownerDocument;

  const badge = doc.createElement("span");
  badge.className = isStandaloneDetail ? "evo-layer-badge is-detail is-single" : `evo-layer-badge is-${layer}`;
  badge.textContent = t(badgeKey);
  container.appendChild(badge);

  if (!isStandaloneDetail) {
    const prefix = doc.createElement("span");
    prefix.className = "evo-crumb-prefix";
    prefix.textContent = "路径：";
    container.appendChild(prefix);
  }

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

  if (showChannelSwitch) {
    const switcher = doc.createElement("div");
    switcher.className = "evo-channel-switch";
    switcher.setAttribute("role", "group");
    switcher.setAttribute("aria-label", "单体详图视角切换");
    for (const [key, text] of [["duty", "职事版"], ["staff", "编制版"], ["both", "职事+编制"]]) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = `evo-channel-btn${detailChannel === key ? " is-active" : ""}`;
      btn.setAttribute("aria-pressed", detailChannel === key ? "true" : "false");
      btn.textContent = text;
      btn.addEventListener("click", (event) => {
        event.stopPropagation();
        onSwitchDetailChannel(key);
      });
      switcher.appendChild(btn);
    }
    right.appendChild(switcher);
  }
  if (inCanvasFocus && typeof inCanvasFocus.onExitPrev === "function") {
    const exitFocusBtn = doc.createElement("button");
    exitFocusBtn.type = "button";
    exitFocusBtn.className = "evo-channel-btn evo-reset-focus-btn";
    exitFocusBtn.title = `平滑退回「${inCanvasFocus.parentLabel}」（快捷键 Esc 或点击空白处）`;
    exitFocusBtn.textContent = `← 返回${inCanvasFocus.parentLabel}`;
    exitFocusBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      inCanvasFocus.onExitPrev();
    });
    right.appendChild(exitFocusBtn);
  }
  if (showFocusCtx && focusContextInfo?.hasSubordinates && typeof onToggleSubordinates === "function") {
    const subsOpen = !focusContextInfo.subordinatesHidden;
    const subToggleBtn = doc.createElement("button");
    subToggleBtn.type = "button";
    subToggleBtn.className = `evo-channel-btn evo-sub-toggle-btn${subsOpen ? " is-active" : ""}`;
    subToggleBtn.setAttribute("aria-pressed", subsOpen ? "true" : "false");
    const countLabel = focusContextInfo.directSubCount > 0
      ? `${focusContextInfo.directSubCount} 司`
      : `${focusContextInfo.undatedSubCount} 未载年`;
    subToggleBtn.title = subsOpen
      ? `收起全部下属，回到「${rootTitle}」纯粹本体沿革视图`
      : `在原位平滑展开「${rootTitle}」的直属下级全览（${countLabel}）`;
    subToggleBtn.textContent = subsOpen ? "收起辖属 ▴" : `展开辖属 (${countLabel}) ▾`;
    subToggleBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      onToggleSubordinates();
    });
    right.appendChild(subToggleBtn);
  }
  if (showFocusCtx && !inCanvasFocus && focusContextInfo && !focusContextInfo.subordinatesHidden && (focusContextInfo.isCompressed || focusContextInfo.hasOpenDrawer) && typeof onClearSubFocus === "function") {
    const resetFocusBtn = doc.createElement("button");
    resetFocusBtn.type = "button";
    resetFocusBtn.className = "evo-channel-btn evo-reset-focus-btn";
    resetFocusBtn.title = "收起当前聚焦下属或子抽屉，丝滑退回辖属全览（快捷键 Esc 或点击空白处）";
    resetFocusBtn.textContent = "还原全览";
    resetFocusBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      onClearSubFocus();
    });
    right.appendChild(resetFocusBtn);
  }
  if (showXraySwitch) {
    const xrayBtn = doc.createElement("button");
    xrayBtn.type = "button";
    xrayBtn.className = `evo-channel-btn evo-xray-btn${modelXray ? " is-active" : ""}`;
    xrayBtn.setAttribute("aria-pressed", modelXray ? "true" : "false");
    xrayBtn.title = "显隐「稳态时间片 S_k + 膨胀交界缝 Δ_k」数学模型骨架图层";
    xrayBtn.textContent = modelXray ? "关闭模型透视" : "模型透视";
    xrayBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      onToggleModelXray(!modelXray);
    });
    right.appendChild(xrayBtn);
  }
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
 * 格式化外部上级承接年份（单年返回 `1082`，跨年聚类返回 `1077–1082`，不隐瞒真实年份跨度）。
 */
function formatTransferYearSpan(firstMoment, maxMoment = null) {
  if (!Number.isFinite(firstMoment)) return "";
  const y0 = Math.floor(firstMoment);
  if (Number.isFinite(maxMoment)) {
    const y1 = Math.floor(maxMoment);
    if (y1 > y0 + 1) return `${y0}–${y1}`;
  }
  return `${y0}`;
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
  transitionEnd = null,
  earlyTransitionWindows = null,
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
  const mappedDestX0 = hasRightDestZone && Number.isFinite(transitionEnd)
    ? Math.max(rootRightX + 56, Math.min(plotRight - 144, x(transitionEnd)))
    : null;
  let destX0 = hasRightDestZone
    ? (mappedDestX0 ?? Math.max(rootRightX + 64, Math.min(plotRight - 144, rootRightX + 86)))
    : null;

  // 识别第 1 层可脱离根框底缘的早退收口组（仅未展开且存在足够横距时启用，展开态自动回退常规展开湾）
  const activeEarlyBundles = [];
  const detachedEarlyTrackKeys = new Set();
  if (!expandedClusterKey && hasRightDestZone && Array.isArray(clusterModel.earlyExitBundles)) {
    for (const bundle of clusterModel.earlyExitBundles) {
      if (!Number.isFinite(bundle.exitMoment)) continue;
      const rawExitX = x(bundle.exitMoment);
      if (rootRightX - rawExitX < 110) continue;
      activeEarlyBundles.push(bundle);
      for (const k of bundle.midTrackKeys || []) detachedEarlyTrackKeys.add(k);
      for (const k of bundle.downstreamTrackKeys || []) detachedEarlyTrackKeys.add(k);
    }
  }

  // 建立轨道键 -> 所属右侧最终外部套框 ID 映射（仅针对右侧去向列套框；
  // 早退底缘收口区轨道归 earlyExitLayouts 独立渲染，展开态时 bottom_destination 自动恢复进右侧列）
  const destSleeveByTrack = new Map();
  const midEraSleeveByTrack = new Map();
  const sleeveById = new Map();
  for (const sleeve of clusterModel.externalSleeves || []) {
    sleeveById.set(sleeve.id, sleeve);
    if (sleeve.role === "destination" || (sleeve.role === "bottom_destination" && expandedClusterKey != null)) {
      for (const k of sleeve.trackKeys) {
        if (!detachedEarlyTrackKeys.has(k)) destSleeveByTrack.set(k, sleeve.id);
      }
    } else if (sleeve.role === "mid_era") {
      for (const k of sleeve.trackKeys) {
        if (!detachedEarlyTrackKeys.has(k)) midEraSleeveByTrack.set(k, sleeve);
      }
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
    const rootOnlyIdx = tracksLayout.findIndex((r) => r.track?.isRootOnly);
    const runSpecs = contiguousRuns.map(({ sid, rects }) => {
      const sleeve = sleeveById.get(sid);
      const sm = sleeveMetricsFor(sid);
      const ranges = rects.map(visRangeOf);
      const srcTop = ranges[0].top;
      const srcBot = ranges.at(-1).bot;
      const bodySpan = Math.max(12, srcBot - srcTop);
      const boxH = Math.max(sm.headH + 10, sm.headH + (sm.compact ? 2 : 3) + bodySpan + sm.padBottom);
      const firstTrackIdx = tracksLayout.indexOf(rects[0]);
      return { sid, sleeve, sm, rects, ranges, srcTop, srcBot, bodySpan, boxH, firstTrackIdx };
    }).filter((sp) => sp.sleeve && sp.rects.length);

    const successorId = rootPhases?.terminalExit?.to?.[0]?.id ?? null;
    const successorPalette = successorId != null ? pickExternalSleevePalette(successorId) : EXT_SLEEVE_PALETTE;
    let prevBottom = minSleeveTop - (runSpecs[0]?.sm.groupGap ?? SLEEVE_GROUP_GAP);
    let prevPaletteKey = successorId != null ? successorPalette.key : null;
    for (let spIdx = 0; spIdx < runSpecs.length; spIdx += 1) {
      const sp = runSpecs[spIdx];
      const { sleeve, sm, rects, ranges, srcTop, srcBot, firstTrackIdx } = sp;
      const hasOuterParent = Boolean(sleeve.parentSleeveId && sleeve.parentSleeveTitle);
      const outerHeadH = hasOuterParent ? (sm.compact ? 12 : 16) : 0;
      const outerPadBot = hasOuterParent ? (sm.compact ? 3 : SCHEME_B.bottomPadInner) : 0;
      const topPad = sm.compact ? 2 : 3;
      const headerOffset = outerHeadH + sm.headH + topPad;
      // 严禁改隶外袖与原轨道水平直连；仅允许位于「仅隶属根机构」上方的 Band 2（或顶栏承接关联外袖）
      // 向上轻折入顶栏下，其下方的常规去向（Band 4）一律统一向下平行折出，完整保留「仅隶属根机构」右侧呼吸留白。
      const minUpShift = sm.compact ? 12 : 14;
      const minDownShift = sm.compact ? 16 : 24;
      const maxUpShift = sm.compact ? 24 : 34;
      const allowUpBend = (rootOnlyIdx >= 0 && firstTrackIdx >= 0 && firstTrackIdx < rootOnlyIdx)
        || sleeve.parentSleeveId === successorId
        || rects.some((r) => r.track?.coLinksTerminalSuccessor)
        || (rootOnlyIdx < 0 && spIdx === 0);
      const earliestY0 = Math.max(prevBottom + sm.groupGap, minSleeveTop);
      const earliestDy = (earliestY0 + headerOffset) - srcTop;
      let y0;
      if (allowUpBend && earliestDy <= -minUpShift) {
        y0 = Math.max(earliestY0, srcTop - maxUpShift - headerOffset);
      } else if (earliestDy < minDownShift) {
        y0 = Math.max(earliestY0, srcTop + minDownShift - headerOffset);
      } else {
        y0 = earliestY0;
      }
      const innerY0 = y0 + outerHeadH;
      const firstDestTop = innerY0 + sm.headH + topPad;
      const sleeveShiftY = firstDestTop - srcTop;

      // 真实转隶起始横坐标：晚于根终结期的转隶（如 1084.8 改隶入内内侍省）按真实年份顺移，同时保底可读宽度
      let sleeveX0 = destX0;
      if (Number.isFinite(sleeve.firstMoment) && Number.isFinite(effectiveRootEnd) && sleeve.firstMoment > effectiveRootEnd + 1.2) {
        const realX = x(sleeve.firstMoment);
        if (realX > destX0 + 4 && plotRight - realX >= 110) sleeveX0 = realX;
      }
      const innerX0 = hasOuterParent ? sleeveX0 + SCHEME_B.sharedStartIndent : sleeveX0;

      const trackCenters = [];
      rects.forEach((r, idx) => {
        const rg = ranges[idx];
        if (r.isExpanded && r.detail?.rows?.length) {
          const rowPositions = r.detail.rows.map((row) => {
            const rh = Math.max(10, row.h - 2);
            const srcRowTop = r.y + row.y + 1;
            const ry0 = srcRowTop + sleeveShiftY;
            trackCenters.push(srcRowTop + rh / 2);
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
          trackCenters.push((rg.top + rg.bot) / 2);
          r.destCont = { y0: ky0, y1: ky0 + kh, h: kh, cy: ky0 + kh / 2 };
        }
      });

      const lastDestBot = rects.at(-1).destCont.y1;
      const innerY1 = Math.max(innerY0 + sm.headH + 10, lastDestBot + sm.padBottom);
      const y1 = innerY1 + outerPadBot;
      const outerPalette = hasOuterParent
        ? (sleeve.parentSleeveId === successorId
          ? successorPalette
          : pickExternalSleevePalette(sleeve.parentSleeveId, { usedAdjacentKey: prevPaletteKey }))
        : null;
      const palette = hasOuterParent
        ? deriveNestedSleevePalette(outerPalette)
        : pickExternalSleevePalette(sleeve.id, { usedAdjacentKey: prevPaletteKey });
      prevPaletteKey = (outerPalette || palette).key;

      const firstTrackCy = trackCenters.length ? trackCenters[0] : (srcTop + srcBot) / 2;
      const lastTrackCy = trackCenters.length ? trackCenters.at(-1) : firstTrackCy;
      const groupSrcCy = (srcTop + srcBot) / 2;
      sleeveLayouts.push({
        sleeve,
        palette,
        outerPalette,
        hasOuterParent,
        outerHeadH,
        headH: sm.headH,
        compact: sm.compact,
        outerX0: sleeveX0,
        x0: innerX0,
        x1: plotRight,
        y0,
        innerY0,
        innerY1,
        y1,
        groupSrcCy,
        firstTrackCy,
        lastTrackCy,
        spanY: Math.max(0, lastTrackCy - firstTrackCy),
        groupDy: sleeveShiftY,
        groupBiArc: null,
        corridorCurve: null,
        isPreOnly: false,
        rects,
      });
      prevBottom = y1;
    }

    // 依据所有外袖的真实垂直落差确定走廊宽度：若时间轴 warp 已在 [rootEnd, transitionEnd] 内分配真实改制转折窗，
    // 严格把 destX0 锁在 x(transitionEnd) 上，绝不向右漂移错年，再统一求解该走廊内唯一的 `(alpha, radius)`。
    if (sleeveLayouts.length) {
      let finalCorridorW;
      if (mappedDestX0 != null) {
        destX0 = mappedDestX0;
        finalCorridorW = Math.max(56, destX0 - rootRightX);
      } else {
        const targetTan = Math.tan(UNIFORM_BEND_ALPHA);
        const targetTanHalf = Math.tan(UNIFORM_BEND_ALPHA / 2);
        let idealCorridorW = 78;
        for (const sl of sleeveLayouts) {
          const D = Math.abs(sl.groupDy);
          const bendW = 2 * UNIFORM_BEND_RADIUS * targetTanHalf + D / targetTan;
          const stagW = Math.min(28, sl.spanY * targetTanHalf);
          idealCorridorW = Math.max(idealCorridorW, bendW + stagW + 6);
        }
        const maxCorridorW = Math.max(72, Math.min(124, plotRight - rootRightX - 160));
        finalCorridorW = Math.max(64, Math.min(maxCorridorW, Math.ceil(idealCorridorW)));
        destX0 = rootRightX + finalCorridorW;
      }
      for (const sl of sleeveLayouts) {
        let sx0 = destX0;
        if (Number.isFinite(sl.sleeve.firstMoment) && Number.isFinite(effectiveRootEnd) && sl.sleeve.firstMoment > effectiveRootEnd + 1.2) {
          const realX = x(sl.sleeve.firstMoment);
          if (realX > destX0 + 4 && plotRight - realX >= 110) sx0 = realX;
        }
        sl.outerX0 = sx0;
        sl.x0 = sl.hasOuterParent ? sx0 + SCHEME_B.sharedStartIndent : sx0;
      }
      const corridorCurve = solveUniformCorridorCurve(
        sleeveLayouts.map((sl) => ({ dy: sl.groupDy, spanY: sl.spanY })),
        finalCorridorW,
        { defaultAlpha: UNIFORM_BEND_ALPHA, defaultRadius: UNIFORM_BEND_RADIUS, maxHalfHeight: 11 },
      );
      for (const sl of sleeveLayouts) {
        sl.corridorCurve = corridorCurve;
        sl.groupBiArc = computeBiArcParams(sl.x0 - rootRightX, sl.groupDy, 10.5, {
          uniformSlope: true,
          targetAlpha: corridorCurve.alpha,
          targetRadius: corridorCurve.radius,
        });
      }
    }
  }

  // 计算行内独立外部套框：
  // 1) 无右侧去向区时（贯穿 960–1280 的根机构）：pre_entry 落左侧空档，post_exit 落右侧空档；
  // 2) 有右侧去向区但属于未纳入底缘收口的 mid_era 套框：留在真实历史时段，绝不推进右侧列。
  const inlineSleeveLayouts = [];
  let prevInlinePalKey = null;
  for (const rect of tracksLayout) {
    if (rect.isExpanded || !rect.track.trail?.length || detachedEarlyTrackKeys.has(rect.track.key)) continue;
    const { track } = rect;
    const isMidEraTerminal = hasRightDestZone && midEraSleeveByTrack.has(track.key);
    if (!hasRightDestZone && track.isPreEntry) {
      const barLeft = x(track.minStart);
      const ix0 = plotLeft + 8;
      const ix1 = barLeft - 20;
      if (ix1 - ix0 < 88) continue;
      const pal = pickExternalSleevePalette(track.trail[0].parentId, { usedAdjacentKey: prevInlinePalKey });
      prevInlinePalKey = pal.key;
      inlineSleeveLayouts.push({
        side: "left",
        track,
        rect,
        palette: pal,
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
      const pal = pickExternalSleevePalette(track.primaryExternalId ?? track.trail[0].parentId, { usedAdjacentKey: prevInlinePalKey });
      prevInlinePalKey = pal.key;
      inlineSleeveLayouts.push({
        side: "right",
        isMidEra: isMidEraTerminal,
        track,
        rect,
        palette: pal,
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
  let prevMidPalKey = null;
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
    const pal = pickExternalSleevePalette(ms.id, { usedAdjacentKey: prevMidPalKey });
    prevMidPalKey = pal.key;
    midSleeveLayouts.push({
      sleeve: ms,
      palette: pal,
      x0: mx0,
      x1: mx1,
      y0,
      y1,
      rects,
    });
  }

  // 计算根框底缘早退收口区几何（如 1005 改隶都大提举在京诸司库务司 → 1071 改隶将作监）：
  // 根外框在 exitX 处底缘平滑向上收口，早退轨道向下弯出至根框之外的独立中段外框与底部承接外框（含宋初左虚延）
  const earlyExitLayouts = [];
  const earlyTrackInfoByKey = new Map();
  let earlyZoneBottom = Math.max(
    rootContainerBottom,
    sleeveLayouts.length ? Math.max(...sleeveLayouts.map((s) => s.y1)) : rootContainerBottom,
  );
  if (activeEarlyBundles.length) {
    let usedPalKey = sleeveLayouts.at(-1)?.palette?.key ?? null;
    for (const bundle of activeEarlyBundles) {
      const midRects = (bundle.midTrackKeys || []).map((k) => trackRectByKey.get(k)).filter(Boolean);
      const downRects = (bundle.downstreamTrackKeys || []).map((k) => trackRectByKey.get(k)).filter(Boolean);
      const allBundleRects = [...midRects, ...downRects];
      if (!allBundleRects.length) continue;

      const exitX = Math.max(plotLeft + 116, Math.min(rootRightX - 110, x(bundle.exitMoment)));
      const contractedBottom = Math.max(rootStripTop + rootStripH + 24, allBundleRects[0].y - 6);
      const rowSpans = allBundleRects.map((r) => {
        const srcTop = r.track.kind === "stacked_cluster" ? r.y : r.y + 2;
        const srcH = r.track.kind === "stacked_cluster" ? (r.h - 6) : Math.max(12, r.h - 4);
        return { r, srcTop, srcBot: srcTop + srcH, srcH, srcCy: srcTop + srcH / 2 };
      });
      const firstSrcTop = rowSpans[0].srcTop;
      const firstSrcCy = rowSpans[0].srcCy;
      const lastSrcCy = rowSpans.at(-1).srcCy;
      const bundleSpanY = Math.max(0, lastSrcCy - firstSrcCy);
      // 同一早退中段外框内所有行采用完全一致的垂直落差 midShiftY 与原始带厚，确保双/多条早退弯带严格等落差平行
      const minMidY0 = contractedBottom + 10;
      const midShiftY = Math.max(24, (minMidY0 + SLEEVE_HEAD_H + 3) - firstSrcTop);
      const midY0 = firstSrcTop + midShiftY - SLEEVE_HEAD_H - 3;
      const exitWin = Array.isArray(earlyTransitionWindows)
        ? earlyTransitionWindows.find((w) => w.kind === "exit" && w.midSleeveId === bundle.midSleeveId)
        : null;
      const targetTan = Math.tan(UNIFORM_BEND_ALPHA);
      const targetTanHalf = Math.tan(UNIFORM_BEND_ALPHA / 2);
      const idealMidCorridor = Math.ceil(
        2 * UNIFORM_BEND_RADIUS * targetTanHalf + midShiftY / targetTan + Math.min(26, bundleSpanY * targetTanHalf) + 8,
      );
      const maxMidCorridor = Math.max(46, Math.min(76, rootRightX - exitX - 120));
      const midCorridorW = exitWin
        ? Math.max(42, Math.min(82, x(exitWin.end) - exitX))
        : Math.max(46, Math.min(maxMidCorridor, idealMidCorridor));
      const midX0 = Math.min(rootRightX - 72, exitX + midCorridorW);
      const midX1 = rootRightX - 4;
      const midPal = pickExternalSleevePalette(bundle.midSleeveId, { usedAdjacentKey: usedPalKey });
      usedPalKey = midPal.key;

      const midRows = [];
      for (const item of rowSpans) {
        const { r, srcTop, srcBot } = item;
        const isDownstream = downRects.includes(r);
        const rowEntry = {
          rect: r,
          track: r.track,
          isDownstream,
          srcTop,
          srcBot,
          midTop: srcTop + midShiftY,
          midBot: srcBot + midShiftY,
          exitX,
        };
        midRows.push(rowEntry);
        earlyTrackInfoByKey.set(r.track.key, { exitX, bundle, rowEntry });
      }
      const midY1 = midRows.at(-1).midBot + SLEEVE_PAD_BOTTOM;
      earlyZoneBottom = Math.max(earlyZoneBottom, midY1);

      const bottomSleeves = [];
      let curBotTop = Math.max(midY1 + 10, earlyZoneBottom + 8);
      const ROW_BODY_H = 21;
      for (const rowEntry of midRows.filter((item) => item.isDownstream)) {
        const dSleeve = sleeveById.get(rowEntry.track.primaryExternalId);
        if (!dSleeve) continue;
        const handoffMoment = Number.isFinite(dSleeve.firstMoment) ? dSleeve.firstMoment : (effectiveRootEnd ?? 1082) - 10;
        const handoffWin = Array.isArray(earlyTransitionWindows)
          ? earlyTransitionWindows.find((w) => w.kind === "handoff" && w.sleeveId === dSleeve.id)
          : null;
        const handoffX = Math.max(midX0 + 82, Math.min(midX1 - 12, x(handoffMoment)));
        const rowH = Math.max(16, rowEntry.midBot - rowEntry.midTop);
        const botRowTop = curBotTop + 4;
        const botRowBot = botRowTop + rowH;
        const dropDy = botRowTop - rowEntry.midTop;
        const targetDropDx = handoffWin
          ? Math.max(40, Math.min(92, x(handoffWin.end) - handoffX))
          : 180;
        const dropParams = computeBiArcParams(targetDropDx, dropDy, rowH / 2, {
          uniformSlope: true,
          targetAlpha: UNIFORM_BEND_ALPHA,
          targetRadius: UNIFORM_BEND_RADIUS,
        });
        const botTrackX0 = handoffWin
          ? Math.min(rootRightX - 4, Math.max(handoffX + 40, x(handoffWin.end)))
          : Math.min(plotRight - 170, handoffX + Math.ceil(dropParams.bendW || 44) + 6);
        const botStripTop = botRowBot + 4;
        const botStripH = 22;
        const botY1 = botStripTop + botStripH;
        const dPal = pickExternalSleevePalette(dSleeve.id, { usedAdjacentKey: usedPalKey });
        usedPalKey = dPal.key;
        const epStart = dSleeve.spans?.length ? Math.min(...dSleeve.spans.map((s) => s.start)) : null;
        bottomSleeves.push({
          sleeve: dSleeve,
          palette: dPal,
          rowEntry,
          handoffX,
          handoffMoment,
          botTrackX0,
          y0: curBotTop,
          botRowTop,
          botRowBot,
          botStripTop,
          botStripH,
          y1: botY1,
          epStart,
          dropParams,
        });
        curBotTop = botY1 + 8;
        earlyZoneBottom = Math.max(earlyZoneBottom, botY1);
      }
      void ROW_BODY_H;

      earlyExitLayouts.push({
        bundle,
        exitX,
        contractedBottom,
        midX0,
        midX1,
        midY0,
        midY1,
        palette: midPal,
        midRows,
        bottomSleeves,
      });
    }
  }

  // 根内未定年机构虚线卡区 + 第 1 层底部克制沿革概览卡片
  const maxSleeveBottom = sleeveLayouts.length
    ? Math.max(...sleeveLayouts.map((s) => s.y1))
    : rootContainerBottom;
  const contentBottom = Math.max(rootContainerBottom, maxSleeveBottom, earlyZoneBottom);
  const showSummaryCard = !expandedClusterKey && Boolean(rootPhases?.segments?.length) && clusterModel.tracks.length >= 2;
  const summaryCardTop = showSummaryCard ? contentBottom + 10 : null;
  const summaryCardH = showSummaryCard ? 46 : 0;
  const afterSummaryBottom = showSummaryCard ? (summaryCardTop + summaryCardH + 4) : contentBottom;

  const undatedCells = [];
  const undatedPool = showUndated ? clusterModel.rootUndated : [];
  let undatedTop = afterSummaryBottom;
  let finalY = afterSummaryBottom;
  if (undatedPool.length) {
    undatedTop = afterSummaryBottom + 8;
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

  const bottom = Math.max(finalY + 14, rootStripTop + rootStripH + 80);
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
    earlyExitLayouts,
    earlyTrackInfoByKey,
    showSummaryCard,
    summaryCardTop,
    summaryCardH,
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
  transitionEnd = null,
  earlyTransitionWindows = null,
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
  selectedExternalId = null,
  actions = {},
}) {
  const geo = measureLayeredView({
    model,
    clusterModel,
    expandedClusterKey,
    rootPhases,
    rootEnd,
    transitionEnd,
    earlyTransitionWindows,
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

  // ── 1. 顶部防重叠年份标尺 + 背景辅助虚线（严格禁止对起止未载/延存宋末标裸点 960/1279，统一改为区间刻度）
  const rootOrgForAxis = (clusterModel.rootIds || []).map((id) => model?.orgById?.get(id)).find(Boolean) || null;
  const rootStartPossible = (rootOrgForAxis?.existence || []).find(
    (part) => part.state === "possible" && part.start <= shownRange[0] + 0.5,
  );
  const firstExactPhaseBoundary = rootPhases.segments.find((seg) => seg.from > shownRange[0] + 0.5)?.from
    ?? (rootStartPossible ? rootStartPossible.end : null);
  const startIsBounded = Boolean(rootStartPossible || (shownRange[0] <= 960.5 && !rootPhases.segments[0]?.startAttested));
  const lastRootSegForAxis = rootPhases.segments.at(-1) || null;
  const endIsBounded = Boolean(hasRightDestZone || (!lastRootSegForAxis?.endAbolished && shownRange[1] >= 1278.5));
  const lastExactAnchor = hasRightDestZone
    ? (rootEnd ?? lastRootSegForAxis?.to ?? 1082)
    : (rootPhases.segments.at(-1)?.from ?? shownRange[0]);

  const rulerCandidates = [];
  const addTick = (moment, label, priority = 1, rawMoment = moment) => {
    if (!Number.isFinite(moment)) return;
    if (moment < shownRange[0] - 0.1 || moment > shownRange[1] + 0.1) return;
    rulerCandidates.push({ moment, rawMoment, px: x(moment), label, priority, customLabel: label != null });
  };
  addTick(
    shownRange[0],
    formatBoundedAxisTick(shownRange[0], {
      isStart: true,
      isBounded: startIsBounded,
      boundStart: shownRange[0],
      boundEnd: firstExactPhaseBoundary,
      fallbackEnd: rootStartPossible?.end ?? null,
    }),
    3,
  );
  for (const seg of rootPhases.segments) {
    if (seg.from > shownRange[0] + 0.5) addTick(seg.from, null, seg.boundaryKind === "rename" ? 2 : 1);
    if (seg.endAbolished) addTick(seg.to, `${Math.floor(seg.to)}`, 3);
  }
  for (const ms of geo.midSleeveLayouts) {
    if (Number.isFinite(ms.sleeve.startMoment)) addTick(ms.sleeve.startMoment, `${Math.floor(ms.sleeve.startMoment)}`, 2);
  }
  for (const ee of geo.earlyExitLayouts || []) {
    if (Number.isFinite(ee.bundle?.exitMoment)) addTick(ee.bundle.exitMoment, `${Math.floor(ee.bundle.exitMoment)}`, 2);
    for (const bs of ee.bottomSleeves || []) {
      if (Number.isFinite(bs.handoffMoment)) addTick(bs.handoffMoment, `${Math.floor(bs.handoffMoment)}`, 2);
    }
  }
  if (hasRightDestZone && Number.isFinite(rootEnd)) {
    addTick(rootEnd, `${Math.floor(rootEnd)}`, 3);
    if (Number.isFinite(transitionEnd) && transitionEnd > rootEnd + 0.05) {
      addTick(transitionEnd, `${Math.ceil(transitionEnd)}`, 2);
      for (let yr = Math.ceil((transitionEnd + 22) / 50) * 50; yr <= shownRange[1] - 20; yr += 50) {
        addTick(yr, `${yr}`, 1);
      }
    }
  }
  addTick(
    shownRange[1],
    formatBoundedAxisTick(shownRange[1] - 1, {
      isEnd: true,
      isBounded: endIsBounded,
      boundStart: lastExactAnchor,
      boundEnd: Math.floor(shownRange[1] - 1),
    }),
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

  // ── 2. 根机构古铜暖金父框（方案 B 留白 + 早退底缘平滑收口 + 终止朱砂 `|` 只封墙体绝不切断外流通道）
  const { rootStripTop, rootStripH, rootRightX, destX0, rootContainerBottom } = geo;
  const rootFrameW = Math.max(60, rootRightX - plotLeft);
  const rootDashEndX = rootStartPossible
    ? Math.min(plotLeft + Math.min(rootFrameW * 0.24, 96), Math.max(plotLeft + 24, x(rootStartPossible.end)))
    : plotLeft;

  const lastRootSeg = rootPhases.segments.at(-1) || null;
  const rootContinuesRight = !hasRightDestZone && Boolean(lastRootSeg && !lastRootSeg.endAbolished && rootRightX >= plotRight - 4);
  const usedLegendKeys = new Set();
  if (rootDashEndX > plotLeft + 2) usedLegendKeys.add("possible");
  if (lastRootSeg?.endAbolished) usedLegendKeys.add("abolish");
  if (rootPhases.segments.some((s, i) => i > 0 && s.boundaryKind === "rename")) usedLegendKeys.add("rename");

  // 计算底部早退轨迹的顺势收口阶梯：优先接入 earlyExitLayouts 的真实早退分界点，外框底缘于 exitX 处平滑向上收口
  const rootSteps = [{ x: plotLeft, bottomY: rootContainerBottom }];
  if (!expandedClusterKey && hasRightDestZone && geo.earlyExitLayouts?.length) {
    const sortedEarly = [...geo.earlyExitLayouts].sort((a, b) => a.exitX - b.exitX);
    let curBot = rootContainerBottom;
    for (const ee of sortedEarly) {
      if (ee.contractedBottom < curBot - 4 && ee.exitX > (rootSteps.at(-1)?.x ?? plotLeft) + 18) {
        rootSteps.push({ x: ee.exitX, bottomY: ee.contractedBottom });
        curBot = ee.contractedBottom;
      }
    }
  } else if (!expandedClusterKey && hasRightDestZone && Number.isFinite(rootEnd)) {
    const activeCutoff = rootEnd - 8;
    const earlyBottomExits = [];
    for (let i = geo.tracksLayout.length - 1; i >= 0; i -= 1) {
      const tr = geo.tracksLayout[i];
      const hasMid = geo.midSleeveLayouts.some((ms) => ms.rects.includes(tr))
        || geo.inlineSleeveLayouts.some((ins) => ins.rect === tr && ins.isMidEra);
      if (!hasMid && Number.isFinite(tr.track.maxEnd) && tr.track.maxEnd < activeCutoff) {
        earlyBottomExits.push({ exitX: Math.max(plotLeft + 80, Math.min(rootRightX - 24, x(tr.track.maxEnd) + 6)), topY: tr.y });
      } else {
        break;
      }
    }
    earlyBottomExits.sort((a, b) => a.exitX - b.exitX);
    let curBot = rootContainerBottom;
    for (const ex of earlyBottomExits) {
      const nextBot = Math.max(rootStripTop + rootStripH + 24, ex.topY - 3);
      if (nextBot < curBot - 4 && ex.exitX > (rootSteps.at(-1)?.x ?? plotLeft) + 18) {
        rootSteps.push({ x: ex.exitX, bottomY: nextBot });
        curBot = nextBot;
      }
    }
  }

  // 收集所有穿过 rootRightX 的外流通道开口 `[y0, y1]`，确保终止朱砂 `|` 只封墙体不切外流带与核心职事脉线
  const outflowOpenings = [];
  const coreSubtreeRect = !expandedClusterKey && geo.tracksLayout[0]?.track?.isSubtreeGroup ? geo.tracksLayout[0] : null;
  if (geo.hasSuccessorBand && rootPhases.terminalExit?.to?.length) {
    if (coreSubtreeRect) {
      const coreCy = coreSubtreeRect.y + (coreSubtreeRect.h - 6) / 2;
      outflowOpenings.push([Math.min(rootStripTop + rootStripH * 0.4, coreCy - 4), coreCy + 5]);
    } else {
      outflowOpenings.push([rootStripTop + rootStripH * 0.3, rootStripTop + rootStripH * 0.72]);
    }
  }
  for (const r of geo.tracksLayout) {
    if (r.destSleeveId == null) continue;
    if (r.isExpanded && r.detail?.rows?.length) {
      for (const row of r.detail.rows) {
        outflowOpenings.push([r.y + row.y + 0.5, r.y + row.y + Math.max(10, row.h - 2) + 1.5]);
      }
    } else {
      const pad = r.track.kind === "stacked_cluster" ? 0 : (r.isCompactContext ? 1 : 2);
      const bh = r.track.kind === "stacked_cluster"
        ? (r.isCompactContext ? Math.max(13, r.h - 2) : r.h - 6)
        : Math.max(12, r.h - pad * 2);
      outflowOpenings.push([r.y + pad - 0.5, r.y + pad + bh + 0.5]);
    }
  }

  drawContractingRootFrame(containerLayer, {
    x0: plotLeft,
    x1: rootRightX,
    topY: rootStripTop,
    steps: rootSteps,
    dashLeftEnd: rootDashEndX,
    fill: NORM.rootFill,
    stroke: NORM.rootStroke,
    continuesRight: rootContinuesRight,
    abolishedAtRight: Boolean(lastRootSeg?.endAbolished),
    outflowOpenings,
    maskId: rootContinuesRight ? "layered-right-fade-mask" : null,
  });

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

    // 顶带上下边线（尊重宋初起年未载左虚段，保持与主站一致的 0.95px 细墨线）
    const solidFrom = index === 0 && rootDashEndX > sx0 ? Math.min(sx1, rootDashEndX) : sx0;
    if (solidFrom > sx0) {
      sg.append("path")
        .attr("d", `M${solidFrom},${y0} L${sx0},${y0} L${sx0},${y1} L${solidFrom},${y1}`)
        .attr("fill", "none")
        .attr("stroke", isSelected ? NORM.selectedStroke : NORM.rootStroke)
        .attr("stroke-width", isSelected ? 1.45 : 0.95)
        .attr("stroke-dasharray", "4.2 2.8");
    }
    if (sx1 > solidFrom) {
      sg.append("line").attr("x1", solidFrom).attr("x2", sx1).attr("y1", y0).attr("y2", y0)
        .attr("stroke", isSelected ? NORM.selectedStroke : NORM.rootStroke).attr("stroke-width", isSelected ? 1.45 : 0.95);
      sg.append("line").attr("x1", solidFrom).attr("x2", sx1).attr("y1", y1).attr("y2", y1)
        .attr("stroke", isSelected ? NORM.selectedStroke : NORM.rootStroke).attr("stroke-width", isSelected ? 1.45 : 0.95);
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

  // 通用外部上级外框交互绑定器：单击选中并同步左栏详情与时间线，双击或点「沿革 ↗」进入该外部上级的完整沿革视图
  const externalSelectAction = (entityId) => {
    if (typeof actions.selectExternalEntity === "function") actions.selectExternalEntity(entityId);
    else actions.selectOrg?.(entityId);
  };
  const bindExternalInteractive = (sel, {
    entityId,
    title,
    subtitle = "",
    extraHtml = "",
    drillHost = null,
    drillRightX = null,
    drillCenterY = null,
    drillInk = NORM.pillText,
    showDrillLink = true,
  }) => {
    if (!Number.isSafeInteger(Number(entityId)) || Number(entityId) <= 0) return;
    const eid = Number(entityId);
    sel.classed("is-interactive-external", true)
      .classed("is-selected", selectedExternalId != null && eid === Number(selectedExternalId))
      .attr("data-external-id", eid)
      .attr("role", "button")
      .attr("tabindex", 0)
      .attr("aria-label", `${title}（单击查看详情，双击进入沿革视图）`)
      .style("cursor", "pointer");

    const tipHtml = `<h3>${escapeHtml(title)}</h3>`
      + (subtitle ? `<div class="muted">${escapeHtml(subtitle)}</div>` : "")
      + (extraHtml || "")
      + `<div class="hint">单击查看左侧详情与时间线 · 双击或点「沿革 ↗」进入该机构沿革图</div>`;

    sel.on("mouseenter", (event) => showTooltip(event, tipHtml))
      .on("mousemove", (event) => showTooltip(event, tipHtml))
      .on("mouseleave", hideTooltip)
      .on("click", (event) => {
        event.stopPropagation();
        externalSelectAction(eid);
      })
      .on("dblclick", (event) => {
        event.stopPropagation();
        hideTooltip();
        actions.drillToDetail?.(eid, null, null);
      })
      .on("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
          if (event.shiftKey) {
            hideTooltip();
            actions.drillToDetail?.(eid, null, null);
          } else {
            externalSelectAction(eid);
          }
        }
      });

    if (showDrillLink && drillHost && Number.isFinite(drillRightX) && Number.isFinite(drillCenterY)) {
      const linkText = "沿革 ↗";
      const lw = textWidth(linkText, 9.2) + 8;
      const lh = 13.5;
      const lx = drillRightX - lw;
      const ly = drillCenterY - lh / 2;
      const dl = drillHost.append("g")
        .attr("class", "external-sleeve-drill")
        .attr("role", "button")
        .attr("tabindex", 0)
        .attr("aria-label", `进入${title}沿革视图`)
        .style("cursor", "pointer");
      dl.append("rect")
        .attr("class", "external-sleeve-drill-bg")
        .attr("x", lx).attr("y", ly)
        .attr("width", lw).attr("height", lh)
        .attr("fill", "rgba(251, 250, 247, 0.72)")
        .attr("stroke", NORM.pillStroke)
        .attr("stroke-width", 0.7);
      dl.append("text")
        .attr("class", "external-sleeve-drill-label")
        .attr("x", lx + lw / 2).attr("y", drillCenterY + 3.1)
        .attr("text-anchor", "middle")
        .attr("font-size", 9.2)
        .style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", drillInk)
        .text(linkText);
      dl.on("mouseenter", (event) => {
        event.stopPropagation();
        showTooltip(event, `<h3>${escapeHtml(title)}</h3><div class="hint">点击直接切换至「${escapeHtml(title)}」沿革视图</div>`);
      })
        .on("mouseleave", hideTooltip)
        .on("click", (event) => {
          event.stopPropagation();
          hideTooltip();
          actions.drillToDetail?.(eid, null, null);
        })
        .on("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            hideTooltip();
            actions.drillToDetail?.(eid, null, null);
          }
        });
    }
  };

  // ── 3b. 根机构终结承接机构一体展肩贯通横带 + 花青蓝核心职事脉线（如三司罢后职事归尚书省户部）：
  if (geo.hasSuccessorBand && rootPhases.terminalExit?.to?.length && destX0 != null) {
    const destList = rootPhases.terminalExit.to;
    const primaryDest = destList[0];
    const succPal = pickExternalSleevePalette(primaryDest.id);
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
      .attr("data-external-id", primaryDest.id);

    const bandStartX = hasPreSpan ? Math.max(plotLeft, x(epStart)) : destX0;
    const isSongStart = hasPreSpan && epStart <= 960.5;
    const succDashEnd = isSongStart
      ? Math.min(bandStartX + Math.min((joinX - bandStartX) * 0.22, 82), joinX)
      : bandStartX;
    const shoulderSplitX = hasPreSpan ? (rootRightX + destX0) / 2 : destX0;

    // 一体展肩贯通横带（采用独立宋韵矿物色，非隶属纸底空隙清晰）
    const shoulderG = drawExpandingShoulderBand(tg, {
      x0: bandStartX,
      x1: plotRight,
      splitX: shoulderSplitX,
      bendX0: hasPreSpan ? rootRightX : destX0,
      bendX1: destX0,
      topY: sbTop,
      preBotY: hasPreSpan ? sbTop + sbH : rBot,
      postBotY: rBot,
      fill: succPal.bg,
      stroke: succPal.border,
      dashLeftEnd: succDashEnd,
      maskId: "layered-right-fade-mask",
    });

    // 花青蓝核心职事脉线：优先自置顶核心主干（Band 1）平滑跨走廊向上流入承接机构，遵守同源职事守恒
    const veinStartY = coreSubtreeRect
      ? (coreSubtreeRect.y + (coreSubtreeRect.h - 6) * 0.52)
      : (stripCy + 4);
    const veinEndY = sbTop + sbH + (rBot - (sbTop + sbH)) * 0.42;
    drawDutyVein(wireLayer, {
      x0: coreSubtreeRect ? Math.max(plotLeft + 24, rootRightX - 58) : Math.max(plotLeft + 24, rootRightX - 36),
      y0: veinStartY,
      x1: destX0 + 18,
      y1: veinEndY,
      bendX0: rootRightX + 4,
      bendX1: destX0 - 4,
      arrowEnd: true,
      idPrefix: "layered",
    });
    usedLegendKeys.add("dutyVein");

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
          .attr("fill", succPal.ink)
          .text(preTxt);
      }
    }

    const postW = Math.max(80, plotRight - destX0);
    const postTxt = clipLabel(`${destTitle}（${takeYear} 承接${clusterModel.rootTitle}职权）`, 11.4, postW - 64);
    if (postTxt) {
      shoulderG.append("text")
        .attr("class", "terminal-successor-post-label")
        .attr("x", destX0 + (postW - 44) / 2).attr("y", sbTop + sbH * 0.68)
        .attr("text-anchor", "middle")
        .attr("font-size", 11.4)
        .style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", succPal.ink)
        .text(postTxt);
    }

    const subTxt = clipLabel(
      rootPhases.terminalExit.event?.event
        ? `${takeYear} ${rootPhases.terminalExit.event.event}`
        : `${takeYear} 承接职权`,
      10.4,
      postW - 24,
    );
    if (subTxt) {
      shoulderG.append("text")
        .attr("x", destX0 + postW / 2).attr("y", stripCy + 3.6)
        .attr("text-anchor", "middle")
        .attr("font-size", 10.4)
        .style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", succPal.startStroke)
        .text(subTxt);
    }

    bindExternalInteractive(tg, {
      entityId: primaryDest.id,
      title: destTitle,
      subtitle: epStart != null
        ? `${Math.floor(epStart)} 年前已设，${takeYear} 年承接${clusterModel.rootTitle}职权`
        : `${takeYear} 年承接${clusterModel.rootTitle}职权`,
      extraHtml: rootPhases.terminalExit.event?.event
        ? `<div>${escapeHtml(rootPhases.terminalExit.event.time || "")}：${escapeHtml(rootPhases.terminalExit.event.event)}</div>`
        : "",
      drillHost: tg,
      drillRightX: plotRight - 10,
      drillCenterY: sbTop + sbH * 0.56,
      drillInk: succPal.ink,
      showDrillLink: postW >= 150,
    });
  }

  // ── 4. 宋灰轻染独立外部上级外袖框（支持数据驱动的真实父子嵌套，外层父框与内层外袖均可独立点击看详情与钻取沿革）
  const sleeveBoxById = new Map();
  geo.sleeveLayouts.forEach((entry) => {
    const {
      sleeve,
      palette = EXT_SLEEVE_PALETTE,
      outerPalette = null,
      hasOuterParent = false,
      outerHeadH = 0,
      outerX0 = entry.x0,
      x0,
      x1,
      y0,
      innerY0 = y0,
      innerY1 = entry.y1,
      y1,
      headH = SLEEVE_HEAD_H,
      compact = false,
    } = entry;
    sleeveBoxById.set(sleeve.id, entry);
    const sw = Math.max(60, x1 - x0);
    const innerH = Math.max(24, innerY1 - innerY0);
    const sg = sleeveLayer.append("g")
      .attr("class", `external-sleeve-group${compact ? " is-context" : ""}${hasOuterParent ? " is-nested-sleeve" : ""}`)
      .style("opacity", compact ? 0.62 : null);

    const epStart = sleeve.spans?.length ? Math.min(...sleeve.spans.map((s) => s.start)) : null;
    const takeYr = Number.isFinite(sleeve.firstMoment) ? Math.floor(sleeve.firstMoment) : null;
    const takeSpan = formatTransferYearSpan(sleeve.firstMoment, sleeve.maxFinalMoment);
    const isPreExisting = epStart != null && takeYr != null && epStart < takeYr - 2;
    const outerMeta = hasOuterParent
      ? (model?.externalParents || []).find((ep) => ep.id === sleeve.parentSleeveId)
      : null;
    const outerStart = outerMeta?.spans?.length ? Math.min(...outerMeta.spans.map((s) => s.start)) : null;
    const outerPreExisting = outerStart != null && takeYr != null && outerStart < takeYr - 2;

    // 若该外部上级有明确上层父机构（由 externalParents.parentId / supersededBy 纯数据推导），绘制可点击外包父框
    if (hasOuterParent && outerPalette) {
      const ow = Math.max(68, x1 - outerX0);
      const oh = Math.max(32, y1 - y0);
      const outerG = sg.append("g")
        .attr("class", "external-sleeve external-sleeve-outer")
        .attr("data-external-id", sleeve.parentSleeveId);
      const outerFade = outerG.append("g").attr("mask", "url(#layered-right-fade-mask)");
      outerFade.append("rect")
        .attr("class", "external-sleeve-outer-bg")
        .attr("x", outerX0).attr("y", y0)
        .attr("width", ow).attr("height", oh)
        .attr("fill", outerPalette.bg);
      outerFade.append("path")
        .attr("class", "external-sleeve-outer-border")
        .attr("d", `M${outerX0 + ow},${y0} H${outerX0} V${y0 + oh} H${outerX0 + ow}`)
        .attr("fill", "none")
        .attr("stroke", outerPalette.border)
        .attr("stroke-width", compact ? 0.8 : 0.95)
        .attr("stroke-dasharray", outerPreExisting ? "4.2 2.8" : null);
      const outerFont = compact ? 9.0 : 10.6;
      const outerHeadTxt = clipLabel(sleeve.parentSleeveTitle, outerFont, ow - (compact ? 18 : 66));
      if (outerHeadTxt) {
        outerG.append("text")
          .attr("class", "external-sleeve-outer-title")
          .attr("x", outerX0 + 8)
          .attr("y", y0 + outerHeadH / 2 + outerFont * 0.34)
          .attr("font-size", outerFont)
          .style("font-family", LEVEL_FONT_FAMILY)
          .attr("fill", outerPalette.ink)
          .text(outerHeadTxt);
      }
      bindExternalInteractive(outerG, {
        entityId: sleeve.parentSleeveId,
        title: sleeve.parentSleeveTitle,
        subtitle: outerStart != null
          ? `${outerStart <= 960.5 ? "宋初沿置" : `${Math.floor(outerStart)} 年置`} · 统辖${sleeve.title}`
          : `上层统辖机构 · 下辖${sleeve.title}`,
        drillHost: outerG,
        drillRightX: x1 - 10,
        drillCenterY: y0 + outerHeadH / 2,
        drillInk: outerPalette.ink,
        showDrillLink: !compact && ow >= 130,
      });
    }

    // 主外袖框（或嵌套内层外袖框；可单击看左栏详情、双击或点「沿革 ↗」进沿革图）
    const innerG = sg.append("g")
      .attr("class", "external-sleeve external-sleeve-inner")
      .attr("data-external-id", sleeve.id);
    const innerFade = innerG.append("g").attr("mask", "url(#layered-right-fade-mask)");
    innerFade.append("rect")
      .attr("class", "external-sleeve-bg")
      .attr("x", x0).attr("y", innerY0)
      .attr("width", sw).attr("height", innerH)
      .attr("fill", palette.bg);
    innerFade.append("path")
      .attr("class", `external-sleeve-border${isPreExisting ? " is-preexisting" : ""}`)
      .attr("d", `M${x0 + sw},${innerY0} H${x0} V${innerY0 + innerH} H${x0 + sw}`)
      .attr("fill", "none")
      .attr("stroke", palette.border)
      .attr("stroke-width", compact ? 0.8 : 0.95)
      .attr("stroke-dasharray", isPreExisting ? "4.2 2.8" : null);
    if (isPreExisting) usedLegendKeys.add("possible");

    const startNote = isPreExisting
      ? (epStart <= 960.5 ? "宋初沿置，" : `${Math.floor(epStart)} 置，`)
      : "";
    const yr = takeSpan ? `（${startNote}${takeSpan} 承接）` : "";
    const headFont = compact ? 9.5 : 11.2;
    const showInnerDrill = !compact && sw >= 140;
    const headText = clipLabel(`${sleeve.title}${yr}`, headFont, sw - (showInnerDrill ? 68 : 20));
    if (headText) {
      innerG.append("text")
        .attr("class", "external-sleeve-title")
        .attr("x", x0 + (sw - (showInnerDrill ? 44 : 0)) / 2)
        .attr("y", innerY0 + headH / 2 + headFont * 0.34)
        .attr("text-anchor", "middle")
        .attr("font-size", headFont)
        .style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", palette.ink)
        .text(headText);
    }
    bindExternalInteractive(innerG, {
      entityId: sleeve.id,
      title: sleeve.title,
      subtitle: `${startNote}${takeSpan ? `${takeSpan} 年承接` : "承接"}${clusterModel.rootTitle}原属机构`,
      drillHost: innerG,
      drillRightX: x1 - 10,
      drillCenterY: innerY0 + headH / 2,
      drillInk: palette.ink,
      showDrillLink: showInnerDrill,
    });
  });

  // 早退中段外部套框（独立宋灰直边外袖框，严守早退空档，支持单击看详情与双击钻取）
  const midSleeveByTrack = new Map();
  for (const ms of geo.midSleeveLayouts) {
    const sw = ms.x1 - ms.x0;
    const sh = ms.y1 - ms.y0;
    const pal = ms.palette || EXT_SLEEVE_PALETTE;
    for (const r of ms.rects) midSleeveByTrack.set(r.track.key, ms);
    const mg = sleeveLayer.append("g")
      .attr("class", "external-sleeve mid-sleeve")
      .attr("data-external-id", ms.sleeve.id);
    mg.append("rect")
      .attr("x", ms.x0).attr("y", ms.y0)
      .attr("width", sw).attr("height", sh)
      .attr("fill", pal.bg)
      .attr("stroke", pal.border)
      .attr("stroke-width", 0.95);
    const textY = sh <= 32 ? ms.y0 + sh / 2 + 3.6 : ms.y0 + 13.5;
    const yrTxt = Number.isFinite(ms.sleeve.startMoment) ? `（${Math.floor(ms.sleeve.startMoment)} 改隶）` : "";
    const midLabel = clipLabel(`${ms.sleeve.title}${yrTxt}`, 10.5, sw - 14);
    if (midLabel) {
      mg.append("text")
        .attr("x", ms.x0 + sw / 2).attr("y", textY)
        .attr("text-anchor", "middle")
        .attr("font-size", 10.5)
        .style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", pal.ink)
        .text(midLabel);
    }
    bindExternalInteractive(mg, {
      entityId: ms.sleeve.id,
      title: ms.sleeve.title,
      subtitle: Number.isFinite(ms.sleeve.startMoment) ? `${Math.floor(ms.sleeve.startMoment)} 年承接转隶机构` : "中段转隶上级机构",
      showDrillLink: false,
    });
  }

  // 无右侧去向区或根期早退终结的行内独立外部套框（支持单击看详情与双击钻取）
  const inlineSleeveByTrack = new Map();
  for (const ins of geo.inlineSleeveLayouts || []) {
    inlineSleeveByTrack.set(ins.track.key, ins);
    const sw = ins.x1 - ins.x0;
    const sh = ins.y1 - ins.y0;
    const cy = ins.y0 + sh / 2;
    const pal = ins.palette || EXT_SLEEVE_PALETTE;
    const inlineExtId = ins.side === "left" ? ins.track.trail?.[0]?.parentId : (ins.track.primaryExternalId ?? ins.track.trail?.[0]?.parentId);
    const ig = sleeveLayer.append("g")
      .attr("class", `external-sleeve inline-sleeve is-${ins.side}`);
    ig.append("rect")
      .attr("x", ins.x0).attr("y", ins.y0)
      .attr("width", sw).attr("height", sh)
      .attr("fill", pal.bg)
      .attr("stroke", pal.border)
      .attr("stroke-width", 0.95)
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
        .attr("fill", pal.ink)
        .text(shownTxt);
    }
    bindExternalInteractive(ig, {
      entityId: inlineExtId,
      title: ins.title,
      subtitle: rawTxt,
      showDrillLink: false,
    });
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

  // ── 5. 规范「改隶」恒定曲率/恒定转角等宽同心双圆弧无缝流动带：
  //    所有弯带共享同一全局转角 `corridorCurve.alpha` 与统一中心线圆角半径 `corridorCurve.radius`：
  //    - 根框内沿本行平直行进至 `rootRightX`（不斜穿邻行）；
  //    - 走廊内每条带绕自身中轴以完全相同的转角与圆弧半径弯折，同外袖多条并行带按精确欧氏错位
  //      `Δy · tan(α/2)` 平移弯段起点，既保持弯曲度 100% 一致，又保证斜段间距与水平间距完全等宽；
  //    - 进入外部上级外袖框 `destX0` 时完全水平相切，正交汇入续带并随遮罩自然羽化。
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
    dualParentIds = null,
    destSleeve = null,
  }) => {
    const strokeOpacity = faint ? 0.42 : 1;
    const strokeW = faint ? 0.8 : 0.95;
    const fillOpacity = faint ? 0.65 : 1;
    const fadeHost = host.append("g").attr("mask", "url(#layered-right-fade-mask)");
    const bendX0 = rootRightX;
    const bendX1 = contX0;
    const bendDx = Math.max(1, bendX1 - bendX0);
    const selfCy = (fromTop + fromBot) / 2;
    const selfHalfH = (fromBot - fromTop) / 2;
    const selfDy = (contTop + contBot) / 2 - selfCy;
    const curve = destSleeve?.corridorCurve || null;
    const arcParams = computeBiArcParams(bendDx, selfDy, selfHalfH, {
      uniformSlope: true,
      targetAlpha: curve?.alpha ?? UNIFORM_BEND_ALPHA,
      targetRadius: curve?.radius ?? UNIFORM_BEND_RADIUS,
    });

    // 弯段右齐汇入目标外袖左缘 `contX0`（瀑布平行展开：落差越大的外袖自然稍早起弯，
    // 同外袖多条带再叠加精确欧氏错位 `Δy · tan(α/2)`，彻底杜绝相邻弯带斜段挤压或相交，且晚近转隶精准折入真实转隶年）
    const slack = Math.max(0, bendDx - (arcParams.bendW ?? bendDx));
    let startOffsetX = slack;
    if (destSleeve && Number.isFinite(destSleeve.firstTrackCy) && Number.isFinite(destSleeve.lastTrackCy) && (destSleeve.lastTrackCy - destSleeve.firstTrackCy) > 0.5 && !arcParams.straight) {
      const spanY = destSleeve.lastTrackCy - destSleeve.firstTrackCy;
      const tanHalf = Math.tan(arcParams.alpha / 2);
      const fullStagger = spanY * tanHalf;
      const scale = fullStagger > slack && fullStagger > 1e-4 ? (slack / fullStagger) : 1;
      const groupStagger = fullStagger * scale;
      const distFromLead = arcParams.s > 0
        ? Math.max(0, destSleeve.lastTrackCy - selfCy)
        : Math.max(0, selfCy - destSleeve.firstTrackCy);
      startOffsetX = (slack - groupStagger) + distFromLead * tanHalf * scale;
    }

    const topFwd = buildBiArcEdgeSegment(bendX0, bendX1, fromTop, contTop, { groupCenterY0: selfCy, groupDy: selfDy, params: arcParams, startOffsetX, includeMove: false });
    const botFwd = buildBiArcEdgeSegment(bendX0, bendX1, fromBot, contBot, { groupCenterY0: selfCy, groupDy: selfDy, params: arcParams, startOffsetX, includeMove: false });
    const botRev = buildBiArcEdgeSegment(bendX0, bendX1, fromBot, contBot, { groupCenterY0: selfCy, groupDy: selfDy, params: arcParams, startOffsetX, reverse: true, includeMove: false });

    // 多头统属（同刻并列双外部上级）：对称交集双框 A ∩ B 双色斜纹与双父各自色相边框
    if (isDualParent && !faint) {
      usedLegendKeys.add("dualParent");
      const dualIds = Array.isArray(dualParentIds) && dualParentIds.length >= 2 ? dualParentIds : [0, 1];
      const palA = pickExternalSleevePalette(dualIds[0]);
      const palB = pickExternalSleevePalette(dualIds[1], { usedAdjacentKey: palA.key });
      const hatchId = ensureDualHatchPattern(defs, palA.bg, palB.bg, "layered");
      const pad = 4.2;
      const boxW = Math.max(20, contX1 - contX0);
      fadeHost.append("rect")
        .attr("class", "dual-parent-collar dual-parent-intersection")
        .attr("x", contX0).attr("y", contTop - pad)
        .attr("width", boxW).attr("height", (contBot - contTop) + pad * 2)
        .attr("fill", `url(#${hatchId})`);
      // 下父框上沿收己色顶边框，上父框下沿收己色底边框
      fadeHost.append("line")
        .attr("x1", contX0).attr("x2", contX0 + boxW)
        .attr("y1", contTop - pad).attr("y2", contTop - pad)
        .attr("stroke", palB.border).attr("stroke-width", 1.15);
      fadeHost.append("line")
        .attr("x1", contX0).attr("x2", contX0 + boxW)
        .attr("y1", contBot + pad).attr("y2", contBot + pad)
        .attr("stroke", palA.border).attr("stroke-width", 1.15);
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

  // ── 5b. 根框底缘早退收口区（脱离中心外框的独立中段外袖 + 底部贯通承接外袖与宋初左虚延）
  if (geo.earlyExitLayouts?.length) {
    for (const ee of geo.earlyExitLayouts) {
      const { bundle, exitX, midX0, midX1, midY0, midY1, palette: midPal, midRows, bottomSleeves } = ee;
      const midW = Math.max(40, midX1 - midX0);
      const midH = Math.max(30, midY1 - midY0);

      // 1) 独立中段外部外框（如 都大提举在京诸司库务司，支持单击看左栏详情与双击 / 「沿革 ↗」进入沿革图）
      const midG = sleeveLayer.append("g")
        .attr("class", "external-sleeve detached-mid-sleeve")
        .attr("data-external-id", bundle.midSleeveId);
      midG.append("rect")
        .attr("class", "external-sleeve-bg")
        .attr("x", midX0).attr("y", midY0)
        .attr("width", midW).attr("height", midH)
        .attr("fill", midPal.bg)
        .attr("stroke", midPal.border)
        .attr("stroke-width", 0.95);
      const midYr = Number.isFinite(bundle.exitMoment) ? `（${Math.floor(bundle.exitMoment)} 始置）` : "";
      const showMidDrill = midW >= 165;
      const midHeadTxt = clipLabel(`${bundle.midTitle}${midYr}`, 11, midW - (showMidDrill ? 68 : 16));
      if (midHeadTxt) {
        midG.append("text")
          .attr("class", "external-sleeve-title")
          .attr("x", midX0 + (midW - (showMidDrill ? 44 : 0)) / 2)
          .attr("y", midY0 + SLEEVE_HEAD_H / 2 + 3.7)
          .attr("text-anchor", "middle")
          .attr("font-size", 11)
          .style("font-family", LEVEL_FONT_FAMILY)
          .attr("fill", midPal.ink)
          .text(midHeadTxt);
      }
      bindExternalInteractive(midG, {
        entityId: bundle.midSleeveId,
        title: bundle.midTitle,
        subtitle: Number.isFinite(bundle.exitMoment) ? `${Math.floor(bundle.exitMoment)} 年始置，承接${clusterModel.rootTitle}早期划出机构` : "中段承接机构",
        drillHost: midG,
        drillRightX: midX1 - 6,
        drillCenterY: midY0 + SLEEVE_HEAD_H / 2,
        drillInk: midPal.ink,
        showDrillLink: showMidDrill,
      });

      // 2) 从根框收口端 exitX 按恒定 48° 曲率向下弯入中段外框的无缝流动带
      const bendDx = Math.max(12, midX0 - exitX);
      const leadRow = midRows.at(-1);
      const firstRow = midRows[0];
      const leadCy = leadRow ? (leadRow.srcTop + leadRow.srcBot) / 2 : 0;
      const firstCy = firstRow ? (firstRow.srcTop + firstRow.srcBot) / 2 : 0;
      const groupSpanY = Math.max(0, leadCy - firstCy);

      for (const rowEntry of midRows) {
        const { track, isDownstream, srcTop, srcBot, midTop, midBot } = rowEntry;
        const selfCy = (srcTop + srcBot) / 2;
        const selfDy = (midTop + midBot) / 2 - selfCy;
        const halfH = (srcBot - srcTop) / 2;
        const arcParams = computeBiArcParams(bendDx, selfDy, halfH, {
          uniformSlope: true,
          targetAlpha: UNIFORM_BEND_ALPHA,
          targetRadius: UNIFORM_BEND_RADIUS,
        });
        const slack = Math.max(0, bendDx - (arcParams.bendW ?? bendDx));
        const tanHalf = Math.tan(arcParams.alpha / 2);
        const fullStag = groupSpanY * tanHalf;
        const scale = fullStag > slack && fullStag > 1e-4 ? (slack / fullStag) : 1;
        const groupStag = fullStag * scale;
        const startOffsetX = (slack - groupStag) + Math.max(0, leadCy - selfCy) * tanHalf * scale;

        const topFwd = buildBiArcEdgeSegment(exitX, midX0, srcTop, midTop, { groupCenterY0: selfCy, groupDy: selfDy, params: arcParams, startOffsetX, includeMove: false });
        const botFwd = buildBiArcEdgeSegment(exitX, midX0, srcBot, midBot, { groupCenterY0: selfCy, groupDy: selfDy, params: arcParams, startOffsetX, includeMove: false });
        const botRev = buildBiArcEdgeSegment(exitX, midX0, srcBot, midBot, { groupCenterY0: selfCy, groupDy: selfDy, params: arcParams, startOffsetX, reverse: true, includeMove: false });

        const matchingBot = isDownstream ? bottomSleeves.find((bs) => bs.rowEntry === rowEntry) : null;
        const segRightX = matchingBot ? matchingBot.handoffX : (midX1 - 6);
        const rg = trackLayer.append("g")
          .attr("class", "early-exit-mid-flow")
          .attr("data-cluster-key", track.key)
          .style("cursor", "pointer");
        rg.append("path")
          .attr("d", `M${exitX - 0.5},${srcTop} ${topFwd} L${segRightX},${midTop} L${segRightX},${midBot} L${midX0},${midBot} ${botRev} L${exitX - 0.5},${srcBot} Z`)
          .attr("fill", NORM.subFill)
          .attr("stroke", "none");
        const closeRight = matchingBot ? "" : ` V${midBot}`;
        rg.append("path")
          .attr("d", `M${exitX},${srcTop} ${topFwd} L${segRightX},${midTop}${closeRight} M${exitX},${srcBot} ${botFwd} L${segRightX},${midBot}`)
          .attr("fill", "none")
          .attr("stroke", NORM.subStroke)
          .attr("stroke-width", 0.95);

        const segW = Math.max(20, segRightX - midX0);
        const pillText = track.kind === "stacked_cluster" ? `×${track.count} ▸` : "";
        const pillW = pillText ? Math.max(40, textWidth(pillText, 10.2) + 12) : 0;
        const midRowLabel = matchingBot
          ? `${Math.floor(bundle.exitMoment)} 改隶${bundle.midTitle}`
          : `${Math.floor(bundle.exitMoment)} 改隶${bundle.midTitle}（${track.previewNames.join("、")}）`;
        const shownMidTxt = clipLabel(midRowLabel, 10.4, segW - (matchingBot ? 12 : pillW + 18));
        if (shownMidTxt) {
          rg.append("text")
            .attr("x", midX0 + 8)
            .attr("y", (midTop + midBot) / 2 + 3.5)
            .attr("font-size", 10.4)
            .style("font-family", LEVEL_FONT_FAMILY)
            .attr("fill", NORM.subText)
            .text(shownMidTxt);
        }
        if (!matchingBot && pillText) {
          drawActionPill(rg, {
            x: Math.max(midX0 + 6, segRightX - pillW - 5),
            y: midTop + (midBot - midTop - 16.5) / 2,
            width: pillW,
            height: 16.5,
            text: pillText,
            fontSize: 10.2,
            fontFamily: LEVEL_FONT_FAMILY,
            className: "cluster-expand-pill",
          });
        }
        rg.on("click", (event) => {
          event.stopPropagation();
          hideTooltip();
          if (track.kind === "stacked_cluster") actions.expandCluster?.(track.key);
          else if (track.members?.[0]) actions.selectOrg?.(track.members[0].id);
        });
      }

      // 3) 底部独立承接外框（如 将作监：支持宋初沿置左侧虚线贯通条 + 右端羽化 + 恒定 48° 弯入续带）
      for (const bs of bottomSleeves) {
        const {
          sleeve: dSleeve, palette: dPal, rowEntry, handoffX, handoffMoment,
          botTrackX0, y0, botRowTop, botRowBot, botStripTop, botStripH, y1, epStart, dropParams,
        } = bs;
        const track = rowEntry.track;
        const isSongPre = epStart != null && epStart <= 960.5;
        const botG = sleeveLayer.append("g")
          .attr("class", "external-sleeve detached-bottom-sleeve")
          .attr("data-external-id", dSleeve.id);

        // 底部承接外框右侧主容器（从 botTrackX0 延伸至 plotRight 并带右端羽化）
        const fadeG = botG.append("g").attr("mask", "url(#layered-right-fade-mask)");
        const mainW = Math.max(80, plotRight - botTrackX0);
        fadeG.append("rect")
          .attr("x", botTrackX0).attr("y", y0)
          .attr("width", mainW).attr("height", y1 - y0)
          .attr("fill", dPal.bg);
        fadeG.append("path")
          .attr("d", `M${plotRight},${y0} H${botTrackX0} V${y1} H${plotRight}`)
          .attr("fill", "none")
          .attr("stroke", dPal.border)
          .attr("stroke-width", 0.95);

        // 宋初沿置左延虚线底带（plotLeft → botTrackX0，体现该承接机构宋初即已存在）
        if (isSongPre && botTrackX0 > plotLeft + 48) {
          const preW = botTrackX0 - plotLeft;
          botG.append("rect")
            .attr("x", plotLeft).attr("y", botStripTop)
            .attr("width", preW).attr("height", botStripH)
            .attr("fill", dPal.bg);
          botG.append("path")
            .attr("d", `M${botTrackX0},${botStripTop} H${plotLeft} V${botStripTop + botStripH} H${botTrackX0}`)
            .attr("fill", "none")
            .attr("stroke", dPal.border)
            .attr("stroke-width", 0.95)
            .attr("stroke-dasharray", "4.2 2.8");
          const preTitle = clipLabel(`${dSleeve.title}（宋初沿置）`, 10.8, preW - 16);
          if (preTitle) {
            botG.append("text")
              .attr("x", plotLeft + preW / 2)
              .attr("y", botStripTop + botStripH / 2 + 3.6)
              .attr("text-anchor", "middle")
              .attr("font-size", 10.8)
              .style("font-family", LEVEL_FONT_FAMILY)
              .attr("fill", dPal.ink)
              .text(preTitle);
          }
          usedLegendKeys.add("possible");
        }

        // 承接机构底栏主标题（如实展示跨年承接区间，如 1071–1082，并挂接单击详情与「沿革 ↗」钻取）
        const takeSpan = formatTransferYearSpan(handoffMoment, dSleeve.maxFinalMoment);
        const showBotDrill = mainW >= 165;
        const postTitle = clipLabel(`${dSleeve.title}（${takeSpan ? `${takeSpan} 承接` : "承接"} ${track.count} 机构）`, 11, mainW - (showBotDrill ? 72 : 20));
        if (postTitle) {
          fadeG.append("text")
            .attr("class", "external-sleeve-title")
            .attr("x", botTrackX0 + (mainW - (showBotDrill ? 44 : 0)) / 2)
            .attr("y", botStripTop + botStripH / 2 + 3.6)
            .attr("text-anchor", "middle")
            .attr("font-size", 11)
            .style("font-family", LEVEL_FONT_FAMILY)
            .attr("fill", dPal.ink)
            .text(postTitle);
        }
        bindExternalInteractive(botG, {
          entityId: dSleeve.id,
          title: dSleeve.title,
          subtitle: `${isSongPre ? "宋初沿置，" : ""}${takeSpan ? `${takeSpan} 年承接` : "承接"} ${track.count} 机构`,
          drillHost: botG,
          drillRightX: plotRight - 10,
          drillCenterY: botStripTop + botStripH / 2,
          drillInk: dPal.ink,
          showDrillLink: showBotDrill,
        });

        // 从中段外框 handoffX 以恒定 48° 弯入底部承接外框续带
        const fromCy = (rowEntry.midTop + rowEntry.midBot) / 2;
        const dropDy = (botRowTop + botRowBot) / 2 - fromCy;
        const dropDx = Math.max(12, botTrackX0 - handoffX);
        const topSeg = buildBiArcEdgeSegment(handoffX, botTrackX0, rowEntry.midTop, botRowTop, { groupCenterY0: fromCy, groupDy: dropDy, params: dropParams, startOffsetX: Math.max(0, dropDx - (dropParams.bendW ?? dropDx)), includeMove: false });
        const botSeg = buildBiArcEdgeSegment(handoffX, botTrackX0, rowEntry.midBot, botRowBot, { groupCenterY0: fromCy, groupDy: dropDy, params: dropParams, startOffsetX: Math.max(0, dropDx - (dropParams.bendW ?? dropDx)), includeMove: false });
        const botRevSeg = buildBiArcEdgeSegment(handoffX, botTrackX0, rowEntry.midBot, botRowBot, { groupCenterY0: fromCy, groupDy: dropDy, params: dropParams, startOffsetX: Math.max(0, dropDx - (dropParams.bendW ?? dropDx)), reverse: true, includeMove: false });

        const flowG = trackLayer.append("g")
          .attr("class", "early-exit-bottom-flow")
          .attr("data-cluster-key", track.key)
          .style("cursor", "pointer");
        const flowFade = flowG.append("g").attr("mask", "url(#layered-right-fade-mask)");
        flowFade.append("path")
          .attr("d", `M${handoffX - 0.5},${rowEntry.midTop} ${topSeg} L${plotRight},${botRowTop} L${plotRight},${botRowBot} L${botTrackX0},${botRowBot} ${botRevSeg} L${handoffX - 0.5},${rowEntry.midBot} Z`)
          .attr("fill", NORM.subFill)
          .attr("stroke", "none");
        flowFade.append("path")
          .attr("d", `M${handoffX},${rowEntry.midTop} ${topSeg} L${plotRight},${botRowTop} M${handoffX},${rowEntry.midBot} ${botSeg} L${plotRight},${botRowBot}`)
          .attr("fill", "none")
          .attr("stroke", NORM.subStroke)
          .attr("stroke-width", 0.95);

        const pillTxt = track.kind === "stacked_cluster" ? `×${track.count} ▸` : "";
        const pillW = pillTxt ? Math.max(44, textWidth(pillTxt, 10.6) + 14) : 0;
        const contTxt = clipLabel(
          `${takeSpan ? `${takeSpan} ` : ""}改隶${dSleeve.title}（${track.previewNames.join("、")}${track.count > track.previewNames.length ? " 等" : ""} ${track.count} 司）`,
          10.8,
          mainW - pillW - 26,
        );
        if (contTxt) {
          flowG.append("text")
            .attr("x", botTrackX0 + 10)
            .attr("y", (botRowTop + botRowBot) / 2 + 3.6)
            .attr("font-size", 10.8)
            .style("font-family", LEVEL_FONT_FAMILY)
            .attr("fill", NORM.subText)
            .text(contTxt);
        }
        if (pillTxt) {
          drawActionPill(flowG, {
            x: Math.max(botTrackX0 + 8, plotRight - pillW - 10),
            y: botRowTop + (botRowBot - botRowTop - 17.5) / 2,
            width: pillW,
            height: 17.5,
            text: pillTxt,
            fontSize: 10.6,
            fontFamily: LEVEL_FONT_FAMILY,
            className: "cluster-expand-pill",
          });
        }
        flowG.on("click", (event) => {
          event.stopPropagation();
          hideTooltip();
          if (track.kind === "stacked_cluster") actions.expandCluster?.(track.key);
          else if (track.members?.[0]) actions.selectOrg?.(track.members[0].id);
        });
      }
    }
  }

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
      const earlyInfo = geo.earlyTrackInfoByKey?.get(track.key) || null;
      const rawCardRight = earlyInfo
        ? Math.max(cardLeft + 88, earlyInfo.exitX)
        : Math.max(cardLeft + 96, Math.min(rootRightX, x(track.maxEnd)));
      const seamlessRight = Boolean(earlyInfo || (destSleeve && !midBox && (destSleeve.x0 - rawCardRight) <= 170));
      const cardRight = earlyInfo
        ? earlyInfo.exitX
        : seamlessRight
          ? Math.max(cardLeft + 96, Math.min(rootRightX, x(track.maxEnd)))
          : Math.max(cardLeft + 96, Math.min(rootRightX - 8, x(track.maxEnd)));
      const cardW = Math.max(32, cardRight - cardLeft);
      const cardH = isCompactContext ? Math.max(13, h - 2) : h - 6;
      const g = trackLayer.append("g")
        .attr("class", `layered-cluster-card${isDimmedContext ? " is-context" : ""}`)
        .attr("data-cluster-key", track.key)
        .attr("role", "button")
        .attr("tabindex", 0)
        .attr("aria-label", t("evolution.layered.clusterAria", { label: track.label, count: track.count }))
        .style("cursor", "pointer");

      // 紧致直边宣纸叠卡背层（strict rx="0"；向右无缝入弯带时右缘与 cardRight 齐平，严禁背卡伸出割断 S 弯带起点）
      const backCards = isCompactContext ? [[1.8, 1.6, 0.72]] : [[4.0, 3.4, 0.62], [2.0, 1.7, 0.86]];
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
          .attr("stroke-opacity", 0.45)
          .attr("stroke-width", 0.7);
      }

      usedLegendKeys.add("clusterCard");
      const badgeText = `×${track.count} ▸`;
      const badgeFont = isCompactContext ? 9.5 : 10.6;
      const badgeW = Math.max(isCompactContext ? 34 : 44, textWidth(badgeText, badgeFont) + (isCompactContext ? 10 : 14));
      const badgeH = isCompactContext ? Math.min(13, cardH - 2) : 17.5;
      const drawStamp = (host, px, py) => drawActionPill(host, {
        x: px,
        y: py,
        width: badgeW,
        height: badgeH,
        text: badgeText,
        fontSize: badgeFont,
        fontFamily: LEVEL_FONT_FAMILY,
        className: "cluster-expand-pill",
      });

      // 主卡面（strict rx="0"，素宣纸 `#fbfaf7` + 橄榄灰 `0.95px` 细边；向右无缝接入 S 形弯带时敞开右边线）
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
          .attr("stroke-width", isCompactContext ? 0.8 : 0.95)
          .attr("stroke-dasharray", track.isTailOverflow ? "4.2 2.8" : null);
      } else {
        g.append("rect")
          .attr("class", "cluster-front-card")
          .attr("x", cardLeft).attr("y", y)
          .attr("width", cardW).attr("height", cardH)
          .attr("fill", "none")
          .attr("stroke", track.isTailOverflow ? NORM.gapDash : NORM.subStroke)
          .attr("stroke-width", isCompactContext ? 0.8 : 0.95)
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

      const hasExternalPill = Boolean(destSleeve || earlyInfo);
      const leftBadgeReserved = hasExternalPill ? 10 : badgeW + 12;
      if (!hasExternalPill) drawStamp(g, Math.max(cardLeft + 6, cardRight - badgeW - 5), y + (cardH - badgeH) / 2);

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
        const yrHint = formatTransferYearSpan(
          Number.isFinite(destSleeve.sleeve.firstMoment) ? destSleeve.sleeve.firstMoment : m0,
          destSleeve.sleeve.maxFinalMoment,
        );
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
          dualParentIds: track.finalStageIds,
          destSleeve,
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

      const earlyInfo = geo.earlyTrackInfoByKey?.get(track.key) || null;
      const estLastX = earlyInfo ? earlyInfo.exitX : Math.min(rootRightX, x(member.end));
      const seamlessRight = Boolean(earlyInfo || (destSleeve && !midBox && !isPermAbol && (destSleeve.x0 - estLastX) <= 170));

      const { firstX0, lastX1, bestSeg } = drawNormBar(g, defs, org, x, barY, barH, "single", {
        selected: isSelected,
        fill: isSelected ? "#f3e5d7" : NORM.subFill,
        stroke: NORM.subStroke,
        clampLeft: plotLeft + 6,
        clampRight: earlyInfo ? earlyInfo.exitX : (seamlessRight ? rootRightX : rootRightX - 8),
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

      // 实心朱砂/赭红白字「进入详图 ↗」胶囊钮
      const drawDrillStamp = (host, px, py) => {
        const drillLabel = t("evolution.layered.enterDetail");
        const dw = textWidth(drillLabel, 9.5) + 14;
        const btn = drawActionPill(host, {
          x: px,
          y: py - 8,
          width: dw,
          height: 16,
          text: drillLabel,
          fontSize: 9.5,
          fontFamily: LEVEL_FONT_FAMILY,
          className: "layered-drill-btn",
        });
        btn.attr("role", "button")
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
          dualParentIds: track.finalStageIds,
          destSleeve,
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
      .attr("fill", "#fbfaf7")
      .attr("stroke", NORM.rootStroke)
      .attr("stroke-width", 1.0);
    // 展开湾平直橄榄灰标题栏（strict rx="0"）
    bay.append("rect")
      .attr("x", bayX0 + 0.5).attr("y", y + 0.5)
      .attr("width", Math.max(10, bayW - 1.0)).attr("height", bayHeaderH - 0.5)
      .attr("fill", NORM.rootShades[1]);
    bay.append("line")
      .attr("x1", bayX0).attr("x2", bayX1)
      .attr("y1", y + bayHeaderH).attr("y2", y + bayHeaderH)
      .attr("stroke", NORM.rootStroke).attr("stroke-width", 0.8);
    // 左侧暗褐细强调线（对齐主站克制细线语汇）
    bay.append("line")
      .attr("x1", bayX0 + 0.8).attr("x2", bayX0 + 0.8)
      .attr("y1", y).attr("y2", y + h)
      .attr("stroke", NORM.startBar).attr("stroke-width", 1.8);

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
    const cw = textWidth(collapseTxt, 10) + 16;
    const cx = bayX1 - cw - 7;
    const collapseH = Math.min(17.5, bayHeaderH - 5);
    const collapseBtn = drawActionPill(bay, {
      x: cx,
      y: y + (bayHeaderH - collapseH) / 2,
      width: cw,
      height: collapseH,
      text: collapseTxt,
      fontSize: 10,
      fontFamily: LEVEL_FONT_FAMILY,
      className: "expanded-bay-collapse",
    });
    collapseBtn.attr("role", "button")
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

        const { firstX0, lastX1, bestSeg, segments: drawnSegs, hasNominal } = drawNormBar(mg, defs, org, x, barY, barH, `exp-${track.key}`, {
          selected: isSelected,
          fill: barFill,
          stroke: barStroke,
          startStroke: barStartStroke,
          clampLeft: innerLeft,
          clampRight: innerRight,
          isPermanentlyAbolished: isPermAbol,
          openRight: seamlessMemberRight,
          omitLeftBorder: sameRowRenameTargets.has(org.id),
          incomingLinks: detail.internalLinks,
        });
        if (drawnSegs.length > 1) usedLegendKeys.add("disjoint");
        if (hasNominal) usedLegendKeys.add("nominal");
        if (isPermAbol) usedLegendKeys.add("abolish");
        if ((org.existence || []).some((p) => p.state === "possible")) usedLegendKeys.add("possible");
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

        // 实心朱砂/赭红白字「进入详图 ↗」胶囊钮，仅对复杂机构或当前选中项常驻显示，绝不压字
        const showDrillBtn = Boolean(item.highlightDrill || isSelected);
        const drillTxt = t("evolution.layered.enterDetail");
        const dw = textWidth(drillTxt, 9.2) + 14;
        const appendMemberDrill = (host, px, py) => {
          const stampH = Math.min(14.5, Math.max(11.5, row.h - 3));
          const btn = drawActionPill(host, {
            x: px,
            y: py - stampH / 2,
            width: dw,
            height: stampH,
            text: drillTxt,
            fontSize: 9,
            fontFamily: LEVEL_FONT_FAMILY,
            className: "layered-drill-btn",
            fill: isSelected ? NORM.pillHoverFill : NORM.pillFill,
            stroke: isSelected ? NORM.pillHoverFill : NORM.pillStroke,
            textFill: isSelected ? NORM.pillHoverText : NORM.pillText,
          });
          btn.attr("data-drill-id", org.id)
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
        };

        if (destSleeve && row.items.length === 1 && Number.isFinite(lastX1)) {
          const contX0 = destSleeve.x0;
          const contX1 = destSleeve.x1;
          const contW = Math.max(60, contX1 - contX0);
          const dr = rect.destRowPositions?.[rowIdx] || { y0: barY, y1: barY + barH, h: barH, cy: memberCy };
          const mStep = item.trail?.at(-1);
          const sameMomentSteps = (item.trail || []).filter((s) => Number.isFinite(s.start) && Number.isFinite(mStep?.start) && Math.abs(s.start - mStep.start) < 0.05);
          const memberDual = sameMomentSteps.length >= 2;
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
            dualParentIds: memberDual ? sameMomentSteps.map((s) => s.parentId) : track.finalStageIds,
            destSleeve,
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

    // 簇内演变流转（优先读取权威细类 visualKind：同行改名用朱砂 `>` 折缝；分拆 C 用光滑分岔；
    // 合并 A 接收方同步微扩、合并 B 源带侧析；职事移交用花青脉线箭头）
    const KIND_LABEL = {
      rename: "改名",
      reorganize: "改置",
      split_independent: "分出独立机构",
      split_subordinate: "划为下属",
      split_whole: "整体拆分",
      split: "分拆",
      merge_into: "并入既有机构",
      merge_partial: "并入既有机构",
      merge_synth: "合成新机构",
      merge: "合并",
      incorporate: "并入",
      duty_in: "职事转入",
      duty_out: "职事转出",
    };

    // 聚合同源同时刻的「分拆 C（整体拆分为新机构）」以便画出光滑分岔口
    const wholeSplitGroups = new Map();
    const handledWholeSplit = new Set();
    for (const link of detail.internalLinks) {
      const vk = link.visualKind || resolveLinkChangeType(link, model?.relationEvidence?.[link.evidenceKey]);
      if (vk !== "split_whole") continue;
      const gKey = link.eventId == null ? `edge:${link.id ?? link.evidenceKey}` : `event:${link.eventId}:source:${link.source}`;
      if (!wholeSplitGroups.has(gKey)) wholeSplitGroups.set(gKey, []);
      wholeSplitGroups.get(gKey).push(link);
    }
    for (const [gKey, grp] of wholeSplitGroups) {
      if (grp.length < 2) continue;
      const src = drawnItemBounds.get(grp[0].source);
      if (!src || !Number.isFinite(src.x1)) continue;
      const targets = grp.map((l) => {
        const b = drawnItemBounds.get(l.target);
        return b && Number.isFinite(b.x0) ? { tx: Math.max(src.x1 + 10, b.x0), ty0: b.y0, ty1: b.y1 } : null;
      }).filter(Boolean);
      if (targets.length >= 2) {
        drawBifurcationFork(bayRibbonLayer, {
          sx: src.x1,
          sy0: src.y0,
          sy1: src.y1,
          targets,
          inferred: grp.some((l) => l.inferredTime),
        });
        for (const l of grp) handledWholeSplit.add(l);
      }
      void gKey;
    }

    for (const link of detail.internalLinks) {
      if (handledWholeSplit.has(link)) continue;
      const a = drawnItemBounds.get(link.source);
      const b = drawnItemBounds.get(link.target);
      if (!a || !b || !Number.isFinite(a.x0) || !Number.isFinite(b.x0)) continue;
      const vk = link.visualKind || resolveLinkChangeType(link, model?.relationEvidence?.[link.evidenceKey]);
      const kindCn = KIND_LABEL[vk] || KIND_LABEL[link.kind] || "演变";
      const yrText = Number.isFinite(link.moment) ? `${Math.floor(link.moment)} 年` : "年代未详";
      const linkTip = `<h3>${escapeHtml(a.title)} → ${escapeHtml(b.title)}</h3>`
        + `<div class="muted">${escapeHtml(yrText)} · ${escapeHtml(kindCn)}${link.inferredTime ? "（时间据上下文推算）" : ""}</div>`;

      // 职事转入/转出：绘制花青蓝同源职事脉线与方向箭头
      if (vk === "duty_in" || vk === "duty_out" || link.kind === "duty_transfer") {
        const lx = Number.isFinite(link.moment) ? x(link.moment) : (a.x1 + b.x0) / 2;
        const dx0 = Math.max(a.x0 + 4, Math.min(a.x1, lx - 10));
        const dx1 = Math.max(b.x0, Math.min(b.x1 - 4, lx + 14));
        const vg = drawDutyVein(baySeamLayer, {
          x0: dx0,
          y0: a.cy,
          x1: Math.max(dx0 + 12, dx1),
          y1: b.cy,
          arrowEnd: true,
          idPrefix: "layered",
        });
        usedLegendKeys.add("dutyVein");
        vg.on("mouseenter", (event) => showTooltip(event, linkTip))
          .on("mousemove", (event) => showTooltip(event, linkTip))
          .on("mouseleave", hideTooltip);
        continue;
      }

      if (Math.abs(a.cy - b.cy) < 1) {
        // 同行首尾衔接：改名画规范朱砂 `>` 尖角折缝；其余画平滑桥接带
        const seamX = Math.abs(b.x0 - a.x1) <= 8 ? b.x0 : (a.x1 + b.x0) / 2;
        const y0 = Math.min(a.y0, b.y0);
        const y1 = Math.max(a.y1, b.y1);
        if (b.x0 - a.x1 > 1) {
          const gapG = bayRibbonLayer.append("g").attr("class", "layered-internal-ribbon");
          gapG.append("rect")
            .attr("x", a.x1 - 0.5).attr("y", y0)
            .attr("width", b.x0 - a.x1 + 1).attr("height", y1 - y0)
            .attr("fill", vk === "reorganize" ? "url(#layered-grad-reorg)" : "#f5efe3");
          gapG.append("line").attr("x1", a.x1).attr("x2", b.x0).attr("y1", y0).attr("y2", y0)
            .attr("stroke", NORM.subStroke).attr("stroke-width", 1.15)
            .attr("stroke-dasharray", link.inferredTime || vk === "reorganize" ? "3 2" : null);
          gapG.append("line").attr("x1", a.x1).attr("x2", b.x0).attr("y1", y1).attr("y2", y1)
            .attr("stroke", NORM.subStroke).attr("stroke-width", 1.15)
            .attr("stroke-dasharray", link.inferredTime || vk === "reorganize" ? "3 2" : null);
          gapG.on("mouseenter", (event) => showTooltip(event, linkTip))
            .on("mousemove", (event) => showTooltip(event, linkTip))
            .on("mouseleave", hideTooltip);
        }
        if (vk === "rename") {
          usedLegendKeys.add("rename");
          const seamG = drawRenameChevron(baySeamLayer, seamX, y0, y1, {
            leftFill: a.isSynth ? NORM.synthFill : NORM.subFill,
            inferred: Boolean(link.inferredTime),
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

      // 跨行流转：严格按细类（合并 A/B/C、分拆 A/C、改置 B）绘制规范流转弯带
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
      const srcContinues = (vk === "split_independent" || vk === "merge_partial" || link.kind === "split") && a.x1 > sx + 10;
      const effKind = vk === "merge_partial"
        ? "merge_partial"
        : vk === "split_independent"
          ? "split_independent"
          : vk === "merge_into"
            ? "merge_into"
            : vk === "merge_synth"
              ? "merge_synth"
              : vk === "reorganize"
                ? "reorganize"
                : link.kind;
      const sy0 = srcContinues && goingDown && effKind !== "merge_partial" && effKind !== "split_independent" ? a.cy : a.y0;
      const sy1 = srcContinues && !goingDown && effKind !== "merge_partial" && effKind !== "split_independent" ? a.cy : a.y1;

      const rg = drawFlowRibbon(bayRibbonLayer, {
        sx,
        sy0,
        sy1,
        tx,
        ty0: b.y0,
        ty1: b.y1,
        kind: effKind,
        synthTarget: b.isSynth || vk === "merge_synth",
        inferred: Boolean(link.inferredTime),
        idPrefix: "layered",
        strokeWidth: 1.15,
      });
      // 合并 A（并入既有机构）：在接收方并入点之后施加可见加厚边唇以体现吸纳扩张
      if (vk === "merge_into" && b.x1 > tx + 4) {
        const expandSideY = goingDown ? b.y0 - 2.2 : b.y1;
        bayRibbonLayer.append("rect")
          .attr("class", "norm-merge-expansion")
          .attr("x", tx).attr("y", expandSideY)
          .attr("width", Math.max(4, b.x1 - tx)).attr("height", 2.2)
          .attr("fill", b.isSynth ? NORM.synthFill : NORM.subRenamedFill)
          .attr("stroke", b.isSynth ? NORM.synthStroke : NORM.subStroke)
          .attr("stroke-width", 0.8);
      }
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
        .attr("stroke", isSelected ? NORM.selectedStroke : NORM.rootStroke)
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

  // ── 7a. 第 1 层底部克制沿革概览注记（去厚重圆角边框，改为主站纸面细墨分隔线与淡染排版）
  if (geo.showSummaryCard && geo.summaryCardTop != null) {
    const sy = geo.summaryCardTop;
    const sw = plotRight - plotLeft;
    const sg = root.append("g").attr("class", "layered-summary-card");
    sg.append("rect")
      .attr("x", plotLeft).attr("y", sy)
      .attr("width", sw).attr("height", geo.summaryCardH)
      .attr("fill", "rgba(145, 128, 105, 0.05)")
      .attr("stroke", "none");
    sg.append("line")
      .attr("x1", plotLeft).attr("x2", plotRight)
      .attr("y1", sy).attr("y2", sy)
      .attr("stroke", NORM.axisRule).attr("stroke-opacity", 0.28).attr("stroke-width", 0.75);
    sg.append("line")
      .attr("x1", plotLeft).attr("x2", plotRight)
      .attr("y1", sy + geo.summaryCardH).attr("y2", sy + geo.summaryCardH)
      .attr("stroke", NORM.guideLine).attr("stroke-opacity", 0.22).attr("stroke-width", 0.65);
    const phaseChain = (rootPhases.segments || [])
      .map((s) => `${Math.floor(s.from)} ${s.label}`)
      .join(" → ");
    const termSuffix = rootPhases.terminalExit?.to?.length
      ? ` → ${Math.floor(rootPhases.terminalExit.moment)} 罢，职事归${rootPhases.terminalExit.to.map((d) => d.title).join("、")}`
      : "";
    const line1Head = `${clusterModel.rootTitle}自身沿革：`;
    const line1Body = clipLabel(`${phaseChain}${termSuffix}`, 10.2, sw - textWidth(line1Head, 10.2) - 20);
    const t1 = sg.append("text").attr("x", plotLeft + 8).attr("y", sy + 18).attr("font-size", 10.2).style("font-family", LEVEL_FONT_FAMILY);
    t1.append("tspan").attr("fill", NORM.rootText).text(line1Head);
    t1.append("tspan").attr("fill", NORM.axisText).text(line1Body);

    const trackSummary = clusterModel.tracks
      .map((tr) => `${tr.label}(×${tr.count})`)
      .join(" + ");
    const line2Head = `${clusterModel.datedDirectCount} 直属对外去向：`;
    const line2Body = clipLabel(`${trackSummary} = ${clusterModel.datedDirectCount} 司`, 10.2, sw - textWidth(line2Head, 10.2) - 20);
    const t2 = sg.append("text").attr("x", plotLeft + 8).attr("y", sy + 36).attr("font-size", 10.2).style("font-family", LEVEL_FONT_FAMILY);
    t2.append("tspan").attr("fill", NORM.rootText).text(line2Head);
    t2.append("tspan").attr("fill", NORM.axisText).text(line2Body);
  }

  // ── 7b. 单行动态编码图例（仅列本图实际出现过的原语，不含已停用的事件微标行，零草稿代号）
  const dynamicLegend = buildDynamicEncodingLegendItems([...usedLegendKeys], { mode: "duty" });
  if (dynamicLegend.items.length) {
    const legY = Math.max(geo.bottom - 6, geo.axisY - 18);
    const lg = root.append("g").attr("class", "norm-inline-legend");
    let lx = plotLeft + 2;
    lg.append("text")
      .attr("x", lx).attr("y", legY + 10)
      .attr("font-size", 10)
      .attr("font-weight", 600)
      .style("font-family", LEVEL_FONT_FAMILY)
      .attr("fill", NORM.axisText)
      .text(`${dynamicLegend.title}：`);
    lx += textWidth(`${dynamicLegend.title}：`, 10) + 6;
    for (const item of dynamicLegend.items) {
      const itemW = 30 + textWidth(item.label, 9.6) + 14;
      if (lx + itemW > plotRight - 4) break;
      const iconWrap = lg.append("g").attr("transform", `translate(${lx},${legY})`);
      iconWrap.html(item.svg);
      lg.append("text")
        .attr("x", lx + 33).attr("y", legY + 10)
        .attr("font-size", 9.6)
        .style("font-family", LEVEL_FONT_FAMILY)
        .attr("fill", NORM.axisText)
        .text(item.label);
      lx += itemW;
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
