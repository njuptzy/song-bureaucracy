// TimeScape 式存续线布局。对象身份、存续期与优先级由模型负责，本模块不推断史实。
// 名称、图标与存续线作为一个对象采样；全时期数据不等于把全部对象压入一屏。
import { TIMESCAPE_SEMANTICS, timescapeSemanticStage, timescapeExcerpt, timescapeEventText, timescapeEventPriority, timescapeExactEvents } from "./timescape_semantics.js";

const MAX_FONT_SIZE = 25;
const TEXT_ASCENT = 0.98;
const TEXT_DESCENT = 0.28;
const MARKER_RADIUS = 8; // Selected circle radius 7 plus its visible stroke.
const LABEL_PADDING = 2;
const ROUTE_CLEARANCE = LABEL_PADDING + 1; // Overview label padding + router clearance.
const MARKER_LABEL_GAP = MARKER_RADIUS + ROUTE_CLEARANCE + 1;
const MAX_LABEL_HEIGHT = MAX_FONT_SIZE * (TEXT_ASCENT + TEXT_DESCENT);

export const TIMESCAPE_GEOMETRY = Object.freeze({
  // A pinned row must clear the preceding event circle as well as its own
  // largest possible name. These distances come from actual glyph geometry.
  rowHeight: Math.ceil(MAX_LABEL_HEIGHT + MARKER_LABEL_GAP + MARKER_RADIUS + LABEL_PADDING),
  top: Math.ceil(MAX_LABEL_HEIGHT + MARKER_LABEL_GAP + LABEL_PADDING),
  bottom: MARKER_RADIUS,
  linePadding: MARKER_RADIUS,
  lifelinePadding: 1.5, // Covers a selected 2.1px stroke, without reserving a tall row.
  labelPadding: LABEL_PADDING,
  labelLineGap: ROUTE_CLEARANCE + 1,
  markerLabelGap: MARKER_LABEL_GAP,
  recentRows: 20,
});

const compareKeys = (a, b) => String(a).localeCompare(String(b), "en", { numeric: true });
const scoreOf = (object) => Number.isFinite(Number(object.priority)) ? Number(object.priority) : 0;
const unknownCategory = (value) => !value || /^(unknown|unclassified|未分类|未知|未定|其他)$/i.test(String(value));
const domainOf = (object) => unknownCategory(object.category) ? null : String(object.category);
const typeOf = (object) => String(object.type || "unknown");
const finiteAtLeast = (value, minimum, fallback) => Number.isFinite(Number(value))
  ? Math.max(minimum, Number(value)) : fallback;

function measuredWidth(title, object, measureText) {
  const measured = typeof measureText === "function" ? measureText(title, object) : null;
  const width = typeof measured === "number" ? measured : measured?.width;
  if (Number.isFinite(width) && width >= 0) return Math.max(1, width);
  // 调用者应传入与画布字体一致的 measureText；无 DOM 时提供保守的中文宽度估计。
  return Math.max(1, [...title].reduce((sum, char) => sum + (/\p{Script=Han}/u.test(char) ? 1 : 0.56) * (object.fontSize || 16), 0));
}

// Online TimeScape's getBaseSize: max(normalizedWeight ** 0.3 * 25, 12).
// The existing evidence-based priority is unchanged; this maps it to visual size.
export function timescapeFontSize(priority, minimum, maximum) {
  const normalized = maximum > minimum ? Math.max(0, Math.min(1, (priority-minimum)/(maximum-minimum))) : 0.5;
  return Math.round(Math.max(12, Math.pow(normalized, 0.3)*MAX_FONT_SIZE)*10)/10;
}

function visibleSegments(object, from, to) {
  return (object.segments || []).flatMap((segment) => {
    if (segment.start == null || segment.end == null) return [];
    const start = Number(segment.start);
    const end = Number(segment.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end <= from || start >= to) return [];
    return [{
      ...segment,
      start: Math.max(start, from),
      end: Math.min(end, to),
      clippedStart: start < from,
      clippedEnd: end > to,
    }];
  }).sort((a, b) => a.start - b.start || a.end - b.end);
}

