/**
 * 机构沿革图同族横向泳道行复用判定工具：在不发生时间区间碰撞与跨期连接遮挡的前提下紧凑复用同一水平行。
 */
// Row reuse is geometric, not a historical relationship. Check it at every
// relationship boundary; an empty former family row remains reusable.
/**
 * 判断单条后继机构链能否无冲突地排入指定的既有泳道行。
 * @param {Array<object>} rows 当前已分配的泳道行列表
 * @param {number} rowIndex 候选行索引
 * @param {object} incomingChain 待放入的机构存续链
 * @returns {boolean} 是否可安全复用该行
 */
export function canReuseFamilyRow(rows, rowIndex, incomingChain) {
  return canPlaceFamilyBlock(rows, rowIndex, [incomingChain]);
}

/**
 * 判断一组连续机构链块能否整体放入起始于 `rowIndex` 的各行而不与既有区间重叠。
 * @param {Array<object>} rows 已分配的泳道行列表
 * @param {number} rowIndex 起始目标行索引
 * @param {Array<object>} block 待放置的机构链块数组
 * @returns {boolean} 是否可无重叠放置
 */
export function canPlaceFamilyBlock(rows, rowIndex, block) {
  if (!Number.isInteger(rowIndex) || rowIndex < 0 || rowIndex > rows.length) return false;
  if (!block.length) return true;
  const placed = rows.map(row => [...(row.chains || [])]);
  if (rowIndex === placed.length) placed.push([]);
  placed[rowIndex].push(block[0]);
  placed.splice(rowIndex + 1, 0, ...block.slice(1).map(chain => [chain]));
  const entries = placed.flatMap((chains, row) => chains.flatMap(chain => chain.map(org => ({ org, row }))));
  const incomingSpans = block.flatMap(chain => chain.flatMap(org => org.intervals || []));
  const cuts = [...new Set(entries.flatMap(({ org }) => (org.intervals || [])
    .filter(span => Number.isFinite(span.start) && Number.isFinite(span.end) && span.end > span.start)
    .flatMap(span => [span.start, span.end])))].sort((a, b) => a - b);
  for (let i = 0; i + 1 < cuts.length; i++) {
    const moment = cuts[i];
    // Inserting inactive rows preserves the relative order of all old rows.
    // Only times with a new occupant can introduce a new enclosure conflict.
    if (!incomingSpans.some(span => span.start <= moment && moment < span.end)) continue;
    const active = entries.filter(({ org }) => (org.intervals || [])
      .some(span => span.start <= moment && moment < span.end));
    const visible = new Set(active.map(({ org }) => org.id));
    const children = new Map();
    for (const { org } of active) for (const span of org.intervals || []) {
      if (!(span.start <= moment && moment < span.end)) continue;
      for (const parent of span.parents || []) {
        if (!visible.has(parent) || parent === org.id) continue;
        if (!children.has(parent)) children.set(parent, new Set());
        children.get(parent).add(org.id);
      }
    }
    for (const parent of active) {
      if (!children.has(parent.org.id)) continue;
      const family = new Set([parent.org.id]);
      const queue = [parent.org.id];
      for (let cursor = 0; cursor < queue.length; cursor++) {
        for (const child of children.get(queue[cursor]) || []) {
          if (family.has(child)) continue;
          family.add(child); queue.push(child);
        }
      }
      const bottom = Math.max(parent.row, ...active.filter(entry => family.has(entry.org.id)).map(entry => entry.row));
      if (active.some(entry => entry.row > parent.row && entry.row <= bottom && !family.has(entry.org.id))) return false;
    }
  }
  return true;
}
