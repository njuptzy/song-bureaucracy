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
  if (scheme === 'data' && !/^data:image\/(?:svg\+xml|png|jpeg|webp|gif)(?:;|,)/i.test(href)) return '';
  return escapeSvg(href);
}

/**
 * Render only the objects selected by the current geometric layout. Importance
 * is expressed through the name and matching icon size; lifespan lines stay
 * quiet. This is an adaptation for institutional data, not the paper algorithm.
 * The layout avoids line/text overlap; never cut historical intervals here.
 * Repeated labels identify disconnected periods. Intervals sharing a nearby
 * label retain the same label index for viewport visibility checks.
 * markersFor is an internal SVG renderer, and must escape its own event text.
 */
export function renderTimescapeGlyphs(items, {
  iconFor = () => '', badgeFor = () => null, colorFor = () => '#756156', selectedKeys = new Set(),
  // TimeScape：相关对象标上各选中对象的系统色条（长度为关联强度），不透明度表示关联强度。
  barsFor = () => [], opacityFor = () => null,
  hasSelection = false, markersFor = () => '',
} = {}) {
  const lines = [], labels = [];
  const drawable = (items || []).filter(item => item && [item.y, item.fontSize].every(finite));
  for (const item of drawable) {
    const itemLabels = (Array.isArray(item.labels) && item.labels.length
      ? item.labels : [{ x: item.labelX, y: item.labelY, box: item.labelBox }])
      .map((label, index) => ({ ...label, index }))
      .filter(label => [label.x, label.y].every(finite));
    if (!itemLabels.length) continue;
    const availableIndices = new Set(itemLabels.map(label => label.index));
    const selected = selectedKeys.has(item.key);
    const opacity = opacityFor(item);
    const className = `ov-object${selected ? ' is-selected' : hasSelection ? ' is-dimmed' : ''}`;
    const groupStyle = opacity != null && finite(opacity) ? ` style="opacity:${Math.max(0, Math.min(1, Number(opacity))).toFixed(3)}"` : '';
    const key = escapeSvg(item.key), title = escapeSvg(item.accessibleTitle || item.title);
    const stroke = escapeSvg(selected ? '#a05343' : colorFor(item));
    const strokeWidth = selected ? 2.1 : 1.2, strokeOpacity = selected ? .9 : .6;
    const y = coordinate(item.y);
    const renderPiece = (a, b, uncertain = false) => `<path class="life${uncertain ? ' uncertain' : ''}" d="M${a},${y}H${b}" fill="none" stroke="${stroke}" style="stroke-width:${strokeWidth};stroke-opacity:${strokeOpacity};opacity:1${uncertain ? ';stroke-dasharray:3 4' : ''}"/>`;
    for (const interval of item.intervals || []) {
      if (![interval.x1, interval.x2].every(finite) || interval.x2 <= interval.x1) continue;
      const a = coordinate(interval.x1), b = coordinate(interval.x2), cap = Math.min(12, (b - a) / 3);
      const labelIndex = availableIndices.has(interval.labelIndex) ? interval.labelIndex : itemLabels[0].index;
      const uncertainStart = interval.uncertainStart && !interval.clippedStart;
      const uncertainEnd = interval.uncertainEnd && !interval.clippedEnd;
      // Keep the hit target continuous even when uncertainty changes the
      // visible stroke style at the two ends of this same historical interval.
      const segments = [`<path class="ov-life-hit" d="M${a},${y}H${b}" fill="none" stroke="transparent" stroke-width="8" pointer-events="stroke"/>`];
      segments.push(renderPiece(a + (uncertainStart ? cap : 0), b - (uncertainEnd ? cap : 0)));
      if (uncertainStart) segments.push(renderPiece(a, a + cap, true));
      if (uncertainEnd) segments.push(renderPiece(b - cap, b, true));
      if (selected) {
        for (const endpoint of [{ x: a, hidden: interval.clippedStart || uncertainStart, start: true }, { x: b, hidden: interval.clippedEnd || uncertainEnd }]) {
          if (!endpoint.hidden) segments.push(`<circle cx="${endpoint.x}" cy="${y}" r="2" fill="${endpoint.start ? stroke : 'var(--paper)'}" stroke="${stroke}" stroke-width="1"/>`);
        }
      }
      lines.push(`<g class="${className} ov-lifespan" data-object="${key}" data-label-index="${labelIndex}" aria-label="${title}"${groupStyle}>${segments.join('')}<title>${title}</title></g>`);
    }
    const fontSize = coordinate(item.fontSize), iconSize = finite(item.iconSize) ? coordinate(item.iconSize) : fontSize;
    // 类型标记：给出 badgeFor 时用“色块 + 单字”（机、官、吏），否则退回图片图标。
    const badge = badgeFor(item);
    const href = badge ? '' : safeImageHref(iconFor(item));
    const contextSize = finite(item.contextFontSize) ? coordinate(item.contextFontSize) : 11;
    for (const label of itemLabels) {
      const labelX = coordinate(label.x), labelY = coordinate(label.y), textX = labelX + iconSize + 3;
      const top = labelY - fontSize * .9;
      const image = badge
        ? `<g class="ov-kind-mark"><rect x="${labelX}" y="${top}" width="${iconSize}" height="${iconSize}" rx="${Math.max(1.5, iconSize * .16)}" fill="${escapeSvg(badge.fill)}"/>`
          + `<text x="${labelX + iconSize / 2}" y="${top + iconSize * .5}" text-anchor="middle" dominant-baseline="central" style="font-size:${iconSize * .74}px">${escapeSvg(badge.text)}</text></g>`
        : href ? `<image href="${href}" x="${labelX}" y="${top}" width="${iconSize}" height="${iconSize}" preserveAspectRatio="xMidYMid meet"/>` : '';
      const contextX = textX + (finite(item.textWidth) ? coordinate(item.textWidth) : 0) + 6;
      const context = item.contextTitle ? `<text class="ov-object-context" x="${contextX}" y="${labelY}" style="font-size:${contextSize}px;opacity:.7">${escapeSvg(item.contextTitle)}</text>` : '';
      const textWidth = finite(item.textWidth) ? coordinate(item.textWidth) : fontSize * 2;
      const bars = (barsFor(item) || []).filter(bar => finite(bar.value) && bar.value > 0);
      let barX = textX;
      const barMarkup = bars.map(bar => {
        const w = Math.max(2, textWidth * Math.min(1, Number(bar.value)) / bars.length);
        const rect = `<rect class="ov-relevance-bar" x="${barX}" y="${labelY + fontSize * .24 + 1}" width="${w}" height="3" fill="${escapeSvg(bar.color)}"/>`;
        barX += w + 1;
        return rect;
      }).join('');
      labels.push(`<g class="${className} ov-name" data-object="${key}" data-label-index="${label.index}" role="button" tabindex="0" aria-label="${title}"${groupStyle}>${image}<text x="${textX}" y="${labelY}" style="font-size:${fontSize}px">${escapeSvg(item.title)}</text>${barMarkup}${context}<title>${title}</title></g>`);
    }
    const markers = item.showMarkers ? markersFor(item) : '';
    if (markers) labels.push(`<g class="${className} ov-events" data-object="${key}">${markers}</g>`);
  }
  return { lines: lines.join(''), labels: labels.join('') };
}
