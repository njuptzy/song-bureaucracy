/**
 * 顶栏紧凑布局策略与层级视图几何过渡动画开关判定工具。
 */
export const HIERARCHY_HEADER_LAYOUT = Object.freeze({
  settingsY: 31,
  settingsHeight: 36,
  controlWidth: 122,
  controlGap: 10,
  // 四个设置共用尺寸与右边界，下方三个视图保持原位。
  spaceControlX: 1294.5,
  animationControlX: 1426.5,
  virtualNodeControlX: 1558.5,
  reparentControlX: 1690.5,
  settingsFontSize: 16,
  viewRowY: 80,
  evolutionViewX: 1398.5,
  evolutionViewLabelX: 1461.4,
  hierarchyViewLabelX: 1605.4,
  compositionViewLabelX: 1749.4,
  settingsScale: 1,
  viewWidth: 125.8,
  viewHeight: 26,
  viewLabelY: 98.84,
  viewFontSize: null,
  compact: false,
});

// 层级/编制画板的细长标题栏（参照 Calli-VA）：标题、年份与视图标签同处一行，
// 栏底分隔线在 y=64，下方内容整体上移 contentShift。
// 四个设置控件（空间展开、层级动画、虚拟节点、调整上下级）移到左栏“设置”块（左栏内宽 88–459，
// 在“机构分类”之下）；settingsY 为机构分类展开时的位置，实际 y 由画布按折叠状态算出并告知 App。
// 沿用原尺寸绘制后按 settingsScale 缩小。
export const COMPACT_HEADER_LAYOUT = Object.freeze({
  ...HIERARCHY_HEADER_LAYOUT,
  centerY: 36,
  ruleY: 64,
  contentShift: -59,
  settingsScale: 0.68,
  settingsY: 284.4,
  spaceControlX: 88,
  animationControlX: 184,
  virtualNodeControlX: 280,
  reparentControlX: 376,
  // 视图标签照 Calli-VA 的格式：三个等宽文字标签贴右（右端与栏线 1815.5 齐），以栏中线 36 为中、高 32，
  // 之间以短竖线分隔，不画外框；当前视图整块深底浅字。撤销图标放在标签左侧。
  viewRowY: 20,
  viewWidth: 88,
  viewHeight: 32,
  viewLabelY: 41,
  viewFontSize: 14,
  evolutionViewX: 1551.5,
  evolutionViewLabelX: 1595.5,
  hierarchyViewX: 1639.5,
  hierarchyViewLabelX: 1683.5,
  compositionViewX: 1727.5,
  compositionViewLabelX: 1771.5,
  undoX: 1487.5,
  compact: true,
});

/**
 * 根据当前视图模式返回对应的顶栏几何布局常量（层级与编制视图共用紧凑顶栏）。
 * @param {string} viewMode 当前视图模式
 * @returns {object} 顶栏布局几何常量对象
 */
export const headerLayoutFor = (viewMode) => (
  viewMode === "hierarchy" || viewMode === "composition" ? COMPACT_HEADER_LAYOUT : HIERARCHY_HEADER_LAYOUT
);

/**
 * 综合用户开关、当前视图模式、SVG 挂载态与系统减少动态效果偏好判定是否执行层级过渡动画。
 * @param {{ enabled?: boolean, viewMode?: string, hasSvg?: boolean, reduceMotion?: boolean }} [options={}] 判定条件
 * @returns {boolean} 是否应运行过渡动画
 */
export function hierarchyAnimationShouldRun({
  enabled,
  viewMode,
  hasSvg,
  reduceMotion = false,
} = {}) {
  return Boolean(enabled && viewMode === "hierarchy" && hasSvg && !reduceMotion);
}

/**
 * 层级改隶预览与撤回时的平滑三次缓动 FLIP 几何插值工具。
 */
const MATRIX_KEYS = ["a", "b", "c", "d", "e", "f"];
const SIBLING_DURATION = 240;
const CHILD_DURATION = 260;
const LINK_DURATION = 180;

