export const PAGE_SIZE = 60;
export const scopes = [
  ['all', '所有年份'], ['range', '跨年范围'], ['uncertain', '模糊／待核纪年'],
  ['undated', '时间不明'], ['outside', '宋代以外'],
];
export const statusLabels = {change:'已分类变化',unclassified:'待判断',observed:'见存／辅助',relation:'关系记载'};
export const timeLabels = {exact:'明确年份',range:'时间范围',uncertain:'纪年待核',undated:'时间不明',outside:'宋代以外'};

export function prepare(records) {
  return records.map(r => ({...r, searchText:[r.title,r.description,r.rawTime,r.label,r.id,r.relationType].filter(Boolean).join(' ').toLocaleLowerCase()}));
}
export function filterRecords(records, filters) {
  const terms = filters.query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return records.filter(r =>
    (filters.entity === 'all' || r.entityType === filters.entity || r.entityType === '机构与官职') &&
    (filters.status === 'all' || r.status === filters.status) &&
    (filters.eventType === 'all' || (r.kind === 'relation' ? r.relationType : r.eventType) === filters.eventType) &&
    terms.every(t => r.searchText.includes(t))
  );
}
export function inScope(records, scope) {
  if (scope === 'all') return records;
  if (/^\d+$/.test(scope)) return records.filter(r => r.timeKind === 'exact' && r.year === Number(scope));
  return records.filter(r => r.timeKind === scope);
}
export function countScopes(records) {
  const counts = new Map([['all',records.length]]);
  for (const r of records) {
    const key = r.timeKind === 'exact' ? String(r.year) : r.timeKind;
    counts.set(key,(counts.get(key)||0)+1);
  }
  return counts;
}
export function exportMarkdown(records, meta) {
  const groups = new Map();
  for (const r of records) {
    const name = r.timeKind === 'exact' ? `${r.year} 年` : timeLabels[r.timeKind];
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(r);
  }
  const lines = ['# 宋代官制逐年记载', '', `快照：${meta.generatedAt}`, '',
    `数据源：${meta.sourceDatabase}`, '', '以下为数据库记录，不等于独立历史事件。模糊纪年未强行归年；关系按两端同年归档不代表始年。', ''];
  for (const [heading, items] of groups) {
    lines.push(`## ${heading}`, '');
    for (const r of items) {
      lines.push(`### ${r.title} · ${r.label} · ${r.id}`, '', `原始纪年：${r.rawTime || '未载'}`, '',
        r.description || '未附事件文字', '', `记录状态：${statusLabels[r.status]}`,
        ...(r.grade ? ['', `记载品级：${r.grade}`] : []),
        ...(r.staffQuota !== null && r.staffQuota !== undefined ? ['', `记载员额：${r.staffQuota}`] : []),
        ...(r.staffType ? ['', `官职／人员类型：${r.staffType}`] : []),
        ...(r.timeNote ? ['', `时间说明：${r.timeNote}`] : []), '');
    }
  }
  return lines.join('\n');
}
