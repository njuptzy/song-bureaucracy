// Zoom changes the reference-row scale but not the extra spacing reserved for
// selected objects. Preserve an actual object position instead of scaling scrollTop.
export function captureTimescapeScrollAnchor(layout, { scrollTop, height, fraction = .5, scaleRatio = 1 }) {
  const viewportY = height * Math.max(0, Math.min(1, fraction));
  const worldY = scrollTop + viewportY;
  const anchor = (layout?.items || []).reduce((nearest, item) =>
    !nearest || Math.abs(item.y - worldY) < Math.abs(nearest.y - worldY) ? item : nearest, null);
  return {
    key: anchor?.key,
    screenY: anchor ? anchor.y - scrollTop : viewportY,
    fallback: Math.max(0, worldY * scaleRatio - viewportY),
  };
}

export function resolveTimescapeScrollAnchor(anchor, layout) {
  const item = layout?.positionsByKey?.get(anchor.key)
    || layout?.items?.find(item => item.key === anchor.key);
  return Math.max(0, item ? item.y - anchor.screenY : anchor.fallback);
}
