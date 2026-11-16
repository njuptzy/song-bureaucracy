import * as d3 from "d3";
import { expansionAnchorId } from "../domain/hierarchy_model.js";

/**
 * 计算将展开子树整体水平平移以对齐所属制度组中心的偏移量。
 * @param {number} groupCenterX 制度组目标中心 X
 * @param {number} groupTreeX 树算法给出的组节点 X
 * @param {number} focusTreeX 树算法给出的焦点节点 X
 * @returns {number} 水平纠偏平移量
 */
/**
 * 机构层级树真实几何避让、制度组对齐、总线高度错层与水平滚动条映射纯函数库（不针对特定机构或年份硬编码空隙）。
 */
export function anchorBranchToGroup(groupCenterX, groupTreeX, focusTreeX) {
  return groupCenterX - (focusTreeX - groupTreeX);
}

/**
 * 计算连接父节点与一组子节点横梁总线的左右端点范围。
 * @param {number} sourceX 父节点中心 X
 * @param {number[]} targetXs 子节点中心 X 数组
 * @returns {[number, number]} 总线左右端 X 坐标二元组
 */
export function virtualBusRange(sourceX, targetXs) {
  const xs = [sourceX, ...targetXs];
  return [Math.min(...xs), Math.max(...xs)];
}

// 标题对齐实际连线的机构中心范围，合并格也参与；“收起”操作不算机构。
/**
 * 根据制度组下非关闭按钮子节点的实际布局坐标计算组中心 X。
 * @param {object} node D3 制度组节点
 * @param {Map<object, { x: number }>} nodeLayout 节点布局映射
 * @returns {number} 组中心 X 坐标
 */
export function institutionGroupCenterX(node, nodeLayout) {
  const xs = (node.children || [])
    .filter((child) => !child.data.isRunClose)
    .map((child) => nodeLayout.get(child)?.x)
    .filter(Number.isFinite);
  return xs.length
    ? (Math.min(...xs) + Math.max(...xs)) / 2
    : nodeLayout.get(node)?.x;
}

/**
 * 根据父底、子顶及层级深度计算横梁连接线的垂直 Y 坐标（浅层居中避让机构顶饰，深层适度错层）。
 * @param {number} sourceBottom 父节点底边 Y
 * @param {number} targetTop 子节点顶边 Y
 * @param {number} [depth=0] 层级深度
 * @param {number} [offset=18] 错层偏移量
 * @returns {number} 横梁连接线 Y 坐标
 */
export function virtualBusY(sourceBottom, targetTop, depth = 0, offset = 18) {
  const midpoint = (sourceBottom + targetTop) / 2;
  // 制度组与首层机构之间的垂直间隔很窄，向下错层会把总线压到
  // 机构顶部的装饰边框上；该层使用真正的中点，深层总线再错层。
  const signedOffset = depth === 0
    ? -Math.abs(offset)
    : depth === 1
      ? 0
      : Math.abs(offset);
  const low = Math.min(sourceBottom, targetTop);
  const high = Math.max(sourceBottom, targetTop);
  const clearance = Math.min(12, Math.max(0, (high - low) / 3));
  return Math.max(
    low + clearance,
    Math.min(high - clearance, midpoint + signedOffset),
  );
}

/**
 * 向上追溯节点所属的下属虚拟分组节点 ID（不属于任何下属组时返回 `null`）。
 * @param {object|null} node D3 层级节点
 * @returns {string|null} 下属虚拟分组 ID
 */
export function subordinateGroupAncestorId(node) {
  let current = node;
  while (current) {
    if (current.data?.isSubordinateGroup) return current.data.id ?? null;
    current = current.parent;
  }
  return null;
}

// D3 reverses separation arguments during contour apportionment. Resolve visual
// left/right from tree order, not call order, for cards extending to one side.
/**
 * 构建基于各节点真实左右几何外延（含内嵌编制展开卡宽度）的 D3 `separation` 间距函数。
 * @param {object} root D3 层级树根节点
 * @param {(node: object) => number} leftExtent 节点左侧外延函数
 * @param {(node: object) => number} rightExtent 节点右侧外延函数
 * @param {number} [pitch=52] 标准列节距
 * @returns {(a: object, b: object) => number} D3 节点间距回调
 */
export function hierarchyCardSeparation(root, leftExtent, rightExtent, pitch = 52) {
  const order = new Map();
  root.eachBefore(node => order.set(node, order.size));
  return (a, b) => {
    const [left, right] = order.get(a) < order.get(b) ? [a, b] : [b, a];
    const distance = rightExtent(left) + leftExtent(right) + hierarchyNodeGap(a, b);
    return Math.max(a.parent === b.parent ? 1 : 1.25, distance / pitch);
  };
}

/**
 * 根据两个相邻节点是同组兄弟、跨下属组还是堂兄弟关系返回最小水平间隙。
 * @param {object} a 左节点
 * @param {object} b 右节点
 * @param {{ sibling?: number, cousin?: number, subordinateGroup?: number }} [gaps={}] 各类间距配置
 * @returns {number} 最小水平像素间隙
 */
