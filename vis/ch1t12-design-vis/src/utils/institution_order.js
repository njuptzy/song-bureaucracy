function validSourceOrder(entity) {
  const value = Number(entity?.source_order);
  return Number.isInteger(value) && value > 0 ? value : null;
}

function compareEntityIds(firstId, secondId) {
  const firstNumber = Number(firstId);
  const secondNumber = Number(secondId);
  if (Number.isFinite(firstNumber) && Number.isFinite(secondNumber)) {
    return firstNumber - secondNumber;
  }
  return String(firstId ?? "").localeCompare(String(secondId ?? ""), "zh", { numeric: true });
}

export function compareInstitutionsBySourceOrder(first, second) {
  const firstOrder = validSourceOrder(first);
  const secondOrder = validSourceOrder(second);
  if (firstOrder !== null || secondOrder !== null) {
    if (firstOrder === null) return 1;
    if (secondOrder === null) return -1;
    if (firstOrder !== secondOrder) return firstOrder - secondOrder;
  }

  const titleOrder = String(first?.title || "").localeCompare(
    String(second?.title || ""),
    "zh",
  );
  return titleOrder || compareEntityIds(first?.id, second?.id);
}

export function compareInstitutionIdsBySourceOrder(entityMap, firstId, secondId) {
  return compareInstitutionsBySourceOrder(entityMap.get(firstId), entityMap.get(secondId));
}

// 本步从某机构下移出、成为根机构的实体，排到其原顶层机构（多为撤销后的虚影）
// 左侧紧挨着，而不是按名称落到整排虚影之后，缩短“移出”箭头。
// ghostPlan.childGhosts：上级 id → [{ id, tag }]；parentOf(id) 给出当前截面的上级。
export function placeMovedRootsBesideOrigin(orderedIds, ghostPlan, parentOf = () => []) {
  const inOrder = new Set(orderedIds);
  const ghostParent = new Map();
  const ghostIndex = new Map(); // 虚影在原上级下的排列位置，新位置沿用同一顺序，箭头不交叉
  for (const [parent, items] of ghostPlan?.childGhosts || []) {
    items.forEach((item, index) => {
      if (item.tag !== "移出" || ghostParent.has(item.id)) return;
      ghostParent.set(item.id, parent);
      ghostIndex.set(item.id, index);
    });
  }
  const anchorOf = (id) => {
    let current = ghostParent.get(id);
    const seen = new Set([id]);
    while (current != null && !seen.has(current)) {
      if (inOrder.has(current)) return current;
      seen.add(current);
      current = ghostParent.get(current) ?? parentOf(current)?.[0];
    }
    return null;
  };
  const moved = new Map();
  for (const id of orderedIds) {
    const anchor = anchorOf(id);
    if (anchor != null && anchor !== id) moved.set(id, anchor);
  }
  if (!moved.size) return orderedIds;
  const result = [];
  for (const id of orderedIds) {
    if (moved.has(id)) continue;
    result.push(...[...moved].filter(([, anchor]) => anchor === id).map(([movedId]) => movedId)
      .sort((a, b) => ghostIndex.get(a) - ghostIndex.get(b)));
    result.push(id);
  }
  return result;
}
