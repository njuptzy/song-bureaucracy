// One nested tree per sampled state; a stable sibling order keeps identity
// tracking predictable. Band height is occupied label space, never a quantity.
export function layoutColumns(model, width = 260) {
  const rank = new Map(model.nodes.map((n, i) => [n.id, i]));
  const columns = model.columns.map((column, index) => {
    const byId = new Map(column.nodes.map(n => [n.id, { ...n }]));
    const children = new Map();
    for (const node of byId.values()) {
      const parent = byId.has(node.parentId) ? node.parentId : null;
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(node);
    }
    for (const items of children.values()) items.sort((a, b) => (a.id === model.rootId ? -1 : b.id === model.rootId ? 1 : (rank.get(a.id) - rank.get(b.id))));
    const size = node => {
      const descendants = children.get(node.id) || [];
      node.header = node.id === model.rootId ? 40 : 28;
      node.height = node.header + (descendants.length ? 8 + descendants.reduce((sum, child) => sum + size(child) + 5, 0) : 4);
      return node.height;
    };
    const place = (node, y) => {
      node.y = y;
      let next = y + node.header + 4;
      for (const child of children.get(node.id) || []) { place(child, next); next += child.height + 5; }
    };
    let y = 105;
    for (const root of children.get(null) || []) { size(root); place(root, y); y += root.height + 35; }
    return { ...column, x: 70 + index * width, byId, height: y, nodes: [...byId.values()] };
  });
  return { columns, width: 140 + Math.max(1, columns.length - 1) * width, height: Math.max(500, ...columns.map(c => c.height)) + 90, step: width };
}

export function bandPath(x1, y1, h1, x2, y2, h2, startCurve, endCurve) {
  const a = startCurve ?? x1 + (x2-x1)*.66, b = endCurve ?? x2-(x2-x1)*.04, middle = (a + b) / 2;
  return `M${x1},${y1}H${a}C${middle},${y1} ${middle},${y2} ${b},${y2}H${x2}V${y2+h2}H${b}C${middle},${y2+h2} ${middle},${y1+h1} ${a},${y1+h1}H${x1}Z`;
}
