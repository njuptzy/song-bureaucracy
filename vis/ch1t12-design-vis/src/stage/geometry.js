import { fitDesignCanvas } from '../utils/design_canvas.js';

/** The design artboard and both render layers share this one viewport mapping. */
export function stageMapping({ left = 0, top = 0, width = 0, height = 0 } = {}) {
  const fit = fitDesignCanvas(Math.max(0, width), Math.max(0, height));
  return { ...fit, left: left + fit.offsetX, top: top + fit.offsetY };
}

export function designToClient(point, mapping) {
  return {
    x: mapping.left + point.x * mapping.scale,
    y: mapping.top + point.y * mapping.scale,
  };
}

/** Hidden/zero-size stages have no inverse; callers must wait for a resize. */
export function clientToDesign(point, mapping) {
  if (!(mapping.scale > 0)) return null;
  return {
    x: (point.x - mapping.left) / mapping.scale,
    y: (point.y - mapping.top) / mapping.scale,
  };
}

export function designRectToClient(rect, mapping) {
  const { x, y } = designToClient(rect, mapping);
  const width = rect.width * mapping.scale;
  const height = rect.height * mapping.scale;
  return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height };
}
