// 层级树的错位分行排布：一个节点的下级过多时不再排成一长行，而是分成几行，
// 后一行错开一个分数格，使每条连线都能从上一行卡片之间的缝隙直落，
// 与普通上下级连线一样只有“下—横—下”两次转折，不另设竖线绕行。
// 还要往下展开的下级统一放在末行，子树直接挂在下方；同一行内仍按原顺序。

// 下级不超过这个数就排一行，超过就分两行。
// 只分两行：k 行错位需要 k×26 的格距，总宽恒约为 26×下级数，再多分行并不省宽度。
export const WRAP_ROW_MAX = 8;
// 每多一行，格距按此加宽：第 r 行错开 r/行数 格，相邻两行的连线与卡片至少相距这么远。
export const WRAP_STAGGER = 26;
// 错位后连线离旁边卡片边缘至少留出的距离。
const LINE_CLEARANCE = 4;

export function wrapPitch(rowCount, basePitch = 52) {
  return Math.max(basePitch, rowCount * WRAP_STAGGER);
}

// items 按原顺序给出；isOpen(item) 为真表示它还要往下展开。返回若干行；不需分行时只有一行。
export function wrapRowsFor(items, isOpen, { max = WRAP_ROW_MAX } = {}) {
  const list = [...(items || [])];
  if (list.length <= max) return [list];
  const leaves = list.filter((item) => !isOpen(item));
  const upperCount = Math.min(leaves.length, Math.ceil(list.length / 2));
  if (!upperCount) return [list];
  const upper = new Set(leaves.slice(0, upperCount));
  return [leaves.slice(0, upperCount), list.filter((item) => !upper.has(item))];
}

// 在 d3.tree 的结果上就地调整 x：把需要分行的节点的下级排成错位的几行，
// 再自下而上把受影响祖先的各棵子树按逐层轮廓重新紧排，保证移动后的行不与旁支重叠。
// 每个节点记下 wrapRow（所在行号）与 visualLevel（含分行后的实际层数）；分行的上级记下 wrapRows。
// 根节点（布局根）的下级是制度组标题或独立根机构，另有排布逻辑，不在此分行。
export function applyWrapLayout(root, {
  leftExtent,
  rightExtent,
  sibling = 18,
  cousin = 30,
  basePitch = 52,
  max = WRAP_ROW_MAX,
}) {
  const wrapped = [];
  root.each((node) => {
    node.wrapRow = 0;
    delete node.wrapRows;
  });
  root.each((node) => {
    if (!node.children?.length || !node.parent) return;
    const rows = wrapRowsFor(node.children, (child) => Boolean(child.children?.length), { max });
    if (rows.length < 2) return;
    rows.forEach((row, index) => row.forEach((child) => { child.wrapRow = index; }));
    node.wrapRows = rows;
    wrapped.push(node);
  });
  root.eachBefore((node) => {
    node.visualLevel = node.parent ? node.parent.visualLevel + 1 + node.wrapRow : 0;
  });
  if (!wrapped.length) return false;

  const shift = (node, delta) => {
    if (delta) node.each((item) => { item.x += delta; });
  };
  const leftOf = (node) => node.x - leftExtent(node);
  const rightOf = (node) => node.x + rightExtent(node);
  // 子树逐层的左右边界（按实际层数）。
  const contour = (subtree) => {
    const levels = new Map();
    subtree.each((node) => {
      const current = levels.get(node.visualLevel);
      levels.set(node.visualLevel, current
        ? [Math.min(current[0], leftOf(node)), Math.max(current[1], rightOf(node))]
        : [leftOf(node), rightOf(node)]);
    });
    return levels;
  };
  const merge = (target, shape) => {
    for (const [level, [left, right]] of shape) {
      const previous = target.get(level);
      target.set(level, previous ? [Math.min(previous[0], left), Math.max(previous[1], right)] : [left, right]);
    }
  };
  // 后来者至少要右移多少才不压到已排好的轮廓（可为负，表示可左移）。
  const clearance = (merged, item, shape) => {
    let delta = -Infinity;
    for (const [level, [left]] of shape) {
      const previous = merged.get(level);
      if (!previous) continue;
      const gap = level === item.visualLevel ? sibling : cousin;
      delta = Math.max(delta, previous[1] + gap - left);
    }
    return delta;
  };
  // 依次紧排：每个后来者贴着前面已排好的轮廓放，可左可右。
  const pack = (items) => {
    let merged = null;
    for (const item of items) {
      const shape = contour(item);
      if (merged) {
        const delta = clearance(merged, item, shape);
        if (Number.isFinite(delta)) {
          shift(item, delta);
          for (const [level, range] of shape) shape.set(level, [range[0] + delta, range[1] + delta]);
        }
        merge(merged, shape);
      } else {
        merged = shape;
      }
    }
  };
  // 错位分行：第 r 行的格点在 origin + (r/行数 + j) × 格距。每个下级从左往右落到第一个可用格点：
  // 不压到本行前面的子树，且它的连线（自总线竖直落下）不穿过上面各行的卡片。
  const arrangeWrapped = (node) => {
    const rows = node.wrapRows;
    const pitch = wrapPitch(rows.length, basePitch);
    const origin = node.children[0].x;
    const placedAbove = [];
    rows.forEach((row, rowIndex) => {
      const offset = origin + (rowIndex / rows.length) * pitch;
      let merged = null;
      let slot = 0;
      for (const item of row) {
        let target = offset + slot * pitch;
        const fits = (x) => {
          if (merged) {
            const shape = contour(item);
            const need = clearance(merged, item, shape);
            if (Number.isFinite(need) && x - item.x < need) return false;
          }
          return placedAbove.every((above) => x < leftOf(above) - LINE_CLEARANCE || x > rightOf(above) + LINE_CLEARANCE);
        };
        while (!fits(target)) {
          slot += 1;
          target = offset + slot * pitch;
        }
        shift(item, target - item.x);
        const shape = contour(item);
        if (merged) merge(merged, shape);
        else merged = shape;
        slot += 1;
      }
      placedAbove.push(...row);
    });
    const left = Math.min(...node.children.map(leftOf));
    const right = Math.max(...node.children.map(rightOf));
    const delta = node.x - (left + right) / 2;
    node.children.forEach((child) => shift(child, delta));
  };
  const affected = new Set();
  for (const node of wrapped) {
    for (let current = node; current?.parent; current = current.parent) affected.add(current);
  }
  [...affected]
    .sort((a, b) => b.depth - a.depth)
    .forEach((node) => {
      if (!node.children?.length) return;
      if (node.wrapRows) {
        arrangeWrapped(node);
        return;
      }
      pack(node.children);
      node.x = (node.children[0].x + node.children.at(-1).x) / 2;
    });
  return true;
}
