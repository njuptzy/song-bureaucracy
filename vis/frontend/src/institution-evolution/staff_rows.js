/**
 * 机构沿革图内部官职编制行聚合器：合并同职正权官称、切分员额变动时间段、推导存在确定性并按长官/副贰/属官/吏员排序。
 */
import { formatStaffQuota } from './staff_summary.js';

/**
 * 规整编制人员类别名称（归一“官/官员”与“吏/吏员/公吏”）。
 * @param {any} value 原始人员类别字段
 * @returns {string} 规范化类别文本
 */
const normalizeType = value => {
  const type = String(value ?? '').trim();
  if (['官', '官员'].includes(type)) return '官';
  if (['吏', '吏员', '公吏'].includes(type)) return '吏';
  return type || '未分类';
};
/**
 * 保留精确数字或原始区间/合额说明字符串，空值归一为 `null`。
 * @param {any} value 原始员额值
 * @returns {number|string|null} 规整后的员额值
 */
const normalizeQuota = value => {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).trim();
  if (!text) return null;
  // Range, aggregate and unit-bearing evidence must remain literal text.
  return /^\d+(?:\.\d+)?$/.test(text) ? Number(text) : text;
};
/**
 * 将员额值格式化为带“员”单位标签（未载时返回 `'未载'`）。
 * @param {any} value 员额值
 * @returns {string} 格式化后的员额文本
 */
const quotaText = value => formatStaffQuota(value) ?? '未载';
/**
 * 序列化任意值为用于判断相邻时间段属性是否恒定的比较键。
 * @param {any} value 输入值
 * @returns {string} JSON 比较键
 */
const valueKey = value => JSON.stringify(value);

/**
 * 将同一官职的多条编制时间跨度按切点拆分为员额与说明恒定的不重叠连续分段。
 * @param {Array<object>} spans 原始编制区间数组
 * @param {string} name 精简官职名
 * @returns {Array<object>} 恒定员额分段数组
 */
function quotaSegments(spans, name) {
  const cuts = [...new Set(spans.flatMap(span => [span.start, span.end]))].sort((a, b) => a - b);
  const segments = [];
  for (let index = 0; index + 1 < cuts.length; index++) {
    const start = cuts[index], end = cuts[index + 1];
    const active = spans.filter(span => span.start <= start && start < span.end);
    if (!active.length) continue;
    // 同一时段已有员额记载的，别的记载未载员额（如“权某官”并入本职）不算冲突，只按已载的员额
    const known = active.filter(span => span.quota != null);
    const values = [...new Map((known.length ? known : active).map(span => [valueKey(span.quota), span.quota])).values()]
      .sort((a, b) => valueKey(a).localeCompare(valueKey(b)));
    const signature = JSON.stringify(values);
    const previous = segments.at(-1);
    if (previous?.end === start && previous.signature === signature) {
      previous.end = end;
      continue;
    }
    // 同一年内先记“复置某官”（未载员额）、稍后才记“某官一员”：一年内由未载变为有数不算变化，合成一段写上员额。
    // 反方向（已知员额之后未载）不合并，已知员额不往后延伸。
    const unknown = (sig) => sig === JSON.stringify([null]);
    if (previous?.end === start && start - previous.start <= 1 && unknown(previous.signature)
      && values.length === 1 && values[0] != null) {
      const quota = values[0];
      Object.assign(previous, { end, quota, signature, quotaDescription: quotaText(quota), displayQuota: ` ${quotaText(quota)}` });
      continue;
    }
    const conflict = values.length > 1;
    const quota = conflict ? null : values[0];
    const quotaDescription = conflict ? `员额记载存在差异：${values.map(quotaText).join('／')}`
      : quota == null ? '员额未载' : quotaText(quota);
    segments.push({ start, end, quota, quotaDescription, quotaConflict: conflict,
      name: conflict ? `${name}（员额记载：${values.map(quotaText).join('／')}）` : name,
      displayQuota: conflict || quota == null ? '' : ` ${quotaText(quota)}`,
      signature });
  }
  return segments.map(({ signature, ...segment }) => segment);
}