export function hierarchyNodeGap(
  a,
  b,
  { sibling = 18, cousin = 30, subordinateGroup = 30 } = {},
) {
  // 虚拟分组节点本身是矮横框，彼此按普通兄弟间距紧排；
  // 只有分属不同组的下级机构之间保留稍宽的分区边界。
  if (a?.data?.isSubordinateGroup && b?.data?.isSubordinateGroup) return sibling;
  const aGroupId = subordinateGroupAncestorId(a);
  const bGroupId = subordinateGroupAncestorId(b);
  if (aGroupId != null && bGroupId != null && aGroupId !== bGroupId) {
    return subordinateGroup;
  }
  return a?.parent === b?.parent ? sibling : cousin;
}

/**
 * 提取顶层需要参与多分支水平紧凑打包与防重叠避让的分支根节点列表。
 * @param {Array<object>} [rootChildren=[]] 虚根直接子节点数组
 * @param {boolean} [showVirtualNodes=true] 是否显示虚拟分组节点
 * @returns {Array<object>} 待打包顶层分支数组
 */
export function hierarchyPackingBranches(rootChildren = [], showVirtualNodes = true) {
  const children = Array.isArray(rootChildren) ? rootChildren : [];
  const institutionGroups = children.filter((node) => node?.data?.isInstitutionGroup);
  if (institutionGroups.length) return institutionGroups;
  if (showVirtualNodes) return [];
  return children.filter((node) => !node?.data?.isVirtual);
}

/**
 * 根据上层节点中心、上层下外延、下层上外延及层间距计算下一层中心 Y 坐标。
 * @param {number} parentCenterY 父层中心 Y
 * @param {number} parentBottomOffset 父层底部偏移
 * @param {number} childTopOffset 子层顶部偏移
 * @param {number} [gap=24] 层间净距
 * @returns {number} 下一层中心 Y 坐标
 */
export function nextHierarchyLayerY(
  parentCenterY,
  parentBottomOffset,
  childTopOffset,
  gap = 24,
) {
  return parentCenterY + parentBottomOffset - childTopOffset + gap;
}

/**
 * 计算使内容区间居中或贴边纠偏装入视口所需的最小水平平移量。
 * @param {number} contentLeft 内容左边界
 * @param {number} contentRight 内容右边界
 * @param {number} viewportLeft 视口左边界
 * @param {number} viewportRight 视口右边界
 * @returns {number} 推荐水平平移偏移
 */
export function fitRangeShift(contentLeft, contentRight, viewportLeft, viewportRight) {
  const contentWidth = contentRight - contentLeft;
  const viewportWidth = viewportRight - viewportLeft;
  if (contentWidth > viewportWidth) {
    return (viewportLeft + viewportRight - contentLeft - contentRight) / 2;
  }
  if (contentLeft < viewportLeft) return viewportLeft - contentLeft;
  if (contentRight > viewportRight) return viewportRight - contentRight;
  return 0;
}

/**
 * 根据内容实际总宽与视口左右边界计算允许用户水平拖拽平移的 `[minPan, maxPan]` 闭区间。
 * @param {number} contentStart 内容最左端 X
 * @param {number} contentEnd 内容最右端 X
 * @param {number} viewportStart 视口左端 X
 * @param {number} viewportEnd 视口右端 X
 * @returns {[number, number]} 允许的最小与最大平移量
 */
export function hierarchyPanBounds(contentStart, contentEnd, viewportStart, viewportEnd) {
  if (contentEnd - contentStart <= viewportEnd - viewportStart) {
    // 能放下不代表当前位置可见：分支避让后可能整体偏出视口。
    // 固定在最小纠偏量，整棵树一起移动，已在视口内则保持原位。
    const shift = fitRangeShift(contentStart, contentEnd, viewportStart, viewportEnd);
    return { minPan: shift, maxPan: shift };
  }
  return {
    minPan: viewportEnd - contentEnd,
    maxPan: viewportStart - contentStart,
  };
}

/**
 * 检查一组水平区间在保持最小间距前提下是否全部完整落在视口之内。
 * @param {Array<{ left: number, right: number }>} ranges 区间数组
 * @param {number} viewportLeft 视口左边界
 * @param {number} viewportRight 视口右边界
 * @param {number} [gap=18] 最小间隔
 * @returns {boolean} 是否完全容纳且无重叠
 */
export function horizontalRangesFit(ranges, viewportLeft, viewportRight, gap = 18) {
  const ordered = [...ranges].sort((a, b) => a.left - b.left);
  if (ordered.some((range) => range.left < viewportLeft || range.right > viewportRight)) {
    return false;
  }
  return ordered.every((range, index) => (
    index === 0 || range.left - ordered[index - 1].right >= gap
  ));
}

/**
 * 围绕原中心紧凑聚拢一组水平区间并消除相互重叠。
 * @param {Array<{ left: number, right: number }>} ranges 原始水平区间列表
 * @param {number} [gap=18] 区间最小净距
 * @returns {Array<object>} 紧凑排布后的区间副本列表
 */
