/**
 * 同一年份内多条时间线事件的先后排序工具：综合 `prev_id` 显式链序、月日粒度覆盖与 `sort_order`。
 */
// 时间线同一年内的先后：先看库中时间链（prev_id / succ_id）的先后，再看解析出的 sort_order。
// “开宝八年后不久”只解析到年份（sort_order 小于“开宝八年十一月十日”），但链上它在“始置”之后。
// 时间链只用来定同年内的先后，不改变跨年的排序（有的链与年份并不一致）；且只在一条的时间比另一条粗、
// 日期本身分不出先后时才用（只到年对上具体月日，或只到月对上同月某日）。两条都精确到不同月日时以日期为准。
// sort_order 编码：年 × 100000 + 月 × 200 + 日（月日缺省为 0）。
/**
 * 判断粗粒度编码序号（如仅记年或仅记月）是否包含另一个同年月更细粒度序号。
 * @param {number|null} coarse 粗粒度排序码
 * @param {number|null} fine 细粒度排序码
 * @returns {boolean} 是否构成包含覆盖关系
 */
function coarseCovers(coarse, fine) {
  if (coarse == null || fine == null) return false;
  const year = (value) => Math.floor(value / 100000);
  const rest = (value) => value % 100000;
  if (year(coarse) !== year(fine)) return false;
  if (rest(coarse) === 0) return true;
  const month = (value) => Math.floor(rest(value) / 200);
  const day = (value) => rest(value) % 200;
  return day(coarse) === 0 && month(coarse) === month(fine);
}
/**
 * 遍历同一实体的 `prev_id` 链表生成各时间点的链内先后位置索引。
 * @param {Array<object>} [points=[]] 时间点列表
 * @returns {Map<number, { chain: number, index: number }>} 时间点 ID 到链序号位置的映射
 */
export function timelineChainPositions(points = []) {
  const byId = new Map(points.map((point) => [point.id, point]));
  const positions = new Map();
  for (const head of points.filter((point) => point.prev_id == null || !byId.has(point.prev_id))) {
    let current = head;
    let index = 0;
    const seen = new Set();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      if (!positions.has(current.id)) positions.set(current.id, { head: head.id, index });
      index += 1;
      current = byId.get(current.succ_id);
    }
  }
  return positions;
}

/**
 * 对两条时间线事件按年份、同链拓扑顺序、细粒度月日及主键做稳定排序比较。
 * @param {object} a 事件 A
 * @param {object} b 事件 B
 * @param {Map<number, object>} positions `timelineChainPositions` 生成的链位置映射
 * @returns {number} 比较差值
 */
export function compareTimelineEvents(a, b, positions) {
  const yearDiff = (a.year ?? Infinity) - (b.year ?? Infinity);
  if (yearDiff) return yearDiff;
  const pa = positions.get(a.item?.id ?? a.id);
  const pb = positions.get(b.item?.id ?? b.id);
  const sa = a.item?.sort_order, sb = b.item?.sort_order;
  const datesUndecided = sa === sb || coarseCovers(sa, sb) || coarseCovers(sb, sa);
  if (datesUndecided && pa && pb && pa.head === pb.head && pa.index !== pb.index) return pa.index - pb.index;
  return (a.item?.sort_order ?? 0) - (b.item?.sort_order ?? 0);
}
