/**
 * 单机构沿革 track_view · 悬停关联拉近（Hover Gather）纯几何规划器。
 *
 * 复用早期直属版「悬停拉近相连行」（renderer.js reorderRows）的核心交互思想：
 * 1. 鼠标悬停在任意存在竖向分合连线的机构条带（如户部抽屉内的「户部勾院」「户部凭由司」、
 *    下方「三司都勾院」「三司都凭由司」、或枢密院 22 房等平铺合分群）时，
 *    保持当前悬停机构所在块绝对静止（dy = 0，彻底避免鼠标失焦抖动）；
 * 2. 将与它通过竖向连线直接相连的上下关联块，平滑滑移至紧贴悬停块上方/下方，
 *    中间无关块等高让位并柔和淡化；非锚点展开抽屉内部的关联子司同步贴靠面向锚点的一侧，
 *    同时返回每个视觉实例的纵向位移 shiftByUnit 供竖向连线动态缩展；
 * 3. 多行 Port-Flow 变化团（如粮料院 3 行、八作司 3 行）与展开的二级抽屉（如户部及其 8 司）
 *    严格作为原子整体移动，绝不撕裂流带或拆散抽屉；双隶属重影实例（如同时现于户部抽屉与
 *    三司一级的「理欠司」）按 (hostLinId, lineageId) 独立编址，绝不误并跨千像素块。
 */

/** 生成视觉实例唯一键：一级/原生条带为 String(linId)，二级抽屉子司为 d:<hostLinId>:<linId>。 */
export function gatherUnitKeyOf(linId, hostLinId, rootId) {
  if (linId == null) return null;
  if (hostLinId != null && hostLinId !== rootId) return `d:${hostLinId}:${linId}`;
  return String(linId);
}

/**
 * 从当前已求解的 track_view 几何构建原子纵向块与关联图。
 * @param {object} tm buildTrackModel 结果
 * @param {object} geo buildTrackGeometry 结果
 */