export function packHorizontalRanges(ranges, gap = 18) {
  const ordered = [...ranges]
    .map((range) => ({ ...range }))
    .sort((a, b) => a.left - b.left || a.right - b.right);
  if (ordered.length <= 1) return ordered;

  const preferredCenter = (
    Math.min(...ordered.map((range) => range.left))
    + Math.max(...ordered.map((range) => range.right))
  ) / 2;
  let cursorRight = -Infinity;
  for (const range of ordered) {
    const width = Math.max(0, range.right - range.left);
    range.left = Math.max(range.left, cursorRight + gap);
    range.right = range.left + width;
    cursorRight = range.right;
  }

  const packedCenter = (ordered[0].left + ordered.at(-1).right) / 2;
  const centerShift = preferredCenter - packedCenter;
  return ordered.map((range) => ({
    ...range,
    left: range.left + centerShift,
    right: range.right + centerShift,
  }));
}

// 按输入顺序向一个方向推开重叠范围。后续范围继承同一累计位移，
// 因而同一方向上的节点始终一起移动，不会被分别重新打包。
/**
 * 从左向右单向推开发生重叠的水平区间序列。
 * @param {Array<{ left: number, right: number }>} ranges 原始区间列表
 * @param {number} [gap=18] 最小间隔
 * @returns {Array<object>} 附加 `offset` 后的无重叠区间列表
 */
export function pushOverlappingRanges(ranges, gap = 18) {
  let cumulativeOffset = 0;
  let previousRight = -Infinity;
  return (ranges || []).map((range) => {
    const left = range.left + cumulativeOffset;
    if (Number.isFinite(previousRight) && left < previousRight + gap) {
      cumulativeOffset += previousRight + gap - left;
    }
    const next = {
      ...range,
      left: range.left + cumulativeOffset,
      right: range.right + cumulativeOffset,
      offset: cumulativeOffset,
    };
    previousRight = next.right;
    return next;
  });
}

// 以实际纵向占位比较分支：深层伸出的节点不占用另一分支空着的上层。
// y 边界压缩后维护所有已放置分支的右轮廓，查询/写入为 O(log n)，
// 不逐一比较两个分支的所有节点。闭区间也保留零高度连线的碰撞。
/**
 * 按各层真实水平包络（轮廓线）从左向右推开相邻子树分支，避免深层宽子树碰撞。
 * @param {Array<{ bounds?: Array<{ top: number, bottom: number, left: number, right: number }> }>} [branches=[]] 分支多层包络列表
 * @param {number} [gap=18] 层内最小水平净距
 * @returns {number[]} 每个分支所需的水平右移量数组
 */
export function pushOverlappingBranches(branches = [], gap = 18) {
  const ordered = Array.isArray(branches) ? branches : [];
  const boundsByBranch = ordered.map((branch) => (
    (Array.isArray(branch?.bounds) ? branch.bounds : [])
      .filter((bound) => bound && [bound.left, bound.right, bound.top, bound.bottom]
        .every(Number.isFinite))
      .map((bound) => ({
        left: Math.min(bound.left, bound.right),
        right: Math.max(bound.left, bound.right),
        top: Math.min(bound.top, bound.bottom),
        bottom: Math.max(bound.top, bound.bottom),
      }))
  ));
  const yCoordinates = [...new Set(boundsByBranch.flatMap((bounds) => (
    bounds.flatMap((bound) => [bound.top, bound.bottom])
  )))].sort((a, b) => a - b);
  const yIndex = new Map(yCoordinates.map((y, index) => [y, index]));
  const treeSize = Math.max(1, yCoordinates.length * 4);
  const rightContour = new Float64Array(treeSize).fill(-Infinity);
  const wholeIntervalRight = new Float64Array(treeSize).fill(-Infinity);
  const clearance = Number.isFinite(gap) ? Math.max(0, gap) : 18;

  const queryRight = (from, to, node = 1, start = 0, end = yCoordinates.length - 1) => {
    if (from <= start && end <= to) return rightContour[node];
    const middle = Math.floor((start + end) / 2);
    let right = wholeIntervalRight[node];
    if (from <= middle) right = Math.max(right,
      queryRight(from, to, node * 2, start, middle));
    if (to > middle) right = Math.max(right,
      queryRight(from, to, node * 2 + 1, middle + 1, end));
    return right;
  };
  const includeRight = (from, to, right, node = 1, start = 0, end = yCoordinates.length - 1) => {
    if (from <= start && end <= to) {
      wholeIntervalRight[node] = Math.max(wholeIntervalRight[node], right);
      rightContour[node] = Math.max(rightContour[node], right);
      return;
    }
    const middle = Math.floor((start + end) / 2);
    if (from <= middle) includeRight(from, to, right, node * 2, start, middle);
    if (to > middle) includeRight(from, to, right, node * 2 + 1, middle + 1, end);
    rightContour[node] = Math.max(
      wholeIntervalRight[node], rightContour[node * 2], rightContour[node * 2 + 1],
    );
  };

  let cumulativeOffset = 0;
  return ordered.map((branch, index) => {
    const bounds = boundsByBranch[index];
    // 先对全部左侧分支求最小必要位移，再写入本组，不能把组内节点当碰撞。
    for (const bound of bounds) {
      const previousRight = queryRight(yIndex.get(bound.top), yIndex.get(bound.bottom));
      if (Number.isFinite(previousRight)) {
        cumulativeOffset = Math.max(cumulativeOffset, previousRight + clearance - bound.left);
      }
    }
    for (const bound of bounds) {
      includeRight(yIndex.get(bound.top), yIndex.get(bound.bottom), bound.right + cumulativeOffset);
    }
    // 与一维推移相同，右侧全部分支继承累计位移，内部相对坐标原样保留。
    return { ...branch, offset: cumulativeOffset };
  });
}