/**
 * 生成层级连线在动画前后帧配对用的唯一标识键。
 * @param {Element} link 连线 SVG 元素
 * @returns {string} 连线匹配键
 */
function linkKey(link) {
  return `${link.dataset.sourceEntityId || ""}>${link.dataset.targetEntityId || ""}:${link.getAttribute("points") || link.getAttribute("d") || ""}`;
}

/**
 * 沿祖先链检查节点是否未被 `display: none` 或 `visibility: hidden` 隐藏。
 * @param {Element|null} node 待检查节点
 * @returns {boolean} 是否可见
 */
function visible(node) {
  for (let current = node; current; current = current.parentNode) {
    if (current.style?.visibility === "hidden" || current.style?.display === "none") return false;
  }
  return true;
}

/** Screen matrices survive the complete tree redraw, including its new pan. */
export function captureReparentLayout(svg) {
  const frame = new Map();
  for (const node of svg.querySelectorAll(".dynamic-tree-node")) {
    if (node.closest?.(".hierarchy-drag-avatar")) continue;
    const id = node.dataset.layoutId || node.dataset.entityId;
    if (!id || !visible(node)) continue;
    const matrix = node.getScreenCTM?.();
    if (matrix) frame.set(String(id), { node, matrix });
  }
  frame.links = new Set([...svg.querySelectorAll(".dynamic-tree-link")].map(linkKey));
  return frame;
}

/**
 * 按线性插值进度计算起止仿射矩阵之间的中间 `matrix(...)` 字符串。
 * @param {object} from 起始矩阵
 * @param {object} to 目标矩阵
 * @param {number} progress `[0, 1]` 缓动进度
 * @returns {string} SVG `matrix(...)` 字符串
 */
function matrixValue(from, to, progress) {
  return `matrix(${MATRIX_KEYS.map((key) => from[key] + (to[key] - from[key]) * progress).join(" ")})`;
}

/**
 * 计算带延迟的三次缓出（ease-out cubic）归一化动画进度。
 * @param {number} elapsed 已流逝毫秒数
 * @param {number} delay 起始延迟毫秒数
 * @param {number} duration 持续毫秒数
 * @returns {number} `[0, 1]` 缓动进度值
 */
function progressAt(elapsed, delay, duration) {
  const t = Math.max(0, Math.min(1, (elapsed - delay) / duration));
  return 1 - (1 - t) ** 3;
}

/**
 * 记录节点行内 CSS 属性及优先级，返回动画结束后精确还原原样式的清理闭包。
 * @param {HTMLElement|SVGElement} node 目标元素
 * @param {string} property CSS 属性名
 * @returns {() => void} 样式恢复函数
 */
function rememberStyle(node, property) {
  const value = node.style.getPropertyValue(property);
  const priority = node.style.getPropertyPriority(property);
  return () => {
    if (value) node.style.setProperty(property, value, priority);
    else node.style.removeProperty(property);
  };
}

