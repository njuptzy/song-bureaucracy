/**
 * 机构中途改隶分段拆分器：当同一下属机构在不同时期改隶图内不同上级框时，拆分为带 `displayOf` 指向原实体的分段显示色带。
 */
// 中途改隶：下级离开图内某上级（非根机构）名下、改隶另一上级时，同一行一半在上级框内、一半在框外，
// 上级的框只罩住前一半，看上去像重叠。这里把改隶前的各段拆成一个只供显示的分身：
// 分身留在原上级框内，末端写“→ 改隶某某”；本机构自改隶起按新上级另起一行。
// 分身不是另一个机构：displayOf 指回本机构，点选、详情、原文都按本机构；关系与编制仍挂在本机构上。
const EPS = 1e-6;

// 区段所在的“框”：图内非根的上级；只挂根机构的为空
/**
 * 筛选单个隶属分段内属于图内非根上级的承载父框 ID 列表。
 * @param {{ parents?: Array<number> }} span 隶属分段对象
 * @param {Set<number>} inChart 图内可见机构 ID 集合
 * @param {Set<number>} roots 根机构 ID 集合
 * @returns {number[]} 图内非根父机构 ID 列表
 */
const framesOf = (span, inChart, roots) => (span.parents || []).filter(id => inChart.has(id) && !roots.has(id));

/**
 * 检测并拆分跨图内不同上级框中途改隶的下属机构存续段，同时同步克隆对应关联边。
 * @param {object} data 机构沿革数据对象
 * @param {Iterable<number>} rootIds 根机构 ID 集合
 * @returns {object} 完成跨框改隶分身拆分后的沿革数据副本
 */
export function splitReassignedSegments(data, rootIds) {
  const roots = new Set(rootIds);
  const inChart = new Set(data.orgs.map(org => org.id));
  const titleOf = new Map(data.orgs.map(org => [org.id, org.title]));
  const orgs = [];
  for (const org of data.orgs) {
    const spans = (org.intervals || []).filter(span => !span.displayOnly);
    if (roots.has(org.id) || spans.length !== (org.intervals || []).length || spans.length < 2) { orgs.push(org); continue; }
    // 首尾相接、且离开了原上级的框处切开。中间断开的是撤后复置；只是加挂新上级的，原框照旧罩着：都不切
    const pieces = [[spans[0]]];
    for (let index = 1; index < spans.length; index += 1) {
      const prev = spans[index - 1], span = spans[index];
      const left = framesOf(prev, inChart, roots).some(id => !(span.parents || []).includes(id));
      if (Math.abs(span.start - prev.end) < EPS && left) pieces.push([span]); else pieces.at(-1).push(span);
    }
    if (pieces.length < 2) { orgs.push(org); continue; }
    pieces.slice(0, -1).forEach((piece, index) => {
      const from = piece[0].start, to = piece.at(-1).end;
      const before = piece.at(-1), next = pieces[index + 1][0];
      // 去向写新挂的上级；只是脱离原框、仍挂着的上级不再写
      const added = (next.parents || []).filter(id => inChart.has(id) && !(before.parents || []).includes(id));
      const dest = added.length ? added : (next.parents || []).filter(id => inChart.has(id));
      const last = { ...before, exit: { kind: "移出", semanticKind: "reassign", to: dest.map(id => ({ id, title: titleOf.get(id) })) } };
      orgs.push({ ...org, id: `${org.id}@${from}`, displayOf: org.id,
        intervals: [...piece.slice(0, -1), last],
        events: (org.events || []).filter(event => event.moment >= from - EPS && event.moment < to - EPS),
        undatedEvents: [] });
    });
    const rest = pieces.at(-1);
    // 本机构的记载保持完整（详情按本机构列全部记载）；注记都按各段起止取，不会落到别的段上
    orgs.push({ ...org, intervals: rest });
  }
  return { ...data, orgs };
}