function markerYears(object, from = -Infinity, to = Infinity) {
  return [...new Set([...(object.markerYears || []), ...timescapeExactEvents(object.semanticEvents, from, to).map(event => event.year)].filter((year) => year != null)
    .map(Number).filter((year) => Number.isFinite(year) && year >= from && year < to))]
    .sort((a, b) => a - b);
}

// 只在完全同分的候选中补偿领域/对象种类覆盖，不让配额越过重要性排序。
// 未知类别取当前领域覆盖的平均值，既不被排除，也不因“未知”获得特殊奖励。
function priorityOrder(objects) {
  const sorted = objects.slice().sort((a, b) => scoreOf(b) - scoreOf(a) || compareKeys(a.key, b.key));
  const domains = new Set(sorted.map(domainOf).filter(Boolean));
  const domainCounts = new Map();
  const typeCounts = new Map();
  let knownCount = 0;
  const result = [];
  for (let start = 0; start < sorted.length;) {
    let end = start + 1;
    while (end < sorted.length && scoreOf(sorted[end]) === scoreOf(sorted[start])) end += 1;
    const queues = new Map();
    for (let i = start; i < end; i += 1) {
      const object = sorted[i];
      const domain = domainOf(object);
      const type = typeOf(object);
      const key = JSON.stringify([domain, type]);
      if (!queues.has(key)) queues.set(key, { domain, type, items: [], cursor: 0 });
      queues.get(key).items.push(object);
    }
    const queueList = [...queues.values()];
    for (let i = start; i < end; i += 1) {
      let best = null;
      let bestCoverage = Infinity;
      let bestTypeCoverage = Infinity;
      for (const queue of queueList) {
        if (queue.cursor === queue.items.length) continue;
        const coverage = queue.domain == null
          ? knownCount / Math.max(1, domains.size)
          : (domainCounts.get(queue.domain) || 0);
        const typeCoverage = typeCounts.get(queue.type) || 0;
        if (!best || coverage < bestCoverage || (coverage === bestCoverage && (
          typeCoverage < bestTypeCoverage || (typeCoverage === bestTypeCoverage
            && compareKeys(queue.items[queue.cursor].key, best.items[best.cursor].key) < 0)
        ))) {
          best = queue;
          bestCoverage = coverage;
          bestTypeCoverage = typeCoverage;
        }
      }
      const object = best.items[best.cursor++];
      result.push(object);
      if (best.domain != null) {
        knownCount += 1;
        domainCounts.set(best.domain, (domainCounts.get(best.domain) || 0) + 1);
      }
      typeCounts.set(best.type, (typeCounts.get(best.type) || 0) + 1);
    }
    start = end;
  }
  return result;
}

function radicalInverse(index) {
  let result = 0;
  let denominator = 2;
  while (index > 0) {
    result += (index % 2) / denominator;
    index = Math.floor(index / 2);
    denominator *= 2;
  }
  return result;
}

function distributedOrder(ordered, focusKey, related) {
  const distributed = ordered.map((object, rank) => ({ object, position: radicalInverse(rank + 1) }))
    .sort((a, b) => a.position - b.position || compareKeys(a.object.key, b.object.key))
    .map(({ object }) => object);
  const focusIndex = distributed.findIndex((object) => object.key === focusKey);
  if (focusIndex < 0 || !related.size) return distributed;
  // 相关对象靠近焦点，原来在焦点上方/下方的相对关系仍保留。x 不参与此操作。
  const above = [];
  const below = [];
  const remaining = [];
  let insertAt = 0;
  distributed.forEach((object, index) => {
    if (index === focusIndex) insertAt = remaining.length;
    else if (related.has(object.key)) (index < focusIndex ? above : below).push(object);
    else remaining.push(object);
  });
  remaining.splice(insertAt, 0, ...above, distributed[focusIndex], ...below);
  return remaining;
}

