// 时间线同一年内的先后：先看库中时间链（prev_id / succ_id）的先后，再看解析出的 sort_order。
// “开宝八年后不久”只解析到年份（sort_order 小于“开宝八年十一月十日”），但链上它在“始置”之后。
// 时间链只用来定同年内的先后，不改变跨年的排序（有的链与年份并不一致）；且只在一条的时间比另一条粗、
// 日期本身分不出先后时才用（只到年对上具体月日，或只到月对上同月某日）。两条都精确到不同月日时以日期为准。
// sort_order 编码：年 × 100000 + 月 × 200 + 日（月日缺省为 0）。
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
