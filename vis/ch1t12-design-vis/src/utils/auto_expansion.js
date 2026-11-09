// 切换年份时自动决定层级视图展开哪些节点（参照 Furnas 鱼眼 DOI 与 Heer & Card 的 DOI Tree）：
// 关注度以当年前后的结构变化为主、上一年的展开状态为辅，在画布宽度与纵向空间预算内
// 贪心展开；节点只整组展开全部下级，不展开一半。宽度是最紧的资源（一屏约二十余张卡），
// 所以每一步挑一个有变化的机构、把它整条上级路径一次打开，按“关注度 ÷ 整条路径新占的宽度”
// 排序并偏向深层：只看一步的贪心会先把宽度花在浅层的大分组上，深处的变化就露不出来。

import { wrapPitch, wrapRowsFor } from "./hierarchy_wrap.js";

// 变化离当前年越远权重越低；超出窗口的变化不计。
export const CHANGE_WINDOW_YEARS = 8;
const CHANGE_DECAY_YEARS = 3;
// 上一年已展开的节点略加分，减少换年时的跳动。
const STICKY_BONUS = 0.35;
// 每深一层优先级乘以 (1 + DEPTH_BONUS × 层数)，宽度相同的情况下先往下展开。
const DEPTH_BONUS = 0.5;
// 露出一个节点时，它子树里尚未露出的变化按此比例计入收益：打开这一层也为往下展开铺了路。
const POTENTIAL_SHARE = 0.5;
// 同时展开的制度组上限，多了画面难以阅读。
const MAX_EXPANDED_GROUPS = 4;
// 编制变化相对结构变化（设撤、改隶、演变）的权重：首次见载算新增编制，后续见载算编制更新。
export const STAFF_ADDED_SCALE = 0.5;
export const STAFF_UPDATED_SCALE = 0.25;

export function changeWeight(eventYear, year) {
  if (!Number.isFinite(eventYear) || !Number.isFinite(year)) return 0;
  const distance = Math.abs(eventYear - year);
  if (distance > CHANGE_WINDOW_YEARS) return 0;
  return Math.exp(-distance / CHANGE_DECAY_YEARS);
}

// changes: [{ eventYear, entityIds, scale? }]；返回 entityId -> 关注度。
export function changeInterest(changes, year, { resolveEntity = (id) => [id] } = {}) {
  const interest = new Map();
  for (const change of changes || []) {
    const weight = (change.weight ?? changeWeight(change.eventYear, year)) * (change.scale ?? 1);
    if (!weight) continue;
    const ids = new Set();
    for (const id of change.entityIds || []) {
      for (const resolved of resolveEntity(id) || []) if (resolved != null) ids.add(resolved);
    }
    for (const id of ids) interest.set(id, (interest.get(id) || 0) + weight);
  }
  return interest;
}