/**
 * 将扁平上下级边数组索引为 `childrenByParent` 与 `parentsByChild` 双向映射。
 * @param {Array<{ parent: number, child: number }>} [edges=[]] 层级边列表
 * @returns {{ childrenByParent: Map<number, Array<object>>, parentsByChild: Map<number, Array<object>> }} 双向边索引
 */
export function buildHierarchyEdgeIndex(edges = []) {
  const normalizedEdges = Array.isArray(edges) ? edges : [];
  const childrenByParent = new Map();
  for (const edge of normalizedEdges) {
    if (edge?.parent == null) continue;
    const children = childrenByParent.get(edge.parent);
    if (children) children.push(edge);
    else childrenByParent.set(edge.parent, [edge]);
  }

  const subtreeIdsByRoot = new Map();
  return {
    edges: normalizedEdges,
    childrenFor(parentId) {
      return childrenByParent.get(parentId) || [];
    },
    subtreeIds(rootId) {
      if (subtreeIdsByRoot.has(rootId)) return subtreeIdsByRoot.get(rootId);
      const result = [];
      const queue = [rootId];
      const visited = new Set();
      for (let cursor = 0; cursor < queue.length; cursor += 1) {
        const entityId = queue[cursor];
        if (visited.has(entityId)) continue;
        visited.add(entityId);
        result.push(entityId);
        for (const edge of childrenByParent.get(entityId) || []) {
          if (!visited.has(edge.child)) queue.push(edge.child);
        }
      }
      subtreeIdsByRoot.set(rootId, result);
      return result;
    },
  };
}

/**
 * 计算过宽层级树底部水平平移滚动条的滑块尺寸、有效行程与当前偏移。
 * @param {{ viewportSize: number, contentSize: number, minPan: number, maxPan: number, currentPan: number, minThumbSize?: number }} params 视口与平移范围参数
 * @returns {{ enabled: boolean, thumbSize: number, thumbTravel: number, thumbOffset: number }} 滚动条几何描述
 */
export function panScrollbarGeometry({
  viewportSize,
  contentSize,
  minPan,
  maxPan,
  currentPan,
  minThumbSize = 42,
}) {
  const panRange = Math.max(0, maxPan - minPan);
  const enabled = contentSize > viewportSize && panRange > 0;
  if (!enabled) {
    return { enabled: false, thumbSize: viewportSize, thumbTravel: 0, thumbOffset: 0 };
  }
  const thumbSize = Math.max(
    minThumbSize,
    Math.min(viewportSize, viewportSize * viewportSize / contentSize)
  );
  const thumbTravel = viewportSize - thumbSize;
  const clampedPan = Math.max(minPan, Math.min(maxPan, currentPan));
  const thumbOffset = (maxPan - clampedPan) / panRange * thumbTravel;
  return { enabled, thumbSize, thumbTravel, thumbOffset };
}

/**
 * 将水平滚动条滑块偏移逆向换算为层级树画布平移量 `panX`。
 * @param {number} offset 滑块当前偏移
 * @param {number} thumbTravel 滑块总行程
 * @param {number} minPan 最小平移值
 * @param {number} maxPan 最大平移值
 * @returns {number} 对应的画布平移量
 */
export function panFromScrollbarOffset(offset, thumbTravel, minPan, maxPan) {
  if (thumbTravel <= 0) return maxPan;
  const clampedOffset = Math.max(0, Math.min(thumbTravel, offset));
  return maxPan - clampedOffset / thumbTravel * (maxPan - minPan);
}

/**
 * 计算将目标节点水平坐标居中于视口并裁剪在合法平移边界内的 `panX` 值。
 * @param {number} nodeX 目标节点未平移 X 坐标
 * @param {number} viewportCenter 视口水平中心 X
 * @param {number} minPan 最小平移边界
 * @param {number} maxPan 最大平移边界
 * @returns {number} 目标画布平移量
 */
export function focusPanToCenter(nodeX, viewportCenter, minPan, maxPan) {
  const desiredPan = viewportCenter - nodeX;
  return Math.max(minPan, Math.min(maxPan, desiredPan));
}

/**
 * 识别触控板双指横向滑动或 `Shift + 滚轮` 水平平移手势（排除缩放手势）。
 * @param {{ deltaX?: number, deltaY?: number, shiftKey?: boolean, ctrlKey?: boolean }} [event={}] 滚轮事件字段
 * @returns {boolean} 是否应作为水平画布平移处理
 */
export function isHorizontalWheelGesture({
  deltaX = 0,
  deltaY = 0,
  shiftKey = false,
  ctrlKey = false,
} = {}) {
  if (ctrlKey) return false;
  const horizontalDelta = Math.abs(Number(deltaX) || 0);
  const verticalDelta = Math.abs(Number(deltaY) || 0);
  return Boolean(shiftKey) || (horizontalDelta > 0 && horizontalDelta >= verticalDelta);
}

/**
 * 提取 SVGMatrix / DOMMatrix 的六个仿射分量纯对象。
 * @param {object} matrix 原始矩阵对象
 * @returns {{ a: number, b: number, c: number, d: number, e: number, f: number }} 仿射矩阵纯对象
 */
