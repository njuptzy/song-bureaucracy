export function anchorBranchToGroup(groupCenterX, groupTreeX, focusTreeX) {
  return groupCenterX - (focusTreeX - groupTreeX);
}

export function virtualBusRange(sourceX, targetXs) {
  const xs = [sourceX, ...targetXs];
  return [Math.min(...xs), Math.max(...xs)];
}

// 标题对齐实际连线的机构中心范围，合并格也参与；“收起”操作不算机构。
export function institutionGroupCenterX(node, nodeLayout) {
  const xs = (node.children || [])
    .filter((child) => !child.data.isRunClose)
    .map((child) => nodeLayout.get(child)?.x)
    .filter(Number.isFinite);
  return xs.length
    ? (Math.min(...xs) + Math.max(...xs)) / 2
    : nodeLayout.get(node)?.x;
}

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
export function hierarchyCardSeparation(root, leftExtent, rightExtent, pitch = 52) {
  const order = new Map();
  root.eachBefore(node => order.set(node, order.size));
  return (a, b) => {
    const [left, right] = order.get(a) < order.get(b) ? [a, b] : [b, a];
    const distance = rightExtent(left) + leftExtent(right) + hierarchyNodeGap(a, b);
    return Math.max(a.parent === b.parent ? 1 : 1.25, distance / pitch);
  };
}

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

export function hierarchyPackingBranches(rootChildren = [], showVirtualNodes = true) {
  const children = Array.isArray(rootChildren) ? rootChildren : [];
  const institutionGroups = children.filter((node) => node?.data?.isInstitutionGroup);
  if (institutionGroups.length) return institutionGroups;
  if (showVirtualNodes) return [];
  return children.filter((node) => !node?.data?.isVirtual);
}

export function nextHierarchyLayerY(
  parentCenterY,
  parentBottomOffset,
  childTopOffset,
  gap = 24,
) {
  return parentCenterY + parentBottomOffset - childTopOffset + gap;
}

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

export function horizontalRangesFit(ranges, viewportLeft, viewportRight, gap = 18) {
  const ordered = [...ranges].sort((a, b) => a.left - b.left);
  if (ordered.some((range) => range.left < viewportLeft || range.right > viewportRight)) {
    return false;
  }
  return ordered.every((range, index) => (
    index === 0 || range.left - ordered[index - 1].right >= gap
  ));
}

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

export function panFromScrollbarOffset(offset, thumbTravel, minPan, maxPan) {
  if (thumbTravel <= 0) return maxPan;
  const clampedOffset = Math.max(0, Math.min(thumbTravel, offset));
  return maxPan - clampedOffset / thumbTravel * (maxPan - minPan);
}

export function focusPanToCenter(nodeX, viewportCenter, minPan, maxPan) {
  const desiredPan = viewportCenter - nodeX;
  return Math.max(minPan, Math.min(maxPan, desiredPan));
}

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