export function buildHoverGatherModel(tm, geo) {
  const rootId = tm?.rootLineageId ?? null;
  const ctx = geo?.contextLayout || null;
  const vbundles = ctx?.clusterVerticalBundles || [];
  const ribbons = geo?.ribbons || [];

  // 1) 收集每个可见非根/非外框视觉实例的精确纵向范围（按 unitKey 独立编址）
  const boundsByUnit = new Map();
  const unitsByLin = new Map();
  const registerUnit = (uKey, linId, hostLinId, y0, y1) => {
    if (!uKey || !Number.isFinite(y0) || !Number.isFinite(y1)) return;
    const prev = boundsByUnit.get(uKey);
    if (!prev) {
      boundsByUnit.set(uKey, { y0, y1, linId, hostLinId });
      if (!unitsByLin.has(linId)) unitsByLin.set(linId, []);
      if (!unitsByLin.get(linId).includes(uKey)) unitsByLin.get(linId).push(uKey);
    } else {
      prev.y0 = Math.min(prev.y0, y0);
      prev.y1 = Math.max(prev.y1, y1);
    }
  };

  for (const rg of geo?.runGeoms || []) {
    const lin = rg.band?.lineage;
    if (!lin || lin.role === "root" || lin.role === "frame") continue;
    const uKey = String(lin.id);
    for (const p of rg.pieces || []) {
      if (p.stub) continue;
      registerUnit(uKey, lin.id, rootId, p.y, p.y + p.h);
    }
  }

  const drawerChildrenByHost = new Map();
  const drawerHostOfUnit = new Map();
  const drawerItemBoundsByUnit = new Map();
  for (const e of ctx?.items || []) {
    if (!e.pieces?.length || e.isCompressed) continue;
    const linId = e.item?.lineageId;
    if (linId == null) continue;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const p of e.pieces) {
      y0 = Math.min(y0, p.y);
      y1 = Math.max(y1, p.y + p.h);
    }
    if (!Number.isFinite(y0) || !Number.isFinite(y1)) continue;
    const uKey = gatherUnitKeyOf(linId, e.hostLinId, rootId);
    registerUnit(uKey, linId, e.hostLinId ?? rootId, y0, y1);
    if (e.hostLinId != null && e.hostLinId !== rootId) {
      const hostKey = String(e.hostLinId);
      drawerHostOfUnit.set(uKey, hostKey);
      if (!drawerChildrenByHost.has(hostKey)) drawerChildrenByHost.set(hostKey, new Set());
      drawerChildrenByHost.get(hostKey).add(uKey);
      const prevD = drawerItemBoundsByUnit.get(uKey);
      if (!prevD) drawerItemBoundsByUnit.set(uKey, { y0, y1 });
      else {
        prevD.y0 = Math.min(prevD.y0, y0);
        prevD.y1 = Math.max(prevD.y1, y1);
      }
    }
  }

  /** 根据 (lineageId, yHint) 精确定位双隶属重影中的对应视觉实例 unitKey。 */
  const resolveUnitKey = (linId, yHint) => {
    const cands = unitsByLin.get(linId);
    if (!cands?.length) return null;
    if (cands.length === 1 || !Number.isFinite(yHint)) return cands[0];
    let best = cands[0];
    let bestDist = Infinity;
    for (const uk of cands) {
      const b = boundsByUnit.get(uk);
      const dist = yHint < b.y0 ? (b.y0 - yHint) : yHint > b.y1 ? (yHint - b.y1) : Math.abs((b.y0 + b.y1) / 2 - yHint) * 0.01;
      if (dist < bestDist) {
        bestDist = dist;
        best = uk;
      }
    }
    return best;
  };

  // 2) 建立关联邻接表：vlinkAdj（竖向直线连接）与 ribbonAdj（流带连接）
  const vlinkAdj = new Map();
  const ribbonAdj = new Map();
  const addAdj = (map, a, b) => {
    if (!a || !b || a === b) return;
    if (!map.has(a)) map.set(a, new Set());
    if (!map.has(b)) map.set(b, new Set());
    map.get(a).add(b);
    map.get(b).add(a);
  };

  for (const vb of vbundles) {
    const unitSet = new Set();
    for (const d of vb.dots || []) {
      if (d.lineageId == null) continue;
      const uk = resolveUnitKey(d.lineageId, d.y);
      if (uk) unitSet.add(uk);
    }
    for (const a of vb.arrows || []) {
      if (a.lineageId == null) continue;
      const uk = resolveUnitKey(a.lineageId, a.y);
      if (uk) unitSet.add(uk);
    }
    // 兜底：若某些束仅记录 lineages
    if (unitSet.size < 2) {
      for (const lid of vb.lineages || []) {
        const uk = resolveUnitKey(lid, vb.labelY);
        if (uk) unitSet.add(uk);
      }
    }
    const arr = [...unitSet];
    for (let i = 0; i < arr.length; i += 1) {
      for (let j = i + 1; j < arr.length; j += 1) addAdj(vlinkAdj, arr[i], arr[j]);
    }
  }

  const solidRibbonPairs = [];
  for (const rb of ribbons) {
    if (rb.kind === "reorg_bundle" && Array.isArray(rb.group)) {
      const members = new Set();
      for (const tr of rb.group) {
        const sk = tr.source != null ? String(tr.source) : null;
        const tk = tr.target != null ? String(tr.target) : null;
        if (sk && boundsByUnit.has(sk)) members.add(sk);
        if (tk && boundsByUnit.has(tk)) members.add(tk);
      }
      const arr = [...members];
      for (let i = 0; i < arr.length; i += 1) {
        for (let j = i + 1; j < arr.length; j += 1) addAdj(ribbonAdj, arr[i], arr[j]);
      }
      continue;
    }
    const sk = rb.tr?.source != null ? String(rb.tr.source) : null;
    const tk = rb.tr?.target != null ? String(rb.tr.target) : null;
    if (sk && tk && sk !== tk && boundsByUnit.has(sk) && boundsByUnit.has(tk)) {
      addAdj(ribbonAdj, sk, tk);
      if (rb.kind === "port_flow" || rb.kind === "merge_fusion" || rb.kind === "split_fusion") {
        solidRibbonPairs.push([sk, tk]);
      }
    }
  }

  // 3) 并查集构造严格不重叠的顶层原子块 blocks
  const allUnits = [...boundsByUnit.keys()];
  const parent = new Map(allUnits.map((u) => [u, u]));
  const find = (x) => {
    let cur = x;
    while (parent.get(cur) !== cur) {
      parent.set(cur, parent.get(parent.get(cur)));
      cur = parent.get(cur);
    }
    return cur;
  };
  const unite = (a, b) => {
    if (!parent.has(a) || !parent.has(b)) return;
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  // 3a) 打开的二级抽屉与其内部子司始终属同一原子块
  for (const [hostKey, kids] of drawerChildrenByHost) {
    for (const kid of kids) unite(hostKey, kid);
  }
  // 3b) 同组实心 Port-Flow 流带相连的条带（如粮料院 3 行、八作司 3 行）合并为原子块
  for (const [sk, tk] of solidRibbonPairs) unite(sk, tk);
  // 3c) 任意纵向重叠的条带（同行多段如 盐铁户部勾院/三司勾院/三司都勾院、或户部+左计司）合并为原子块
  const buildBlockList = () => {
    const byRep = new Map();
    for (const uk of allUnits) {
      const rep = find(uk);
      const b = boundsByUnit.get(uk);
      if (!byRep.has(rep)) byRep.set(rep, { rep, y0: b.y0, y1: b.y1, units: new Set([uk]) });
      else {
        const blk = byRep.get(rep);
        blk.y0 = Math.min(blk.y0, b.y0);
        blk.y1 = Math.max(blk.y1, b.y1);
        blk.units.add(uk);
      }
    }
    return [...byRep.values()].sort((a, b) => a.y0 - b.y0 || a.y1 - b.y1);
  };

  let blocks = buildBlockList();
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < blocks.length - 1; i += 1) {
      if (blocks[i].y1 > blocks[i + 1].y0 + 0.5) {
        unite(blocks[i].rep, blocks[i + 1].rep);
        merged = true;
      }
    }
    if (merged) blocks = buildBlockList();
  }

  const blockIndexByUnit = new Map();
  blocks.forEach((blk, idx) => {
    for (const uk of blk.units) blockIndexByUnit.set(uk, idx);
  });

  // 为每个原子块记录槽步高 spanH（末块沿用前邻间距），保证任意连续区间内块重排总高度严格守恒、零碰撞
  const lastBlockGap = blocks.length >= 2
    ? Math.max(4, Math.min(14, blocks.at(-1).y0 - blocks.at(-2).y1))
    : 6;
  const spanH = blocks.map((blk, i) => (
    i + 1 < blocks.length ? (blocks[i + 1].y0 - blk.y0) : (blk.y1 - blk.y0 + lastBlockGap)
  ));

  return {
    rootId,
    blocks,
    spanH,
    blockIndexByUnit,
    boundsByUnit,
    unitsByLin,
    drawerChildrenByHost,
    drawerHostOfUnit,
    drawerItemBoundsByUnit,
    vlinkAdj,
    ribbonAdj,
    resolveUnitKey,
  };
}

