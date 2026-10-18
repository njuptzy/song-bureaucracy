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

// A lifespan may cross the viewport while its name has already scrolled out.
// Only show that segment's line/markers while its complete identifying label
// (including icon) is visible. Names themselves remain scrollable and selectable.
export function visibleTimescapeLabels(items, viewport) {
  const result = new Map();
  for (const item of items || []) {
    const labels = item.labels || [{ box: item.labelBox }];
    result.set(item.key, new Set(labels.flatMap((label, index) => {
      const box = label.box;
      return box && box.x1 >= viewport.x1 && box.x2 <= viewport.x2
        && box.y1 >= viewport.y1 && box.y2 <= viewport.y2 ? [index] : [];
    })));
  }
  return result;
}