/** Animate the actual new tree nodes, never a second copy of the child. */
export function animateReparentLayout(svg, before, { childId, movingIds = [], reducedMotion = false, onFinish } = {}) {
  const view = svg.ownerDocument?.defaultView || globalThis;
  if (reducedMotion || !before?.size || !view.requestAnimationFrame) {
    onFinish?.();
    return () => {};
  }
  const after = captureReparentLayout(svg);
  const moves = [];
  const entering = [];
  const restores = [];
  const childKey = String(childId);
  const movingKeys = new Set([childKey, ...Array.from(movingIds, String)]);
  const enteringKeys = new Set();
  const readOpacity = (node) => {
    const value = view.getComputedStyle?.(node).opacity || node.style.getPropertyValue("opacity");
    const opacity = value === "" || value == null ? 1 : Number(value);
    return Number.isFinite(opacity) ? opacity : 1;
  };

  // Measure every destination before changing any transform: nested nodes must
  // not see a parent's temporary FLIP transform while computing their target.
  for (const [id, item] of after) {
    const previous = before.get(id);
    if (!previous?.matrix) {
      entering.push({ node: item.node, opacity: readOpacity(item.node) });
      enteringKeys.add(id);
      if (item.node.dataset.entityId) enteringKeys.add(item.node.dataset.entityId);
      restores.push(rememberStyle(item.node, "opacity"));
      continue;
    }
    const parentMatrix = item.node.parentNode?.getScreenCTM?.();
    if (!parentMatrix) continue;
    let from;
    let to;
    try {
      const inverse = parentMatrix.inverse();
      from = inverse.multiply(previous.matrix);
      to = inverse.multiply(item.matrix);
    } catch {
      continue;
    }
    if (!MATRIX_KEYS.every((key) => Number.isFinite(from[key]) && Number.isFinite(to[key]))) continue;
    if (!MATRIX_KEYS.some((key) => Math.abs(from[key] - to[key]) > 0.01)) continue;
    const originalTransform = item.node.getAttribute("transform");
    restores.push(() => {
      if (originalTransform == null) item.node.removeAttribute("transform");
      else item.node.setAttribute("transform", originalTransform);
    });
    moves.push({ node: item.node, from, to, child: movingKeys.has(id) || movingKeys.has(item.node.dataset.entityId) });
  }
  const links = [];
  for (const node of svg.querySelectorAll(".dynamic-tree-link")) {
    if (!visible(node) || before.links?.has(linkKey(node))) continue;
    const child = [node.dataset.targetEntityId, node.dataset.sourceEntityId]
      .some((id) => movingKeys.has(id) || enteringKeys.has(id));
    let length = 0;
    try { length = node.getTotalLength?.() || 0; } catch { /* Detached/unsupported SVG geometry. */ }
    const opacity = readOpacity(node);
    restores.push(rememberStyle(node, "opacity"));
    restores.push(rememberStyle(node, "stroke-dasharray"));
    restores.push(rememberStyle(node, "stroke-dashoffset"));
    links.push({ node, length, opacity: Number.isFinite(opacity) ? opacity : 1, delay: child ? SIBLING_DURATION + CHILD_DURATION : SIBLING_DURATION });
  }
  for (const move of moves) move.node.setAttribute("transform", matrixValue(move.from, move.to, 0));
  for (const item of entering) item.node.style.setProperty("opacity", "0");
  for (const link of links) {
    link.node.style.setProperty("opacity", "0");
    if (link.length > 0) {
      link.node.style.setProperty("stroke-dasharray", `${link.length} ${link.length}`);
      link.node.style.setProperty("stroke-dashoffset", String(link.length));
    }
  }
  let frame = null;
  let started = null;
  let finished = false;
  const cleanup = () => {
    if (finished) return;
    finished = true;
    if (frame != null) view.cancelAnimationFrame(frame);
    for (const restore of restores) restore();
  };
  const tick = (timestamp) => {
    if (finished) return;
    if (started == null) started = timestamp;
    const elapsed = timestamp - started;
    for (const move of moves) {
      const progress = progressAt(elapsed, move.child ? SIBLING_DURATION : 0, move.child ? CHILD_DURATION : SIBLING_DURATION);
      move.node.setAttribute("transform", matrixValue(move.from, move.to, progress));
    }
    for (const link of links) {
      const progress = progressAt(elapsed, link.delay, LINK_DURATION);
      link.node.style.setProperty("opacity", String(link.opacity * progress));
      if (link.length > 0) link.node.style.setProperty("stroke-dashoffset", String(link.length * (1 - progress)));
    }
    for (const item of entering) {
      const progress = progressAt(elapsed, SIBLING_DURATION + CHILD_DURATION, LINK_DURATION);
      item.node.style.setProperty("opacity", String(item.opacity * progress));
    }
    if (elapsed >= SIBLING_DURATION + CHILD_DURATION + LINK_DURATION) {
      cleanup();
      onFinish?.();
    }
    else frame = view.requestAnimationFrame(tick);
  };
  frame = view.requestAnimationFrame(tick);
  return cleanup;
}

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