function buildDrawerRows(model, hostKey) {
  const kids = [...(model.drawerChildrenByHost.get(hostKey) || [])]
    .filter((uk) => model.drawerItemBoundsByUnit.has(uk))
    .sort((a, b) => model.drawerItemBoundsByUnit.get(a).y0 - model.drawerItemBoundsByUnit.get(b).y0);
  const rows = [];
  for (const uk of kids) {
    const b = model.drawerItemBoundsByUnit.get(uk);
    const lastRow = rows[rows.length - 1];
    if (lastRow && lastRow.y1 > b.y0 + 0.5) {
      lastRow.y1 = Math.max(lastRow.y1, b.y1);
      lastRow.units.push(uk);
    } else {
      rows.push({ y0: b.y0, y1: b.y1, units: [uk] });
    }
  }
  const lastRowGap = rows.length >= 2
    ? Math.max(2, Math.min(12, rows.at(-1).y0 - rows.at(-2).y1))
    : 4;
  const dSpan = rows.map((r, i) => (i + 1 < rows.length ? (rows[i + 1].y0 - r.y0) : (r.y1 - r.y0 + lastRowGap)));
  return { rows, dSpan };
}

/**
 * 计算悬停在某视觉实例时的关联高亮集合与纵向拉近位移表 shiftByUnit。
 * 规则：当前悬停块永远 dy = 0（不逃离鼠标），仅滑移与其通过竖向连线相连的远距块紧邻靠拢，
 * 并将非锚点展开抽屉内的关联子司贴靠至面向锚点的一端。
 * @param {object} model buildHoverGatherModel 返回值
 * @param {string|number} hoveredUnitOrLin 视觉实例 unitKey 或谱系 ID
 */
