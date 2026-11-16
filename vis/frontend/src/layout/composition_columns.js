/**
 * 编制视图竖排文字度量、列宽/卡片尺寸估算与员额排版权重几何辅助函数。
 */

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

/**
 * 将数值裁剪至 `[min, max]` 闭区间内。
 * @param {number} value 输入值
 * @param {number} min 下界
 * @param {number} max 上界
 * @returns {number} 裁剪结果
 */
export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/**
 * 按 Unicode 码点将字符串拆分为单字数组。
 * @param {string} value 输入字符串
 * @returns {string[]} 字符数组
 */
export function characters(value) {
  return Array.from(String(value || ""));
}

/**
 * 判断文本是否为“编制未载 / 员额未载”占位说明。
 * @param {string} value 待判断文本
 * @returns {boolean} 是否为未载占位文案
 */
export function isMissingStaffText(value) {
  return /^(?:编制|员额)?未载[。.]?$/.test(String(value || "").trim());
}

// 原稿没有“编制未载”占位，也不按官/吏类型拆成左右并列轨道。模型已经把
// 官职排成阅读顺序，这里保持该顺序合为一段，随后只按可用高度切列。
/**
 * 将机构内编制官职项拼接为供竖排分列连续流式排版的字符串。
 * @param {object} source 编制节点数据源
 * @returns {string} 拼接后的编制文本
 */
export function continuousStaffText(source) {
  const pieces = (source.staffItems || [])
    .map((item) => String(item.text || "").trim())
    .filter(Boolean);
  if (pieces.length) return pieces.join("，");
  const fallback = String(source.staffText || "").trim();
  return source.staff?.length && fallback && !isMissingStaffText(fallback) ? fallback : "";
}

/**
 * 按节点层级角色（焦点主机构、分区机构、列机构或深层子机构）提取基准字号与边距参数。
 * @param {string} kind 节点布局类型
 * @param {number} depth 嵌套深度
 * @param {object} geometry 编制几何配置
 * @returns {object} 字体与间距角色参数
 */
export function textRole(kind, depth, geometry) {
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

/**
 * 计算数值数组的中位数。
 * @param {number[]} values 数值数组
 * @returns {number} 中位数值
 */
export function median(values) {
  if (!values.length) return 0;
  const ordered = [...values].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2
    ? ordered[middle]
    : (ordered[middle - 1] + ordered[middle]) / 2;
}

/**
 * 根据全局字号放大进度插值计算当前角色的允许目标放大倍率。
 * @param {number} globalScale 全局缩放倍数
 * @param {object} role 文本角色配置
 * @param {object} geometry 编制几何配置
 * @returns {number} 当前角色目标字号倍率
 */
export function roleTargetScale(globalScale, role, geometry) {
  const globalMax = Math.max(1, geometry.typographyMaxScale);
  const progress = clamp((globalScale - 1) / (globalMax - 1 || 1), 0, 1);
  return 1 + (Math.max(1, role.maxScale) - 1) * progress;
}

/**
 * 生成从最大值递减至最小值的候选字号倍率序列。
 * @param {number} max 起始最大值
 * @param {number} min 终止最小值
 * @param {number} step 递减步长
 * @returns {number[]} 降序候选数值列表
 */
export function descendingValues(max, min, step) {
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

/**
 * 随单元格尺寸与字号放大进度动态调整内边距与列间距参数。
 * @param {object} role 基准文本角色
 * @param {object} rect 单元格矩形
 * @param {number} typeScale 当前候选倍率
 * @param {number} targetScale 目标上限倍率
 * @param {number} globalProgress 全局放大进度
 * @param {object} geometry 编制几何配置
 * @returns {object} 动态调整后的角色排版参数
 */
export function adaptiveRole(role, rect, typeScale, targetScale, globalProgress, geometry) {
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

/**
 * 计算竖排标题列与多列编制文本在单元格内的水平居中偏移与总占用宽度。
 * @param {object} params 角色参数、标题字号、列数与间距
 * @returns {object} 水平排版度量结果
 */
export function horizontalTextMetrics({
  role,
  fontSize,
  titleCols,
  titlePitch,
  staffTrackCount,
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

// 面积编码员额人数：机构自身直属编制的员额之和，加上全部下级机构的员额。
// 员额未载的每条编制、以及没有编制记录的机构，按 1 人计面积，并在 quotaMissing 中标出。
/**
 * 统计单个机构节点自身的已知编制员额参考权重与未载项数。
 * @param {object} node 编制节点
 * @returns {{ value: number, missingCount: number, noStaff: boolean }} 排版权重统计对象
 */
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

/**
 * 递归计算机构节点及其全部下属分支的总排版面积权重。
 * @param {object} node 编制树节点
 * @returns {number} 累计排版权重
 */
export function nodeWeight(node) {
  return ownQuotaOf(node).value
    + (node.children || []).reduce((sum, child) => sum + nodeWeight(child), 0);
}

/**
 * 计算一级分区块的总排版权重。
 * @param {object} section 分区对象
 * @returns {number} 分区总权重
 */
export function sectionWeight(section) {
  return nodeWeight({ ...section, children: section.columns || section.children || [] });
}

// 格子最小宽度：没有下级的机构容下一列竖排名称；有下级的再留出一列下级。
// depth 1（直接下级的下级）用 14px 标题，更深用 12px；有下级时再留一列下级与内边距。
/**
 * 估算包含嵌套子机构的分支所需的最小水平像素宽度。
 * @param {object} node 分支节点
 * @param {object} geometry 几何配置
 * @returns {number} 最小分支宽度
 */
export function branchMinWidth(node, geometry) {
  const own = (node.depth ?? 1) > 1 ? geometry.stripMinWidth : geometry.columnStripMinWidth;
  return node.children?.length
    ? own + geometry.nestedGap + geometry.stripMinWidth + geometry.nestPadding * 2
    : own;
}

/**
 * 估算一级分区块所需的最小水平像素宽度。
 * @param {object} block 分区块数据
 * @param {object} geometry 几何配置
 * @returns {number} 最小分区宽度
 */
export function sectionMinWidth(block, geometry) {
  // 没有下级的块与嵌套机构同样只需容下一列竖排名称，避免 1 人的块被放大成数倍面积。
  return block.columns?.length
    ? geometry.sectionStripMinWidth + geometry.columnGap + geometry.columnStripMinWidth + geometry.nestPadding * 2
    : geometry.sectionStripMinWidth;
}

/**
 * 根据首遍稠密排布后的列留白充裕度推算协调统一的全局字号放大倍数。
 * @param {object|Array<object>} layoutOrItems 首遍布局结果或条目列表
 * @param {{ geometry?: object }} [options={}] 几何配置
 * @returns {number} 推荐全局字号缩放比
 */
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
