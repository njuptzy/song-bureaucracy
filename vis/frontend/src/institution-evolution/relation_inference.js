/**
 * 机构沿革图统称连接展开与基于端点存废效果的辅助语义推断模块。
 */
// 进图前的两步关系整理（不改原始记载，只补足画图需要的信息）：
// 1. 连到统称（如“三部勾院”）的演变关系，按统称与实例的对应展开到图中的各个实例；
// 2. 类型只记作“记载”等、未写明变化类型的演变关系，按两端在同一时刻的存废标记判定：
//    来源此刻撤、目标此刻设的，是一次分合或改置；几处并入一处为合并，一处分成几处为分出，几处改成另几处为改置。
// 另把时间据他书推定（原文写“据 CBDB”“推定”“前后”等）的关系标为推定，图上另作区分。
const AT = 0.05;   // 与图中其他判定同一容差（约半月）
const KNOWN_KINDS = new Set(['rename', 'merge', 'split', 'incorporate', 'reorganize', 'duty_transfer', 'affiliation_change']);
const INFERRED_TIME = /据\s*CBDB|推定|推测|未载[^，。；]*据/;

/**
 * 将指向统称别名（如“三部”“二十四案”）的演变连接按成员展开为针对图内具体成员机构的连接边。
 * @param {object} data 机构沿革数据对象
 * @param {Record<string, string[]>} [aliases={}] 统称名称到成员标题列表的映射
 * @returns {object} 展开统称连接后的数据副本
 */
export function expandCollectiveLinks(data, aliases = {}) {
  const byTitle = new Map((data.orgs || []).map((org) => [org.title, org]));
  const present = new Set((data.orgs || []).map((org) => String(org.id)));
  const instancesOf = (id, title) => present.has(String(id)) ? null
    : (aliases[title] || []).map((name) => byTitle.get(name)).filter(Boolean);
  const links = [];
  for (const link of data.links || []) {
    const sources = instancesOf(link.source, link.sourceTitle);
    const targets = instancesOf(link.target, link.targetTitle);
    if (!sources?.length && !targets?.length) { links.push(link); continue; }
    for (const source of sources?.length ? sources : [{ id: link.source, title: link.sourceTitle }]) {
      for (const target of targets?.length ? targets : [{ id: link.target, title: link.targetTitle }]) {
        links.push({ ...link, source: source.id, sourceTitle: source.title, target: target.id, targetTitle: target.title,
          evidenceKey: link.evidenceKey ?? `R${link.id}`, collectiveExpanded: true });
      }
    }
  }
  return { ...data, links };
}

/**
 * 结合源端罢废与目标端初设时间点效果对未显式标注子类型的连接边补充结构变迁类别推断。
 * @param {object} data 机构沿革数据对象
 * @returns {object} 补充推断分类后的数据副本
 */
export function inferLifecycleKinds(data) {
  const byId = new Map((data.orgs || []).map((org) => [String(org.id), org]));
  const effectAt = (id, moment, effect) => (byId.get(String(id))?.events || [])
    .some((event) => Number.isFinite(event.moment) && Math.abs(event.moment - moment) < AT && event.effect === effect);
  const untyped = (link) => !KNOWN_KINDS.has(link.semanticKind ?? link.classification?.kind ?? link.kind)
    && Number.isFinite(link.moment) && effectAt(link.source, link.moment, 'deactivate') && effectAt(link.target, link.moment, 'activate');
  const candidates = (data.links || []).filter(untyped);
  const sameMoment = (a, b) => Math.abs(a.moment - b.moment) < AT;
  const links = (data.links || []).map((link) => {
    const inferredTime = INFERRED_TIME.test(link.event || '');
    if (!candidates.includes(link)) return inferredTime ? { ...link, inferredTime } : link;
    // 同一时刻的同类关系（含已写明类型的）一起数来源、去向
    const peers = (data.links || []).filter((other) => sameMoment(other, link) && (candidates.includes(other) || KNOWN_KINDS.has(other.kind)));
    const sources = new Set(peers.filter((other) => other.target === link.target).map((other) => other.source));
    const targets = new Set(peers.filter((other) => other.source === link.source).map((other) => other.target));
    const kind = sources.size > 1 && targets.size > 1 ? 'reorganize' : sources.size > 1 ? 'merge' : targets.size > 1 ? 'split' : 'reorganize';
    return { ...link, kind, inferredKind: true, ...(inferredTime ? { inferredTime } : {}) };
  });
  return { ...data, links };
}
