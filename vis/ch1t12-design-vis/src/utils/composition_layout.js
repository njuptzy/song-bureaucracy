// 编制画板 4-02 的递归语义布局。
//
// 原稿不是卡片流，而是一个连续填满的机构总框：左侧为焦点机构标题与直属
// 编制，右侧每一块只表示焦点的直接下级；块内只排列该机构的直接孩子，
// 更深节点嵌套在自己的父列内部。每一行都重新分配列宽并填满可用区域，
// 因而不会出现“末行只有两列、右侧仍保留整块空白”的错误。

import { parseQuota } from "./composition_treemap.js";

export const COMPOSITION_GEOMETRY = {
  outerPadding: 3,
  focusLaneMin: 58,
  focusLaneMax: 108,
  focusTitleFontSize: 32,
  focusTitleMinFontSize: 24,
  sectionTitleFontSize: 24,
  sectionTitleMinFontSize: 18,
  columnTitleFontSize: 16,
  columnTitleMinFontSize: 13,
  nestedTitleFontSize: 14,
  nestedTitleMinFontSize: 11,
  // 编制图保留原稿字号作为密集态基准；稀疏视图只提高“允许上限”，
  // 最终字号仍由每个文字格的实际宽高与全文长度求解。
  typographyMaxScale: 1.85,
  focusTypographyMaxScale: 1.2,
  sectionTypographyMaxScale: 1.35,
  columnTypographyMaxScale: 1.85,
  nestedTypographyMaxScale: 1.55,
  typographyMinScale: 0.75,
  // 原稿中的 x 是竖排文字基线，不是字形左边缘。焦点基线相对当前
  // inner rect 为 17.62px；部门和子机构分别约为 15.52px、11.8px。
  focusTitleXOffset: 17.62,
  sectionTitleXOffset: 15.52,
  columnTitleXOffset: 11.8,
  nestedTitleXOffset: 9.5,
  focusTitleYOffset: 7.1,
  sectionTitleYOffset: 7.2,
  columnTitleYOffset: 5,
  nestedTitleYOffset: 5,
  titleColGap: 1,
  // 编制说明是正文而不是脚注。密集态也从可读字号起算；窄格仍由
  // solveLabelTypography 按实际宽高回缩，稀疏态则封顶以免压过机构名。
  staffFontSize: 10,
  summaryStaffFontSize: 11,
  staffMaxFontSize: 13,
  staffColPitch: 12,
  summaryStaffColPitch: 13.2,
  focusStaffGap: 7,
  sectionStaffGap: 6,
  columnStaffGap: 8,
  staffBottomPadding: 5,
  textSidePadding: 3,
  sectionGapX: 3,
  sectionGapY: 3,
  columnGap: 2.2,
  nestedGap: 2,
  nestedColumnsPerRow: 5,
  nestedMinRowHeight: 24,
  // 有序横条布局的最小尺寸：格宽至少容下一列固定字号的竖排名称（原稿标题偏移 + 半个字宽 +
  // 边距：深层 12px 字约 19px，下级 14px 字约 22px，直接下级 18px 字约 28px），行高至少容下几个字。
  stripMinWidth: 19,
  columnStripMinWidth: 22,
  sectionStripMinWidth: 28,
  nestedStripMinRowHeight: 40,
  // 层次：各层标题字号固定（不随格子大小缩放），下级框在上级框内缩进 nestPadding。
  fixedTitleFontSizes: { focus: 32, section: 18, column: 14, nested: 12 },
  nestPadding: 4,
  sectionLabelMin: 40,
  sectionLabelMax: 72,
  branchLabelMin: 25,
  // 原稿典型直接机构格约 70×211.61，深层格约 60×106.17。
  // 面积只决定整图可放大的上限，不能替代局部全文适配。
  columnReferenceArea: 70 * 211.61,
  nestedReferenceArea: 60 * 106.17,
};

export function fitCompositionBlock(block, bounds, { maxScale = 2.4 } = {}) {
  if (!block || !bounds || block.width <= 0 || block.height <= 0) return null;
  const scale = Math.min(
    maxScale,
    bounds.width / block.width,
    bounds.height / block.height
  );
  const renderedWidth = block.width * scale;
  const renderedHeight = block.height * scale;
  return {
    scale,
    x: bounds.x + (bounds.width - renderedWidth) / 2,
    y: bounds.y + (bounds.height - renderedHeight) / 2,
    translateX: bounds.x + (bounds.width - renderedWidth) / 2 - block.x * scale,
    translateY: bounds.y + (bounds.height - renderedHeight) / 2 - block.y * scale,
    width: renderedWidth,
    height: renderedHeight,
  };
}

