/**
 * The only DOM measurement needed by out-of-stage, absolutely positioned HTML.
 * DOMRect is in client pixels; offset size, borders and scroll are CSS pixels.
 * This supports the app's translated/scaled containing blocks (not rotation).
 * Pass no element for a position:fixed surface in viewport coordinates.
 */
export function readContainerMapping(element) {
  if (!element) return undefined;
  const bounds = element.getBoundingClientRect();
  return {
    left: bounds.left, top: bounds.top,
    scaleX: element.offsetWidth > 0 ? bounds.width / element.offsetWidth : 0,
    scaleY: element.offsetHeight > 0 ? bounds.height / element.offsetHeight : 0,
    borderLeft: element.clientLeft || 0, borderTop: element.clientTop || 0,
    scrollLeft: element.scrollLeft || 0, scrollTop: element.scrollTop || 0,
  };
}
