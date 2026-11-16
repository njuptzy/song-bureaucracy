/**
 * 宋代时间域（960–1279）数据裁剪过滤器：分离宋前背景时间点并剔除纯非宋代实体与失效关系。
 */
const SONG_START = 960;
const SONG_END = 1279;

/**
 * 判断单段关系时期是否与宋代年份区间 `[960, 1279]` 存在交集。
 * @param {{ start?: number, end?: number }|null} period 时期对象
 * @returns {boolean} 是否触及宋代范围
 */
function periodTouchesSong(period) {
  return period?.start <= SONG_END && (period.end ?? period.start) >= SONG_START;
}

/**
 * 将原始数据集裁剪为宋代有效实体、时间点、宋前背景桶及有效关系边集合。
 * @param {object} data 原始全量核心数据
 * @returns {object} 裁剪为宋代研究范围的数据集副本
 */
export function filterSongData(data) {
  const timepoints = {};
  const preSongTimepoints = {};
  const visibleTimepointIds = new Set();
  const visibleEntityIds = new Set();
  for (const [entityId, items] of Object.entries(data.timepoints || {})) {
    const visible = items.filter((item) => item.time_type !== "pre_song");
    preSongTimepoints[entityId] = items.filter((item) => item.time_type === "pre_song");
    timepoints[entityId] = visible;
    if (visible.length) visibleEntityIds.add(Number(entityId));
    visible.forEach((item) => visibleTimepointIds.add(item.id));
  }

  const filterEdges = (edges, endpointIds) => (edges || []).flatMap((edge) => {
    const states = (edge.states || []).filter((state) => (
      visibleTimepointIds.has(state.subject_timepoint_id)
      || visibleTimepointIds.has(state.object_timepoint_id)
    ));
    if (!states.length && !(edge.periods || []).some(periodTouchesSong)) return [];
    endpointIds(edge).forEach((id) => visibleEntityIds.add(id));
    return [{ ...edge, states }];
  });

  const hierarchyEdges = filterEdges(data.hierarchyEdges, (edge) => [edge.parent, edge.child]);
  const staffEdges = filterEdges(data.staffEdges, (edge) => [edge.org, edge.official]);
  const evolutionEdges = filterEdges(data.evolutionEdges, (edge) => [edge.source, edge.target]);
  const changeRelations = (data.changeRelations || []).flatMap((relation) => {
    const sourceVisible = visibleTimepointIds.has(relation.source_timepoint_id);
    const targetVisible = visibleTimepointIds.has(relation.target_timepoint_id);
    if (!sourceVisible && !targetVisible) return [];
    if (relation.source != null) visibleEntityIds.add(relation.source);
    if (relation.target != null) visibleEntityIds.add(relation.target);
    return [{
      ...relation,
      source_time_visible: sourceVisible,
      target_time_visible: targetVisible,
    }];
  });
  const collectiveInstanceEdges = filterEdges(
    data.collectiveInstanceEdges,
    (edge) => [edge.collective, edge.instance],
  );

  return {
    ...data,
    entities: (data.entities || []).filter((entity) => visibleEntityIds.has(entity.id)),
    timepoints,
    preSongTimepoints,
    hierarchyEdges,
    staffEdges,
    evolutionEdges,
    changeRelations,
    collectiveInstanceEdges,
  };
}
