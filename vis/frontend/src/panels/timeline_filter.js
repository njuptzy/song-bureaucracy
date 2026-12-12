import { label as translateLabel, t } from "../text/dict.js";
/**
 * 左栏时间线“变化类型”筛选：按新变化分类体系（7 大类 × 25 细类 + 待核/非变化/一般记载）
 * 统计当前实体记载里实际出现的细类（附条数），默认全选，取消勾选的类型从列表中隐去。
 * 隐藏集合与弹层开合由宿主（时间线面板）持有、跨重绘与切换机构保留；本模块只负责整理选项、过滤记载与绘制筛选条。
 */
import {
  CHANGE_EVENT_LABELS,
  CHANGE_GROUPS,
  normalizeChangeType,
  normalizeEventType,
  splitChangeTypes,
} from '../../../shared/change_taxonomy.js';

const INK = '#563905', MUTED = '#918069';
const FALLBACK_LABEL = '一般记载';
const GROUP_ORDER = [...CHANGE_GROUPS.map(g => g.label), '其他'];
const SUBTYPE_RANK = new Map([
  ...CHANGE_GROUPS.flatMap((group, gIdx) => [
    ...group.subtypes.map((subtype, sIdx) => [subtype, gIdx * 100 + sIdx]),
    [`${group.label}·未细分`, gIdx * 100 + 90],
  ]),
  ['待核', 9000],
  ['非变化', 9001],
  ['一般记载', 9002],
]);

/**
 * 解析单条时间线记载在新变化分类体系下的筛选键集合（多标签时间点返回多个键）。
 * @param {object} event 时间线事件对象 `{ id, kind, item }`
 * @param {Record<string, string>} [labels={}] 兜底旧事件标签表
 * @returns {Array<{ kind: string, label: string, group: string }>}
 */
export function timelineEventChangeKeys(event, labels = {}) {
  const item = event?.item || {};
  const rawChangeType = String(item.change_type || '').trim();
  const status = String(item.change_review_status || '').trim();

  if (rawChangeType) {
    const out = [];
    const seen = new Set();
    const push = (entry) => {
      if (seen.has(entry.kind)) return;
      seen.add(entry.kind);
      out.push(entry);
    };
    const fallbackGroup = splitChangeTypes(item.change_group)[0] || '';
    for (const token of splitChangeTypes(rawChangeType)) {
      if (token === '非变化' || token === '类外') {
        push({ kind: '非变化', label: '非变化', group: '其他' });
      } else if (token === '待核') {
        push({ kind: '待核', label: '待核', group: '其他' });
      } else if (token === '未细分') {
        const grp = fallbackGroup && GROUP_ORDER.includes(fallbackGroup) ? fallbackGroup : '其他';
        push(grp === '其他'
          ? { kind: '待核', label: '待核', group: '其他' }
          : { kind: `${grp}·未细分`, label: `${grp}（未细分）`, group: grp });
      } else {
        const norm = normalizeChangeType(token);
        if (norm.group === '非变化') {
          push({ kind: '非变化', label: '非变化', group: '其他' });
        } else if (norm.group === '待核') {
          push({ kind: '待核', label: '待核', group: '其他' });
        } else if (norm.type === '未细分') {
          push({ kind: `${norm.group}·未细分`, label: `${norm.group}（未细分）`, group: norm.group });
        } else {
          push({ kind: norm.type, label: norm.type, group: norm.group });
        }
      }
    }
    if (out.length) return out;
  }

  if (status === '非变化') return [{ kind: '非变化', label: '非变化', group: '其他' }];
  if (status === '待核') return [{ kind: '待核', label: '待核', group: '其他' }];

  const rawKind = String(event?.kind || item.event_type || 'record').trim();
  if (!rawKind || rawKind === 'record') {
    return [{ kind: FALLBACK_LABEL, label: FALLBACK_LABEL, group: '其他' }];
  }
  if (Object.hasOwn(CHANGE_EVENT_LABELS, rawKind)) {
    const norm = normalizeEventType(rawKind);
    if (!norm.coarse && norm.group !== '待核' && norm.group !== '非变化') {
      return [{ kind: norm.type, label: norm.type, group: norm.group }];
    }
    if (norm.group !== '待核' && norm.group !== '非变化') {
      return [{ kind: `${norm.group}·未细分`, label: `${norm.group}（未细分）`, group: norm.group }];
    }
  }
  const fallback = labels[rawKind] || FALLBACK_LABEL;
  return [{ kind: fallback, label: fallback, group: '其他' }];
}