function horizontalGeometry(object, from, to, width) {
  const yearToX = (year) => ((year - from) / (to - from)) * width;
  const intervals = object.visibleSegments.map((segment) => ({
    ...segment,
    x1: yearToX(segment.start),
    x2: yearToX(segment.end),
  }));
  // 被固定但在窗口外/未定年的对象只给标签，不虚构存续线。
  const markerXs = (object.visibleMarkerYears || []).map(yearToX);
  const fallbackStart = markerXs[0] ?? (() => {
    const datedStarts = (object.segments || []).filter((segment) => segment.start != null)
      .map((segment) => Number(segment.start)).filter(Number.isFinite);
    return datedStarts.length && Math.min(...datedStarts) >= to ? width : 0;
  })();
  const labelXs = [];
  const placeLabel = (start) => {
    const labelX = Math.max(0, Math.min(start + 2, width - object.labelWidth));
    const previousIndex = labelXs.length - 1;
    // Nearby periods may share one complete identity instead of overlapping
    // duplicate names. The real periods themselves are never joined.
    if (previousIndex >= 0 && labelX < labelXs[previousIndex] + object.labelWidth + TIMESCAPE_GEOMETRY.labelPadding * 2) return previousIndex;
    labelXs.push(labelX);
    return labelXs.length - 1;
  };
  for (const interval of intervals) interval.labelIndex = placeLabel(interval.x1);
  if (!labelXs.length) placeLabel(fallbackStart);
  return { intervals, markerXs, labelXs, labelX: labelXs[0], labelWidth: object.labelWidth };
}

function mergedIntervals(intervals) {
  const ordered = intervals.slice().sort((a, b) => a.start - b.start || a.end - b.end);
  const result = [];
  for (const interval of ordered) {
    const last = result.at(-1);
    if (last && interval.start <= last.end) last.end = Math.max(last.end, interval.end);
    else result.push({ ...interval });
  }
  return result;
}

function intervalsOverlap(a, b) {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i].start < b[j].end && b[j].start < a[i].end) return true;
    if (a[i].end <= b[j].start) i += 1;
    else j += 1;
  }
  return false;
}

function packReferenceRows(objects) {
  const rows = [];
  for (const object of objects) {
    // Reference rows reuse non-overlapping real periods; screen-space names are
    // sampled separately after projection. A long name must not redefine time.
    const intervals = mergedIntervals([
      ...object.visibleSegments.map(s => ({start:s.start,end:s.end})),
      ...object.visibleMarkerYears.map(year => ({start:year,end:year+1e-7})),
    ]);
    let row = -1;
    for (let candidate = rows.length - 1; candidate >= Math.max(0, rows.length - TIMESCAPE_GEOMETRY.recentRows); candidate -= 1) {
      if (!intervalsOverlap(rows[candidate], intervals)) {
        row = candidate;
        break;
      }
    }
    if (row < 0) {
      row = rows.length;
      rows.push(intervals);
    } else rows[row] = mergedIntervals([...rows[row], ...intervals]);
    object.referenceRow = row;
  }
  return rows.length;
}

export function timescapeLabelObstacles(item) {
  const { linePadding, lifelinePadding, labelPadding } = TIMESCAPE_GEOMETRY;
  return [
    // Preserve the original line instead of clipping a continuous period into
    // anonymous fragments wherever another object's name crosses it.
    ...(item.intervals || []).map(interval => ({
      x1: interval.x1,
      x2: interval.x2,
      y1: item.y - lifelinePadding,
      y2: item.y + lifelinePadding,
    })),
    ...(item.showMarkers ? item.markerXs : []).map((x) => ({
      x1: x - linePadding,
      x2: x + linePadding,
      y1: item.y - linePadding,
      y2: item.y + linePadding,
    })),
    ...(item.labels || [{box:item.labelBox}]).map(({box}) => ({
      x1: box.x1 - labelPadding,
      x2: box.x2 + labelPadding,
      y1: box.y1 - labelPadding,
      y2: box.y2 + labelPadding,
    })),
  ];
}

class GeometryIndex {
  constructor() {
    this.cells = new Map();
  }