// 单元树：{ id, kind: "group" | "entity" | "subgroup", width, centerX?, children }。
// geometry：left/right 为画布可用横向范围；sibling/cousin 为兄弟与表亲间距；
// step(parentKind, childKind) 为相邻两层的纵向距离，maxY 为第一层机构之下可用的纵向空间。
// open：始终展开、不计入制度组上限的节点（无虚拟节点时整个类别的伪根）。
export function planAutoExpansion({ groups, interest = new Map(), previous = new Set(), open = [], geometry, maxGroups = MAX_EXPANDED_GROUPS }) {
  const expanded = new Set(open);
  const nodes = new Map();
  const parentOf = new Map();
  const cardPitch = (groups.flatMap((group) => group.children || []).find((node) => node.kind === "entity")?.width ?? 34) + geometry.sibling;
  const level = new Map();
  const subtreeInterest = new Map();
  const visit = (node, parent) => {
    nodes.set(node.id, node);
    level.set(node.id, parent ? level.get(parent.id) + 1 : 0);
    if (parent) parentOf.set(node.id, parent);
    let total = 0;
    for (const child of node.children || []) {
      visit(child, node);
      total += (interest.get(child.id) || 0) + subtreeInterest.get(child.id);
    }
    subtreeInterest.set(node.id, total);
  };
  for (const group of groups) visit(group, null);

  // 与渲染端一致：下级过多时分行（hierarchy_wrap.js），还要展开的放末行；常开的伪根不分行。
  const rowsOf = (node) => (open.includes(node.id)
    ? [node.children]
    : wrapRowsFor(node.children, (child) => expanded.has(child.id) && child.children?.length > 0));
  // 分行时每个下级至少占一个错位格距，第二行再错开半格。
  const width = (node) => {
    if (!expanded.has(node.id) || !node.children?.length) return node.width;
    const rows = rowsOf(node);
    const pitch = rows.length > 1 ? wrapPitch(rows.length, cardPitch) : 0;
    const rowWidth = (row) => row.reduce((total, child, index) => {
      const both = index && expanded.has(child.id) && expanded.has(row[index - 1].id);
      const own = Math.max(width(child), pitch - geometry.sibling);
      return total + own + (index ? (both ? geometry.cousin : geometry.sibling) : 0);
    }, 0);
    const stagger = rows.length > 1 ? pitch / rows.length : 0;
    return Math.max(node.width, Math.max(...rows.map(rowWidth)) + stagger);
  };
  // 第一层机构之下的最大纵向占用（制度组本身不计）；分行的第 n 行再往下错 n 层。
  const depth = (node, y = 0) => {
    if (!expanded.has(node.id)) return y;
    let deepest = y;
    rowsOf(node).forEach((row, rowIndex) => {
      for (const child of row) {
        const base = node.kind === "group" ? 0 : y + geometry.step(node.kind, child.kind);
        deepest = Math.max(deepest, depth(child, base + rowIndex * (geometry.rowStep ?? 0)));
      }
    });
    return deepest;
  };
  const rootGroupOf = (node) => {
    let current = node;
    while (parentOf.has(current.id)) current = parentOf.get(current.id);
    return current;
  };
  // 各制度组的分支必须留在自己标题正下方，否则分支被推离标题，各组的总线连成一条，
  // 分不清哪些机构属于哪一组。因此多组同时展开时，按标题位置居中估算各分支的范围，
  // 要求彼此不重叠（留出分支间距）且都在画布内；只开一组时由渲染端夹回画布，只看总宽。
  // totalWidth 仍用于路径收益里的“新占宽度”。
  const totalWidth = () => groups
    .filter((group) => expanded.has(group.id))
    .reduce((sum, group, index) => sum + width(group) + (index ? geometry.branchGap ?? geometry.cousin : 0), 0);
  const fits = () => {
    const openGroups = groups.filter((group) => expanded.has(group.id));
    if (openGroups.filter((group) => !open.includes(group.id)).length > maxGroups) return false;
    for (const group of openGroups) if (depth(group) > geometry.maxY) return false;
    const areaWidth = geometry.right - geometry.left;
    if (openGroups.length <= 1 || openGroups.some((group) => group.centerX == null)) {
      return totalWidth() <= areaWidth;
    }
    const gap = geometry.branchGap ?? geometry.cousin;
    const spans = openGroups
      .map((group) => [group.centerX - width(group) / 2, group.centerX + width(group) / 2])
      .sort((a, b) => a[0] - b[0]);
    if (spans[0][0] < geometry.left || spans.at(-1)[1] > geometry.right) return false;
    return spans.every((span, index) => !index || span[0] >= spans[index - 1][1] + gap);
  };

  const tryExpand = (node) => {
    expanded.add(node.id);
    if (fits()) return true;
    expanded.delete(node.id);
    return false;
  };
  const candidates = () => [...nodes.values()].filter((node) => (
    node.children?.length
    && !expanded.has(node.id)
    && (!parentOf.has(node.id) || expanded.has(parentOf.get(node.id).id))
  ));
  const order = new Map([...nodes.keys()].map((id, index) => [id, index]));
  const run = (priority) => {
    const rejected = new Set();
    for (;;) {
      const best = candidates()
        .filter((node) => !rejected.has(node.id))
        .map((node) => ({ node, value: priority(node) }))
        .filter(({ value }) => value > 0)
        .sort((a, b) => b.value - a.value || order.get(a.node.id) - order.get(b.node.id))[0];
      if (!best) return;
      if (!tryExpand(best.node)) rejected.add(best.node.id);
    }
  };

  // 宽度以一张卡（卡宽 + 兄弟间距）为单位。
  const pitch = ([...nodes.values()].find((node) => node.kind === "entity")?.width ?? 34) + geometry.sibling;
  const closedAncestors = (node) => {
    const path = [];
    for (let parent = parentOf.get(node.id); parent; parent = parentOf.get(parent.id)) {
      if (!expanded.has(parent.id)) path.push(parent);
    }
    return path;
  };

  // 第一轮：按变化逐个露出机构。每次试打开某个有变化机构的整条上级路径，
  // 收益是这一步新露出的全部节点的关注度（含其子树变化的一部分）。宽度只增不减，
  // 此刻放不下的路径以后也放不下，直接剔除。
  // 这是一个背包问题：只按“收益 ÷ 占宽”排序会先塞满小而便宜的分支，大而关键的
  // 分支（如元丰年间的尚书省）随后就放不下；只按收益排序又会浪费宽度。两种排序各跑一遍，
  // 取最终露出关注度（按层次加成）更高的一种——背包贪心的常用做法。
  const targets = [...nodes.values()].filter((node) => node.kind === "entity" && (interest.get(node.id) || 0) > 0);
  const revealByChanges = (byDensity) => {
    const settled = new Set();
    for (;;) {
      const before = totalWidth();
      let best = null;
      for (const target of targets) {
        if (settled.has(target.id)) continue;
        const path = closedAncestors(target);
        if (!path.length) {
          settled.add(target.id);
          continue;
        }
        path.forEach((node) => expanded.add(node.id));
        const ok = fits();
        const added = totalWidth() - before;
        path.forEach((node) => expanded.delete(node.id));
        if (!ok) {
          settled.add(target.id);
          continue;
        }
        let gain = path.some((node) => previous.has(node.id)) ? STICKY_BONUS : 0;
        for (const node of path) {
          for (const child of node.children) {
            gain += (interest.get(child.id) || 0) + POTENTIAL_SHARE * subtreeInterest.get(child.id);
          }
        }
        const value = gain * (1 + DEPTH_BONUS * level.get(target.id)) / (byDensity ? Math.max(1, added / pitch) : 1);
        if (!best || value > best.value) best = { target, path, value };
      }
      if (!best) return;
      best.path.forEach((node) => expanded.add(node.id));
      settled.add(best.target.id);
    }
  };
  // 收起的节点代表它整棵隐藏的子树（卡上有隐藏数），按比例计入其子树变化。
  const visibleScore = () => {
    let score = 0;
    const walk = (node) => {
      const hidden = expanded.has(node.id) ? 0 : POTENTIAL_SHARE * subtreeInterest.get(node.id);
      score += ((interest.get(node.id) || 0) + hidden) * (1 + DEPTH_BONUS * level.get(node.id));
      if (expanded.has(node.id)) node.children.forEach(walk);
    };
    groups.forEach(walk);
    return score;
  };
  const plans = [true, false].map((byDensity) => {
    expanded.clear();
    open.forEach((id) => expanded.add(id));
    revealByChanges(byDensity);
    return { ids: [...expanded], score: visibleScore() };
  });
  const chosen = plans.reduce((a, b) => (b.score > a.score ? b : a));
  expanded.clear();
  chosen.ids.forEach((id) => expanded.add(id));
  // 第二轮：空间还有余，先按上一年的展开状态补上。
  const anyOpen = () => groups.some((group) => expanded.has(group.id));
  const inOpenGroup = (node) => node.kind !== "group" && expanded.has(rootGroupOf(node).id);
  run((node) => (previous.has(node.id) && (inOpenGroup(node) || !anyOpen()) ? 1 : 0));
  // 第三轮：把剩余空间填满。先把已展开的分支往深处补，最后才开新组；
  // 同一层里下级少的先展开，这样同样的宽度能多露出几层。
  run((node) => (inOpenGroup(node) ? 100 + 10 * level.get(node.id) : 1) + 1 / (1 + node.children.length));

  const result = { institutionGroupIds: [], hierarchyPath: [], subordinateGroupIds: [] };
  // 按树的先序输出，保证 hierarchyPath[0] 是最上层的已展开机构（布局以它为锚点）。
  for (const id of nodes.keys()) {
    if (!expanded.has(id)) continue;
    const kind = nodes.get(id).kind;
    if (kind === "group") result.institutionGroupIds.push(id);
    else if (kind === "subgroup") result.subordinateGroupIds.push(id);
    else result.hierarchyPath.push(id);
  }
  return result;
}
