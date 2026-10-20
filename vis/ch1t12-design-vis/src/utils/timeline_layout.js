// Keep the history axis fixed while letting short lanes release space to busy lanes.
export function allocateLaneHeights(contentHeights, totalHeight) {
  if (!contentHeights.length) return [];
  const total = Math.max(0, totalHeight);
  const contents = contentHeights.map(height => Number.isFinite(height) ? Math.max(0, height) : 0);
  // Includes the 32px header, border, and 8px breathing room below the last row.
  const demands = contents.map(height => 40 + Math.max(32, height));
  const heights = demands.map(() => 0);
  let remaining = total;
  let active = demands.map((_, index) => index);
  while (active.length) {
    const share = remaining / active.length;
    const fitting = active.filter(index => demands[index] <= share);
    if (!fitting.length) {
      active.forEach(index => { heights[index] = share; });
      remaining = 0;
      break;
    }
    fitting.forEach(index => { heights[index] = demands[index]; remaining -= demands[index]; });
    active = active.filter(index => !fitting.includes(index));
  }
  // When everything already fits, keep small/empty lanes compact. Give unavoidable
  // spare room to the fullest lane(s), rather than stretching every sparse lane.
  if (remaining > 0) {
    const largest = Math.max(...contents);
    const recipients = contents.map((height, index) => height === largest ? index : -1).filter(index => index >= 0);
    recipients.forEach(index => { heights[index] += remaining / recipients.length; });
  }
  return heights;
}
