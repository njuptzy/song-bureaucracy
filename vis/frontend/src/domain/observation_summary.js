import { changesForEntity } from './transition_model.js';

/** Evidence summaries and staff marks; inputs contain no canvas or browser state. */
export function summaryFromYearChanges(changes, year) {
  if (!changes?.length) return { past: null, current: null, future: null, total: 0 };
  let past = null;
  let current = null;
  let future = null;
  for (const change of changes) {
    if (change.year < year && (!past || change.year > past.year)) past = change;
    else if (change.year === year) current = change;
    else if (change.year > year && (!future || change.year < future.year)) future = change;
  }
  const item = (change) => change && {
    year: change.year,
    distance: Math.abs(year - change.year),
    count: change.kinds.length,
  };
  return { past: item(past), current: item(current), future: item(future), total: changes.length };
}

/**
 * 提取指定机构在单次变化事件中的编制官职新增/罢废/员额变动短标记映射。
 * @param {number} orgId 目标机构实体 ID
 * @param {object} context 变化详情、观察实体 ID、当前编制边与格式化函数
 * @returns {Map<number, { short: string, text: string }>} 官职 ID 到标记徽章的映射
 */
export function staffMarksForChange(orgId, { info, observedId, staffEdges, describeStaffChange, titleOf }) {
  const marks = new Map();
  if (!info?.changes) return marks;
  const when = info.prefix;
  for (const item of orgId === observedId ? info.changes.staffAdded : []) {
    marks.set(item.official, { short: "新", text: `${when}新增编制` });
  }
  for (const item of orgId === observedId ? info.changes.staffChanged : []) {
    marks.set(item.official, {
      short: "改",
      text: `${when}${describeStaffChange(item)}`,
    });
  }
  for (const item of info.changes.descendantStaffChanges || []) {
    if (item.org !== orgId) continue;
    const short = item.kind === 'added' ? '新' : item.kind === 'removed' ? '撤' : '改';
    const text = item.kind === 'added' ? `新增编制：${item.to ?? '未载'}人`
      : item.kind === 'removed' ? `撤去编制：${item.from ?? '未载'}人`
      : describeStaffChange(item);
    marks.set(item.official, {short, text: `${when}${text}`});
  }
  for (const edge of staffEdges || []) {
    if (edge.org !== orgId || marks.has(edge.official)) continue;
    const relations = (info.changes.relationChanges || []).filter(item => item.source === edge.official || item.target === edge.official);
    if (relations.length) marks.set(edge.official, {short: '改', text: relations.map(item => `${item.relationType}：${titleOf(item.source)} → ${titleOf(item.target)}`).join('；')});
  }
  return marks;
}

/**
 * 从节点历年变化索引中检索指定实体在目标年份的原始事件摘录文本。
 * @param {object} index 节点变化时间线索引
 * @param {number} entityId 实体 ID
 * @param {number} year 公元年份
 * @returns {string} 去空白后的事件摘录文本
 */
export function nodeChangeEvidence(index, entityId, year) {
  const recorded = changesForEntity(index, entityId)
    .find((item) => item.eventYear === year && item.eventText);
  if (!recorded) return "";
  const text = String(recorded.eventText).replace(/\s+/g, "");
  return text.length > 30 ? `${text.slice(0, 29)}…` : text;
}
