// 使用本年截面选中的关系状态，不用聚合边其他年代的 periods 给本年贴标签。
export function hierarchyTimeEncoding(edge, points, relations = new Map()) {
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
  const evidence = [...new Set(rows.map(row => {
    if (!row) return '时间记录未加载';
    const precision = ({exact:'明确纪年',bounded:'模糊纪年',range:'区间纪年',undated:'年代未明',unresolved:'尚未解析',pre_song:'宋前资料'})[row.time_type] || '年代待核';
    return `${row.time || '原始纪年未载'}（${precision}）`;
  }))];
  return { bounded, label, incomplete, dash: bounded ? '5 3' : '',
    description: [label, ...evidence,
      missingSource ? '部分来源关系的时间记录未加载。' : '',
      Number.isFinite(edge?.effective_year) ? `本年截面采用的生效计算年：${edge.effective_year}年。` : '',
      bounded ? '计算年不等于史料明确记载的发生年。' : '',
      edge?.viaCollective != null ? '该关系经统称展开。' : '',
      edge?.carriedFrom != null ? '该关系沿用改名前的归属。' : '',
      '线型仅标识是否含模糊纪年，不表示关系可信度。'].filter(Boolean).join('\n') };
}

// 只编码下级端的独占线段，父端竖线及兄弟共享横线保持原样。
export function hierarchyTimeSegments(points, bounded) {
  if (!bounded || points.length < 2) return [{ points, dashed: false }];
  return [
    ...(points.length > 2 ? [{ points: points.slice(0, -1), dashed: false }] : []),
    { points: points.slice(-2), dashed: true },
  ];
}
