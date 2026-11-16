/**
 * 分步变化与跨年对比下的同级兄弟节点排序优化：最小化“移出虚影 → 现存新位置”跨分支连线交叉与总跨度。
 */
// 截面差异的兄弟排序（设计见 vis/docs/hierarchy-diff-layout-design.md §5）。
//
// 比较两个截面时，同一实体可能以“移出”虚影留在原位置，又以真实节点出现在
// 新位置，两者之间画一条移出边。默认顺序（辞典顺序、名称）不知道这条边，
// 会把两端排得很远或让多条边交叉。本模块在树数据进入坐标布局之前，只在
// 每组兄弟内部重排：
//   ① 按“当前树的叶序”估计每个节点的横向位置；
//   ② 自外向内逐组以重心排序（移出边另一端的位置）为初始候选，限制偏离默认序号的位数；
//   ③ 含端点的兄弟逐一插到上限内最佳位置做局部修正；
//   目标函数 = 交叉 × 1000 + 总长 + 偏移 × 2，任何候选都不优于默认顺序时保持原样。
// 不跨越分组：虚拟节点（制度组、下属分组）自身不参与排序，只重排其子节点。
// 没有移出边时原样返回。

// 长度以叶序单位（约一个节点间距）计；偏移以序号计。偏移代价须明显小于
// 可省下的长度，否则跨过一棵宽虚影子树的移出机构不会被挪近。
export const DIFF_ORDER_WEIGHTS = { crossing: 1000, length: 1, displacement: 2 };

/**
 * 判断布局树节点是否为真实机构实体节点（排除虚拟分组与布局虚根）。
 * @param {object|null} node 树节点
 * @returns {boolean} 是否为实体节点
 */
const isEntityNode = (node) => node && !node.isVirtual && !node.isLayoutRoot;

// 移出边：虚影（ghostTag 为“移出”）→ 同一实体在树中的真实节点。
/**
 * 收集树中全部“移出”虚影节点与对应现存目标节点之间的改隶迁移配对边。
 * @param {object} root 布局树根节点
 * @returns {Array<{ ghost: object, live: object }>} 迁移虚影-实节点配对数组
 */
export function collectMoveEdges(root) {
  const liveById = new Map();
  const ghosts = [];
  const visit = (node) => {
    if (node.isGhost) {
      if (node.ghostTag === "移出") ghosts.push(node);
    } else if (isEntityNode(node) && !liveById.has(node.id)) {
      liveById.set(node.id, node);
    }
    for (const child of node.children || []) visit(child);
  };
  visit(root);
  return ghosts
    .filter((ghost) => liveById.has(ghost.ghostOf))
    .map((ghost) => ({ ghost, live: liveById.get(ghost.ghostOf) }));
}

// 叶序横坐标：叶子依次占 1 个单位，内部节点取子节点的平均，近似层级图的实际横向次序。
// 同时记录每个节点子树的左端叶序，供组内重排时整块平移子树。
/**
 * 按当前子树顺序递归估算所有树节点的相对水平叶序中心坐标。
 * @param {object} root 布局树根节点
 * @returns {Map<object, number>} 节点至估算水平坐标的映射
 */
function estimatePositions(root) {
  const x = new Map();
  const left = new Map();
  let next = 0;
  const visit = (node) => {
    left.set(node, next);
    const children = node.children || [];
    if (!children.length) {
      x.set(node, next);
      next += 1;
      return x.get(node);
    }
    let sum = 0;
    for (const child of children) sum += visit(child);
    x.set(node, sum / children.length);
    return x.get(node);
  };
  visit(root);
  x.left = left;
  return x;
}

// 子树叶数（重排兄弟不改变）。
/**
 * 递归统计每个子树包含的叶子节点总宽度权重。
 * @param {object} root 布局树根节点
 * @returns {Map<object, number>} 节点至叶宽权重的映射
 */
function leafWidths(root) {
  const width = new Map();
  const visit = (node) => {
    const children = node.children || [];
    const value = children.length ? children.reduce((sum, child) => sum + visit(child), 0) : 1;
    width.set(node, value);
    return value;
  };
  visit(root);
  return width;
}

/**
 * 评估给定水平位置下全部改隶迁移边的交叉次数与加权水平跨度总代价。
 * @param {Array<{ ghost: object, live: object }>} edges 迁移配对边
 * @param {Map<object, number>|((node: object) => number)} x 节点水平坐标读取器
 * @param {number[]} weights 各边权重
 * @returns {{ crossings: number, length: number }} 交叉数与总长度指标
 */
function edgeCost(edges, x, weights) {
  let crossings = 0;
  let length = 0;
  const at = typeof x === "function" ? x : (node) => x.get(node);
  const ends = edges.map(({ ghost, live }) => [at(ghost), at(live)]);
  for (let i = 0; i < ends.length; i += 1) {
    length += Math.abs(ends[i][0] - ends[i][1]);
    for (let j = i + 1; j < ends.length; j += 1) {
      const a = ends[i][0] - ends[j][0];
      const b = ends[i][1] - ends[j][1];
      if (a * b < 0) crossings += 1;
    }
  }
  return { crossings, length, total: crossings * weights.crossing + length * weights.length };
}

/**
 * 计算候选子节点排列相对于史料默认顺序的秩位移惩罚量。
 * @param {Array<object>} order 候选子节点顺序
 * @param {Map<object, number>} defaultRank 原始顺序索引映射
 * @returns {number} 累计秩偏移量
 */