// 一行可能由几条编制记载合成（如“权某官”并入本职）：只要其中一条确定，这一职位就确定，同一时段取最强的状态；相邻同状态的段合并。
const STATE_STRENGTH = { certain: 3, presumed: 2, possible: 1, weak: 0 };
/**
 * 合并多段存在确定性区间（同一时间片内 `certain` 优先于 `possible`）并拼接相邻同态段。
 * @param {Array<{ start: number, end: number, state: string }>} parts 原始确定性分段列表
 * @returns {Array<{ start: number, end: number, state: string }>} 归并后的确定性分段列表
 */
export function mergeExistence(parts) {
  const cuts = [...new Set(parts.flatMap(part => [part.start, part.end]))].sort((a, b) => a - b);
  const merged = [];
  for (let index = 0; index + 1 < cuts.length; index++) {
    const start = cuts[index], end = cuts[index + 1];
    const states = parts.filter(part => part.start <= start && start < part.end).map(part => part.state);
    if (!states.length) continue;
    const state = states.reduce((a, b) => (STATE_STRENGTH[a] >= STATE_STRENGTH[b] ? a : b));
    const previous = merged.at(-1);
    if (previous && previous.end === start && previous.state === state) previous.end = end;
    else merged.push({ start, end, state });
  }
  return merged;
}

// Classification belongs to a dated staffing record, not to an office for all
// time. Unknown/custom categories remain explicit instead of becoming officials.
// orgIntervals（可选）：本机构的存续段。给了就把职位的设、罢、复置也记为编制变化（不只员额增减）：
// 机构已在而职位始见为“置”，罢后再见为“复置”，机构仍在而职位止为“罢”；机构自身断开（如上级改制期间不在）
// 的空档不算职位自己的罢与复置：空档后职位随机构重新出现记为“随机构复置”，空档前后员额不同照样记为增减
/**
 * 将机构名下全部官职编制记录聚合为按制度角色排序的可渲染编制行及分段模型。
 * @param {Array<object>} posts 原始官职编制记录列表
 * @param {object} [options={}] 机构名称、前缀裁剪、角色分类函数与母机构存续区间
 * @returns {Array<object>} 聚合排序后的编制行列表
 */
