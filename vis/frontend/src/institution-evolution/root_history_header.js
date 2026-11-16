/**
 * 机构沿革图顶部根机构主带历次改名阶段切分与关键历史节点标记生成模块。
 */
const EPS = 1e-7;

// These are name segments supported by already validated rename endpoints,
// not inferred historical stages. The model can later replace their summary.
/**
 * 根据根机构及同源改名链的存续区间生成顶部主带按时期演进的名称阶段列表。
 * @param {object} data 机构沿革数据对象
 * @returns {Array<{ from: number, to: number, name: string, orgId: number }>} 根机构名称阶段数组
 */
export function rootNamePhases(data) {
  const meta = data?.meta?.case;
  const start = meta?.start, end = meta?.end;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
  const ids = new Set([...(meta.rootIds || []), ...(meta.rootIdentityIds || [])]);
  const names = new Map((data.orgs || []).filter(org => ids.has(org.id)).map(org => [org.id, org.title]));
  const evidence = (data.meta.scope?.rootIdentityEvidence || []).filter(edge =>
    names.has(edge.source) && names.has(edge.target) && Number.isFinite(edge.moment))
    .sort((a, b) => a.moment - b.moment || a.source - b.source || a.target - b.target);
  if (!evidence.length) return [];
  const groups = [];
  for (const edge of evidence) {
    if (!groups.length || Math.abs(groups.at(-1)[0].moment - edge.moment) > EPS) groups.push([]);
    groups.at(-1).push(edge);
  }
  const transitions = [];
  for (const edges of groups) {
    const sources = new Set(edges.map(edge => edge.source)), targets = new Set(edges.map(edge => edge.target));
    const origins = [...sources].filter(id => !targets.has(id)), successors = [...targets].filter(id => !sources.has(id));
    if (origins.length !== 1 || successors.length !== 1) return [];
    transitions.push({ source: origins[0], target: successors[0], moment: edges[0].moment });
  }
  let current = transitions[0].source, from = start;
  const phases = [];
  const append = to => {
    if (to > from + EPS) phases.push({ from, to, name: names.get(current), sub: '名称沿革' });
    from = to;
  };
  for (const edge of transitions) {
    if (edge.source !== current) return []; // Do not fabricate continuity for ambiguous chains.
    if (edge.moment >= end) break;
    if (edge.moment > start) append(edge.moment);
    current = edge.target;
  }
  append(end);
  return phases;
}

const EVENT_NAMES = { establish: '设置', restore: '复置', abolish: '废止', rename: '改名',
  reorganize: '改置', merge: '合并', split: '分设', incorporate: '并入',
  affiliation_change: '改隶', staffing_change: '编制变化', duty_transfer: '职责移交' };

/**
 * 生成根机构主带顶部的关键改制/更名边界事件标注点列表。
 * @param {object} params 阶段列表、事件注记、起止时间与预设开关
 * @returns {Array<object>} 顶部事件标记数组
 */
export function rootEventMarkers({ phases, notes, start, end, endMoment, endText, configured }) {
  const boundaries = [...phases.map(phase => ({ moment: phase.from, text: phase.name })),
    { moment: endMoment, text: endText, terminal: true }];
  if (configured) return boundaries.map((boundary, index) => ({ ...boundary,
    notes: notes.filter(note => note.moment >= boundary.moment - 0.001
      && note.moment < (boundaries[index + 1]?.moment ?? end) - 0.001),
  }));
  // Generic roots retain the existing top-marker encoding, but evidence stays
  // at its own date even while model phases are missing, pending or replaced.
  const byMoment = new Map();
  const entry = moment => {
    const key = moment.toFixed(6);
    if (!byMoment.has(key)) byMoment.set(key, { moment, labels: [], notes: [], terminal: false });
    return byMoment.get(key);
  };
  // 通用机构的三角只表示实际事件；阶段起点与显示截止仍由表头和时间轴表达。
  for (const note of notes) {
    if (!Number.isFinite(note.moment) || note.moment < start - EPS || note.moment >= end) continue;
    const item = entry(note.moment);
    item.notes.push(note);
    if (!item.labels.length) item.labels.push(EVENT_NAMES[note.event?.type] || '机构变化');
  }
  return [...byMoment.values()].sort((a, b) => a.moment - b.moment)
    .map(({ labels, ...item }) => ({ ...item, text: [...new Set(labels)].join(' · ') }));
}
