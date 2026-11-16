/**
 * 独立编制视图自适应矩形分块与竖排官职/员额字号排版几何算法（面积与宽度仅服务可读性排布，不冒充历史真实机构规模）。
 */
// 编制画板 4-02 的递归语义布局。
//
// 原稿不是卡片流，而是一个连续填满的机构总框：左侧为焦点机构标题与直属
// 编制，右侧每一块只表示焦点的直接下级；块内只排列该机构的直接孩子，
// 更深节点嵌套在自己的父列内部。每一行都重新分配列宽并填满可用区域，
// 因而不会出现“末行只有两列、右侧仍保留整块空白”的错误。

import {
  COMPOSITION_GEOMETRY,
  clamp,
  characters,
  isMissingStaffText,
  continuousStaffText,
  textRole,
  median,
  roleTargetScale,
  descendingValues,
  adaptiveRole,
  horizontalTextMetrics,
  ownQuotaOf,
  nodeWeight,
  sectionWeight,
  branchMinWidth,
  sectionMinWidth,
  compositionDensityScale,
} from "./composition_columns.js";
import {
  fitCompositionBlock,
  staffTracksFor,
  typographyCandidate,
  solveLabelTypography,
  allocateWithMinimum,
  orderedHorizontalStrip,
  layoutCompositionCells,
  preferredInternalRows,
  balancedGroups,
} from "./composition_pagination.js";

export {
  COMPOSITION_GEOMETRY,
  clamp,
  characters,
  isMissingStaffText,
  continuousStaffText,
  textRole,
  median,
  roleTargetScale,
  descendingValues,
  adaptiveRole,
  horizontalTextMetrics,
  ownQuotaOf,
  nodeWeight,
  sectionWeight,
  branchMinWidth,
  sectionMinWidth,
  compositionDensityScale,
  fitCompositionBlock,
  staffTracksFor,
  typographyCandidate,
  solveLabelTypography,
  allocateWithMinimum,
  orderedHorizontalStrip,
  layoutCompositionCells,
  preferredInternalRows,
  balancedGroups,
};

/**
 * 计算节点在默认或指定全局倍率下的文本排版度量。
 * @param {object} source 编制节点数据
 * @param {object} options 排版选项
 * @returns {object|null} 排版度量对象
 */
function labelMetrics(source, options) {
  return solveLabelTypography(source, {
    ...options,
    globalScale: options.globalScale ?? 1,
  });
}

/**
 * 组合节点几何矩形、最优文本排版度量与自身员额统计，生成最终可绘制的布局项。
 * @param {object} source 编制节点数据
 * @param {object} options 几何框、字号与子节点列表
 * @returns {object} 已定位的编制布局项
 */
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

/**
 * 递归排布单个下属机构分支及其内部子机构的矩形与文字度量。
 * @param {object} node 分支节点
 * @param {object} rect 分配给该分支的矩形
 * @param {object} geometry 几何配置
 * @param {number} globalScale 全局字号缩放比
 * @returns {object} 已排布的分支布局节点
 */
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
    ? Math.max(laneMin, ownShareWidth, Math.min((probe?.fullRequiredWidth || 0), ownShareWidth * 1.25))
    : Math.max(geometry.branchLabelMin, (probe?.fullRequiredWidth || 0));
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
  // 下级按员额使用所选铺排器；默认仍为原有横条。
  const childRects = layoutCompositionCells(node.children || [], childArea, {
    gap: geometry.nestedGap,
    weightOf: nodeWeight,
    minWidthOf: (child) => branchMinWidth(child, geometry),
    minHeight: geometry.nestedStripMinRowHeight,
  }, geometry);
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

/**
 * 排布一级下属机构分区（含左侧分区标题脊与右侧子机构矩阵）。
 * @param {object} block 分区块对象
 * @param {object} rect 分区矩形
 * @param {object} geometry 几何配置
 * @param {number} globalScale 全局字号缩放比
 * @returns {object} 已排布的分区节点
 */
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
      Math.max(geometry.sectionStripMinWidth, ownShareWidth, Math.min((sectionProbe?.fullRequiredWidth || 0), ownShareWidth * 1.25)),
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
  const nodeRects = layoutCompositionCells(block.columns, content, {
    gap: geometry.columnGap,
    weightOf: nodeWeight,
    minWidthOf: (node) => branchMinWidth(node, geometry),
    minHeight: geometry.nestedStripMinRowHeight,
  }, geometry);
  const items = block.columns.map((node, index) => (
    layoutBranch(node, nodeRects[index], geometry, globalScale)
  ));
  return { ...block, rect, label, items };
}

/**
 * 先序遍历展平嵌套的编制布局节点树为一维渲染列表。
 * @param {Array<object>} items 顶层布局节点列表
 * @returns {Array<object>} 展平后的全部布局项
 */
function flattenItems(items) {
  const result = [];
  const visit = (item) => {
    result.push(item);
    for (const child of item.children || []) visit(child);
  };
  for (const item of items) visit(item);
  return result;
}

/**
 * 以给定全局字号缩放比执行单遍完整编制视图几何排布。
 * @param {object} model 编制领域模型
 * @param {object} [options={}] 原点、最大宽高、几何常量与缩放比
 * @returns {object|null} 单遍布局结果
 */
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
  // 模型保持原序；所选铺排器决定矩形位置，排序方块模式按员额重排位置。
  // 行间距沿用 sectionGapY 与 sectionGapX 中较小者，保证横竖细缝一致。
  const blockRects = layoutCompositionCells(blocks, grid, {
    gap: Math.min(geometry.sectionGapX, geometry.sectionGapY),
    weightOf: (block) => block.weight,
    minWidthOf: (block) => sectionMinWidth(block, geometry),
    minHeight: geometry.nestedStripMinRowHeight,
  }, geometry);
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

/**
 * 执行两遍自适应编制视图布局（先求留白密度缩放比，再生成终稿几何与字号）。
 * @param {object} model 编制领域模型
 * @param {object} [options={}] 布局算法与几何覆盖选项
 * @returns {object|null} 完整编制布局结果
 */
export function layoutComposition(model, options = {}) {
  if (!model) return null;
  const geometry = { ...(options.geometry || COMPOSITION_GEOMETRY),
    layoutAlgorithm: options.layoutAlgorithm || options.geometry?.layoutAlgorithm || "strip",
  };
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
