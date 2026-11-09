import { timepointMoment } from './snapshot.js';

function effectiveTimePrecision(edge, points, relations) {
  const lookup = id => points.get(id) ?? points.get(Number(id)) ?? points.get(String(id));
  let ids = [edge?.subject_timepoint_id, edge?.object_timepoint_id];
  let momentOf = timepointMoment;
  if (edge?.viaCollective != null) {
    // 与统称展开一致：上级→统称两端和实例端参与计算，成员关系的统称端不参与。
    const sourceId = edge.sourceRelationIds?.[0];
    const source = relations.get(String(sourceId)) ?? relations.get(sourceId);
    if (!source) return 'unknown';
    ids = [source.subject_id, source.object_id, edge.object_timepoint_id];
    momentOf = row => row?.year_start;
  }
  const contributors = ids.filter(id => id != null).map(lookup)
    .filter(row => row && ['exact', 'range', 'bounded'].includes(row.time_type))
    .map(row => ({ row, moment: momentOf(row) })).filter(item => Number.isFinite(item.moment));
  const effective = edge?.effective_moment ?? edge?.effective_year;
  const target = Number.isFinite(effective) ? effective : Math.max(...contributors.map(item => item.moment));
  const controlling = contributors.filter(item => item.moment === target);
  if (!controlling.length) return 'unknown';
  if (controlling.some(({ row }) => row.time_type === 'bounded')) return 'bounded';
  if (controlling.some(({ row }) => row.time_type === 'range' && row.year_end !== row.year_start)) return 'range';
  return 'exact';
}

// 使用本年截面选中的关系状态，不用聚合边其他年代的 periods 给本年贴标签。
export function hierarchyTimeEncoding(edge, points, relations = new Map(), entities = new Map()) {
  const ids = new Set([edge?.subject_timepoint_id, edge?.object_timepoint_id].filter(id => id != null));
  let missingSource = false;
  // 统称展开还依赖中间来源的时间，不能只看派生边的新两端。
  for (const id of edge?.sourceRelationIds || []) {
    const relation = relations.get(String(id));
    if (!relation) missingSource = true;
    for (const key of ['subject_id', 'object_id']) if (relation?.[key] != null) ids.add(relation[key]);
  }
  const rows = [...ids].map(id => points.get(id) ?? points.get(Number(id)) ?? points.get(String(id)));
  const types = rows.map(row => row?.time_type);
  const bounded = types.includes('bounded');
  const incomplete = missingSource || !rows.length || types.some(type => !['exact', 'range', 'bounded'].includes(type));
  const label = bounded ? '含模糊纪年' : types.includes('range') ? '含区间纪年' : incomplete ? '纪年依据不完整' : '纪年明确';
  const endpoints = [
    { id: edge?.subject_timepoint_id, entityId: edge?.carriedFrom ?? edge?.parent, role: '上级端' },
    { id: edge?.object_timepoint_id, entityId: edge?.child, role: '下级端' },
  ].filter(endpoint => endpoint.id != null).map(endpoint => {
    const row = points.get(endpoint.id) ?? points.get(Number(endpoint.id)) ?? points.get(String(endpoint.id));
    const ownerId = row?.entity_id ?? endpoint.entityId;
    const entity = entities.get(ownerId) ?? entities.get(Number(ownerId)) ?? entities.get(String(ownerId));
    return { row, owner: entity?.title ? `“${entity.title}”的` : `${endpoint.role}的` };
  });
  const endpointRows = endpoints.map(endpoint => endpoint.row);
  const calculable = row => ['exact', 'range', 'bounded'].includes(row?.time_type) && Number.isFinite(row?.year_start);
  const yearOf = row => row.time_type === 'bounded' ? (row.year_end ?? row.year_start) : row.year_start;
  const inputs = endpoints.map(({ row, owner }) => {
    if (!row) return `${owner}时间记录未加载`;
    const raw = `${owner}“${row.time || '纪年未载'}”`;
    if (!calculable(row)) return `${raw}未定年，不参与计算`;
    const year = yearOf(row);
    if (row.time_type === 'bounded') {
      return row.year_end != null && row.year_end !== row.year_start
        ? `${raw}按${row.year_start}—${row.year_end}年解析，取上界${year}年`
        : `${raw}按规则取${year}年`;
    }
    return row.time_type === 'range' && row.year_end !== row.year_start
      ? `${raw}为${row.year_start}—${row.year_end}年，取起点${year}年`
      : `${raw}对应${year}年`;
  });
  const years = endpointRows.filter(calculable).map(yearOf);
  const effective = edge?.effective_year;
  let result = '';
  if (Number.isFinite(effective)) {
    result = edge?.viaCollective != null
      ? `统称展开取来源关系与实例纪年中较晚者，为${effective}年`
      : years.length && Math.max(...years) === effective
        ? `${years.length > 1 ? '取两端较晚年份' : '取可定年的一端'}，为${effective}年`
        : `该关系采用${effective}年`;
  }
  const effectivePrecision = effectiveTimePrecision(edge, points, relations);
  const uncertain = effectivePrecision !== 'exact';
  return { bounded, label, incomplete, effectivePrecision, uncertain, dash: uncertain ? '5 3' : '',
    description: [...inputs, result].filter(Boolean).join('；') + (inputs.length || result ? '。' : '') };

}

// 只编码下级端的独占线段，父端竖线及兄弟共享横线保持原样。
export function hierarchyTimeSegments(points, uncertain) {
  if (!uncertain || points.length < 2) return [{ points, dashed: false }];
  return [
    ...(points.length > 2 ? [{ points: points.slice(0, -1), dashed: false }] : []),
    { points: points.slice(-2), dashed: true },
  ];
}
