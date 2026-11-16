/**
 * 实体制度档案提取工具：从时间点序列中归类整理别称、品秩阶官、职掌记述与任用资格记录及其各自引文。
 */
// 侧栏“制度信息”：把补抽得到的别称、官职类别、品级、职掌与任职形态整理成按实体的展示行。
// 只读结构化字段（attr_nature / attr_system / attr_grade 与 entityProfiles），不从事件文字推断。
/**
 * 生成时间点的稳定纪年排序二元键 `[sort_order ?? year_start, id]`。
 * @param {object} point 时间点记录
 * @returns {[number, number]} 排序键数组
 */
const sortKey = point => [point.sort_order ?? point.year_start ?? Number.MAX_SAFE_INTEGER, point.id];

/**
 * 按纪年先后与 ID 升序比较两个时间点。
 * @param {object} a 时间点 A
 * @param {object} b 时间点 B
 * @returns {number} 比较差值
 */
function byTime(a, b) {
  const [x1, x2] = sortKey(a), [y1, y2] = sortKey(b);
  return x1 - y1 || x2 - y2;
}

/**
 * 提取时间点的原始纪年字符串（未载时返回 `'时间未载'`）。
 * @param {object|null} point 时间点记录
 * @returns {string} 纪年展示文本
 */
const timeText = point => point?.raw_time || point?.time || '时间未载';

/**
 * 汇总指定实体名下的别称、品秩、职掌与任官规定分栏条目列表。
 * @param {object} data 核心数据集
 * @param {number|string} entityId 目标实体 ID
 * @returns {{ aliases: Array<object>, classes: Array<object>, duties: Array<object>, appointments: Array<object> }} 四类制度信息行
 */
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

/**
 * 判断实体制度信息四类分栏中是否至少含有一条可展示内容。
 * @param {object|null} rows `entityProfileRows` 返回结果
 * @returns {boolean} 是否有非空制度信息
 */
export function hasProfileContent(rows) {
  return Boolean(rows && (rows.aliases.length || rows.classes.length || rows.duties.length || rows.appointments.length));
}
