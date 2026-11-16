/**
 * 编制视图多列文本切片、溢出省略裁剪、条带折行分页与视口缩放适配辅助函数。
 */

import { layoutQuotaTreemap } from "./composition_treemap.js";
import {
  COMPOSITION_GEOMETRY,
  clamp,
  characters,
  continuousStaffText,
  textRole,
  roleTargetScale,
  descendingValues,
  adaptiveRole,
  horizontalTextMetrics,
  nodeWeight,
} from "./composition_columns.js";

/**
 * 将编制布局总块按上限倍率等比缩放并居中装入画布目标视口。
 * @param {{ width: number, height: number, x: number, y: number }} block 原始编制布局块
 * @param {{ x: number, y: number, width: number, height: number }} bounds 目标可用矩形
 * @param {{ maxScale?: number }} [options={}] 最大放大倍数约束
 * @returns {object|null} 缩放与偏移结果
 */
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

/**
 * 将编制字符数组按每列最大字数切分为多条竖排文本列。
 * @param {string[]} staffChars 编制字符序列
 * @param {number} charsPerCol 每列容纳字数
 * @returns {Array<{ text: string, kind: string, staffType: string, continuation: boolean }>} 竖排列数组
 */
export function staffTracksFor(staffChars, charsPerCol) {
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

/**
 * 评估单一字号倍率下标题与编制文本在给定矩形内的换行、列数与溢出裁剪情况。
 * @param {object} source 编制节点数据
 * @param {object} options 矩形、基准字号、角色与截断策略选项
 * @returns {object|null} 可行排版方案或 `null`
 */
export function typographyCandidate(source, {
  rect,
  baseFontSize,
  geometry,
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

/**
 * 在给定单元格矩形内搜索最优不溢出（或最小截断）的竖排标题与编制排版方案。
 * @param {object} source 编制节点数据
 * @param {object} [options={}] 布局角色、矩形、深度与缩放参数
 * @returns {object|null} 最优排版度量结果
 */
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

// 在 total 中按 weights 分配长度，且每项不小于 mins；放不下最小值时按最小值比例压缩。
/**
 * 在满足每项最小尺寸下限的前提下按权重比例分配总可用长度。
 * @param {number[]} weights 各项权重数组
 * @param {number} total 待分配总长度
 * @param {number[]} mins 各项最小长度下限
 * @returns {number[]} 分配后的长度数组
 */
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
 * @param {Array<object>} items 待排布条目
 * @param {{ x: number, y: number, width: number, height: number }} rect 容器矩形
 * @param {object} [options={}] 间距、权重与最小宽高约束
 * @returns {Array<{ x: number, y: number, width: number, height: number }>} 分配矩形列表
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

// 复用六种算法对比页的铺排器；只替换同层矩形位置，不改变机构模型和文字样式。
/**
 * 按条带（`strip`）或矩形树图（`treemap`）策略将一组同级机构块排入目标矩形。
 * @param {Array<object>} items 待排布节点数组
 * @param {object} rect 容器矩形
 * @param {object} options 排布选项
 * @param {object} geometry 几何常量配置
 * @returns {Array<object>} 子块矩形分配结果
 */
export function layoutCompositionCells(items, rect, options, geometry) {
  if (!geometry.layoutAlgorithm || geometry.layoutAlgorithm === "strip") {
    return orderedHorizontalStrip(items, rect, options);
  }
  if (!items.length) return [];
  const tree = { children: items.map((item, index) => ({
    index, value: Math.max(1e-6, options.weightOf(item)),
  })) };
  const root = layoutQuotaTreemap(tree, geometry.layoutAlgorithm, {
    width: rect.width, height: rect.height,
    titleBand: 0, gap: options.gap || 0, outer: 0,
  });
  const rects = new Array(items.length);
  for (const node of root.children) {
    rects[node.data.index] = {
      x: rect.x + node.x0, y: rect.y + node.y0,
      width: Math.max(0, node.x1 - node.x0), height: Math.max(0, node.y1 - node.y0),
    };
  }
  return rects;
}

/**
 * 根据分区下属列数与需求权重决定分区分 1 行还是 2 行排布。
 * @param {object} section 分区数据
 * @returns {number} 推荐内部行数
 */
export function preferredInternalRows(section) {
  const columns = section.columns || [];
  const demand = columns.reduce((sum, child) => sum + nodeWeight(child), 0);
  return columns.length >= 6 || demand >= 11 ? 2 : 1;
}

/**
 * 将有序条目序列按累计权重均衡切分为指定行数。
 * @param {Array<object>} items 待切分条目列表
 * @param {number} rowCount 目标行数
 * @param {(item: object) => number} weightOf 权重提取函数
 * @returns {Array<Array<object>>} 分行后的二维数组
 */
export function balancedGroups(items, rowCount, weightOf) {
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