function matrixAttributes(matrix) {
  return {
    a: matrix.a,
    b: matrix.b,
    c: matrix.c,
    d: matrix.d,
    e: matrix.e,
    f: matrix.f,
  };
}

/**
 * 通过矩阵求逆计算子元素相对于根容器的局部 2D 仿射变换矩阵 `root⁻¹ × element`。
 * @param {object|null} rootMatrix 根容器 CTM 矩阵
 * @param {object|null} elementMatrix 子元素 CTM 矩阵
 * @returns {{ a: number, b: number, c: number, d: number, e: number, f: number }|null} 相对仿射矩阵
 */
export function relativeAffineMatrix(rootMatrix, elementMatrix) {
  if (!elementMatrix) return null;
  if (!rootMatrix) return matrixAttributes(elementMatrix);
  const determinant = rootMatrix.a * rootMatrix.d - rootMatrix.b * rootMatrix.c;
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) {
    return matrixAttributes(elementMatrix);
  }
  const inverse = {
    a: rootMatrix.d / determinant,
    b: -rootMatrix.b / determinant,
    c: -rootMatrix.c / determinant,
    d: rootMatrix.a / determinant,
    e: (rootMatrix.c * rootMatrix.f - rootMatrix.d * rootMatrix.e) / determinant,
    f: (rootMatrix.b * rootMatrix.e - rootMatrix.a * rootMatrix.f) / determinant,
  };
  return {
    a: inverse.a * elementMatrix.a + inverse.c * elementMatrix.b,
    b: inverse.b * elementMatrix.a + inverse.d * elementMatrix.b,
    c: inverse.a * elementMatrix.c + inverse.c * elementMatrix.d,
    d: inverse.b * elementMatrix.c + inverse.d * elementMatrix.d,
    e: inverse.a * elementMatrix.e + inverse.c * elementMatrix.f + inverse.e,
    f: inverse.b * elementMatrix.e + inverse.d * elementMatrix.f + inverse.f,
  };
}

/**
 * 机构层级树纯几何布局引擎：基于 D3 树布局与真实几何包络执行制度组锚定、分支紧凑打包、空间避让与水平平移边界计算。
 */

/** Compute geometry only. Input nodes are a fresh d3 hierarchy; no DOM or reactive state is read.
 * Dimensions are supplied by the caller so the same algorithm works with every glyph.
 * The returned maps share these nodes, allowing rendering and hit targets to use one geometry.
 */