/**
 * 同级当年无变化机构自动折叠规则引擎：识别可合并的连续兄弟段并统计当年变化汉字徽标。
 */
// 层级视图一行同级机构的收起：当年有变化的机构照常画出（变化种类见悬停提示）；
// 当年无事的连续一段（层级视图中不论几个）合成一格，写“首名等几”，点开就地铺回。
// 变化种类取自逐年比较层级截面所得的节点变化点（node_change_marks.js），与层级图画面一致。

// 单字标注，按此先后排列：置（新置）名（改名）罢 隶（改隶）编（编制增减）下（下级有变）。
export const ROW_CHANGE_CHARS = ["置", "名", "罢", "隶", "编", "下"];
export const ROW_CHANGE_TEXT = {
  置: "新置", 名: "改名", 罢: "罢", 隶: "改隶", 编: "编制有增减", 下: "下级有变化",
};
const KIND_CHAR = {
  appear: "置", disappear: "罢", reparent: "隶",
  childAdded: "下", childRemoved: "下",
  staffAdded: "编", staffRemoved: "编", staffChanged: "编",
};

/**
 * 按预设语义优先级排列节点当年变化单字集合。
 * @param {Set<string>} chars 变化单字集合
 * @returns {string[]} 排序后的变化单字数组
 */
const sortChars = (chars) => ROW_CHANGE_CHARS.filter((char) => chars.has(char));

/**
 * 某年各机构的变化单字。
 * @param {Map<number, Array<{year:number, kinds:string[], parentsFrom?:number[]}>>} timeline 节点变化点
 * @param {number} year
 * @param {object} options
 * @param {Map<number, number>} [options.renamedFrom] 此刻改名状态：新名 → 旧名
 * @param {(id:number) => number[]} options.parentsOf 此刻的上级
 * @returns {{ chars: Map<number, string[]>, disappeared: Array<{id:number, parentsFrom:number[]}> }}
 *   disappeared 为当年罢去（不含改名换下的旧名）的机构及其原上级，供原位留虚影。
 */
export function rowYearChanges(timeline, year, { renamedFrom = new Map(), parentsOf }) {
  const marks = new Map();
  const add = (id, char) => {
    if (!marks.has(id)) marks.set(id, new Set());
    marks.get(id).add(char);
  };
  const renamedOld = new Set(renamedFrom.values());
  const disappeared = [];
  const changedWithParents = [];
  for (const [id, changes] of timeline || []) {
    const change = (changes || []).find((item) => item.year === year);
    if (!change) continue;
    // 改名：旧名消失、新名出现是同一机构，旧名不另记“罢”，新名记“名”。
    if (change.kinds.includes("disappear") && renamedOld.has(id)) continue;
    for (const kind of change.kinds) {
      const char = kind === "appear" && renamedFrom.has(id) ? "名" : KIND_CHAR[kind];
      if (char) add(id, char);
    }
    if (change.kinds.includes("disappear")) {
      disappeared.push({ id, parentsFrom: change.parentsFrom || [] });
      changedWithParents.push(change.parentsFrom || []);
    } else {
      changedWithParents.push(parentsOf(id));
      if (change.kinds.includes("reparent")) changedWithParents.push(change.parentsFrom || []);
    }
  }
  // 任何一级下级有变，沿上级链一路标“下”，变化所在的分支才不会被收起。
  const seen = new Set();
  const stack = changedWithParents.flat();
  while (stack.length) {
    const parent = stack.pop();
    if (parent == null || seen.has(parent)) continue;
    seen.add(parent);
    add(parent, "下");
    stack.push(...parentsOf(parent));
  }
  const chars = new Map([...marks].map(([id, set]) => [id, sortChars(set)]));
  return { chars, disappeared };
}