export function buildStaffRows(posts, { orgTitle = '', staffPrefix = '', staffRole = () => '属官',
  roleOrder = { 长官: 0, 副贰: 1, 属官: 2 }, orgIntervals = [] } = {}) {
  const NEAR = 0.02;
  const activeAt = moment => orgIntervals.some(span => span.start <= moment && moment < span.end);
  const orgAbsent = (a, b) => !orgIntervals.some(span => span.start < b - NEAR && span.end > a + NEAR);
  const groups = new Map();
  for (const post of posts) {
    const full = post.title.replace(/^(权发遣|权)/, '').replace(/公事$/, '');
    const short = full.replace(orgTitle, '').replace(staffPrefix, '');
    const name = short.length < 2 ? (full.replace(staffPrefix, '') || full) : short;
    for (const span of post.intervals || []) {
      if (!Number.isFinite(span.start) || !Number.isFinite(span.end) || span.end <= span.start) continue;
      const type = normalizeType(span.type), key = `${type}|${name}`;
      if (!groups.has(key)) groups.set(key, { name, type, role: staffRole(name), spans: [], events: [], existenceParts: [] });
      groups.get(key).spans.push({ ...span, quota: normalizeQuota(span.quota) });
      for (const part of post.existence || []) if (!groups.get(key).existenceParts.includes(part)) groups.get(key).existenceParts.push(part);
      for (const event of post.events || []) if (!groups.get(key).events.includes(event)) groups.get(key).events.push(event);
    }
  }
  const rows = [...groups.values()].map(group => {
    const segments = quotaSegments(group.spans, group.name), changes = [];
    segments.forEach((segment, index) => {
      const previous = segments[index - 1], next = segments[index + 1];
      const joined = (a, b) => a.end === b.start || (orgIntervals.length > 0 && orgAbsent(a.end, b.start));
      if (previous && joined(previous, segment)) {
        if (!previous.quotaConflict && !segment.quotaConflict
          && typeof previous.quota === 'number' && typeof segment.quota === 'number'
          && previous.quota !== segment.quota) {
          segment.change = true;
          segment.startChange = `${group.name} ${previous.quota}→${segment.quota}员`;
        } else if (segment.start - previous.end > NEAR) {
          // 机构自身中断后恢复，职位随之重新出现
          segment.change = true;
          segment.startChange = `随机构复置${group.name}${segment.displayQuota || ''}`;
        }
      } else if (orgIntervals.length && (activeAt(segment.start - NEAR) || previous)) {
        segment.change = true;
        segment.startChange = `${previous ? '复置' : '置'}${group.name}${segment.displayQuota || ''}`;
      } else if (orgIntervals.some(span => Math.abs(span.start - segment.start) < NEAR)) {
        // 机构一设（或图上机构起始）即有的职位
        segment.change = true;
        segment.startChange = `随机构置${group.name}${segment.displayQuota || ''}`;
      }
      // 变化所据的编制记载（关系编号），供图上 ◆ 与原项目左栏时间线、详情联动
      const evidenceAt = (field) => [...new Set(group.spans.filter(span => Math.abs(span[field] - segment[field]) < 1e-6)
        .flatMap(span => span.evidenceRelationIds || []))];
      // 职官一方自己的记载（置、复置、罢）：与变化时刻最近、相差一年以内的那条（端点常取机构复置的时刻，与职官记载差几个月）
      const recordAt = (moment, ending) => {
        const near = (group.events || []).filter(event => Number.isFinite(event.moment) && Math.abs(event.moment - moment) <= 1.05
          && (ending ? event.effect === 'deactivate' || event.type === 'abolish' : event.effect !== 'deactivate' && event.type !== 'abolish'))
          .sort((a, b) => Math.abs(a.moment - moment) - Math.abs(b.moment - moment));
        return near.length ? [near[0].id] : [];
      };
      if (segment.startChange) {
        segment.startRelationIds = evidenceAt('start');
        segment.startTimepointIds = recordAt(segment.start, false);
        changes.push({ moment: segment.start, text: segment.startChange, ...(segment.startRelationIds.length ? { relationIds: segment.startRelationIds } : {}),
          ...(segment.startTimepointIds.length ? { timepointIds: segment.startTimepointIds } : {}) });
      }
      // 职位自己罢（机构仍在）；或随机构一起结束（机构该段终点有记载，图上截断的不算）
      const withOrg = !activeAt(segment.end + NEAR)
        && orgIntervals.some(span => Math.abs(span.end - segment.end) < NEAR && span.endRecorded !== false);
      if (orgIntervals.length && ((!(next && joined(segment, next)) && activeAt(segment.end + NEAR)) || withOrg)) {
        segment.endChange = `${withOrg ? '随机构' : ''}罢${group.name}`;
        segment.endRelationIds = evidenceAt('end');
        segment.endTimepointIds = recordAt(segment.end, true);
        changes.push({ moment: segment.end, text: segment.endChange, ...(segment.endRelationIds.length ? { relationIds: segment.endRelationIds } : {}),
          ...(segment.endTimepointIds.length ? { timepointIds: segment.endTimepointIds } : {}) });
      }
    });
    const { existenceParts, ...rest } = group;
    return { ...rest, existence: mergeExistence(existenceParts), segments, changes, first: segments[0].start };
  });
  // 按官员、吏员（及其他类别）分组：每组先一行小标题，组内各职位逐行列出（员额未载的也单独一行）
  const typeRank = type => (type === '官' ? 0 : type === '吏' ? 1 : type === '未分类' ? 3 : 2);
  const headerOf = type => (type === '官' ? '官员' : type === '吏' ? '吏员' : type === '未分类' ? '未分类编制' : type);
  const types = [...new Set(rows.map(row => row.type))].sort((a, b) => typeRank(a) - typeRank(b) || a.localeCompare(b));
  return types.flatMap(type => [
    { header: true, name: headerOf(type), type, segments: [], changes: [] },
    ...rows.filter(row => row.type === type)
      .sort((a, b) => (type === '官' ? (roleOrder[a.role] ?? 2) - (roleOrder[b.role] ?? 2) : 0) || a.first - b.first),
  ]);
}