/**
 * 统计一组记载里出现过的新变化细类，按标准 7 大类与细类顺序排列。
 * @param {Array<object>} events 时间线记载（已含继承记载）
 * @param {Record<string, string>} [labels={}] 兜底标签表
 * @returns {Array<{ kind: string, label: string, group: string, count: number }>} 筛选选项
 */
export function timelineKindOptions(events, labels = {}) {
  const byKind = new Map();
  for (const event of events || []) {
    for (const entry of timelineEventChangeKeys(event, labels)) {
      const existing = byKind.get(entry.kind);
      if (existing) existing.count += 1;
      else byKind.set(entry.kind, { ...entry, count: 1 });
    }
  }
  const rank = (kind) => (SUBTYPE_RANK.has(kind) ? SUBTYPE_RANK.get(kind) : 9500);
  return [...byKind.values()].sort(
    (a, b) => rank(a.kind) - rank(b.kind) || a.label.localeCompare(b.label, 'zh-CN'),
  );
}

/**
 * 去掉所有分类标签都被隐藏的记载；未隐藏任何类型时原样返回。
 * @param {Array<object>} events 时间线记载
 * @param {Set<string>} hidden 被取消勾选的变化细类键
 * @param {Record<string, string>} [labels={}] 兜底标签表
 * @returns {Array<object>} 保留的记载
 */
export function filterTimelineEvents(events, hidden, labels = {}) {
  if (!hidden?.size) return events;
  return events.filter((event) => timelineEventChangeKeys(event, labels).some((entry) => !hidden.has(entry.kind)));
}

/**
 * 绘制筛选条：右端“变化类型 ▾”文字按钮，展开后按新 7 大类分组展示细类勾选列表。
 * @param {object} options
 * @param {Document} options.document 所属文档
 * @param {Array<{kind: string, label: string, group?: string, count: number}>} options.options 当前机构的类型选项
 * @param {Set<string>} options.hidden 被取消勾选的类型
 * @param {boolean} options.open 勾选列表是否展开
 * @param {(open: boolean) => void} options.onOpenChange 展开或收起
 * @param {(kind: string, shown: boolean) => void} options.onToggle 勾选或取消某一类型
 * @param {() => void} options.onShowAll 恢复全选
 * @param {number} [options.top] 相对宿主的纵向位置（放在“时间线”标题行上，不另占一行）
 * @param {number} [options.right] 右侧留空（标题行右端已有“取消选择”时让开）
 * @returns {HTMLElement} 筛选条根元素
 */