  keys(rectangle) {
    const keys = [];
    for (let y = Math.floor(rectangle.y1 / 32); y <= Math.floor(rectangle.y2 / 32); y += 1) {
      for (let x = Math.floor(rectangle.x1 / 128); x <= Math.floor(rectangle.x2 / 128); x += 1) keys.push(`${x}:${y}`);
    }
    return keys;
  }

  overlaps(rectangles) {
    for (const rectangle of rectangles) {
      const seen = new Set();
      for (const key of this.keys(rectangle)) {
        for (const other of this.cells.get(key) || []) {
          if (seen.has(other)) continue;
          seen.add(other);
          if (rectangle.x1 < other.x2 && other.x1 < rectangle.x2
            && rectangle.y1 < other.y2 && other.y1 < rectangle.y2) return true;
        }
      }
    }
    return false;
  }

  nearby(rectangle) {
    const seen = new Set();
    const result = [];
    for (const key of this.keys(rectangle)) {
      for (const other of this.cells.get(key) || []) {
        if (seen.has(other)) continue;
        seen.add(other);
        if (rectangle.x1 < other.x2 && other.x1 < rectangle.x2
          && rectangle.y1 <= other.y2 && other.y1 <= rectangle.y2) result.push(other);
      }
    }
    return result;
  }

  insert(rectangles) {
    for (const rectangle of rectangles) {
      for (const key of this.keys(rectangle)) {
        if (!this.cells.has(key)) this.cells.set(key, []);
        this.cells.get(key).push(rectangle);
      }
    }
  }
}

function fillNearestGap(item, geometry, contentHeight) {
  const rectangles = timescapeLabelObstacles(item);
  const minY = Math.min(...rectangles.map(rectangle => rectangle.y1));
  const maxY = Math.max(...rectangles.map(rectangle => rectangle.y2));
  // A whole object's height is the maximum displacement, not a new row or a
  // growing search radius. Its original reference position remains available.
  const radius = maxY - minY;
  const low = Math.max(-radius, -minY);
  const high = Math.min(radius, contentHeight - Math.max(maxY, item.y + TIMESCAPE_GEOMETRY.bottom));
  if (low > high) return null;
  const offsets = new Set([0, low, high]);
  const epsilon = 1e-7;
  for (const rectangle of rectangles) {
    const band = { ...rectangle, y1: rectangle.y1 + low, y2: rectangle.y2 + high };
    // Only cells in this object's bounded vertical neighborhood are queried.
    // Every horizontally intersecting obstacle forbids an open offset interval.
    for (const other of geometry.nearby(band)) {
      const forbiddenStart = other.y1 - rectangle.y2;
      const forbiddenEnd = other.y2 - rectangle.y1;
      if (forbiddenStart >= low && forbiddenStart <= high) offsets.add(Math.max(low, forbiddenStart - epsilon));
      if (forbiddenEnd >= low && forbiddenEnd <= high) offsets.add(Math.min(high, forbiddenEnd + epsilon));
    }
  }
  const nearestFirst = [...offsets].filter(offset => offset >= low && offset <= high)
    .sort((a, b) => Math.abs(a) - Math.abs(b) || a - b);
  for (const offset of nearestFirst) {
    const shiftedRectangles = rectangles.map(rectangle => ({
      ...rectangle, y1: rectangle.y1 + offset, y2: rectangle.y2 + offset,
    }));
    // Keep the same exact geometry predicate as strict sampling; boundary
    // candidates alone are not sufficient under floating-point arithmetic.
    if (geometry.overlaps(shiftedRectangles)) continue;
    const labels = item.labels.map(label => ({
      ...label,
      y: label.y + offset,
      box: { ...label.box, y1: label.box.y1 + offset, y2: label.box.y2 + offset },
    }));
    return {
      item: {
        ...item,
        y: item.y + offset,
        labelY: item.labelY + offset,
        labels,
        labelBox: labels[0].box,
        verticalOffset: offset,
      },
      rectangles: shiftedRectangles,
    };
  }
  return null;
}

