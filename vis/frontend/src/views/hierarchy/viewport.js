/** SVG-only viewport and clipping. All dimensions arrive from the layout layer. */
export function createHierarchyViewport(svg, area, templatePolygonBounds) {
  const clipId = "dynamic-tree-viewport-clip";
  const clipPath = document.createElementNS("http://www.w3.org/2000/svg", "clipPath");
  clipPath.id = clipId;
  const clipRect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  clipRect.setAttribute("x", String(area.left));
  clipRect.setAttribute("y", String(area.top));
  clipRect.setAttribute("width", String(area.right - area.left));
  clipRect.setAttribute("height", String(area.bottom - area.top));
  clipPath.appendChild(clipRect);
  const defs = svg.querySelector("defs");
  defs?.appendChild(clipPath);

  const nodeLabelClipId = "dynamic-tree-node-label-clip";
  const nodeLabelClipPath = document.createElementNS("http://www.w3.org/2000/svg", "clipPath");
  nodeLabelClipPath.id = nodeLabelClipId;
  nodeLabelClipPath.setAttribute("clipPathUnits", "userSpaceOnUse");
  const nodeLabelClipRect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  nodeLabelClipRect.setAttribute("x", String(templatePolygonBounds.x + 3));
  nodeLabelClipRect.setAttribute("y", String(templatePolygonBounds.y + 2));
  nodeLabelClipRect.setAttribute("width", String(templatePolygonBounds.width - 6));
  nodeLabelClipRect.setAttribute("height", String(templatePolygonBounds.height - 4));
  nodeLabelClipPath.appendChild(nodeLabelClipRect);
  defs?.appendChild(nodeLabelClipPath);

  const viewport = document.createElementNS("http://www.w3.org/2000/svg", "g");
  viewport.classList.add("dynamic-tree-viewport");
  viewport.setAttribute("clip-path", `url(#${clipId})`);
  const dragSurface = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  dragSurface.setAttribute("x", String(area.left));
  dragSurface.setAttribute("y", String(area.top));
  dragSurface.setAttribute("width", String(area.right - area.left));
  dragSurface.setAttribute("height", String(area.bottom - area.top));
  dragSurface.setAttribute("fill", "transparent");
  dragSurface.style.cursor = "grab";
  viewport.appendChild(dragSurface);

  // Keep the fade in viewport coordinates while the tree pans beneath it.
  // Alpha masking reveals the existing paper texture on both sidebar edges.
  const fadeWidth = Math.min(8, (area.right - area.left) / 4);
  const gradient = document.createElementNS("http://www.w3.org/2000/svg", "linearGradient");
  gradient.id = "dynamic-tree-edge-gradient";
  gradient.setAttribute("data-tree-fade-def", "");
  gradient.setAttribute("gradientUnits", "userSpaceOnUse");
  gradient.setAttribute("x1", String(area.left));
  gradient.setAttribute("x2", String(area.right));
  const edgeRatio = fadeWidth / (area.right - area.left);
  for (const [offset, opacity] of [[0, 0], [edgeRatio, 1], [1 - edgeRatio, 1], [1, 0]]) {
    const stop = document.createElementNS("http://www.w3.org/2000/svg", "stop");
    stop.setAttribute("offset", String(offset));
    stop.setAttribute("stop-color", "white");
    stop.setAttribute("stop-opacity", String(opacity));
    gradient.appendChild(stop);
  }
  const edgeMask = document.createElementNS("http://www.w3.org/2000/svg", "mask");
  edgeMask.id = "dynamic-tree-edge-mask";
  edgeMask.setAttribute("data-tree-fade-def", "");
  edgeMask.setAttribute("maskUnits", "userSpaceOnUse");
  edgeMask.setAttribute("maskContentUnits", "userSpaceOnUse");
  edgeMask.style.maskType = "alpha";
  const fadeRect = clipRect.cloneNode();
  for (const attribute of ["x", "y", "width", "height"]) {
    edgeMask.setAttribute(attribute, clipRect.getAttribute(attribute));
  }
  fadeRect.setAttribute("fill", "url(#dynamic-tree-edge-gradient)");
  edgeMask.appendChild(fadeRect);
  defs?.append(gradient, edgeMask);
  const fadedContent = document.createElementNS("http://www.w3.org/2000/svg", "g");
  fadedContent.setAttribute("mask", "url(#dynamic-tree-edge-mask)");
  viewport.appendChild(fadedContent);
  const layer = document.createElementNS("http://www.w3.org/2000/svg", "g");
  layer.classList.add("dynamic-tree-layer");
  fadedContent.appendChild(layer);

  return { viewport, layer, dragSurface, nodeLabelClipId,
    updateEdgeFade(leftOverflow, rightOverflow) {
      gradient.firstElementChild.setAttribute('stop-opacity', String(1 - Math.min(1, leftOverflow / fadeWidth)));
      gradient.lastElementChild.setAttribute('stop-opacity', String(1 - Math.min(1, rightOverflow / fadeWidth)));
    },
  };
}
