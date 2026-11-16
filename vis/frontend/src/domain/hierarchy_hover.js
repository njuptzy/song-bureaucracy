/**
 * 层级视图节点悬停变化提示领域模型：汇总当年或分步揭示下的上下级变动、编制增减与改名说明。
 */
import { createChangeText } from './change_text.js';
import { rowYearChanges } from '../layout/row_collapse.js';

/**
 * 为指定层级节点构建当前年份或步进焦点下的变化悬停卡片内容载荷。
 * @param {object} nodeData 层级树节点数据
 * @param {object} context 年份、步进揭示、观察实体、截面快照与标题查询上下文
 * @returns {object|null} 无变化或年份无效时返回 `null`，否则返回悬停展示载荷
 */
export function hierarchyChangeHoverPayload(nodeData, {year, step, marks, observedId, snapshot, timeline, edges, titleOf}) {
  const { staffChangeDescription, intraYearChangeLines } = createChangeText(titleOf);
  if (year == null) return null;
  const id = nodeData.id;
  const names = (ids) => (ids || []).map(titleOf).join("、");
  if (step) {
    const label = marks.get(id);
    const changes = step.changes;
    const lines = [];
    for (const item of changes.renamed || []) {
      if (item.to === id) lines.push(`改名：${titleOf(item.from)} → ${titleOf(item.to)}`);
    }
    for (const item of changes.reparented || []) {
      if (item.id === id) lines.push(`改隶：${names(item.from) || "无有效上级关系"} → ${names(item.to) || "无有效上级关系"}`);
    }
    for (const item of changes.descendantStaffChanges || []) {
      if (item.org === id) lines.push(`${titleOf(item.official)}：${item.kind === "added" ? "编制新增" : item.kind === "removed" ? "编制移除" : staffChangeDescription(item)}`);
    }
    if (id === observedId) lines.push(...intraYearChangeLines(changes));
    if (!lines.length && label) lines.push(label);
    return lines.length ? { when: step.prefix || `${year}年 · 本步变化`, title: nodeData.title, lines: [...new Set(lines)] } : null;
  }
  const lines = [];
  const renamedFrom = snapshot?.renamedFrom?.get(id);
  for (const change of timeline?.get(id) || []) {
    if (change.year !== year) continue;
    for (const kind of change.kinds) {
      if (kind === "appear") lines.push(renamedFrom != null
        ? `改名：${titleOf(renamedFrom)} → ${nodeData.title}` : "本年截面开始出现");
      if (kind === "disappear") lines.push("本年截面不再出现");
      if (kind === "reparent") lines.push(`改隶：${names(change.parentsFrom) || "无有效上级关系"} → ${names(change.parentsTo) || "无有效上级关系"}`);
      const labels = { childAdded: "下级新增", childRemoved: "下级移出", staffAdded: "编制新增", staffRemoved: "编制移除", staffChanged: "编制调整" };
      const field = { childAdded: "childrenAdded", childRemoved: "childrenRemoved" }[kind] || kind;
      if (labels[kind]) lines.push(`${labels[kind]}：${names(change[field])}`);
    }
  }
  if (!lines.length) {
    const parents = new Map();
    for (const edge of edges) {
      if (!parents.has(edge.child)) parents.set(edge.child, []);
      parents.get(edge.child).push(edge.parent);
    }
    const { chars } = rowYearChanges(timeline, year, {
      renamedFrom: snapshot?.renamedFrom || new Map(), parentsOf: child => parents.get(child) || [],
    });
    if (chars.get(id)?.includes("下")) lines.push("下属分支本年有变化，可展开查看相关机构");
  }
  return lines.length ? { when: `${year}年 · 年度变化`, title: nodeData.title, lines: [...new Set(lines)] } : null;
}
