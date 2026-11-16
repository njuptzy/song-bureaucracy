/**
 * 机构沿革图直属与二级下属机构分组构建器：区分宋初即存、后续新设、存续待考与无纪年机构。
 */
// 直属机构排成一组；下级机构随组内上级归组，并紧排在上级之后（按层级深度优先）。
// parentOf（可选）：下级机构所挂的组内上级。single：组名。
/**
 * 构造父机构下属分组的稳定字符串标识。
 * @param {number|string} parentId 父机构 ID
 * @param {string} group 分组名称
 * @returns {string} 下属分组 ID
 */
const groupId = (parentId, group) => `subordinate-group:${parentId}:${group}`;
/**
 * 将一组下属机构按父级归属与纪年完备度归类为有序展示分组。
 * @param {Array<object>} orgs 候选下属机构数组
 * @param {number|string} parentId 所属根/父机构 ID
 * @param {object} options 初始判定、无纪年判定与父机构解析回调
 * @returns {Array<object>} 构建好的下属机构分组列表
 */
export function buildDirectGroups(orgs, parentId, { isInitial, isUndated, isUncertain = () => false, parentOf = () => null, single = "直属机构" }) {
  const unique = [...new Map(orgs.map((org) => [org.id, org])).values()];
  const ids = new Set(unique.map((org) => org.id));
  const upper = (org) => { const parent = parentOf(org); return parent && ids.has(parent.id) && parent.id !== org.id ? parent : null; };
  const topOf = (org) => { const seen = new Set(); let top = org; while (upper(top) && !seen.has(top.id)) { seen.add(top.id); top = upper(top); } return top; };
  const grouped = new Map([[single, unique]]);
  // 有起止的在上，起止未载的其次，记载时间未载的最后
  const rank = (org) => isUndated(org) ? 3 : isUncertain(org) ? 2 : isInitial(org) ? 0 : 1;
  const start = (org) => Math.min(...org.intervals.map((span) => span.start));
  const byRank = (a, b) => rank(a) - rank(b) || start(a) - start(b);
  const ordered = (members) => {
    const childrenOf = new Map();
    const roots = [];
    for (const org of members) {
      const parent = upper(org);
      if (parent && members.includes(parent) && topOf(org) !== org) {
        if (!childrenOf.has(parent.id)) childrenOf.set(parent.id, []);
        childrenOf.get(parent.id).push(org);
      } else roots.push(org);
    }
    const out = [];
    const visit = (org) => { if (out.includes(org)) return; out.push(org); (childrenOf.get(org.id) || []).sort(byRank).forEach(visit); };
    roots.sort(byRank).forEach(visit);
    return out;
  };
  return [...grouped].filter(([, members]) => members.length).map(([name, members]) => ({
    key: groupId(parentId, name), virtualNodeId: groupId(parentId, name),
    label: name, existenceOnly: true,
    // 第三项为机构本身：中途改隶拆出的显示分身与本机构同名，不能只凭名称取回
    items: ordered(members).map((org) => [org.title, null, org]),
  })).sort((a, b) => b.items.length - a.items.length);
}
