const escapeSvg = (value) => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);

const finite = value => Number.isFinite(Number(value));
const coordinate = value => Number(value);

function safeImageHref(value) {
  const href = String(value ?? '').trim();
  // Icons are project assets. Escaping attributes alone does not make a
  // script URL safe, so reject executable schemes as well.
  const scheme = href.replace(/[\u0000-\u0020]/g, '').match(/^([a-z][a-z0-9+.-]*):/i)?.[1]?.toLowerCase();
  if (scheme && !['http', 'https', 'blob', 'data'].includes(scheme)) return '';
  if (scheme === 'data' && !/^data:image\/(?:svg\+xml|png|jpeg|webp|gif);/i.test(href)) return '';
  return escapeSvg(href);
}

/** Subtract text geometry from one real lifespan interval, without joining gaps. */
export function clipTimescapeLine(interval, y, labelBoxes = [], { padding = 1 } = {}) {
  if (![interval?.x1, interval?.x2, y].every(finite)) return [];
  const x1 = coordinate(interval.x1), x2 = coordinate(interval.x2);
  if (x2 <= x1) return [];
  const margin = Math.max(0, Number(padding) || 0);
  const blocked = labelBoxes.filter(box => box && [box.x1, box.x2, box.y1, box.y2].every(finite)
    && y >= box.y1 - margin && y <= Number(box.y2) + margin)
    .map(box => ({ x1: Math.max(x1, box.x1 - margin), x2: Math.min(x2, Number(box.x2) + margin) }))
    .filter(box => box.x2 > box.x1)
    .sort((a, b) => a.x1 - b.x1 || a.x2 - b.x2);
  const visible = [];
  let start = x1;
  for (const box of blocked) {
    if (box.x1 > start) visible.push({ x1: start, x2: box.x1 });
    start = Math.max(start, box.x2);
    if (start >= x2) break;
  }
  if (start < x2) visible.push({ x1: start, x2 });
  return visible;
}

/**
 * Render only the objects selected by the current geometric layout. Importance
 * is expressed through the name and matching icon size; lifespan lines stay
 * quiet. This is an adaptation for institutional data, not the paper algorithm.
 * markersFor is an internal SVG renderer, and must escape its own event text.
 */
export function renderTimescapeGlyphs(items, {
  iconFor = () => '', colorFor = () => '#756156', selectedKeys = new Set(),
  hasSelection = false, markersFor = () => '',
} = {}) {
  const lines = [], labels = [];
  const drawable = (items || []).filter(item => item && [item.labelX, item.labelY, item.y, item.fontSize].every(finite));
  for (const item of drawable) {
    const selected = selectedKeys.has(item.key);
    const className = `ov-object${selected ? ' is-selected' : hasSelection ? ' is-dimmed' : ''}`;
    const key = escapeSvg(item.key), title = escapeSvg(item.accessibleTitle || item.title);
    const stroke = escapeSvg(selected ? '#a05343' : colorFor(item));
    const strokeWidth = selected ? 2.1 : 1, strokeOpacity = selected ? .9 : .3;
    const obstacles = drawable.filter(other => other.key !== item.key).map(other => other.labelBox).filter(Boolean);
    const y = coordinate(item.y), segments = [];
    const renderPiece = (interval, uncertain = false) => clipTimescapeLine(interval, y, obstacles).map(piece => {
      const d = `M${piece.x1},${y}H${piece.x2}`;
      // A transparent hit stroke makes a quiet one-pixel line usable without
      // expanding the visible mark or crossing the excluded text boxes.
      return `<path class="ov-life-hit" d="${d}" fill="none" stroke="transparent" stroke-width="8" pointer-events="stroke"/>`
        + `<path class="life${uncertain ? ' uncertain' : ''}" d="${d}" stroke="${stroke}" style="stroke-width:${strokeWidth};stroke-opacity:${strokeOpacity};opacity:1${uncertain ? ';stroke-dasharray:3 4' : ''}"/>`;
    }).join('');
    for (const interval of item.intervals || []) {
      if (![interval.x1, interval.x2].every(finite) || interval.x2 <= interval.x1) continue;
      const a = coordinate(interval.x1), b = coordinate(interval.x2), cap = Math.min(12, (b - a) / 3);
      const uncertainStart = interval.uncertainStart && !interval.clippedStart;
      const uncertainEnd = interval.uncertainEnd && !interval.clippedEnd;
      segments.push(renderPiece({ x1: a + (uncertainStart ? cap : 0), x2: b - (uncertainEnd ? cap : 0) }));
      if (uncertainStart) segments.push(renderPiece({ x1: a, x2: a + cap }, true));
      if (uncertainEnd) segments.push(renderPiece({ x1: b - cap, x2: b }, true));
      if (selected) {
        for (const endpoint of [{ x: a, hidden: interval.clippedStart || uncertainStart, start: true }, { x: b, hidden: interval.clippedEnd || uncertainEnd }]) {
          const blocked = obstacles.some(box => endpoint.x >= box.x1 - 3 && endpoint.x <= box.x2 + 3 && y >= box.y1 - 3 && y <= box.y2 + 3);
          if (!endpoint.hidden && !blocked) segments.push(`<circle cx="${endpoint.x}" cy="${y}" r="2" fill="${endpoint.start ? stroke : 'var(--paper)'}" stroke="${stroke}" stroke-width="1"/>`);
        }
      }
    }
    if (segments.length) lines.push(`<g class="${className} ov-lifespan" data-object="${key}" aria-label="${title}">${segments.join('')}<title>${title}</title></g>`);
    const fontSize = coordinate(item.fontSize), iconSize = finite(item.iconSize) ? coordinate(item.iconSize) : fontSize;
    const labelX = coordinate(item.labelX), labelY = coordinate(item.labelY), textX = labelX + iconSize + 3;
    const href = safeImageHref(iconFor(item));
    const image = href ? `<image href="${href}" x="${labelX}" y="${labelY - fontSize * .9}" width="${iconSize}" height="${iconSize}" preserveAspectRatio="xMidYMid meet"/>` : '';
    const contextX = textX + (finite(item.textWidth) ? coordinate(item.textWidth) : 0) + 6;
    const contextSize = finite(item.contextFontSize) ? coordinate(item.contextFontSize) : 11;
    const context = item.contextTitle ? `<text class="ov-object-context" x="${contextX}" y="${labelY}" style="font-size:${contextSize}px;opacity:.7">${escapeSvg(item.contextTitle)}</text>` : '';
    const markers = item.showMarkers ? markersFor(item) : '';
    labels.push(`<g class="${className} ov-name" data-object="${key}" role="button" tabindex="0" aria-label="${title}">${image}<text x="${textX}" y="${labelY}" style="font-size:${fontSize}px">${escapeSvg(item.title)}</text>${context}<title>${title}</title>${markers}</g>`);
  }
  return { lines: lines.join(''), labels: labels.join('') };
}
