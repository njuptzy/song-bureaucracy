/**
 * Draw the HTML record list inside the existing left-panel geometry.
 * Events, ordering, inherited records and relation semantics are supplied by the host.
 * onMeasure(contentHeight) may return a fitted viewport height; it owns the space
 * shared with the details panel. Navigation callbacks keep selection in the host.
 */
export function renderEntityTimelineContent({
  mount, bounds, fontFamily, entity, events = [], focused = null, eventFocused = null,
  selectedRange, yearActive = false, relationsByTimepoint = new Map(), entityMap,
  eventLabels = {}, selectedRelationId = null, previousScroll = null, evolutionActive = false,
  onMeasure, onScroll, onEventActivate, onEventFocus, onEventHover, onRelation, onLinkedEntity,
}) {
  if (!mount) return null;
  const document = mount.ownerDocument;
  const html = (tag, style = '', text = null) => {
    const element = document.createElement(tag);
    if (style) element.setAttribute('style', style);
    if (text != null) element.textContent = text;
    return element;
  };
  const viewport = html('div', `position:absolute;left:${bounds.x}px;top:${bounds.y}px;width:${bounds.width}px;height:${bounds.height}px;pointer-events:auto;`);
  viewport.className = 'entity-timeline-viewport';
  mount.appendChild(viewport);
  const scroll = html('div', `position:relative;height:100%;overflow-y:auto;overflow-x:hidden;box-sizing:border-box;padding:2px 4px 2px 2px;font-family:${fontFamily};color:#563905;`);
  viewport.appendChild(scroll);
  const measure = () => {
    scroll.style.height = 'auto';
    const contentHeight = Math.ceil(scroll.scrollHeight);
    scroll.style.height = '100%';
    const height = onMeasure?.(contentHeight);
    if (height != null && Number.isFinite(height)) viewport.style.height = `${Math.max(0, height)}px`;
  };
  for (const type of ['wheel', 'pointerdown', 'mousedown', 'dblclick']) {
    scroll.addEventListener(type, (event) => event.stopPropagation());
  }
  if (!entity) {
    scroll.appendChild(html('div', 'font-size:12px;color:#756156;padding-top:6px;', '点选一个机构，这里列出它的逐条记载'));
    measure();
    return { viewport, scroll };
  }
  if (!events.length) {
    scroll.appendChild(html('div', 'font-size:12px;color:#756156;', '没有记载'));
    measure();
    return { viewport, scroll };
  }

  const [rangeStart, rangeEnd] = selectedRange;
  const LINE_X = 6, ROW_INDENT = 20, DOT = 9, DOT_CENTER_Y = 11;
  const list = html('div', `position:relative;padding-left:${ROW_INDENT}px;`);
  scroll.appendChild(list);
  let focusRow = null;
  let scrollState = null;
  const remember = (focusKey) => {
    scrollState = { entityId: entity.id, top: scroll.scrollTop, focusKey };
    onScroll?.(scrollState);
  };
  events.forEach((event, index) => {
    const isFocused = Boolean(focused && focused.ids.includes(event.id)) || Boolean(eventFocused?.ids.includes(Number(event.id)));
    const inYear = yearActive && event.year != null && Math.round(event.year) >= rangeStart && Math.round(event.year) <= rangeEnd;
    const dated = event.year != null;
    const rowYear = dated ? Math.round(event.year) : null;
    const first = index === 0, last = index === events.length - 1;
    const row = html('div', `position:relative;padding:3px 6px 6px;border-radius:0;${dated ? 'cursor:pointer;' : ''}`
      + (isFocused ? 'background:#91806914;box-shadow:inset 1px 0 #91806980;' : inYear ? 'background:#9180690a;' : ''));
    // 首条与末条分别截断竖线，保持逐条记载的原有编码。
    if (!(first && last)) {
      row.appendChild(html('span', `position:absolute;left:${LINE_X - ROW_INDENT - 0.75}px;width:1.5px;background:#918069;opacity:.55;`
        + (first ? `top:${DOT_CENTER_Y}px;bottom:0;` : last ? `top:0;height:${DOT_CENTER_Y}px;` : 'top:0;bottom:0;')));
    }
    row.appendChild(html('span', `position:absolute;left:${LINE_X - ROW_INDENT - DOT / 2}px;top:${DOT_CENTER_Y - DOT / 2}px;`
      + `width:${DOT}px;height:${DOT}px;border-radius:50%;box-sizing:border-box;`
      + (isFocused || inYear ? 'background:#563905;' : 'background:#918069;')));
    const raw = String(event.item.raw_time || '').trim();
    const yearText = dated ? `${rowYear}年` : '未详年份';
    const date = html('div', 'font-size:13px;line-height:16px;color:#918069;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;');
    date.appendChild(html('span', 'font-weight:700;', yearText));
    if (raw && raw !== yearText) date.appendChild(html('span', 'margin-left:8px;', raw));
    row.appendChild(date);
    const body = html('div', 'margin-top:3px;font-size:12.5px;line-height:1.6;color:#563905;');
    body.appendChild(html('span', 'display:inline-block;background:#563905;color:#fff;font-size:11px;line-height:17px;padding:0 4px;border-radius:2px;margin-right:6px;vertical-align:1px;', eventLabels[event.kind] || '记载'));
    body.appendChild(document.createTextNode(String(event.item.event || '未载事件').trim()));
    row.appendChild(body);
    const inherited = event.item.inheritedFrom ? entityMap.get(event.item.inheritedFrom.collectiveId) : null;
    if (inherited) {
      const sub = html('div', 'display:flex;align-items:baseline;gap:6px;margin:3px 0 0 14px;font-size:11.5px;line-height:1.5;color:#756156;');
      sub.appendChild(html('span', 'flex:none;background:#e6dcd4;color:#563905;font-size:10.5px;line-height:16px;padding:0 4px;border-radius:2px;', '随统称'));
      const name = html('span', 'color:#563905;cursor:pointer;border-bottom:1px dotted #91806999;', inherited.title);
      name.addEventListener('click', (pointer) => {
        pointer.stopPropagation();
        onLinkedEntity?.(inherited.id);
      });
      sub.appendChild(name);
      row.appendChild(sub);
    }
    for (const relation of relationsByTimepoint.get(event.id) || []) {
      const other = entityMap.get(relation.otherId);
      if (!other) continue;
      const sub = html('div', 'display:flex;align-items:baseline;gap:6px;margin:3px 0 0 14px;font-size:11.5px;line-height:1.5;color:#756156;');
      sub.appendChild(html('span', 'flex:none;background:#e6dcd4;color:#563905;font-size:10.5px;line-height:16px;padding:0 4px;border-radius:2px;', relation.label));
      const selectedRelation = selectedRelationId === relation.relation?.id;
      if (selectedRelation) sub.style.background = '#e6dcd4b3';
      const name = html('span', `color:#563905;cursor:pointer;border-bottom:1px dotted #91806999;${selectedRelation ? 'font-weight:600;' : ''}`, `${relation.outgoing ? '→ ' : '← '}${other.title}`);
      name.title = '查看这条关系：层级展开到两端，详情显示依据';
      name.addEventListener('click', (pointer) => {
        pointer.stopPropagation();
        remember(`${event.id}`);
        onRelation?.(relation.relation, rowYear);
      });
      sub.appendChild(name);
      row.appendChild(sub);
    }
    row.dataset.timepointId = String(event.id);
    if (evolutionActive) {
      row.addEventListener('mouseenter', () => onEventHover?.(event, true));
      row.addEventListener('mouseleave', () => onEventHover?.(event, false));
      // 保留捕获阶段：先联动沿革事件，再由有纪年的行执行主动跳年。
      row.addEventListener('click', () => {
        remember(`${event.id}`);
        onEventFocus?.(event, rowYear);
      }, { capture: true });
    }
    if (dated) {
      row.addEventListener('mouseenter', () => { if (!isFocused) row.style.background = '#91806918'; });
      row.addEventListener('mouseleave', () => { if (!isFocused) row.style.background = inYear ? '#9180690a' : ''; });
      row.addEventListener('click', (pointer) => {
        pointer.stopPropagation();
        remember(`${event.id}`);
        onEventActivate?.(event, rowYear);
      });
    }
    if (!focusRow && (isFocused || inYear)) focusRow = row;
    list.appendChild(row);
  });
  measure();
  const focusKey = eventFocused ? `event:${eventFocused.ids.join(',')}` : focused ? focused.ids.join(',') : yearActive ? `${rangeStart}-${rangeEnd}` : '';
  const keep = previousScroll?.entityId === entity.id ? previousScroll : null;
  scroll.scrollTop = keep?.top ?? 0;
  if (focusRow && keep?.focusKey !== focusKey) {
    // 两个 offset 均在 HTML 列表自己的坐标系内，不依赖画布的屏幕缩放。
    const target = list.offsetTop + focusRow.offsetTop - 8;
    const visible = target >= scroll.scrollTop && target + focusRow.offsetHeight <= scroll.scrollTop + scroll.clientHeight;
    if (!visible) scroll.scrollTop = target;
  }
  remember(focusKey);
  const fadeEdges = () => {
    const fadeTop = scroll.scrollTop > 1;
    const fadeBottom = scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 1;
    const mask = `linear-gradient(to bottom, ${fadeTop ? 'transparent 0, #000 6px' : '#000 0'}, ${fadeBottom ? '#000 calc(100% - 6px), transparent 100%' : '#000 100%'})`;
    scroll.style.maskImage = mask;
    scroll.style.webkitMaskImage = mask;
  };
  fadeEdges();
  scroll.addEventListener('scroll', () => {
    if (!viewport.isConnected) return;
    remember(scrollState.focusKey);
    fadeEdges();
  });
  return { viewport, scroll };
}
