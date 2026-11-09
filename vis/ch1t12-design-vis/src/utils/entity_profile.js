// 侧栏“制度信息”：把补抽得到的别称、官职类别、品级、职掌与任职形态整理成按实体的展示行。
// 只读结构化字段（attr_nature / attr_system / attr_grade 与 entityProfiles），不从事件文字推断。
const sortKey = point => [point.sort_order ?? point.year_start ?? Number.MAX_SAFE_INTEGER, point.id];

function byTime(a, b) {
  const [x1, x2] = sortKey(a), [y1, y2] = sortKey(b);
  return x1 - y1 || x2 - y2;
}

const timeText = point => point?.raw_time || point?.time || '时间未载';

export function entityProfileRows(data, entityId) {
  const key = String(entityId);
  const points = [...(data?.preSongTimepoints?.[key] || []), ...(data?.timepoints?.[key] || [])].sort(byTime);
  const pointById = new Map(points.map(point => [String(point.id), point]));
  const profile = data?.entityProfiles?.[key] || { aliases: [], facts: [] };
  const cite = (prefix, id) => data?.citations?.[`${prefix}${id}`] || [];

  // 同一时期的任用性质、人员系统、品级合成一行
  const classes = points
    .filter(point => point.attr_nature || point.attr_system || point.attr_grade)
    .map(point => ({
      id: point.id, time: timeText(point),
      nature: point.attr_nature || '', system: point.attr_system || '', grade: point.attr_grade || '',
      citations: cite('T', point.id),
    }));

  const facts = (profile.facts || []).map(fact => ({
    ...fact,
    // 只显示原文时间；无时间的事实挂在首个时间点上，不能借用那个点的纪年
    time: fact.raw_time || '时间未载',
    citations: cite('F', fact.id),
  }));
  const order = fact => pointById.has(String(fact.timepoint_id)) ? points.indexOf(pointById.get(String(fact.timepoint_id))) : Number.MAX_SAFE_INTEGER;
  facts.sort((a, b) => order(a) - order(b) || a.id - b.id);

  return {
    aliases: (profile.aliases || []).map(alias => ({ ...alias, citations: cite('A', alias.id) })),
    classes,
    duties: facts.filter(fact => fact.fact_type === 'duty'),
    appointments: facts.filter(fact => fact.fact_type === 'appointment'),
  };
}

export function hasProfileContent(rows) {
  return Boolean(rows && (rows.aliases.length || rows.classes.length || rows.duties.length || rows.appointments.length));
}