export function staffTextCols(staffText, _geometry = COMPOSITION_GEOMETRY, charsPerCol = 26) {
  if (!staffText) return 0;
  return Math.max(1, Math.ceil(String(staffText).length / charsPerCol));
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function characters(value) {
  return Array.from(String(value || ""));
}

function isMissingStaffText(value) {
  return /^(?:编制|员额)?未载[。.]?$/.test(String(value || "").trim());
}

// 原稿没有“编制未载”占位，也不按官/吏类型拆成左右并列轨道。模型已经把
// 官职排成阅读顺序，这里保持该顺序合为一段，随后只按可用高度切列。
function continuousStaffText(source) {
  const pieces = (source.staffItems || [])
    .map((item) => String(item.text || "").trim())
    .filter(Boolean);
  if (pieces.length) return pieces.join("，");
  const fallback = String(source.staffText || "").trim();
  return source.staff?.length && fallback && !isMissingStaffText(fallback) ? fallback : "";
}

function textRole(kind, depth, geometry) {
  const fixed = geometry.fixedTitleFontSizes || {};
  if (kind === "focus") {
    return {
      fixedTitleFontSize: fixed.focus,
      baseTitleFontSize: geometry.focusTitleFontSize,
      titleXOffset: geometry.focusTitleXOffset,
      titleYOffset: geometry.focusTitleYOffset,
      titleMinFontSize: geometry.focusTitleMinFontSize,
      staffFontSize: geometry.summaryStaffFontSize,
      staffGap: geometry.focusStaffGap,
      staffClass: "cls-30",
      maxScale: geometry.focusTypographyMaxScale,
      sparseTopPaddingRatio: 0.016,
      sparseTopPaddingMax: 14,
    };
  }
  if (kind === "section") {
    return {
      fixedTitleFontSize: fixed.section,
      baseTitleFontSize: geometry.sectionTitleFontSize,
      titleXOffset: geometry.sectionTitleXOffset,
      titleYOffset: geometry.sectionTitleYOffset,
      titleMinFontSize: geometry.sectionTitleMinFontSize,
      staffFontSize: geometry.summaryStaffFontSize,
      staffGap: geometry.sectionStaffGap,
      staffClass: "cls-30",
      maxScale: geometry.sectionTypographyMaxScale,
      sparseTopPaddingRatio: 0.024,
      sparseTopPaddingMax: 18,
    };
  }
  const nested = depth > 1;
  return {
    fixedTitleFontSize: nested ? fixed.nested : fixed.column,
    baseTitleFontSize: nested
      ? geometry.nestedTitleFontSize
      : geometry.columnTitleFontSize,
    titleXOffset: nested ? geometry.nestedTitleXOffset : geometry.columnTitleXOffset,
    titleYOffset: nested ? geometry.nestedTitleYOffset : geometry.columnTitleYOffset,
    titleMinFontSize: nested
      ? geometry.nestedTitleMinFontSize
      : geometry.columnTitleMinFontSize,
    staffFontSize: geometry.staffFontSize,
    staffGap: geometry.columnStaffGap,
    staffClass: "cls-31",
    maxScale: nested
      ? geometry.nestedTypographyMaxScale
      : geometry.columnTypographyMaxScale,
    sparseTopPaddingRatio: nested ? 0.032 : 0.034,
    sparseTopPaddingMax: nested ? 21 : 24,
  };
}

function median(values) {
  if (!values.length) return 0;
  const ordered = [...values].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2
    ? ordered[middle]
    : (ordered[middle - 1] + ordered[middle]) / 2;
}

function roleTargetScale(globalScale, role, geometry) {
  const globalMax = Math.max(1, geometry.typographyMaxScale);
  const progress = clamp((globalScale - 1) / (globalMax - 1 || 1), 0, 1);
  return 1 + (Math.max(1, role.maxScale) - 1) * progress;
}

function descendingValues(max, min, step) {
  if (max < min) return [];
  const result = [max];
  let next = Math.floor((max - 1e-9) / step) * step;
  while (next >= min - 1e-9) {
    if (Math.abs(next - result.at(-1)) > 1e-9) result.push(next);
    next -= step;
  }
  if (Math.abs(result.at(-1) - min) > 1e-9) result.push(min);
  return result;
}

function adaptiveRole(role, rect, typeScale, targetScale, globalProgress, geometry) {
  const scaleProgress = targetScale > 1
    ? clamp((typeScale - 1) / (targetScale - 1), 0, 1)
    : 0;
  const localGrowth = globalProgress * scaleProgress;
  const sparseTopPadding = clamp(
    rect.height * role.sparseTopPaddingRatio,
    role.titleYOffset,
    role.sparseTopPaddingMax,
  );
  const titleYOffset = role.titleYOffset
    + (sparseTopPadding - role.titleYOffset) * localGrowth;
  const compression = Math.min(1, typeScale);
  const growth = Math.max(0, typeScale - 1);
  const staffFontSize = Math.min(
    geometry.staffMaxFontSize,
    role.staffFontSize * typeScale,
  );
  return {
    ...role,
    titleYOffset: titleYOffset * compression,
    staffFontSize,
    staffTrackPitch: staffFontSize * 1.2,
    staffGap: role.staffGap * compression * (1 + growth * 0.5),
    sidePadding: geometry.textSidePadding * compression * Math.sqrt(Math.max(1, typeScale)),
    bottomPadding: geometry.staffBottomPadding * compression * Math.sqrt(Math.max(1, typeScale)),
    titleColGap: geometry.titleColGap * compression * Math.sqrt(Math.max(1, typeScale)),
  };
}

function horizontalTextMetrics({
  role,
  fontSize,
  titleCols,
  titlePitch,
  staffTrackCount,
  geometry,
}) {
  const staffHalfSpan = staffTrackCount
    ? (staffTrackCount - 1) * role.staffTrackPitch / 2 + role.staffFontSize / 2
    : 0;
  // 多列编制围绕标题基线居中，列数较多时只把整组向右平移到安全边距内。
  const titleXOffset = Math.max(
    role.titleXOffset,
    staffTrackCount ? role.sidePadding + staffHalfSpan : role.titleXOffset,
  );
  const titleRight = titleXOffset
    + Math.max(0, titleCols - 1) * titlePitch
    + fontSize / 2;
  const staffRight = staffTrackCount ? titleXOffset + staffHalfSpan : 0;
  return {
    titleXOffset,
    staffRightmostXOffset: titleXOffset
      + Math.max(0, staffTrackCount - 1) * role.staffTrackPitch / 2,
    requiredWidth: Math.max(titleRight, staffRight) + role.sidePadding,
  };
}

function staffTracksFor(staffChars, charsPerCol) {
  if (!staffChars.length || charsPerCol <= 0) return [];
  const tracks = [];
  for (let offset = 0; offset < staffChars.length; offset += charsPerCol) {
    tracks.push({
      text: staffChars.slice(offset, offset + charsPerCol).join(""),
      kind: "neutral",
      staffType: "",
      continuation: offset > 0,
    });
  }
  return tracks;
}

function typographyCandidate(source, {
  kind,
  rect,
  baseFontSize,
  geometry,
  depth,
  role,
  typeScale,
  targetScale,
  globalProgress,
  allowTruncation = false,
  allowEmptyStaff = false,
  preferBalanced = false,
}) {
  const dynamicRole = adaptiveRole(
    role,
    rect,
    typeScale,
    targetScale,
    globalProgress,
    geometry,
  );
  const titleChars = characters(source.title);
  const staffChars = characters(continuousStaffText(source));
  // 层次编码：标题字号按层级固定，放不下时截断而不缩字，避免小格的上级标题比下级还小。
  const fixedTitle = role.fixedTitleFontSize;
  const maxTitleFontSize = fixedTitle ?? baseFontSize * typeScale;
  const minTitleFontSize = fixedTitle ?? Math.min(
    role.titleMinFontSize,
    maxTitleFontSize,
  );
  const fontSizes = descendingValues(maxTitleFontSize, minTitleFontSize, 0.5);
  const titleLength = Math.max(1, titleChars.length);
  let best = null;

  // 先保持更自然的单列标题，并在该列内作 0.5px 级回缩；只有最小字号
  // 仍放不下时才增加标题列，避免七字深层标题无谓拆成两列。
  for (let requestedCols = 1; requestedCols <= titleLength; requestedCols += 1) {
    for (const resolvedFontSize of fontSizes) {
      const titleCapacity = Math.max(1, Math.ceil(titleLength / requestedCols));
      const titleCols = Math.max(1, Math.ceil(titleLength / titleCapacity));
      const emergencyRole = allowTruncation
        ? {
          ...dynamicRole,
          sidePadding: Math.min(dynamicRole.sidePadding, rect.width * 0.08),
          titleColGap: Math.min(dynamicRole.titleColGap, rect.width * 0.04),
        }
        : dynamicRole;
      const titlePitch = resolvedFontSize + emergencyRole.titleColGap;
      const titleWidth = titleCols * resolvedFontSize
        + Math.max(0, titleCols - 1) * emergencyRole.titleColGap;
      const titleLines = Math.min(titleLength, titleCapacity);
      const titleScale = resolvedFontSize / baseFontSize;
      const naturalTitleX = role.titleXOffset
        * (typeScale < 1 ? typeScale : Math.max(1, titleScale));
      const titleXBase = allowTruncation
        ? Math.min(
          naturalTitleX,
          emergencyRole.sidePadding + resolvedFontSize / 2,
        )
        : naturalTitleX;
      const roleForMeasure = { ...emergencyRole, titleXOffset: titleXBase };
      const titleBottom = roleForMeasure.titleYOffset + titleLines * resolvedFontSize;
      const staffYOffset = titleBottom + (staffChars.length ? roleForMeasure.staffGap : 0);
      const availableStaffHeight = Math.max(
        0,
        rect.height - staffYOffset - roleForMeasure.bottomPadding,
      );
      const charsPerCol = Math.floor(availableStaffHeight / roleForMeasure.staffFontSize);
      const staffVerticalTruncated = staffChars.length > 0 && charsPerCol <= 0;
      if (staffVerticalTruncated && !allowTruncation) continue;
      if (staffVerticalTruncated && !allowEmptyStaff) continue;
      const allTracks = staffTracksFor(staffChars, charsPerCol);
      const fullHorizontal = horizontalTextMetrics({
        role: roleForMeasure,
        fontSize: resolvedFontSize,
        titleCols,
        titlePitch,
        staffTrackCount: allTracks.length,
        geometry,
      });
      const titleFitsVertically = titleBottom
        + (staffChars.length ? 0 : roleForMeasure.titleYOffset)
        <= rect.height + 1e-9;
      const fullFit = titleFitsVertically
        && fullHorizontal.requiredWidth <= rect.width + 1e-9;
      if (!fullFit && !allowTruncation) continue;

      let visibleTrackCount = allTracks.length;
      let horizontal = fullHorizontal;
      if (allowTruncation) {
        while (visibleTrackCount > 0 && horizontal.requiredWidth > rect.width + 1e-9) {
          visibleTrackCount -= 1;
          horizontal = horizontalTextMetrics({
            role: roleForMeasure,
            fontSize: resolvedFontSize,
            titleCols,
            titlePitch,
            staffTrackCount: visibleTrackCount,
            geometry,
          });
        }
        if (horizontal.requiredWidth > rect.width + 1e-9 || !titleFitsVertically) continue;
        if (staffChars.length && visibleTrackCount === 0 && !allowEmptyStaff) continue;
      }
      const staffTracks = allTracks.slice(0, visibleTrackCount).map((track) => ({ ...track }));
      const truncated = staffVerticalTruncated || visibleTrackCount < allTracks.length;
      if (truncated && staffTracks.length) {
        const last = staffTracks.at(-1);
        const lastChars = characters(last.text);
        last.text = `${lastChars.slice(0, Math.max(0, charsPerCol - 1)).join("")}…`;
      }
      const metrics = {
        fontSize: resolvedFontSize,
        typeScale,
        titleCapacity,
        titleCols,
        titleLines,
        titlePitch,
        titleWidth,
        titleXOffset: horizontal.titleXOffset,
        titleYOffset: roleForMeasure.titleYOffset,
        staffYOffset,
        staffTracks,
        staffTrackCount: allTracks.length,
        visibleStaffTrackCount: staffTracks.length,
        staffRightmostXOffset: horizontal.staffRightmostXOffset,
        staffTrackPitch: roleForMeasure.staffTrackPitch,
        staffFontSize: roleForMeasure.staffFontSize,
        staffGap: roleForMeasure.staffGap,
        staffBottomPadding: roleForMeasure.bottomPadding,
        staffMode: "below",
        staffClass: role.staffClass,
        fullRequiredWidth: fullHorizontal.requiredWidth,
        requiredWidth: horizontal.requiredWidth,
        charsPerStaffCol: charsPerCol,
        truncated,
      };
      if (!preferBalanced) return metrics;
      if (
        !best
        || metrics.fontSize > best.fontSize + 1e-9
        || (
          Math.abs(metrics.fontSize - best.fontSize) <= 1e-9
          && metrics.titleCols < best.titleCols
        )
      ) best = metrics;
    }
  }
  return best;
}

export function solveLabelTypography(source, {
  kind = "column",
  rect,
  fontSize = null,
  geometry = COMPOSITION_GEOMETRY,
  depth = source?.depth ?? 1,
  globalScale = 1,
} = {}) {
  if (!source || !rect || rect.width <= 0 || rect.height <= 0) return null;
  const role = textRole(kind, depth, geometry);
  const baseFontSize = fontSize || role.baseTitleFontSize;
  const targetScale = roleTargetScale(globalScale, role, geometry);
  const globalProgress = clamp(
    (globalScale - 1) / (Math.max(1, geometry.typographyMaxScale) - 1 || 1),
    0,
    1,
  );
  const minScale = Math.min(1, geometry.typographyMinScale);
  const typeScales = descendingValues(targetScale, minScale, 0.025);
  let best = null;
  let bestBalancedScale = -Infinity;
  for (const typeScale of typeScales) {
    if (globalScale > 1 && typeScale < bestBalancedScale - 1e-9) break;
    const candidate = typographyCandidate(source, {
      kind,
      rect,
      baseFontSize,
      geometry,
      depth,
      role,
      typeScale,
      targetScale,
      globalProgress,
      preferBalanced: globalScale > 1,
    });
    if (!candidate) continue;
    // 原稿密集态保留既有角色比例；进入自适应态后，以标题与编制两者中
    // 较小的相对尺度为主，防止“空间变大、编制变大、标题反而变小”。
    if (globalScale <= 1) return candidate;
    const titleScale = candidate.fontSize / baseFontSize;
    const balancedScale = Math.min(titleScale, candidate.typeScale);
    const bestTitleScale = best ? best.fontSize / baseFontSize : -Infinity;
    if (
      balancedScale > bestBalancedScale + 1e-9
      || (
        Math.abs(balancedScale - bestBalancedScale) <= 1e-9
        && (
          titleScale > bestTitleScale + 1e-9
          || (
            Math.abs(titleScale - bestTitleScale) <= 1e-9
            && candidate.typeScale > best.typeScale + 1e-9
          )
        )
      )
    ) {
      best = candidate;
      bestBalancedScale = balancedScale;
    }
  }
  if (best) return best;
  const emergencyMinFontSize = Math.max(
    Number.EPSILON,
    Math.min(1, rect.width * 0.5),
  );
  const emergencyRole = { ...role, titleMinFontSize: emergencyMinFontSize };
  const truncated = typographyCandidate(source, {
    kind,
    rect,
    baseFontSize,
    geometry,
    depth,
    role: emergencyRole,
    typeScale: minScale,
    targetScale,
    globalProgress: 0,
    allowTruncation: true,
  });
  if (truncated) return truncated;
  // 比格子还小的不可约极端状态也必须保住机构名；只有连一个省略号都
  // 没有空间时，才允许编制轨为空，并继续显式返回 truncated=true。
  const titleOnlyFallback = typographyCandidate(source, {
    kind,
    rect,
    baseFontSize,
    geometry,
    depth,
    role: emergencyRole,
    typeScale: minScale,
    targetScale,
    globalProgress: 0,
    allowTruncation: true,
    allowEmptyStaff: true,
  });
  if (titleOnlyFallback) return titleOnlyFallback;

  // 任意正尺寸格都必须返回有限坐标，避免 placedLabel 把缺失量传播为
  // translate(NaN NaN)。此路径只处理比 1px 字还窄的不可约数据密度。
  const titleChars = characters(source.title);
  const titleLength = Math.max(1, titleChars.length);
  const emergencyFontSize = Math.max(
    Number.EPSILON,
    Math.min(rect.width, rect.height / titleLength),
  );
  const hasStaff = characters(continuousStaffText(source)).length > 0;
  return {
    fontSize: emergencyFontSize,
    typeScale: emergencyFontSize / baseFontSize,
    titleCapacity: titleLength,
    titleCols: 1,
    titleLines: titleLength,
    titlePitch: emergencyFontSize,
    titleWidth: emergencyFontSize,
    titleXOffset: emergencyFontSize / 2,
    titleYOffset: 0,
    staffYOffset: titleLength * emergencyFontSize,
    staffTracks: [],
    staffTrackCount: 0,
    visibleStaffTrackCount: 0,
    staffRightmostXOffset: emergencyFontSize / 2,
    staffTrackPitch: Math.max(Number.EPSILON, emergencyFontSize * 1.2),
    staffFontSize: Math.max(Number.EPSILON, Math.min(role.staffFontSize, emergencyFontSize)),
    staffGap: 0,
    staffBottomPadding: 0,
    staffMode: "below",
    staffClass: role.staffClass,
    fullRequiredWidth: emergencyFontSize,
    requiredWidth: emergencyFontSize,
    charsPerStaffCol: 0,
    truncated: hasStaff,
  };
}

function labelMetrics(source, options) {
  return solveLabelTypography(source, {
    ...options,
    globalScale: options.globalScale ?? 1,
  });
}

function placedLabel(source, {
  kind,
  rect,
  labelRect = rect,
  fontSize,
  geometry,
  globalScale = 1,
  depth = source.depth ?? 0,
  children = [],
}) {
  const metrics = labelMetrics(source, {
    kind,
    rect: labelRect,
    fontSize,
    geometry,
    depth,
    globalScale,
  });
  const quota = ownQuotaOf(source);
  const placed = {
    kind,
    ...source,
    depth,
    rect,
    labelRect,
    children,
    ...metrics,
    // 面积按员额：只有本机构直属编制一条员额都没有（或无编制记录）时，面积才完全是 1 人占位，
    // 此时绘制斜线；部分编制有员额的按已知人数计，不铺斜线，以免与占位格混淆。
    ownQuota: quota.value,
    quotaMissing: kind !== "focus" && (quota.noStaff || quota.missingCount === (source.staff || []).length),
  };
  if (kind === "focus") {
    const plateScale = metrics.fontSize / geometry.focusTitleFontSize;
    placed.titlePlateRect = {
      x: rect.x - geometry.outerPadding + 0.24,
      y: rect.y - geometry.outerPadding + 1.32,
      width: Math.min(
        40.67 * Math.max(1, plateScale),
        Math.max(0, rect.width + geometry.outerPadding - 1),
      ),
      height: Math.min(
        rect.height + geometry.outerPadding - 2,
        characters(source.title).length * metrics.fontSize
          + 14.81 * Math.max(1, plateScale)
      ),
    };
  }
  return placed;
}

// 面积编码员额人数：机构自身直属编制的员额之和，加上全部下级机构的员额。
// 员额未载的每条编制、以及没有编制记录的机构，按 1 人计面积，并在 quotaMissing 中标出。
export function ownQuotaOf(node) {
  const staff = node?.staff || [];
  if (!staff.length) return { value: 1, missingCount: 0, noStaff: true };
  let value = 0;
  let missingCount = 0;
  for (const edge of staff) {
    const quota = parseQuota(edge.staff_quota);
    if (quota) value += quota.value;
    else { value += 1; missingCount += 1; }
  }
  return { value, missingCount, noStaff: false };
}

export function nodeWeight(node) {
  return ownQuotaOf(node).value
    + (node.children || []).reduce((sum, child) => sum + nodeWeight(child), 0);
}

function sectionWeight(section) {
  return nodeWeight({ ...section, children: section.columns || section.children || [] });
}

// 在 total 中按 weights 分配长度，且每项不小于 mins；放不下最小值时按最小值比例压缩。
export function allocateWithMinimum(weights, total, mins) {
  const count = weights.length;
  if (!count) return [];
  const minSum = mins.reduce((sum, value) => sum + value, 0);
  if (minSum >= total) return mins.map((value) => (minSum ? total * value / minSum : total / count));
  const fixed = new Array(count).fill(false);
  let sizes = [];
  for (let pass = 0; pass <= count; pass += 1) {
    const freeWeight = weights.reduce((sum, value, index) => (fixed[index] ? sum : sum + value), 0);
    const room = total - mins.reduce((sum, value, index) => (fixed[index] ? sum + value : sum), 0);
    const freeCount = fixed.filter((value) => !value).length || 1;
    let changed = false;
    sizes = weights.map((value, index) => {
      if (fixed[index]) return mins[index];
      const size = freeWeight ? room * value / freeWeight : room / freeCount;
      if (size < mins[index] - 1e-9) { fixed[index] = true; changed = true; }
      return size;
    });
    if (!changed) break;
  }
  return sizes.map((size, index) => (fixed[index] ? mins[index] : size));
}

/**
 * 有序横条布局（Bederson 等 2002 的 strip treemap，只用横条）：保持 items 的先后，逐行从左到右排；
 * 当前行再加一项会使行内平均长宽比变差、或行内最小宽度放不下时换行。行高按行内权重和分配，
 * 格宽按各项权重分配，二者都受最小尺寸约束。返回与 items 同序的矩形。
 */
export function orderedHorizontalStrip(items, rect, {
  gap = 0,
  weightOf = () => 1,
  minWidthOf = () => 0,
  minHeight = 0,
} = {}) {
  if (!items?.length) return [];
  const weights = items.map((item) => Math.max(1e-6, weightOf(item)));
  const mins = items.map((item) => minWidthOf(item));
  const total = weights.reduce((sum, value) => sum + value, 0);
  const rowAspect = (indices) => {
    const rowWeight = indices.reduce((sum, index) => sum + weights[index], 0);
    const height = rect.height * rowWeight / total;
    return indices.reduce((sum, index) => {
      const width = rect.width * weights[index] / rowWeight;
      return sum + Math.max(width / height, height / width);
    }, 0) / indices.length;
  };
  const fits = (indices) => (
    indices.reduce((sum, index) => sum + mins[index], 0) + gap * (indices.length - 1) <= rect.width + 1e-9
  );
  const rows = [];
  let row = [];
  items.forEach((_, index) => {
    if (!row.length) { row.push(index); return; }
    const next = [...row, index];
    if (fits(next) && rowAspect(next) <= rowAspect(row)) row = next;
    else { rows.push(row); row = [index]; }
  });
  if (row.length) rows.push(row);
  // 末行全是小机构时，自然行高会低于最小行高、被迫放大；能放下最小宽度就并入上一行。
  if (rows.length > 1) {
    const last = rows.at(-1);
    const lastWeight = last.reduce((sum, index) => sum + weights[index], 0);
    const merged = [...rows.at(-2), ...last];
    if (rect.height * lastWeight / total < minHeight && fits(merged)) rows.splice(-2, 2, merged);
  }
  const heights = allocateWithMinimum(
    rows.map((indices) => indices.reduce((sum, index) => sum + weights[index], 0)),
    Math.max(0, rect.height - gap * (rows.length - 1)),
    rows.map(() => minHeight),
  );
  const rects = new Array(items.length);
  let y = rect.y;
  rows.forEach((indices, rowIndex) => {
    const widths = allocateWithMinimum(
      indices.map((index) => weights[index]),
      Math.max(0, rect.width - gap * (indices.length - 1)),
      indices.map((index) => mins[index]),
    );
    let x = rect.x;
    indices.forEach((index, column) => {
      rects[index] = { x, y, width: widths[column], height: heights[rowIndex] };
      x += widths[column] + gap;
    });
    y += heights[rowIndex] + gap;
  });
  return rects;
}

// 格子最小宽度：没有下级的机构容下一列竖排名称；有下级的再留出一列下级。
// depth 1（直接下级的下级）用 14px 标题，更深用 12px；有下级时再留一列下级与内边距。
function branchMinWidth(node, geometry) {
  const own = (node.depth ?? 1) > 1 ? geometry.stripMinWidth : geometry.columnStripMinWidth;
  return node.children?.length
    ? own + geometry.nestedGap + geometry.stripMinWidth + geometry.nestPadding * 2
    : own;
}

function sectionMinWidth(block, geometry) {
  // 没有下级的块与嵌套机构同样只需容下一列竖排名称，避免 1 人的块被放大成数倍面积。
  return block.columns?.length
    ? geometry.sectionStripMinWidth + geometry.columnGap + geometry.columnStripMinWidth + geometry.nestPadding * 2
    : geometry.sectionStripMinWidth;
}

function preferredInternalRows(section) {
  const columns = section.columns || [];
  const demand = columns.reduce((sum, child) => sum + nodeWeight(child), 0);
  return columns.length >= 6 || demand >= 11 ? 2 : 1;
}

function allocateWidths(items, totalWidth, gap, weightOf) {
  if (!items.length) return [];
  const available = Math.max(0, totalWidth - gap * Math.max(0, items.length - 1));
  const weights = items.map((item) => Math.max(0.35, Math.sqrt(weightOf(item))));
  const totalWeight = weights.reduce((sum, value) => sum + value, 0);
  let used = 0;
  return items.map((item, index) => {
    const width = index === items.length - 1
      ? Math.max(0, available - used)
      : available * (weights[index] / totalWeight);
    used += width;
    return width;
  });
}

function balancedGroups(items, rowCount, weightOf) {
  if (!items.length) return [];
  const rows = Math.max(1, Math.min(rowCount, items.length));
  const total = items.reduce((sum, item) => sum + weightOf(item), 0);
  const target = total / rows;
  const result = [];
  let start = 0;
  let remainingRows = rows;
  while (remainingRows > 0) {
    if (remainingRows === 1) {
      result.push(items.slice(start));
      break;
    }
    const maxEnd = items.length - (remainingRows - 1);
    let bestEnd = start + 1;
    let weight = 0;
    let bestDistance = Infinity;
    for (let end = start + 1; end <= maxEnd; end += 1) {
      weight += weightOf(items[end - 1]);
      const distance = Math.abs(weight - target);
      if (distance <= bestDistance) {
        bestDistance = distance;
        bestEnd = end;
      } else if (weight > target) {
        break;
      }
    }
    result.push(items.slice(start, bestEnd));
    start = bestEnd;
    remainingRows -= 1;
  }
  return result;
}

export function nestedRowCountFor(children, childArea, geometry = COMPOSITION_GEOMETRY) {
  if (!children?.length || !childArea || childArea.height <= 0) return 1;
  const desiredRows = Math.ceil(children.length / geometry.nestedColumnsPerRow);
  const maxRowsByHeight = Math.max(1, Math.floor(
    (childArea.height + geometry.nestedGap)
      / (geometry.nestedMinRowHeight + geometry.nestedGap)
  ));
  return clamp(desiredRows, 1, Math.min(children.length, maxRowsByHeight));
}

function layoutBranch(node, rect, geometry, globalScale) {
  const depth = node.depth ?? 1;
  if (!node.children?.length) {
    return placedLabel(node, {
      kind: "column",
      rect,
      fontSize: depth > 1 ? geometry.nestedTitleFontSize : geometry.columnTitleFontSize,
      geometry,
      depth,
      globalScale,
    });
  }

  const baseFontSize = depth > 1
    ? geometry.nestedTitleFontSize
    : geometry.columnTitleFontSize;
  const probe = labelMetrics(node, {
    kind: "column",
    rect,
    fontSize: baseFontSize,
    geometry,
    depth,
    globalScale,
  });
  // 分支标题栏必须按真实文字轨数留宽；只按 staff_type 组数估宽会让贡院
  // 等长编制穿过父栏，压到右侧嵌套机构标题上。
  // 面积按员额：标题栏至少占本机构直属员额在全部员额中的比例宽度，下级只分其余部分，
  // 这样同为 1 人的格子在各处面积相近；文字需要更宽时仍按文字留宽，保证可读。
  const ownShareWidth = node.children?.length
    ? rect.width * ownQuotaOf(node).value / nodeWeight(node)
    : 0;
  // 有下级时标题栏以员额份额为准；文字需要更宽时最多放宽到份额的 1.25 倍，其余由字号缩小消化。
  const laneMin = depth > 1 ? geometry.stripMinWidth : geometry.columnStripMinWidth;
  const desiredLane = node.children?.length
    ? Math.max(laneMin, ownShareWidth, Math.min(probe.fullRequiredWidth, ownShareWidth * 1.25))
    : Math.max(geometry.branchLabelMin, probe.fullRequiredWidth);
  const labelWidth = clamp(
    desiredLane,
    node.children?.length ? laneMin : geometry.branchLabelMin,
    Math.max(laneMin, rect.width * 0.42, Math.min(ownShareWidth, rect.width - geometry.stripMinWidth - geometry.nestedGap))
  );
  const labelRect = {
    x: rect.x,
    y: rect.y,
    width: Math.min(labelWidth, rect.width),
    height: rect.height,
  };
  // 下级框在本机构框内四边缩进 nestPadding，与同级之间的细缝区分开，显出包含关系。
  const pad = geometry.nestPadding ?? 0;
  const childArea = {
    x: labelRect.x + labelRect.width + geometry.nestedGap,
    y: rect.y + pad,
    width: Math.max(0, rect.width - labelRect.width - geometry.nestedGap - pad),
    height: Math.max(0, rect.height - pad * 2),
  };
  // 下级按员额以有序横条排布，顺序不变。
  const childRects = orderedHorizontalStrip(node.children || [], childArea, {
    gap: geometry.nestedGap,
    weightOf: nodeWeight,
    minWidthOf: (child) => branchMinWidth(child, geometry),
    minHeight: geometry.nestedStripMinRowHeight,
  });
  const children = (node.children || []).map((child, index) => (
    layoutBranch(child, childRects[index], geometry, globalScale)
  ));
  return placedLabel(node, {
    kind: "column",
    rect,
    labelRect,
    fontSize: baseFontSize,
    geometry,
    depth,
    children,
    globalScale,
  });
}

function layoutSection(block, rect, geometry, globalScale) {
  const sectionProbe = labelMetrics(block.section, {
    kind: "section",
    rect,
    fontSize: geometry.sectionTitleFontSize,
    geometry,
    depth: 0,
    globalScale,
  });
  // 没有下级的块只有名称与编制，标题栏占满整块。
  // 同 layoutBranch：标题栏宽度不小于直属员额的比例份额。
  const ownShareWidth = block.columns.length
    ? rect.width * ownQuotaOf(block.section).value / block.weight
    : 0;
  const labelWidth = block.columns.length
    ? clamp(
      Math.max(geometry.sectionStripMinWidth, ownShareWidth, Math.min(sectionProbe.fullRequiredWidth, ownShareWidth * 1.25)),
      geometry.sectionStripMinWidth,
      Math.max(
        Math.min(geometry.sectionLabelMax, rect.width * 0.28),
        Math.min(ownShareWidth, rect.width - geometry.stripMinWidth - geometry.columnGap),
      )
    )
    : rect.width;
  const labelRect = { x: rect.x, y: rect.y, width: labelWidth, height: rect.height };
  const label = placedLabel(block.section, {
    kind: "section",
    rect: labelRect,
    fontSize: geometry.sectionTitleFontSize,
    geometry,
    depth: 0,
    globalScale,
  });
  const pad = geometry.nestPadding ?? 0;
  const content = {
    x: labelRect.x + labelRect.width + geometry.columnGap,
    y: rect.y + pad,
    width: Math.max(0, rect.width - labelRect.width - geometry.columnGap - pad),
    height: Math.max(0, rect.height - pad * 2),
  };
  const nodeRects = orderedHorizontalStrip(block.columns, content, {
    gap: geometry.columnGap,
    weightOf: nodeWeight,
    minWidthOf: (node) => branchMinWidth(node, geometry),
    minHeight: geometry.nestedStripMinRowHeight,
  });
  const items = block.columns.map((node, index) => (
    layoutBranch(node, nodeRects[index], geometry, globalScale)
  ));
  return { ...block, rect, label, items };
}

// 块序由模型给定（辞典条目行序），这里只按权重切行，不改变先后。
function outerRows(blocks) {
  if (blocks.length <= 4) return [blocks];
  const rowCount = blocks.length <= 8 ? 2 : 3;
  return balancedGroups(blocks, rowCount, (block) => block.weight);
}

function flattenItems(items) {
  const result = [];
  const visit = (item) => {
    result.push(item);
    for (const child of item.children || []) visit(child);
  };
  for (const item of items) visit(item);
  return result;
}

function layoutCompositionPass(model, {
  origin = { x: 503.48, y: 147.58 },
  maxWidth = 1309.84,
  maxHeight = 717.85,
  geometry = COMPOSITION_GEOMETRY,
  globalScale = 1,
} = {}) {
  if (!model) return null;
  const parentRect = { x: origin.x, y: origin.y, width: maxWidth, height: maxHeight };
  const inner = {
    x: parentRect.x + geometry.outerPadding,
    y: parentRect.y + geometry.outerPadding,
    width: parentRect.width - geometry.outerPadding * 2,
    height: parentRect.height - geometry.outerPadding * 2,
  };
  const focusSource = model.selfColumn || {
    id: model.focus.id,
    title: model.focus.title,
    staff: [],
    staffItems: [],
    staffText: "",
  };
  const focusProbe = labelMetrics(focusSource, {
    kind: "focus",
    rect: inner,
    fontSize: geometry.focusTitleFontSize,
    geometry,
    depth: -1,
    globalScale,
  });
  const focusLaneWidth = clamp(
    Math.max(geometry.focusLaneMin, focusProbe.fullRequiredWidth),
    geometry.focusLaneMin,
    geometry.focusLaneMax
  );
  const focusRect = { x: inner.x, y: inner.y, width: focusLaneWidth, height: inner.height };
  const focusLabel = placedLabel(focusSource, {
    kind: "focus",
    rect: focusRect,
    fontSize: geometry.focusTitleFontSize,
    geometry,
    depth: -1,
    globalScale,
  });

  const blocks = model.sections
    .map((section) => ({
      kind: "section",
      id: section.id,
      section,
      columns: section.columns || section.children || [],
      internalRows: preferredInternalRows(section),
      weight: sectionWeight(section),
    }));

  const grid = {
    x: focusRect.x + focusRect.width + geometry.sectionGapX,
    y: inner.y,
    width: Math.max(0, inner.width - focusRect.width - geometry.sectionGapX),
    height: inner.height,
  };
  // 块序由模型给定（数据原本顺序）；面积按员额，以有序横条逐行从左到右排布。
  // 行间距沿用 sectionGapY 与 sectionGapX 中较小者，保证横竖细缝一致。
  const blockRects = orderedHorizontalStrip(blocks, grid, {
    gap: Math.min(geometry.sectionGapX, geometry.sectionGapY),
    weightOf: (block) => block.weight,
    minWidthOf: (block) => sectionMinWidth(block, geometry),
    minHeight: geometry.nestedStripMinRowHeight,
  });
  const placedBlocks = blocks.map((block, index) => (
    layoutSection(block, blockRects[index], geometry, globalScale)
  ));

  const allItems = [focusLabel];
  for (const block of placedBlocks) {
    if (block.label) allItems.push(block.label);
    allItems.push(...flattenItems(block.items));
  }
  return {
    origin,
    geometry,
    focus: model.focus,
    parentRect,
    focusLabel,
    blocks: placedBlocks,
    items: allItems,
    bounds: parentRect,
    rowCount: new Set(placedBlocks.map((block) => Math.round(block.rect.y * 100))).size,
    typographyScale: globalScale,
  };
}

export function compositionDensityScale(layoutOrItems, {
  geometry = COMPOSITION_GEOMETRY,
} = {}) {
  const allItems = Array.isArray(layoutOrItems)
    ? layoutOrItems
    : layoutOrItems?.items || [];
  const columns = allItems.filter((item) => (
    item.kind === "column"
      && item.labelRect?.width > 0
      && item.labelRect?.height > 0
  ));
  const candidates = columns.length
    ? columns
    : allItems.filter((item) => item.labelRect?.width > 0 && item.labelRect?.height > 0);
  if (!candidates.length) return 1;

  const count = candidates.length;
  const maxScale = Math.max(1, geometry.typographyMaxScale);
  const areaRatios = candidates.map((item) => {
    const referenceArea = item.depth > 1
      ? geometry.nestedReferenceArea
      : geometry.columnReferenceArea;
    return (item.labelRect.width * item.labelRect.height) / referenceArea;
  });
  const areaScale = clamp(
    Math.pow(Math.max(1, median(areaRatios)), 0.23),
    1,
    maxScale,
  );
  // 12 个及以上沿用原稿密集字号；4 个直接机构可使用完整稀疏上限。
  const countScale = count >= 12
    ? 1
    : clamp(1 + ((12 - count) / 8) * (maxScale - 1), 1, maxScale);
  return Math.round(Math.min(areaScale, countScale) * 1000) / 1000;
}

// 严格员额模式沿用有序横条与原有层级返回结构；文字不参与几何计算。
// 未知或近似员额不虚构面积，通过 excluded 保留给详情和提示。
function strictOwnQuota(source) {
  const staff = source.staff || [];
  let value = 0;
  const excluded = [];
  for (const [index, edge] of staff.entries()) {
    const raw = String(edge.staff_quota ?? "").trim();
    // 纯数词带单位也是确数；parseQuota 的其他说明文本仍按近似处理。
    const normalized = raw.replace(/^(\d+(?:\.\d+)?)\s*[员人名]$/, "$1");
    const chinese = /^[零〇一二两三四五六七八九十百千万]+$/.test(normalized)
      ? `${normalized}人` : normalized;
    const quota = /^[零〇][员人名]?$/.test(chinese)
      ? { value: 0, approx: false } : parseQuota(chinese);
    if (quota && !quota.approx && Number.isSafeInteger(quota.value) && quota.value >= 0) {
      value += quota.value;
    } else {
      excluded.push({ id: source.id, title: source.title, staffQuota: edge.staff_quota,
        officialTitle: source.staffItems?.[index]?.title,
        reason: !quota ? "员额未明" : quota.approx ? "员额为区间或约数" : "员额不是有效非负整数" });
    }
  }
  if (!staff.length) excluded.push({ id: source.id, title: source.title, reason: "无编制记录" });
  return { value, excluded };
}

function layoutStrictComposition(model, {
  origin = { x: 503.48, y: 147.58 },
  maxWidth = 1309.84,
  maxHeight = 717.85,
  geometry = COMPOSITION_GEOMETRY,
} = {}) {
  const parentRect = { x: origin.x, y: origin.y, width: maxWidth, height: maxHeight };
  const measure = (source, children = source.children || []) => {
    const own = strictOwnQuota(source);
    const branches = children.map((child) => measure(child));
    return { source, own, branches,
      total: own.value + branches.reduce((sum, child) => sum + child.total, 0),
      excluded: [...own.excluded, ...branches.flatMap((child) => child.excluded)] };
  };
  const focusSource = model.selfColumn || { ...model.focus, staff: [] };
  const focus = measure(focusSource, []);
  const sections = (model.sections || []).map((source) => (
    measure(source, source.columns || source.children || [])
  ));
  const totalKnown = focus.total + sections.reduce((sum, node) => sum + node.total, 0);
  const excluded = [...focus.excluded, ...sections.flatMap((node) => node.excluded)];
  const makeLabel = (node, rect, labelRect, kind, depth, children = []) => ({
    ...node.source, kind, depth, rect, labelRect, children,
    horizontal: true,
    fontSize: textRole(kind, depth, geometry).fixedTitleFontSize
      ?? textRole(kind, depth, geometry).baseTitleFontSize,
    staffFontSize: kind === "focus" || kind === "section"
      ? geometry.summaryStaffFontSize : geometry.staffFontSize,
    staffClass: kind === "focus" || kind === "section" ? "cls-30" : "cls-31",
    ownQuota: node.own.value,
    totalKnown: node.total,
    excluded: node.excluded,
    quotaPartial: node.excluded.length > 0,
    quotaMissing: false,
  });
  // 每层只按直属员额比例分出左栏，下属继续复用原有横条算法；无最小尺寸或缝隙。
  const split = (node, rect) => {
    const width = node.total ? rect.width * node.own.value / node.total : 0;
    return {
      labelRect: { ...rect, width },
      content: { ...rect, x: rect.x + width, width: rect.width - width },
    };
  };
  const placeChildren = (branches, rect, depth) => {
    const visible = branches.filter((node) => node.total > 0);
    const rects = orderedHorizontalStrip(visible, rect, { weightOf: (node) => node.total });
    return visible.map((node, index) => {
      const childRect = rects[index];
      const { labelRect, content } = split(node, childRect);
      const children = placeChildren(node.branches, content, depth + 1);
      return makeLabel(node, childRect, labelRect, "column", depth, children);
    });
  };
  const focusWidth = totalKnown ? maxWidth * focus.total / totalKnown : 0;
  const focusRect = { ...parentRect, width: focusWidth };
  const focusLabel = makeLabel(focus, focusRect, focusRect, "focus", -1);
  const grid = { ...parentRect, x: parentRect.x + focusWidth, width: maxWidth - focusWidth };
  const visible = sections.filter((node) => node.total > 0);
  const sectionRects = orderedHorizontalStrip(visible, grid, { weightOf: (node) => node.total });
  const blocks = visible.map((node, index) => {
    const rect = sectionRects[index];
    const { labelRect, content } = split(node, rect);
    return { kind: "section", id: node.source.id, section: node.source,
      columns: node.branches.map((child) => child.source), weight: node.total,
      rect, label: makeLabel(node, labelRect, labelRect, "section", 0),
      items: placeChildren(node.branches, content, 1) };
  });
  const items = [focusLabel];
  for (const block of blocks) items.push(block.label, ...flattenItems(block.items));
  return { origin, geometry, focus: model.focus, parentRect, focusLabel, blocks, items,
    bounds: parentRect, typographyScale: 1,
    rowCount: new Set(blocks.map((block) => block.rect.y)).size,
    strictQuota: true, totalKnown, excluded, emptyQuota: totalKnown === 0 };
}

export function layoutComposition(model, options = {}) {
  if (!model) return null;
  if (options.strictQuota) return layoutStrictComposition(model, options);
  const geometry = options.geometry || COMPOSITION_GEOMETRY;
  const denseLayout = layoutCompositionPass(model, {
    ...options,
    geometry,
    globalScale: 1,
  });
  const typographyScale = compositionDensityScale(denseLayout, { geometry });
  if (typographyScale <= 1) return denseLayout;
  return layoutCompositionPass(model, {
    ...options,
    geometry,
    globalScale: typographyScale,
  });
}
