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

import { gatherUnitKeyOf, ribbonEdges, ribbonUnits } from "./flow_geometry.js";
export { gatherUnitKeyOf };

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

  // 模型与渲染共同消费已定位的实例，旧几何没有宿主键时才按坐标回查。
  const bundleUnits = new Map();
  const endpointKey = (p) => p.unitKey ?? (p.lineageId == null ? null : resolveUnitKey(p.lineageId, p.y));
  for (const vb of vbundles) {
    const dotUnits = (vb.dots || []).map(endpointKey);
    const arrowUnits = (vb.arrows || []).map(endpointKey);
    const allUnits = new Set([...dotUnits, ...arrowUnits].filter(Boolean));
    if (!allUnits.size) {
      for (const id of vb.lineages || []) {
        const key = resolveUnitKey(id, vb.labelY);
        if (key) allUnits.add(key);
      }
    }
    bundleUnits.set(vb, { dotUnits, arrowUnits, allUnits });
    if (vb.members?.length) {
      for (const tr of vb.members) {
        addAdj(vlinkAdj, tr.sourceUnitKey ?? resolveUnitKey(tr.source, vb.labelY),
          tr.targetUnitKey ?? resolveUnitKey(tr.target, vb.labelY));
      }
    } else {
      // 共用外部端点的合、分束没有画出主体，按同一事件的参与者关联。
      const arr = [...allUnits];
      for (let i = 0; i < arr.length; i += 1) {
        for (let j = i + 1; j < arr.length; j += 1) addAdj(vlinkAdj, arr[i], arr[j]);
      }
    }
  }

  // 关系按实际承继对计算；共享轮廓的几何约束与有据关系分开。
  const solidRibbonGroups = [];
  for (const rb of ribbons) {
    for (const { source, target } of ribbonEdges(rb)) {
      const a = String(source), b = String(target);
      if (boundsByUnit.has(a) && boundsByUnit.has(b)) addAdj(ribbonAdj, a, b);
    }
    if (["port_flow", "merge_fusion", "split_fusion", "reorg_bundle"].includes(rb.kind)) {
      solidRibbonGroups.push(ribbonUnits(rb).filter(key => boundsByUnit.has(key)));
    }
  }
  // 补齐同层已绘但未生成流带的直接演变边（如南/北作坊同刻分置），确保相关变化机构始终同步高亮
  for (const tr of tm?.transitions || []) {
    if (tr.source == null || tr.target == null || tr.source === tr.target) continue;
    const a = String(tr.source), b = String(tr.target);
    if (boundsByUnit.has(a) && boundsByUnit.has(b)) addAdj(ribbonAdj, a, b);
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
  for (const [first, ...rest] of solidRibbonGroups) {
    for (const key of rest) unite(first, key);
  }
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

  const standaloneUnits = new Set();
  for (const cell of ctx?.broadChipBlock?.cells || []) {
    const linId = cell?.item?.lineageId;
    if (linId != null) standaloneUnits.add(String(linId));
  }

  return {
    rootId,
    blocks,
    bundleUnits,
    blockIndexByUnit,
    boundsByUnit,
    standaloneUnits,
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
  return rows;
}

// 在锚点两侧分别稳定分区。空隙属于原位置，行高跟随内容，不补末行间距。
// anchor=-1 / rows.length 分别表示来自抽屉上方 / 下方的外部锚点。
function gatherRows(rows, anchor, peers, shifts, baseDy = 0) {
  function pack(start, end, peersFirst) {
    if (end - start < 2) return;
    const hits = [], others = [];
    for (let i = start; i < end; i++) {
      const row = rows[i];
      ([...row.units].some(key => peers.has(key)) ? hits : others).push(row);
    }
    if (!hits.length || !others.length) return;
    const order = peersFirst ? [...hits, ...others] : [...others, ...hits];
    let y = rows[start].y0;
    for (let i = start; i < end; i++) {
      const row = order[i - start];
      const dy = baseDy + y - row.y0;
      for (const key of row.units) {
        if (Math.abs(dy) > 1e-6) shifts.set(key, dy);
        else shifts.delete(key);
      }
      y += row.y1 - row.y0;
      if (i + 1 < end) y += rows[i + 1].y0 - rows[i].y1;
    }
  }
  pack(0, anchor, false);
  pack(anchor + 1, rows.length, true);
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
  if (typeof hoveredUnitOrLin === "string" && model.standaloneUnits?.has(hoveredUnitOrLin)) {
    return {
      hoveredUnitKey: hoveredUnitOrLin,
      hoveredLinId: Number(hoveredUnitOrLin),
      vlinkPeers: new Set([hoveredUnitOrLin]),
      relatedUnits: new Set([hoveredUnitOrLin]),
      relatedContainers: new Set(),
      shiftByUnit: new Map(),
      hasMotion: false,
    };
  }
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

  // 悬停任意非容器机构统一生效：始终高亮本机构及其所有直接关联变化的机构，并柔化其余无关机构
  const allRelated = new Set([...vPeers, ...(model.ribbonAdj.get(uKey) || [])]);

  const shiftByUnit = new Map();
  gatherRows(model.blocks, anchorIdx, vPeers, shiftByUnit);
  for (const [hostKey, children] of model.drawerChildrenByHost) {
    const hIdx = model.blockIndexByUnit.get(hostKey);
    if (hIdx == null || ![...children].some(key => vPeers.has(key))) continue;
    const rows = buildDrawerRows(model, hostKey);
    let anchor = hIdx < anchorIdx ? rows.length : -1;
    if (hIdx === anchorIdx) {
      anchor = rows.findIndex(row => row.units.includes(uKey));
      if (anchor < 0) continue;
    }
    gatherRows(rows, anchor, vPeers, shiftByUnit, shiftByUnit.get(hostKey) || 0);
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