function addSemanticDetails(items, geometry, { from, to, timeWidth, contentWidth, contentHeight, selectedEventId, measureText }) {
  const fontSize = TIMESCAPE_SEMANTICS.fontSize;
  const lineHeight = Math.ceil(fontSize * (TEXT_ASCENT + TEXT_DESCENT)) + 5;
  const gap = TIMESCAPE_GEOMETRY.markerLabelGap;
  // Bodies occupy only free space after identity sampling. They never move or
  // suppress another object's name/lifetime and never enlarge the canvas.
  const place = (item, texts, anchorX, preferredY, maxWidth) => {
    for (const text of [...new Set(texts)].filter(Boolean)) {
      const width = measuredWidth(text, {...item,fontSize}, measureText);
      if (width > Math.min(maxWidth, contentWidth - 4)) continue;
      const xs = [anchorX + gap, anchorX - gap - width];
      const ys = [preferredY, item.y + gap + fontSize * TEXT_ASCENT,
        preferredY - lineHeight, item.y + gap + fontSize * TEXT_ASCENT + lineHeight,
        preferredY - lineHeight * 2];
      for (const y of ys) for (const x of xs) {
        const box = {x1:x,x2:x+width,y1:y-fontSize*TEXT_ASCENT,y2:y+fontSize*TEXT_DESCENT};
        const obstacle = {x1:box.x1-2,x2:box.x2+2,y1:box.y1-2,y2:box.y2+2};
        if (obstacle.x1 < 0 || obstacle.x2 > contentWidth || obstacle.y1 < 0 || obstacle.y2 > contentHeight || geometry.overlaps([obstacle])) continue;
        geometry.insert([obstacle]);
        return {text,x,y,box,fontSize};
      }
    }
    return null;
  };
  const eventOrder = (a,b) => timescapeEventPriority(b,selectedEventId)-timescapeEventPriority(a,selectedEventId)
    || Number(a.year || 0)-Number(b.year || 0) || compareKeys(a.id,b.id);
  const objectOrder = items.slice().sort((a,b) => {
    const aSelected = (a.semanticEvents || []).some(event => selectedEventId != null && String(event.id) === String(selectedEventId));
    const bSelected = (b.semanticEvents || []).some(event => selectedEventId != null && String(event.id) === String(selectedEventId));
    return Number(bSelected)-Number(aSelected) || scoreOf(b)-scoreOf(a) || compareKeys(a.key,b.key);
  });
  // Detailed event labels first, so a summary cannot take the selected event's
  // only free text slot. Same-year events remain in semanticEvents even when
  // only a subset of their labels fits; no synthetic averaged date is used.
  for (const item of objectOrder) {
    if (item.semanticStage !== "events") continue;
    for (const event of timescapeExactEvents(item.semanticEvents,from,to).slice().sort(eventOrder)) {
      const fullText = timescapeEventText(event);
      if (!fullText) continue;
      const year = Number(event.year), x = (year-from)/(to-from)*timeWidth;
      const date = String(event.time || `${year}年`);
      const placement = place(item,[`${date} · ${fullText}`,`${date} · ${timescapeExcerpt(fullText,TIMESCAPE_SEMANTICS.briefCharacters)}`],x,item.labelY,TIMESCAPE_SEMANTICS.annotationWidth);
      if (!placement) continue;
      const segment = item.intervals.find(interval => year >= interval.start && year < interval.end);
      const labelIndex = segment?.labelIndex ?? item.labels.reduce((best,label,index) => Math.abs(label.x-x)<Math.abs(item.labels[best].x-x)?index:best,0);
      item.annotations.push({...placement,eventId:event.id,year,time:event.time,fullText,labelIndex,anchorX:x});
    }
  }
  for (const item of objectOrder) {
    if (item.semanticStage === "name") continue;
    const events = (item.semanticEvents || []).filter(event => timescapeEventText(event)).slice().sort(eventOrder);
    const event = events.find(event => !item.annotations.some(label => String(label.eventId) === String(event.id))) || events[0];
    if (!event || item.annotations.some(label => String(label.eventId) === String(event.id))) continue;
    const fullText = timescapeEventText(event);
    const placement = place(item,[TIMESCAPE_SEMANTICS.summaryCharacters,24,16].map(length => timescapeExcerpt(fullText,length)),item.labelBox.x2,item.labelY,TIMESCAPE_SEMANTICS.summaryWidth);
    if (placement) item.summary = {...placement,eventId:event.id,year:event.year,time:event.time,fullText,labelIndex:0};
  }
}