export function renderTimelineKindFilter({
  document,
  options,
  hidden,
  open,
  onOpenChange,
  onToggle,
  onShowAll,
  pendingCount = 0,
  onlyPending = false,
  onToggleOnlyPending = null,
  top = 0,
  right = 6,
}) {
  const html = (tag, style = '', text = null) => {
    const element = document.createElement(tag);
    if (style) element.setAttribute('style', style);
    if (text != null) element.textContent = text;
    return element;
  };
  const textAction = (text, onClick, active = false) => {
    const button = html('button', `border:0;padding:0;background:none;font:inherit;cursor:pointer;color:${active ? INK : MUTED};border-bottom:1px dotted ${MUTED};`, text);
    button.type = 'button';
    button.addEventListener('mouseenter', () => { button.style.color = INK; });
    button.addEventListener('mouseleave', () => { button.style.color = active ? INK : MUTED; });
    button.addEventListener('click', (event) => { event.stopPropagation(); onClick(); });
    return button;
  };
  // 筛选条叠在“时间线”标题行右端，不占列表的高度
  const bar = html('div', `position:absolute;top:${top}px;right:${right}px;z-index:3;display:flex;align-items:baseline;gap:8px;font-size:12px;line-height:16px;white-space:nowrap;`);
  bar.className = 'timeline-kind-filter';
  // 筛选条在画布上：指针、滚轮与键盘都不冒泡，免得触发画布拖拽或撤回
  for (const type of ['pointerdown', 'mousedown', 'click', 'dblclick', 'wheel', 'keydown']) {
    bar.addEventListener(type, (event) => event.stopPropagation());
  }
  const hiddenCount = options.filter((option) => hidden.has(option.kind)).length;
  if (onlyPending) bar.appendChild(html('span', 'color:#9a493b;', t('host.timeline.filter.pending_only')));
  else if (hiddenCount) bar.appendChild(html('span', `color:${MUTED};`, t('host.filter.hidden', {count:hiddenCount})));
  const trigger = textAction(t('host.filter.types', {arrow: open ? '▴' : '▾'}), () => onOpenChange(!open), open || hiddenCount > 0 || onlyPending);
  trigger.setAttribute('aria-haspopup', 'true');
  trigger.setAttribute('aria-expanded', String(open));
  trigger.title = t('host.timeline.filter.filter_the_records_by_change_subtype_or_review_status');
  bar.appendChild(trigger);
  if (!open) return bar;

  // 选择弹层：与年内月份、截面比较弹层同一套样式（纸纹底、深褐细框、方角小格，选中格填深褐），样式见 styles/canvas.css
  const panel = html('div');
  panel.className = 'timeline-kind-filter-panel';
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', t('host.timeline.filter.filter_by_change_subtype'));
  panel.addEventListener('keydown', (event) => { if (event.key === 'Escape') onOpenChange(false); });
  const header = html('header');
  header.appendChild(html('span', '', t('host.timeline.filter.visible_change_subtypes')));
  const headerButton = (text, label, onClick, className) => {
    const button = html('button', '', text);
    button.type = 'button';
    button.className = className;
    button.setAttribute('aria-label', label);
    button.addEventListener('click', (event) => { event.stopPropagation(); onClick(); });
    return button;
  };
  if (hiddenCount || onlyPending) header.appendChild(headerButton(t('host.timeline.filter.select_all'), t('host.timeline.filter.show_every_type'), onShowAll, 'kind-filter-all'));
  header.appendChild(headerButton('×', t('host.timeline.filter.close'), () => onOpenChange(false), 'kind-filter-close'));
  panel.appendChild(header);
  if (pendingCount > 0 && onToggleOnlyPending) {
    const pendingRow = html('div', 'margin-top:6px;');
    const pendingBtn = html(
      'button',
      onlyPending
        ? 'height:18px;padding:0 6px;background:#9a493b;border-color:#9a493b;color:#f5f3ec;'
        : 'height:18px;padding:0 6px;',
      t('host.filter.pending', {count:pendingCount}),
    );
    pendingBtn.type = 'button';
    pendingBtn.setAttribute('aria-pressed', String(Boolean(onlyPending)));
    pendingBtn.addEventListener('click', (event) => { event.stopPropagation(); onToggleOnlyPending(); });
    pendingRow.appendChild(pendingBtn);
    panel.appendChild(pendingRow);
  }

  const grouped = new Map();
  for (const option of options) {
    const group = option.group || '其他';
    if (!grouped.has(group)) grouped.set(group, []);
    grouped.get(group).push(option);
  }
  const orderedGroups = [
    ...GROUP_ORDER.filter(g => grouped.has(g)),
    ...[...grouped.keys()].filter(g => !GROUP_ORDER.includes(g)),
  ];
  const showGroupHeadings = orderedGroups.length > 1 || (orderedGroups.length === 1 && orderedGroups[0] !== '其他');

  const displayChangeKind = (option) => option.kind.endsWith('·未细分')
    ? t('host.filter.unspecified', {group: translateLabel(option.group)})
    : translateLabel(option.label);
  for (const groupName of orderedGroups) {
    if (showGroupHeadings) {
      panel.appendChild(html('div', `margin-top:6px;font-size:10.5px;color:${MUTED};`, translateLabel(groupName)));
    }
    const grid = html('div');
    grid.className = 'kind-filter-options';
    for (const option of grouped.get(groupName)) {
      const shown = !hidden.has(option.kind);
      const button = html('button', '', displayChangeKind(option));
      button.type = 'button';
      button.dataset.kind = option.kind;
      button.setAttribute('aria-pressed', String(shown));
      button.appendChild(html('span', '', String(option.count))).className = 'kind-filter-count';
      button.addEventListener('click', (event) => { event.stopPropagation(); onToggle(option.kind, !shown); });
      grid.appendChild(button);
    }
    panel.appendChild(grid);
  }
  bar.appendChild(panel);
  return bar;
}
