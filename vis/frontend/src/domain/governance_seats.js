/**
 * 治所/驻地属性识别与过滤工具：区分机构地理驻地与上下级隶属关系（地点相同不等于行政隶属）。
 */
// 治所是官员的办公处所（如“三司使厅：三司使治所名”），不是下设机构，
// 层级视图中不作为下级机构展示。识别依据是抽取时时间点的 attr_category
// 含“治所”；该字段是模型自由填写的文本，没有固定取值，写法可能变化。
const SEAT_CATEGORY_PATTERN = /治所/;

/**
 * 识别时间点属性类别标注为治所/驻地的实体 ID 集合。
 * @param {Record<string, Array<object>>} [timepointsByEntity={}] 按实体分组的时间点映射
 * @returns {Set<number>} 治所类实体 ID 集合
 */
export function governanceSeatEntityIds(timepointsByEntity = {}) {
  const ids = new Set();
  for (const [entityId, timepoints] of Object.entries(timepointsByEntity || {})) {
    if ((timepoints || []).some((timepoint) => SEAT_CATEGORY_PATTERN.test(timepoint?.attr_category || ""))) {
      ids.add(Number(entityId));
    }
  }
  return ids;
}

/**
 * 从机构上下级边列表中剔除两端涉及治所实体的非行政隶属边。
 * @param {Array<object>} edges 原始层级边数组
 * @param {Set<number>} seatEntityIds 治所实体 ID 集合
 * @returns {Array<object>} 过滤后的纯行政层级边数组
 */
export function hierarchyEdgesWithoutSeats(edges, seatEntityIds) {
  if (!seatEntityIds?.size) return edges || [];
  return (edges || []).filter((edge) => (
    !seatEntityIds.has(edge.parent) && !seatEntityIds.has(edge.child)
  ));
}