/**
 * width 是未缩放绘图区宽度，range 为 [from, to)，segments.end 同为排除式终点。
 * 返回 y 为存续线中心，labelY 为文字基线；横向内容宽度可能因完整标签而超过视口。
 * timeWidth 始终是年份轴宽度；超长标签只增加 contentWidth，不改变年份比例尺。
 * 参考行来自传入对象的完整时间域，改变 range 只裁切 x，不重新分配参考行。
 * markerYears 传入所有精确事件年份，包含存续段外的事件；筛选类别不应改变此数组。
 * items 是名称、图标和存续线一起接受的非重叠子集，省略对象仍留在源模型/列表中。
 * labels 的每项为 {x,y,box}，y 是文字基线；interval.labelIndex 指向相应标识。
 * 独立存续段各有标识，只有相邻标识相碰时才共用，绝不因此合并存续段。
 * pinnedKeys 应包含已选对象及已选事件的全部端点；focusKey 本身自动固定。
 * fillGaps 二次补空只平移严格采样落选对象，最多一个对象高度；已接受对象不动。
 * referenceY 保留投影位置，verticalOffset 记录补空位移；x 与真实年份完全不变。
 */
export function layoutTimescape(objects, {
  range = [960, 1280],
  width = 1000,
  height = 500,
  zoom = 1,
  pinnedKeys = [],
  relatedKeys = [],
  focusKey = null,
  showMarkers = false,
  semanticZoom = 1,
  selectedEventId = null,
  fillGaps = true,
  measureText,
} = {}) {
  const from = Number(range[0]);
  const to = Number(range[1]);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw new RangeError("range 必须是递增的有限年份区间");
  const { rowHeight, top, bottom, labelLineGap, markerLabelGap } = TIMESCAPE_GEOMETRY;
  const semanticStage = timescapeSemanticStage(semanticZoom);
  const pins = new Set(pinnedKeys);
  if (focusKey != null) pins.add(focusKey);
  const related = new Set(relatedKeys);
  const seenKeys = new Set();
  const referenceObjects = [];
  const scores = (objects || []).map(scoreOf);
  const minimumScore = Math.min(...scores), maximumScore = Math.max(...scores);
  for (const object of objects || []) {
    if (object.key == null || seenKeys.has(object.key)) continue;
    seenKeys.add(object.key);
    const segments = visibleSegments(object, -Infinity, Infinity);
    const markers = markerYears(object);
    if (!segments.length && !markers.length && !pins.has(object.key)) continue;
    const title = String(object.title || "");
    const fontSize = timescapeFontSize(scoreOf(object), minimumScore, maximumScore);
    const contextTitle = String(object.contextTitle || '');
    const textWidth = measuredWidth(title, {...object,fontSize}, measureText);
    const contextFontSize = 11;
    const contextWidth = contextTitle ? measuredWidth(contextTitle, {...object,fontSize:contextFontSize}, measureText) : 0;
    referenceObjects.push({
      ...object,
      title,
      fontSize,
      iconSize: fontSize,
      textWidth,
      contextTitle,
      contextFontSize,
      contextWidth,
      visibleSegments: segments,
      visibleMarkerYears: markers,
      labelWidth: fontSize + 3 + textWidth + (contextTitle ? 6+contextWidth : 0),
    });
  }
  const minimumWidth = finiteAtLeast(width, 1, 1000);
  const scaleZoom = finiteAtLeast(zoom, 1, 1);
  const timeWidth = minimumWidth * scaleZoom;
  const contentWidth = referenceObjects.reduce((value, object) => Math.max(value, object.labelWidth + 6), timeWidth);
  const viewportHeight = finiteAtLeast(height, rowHeight, 500);
  const orderedReference = priorityOrder(referenceObjects);
  const distributed = distributedOrder(orderedReference, focusKey, related);
  const rowCount = packReferenceRows(distributed);
  const orderedPins = referenceObjects.filter((object) => pins.has(object.key))
    .sort((a, b) => a.referenceRow - b.referenceRow || compareKeys(a.key, b.key));
  const pinnedRows = orderedPins.map((object) => object.referenceRow);
  const pinnedOrder = new Map(orderedPins.map((object, index) => [object.key, index]));
  const ordered = orderedReference.filter((object) => {
    object.visibleSegments = visibleSegments(object, from, to);
    object.visibleMarkerYears = markerYears(object, from, to);
    return object.visibleSegments.length || object.visibleMarkerYears.length || pins.has(object.key);
  });
  const candidates = ordered;
  const scaleY = rowCount > 1 ? (Math.max(0, viewportHeight - top - bottom) * scaleZoom) / (rowCount - 1) : 0;
  // 对固定对象行增加恒定间距，而不是按比例反复挤压；增高/缩放后的距离只增不减。
  const rowY = [];
  let pinCursor = 0;
  for (let row = 0; row < rowCount; row += 1) {
    while (pinCursor < pinnedRows.length && pinnedRows[pinCursor] <= row) pinCursor += 1;
    rowY[row] = top + row * scaleY + Math.max(0, pinCursor - 1) * rowHeight;
  }
  const positioned = new Map(candidates.map((object) => {
    const { visibleSegments: _visibleSegments, visibleMarkerYears: _visibleMarkerYears, referenceRow, labelWidth: _labelWidth, ...original } = object;
    // 即使两个固定对象在全局参考域共用一行，宽时间窗压缩标签后也仍各有独立空间。
    const y = pins.has(object.key)
      ? top + referenceRow * scaleY + pinnedOrder.get(object.key) * rowHeight
      : rowY[referenceRow];
    const horizontal = horizontalGeometry(object, from, to, timeWidth);
    const markersVisible = showMarkers || semanticZoom >= TIMESCAPE_SEMANTICS.markersZoom || pins.has(object.key);
    // Keep even a selected event circle and the route's expanded label obstacle
    // below this object's text. Moving only the route would leave glyphs on text.
    const labelGap = markersVisible ? markerLabelGap : labelLineGap;
    const labelY = y - labelGap - object.fontSize * TEXT_DESCENT;
    const labels = horizontal.labelXs.map(x => ({
      x,
      y: labelY,
      box: {x1:x,x2:x+horizontal.labelWidth,y1:labelY-object.fontSize*TEXT_ASCENT,y2:labelY+object.fontSize*TEXT_DESCENT},
    }));
    return [object.key, {
      ...original,
      ...horizontal,
      semanticStage,
      summary: null,
      annotations: [],
      row: referenceRow,
      y,
      referenceY: y,
      verticalOffset: 0,
      labelY,
      labels,
      labelHeight: object.fontSize * (TEXT_ASCENT + TEXT_DESCENT),
      labelBox: labels[0].box,
      showMarkers: markersVisible,
      pinned: pins.has(object.key),
      related: related.has(object.key),
      outOfRange: object.visibleSegments.length === 0 && object.visibleMarkerYears.length === 0,
      noVisibleLife: object.visibleSegments.length === 0,
    }];
  }));
  const geometry = new GeometryIndex();
  const items = [];
  const pinned = ordered.filter((object) => pins.has(object.key));
  for (const object of pinned) {
    const item = positioned.get(object.key);
    geometry.insert(timescapeLabelObstacles(item));
    items.push(item);
  }
  const remainder = ordered.filter((object) => !pins.has(object.key));
  const samplingOrder = [
    ...remainder.filter((object) => related.has(object.key)),
    ...remainder.filter((object) => !related.has(object.key)),
  ];
  const rejected = [];
  for (const object of samplingOrder) {
    const item = positioned.get(object.key);
    const rectangles = timescapeLabelObstacles(item);
    // Only accepted whole objects reserve screen space. Thin line geometry
    // prevents text crossings without giving a lifespan a label-height band.
    if (!geometry.overlaps(rectangles)) {
      items.push(item);
      geometry.insert(rectangles);
    } else rejected.push(item);
  }
  const contentHeight = Math.max(viewportHeight, (rowY.at(-1) ?? top) + bottom);
  if (fillGaps) {
    // Complete strict sampling first, then fill remaining gaps in its priority
    // order. This preserves all accepted keys/positions and every fixed pin.
    for (const original of rejected) {
      const placement = fillNearestGap(original, geometry, contentHeight);
      if (!placement) continue;
      items.push(placement.item);
      positioned.set(original.key, placement.item);
      geometry.insert(placement.rectangles);
    }
  }
  addSemanticDetails(items, geometry, {from,to,timeWidth,contentWidth,contentHeight,selectedEventId,measureText});
  items.sort((a, b) => a.y - b.y || compareKeys(a.key, b.key));
  return {
    items,
    positionsByKey: positioned,
    contentWidth,
    timeWidth,
    contentHeight,
    totalCandidates: candidates.length,
    omittedCount: candidates.length - items.length,
    rowHeight,
    referenceRowCount: rowCount,
  };
}

