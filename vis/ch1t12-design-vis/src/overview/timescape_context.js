// Dense overview marks share the foreground's exact coordinates. No downsampling
// of objects, filling lifecycle gaps, or forcing marker-only records into a line.
const escape = value => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[ch]));

export function renderTimescapeContext(items, { width, colorFor = () => '#756156', offsetY = 20 } = {}) {
  return items.map(item => {
    const y = item.y + offsetY;
    const solid = [], uncertain = [];
    for (const segment of item.intervals || []) {
      const a = Math.max(0, segment.x1), b = Math.min(width, segment.x2);
      if (b <= a) continue;
      const cap = Math.min(12, (b-a)/3);
      const start = segment.uncertainStart && !segment.clippedStart;
      const end = segment.uncertainEnd && !segment.clippedEnd;
      solid.push(`M${a+(start?cap:0)},${y}H${b-(end?cap:0)}`);
      if (start) uncertain.push(`M${a},${y}H${a+cap}`);
      if (end) uncertain.push(`M${b-cap},${y}H${b}`);
    }
    // Changes with no reconstructed life interval remain points, not lifespans.
    for (const x of item.markerXs || []) {
      if (!(item.intervals || []).some(s => x >= s.x1 && x <= s.x2)) solid.push(`M${x},${y-1.4}V${y+1.4}`);
    }
    if (!solid.length && !uncertain.length) return '';
    return `<g data-context-object="${escape(item.key)}" stroke="${escape(colorFor(item))}">${solid.length?`<path d="${solid.join('')}"/>`:''}${uncertain.length?`<path d="${uncertain.join('')}" stroke-dasharray="2 3"/>`:''}</g>`;
  }).join('');
}

// contextItems are sorted by y. Search a local band instead of attaching a wide
// invisible hit box to each densely packed line (which would hide its neighbors).
export function hitTestTimescapeContext(items, x, y, tolerance = 4) {
  let low = 0, high = items.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (items[mid].y < y-tolerance) low = mid+1; else high = mid;
  }
  let best = null, bestDistance = Infinity;
  for (let index = low; index < items.length && items[index].y <= y+tolerance; index++) {
    const item = items[index];
    const dx = Math.min(Infinity,
      ...(item.intervals || []).map(s => Math.max(s.x1-x, x-s.x2, 0)),
      ...(item.markerXs || []).map(marker => Math.abs(marker-x)),
    );
    const distance = Math.hypot(dx, item.y-y);
    if (distance <= tolerance && distance < bestDistance) { best = item; bestDistance = distance; }
  }
  return best;
}
