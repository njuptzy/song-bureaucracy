/**
 * 左栏时间线“变化类型”筛选：只列当前机构记载里出现过的类型（附条数），默认全选，
 * 取消勾选的类型从列表中隐去。隐藏集合与弹层开合由宿主（时间线面板）持有、跨重绘与切换机构保留；
 * 本模块只负责整理选项、过滤记载与绘制筛选条。
 */

const INK = '#563905', MUTED = '#918069';
// 类型名称取记载事件类型字段的标签表（与编辑表单一致）；表外的类型按“一般记载”显示，与记载行左侧的类型标签一致
const FALLBACK_LABEL = '一般记载';
const kindOf = (event) => event?.kind || 'record';

/**
 * 统计一组记载里出现过的变化类型，按标签表顺序排列，标签表以外的类型排在最后。
 * @param {Array<{kind?: string}>} events 时间线记载（已含继承记载）
 * @param {Record<string, string>} labels 事件类型 → 中文标签
 * @returns {Array<{kind: string, label: string, count: number}>} 筛选选项
 */
export function timelineKindOptions(events, labels = {}) {
  const counts = new Map();
  for (const event of events || []) counts.set(kindOf(event), (counts.get(kindOf(event)) || 0) + 1);
  const order = Object.keys(labels);
  const rank = (kind) => (order.includes(kind) ? order.indexOf(kind) : order.length);
  return [...counts].map(([kind, count]) => ({ kind, label: labels[kind] || FALLBACK_LABEL, count }))
    .sort((a, b) => rank(a.kind) - rank(b.kind) || a.kind.localeCompare(b.kind));
}

/**
 * 去掉被隐藏类型的记载；未隐藏任何类型时原样返回。
 * @param {Array<{kind?: string}>} events 时间线记载
 * @param {Set<string>} hidden 被取消勾选的事件类型
 * @returns {Array<object>} 保留的记载
 */
export function filterTimelineEvents(events, hidden) {
  return hidden?.size ? events.filter((event) => !hidden.has(kindOf(event))) : events;
}

/**
 * 绘制筛选条：右端“变化类型 ▾”文字按钮，展开后为勾选列表。
 * @param {object} options
 * @param {Document} options.document 所属文档
 * @param {Array<{kind: string, label: string, count: number}>} options.options 当前机构的类型选项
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
  if (onlyPending) bar.appendChild(html('span', 'color:#9a493b;', '仅待核'));
  else if (hiddenCount) bar.appendChild(html('span', `color:${MUTED};`, `已隐藏 ${hiddenCount} 类`));
  const trigger = textAction(`变化类型 ${open ? '▴' : '▾'}`, () => onOpenChange(!open), open || hiddenCount > 0 || onlyPending);
  trigger.setAttribute('aria-haspopup', 'true');
  trigger.setAttribute('aria-expanded', String(open));
  trigger.title = '按变化类型或待核状态筛选左栏记载';
  bar.appendChild(trigger);
  if (!open) return bar;

  // 选择弹层：与年内月份、截面比较弹层同一套样式（纸纹底、深褐细框、方角小格，选中格填深褐），样式见 styles/canvas.css
  const panel = html('div');
  panel.className = 'timeline-kind-filter-panel';
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', '按变化类型筛选');
  panel.addEventListener('keydown', (event) => { if (event.key === 'Escape') onOpenChange(false); });
  const header = html('header');
  header.appendChild(html('span', '', '显示的变化类型'));
  const headerButton = (text, label, onClick, className) => {
    const button = html('button', '', text);
    button.type = 'button';
    button.className = className;
    button.setAttribute('aria-label', label);
    button.addEventListener('click', (event) => { event.stopPropagation(); onClick(); });
    return button;
  };
  if (hiddenCount || onlyPending) header.appendChild(headerButton('全选', '显示全部类型', onShowAll, 'kind-filter-all'));
  header.appendChild(headerButton('×', '关闭', () => onOpenChange(false), 'kind-filter-close'));
  panel.appendChild(header);
  if (pendingCount > 0 && onToggleOnlyPending) {
    const pendingRow = html('div', 'margin-top:6px;');
    const pendingBtn = html(
      'button',
      onlyPending
        ? 'height:18px;padding:0 6px;background:#9a493b;border-color:#9a493b;color:#f5f3ec;'
        : 'height:18px;padding:0 6px;',
      `仅看待核 (${pendingCount})`,
    );
    pendingBtn.type = 'button';
    pendingBtn.setAttribute('aria-pressed', String(Boolean(onlyPending)));
    pendingBtn.addEventListener('click', (event) => { event.stopPropagation(); onToggleOnlyPending(); });
    pendingRow.appendChild(pendingBtn);
    panel.appendChild(pendingRow);
  }
  const grid = html('div');
  grid.className = 'kind-filter-options';
  for (const option of options) {
    const shown = !hidden.has(option.kind);
    const button = html('button', '', option.label);
    button.type = 'button';
    button.dataset.kind = option.kind;
    button.setAttribute('aria-pressed', String(shown));
    button.appendChild(html('span', '', String(option.count))).className = 'kind-filter-count';
    button.addEventListener('click', (event) => { event.stopPropagation(); onToggle(option.kind, !shown); });
    grid.appendChild(button);
  }
  panel.appendChild(grid);
  bar.appendChild(panel);
  return bar;
}