/**
 * 把一行同级节点中连续的无事段合成一格。
 * @param {Array<{id:any}>} nodes 按原次序排好的同级节点
 * @param {(node) => boolean} isKept 必须单独画出的节点
 * @param {object} [options]
 * @param {number} [options.minRun=3] 少于此数的无事段不合并
 * @param {(key:string) => boolean} [options.isOpen] 已点开的段
 * @param {string} [options.parentKey] 该行所属上级，用于生成段的键
 * @param {(node) => any} [options.groupOf] 所属分段；合并格不跨分段
 * @returns {Array} 原节点与 { isRun:true, key, members } 混排
 */
export function collapseRuns(nodes, isKept, {
  minRun = 3, isOpen = () => false, parentKey = "", groupOf = () => null,
} = {}) {
  const result = [];
  let run = [];
  const flush = () => {
    if (!run.length) return;
    const key = `${parentKey}|${run[0].id}`;
    if (run.length < minRun || isOpen(key)) result.push(...run);
    else result.push({ isRun: true, key, members: run });
    run = [];
  };
  for (const node of nodes) {
    if (run.length && groupOf(node) !== groupOf(run[0])) flush();
    if (isKept(node)) {
      flush();
      result.push(node);
    } else {
      run.push(node);
    }
  }
  flush();
  return result;
}

// 同级排序：先按确定性分段（确定、推定、可能、弱推定，从左到右）；段内无变化的在前（合成一格），
// 单独画出的在后；各自再按归入该上级的先后，同年归入的保持原有次序（辞典页码）。
export const ROW_STATE_ORDER = ["certain", "presumed", "possible", "weak"];

/**
 * 机构此刻连续挂在某上级（或作为无上级的根）名下的起始年：取不晚于 year 的最后一次
 * 新置或改隶且其后上级包含该上级的年份；一直在则为 -Infinity。
 * @param {Array<{year:number, kinds:string[], parentsTo?:number[]}>} changes 该机构的变化点
 * @param {number|null} parentId 上级；null 表示根
 * @param {number} year
 */
export function joinYearUnder(changes, parentId, year) {
  let joined = -Infinity;
  for (const change of changes || []) {
    if (change.year > year) continue;
    if (!change.kinds.includes("appear") && !change.kinds.includes("reparent")) continue;
    const parents = change.parentsTo || [];
    const under = parentId == null ? parents.length === 0 : parents.includes(parentId);
    if (under && change.year > joined) joined = change.year;
  }
  return joined;
}

/** 按确定性分段，段内无变化的在前，再按归入先后排列；排序稳定，平局保持原次序。 */
export function orderRow(nodes, { stateOf, joinOf, isKept = () => false }) {
  const rank = (node) => {
    const index = ROW_STATE_ORDER.indexOf(stateOf(node));
    return index < 0 ? 0 : index;
  };
  return nodes
    .map((node, index) => ({ node, index, rank: rank(node), kept: isKept(node) ? 1 : 0, join: joinOf(node) }))
    .sort((a, b) => a.rank - b.rank || a.kept - b.kept || a.join - b.join || a.index - b.index)
    .map((item) => item.node);
}

const DIGITS = "零一二三四五六七八九";

/** 1–999 的中文计数：4 → 四，18 → 十八，37 → 三十七，105 → 一百零五。 */
export function chineseCount(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n <= 0) return String(value);
  if (n >= 1000) return String(n);
  const hundreds = Math.floor(n / 100);
  const tens = Math.floor((n % 100) / 10);
  const ones = n % 10;
  let text = "";
  if (hundreds) text += `${DIGITS[hundreds]}百`;
  if (tens) text += `${tens === 1 && !hundreds ? "" : DIGITS[tens]}十`;
  else if (hundreds && ones) text += "零";
  if (ones) text += DIGITS[ones];
  return text;
}

