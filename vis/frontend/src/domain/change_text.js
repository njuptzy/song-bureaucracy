/** Historical change wording; title resolution is supplied by the entity index. */
export function createChangeText(titleOf) {
function nodeChangeNames(ids = [], limit = 4) {
  const names = ids.map((id) => titleOf(id));
  if (names.length <= limit) return names.join("、");
  return `${names.slice(0, limit).join("、")}等${names.length}个`;
}

function groupChangeLines(change) {
  return change.kinds.map((kind) => {
    let text = "";
    if (kind === "appear") text = `出现：此年起有成员（${nodeChangeNames(change.childrenAdded)}）`;
    else if (kind === "disappear") text = `消失：此年起无成员（原有${nodeChangeNames(change.childrenRemoved)}）`;
    else if (kind === "childAdded") text = `成员新增：${nodeChangeNames(change.childrenAdded)}`;
    else if (kind === "childRemoved") text = `成员移出：${nodeChangeNames(change.childrenRemoved)}`;
    return { kind, text };
  }).filter((line) => line.text);
}

function nodeChangeLines(change, subject = null) {
  if (subject?.isGroup) return groupChangeLines(change);
  const lines = [];
  for (const kind of change.kinds) {
    let text = "";
    if (kind === "appear") {
      text = change.parentsTo?.length
        ? `新设：此年起出现，隶${nodeChangeNames(change.parentsTo)}`
        : "新设：此年起出现";
    } else if (kind === "disappear") {
      text = change.parentsFrom?.length
        ? `撤销：此年起不再出现（原隶${nodeChangeNames(change.parentsFrom)}）`
        : "撤销：此年起不再出现";
    } else if (kind === "reparent") {
      const from = change.parentsFrom?.length ? nodeChangeNames(change.parentsFrom) : "无上级";
      const to = change.parentsTo?.length ? nodeChangeNames(change.parentsTo) : "无上级";
      text = `改隶：${from} → ${to}`;
    } else if (kind === "childAdded") {
      text = `下级新增：${nodeChangeNames(change.childrenAdded)}`;
    } else if (kind === "childRemoved") {
      text = `下级移出：${nodeChangeNames(change.childrenRemoved)}`;
    }
    if (text) lines.push({ kind, text });
  }
  return lines;
}

function staffChangeDescription(item) {
  const parts = [];
  if (item.from !== item.to) parts.push(`员额${item.from ?? '未载'}→${item.to ?? '未载'}${item.to != null ? '人' : ''}`);
  for (const [before, after, label] of [
    ['fromType', 'toType', '编制类型'], ['fromGrade', 'toGrade', '品级'],
    ['fromOfficerType', 'toOfficerType', '官职类型'],
  ]) {
    if (item[before] !== item[after]) parts.push(`${label}${item[before] || '未载'}→${item[after] || '未载'}`);
  }
  return parts.join('；');
}

function intraYearChangeLines(changes) {
  if (!changes) return [];
  const quota = (value) => (value == null || value === "" ? "" : `（${value}人）`);
  const names = (ids) => nodeChangeNames(ids, Infinity);
  const parts = [];
  for (const { from, to } of changes.renamed || []) parts.push(`改名：${titleOf(from)} → ${titleOf(to)}`);
  if (changes.appeared.length) parts.push(`出现：${names(changes.appeared)}`);
  if (changes.disappeared.length) parts.push(`消失：${names(changes.disappeared)}`);
  for (const { id, from, to } of changes.reparented) {
    parts.push(`${titleOf(id)}：${from.length ? names(from) : "无上级"} → ${to.length ? names(to) : "独立"}`);
  }
  if (changes.childrenAdded.length) parts.push(`下级增：${names(changes.childrenAdded)}`);
  if (changes.childrenRemoved.length) parts.push(`下级减：${names(changes.childrenRemoved)}`);
  for (const item of changes.descendantChanges || []) {
    const action = item.inScopeAfter === false || !item.to.length ? (item.existsAfter ? "移出" : "撤销") : item.inScopeBefore === false || !item.from.length ? "新增下属" : "改隶";
    parts.push(`${titleOf(item.id)}${action}：${item.from.length ? names(item.from) : "不在观察子树中"} → ${item.to.length ? names(item.to) : "不在观察子树中"}`);
  }
  for (const item of changes.descendantStaffChanges || []) {
    const action = item.kind === "added" ? `编制增${quota(item.to)}`
      : item.kind === "removed" ? `编制减${quota(item.from)}`
      : staffChangeDescription(item);
    parts.push(`${titleOf(item.org)} · ${titleOf(item.official)}：${action}`);
  }
  for (const item of changes.relationChanges || []) {
    parts.push(`${item.relationType}：${titleOf(item.source)} → ${titleOf(item.target)}（${item.kind === 'removed' ? '回到关系发生前' : '本步发生'}）`);
  }
  if (changes.staffAdded.length) {
    parts.push(`编制增：${changes.staffAdded.map((item) => `${titleOf(item.official)}${quota(item.quota)}`).join("、")}`);
  }
  if (changes.staffRemoved.length) {
    parts.push(`编制减：${changes.staffRemoved.map((item) => `${titleOf(item.official)}${quota(item.quota)}`).join("、")}`);
  }
  for (const item of changes.staffChanged) {
    parts.push(`${titleOf(item.official)}${staffChangeDescription(item)}`);
  }
  return parts;
}
return { nodeChangeNames, groupChangeLines, nodeChangeLines, staffChangeDescription, intraYearChangeLines };
}