function displacement(order, defaultRank) {
  let total = 0;
  order.forEach((node, index) => { total += Math.abs(index - defaultRank.get(node)); });
  return total;
}

/**
 * @param root 树数据（categoryForestData 的结果）
 * @returns {{ root, edges, stats }} root 为重排后的新树（未改动的子树沿用原对象）；
 *   stats 记录重排前后的交叉数、总长与偏移，供验收统计。
 */
export function orderForMoveEdges(root, { weights = DIFF_ORDER_WEIGHTS, maxShift = null } = {}) {
  const edgesBefore = collectMoveEdges(root);
  if (!root || !edgesBefore.length) {
    return { root, edges: edgesBefore, stats: null };
  }
  // 复制出可变的树骨架（节点对象浅拷贝），不改动调用方缓存的树数据。
  const clone = (node) => (node.children?.length
    ? { ...node, children: node.children.map(clone) }
    : node);
  const tree = clone(root);
  const edges = collectMoveEdges(tree);
  const partners = new Map();
  for (const { ghost, live } of edges) {
    partners.set(ghost, [...(partners.get(ghost) || []), live]);
    partners.set(live, [...(partners.get(live) || []), ghost]);
  }
  // 子树里含端点的兄弟移动会带动端点，这些兄弟才值得尝试重排。
  const endpointsBelow = new Map();
  const collectEndpoints = (node) => {
    const own = partners.has(node) ? [node] : [];
    const below = (node.children || []).flatMap(collectEndpoints);
    endpointsBelow.set(node, [...own, ...below]);
    return endpointsBelow.get(node);
  };
  collectEndpoints(tree);
  const width = leafWidths(tree);

  const before = edgeCost(edges, estimatePositions(tree), weights);
  let totalShift = 0;

  // 自外向内（广度优先）处理每组兄弟。
  const queue = [tree];
  while (queue.length) {
    const parent = queue.shift();
    const siblings = parent.children || [];
    queue.push(...siblings);
    if (siblings.length < 2 || !siblings.every(isEntityNode)) continue;
    if (!siblings.some((node) => endpointsBelow.get(node).length)) continue;

    const defaultRank = new Map(siblings.map((node, index) => [node, index]));
    const limit = maxShift ?? Math.max(3, Math.floor(siblings.length / 2));
    const withinLimit = (candidate) => candidate.every((node, index) => Math.abs(index - defaultRank.get(node)) <= limit);
    // 组内换序只让各兄弟子树整块平移：先记下组内端点相对所属兄弟子树左端的偏移，
    // 每个候选只需前缀和即可得到新位置，不必重算整棵树。
    const x = estimatePositions(tree);
    const start = x.left.get(parent);
    const owner = new Map();
    for (const sibling of siblings) {
      for (const endpoint of endpointsBelow.get(sibling)) {
        owner.set(endpoint, [sibling, x.get(endpoint) - x.left.get(sibling)]);
      }
    }
    const scopeCost = (candidate) => {
      const offset = new Map();
      let cursor = start;
      for (const sibling of candidate) {
        offset.set(sibling, cursor);
        cursor += width.get(sibling);
      }
      const at = (node) => {
        const own = owner.get(node);
        return own ? offset.get(own[0]) + own[1] : x.get(node);
      };
      return edgeCost(edges, at, weights).total + displacement(candidate, defaultRank) * weights.displacement;
    };

    // 初始候选：重心排序。只有自身是移出端点的兄弟按对端位置取重心；
    // 仅在子树中含端点的兄弟（如撤销后的三司虚影）保持自身位置，不被整体拉走。
    const barycenter = new Map(siblings.map((node) => {
      const others = partners.get(node);
      if (!others?.length) return [node, x.get(node)];
      return [node, others.reduce((sum, other) => sum + x.get(other), 0) / others.length];
    }));
    const sorted = [...siblings].sort((a, b) => (
      barycenter.get(a) - barycenter.get(b) || defaultRank.get(a) - defaultRank.get(b)
    ));
    let order = siblings;
    let best = scopeCost(siblings);
    if (withinLimit(sorted)) {
      const cost = scopeCost(sorted);
      if (cost < best) {
        order = sorted;
        best = cost;
      }
    }

    // 局部修正：每个含端点的兄弟逐一尝试插到偏移上限内的每个位置，保留代价最低者；最多两轮。
    const movable = siblings.filter((node) => endpointsBelow.get(node).length);
    for (let round = 0; round < 2; round += 1) {
      let improved = false;
      for (const node of movable) {
        const rest = order.filter((item) => item !== node);
        const rank = defaultRank.get(node);
        for (let index = Math.max(0, rank - limit); index <= Math.min(rest.length, rank + limit); index += 1) {
          const candidate = [...rest.slice(0, index), node, ...rest.slice(index)];
          if (!withinLimit(candidate)) continue;
          const cost = scopeCost(candidate);
          if (cost < best - 1e-9) {
            order = candidate;
            best = cost;
            improved = true;
          }
        }
      }
      if (!improved) break;
    }
    parent.children = order;
    totalShift += displacement(order, defaultRank);
  }

  const after = edgeCost(edges, estimatePositions(tree), weights);
  return {
    root: tree,
    edges,
    stats: {
      edges: edges.length,
      crossingsBefore: before.crossings,
      crossingsAfter: after.crossings,
      lengthBefore: before.length,
      lengthAfter: after.length,
      displacement: totalShift,
    },
  };
}