export function computeHoverGather(model, hoveredUnitOrLin) {
  if (!model || hoveredUnitOrLin == null) return null;
  const uKey = typeof hoveredUnitOrLin === "string" && model.boundsByUnit.has(hoveredUnitOrLin)
    ? hoveredUnitOrLin
    : model.resolveUnitKey(Number(hoveredUnitOrLin), NaN);
  if (!uKey || !model.boundsByUnit.has(uKey)) return null;

  // 已展开的二级抽屉背景容器自身不触发拉近与淡化（避免鼠标掠过抽屉内部 4px 行距时误淡化全部子司）
  if (model.drawerChildrenByHost.has(uKey)) return null;

  const anchorIdx = model.blockIndexByUnit.get(uKey);
  if (anchorIdx == null) return null;

  const vPeers = new Set([uKey]);
  for (const nb of model.vlinkAdj.get(uKey) || []) vPeers.add(nb);

  const rPeers = new Set([uKey]);
  const q = [uKey];
  while (q.length) {
    const cur = q.shift();
    for (const nb of model.ribbonAdj.get(cur) || []) {
      if (!rPeers.has(nb)) {
        rPeers.add(nb);
        q.push(nb);
      }
    }
  }

  const allRelated = new Set([...vPeers, ...rPeers]);
  if (allRelated.size < 2) return null;

  const { blocks, spanH } = model;
  const blockDy = new Map();
  const shiftByUnit = new Map();

  // 1) 顶层原子块重排：仅当存在跨越至少 1 个无关中间块的竖向连线时才触发滑移
  const relBelow = [];
  const relAbove = [];
  for (const peerKey of vPeers) {
    const idx = model.blockIndexByUnit.get(peerKey);
    if (idx == null || idx === anchorIdx) continue;
    if (idx > anchorIdx && !relBelow.includes(idx)) relBelow.push(idx);
    if (idx < anchorIdx && !relAbove.includes(idx)) relAbove.push(idx);
  }
  relBelow.sort((a, b) => a - b);
  relAbove.sort((a, b) => a - b);

  if (relBelow.length) {
    const last = relBelow[relBelow.length - 1];
    const relSet = new Set(relBelow);
    const hasIntervening = relBelow.some((idx, i) => idx !== anchorIdx + 1 + i);
    if (hasIntervening) {
      const order = [...relBelow];
      for (let i = anchorIdx + 1; i <= last; i += 1) {
        if (!relSet.has(i)) order.push(i);
      }
      let cursorY = blocks[anchorIdx + 1].y0;
      for (const idx of order) {
        const dy = cursorY - blocks[idx].y0;
        if (Math.abs(dy) > 0.5) {
          blockDy.set(idx, dy);
          for (const uk of blocks[idx].units) shiftByUnit.set(uk, dy);
        }
        cursorY += spanH[idx];
      }
    }
  }

  if (relAbove.length) {
    const first = relAbove[0];
    const relSet = new Set(relAbove);
    const hasIntervening = relAbove.some((idx, i) => idx !== anchorIdx - relAbove.length + i);
    if (hasIntervening) {
      const order = [];
      for (let i = first; i < anchorIdx; i += 1) {
        if (!relSet.has(i)) order.push(i);
      }
      for (const idx of relAbove) order.push(idx);
      let cursorY = blocks[first].y0;
      for (const idx of order) {
        const dy = cursorY - blocks[idx].y0;
        if (Math.abs(dy) > 0.5) {
          blockDy.set(idx, dy);
          for (const uk of blocks[idx].units) shiftByUnit.set(uk, dy);
        }
        cursorY += spanH[idx];
      }
    }
  }

  // 2a) 若悬停条带在展开抽屉内部，且同抽屉内还有其他竖向关联子司，保持悬停行 dy = 0 并将同抽屉关联子司拉近贴合
  const anchorDrawerHost = model.drawerHostOfUnit.get(uKey) || null;
  if (anchorDrawerHost) {
    const { rows, dSpan } = buildDrawerRows(model, anchorDrawerHost);
    const rowIdxOf = (uk) => rows.findIndex((r) => r.units.includes(uk));
    const dAnchor = rowIdxOf(uKey);
    if (dAnchor >= 0 && rows.length >= 3) {
      const dBelow = [...new Set([...vPeers].map(rowIdxOf).filter((i) => i > dAnchor))].sort((a, b) => a - b);
      const dAbove = [...new Set([...vPeers].map(rowIdxOf).filter((i) => i >= 0 && i < dAnchor))].sort((a, b) => a - b);
      if (dBelow.length && dBelow.some((idx, i) => idx !== dAnchor + 1 + i)) {
        const last = dBelow[dBelow.length - 1];
        const relSet = new Set(dBelow);
        const order = [...dBelow];
        for (let i = dAnchor + 1; i <= last; i += 1) if (!relSet.has(i)) order.push(i);
        let cy = rows[dAnchor + 1].y0;
        for (const idx of order) {
          const dy = cy - rows[idx].y0;
          if (Math.abs(dy) > 0.5) for (const uk of rows[idx].units) shiftByUnit.set(uk, dy);
          cy += dSpan[idx];
        }
      }
      if (dAbove.length && dAbove.some((idx, i) => idx !== dAnchor - dAbove.length + i)) {
        const first = dAbove[0];
        const relSet = new Set(dAbove);
        const order = [];
        for (let i = first; i < dAnchor; i += 1) if (!relSet.has(i)) order.push(i);
        for (const idx of dAbove) order.push(idx);
        let cy = rows[first].y0;
        for (const idx of order) {
          const dy = cy - rows[idx].y0;
          if (Math.abs(dy) > 0.5) for (const uk of rows[idx].units) shiftByUnit.set(uk, dy);
          cy += dSpan[idx];
        }
      }
    }
  }

  // 2b) 非锚点展开抽屉（如悬停「三司都勾院」时的「户部」抽屉，或悬停「户部勾院」时的「盐铁部」抽屉）：
  //     把该抽屉内与悬停相连的子司滑贴至面向锚点的一端（抽屉在上方则贴底，抽屉在下方则贴顶），最大限度缩短连线
  for (const [hostKey] of model.drawerChildrenByHost) {
    const hIdx = model.blockIndexByUnit.get(hostKey);
    if (hIdx == null || hIdx === anchorIdx) continue;
    const { rows, dSpan } = buildDrawerRows(model, hostKey);
    if (rows.length < 2) continue;
    const hitRowIdxs = [];
    rows.forEach((r, i) => {
      if (r.units.some((uk) => vPeers.has(uk))) hitRowIdxs.push(i);
    });
    if (!hitRowIdxs.length || hitRowIdxs.length === rows.length) continue;
    const hitSet = new Set(hitRowIdxs);
    const pushToBottom = hIdx < anchorIdx;
    const nonHits = [];
    for (let i = 0; i < rows.length; i += 1) if (!hitSet.has(i)) nonHits.push(i);
    const order = pushToBottom ? [...nonHits, ...hitRowIdxs] : [...hitRowIdxs, ...nonHits];
    const baseBlockDy = blockDy.get(hIdx) || 0;
    let cy = rows[0].y0;
    for (const idx of order) {
      const innerDy = cy - rows[idx].y0;
      const totalDy = baseBlockDy + innerDy;
      for (const uk of rows[idx].units) {
        if (Math.abs(totalDy) > 0.5) shiftByUnit.set(uk, totalDy);
        else shiftByUnit.delete(uk);
      }
      cy += dSpan[idx];
    }
  }

  // 3) 包含在已展开抽屉中的高亮子司，其抽屉外框本身保持清晰不暗淡
  const relatedContainers = new Set();
  for (const uk of allRelated) {
    const h = model.drawerHostOfUnit.get(uk);
    if (h) relatedContainers.add(h);
  }

  // 若画布中所有实例都属于同一连通组且无位移（如小型单体聚焦详图），不触发无意义的全局暗淡
  if (shiftByUnit.size === 0 && allRelated.size >= model.boundsByUnit.size) return null;

  return {
    hoveredUnitKey: uKey,
    hoveredLinId: model.boundsByUnit.get(uKey)?.linId ?? null,
    vlinkPeers: vPeers,
    relatedUnits: allRelated,
    relatedContainers,
    shiftByUnit,
    hasMotion: shiftByUnit.size > 0,
  };
}
