// 治所是官员的办公处所（如“三司使厅：三司使治所名”），不是下设机构，
// 层级视图中不作为下级机构展示。识别依据是抽取时时间点的 attr_category
// 含“治所”；该字段是模型自由填写的文本，没有固定取值，写法可能变化。
const SEAT_CATEGORY_PATTERN = /治所/;

export function governanceSeatEntityIds(timepointsByEntity = {}) {
  const ids = new Set();
  for (const [entityId, timepoints] of Object.entries(timepointsByEntity || {})) {
    if ((timepoints || []).some((timepoint) => SEAT_CATEGORY_PATTERN.test(timepoint?.attr_category || ""))) {
      ids.add(Number(entityId));
    }
  }
  return ids;
}

export function hierarchyEdgesWithoutSeats(edges, seatEntityIds) {
  if (!seatEntityIds?.size) return edges || [];
  return (edges || []).filter((edge) => (
    !seatEntityIds.has(edge.parent) && !seatEntityIds.has(edge.child)
  ));
}