/** 合并格的名称：首个机构名加个数，如“内剥马务等四”；只有一个时就写其名。 */
export function runTitle(firstTitle, count) {
  return count > 1 ? `${firstTitle}等${chineseCount(count)}` : firstTitle;
}

/**
 * @module node_change_indicator
 * 机构节点前后结构变化指示器（过去/未来最近变化徽标）的文案、几何布局与无障碍标签工具。
 */

/**
 * 节点变化指示器的固定几何尺寸配置（半径与间距）。
 * @type {Readonly<{gap: number, radius: number}>}
 */
export const NODE_CHANGE_INDICATOR_GEOMETRY = Object.freeze({
  gap: 4,
  radius: 9.5,
});

/**
 * 根据节点前后结构变化摘要生成过去/未来变化指示项列表。
 * @param {{past?: {year: number, distance: number, label?: string}, future?: {year: number, distance: number, label?: string}}|null|undefined} summary - 节点前后变化摘要
 * @returns {Array<{kind: string, label: string, title: string}>} 过滤空项后的指示器条目数组
 */
export function nodeChangeIndicatorItems(summary) {
  return [
    summary?.past ? {
      kind: "past",
      label: summary.past.distance === 0 ? "←" : `-${summary.past.distance}`,
      title: summary.past.distance === 0
        ? `同年上一次变化：${summary.past.year}年${summary.past.label || ""}；点击跳转到该时刻并展开变化`
        : `最近过去变化：${summary.past.year}年（距今${summary.past.distance}年）；点击跳转到该年并展开变化`,
    } : null,
    summary?.future ? {
      kind: "future",
      label: summary.future.distance === 0 ? "→" : `+${summary.future.distance}`,
      title: summary.future.distance === 0
        ? `同年下一次变化：${summary.future.year}年${summary.future.label || ""}；点击跳转到该时刻并展开变化`
        : `最近未来变化：${summary.future.year}年（${summary.future.distance}年后）；点击跳转到该年并展开变化`,
    } : null,
  ].filter(Boolean);
}

/**
 * 计算节点变化指示器各项的圆心坐标与整体包围盒尺寸。
 * @param {Array<{kind: string, label: string, title: string}>} items - 指示器条目数组
 * @returns {{width: number, height: number, centerY: number, items: Array<object>}} 布局尺寸与带坐标的条目列表
 */
export function nodeChangeIndicatorLayout(items) {
  const { gap, radius } = NODE_CHANGE_INDICATOR_GEOMETRY;
  const slotCenterX = {
    past: radius,
    future: radius * 2 + gap + radius,
  };
  const positionedItems = (items || []).map((item) => ({
    ...item,
    centerX: slotCenterX[item.kind] ?? radius,
    radius,
  }));
  return {
    width: positionedItems.length ? radius * 4 + gap : 0,
    height: radius * 2,
    centerY: radius,
    items: positionedItems.map((item) => ({
      ...item,
      centerY: radius,
    })),
  };
}

/**
 * 生成节点前后结构变化指示器的无障碍朗读标签（aria-label）。
 * @param {string} title - 节点或虚拟分组名称
 * @param {{past?: {year: number, distance: number}, future?: {year: number, distance: number}}|null|undefined} summary - 节点前后变化摘要
 * @param {boolean} [isVirtual=false] - 是否为虚拟分组节点
 * @returns {string} 无障碍描述文本
 */
export function nodeChangeIndicatorAriaLabel(title, summary, isVirtual = false) {
  const parts = [];
  if (summary?.past) {
    parts.push(`最近过去结构变化在${summary.past.year}年，相距${summary.past.distance}年`);
  }
  if (summary?.future) {
    parts.push(`最近未来结构变化在${summary.future.year}年，相距${summary.future.distance}年`);
  }
  return `${title}${isVirtual ? "组内" : ""}前后结构变化：${parts.join("；")}`;
}