export const TIMESCAPE_EVENT_CATEGORIES = Object.freeze(["name", "structure", "staff", "duty"]);

/**
 * 全量事件统计独立于线条采样。模糊纪年保留原事件，不摊成小数或伪造精确年。
 * 分箱固定在公历整数边界；start/end 是当前窗口中的绘图区间（右端排除），
 * labelStart/labelEnd 是完整分箱的整数年标签（末年包含），不随浮点缩放边界漂移。
 */
export function aggregateTimescapeEvents(events, {
  range = [960, 1280],
  binYears = 1,
  category = null,
} = {}) {
  const from = Number(range[0]);
  const to = Number(range[1]);
  const step = Number(binYears);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw new RangeError("range 必须是递增的有限年份区间");
  if (!Number.isFinite(step) || step < 1 || !Number.isInteger(step)) throw new RangeError("binYears 必须是正整数");
  const firstBinStart = Math.floor(from / step) * step;
  const bins = Array.from({ length: Math.ceil((to - firstBinStart) / step) }, (_, index) => {
    const binStart = firstBinStart + index * step;
    const binEnd = binStart + step;
    return {
      start: Math.max(from, binStart),
      end: Math.min(to, binEnd),
      labelStart: binStart,
      labelEnd: binEnd - 1,
      clippedStart: binStart < from,
      clippedEnd: binEnd > to,
      counts: { name: 0, structure: 0, staff: 0, duty: 0 },
      eventIds: [],
      total: 0,
    };
  });
  const seen = new Set();
  const uncertainEvents = [];
  let exactCount = 0;
  for (const event of events || []) {
    if (!TIMESCAPE_EVENT_CATEGORIES.includes(event.category) || (category != null && event.category !== category)) continue;
    const key = event.id == null ? event : String(event.id);
    if (seen.has(key)) continue;
    seen.add(key);
    const year = event.year == null ? NaN : Number(event.year);
    const endYear = event.endYear == null ? year : Number(event.endYear);
    const exact = ["exact", "pre_song"].includes(event.timeType)
      && Number.isFinite(year) && (!Number.isFinite(endYear) || endYear === year);
    if (exact) {
      if (year < from || year >= to) continue;
      const bin = bins[Math.floor((year - firstBinStart) / step)];
      bin.counts[event.category] += 1;
      bin.eventIds.push(event.id);
      bin.total += 1;
      exactCount += 1;
    } else {
      // 只排除可以确定在视窗外的区间；完全未定年者仍留在“时间未明”集合中。
      const startYear = event.startYear == null ? NaN : Number(event.startYear);
      const dated = [startYear, year, endYear].filter(Number.isFinite);
      if (dated.length && (Math.max(...dated) < from || Math.min(...dated) >= to)) continue;
      uncertainEvents.push(event);
    }
  }
  return {
    bins,
    categories: [...TIMESCAPE_EVENT_CATEGORIES],
    exactCount,
    uncertainCount: uncertainEvents.length,
    uncertainEvents,
  };
}