export function layoutHierarchy(root, {
  area, compositionGeometries, virtualSize, templatePolygonBounds, indicatorLayouts,
  expandedInstitutionGroupIds, expandedHierarchyPath, showVirtualNodes, contentShift,
  leftColumnFolded, INLINE_DETAIL_BOUNDS, INSTITUTION_BRANCH_GAP, ROW_RUN_CLOSE_WIDTH,
  NODE_VIEWPORT_OUTSET,
}) {
  // 变化气泡位于子节点上方；为真实层级之间预留独立空隙，
  // 避免第三层气泡侵入第二层节点的底部区域。
  const depthGap = 150;
  // 大类根不画出，制度组标题占其原位，下方各层随之上移。
  const categoryTitleY = area.top + 17.15;
  const institutionGroupY = categoryTitleY;
  const institutionDepthY = institutionGroupY + 66;
  const compositionFor = (node) => compositionGeometries.get(node.data.id);
  const virtualNodeWidth = (node) => Math.max(
    virtualSize.width,
    node.data.title.length * 17.14 + 24
  );
  const nodeLeftExtent = (node) => {
    if (node.data.isRunClose) return ROW_RUN_CLOSE_WIDTH / 2;
    if (node.data.isVirtual) return virtualNodeWidth(node) / 2;
    return compositionFor(node)
      ? Math.abs(compositionFor(node).left)
      : 17;
  };
  const nodeRightExtent = (node) => {
    if (node.data.isRunClose) return ROW_RUN_CLOSE_WIDTH / 2;
    if (node.data.isVirtual) return virtualNodeWidth(node) / 2;
    return compositionFor(node)
      ? Math.max(17, compositionFor(node).right)
      : 17;
  };
  d3.tree()
    .nodeSize([52, depthGap])
    .separation(hierarchyCardSeparation(root, nodeLeftExtent, nodeRightExtent))(root);
  // 同级严格排成一行，不错位分行（不再为省空间压缩排布）；放不下时靠左右平移查看。
  const hierarchyNodes = root.descendants();

  // 先按标题宽度分配各组的初始锚点；机构定位完成后，标题再对齐本组机构中心。
  // 随后的避让整组平移，保留标题与机构之间的对齐关系。
  const areaCenterX = (area.left + area.right) / 2;
  const institutionGroupNodes = (root.children || []).filter(
    (node) => node.data.isInstitutionGroup
  );
  const expandedInstitutionGroupIdSet = new Set(expandedInstitutionGroupIds);
  const expandedInstitutionGroupNodes = institutionGroupNodes.filter(
    (node) => expandedInstitutionGroupIdSet.has(node.data.id)
  );
  const institutionGroupRowX = new Map();
  if (institutionGroupNodes.length) {
    const nodeWidths = institutionGroupNodes.map(virtualNodeWidth);
    const availableGap = institutionGroupNodes.length > 1
      ? ((area.right - area.left) - d3.sum(nodeWidths)) / (institutionGroupNodes.length - 1)
      : 22;
    const groupGap = Math.max(12, Math.min(22, availableGap));
    const rowWidth = d3.sum(nodeWidths) + groupGap * (institutionGroupNodes.length - 1);
    let cursorX = areaCenterX - rowWidth / 2;
    for (const [index, node] of institutionGroupNodes.entries()) {
      const width = nodeWidths[index];
      institutionGroupRowX.set(node.data.id, cursorX + width / 2);
      cursorX += width + groupGap;
    }
  }

  // 空间展开保持制度组及各分支的原始相对位置；超宽内容只通过整体平移浏览。
  const expandedBranchCenterX = new Map();
  let focusedBranchNode = null;
  for (const expandedInstitutionGroupNode of institutionGroupNodes) {
    let branchCenterX = institutionGroupRowX.get(expandedInstitutionGroupNode.data.id)
      ?? areaCenterX;
    if (expandedInstitutionGroupNode.descendants().length <= 1) {
      expandedBranchCenterX.set(expandedInstitutionGroupNode.data.id, branchCenterX);
      continue;
    }
    const branchNodes = expandedInstitutionGroupNode.descendants().slice(1);
    // 已展开的分支始终全部保留，不再以单条展开路径为锚点。
    const anchorId = expansionAnchorId(expandedHierarchyPath, true);
    const branchFocus = branchNodes.find((node) => node.data.id === anchorId);
    if (branchFocus) focusedBranchNode = branchFocus;
    const minOffset = d3.min(
      branchNodes,
      (node) => node.x - expandedInstitutionGroupNode.x - nodeLeftExtent(node)
    );
    const maxOffset = d3.max(
      branchNodes,
      (node) => node.x - expandedInstitutionGroupNode.x + nodeRightExtent(node)
    );
    const branchWidth = maxOffset - minOffset;
    const viewportWidth = area.right - area.left;
    if (branchFocus) {
      // 展开大机构时让它仍位于所属制度组正下方；超宽的下级树交给视口拖动，
      // 不能为了塞满画布把父节点漂到相邻制度组下面。
      branchCenterX = anchorBranchToGroup(
        branchCenterX,
        expandedInstitutionGroupNode.x,
        branchFocus.x
      );
    } else if (institutionGroupNodes.length === 1) {
      branchCenterX = branchWidth <= viewportWidth
        ? Math.max(
          area.left - minOffset,
          Math.min(area.right - maxOffset, branchCenterX)
        )
        : areaCenterX - (minOffset + maxOffset) / 2;
    }
    expandedBranchCenterX.set(expandedInstitutionGroupNode.data.id, branchCenterX);
  }

  const nodeVerticalOffsets = (node) => {
    if (node.data.isVirtual) {
      const height = virtualSize.height;
      return { top: -height / 2, bottom: height / 2 };
    }
    return {
      top: compositionFor(node)
        ? INLINE_DETAIL_BOUNDS.top
        : templatePolygonBounds.y - 196.11,
      bottom: compositionFor(node)
        ? INLINE_DETAIL_BOUNDS.bottom
        : templatePolygonBounds.y + templatePolygonBounds.height - 196.11,
    };
  };
  const noVirtualNodeY = new Map();
  if (!showVirtualNodes) {
    for (const node of hierarchyNodes) {
      if (!node.parent) {
        noVirtualNodeY.set(node, (147.15 + contentShift));
        continue;
      }
      const parentY = noVirtualNodeY.get(node.parent) ?? (147.15 + contentShift);
      const parentOffsets = nodeVerticalOffsets(node.parent);
      const childOffsets = nodeVerticalOffsets(node);
      noVirtualNodeY.set(node, nextHierarchyLayerY(
        parentY,
        parentOffsets.bottom,
        childOffsets.top,
        24,
      ));
    }
  }

  // 制度组是新增的一层导航，不能再完整占用旧树的一层高度。
  // 一级机构贴近制度组，后续真实上下级仍沿用设计稿的层间距。
  // 下属虚拟分组只是矮横框：它与上级、与组内机构之间都按真实层级
  // 相同的净空紧贴排布，不再各占一整层层高。
  const layerYCache = new Map();
  const hierarchyLayerY = (node) => {
    if (layerYCache.has(node)) return layerYCache.get(node);
    let y;
    if (!showVirtualNodes) y = noVirtualNodeY.get(node) ?? (147.15 + contentShift);
    else if (node.depth === 0) y = categoryTitleY;
    else if (node.depth === 1) y = institutionGroupY;
    else if (node.depth === 2) y = institutionDepthY;
    else y = hierarchyLayerY(node.parent) + depthGap;
    layerYCache.set(node, y);
    return y;
  };

  const nodeLayout = new Map(hierarchyNodes.map((node) => {
    let x;
    if (node.depth === 0) {
      x = areaCenterX;
    } else if (node.data.isInstitutionGroup) {
      x = institutionGroupRowX.get(node.data.id) ?? areaCenterX;
    } else {
      const institutionGroupAncestor = node.ancestors().find(
        (ancestor) => ancestor.data.isInstitutionGroup
      );
      x = institutionGroupAncestor
        ? (expandedBranchCenterX.get(institutionGroupAncestor.data.id) ?? areaCenterX)
        + node.x - institutionGroupAncestor.x
        : areaCenterX + node.x - root.x;
    }
    const y = hierarchyLayerY(node);
    if (node.data.isVirtual) {
      const width = virtualNodeWidth(node);
      const height = virtualSize.height;
      return [node, { x, y, top: y - height / 2, bottom: y + height / 2, width, height }];
    }
    return [node, {
      x,
      y,
      left: x + (
        compositionFor(node)
          ? compositionFor(node).left
          : -17
      ),
      right: x + (
        compositionFor(node) ? compositionFor(node).right : 17
      ),
      top: y + (
        compositionFor(node)
          ? INLINE_DETAIL_BOUNDS.top
          : templatePolygonBounds.y - 196.11
      ),
      bottom: y + (
        compositionFor(node)
          ? INLINE_DETAIL_BOUNDS.bottom
          : templatePolygonBounds.y + templatePolygonBounds.height - 196.11
      ),
    }];
  }));

  // 标题和机构的初始坐标来源不同（折叠组仍会显示合并格），不能沿用标题行的位置。
  // 先居中再计算连线和碰撞，让标题宽度也参与整组避让，避免归属线向一侧伸出长尾。
  for (const node of institutionGroupNodes) {
    nodeLayout.get(node).x = institutionGroupCenterX(node, nodeLayout);
  }

  // 碰撞与绘制共用折线路由，防止只避让节点，却把另一组的线压进空隙。
  // 中央到各制度组的公共总线不属于单组占位；组内连线随整组一起移动。
  const linksFromNode = (node) => {
    if (!node.children?.length || node.data.isLayoutRoot) return [];
    // “收起”小牌是操作而非机构，不与上级连线。
    const linkChildren = node.children.filter((child) => !child.data.isRunClose);
    if (!linkChildren.length) return [];
    const source = nodeLayout.get(node);
    const targets = linkChildren.map((child) => nodeLayout.get(child));
    // 大类根与制度组只是分组标题，不是层级里的一级：大类根不与制度组连线；
    // 制度组以浅色归属线连接组内机构，与真实机构隶属线区分。
    if (Boolean(node?.data?.isVirtual && String(node.data.id).startsWith("category:"))) return [];
    if (node.data.isInstitutionGroup) {
      const busY = virtualBusY(source.bottom, Math.min(...targets.map((target) => target.top)), node.depth);
      const [left, right] = virtualBusRange(source.x, targets.map((target) => target.x));
      return [
        { points: [[source.x, source.bottom], [source.x, busY]], style: "group-bracket" },
        { points: [[left, busY], [right, busY]], style: "group-bracket" },
        ...targets.map((target) => ({
          points: [[target.x, busY], [target.x, target.top]], style: "group-bracket",
        })),
      ];
    }
    if (node.data.isVirtual) {
      const busY = virtualBusY(
        source.bottom, Math.min(...targets.map((target) => target.top)), node.depth,
      );
      const [left, right] = virtualBusRange(source.x, targets.map((target) => target.x));
      // 虚拟分组（如三司下的“勾院与帐籍审核”）不是真实上级：落到各下级的竖段按最近的真实祖先绑定关系，可点看依据
      let ancestor = node.parent;
      while (ancestor?.data.isVirtual) ancestor = ancestor.parent;
      const realParentId = ancestor && !ancestor.data.isLayoutRoot ? ancestor.data.id : null;
      return [
        { points: [[source.x, source.bottom], [source.x, busY]] },
        { points: [[left, busY], [right, busY]] },
        ...targets.map((target, index) => ({
          points: [[target.x, busY], [target.x, target.top]],
          relation: realParentId != null && !linkChildren[index].data.isRun
            ? { sourceId: realParentId, targetId: linkChildren[index].data.id } : null,
        })),
      ];
    }
    return targets.map((target, index) => {
      const middleY = (source.bottom + target.top) / 2;
      return {
        points: [
          [source.x, source.bottom], [source.x, middleY],
          [target.x, middleY], [target.x, target.top],
        ],
        // 合并格不是单个机构，连线不绑定上下级关系
        endpoints: linkChildren[index].data.isRun ? null : { sourceId: node.data.id, targetId: linkChildren[index].data.id },
      };
    });
  };


  // 虚拟节点开启时按制度组打包；关闭后则直接按真实根机构打包。
  // 两种模式都必须让整条分支一起平移，否则点击展开真实机构后，各根分支
  // 仍可能互相覆盖。占位按实际高度分段，不把最深层宽度扩成整高矩形。
  const packingBranchNodes = hierarchyPackingBranches(
    root.children,
    showVirtualNodes,
  );
  if (packingBranchNodes.length > 1) {
    const branches = packingBranchNodes
      .map((branchNode) => {
        const branchNodes = branchNode.descendants();
        const bounds = [];
        for (const node of branchNodes) {
          const layout = nodeLayout.get(node);
          bounds.push({
            left: layout.left ?? layout.x - (layout.width || 34) / 2,
            right: layout.right ?? layout.x + (layout.width || 34) / 2,
            top: layout.top,
            bottom: layout.bottom,
          });
          const indicator = indicatorLayouts.get(node.data.id);
          if (indicator) {
            const top = node.data.isVirtual
              ? layout.top
              : layout.y + templatePolygonBounds.y - 196.11;
            bounds.push({
              left: layout.x - indicator.width / 2,
              right: layout.x + indicator.width / 2,
              top: top - indicator.height - 2,
              bottom: top - 2,
            });
          }
          for (const { points } of linksFromNode(node)) {
            for (let index = 1; index < points.length; index += 1) {
              const [a, b] = [points[index - 1], points[index]];
              bounds.push({
                left: Math.min(a[0], b[0]), right: Math.max(a[0], b[0]),
                top: Math.min(a[1], b[1]), bottom: Math.max(a[1], b[1]),
              });
            }
          }
        }
        return { id: branchNode.data.id, bounds };
      });
    const packedBranches = pushOverlappingBranches(branches, INSTITUTION_BRANCH_GAP);
    // 推开时制度组标题随本组机构一起移动：标题若留在原位，被推开的机构就离开了自己的标题，
    // 几组的总线首尾相接连成一条，分不清各机构属于哪一组。
    const branchMovingNodes = (branchNode) => branchNode.descendants();
    const groupById = new Map(
      packingBranchNodes.map((node) => [node.data.id, node]),
    );
    const shiftLayout = (layout, delta) => {
      if (!layout || !delta) return;
      layout.x += delta;
      if (layout.left != null) layout.left += delta;
      if (layout.right != null) layout.right += delta;
    };
    for (const { id, offset: delta } of packedBranches) {
      const group = groupById.get(id);
      if (!group) continue;
      if (!delta) continue;
      branchMovingNodes(group).forEach((node) => {
        shiftLayout(nodeLayout.get(node), delta);
      });
    }
    // 推开后整体放得下却越出画布边缘（推开只向右）时，整体平移回画布内，免得一进来就要拖动。
    const packedLayouts = packingBranchNodes.flatMap(branchMovingNodes).map((node) => nodeLayout.get(node)).filter(Boolean);
    const packedLeft = d3.min(packedLayouts, (layout) => layout.left ?? layout.x - (layout.width || 34) / 2);
    const packedRight = d3.max(packedLayouts, (layout) => layout.right ?? layout.x + (layout.width || 34) / 2);
    if (packedRight - packedLeft <= area.right - area.left) {
      const inward = packedLeft < area.left ? area.left - packedLeft
        : packedRight > area.right ? area.right - packedRight : 0;
      if (inward) packedLayouts.forEach((layout) => shiftLayout(layout, inward));
    }
  }

  if (focusedBranchNode?.children?.length) {
    const descendantLayouts = focusedBranchNode.descendants()
      .slice(1)
      .map((node) => nodeLayout.get(node));
    const descendantLeft = d3.min(
      descendantLayouts,
      (layout) => layout.left ?? layout.x - (layout.width || 34) / 2
    );
    const descendantRight = d3.max(
      descendantLayouts,
      (layout) => layout.right ?? layout.x + (layout.width || 34) / 2
    );
    const descendantShift = fitRangeShift(
      descendantLeft,
      descendantRight,
      area.left + 18,
      area.right - 18
    );
    if (descendantShift) {
      descendantLayouts.forEach((layout) => {
        layout.x += descendantShift;
        if (layout.left != null) layout.left += descendantShift;
        if (layout.right != null) layout.right += descendantShift;
      });
    }
  }

  // 视口边缘按观察红框的真实外沿计算，并留 3px 间隙，避免与裁剪边界重合。
  const nodeStrokeOutset = NODE_VIEWPORT_OUTSET;
  const horizontalBounds = [...nodeLayout.values()].map((layout) => ({
    left: (layout.left ?? layout.x - (layout.width || 34) / 2) - nodeStrokeOutset,
    right: (layout.right ?? layout.x + (layout.width || 34) / 2) + nodeStrokeOutset,
  }));
  const contentLeft = d3.min(horizontalBounds, (bounds) => bounds.left) ?? area.left;
  const contentRight = d3.max(horizontalBounds, (bounds) => bounds.right) ?? area.right;
  const contentWidth = contentRight - contentLeft;
  const viewportWidth = area.right - area.left;
  let { minPan, maxPan } = hierarchyPanBounds(
    contentLeft, contentRight, area.left, area.right,
  );
  // 左栏折起后视口变宽：放得下的树在视口里居中，不再只做最小纠偏而贴在原位置
  if (leftColumnFolded && contentWidth <= viewportWidth) {
    minPan = maxPan = (area.left + area.right) / 2 - (contentLeft + contentRight) / 2;
  }
  const contentTop = (d3.min([...nodeLayout.values()], (layout) => layout.top) ?? area.top) - NODE_VIEWPORT_OUTSET;
  const contentBottom = (d3.max([...nodeLayout.values()], (layout) => layout.bottom) ?? area.bottom) + NODE_VIEWPORT_OUTSET;
  const contentHeight = contentBottom - contentTop;
  const viewportHeight = area.bottom - area.top;
  const { minPan: minPanY, maxPan: maxPanY } = hierarchyPanBounds(
    contentTop, contentBottom, area.top, area.bottom,
  );
  return { hierarchyNodes, nodeLayout, linksFromNode, compositionFor,
    contentLeft, contentRight, contentWidth, viewportWidth, contentHeight, viewportHeight,
    minPan, maxPan, minPanY, maxPanY };
}
